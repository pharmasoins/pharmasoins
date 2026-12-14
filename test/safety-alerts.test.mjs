import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FORBIDDEN_BASE_DOMAINS,
  SAFETY_ALERTS_V1_SCHEMA_VERSION,
  validateSafetyAlertCatalog,
} from '../clinical/shared/safety-alerts.mjs';
import { collectProtocolInns } from '../scripts/build-dpd-for-protocols.mjs';
import {
  buildSafetyAlertsCatalogFromRaw,
  extractExplicitDins,
  matchInnsInText,
  normalizeAlertCategory,
  normalizeRecallClass,
  scrubContactAndPhi,
} from '../scripts/build-health-canada-recalls.mjs';
import { compileSafetyAlertsToTriples } from '../scripts/compile-protocols-to-dkg.mjs';
import { auditSourcesAndFreshness } from '../scripts/refresh-sources.mjs';
import {
  clearPharmasoinsGraphCache,
  lookupSafetyAlerts,
  searchClinicalKnowledge,
} from '../pharmasoins-graph.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACK_PATH = path.join(ROOT, 'protocols', 'safety-alerts', 'health-canada-pharmacy-recalls.json');
const PS = 'https://pharmasoins.ca/ontology#';

function clonePack() {
  return JSON.parse(fs.readFileSync(PACK_PATH, 'utf8'));
}

test('committed health-canada-pharmacy-recalls.json validates cleanly with >= 100 active alerts and OGL-Canada-2.0 provenance', () => {
  const doc = clonePack();
  const res = validateSafetyAlertCatalog(doc);
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.equal(doc.schemaVersion, SAFETY_ALERTS_V1_SCHEMA_VERSION);
  assert.equal(doc.licence.spdxOrTag, 'OGL-Canada-2.0');
  assert.ok(doc.alerts.length >= 100, `expected >= 100 alerts, got ${doc.alerts.length}`);
  assert.ok(doc.alerts.every((a) => a.status === 'active' && a.publishedAt >= '2025-01-01'));
});

test('validateSafetyAlertCatalog rejects forbidden domains, non-Health-Canada URLs, missing 911/811, bad DINs, and PHI/contact patterns', () => {
  assert.ok(FORBIDDEN_BASE_DOMAINS.includes('vigilance.ca'));

  {
    const bad = clonePack();
    bad.alerts[0].actionSummary = 'Consulter vigilance.ca pour les lots.';
    const res = validateSafetyAlertCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /forbidden/i);
  }
  {
    const bad = clonePack();
    bad.alerts[0].url = 'https://example.org/recall/123';
    const res = validateSafetyAlertCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /recalls-rappels\.canada\.ca/);
  }
  {
    const bad = clonePack();
    bad.disclaimer.en = 'Verify on recalls-rappels.canada.ca before acting.';
    const res = validateSafetyAlertCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /911.*811/);
  }
  {
    const bad = clonePack();
    bad.alerts[0].dins = ['12345'];
    const res = validateSafetyAlertCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /dins/i);
  }
  {
    const bad = clonePack();
    bad.alerts[0].actionSummary = 'Patient ABCD12345678 appeler 514-555-0199 ou test@example.com';
    const res = validateSafetyAlertCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /RAMQ/);
    assert.match(res.errors.join('\n'), /email/i);
    assert.match(res.errors.join('\n'), /phone/i);
  }
});

test('buildSafetyAlertsCatalogFromRaw scrubs contacts/PHI, extracts DINs, normalizes classes/categories, filters non-pharmacy items, and matches INNs', () => {
  assert.equal(normalizeRecallClass('Type III'), 'Type III');
  assert.equal(normalizeRecallClass('Rappel de Type II'), 'Type II');
  assert.equal(normalizeRecallClass('Type I'), 'Type I');
  assert.equal(normalizeRecallClass('Avis public'), 'Advisory');
  assert.equal(normalizeRecallClass(''), 'Unknown');

  assert.equal(normalizeAlertCategory('Médicaments'), 'drug');
  assert.equal(normalizeAlertCategory('Vaccins et produits biologiques'), 'biologic-vaccine');
  assert.equal(normalizeAlertCategory('Produits de santé naturels'), 'natural-health-product');
  assert.equal(normalizeAlertCategory('Matériel médical, instruments médicaux et dispositifs médicaux'), 'medical-device');

  assert.deepEqual(extractExplicitDins('Produit X DIN : 02346176 et DIN 02296659 lot 12345678'), ['02296659', '02346176']);
  assert.doesNotMatch(scrubContactAndPhi('Appelez au 1-800-555-0144 ou info@fabricant.example'), /555-0144|@/);

  const rawRows = [
    {
      NID: '90001',
      Titre: 'Rappel de Valsartan 160 mg – impureté NDMA (DIN : 02401234)',
      URL: 'https://recalls-rappels.canada.ca/fr/avis-rappel/valsartan-exemple',
      Organization: 'Médicaments et produits de santé',
      Produit: 'Valsartan 160 mg comprimés',
      'Problème': 'Impureté nitrosamine',
      'Ce que vous devriez faire': 'Appelez au 514-555-0199 ou écrivez à rappel@fabricant.example avant de retourner votre boîte.',
      'Catégorie': 'Médicaments',
      'Classe de rappel': 'Type I',
      'Dernière mise à jour': '2026-12-05',
      'Archivé': '0',
    },
    {
      NID: '90002',
      Titre: 'Rappel de Carbonate de lithium 300 mg',
      URL: 'https://recalls-rappels.canada.ca/fr/avis-rappel/lithium-exemple',
      Organization: 'Médicaments et produits de santé',
      Produit: 'Carbonate de lithium',
      'Problème': 'Erreur de teneur',
      'Ce que vous devriez faire': 'Consultez votre pharmacien.',
      'Catégorie': 'Médicaments',
      'Classe de rappel': 'Type II',
      'Dernière mise à jour': '2026-11-20',
      'Archivé': '0',
    },
    {
      NID: '90003',
      Titre: 'Fromage contaminé (excluded food)',
      URL: 'https://recalls-rappels.canada.ca/fr/avis-rappel/fromage',
      Organization: 'ACIA',
      'Catégorie': 'Aliments',
      'Dernière mise à jour': '2026-12-01',
      'Archivé': '0',
    },
    {
      NID: '90004',
      Titre: 'Camion rappelé (excluded vehicle)',
      URL: 'https://recalls-rappels.canada.ca/fr/avis-rappel/camion',
      Organization: 'Transports Canada',
      'Catégorie': 'Voiture',
      'Dernière mise à jour': '2026-12-01',
      'Archivé': '0',
    },
    {
      NID: '90005',
      Titre: 'Rappel vétérinaire (excluded vet)',
      URL: 'https://recalls-rappels.canada.ca/fr/avis-rappel/vet',
      Organization: 'Médicaments et produits de santé',
      'Catégorie': 'Médicaments vétérinaires',
      'Dernière mise à jour': '2026-12-01',
      'Archivé': '0',
    },
    {
      NID: '90006',
      Titre: 'Médicament archivé (excluded archived)',
      URL: 'https://recalls-rappels.canada.ca/fr/avis-rappel/archive',
      Organization: 'Médicaments et produits de santé',
      'Catégorie': 'Médicaments',
      'Dernière mise à jour': '2026-12-01',
      'Archivé': '1',
    },
  ];

  const vocab = ['Valsartan', 'Carbonate de lithium', 'Metformine'];
  const built = buildSafetyAlertsCatalogFromRaw(rawRows, {
    since: '2025-01-01',
    retrievedAt: '2026-12-14',
    innVocab: vocab,
  });
  assert.equal(built.alerts.length, 2);
  assert.equal(built.alerts[0].nid, '90001');
  assert.equal(built.alerts[0].recallClass, 'Type I');
  assert.deepEqual(built.alerts[0].dins, ['02401234']);
  assert.deepEqual(built.alerts[0].matchedInns, ['valsartan']);
  assert.doesNotMatch(built.alerts[0].actionSummary, /514-555-0199|@/);
  assert.deepEqual(matchInnsInText('Carbonate de lithium 300 mg', vocab), ['lithium']);
});

test('matchInnsInText emits only canonical single-agent INNs and ignores generic salt/form tokens', () => {
  const compositeVocab = [
    'Nicotine replacement therapy, Varenicline, or Bupropion SR',
    'Benzydamine hydrochloride',
    'Bupropion hydrochloride SR',
    'Lidocaine hydrochloride',
    'Dextrose / Glucagon',
  ];
  assert.deepEqual(
    matchInnsInText('Rappel de timbre transdermique de nicotine 21 mg', compositeVocab),
    ['nicotine'],
  );
  assert.deepEqual(
    matchInnsInText('Bupivacaine hydrochloride solution injectable', [
      'Benzydamine hydrochloride',
      'Bupropion hydrochloride SR',
      'Lidocaine hydrochloride',
    ]),
    [],
  );
  assert.ok(clonePack().alerts.every((a) => (a.matchedInns || []).every(
    (inn) => !/[\/+,;()]|\b(?:or|ou|hydrochloride|chlorhydrate)\b/i.test(inn),
  )));
});

test('collectProtocolInns captures expanded guidelines, drug-references, and lab-intervals medications', () => {
  const inns = collectProtocolInns(ROOT);
  assert.ok(inns.length > 210, `expected > 210 INNs, got ${inns.length}`);
  for (const expected of ['Carbonate de lithium', 'Digoxine', 'Warfarine', 'Edoxaban']) {
    assert.ok(inns.includes(expected), `missing expanded INN "${expected}"`);
  }
});

test('compileSafetyAlertsToTriples emits deterministic N-Triples with ps:SafetyAlertCatalog, ps:SafetyAlert, and ps:safetyAlertSha256', () => {
  const doc = clonePack();
  doc.alerts = doc.alerts.slice(0, 5);
  const t1 = compileSafetyAlertsToTriples(doc);
  const t2 = compileSafetyAlertsToTriples(doc);
  assert.deepEqual(t1, t2);
  const joined = t1.join('\n');
  assert.ok(joined.includes(`<${PS}SafetyAlertCatalog>`));
  assert.ok(joined.includes(`<${PS}SafetyAlert>`));
  assert.ok(joined.includes(`<${PS}safetyAlertSha256>`));
});

test('lookupSafetyAlerts and searchClinicalKnowledge filter mocked SWM bindings cleanly and reject PHI inputs', async () => {
  clearPharmasoinsGraphCache();
  const sampleAlerts = buildSafetyAlertsCatalogFromRaw([
    {
      NID: '91001',
      Titre: 'Rappel de Valsartan 160 mg (DIN : 02401234)',
      URL: 'https://recalls-rappels.canada.ca/fr/avis-rappel/valsartan-test',
      Organization: 'Santé Canada',
      Produit: 'Valsartan 160 mg',
      'Problème': 'Impureté NDMA',
      'Ce que vous devriez faire': 'Ne pas cesser sans avis médical.',
      'Catégorie': 'Médicaments',
      'Classe de rappel': 'Type I',
      'Dernière mise à jour': '2026-12-07',
      'Archivé': '0',
    },
    {
      NID: '91002',
      Titre: 'Rappel vitamine D liquide',
      URL: 'https://recalls-rappels.canada.ca/fr/avis-rappel/vitd-test',
      Organization: 'Santé Canada',
      Produit: 'Vitamine D gouttes',
      'Problème': 'Compte-gouttes défectueux',
      'Ce que vous devriez faire': 'Retourner au point de vente.',
      'Catégorie': 'Produits de santé naturels',
      'Classe de rappel': 'Type III',
      'Dernière mise à jour': '2026-12-01',
      'Archivé': '0',
    },
  ], { retrievedAt: '2026-12-14', innVocab: ['Valsartan'] }).alerts;

  const mockSparql = async (_method, _path, body) => {
    const q = String(body?.sparql || '');
    if (q.includes('?alert a ps:SafetyAlert') && q.includes('dcterms:identifier ?id')) {
      return {
        results: {
          bindings: sampleAlerts.map((a) => ({
            alert: { value: `https://pharmasoins.ca/ka/safety-alerts/health-canada-pharmacy-recalls#alert/${a.id}` },
            id: { value: a.id },
            nid: { value: a.nid },
            publishedAt: { value: a.publishedAt },
            alertStatus: { value: a.status },
            category: { value: a.category },
            rawCategory: { value: a.rawCategory },
            recallClass: { value: a.recallClass },
            title: { value: a.title },
            product: { value: a.product },
            issue: { value: a.issue },
            actionSummary: { value: a.actionSummary },
            organization: { value: a.organization },
            url: { value: a.url },
            retrievedAt: { value: a.retrievedAt },
            ttlDays: { value: String(a.ttlDays) },
          })),
        },
      };
    }
    if (q.includes('?alert a ps:SafetyAlert') && q.includes('VALUES ?pred { ps:matchedInn ps:din }')) {
      const bindings = [];
      for (const a of sampleAlerts) {
        const uri = `https://pharmasoins.ca/ka/safety-alerts/health-canada-pharmacy-recalls#alert/${a.id}`;
        for (const inn of a.matchedInns) {
          bindings.push({ alert: { value: uri }, pred: { value: `${PS}matchedInn` }, val: { value: inn } });
        }
        for (const din of a.dins) {
          bindings.push({ alert: { value: uri }, pred: { value: `${PS}din` }, val: { value: din } });
        }
      }
      return { results: { bindings } };
    }
    return { results: { bindings: [] } };
  };

  const byClass = await lookupSafetyAlerts({ recallClass: 'Type I', request: mockSparql });
  assert.equal(byClass.items.length, 1);
  assert.equal(byClass.items[0].nid, '91001');

  const byCat = await lookupSafetyAlerts({ category: 'natural-health-product', request: mockSparql });
  assert.equal(byCat.items.length, 1);
  assert.equal(byCat.items[0].nid, '91002');

  const byMed = await lookupSafetyAlerts({ medication: 'Valsartan', request: mockSparql });
  assert.equal(byMed.items.length, 1);
  assert.equal(byMed.items[0].nid, '91001');

  const byDin = await lookupSafetyAlerts({ din: '02401234', request: mockSparql });
  assert.equal(byDin.items.length, 1);
  assert.equal(byDin.items[0].nid, '91001');

  const semRecall = await searchClinicalKnowledge({
    query: 'rappel valsartan impurity',
    includeCatalog: false,
    request: mockSparql,
  });
  assert.equal(semRecall.matchedSafetyAlerts.length, 1);
  assert.equal(semRecall.matchedSafetyAlerts[0].nid, '91001');

  const semUnrelated = await searchClinicalKnowledge({
    query: 'mal de gorge streptocoque fievre',
    includeCatalog: false,
    request: mockSparql,
  });
  assert.equal(semUnrelated.matchedSafetyAlerts.length, 0);

  await assert.rejects(() => lookupSafetyAlerts({ query: 'ABCD12345678', request: mockSparql }), /Patient-identifying/i);
  await assert.rejects(() => lookupSafetyAlerts({ query: 'clinician@example.com', request: mockSparql }), /Patient-identifying/i);
  await assert.rejects(() => lookupSafetyAlerts({ query: '514-555-0199', request: mockSparql }), /Patient-identifying/i);
});

test('auditSourcesAndFreshness reports safety-alerts pack fresh', () => {
  const report = auditSourcesAndFreshness({
    root: ROOT,
    nowMs: Date.parse('2026-12-14T12:00:00.000Z'),
  });
  assert.equal(report.ok, true);
  assert.equal(report.packCounts.byFolder['safety-alerts'].total, 1);
  assert.equal(report.packCounts.byFolder['safety-alerts'].stale, 0);
});
