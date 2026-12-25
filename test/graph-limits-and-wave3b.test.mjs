import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  clearPharmasoinsGraphCache,
  expandClinicalTerms,
  listGuidelines,
  listClinicalEvidence,
  lookupDrugReference,
  lookupCounterMatrix,
  searchProtocols,
  listPharmasoinsTopics,
} from '../pharmasoins-graph.mjs';
import { compileAll } from '../scripts/compile-protocols-to-dkg.mjs';
import {
  countLocalProtocolInventory,
  compareSwmParity,
  queryRemoteSwmParity,
} from '../scripts/audit-swm-parity.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PS = 'https://pharmasoins.ca/ontology#';
const DCTERMS_TITLE = 'http://purl.org/dc/terms/title';
const DCTERMS_DESC = 'http://purl.org/dc/terms/description';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';

function extractLimit(sparql) {
  const m = /\bLIMIT\s+(\d+)\b/i.exec(String(sparql || ''));
  return m ? Number(m[1]) : Infinity;
}

test('listGuidelines returns all 40 simulated bilingual guidelines in FR and EN without Cartesian truncation at 25', async () => {
  clearPharmasoinsGraphCache();
  const count = 40;
  const guidelines = Array.from({ length: count }, (_, idx) => {
    const num = String(idx + 1).padStart(2, '0');
    const id = `guideline-sim-${num}`;
    return {
      id,
      uri: `https://pharmasoins.ca/ka/guideline/${id}`,
      title: { fr: `Ligne directrice simulée ${num}`, en: `Simulated Guideline ${num}` },
      conditionName: { fr: `Condition clinique ${num}`, en: `Clinical Condition ${num}` },
      description: { fr: `Synthèse clinique bilingue ${num}.`, en: `Bilingual clinical synthesis ${num}.` },
      domain: idx % 2 === 0 ? 'cardiologie' : 'endocrinologie',
      keyword: `kw-${num}`,
    };
  });

  const capturedQueries = [];
  const mockRequest = async (_method, _path, body) => {
    const sparql = String(body?.sparql || '');
    capturedQueries.push(sparql);
    const limit = extractLimit(sparql);

    if (sparql.includes('?guideline a ps:ClinicalGuideline') && sparql.includes('dcterms:identifier ?id')) {
      // Simulate real SPARQL semantics: if the query still joined bilingual ?title/?conditionName/?description,
      // each guideline would explode into 2x2x2 = 8 rows before LIMIT is applied!
      const hasTitle = sparql.includes('dcterms:title');
      const hasCondition = sparql.includes('ps:conditionName');
      const hasDesc = sparql.includes('dcterms:description');
      const rows = [];
      for (const g of guidelines) {
        const titleVals = hasTitle
          ? [{ value: g.title.fr, 'xml:lang': 'fr' }, { value: g.title.en, 'xml:lang': 'en' }]
          : [undefined];
        const condVals = hasCondition
          ? [{ value: g.conditionName.fr, 'xml:lang': 'fr' }, { value: g.conditionName.en, 'xml:lang': 'en' }]
          : [undefined];
        const descVals = hasDesc
          ? [{ value: g.description.fr, 'xml:lang': 'fr' }, { value: g.description.en, 'xml:lang': 'en' }]
          : [undefined];
        for (const t of titleVals) {
          for (const c of condVals) {
            for (const d of descVals) {
              rows.push({
                guideline: { value: g.uri },
                id: { value: g.id },
                ...(t ? { title: t } : {}),
                ...(c ? { conditionName: c } : {}),
                ...(d ? { description: d } : {}),
                framework: { value: 'chronic-guideline' },
                effectiveDate: { value: '2026-12-25' },
                verificationStatus: { value: 'community-proposed' },
                curationLabel: { value: 'automatically curated; not human verified' },
                humanVerification: { value: 'unverified' },
              });
            }
          }
        }
      }
      return { result: { bindings: rows.slice(0, limit) } };
    }

    if (sparql.includes('VALUES ?pred { dcterms:title ps:conditionName dcterms:description }')) {
      const rows = [];
      for (const g of guidelines) {
        rows.push({ guideline: { value: g.uri }, pred: { value: DCTERMS_TITLE }, val: { value: g.title.fr, 'xml:lang': 'fr' } });
        rows.push({ guideline: { value: g.uri }, pred: { value: DCTERMS_TITLE }, val: { value: g.title.en, 'xml:lang': 'en' } });
        rows.push({ guideline: { value: g.uri }, pred: { value: `${PS}conditionName` }, val: { value: g.conditionName.fr, 'xml:lang': 'fr' } });
        rows.push({ guideline: { value: g.uri }, pred: { value: `${PS}conditionName` }, val: { value: g.conditionName.en, 'xml:lang': 'en' } });
        rows.push({ guideline: { value: g.uri }, pred: { value: DCTERMS_DESC }, val: { value: g.description.fr, 'xml:lang': 'fr' } });
        rows.push({ guideline: { value: g.uri }, pred: { value: DCTERMS_DESC }, val: { value: g.description.en, 'xml:lang': 'en' } });
      }
      return { result: { bindings: rows.slice(0, limit) } };
    }

    if (sparql.includes('ps:clinicalDomain ?domain')) {
      return { result: { bindings: guidelines.map((g) => ({ guideline: { value: g.uri }, domain: { value: g.domain } })).slice(0, limit) } };
    }
    if (sparql.includes('ps:keyword ?keyword')) {
      return { result: { bindings: guidelines.map((g) => ({ guideline: { value: g.uri }, keyword: { value: g.keyword } })).slice(0, limit) } };
    }
    return { result: { bindings: [] } };
  };

  const frRes = await listGuidelines({ limit: 100, language: 'fr', request: mockRequest });
  assert.equal(frRes.total, 40, 'must return all 40 guidelines without truncating at 25');
  assert.equal(frRes.guidelines.length, 40);
  assert.equal(frRes.guidelines[0].title, 'Ligne directrice simulée 01');
  assert.equal(frRes.guidelines[39].title, 'Ligne directrice simulée 40');
  assert.equal(frRes.guidelines[39].conditionName, 'Condition clinique 40');
  assert.equal(frRes.guidelines[39].description, 'Synthèse clinique bilingue 40.');

  const enRes = await listGuidelines({ limit: 100, language: 'en', request: mockRequest });
  assert.equal(enRes.total, 40);
  assert.equal(enRes.guidelines.length, 40);
  assert.equal(enRes.guidelines[0].title, 'Simulated Guideline 01');
  assert.equal(enRes.guidelines[39].title, 'Simulated Guideline 40');
  assert.equal(enRes.guidelines[39].conditionName, 'Clinical Condition 40');
  assert.equal(enRes.guidelines[39].description, 'Bilingual clinical synthesis 40.');

  // Verify the core guideline query is Cartesian-free and uses generous LIMIT >= 1000
  const coreQ = capturedQueries.find((q) => q.includes('?guideline a ps:ClinicalGuideline') && q.includes('dcterms:identifier ?id'));
  assert.ok(coreQ, 'expected core guideline query');
  assert.equal(coreQ.includes('dcterms:title'), false, 'core guideline query must not join bilingual dcterms:title');
  assert.equal(coreQ.includes('ps:conditionName'), false, 'core guideline query must not join bilingual ps:conditionName');
  assert.equal(coreQ.includes('dcterms:description'), false, 'core guideline query must not join bilingual dcterms:description');
  assert.ok(extractLimit(coreQ) >= 1000, `core guideline LIMIT should be >= 1000, got ${extractLimit(coreQ)}`);
});

test('listClinicalEvidence, lookupDrugReference, lookupCounterMatrix, and searchProtocols use generous LIMITs (>=1000) and return all mocked entries', async () => {
  clearPharmasoinsGraphCache();
  const seenLimits = [];

  const evItems = Array.from({ length: 45 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return {
      uri: `https://pharmasoins.ca/ka/evidence/pack-sim#item/ev-${n}`,
      id: `ev-${n}`,
      titleFr: `Donnée probante ${n}`,
      titleEn: `Clinical evidence ${n}`,
    };
  });
  const drugEntries = Array.from({ length: 35 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return {
      uri: `https://pharmasoins.ca/ka/drug-ref/pack-sim#drug/drug-${n}`,
      id: `drug-${n}`,
      innFr: `Molecule-${n}`,
      innEn: `Molecule-${n}`,
    };
  });
  const counterRules = Array.from({ length: 30 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return {
      uri: `https://pharmasoins.ca/ka/counter-matrix/m1#rule/dnc-${n}`,
      id: `dnc-${n}`,
      labelFr: `Forme orale ${n}`,
      labelEn: `Oral dosage form ${n}`,
    };
  });
  const protocols = Array.from({ length: 65 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return {
      uri: `https://pharmasoins.ca/ka/protocol/proto-${n}`,
      id: `proto-${n}`,
      titleFr: `Protocole clinique ${n}`,
      titleEn: `Clinical protocol ${n}`,
      descFr: `Résumé bilingue ${n}`,
      descEn: `Bilingual summary ${n}`,
    };
  });

  const mockRequest = async (_method, _path, body) => {
    const q = String(body?.sparql || '');
    const lim = extractLimit(q);
    seenLimits.push({ q, lim });

    if (q.includes('?item a ps:ClinicalEvidenceItem') && q.includes('dcterms:identifier ?id')) {
      return { result: { bindings: evItems.map((e) => ({ item: { value: e.uri }, id: { value: e.id } })).slice(0, lim) } };
    }
    if (q.includes('?item a ps:ClinicalEvidenceItem') && q.includes('VALUES ?pred')) {
      const rows = evItems.flatMap((e) => ([
        { item: { value: e.uri }, pred: { value: DCTERMS_TITLE }, val: { value: e.titleFr, 'xml:lang': 'fr' } },
        { item: { value: e.uri }, pred: { value: DCTERMS_TITLE }, val: { value: e.titleEn, 'xml:lang': 'en' } },
      ]));
      return { result: { bindings: rows.slice(0, lim) } };
    }
    if (q.includes('?entry a ps:DrugReferenceEntry') && q.includes('dcterms:identifier ?id')) {
      return { result: { bindings: drugEntries.map((d) => ({ entry: { value: d.uri }, id: { value: d.id } })).slice(0, lim) } };
    }
    if (q.includes('?entry a ps:DrugReferenceEntry') && q.includes('VALUES ?pred { ps:inn')) {
      const rows = drugEntries.flatMap((d) => ([
        { entry: { value: d.uri }, pred: { value: `${PS}inn` }, val: { value: d.innFr, 'xml:lang': 'fr' } },
        { entry: { value: d.uri }, pred: { value: `${PS}inn` }, val: { value: d.innEn, 'xml:lang': 'en' } },
      ]));
      return { result: { bindings: rows.slice(0, lim) } };
    }
    if (q.includes('?m a ps:DosageFormSafetyRule') && q.includes('dcterms:identifier ?id')) {
      return { result: { bindings: counterRules.map((r) => ({ m: { value: r.uri }, id: { value: r.id }, category: { value: 'modified-release' } })).slice(0, lim) } };
    }
    if (q.includes('?m a ps:DosageFormSafetyRule') && q.includes('VALUES ?pred')) {
      const rows = counterRules.flatMap((r) => ([
        { m: { value: r.uri }, pred: { value: RDFS_LABEL }, val: { value: r.labelFr, 'xml:lang': 'fr' } },
        { m: { value: r.uri }, pred: { value: RDFS_LABEL }, val: { value: r.labelEn, 'xml:lang': 'en' } },
      ]));
      return { result: { bindings: rows.slice(0, lim) } };
    }
    if (q.includes('?protocol a ps:ClinicalProtocol') && q.includes('dcterms:identifier ?id')) {
      const rows = protocols.flatMap((p) => ([
        { protocol: { value: p.uri }, id: { value: p.id }, title: { value: p.titleFr, 'xml:lang': 'fr' }, framework: { value: 'PL67' } },
        { protocol: { value: p.uri }, id: { value: p.id }, title: { value: p.titleEn, 'xml:lang': 'en' }, framework: { value: 'PL67' } },
      ]));
      return { result: { bindings: rows.slice(0, lim) } };
    }
    if (q.includes('?protocol a ps:ClinicalProtocol ; dcterms:description ?description')) {
      const rows = protocols.flatMap((p) => ([
        { protocol: { value: p.uri }, description: { value: p.descFr, 'xml:lang': 'fr' } },
        { protocol: { value: p.uri }, description: { value: p.descEn, 'xml:lang': 'en' } },
      ]));
      return { result: { bindings: rows.slice(0, lim) } };
    }
    if (q.includes('GROUP BY ?type')) {
      return { result: { bindings: [{ type: { value: `${PS}ClinicalProtocol` }, count: { value: String(protocols.length) } }] } };
    }
    return { result: { bindings: [] } };
  };

  const evRes = await listClinicalEvidence({ limit: 100, language: 'fr', request: mockRequest });
  assert.equal(evRes.total, 45);
  assert.equal(evRes.items.length, 45);

  const drRes = await lookupDrugReference({ limit: 50, language: 'en', request: mockRequest });
  assert.equal(drRes.total, 35);
  assert.equal(drRes.items.length, 35);

  const cmRes = await lookupCounterMatrix({ matrixKind: 'do-not-crush', limit: 50, language: 'fr', request: mockRequest });
  assert.equal(cmRes.total, 30);
  assert.equal(cmRes.items.length, 30);

  const protoRes = await searchProtocols({ limit: 100, language: 'en', request: mockRequest });
  assert.equal(protoRes.total, 65);
  assert.equal(protoRes.protocols.length, 65);
  assert.equal(protoRes.protocols[64].title, 'Clinical protocol 65');
  assert.equal(protoRes.protocols[64].description, 'Bilingual summary 65');

  const topicsRes = await listPharmasoinsTopics({ request: mockRequest });
  assert.equal(topicsRes.totalProtocols, 65);
  assert.equal(topicsRes.totalClinicalEvidence, 45);
  assert.equal(topicsRes.totalDrugReferences, 35);
  assert.equal(topicsRes.totalCounterMatrixItems, 30);

  // Confirm all index-fetching queries use generous LIMIT >= 1000 (excluding hydration/FTU/type queries)
  const indexQueries = seenLimits.filter(({ q }) => (
    (q.includes('a ps:ClinicalEvidenceItem')
      || q.includes('a ps:DrugReferenceEntry')
      || q.includes('a ps:DosageFormSafetyRule')
      || q.includes('a ps:ClinicalProtocol'))
    && !q.includes('ps:hasCitation')
  ));
  assert.ok(indexQueries.length >= 8);
  for (const { q, lim } of indexQueries) {
    assert.ok(lim >= 1000, `Expected index query LIMIT >= 1000, got ${lim} for: ${q.slice(0, 140)}`);
  }

  // Confirm fetchProtocolIndex no longer joins dcterms:description into main query
  const protoCore = seenLimits.find(({ q }) => q.includes('?protocol a ps:ClinicalProtocol') && q.includes('dcterms:identifier ?id'));
  assert.ok(protoCore);
  assert.equal(protoCore.q.includes('dcterms:description'), false);
});

test('Wave 3B trigger-gated bilingual synonym clusters expand target topics without polluting metformine or amoxicilline', () => {
  const penfast = expandClinicalTerms('PEN-FAST');
  assert.ok(penfast.expandedTerms.includes('penfast'));
  assert.ok(penfast.expandedTerms.includes('allergie'));
  assert.ok(penfast.expandedTerms.includes('penicilline'));
  assert.ok(penfast.expandedTerms.includes('lactam'));
  assert.ok(penfast.expandedTerms.includes('reactivity'));
  assert.ok(penfast.expandedTerms.includes('r1'));

  const crossTaper = expandClinicalTerms('cross-taper');
  assert.ok(crossTaper.expandedTerms.includes('antidepresseur'));
  assert.ok(crossTaper.expandedTerms.includes('switch'));
  assert.ok(crossTaper.expandedTerms.includes('mme'));
  assert.ok(crossTaper.expandedTerms.includes('equianalgesic'));
  assert.ok(crossTaper.expandedTerms.includes('diazepam'));
  assert.ok(crossTaper.expandedTerms.includes('hpa'));

  const periop = expandClinicalTerms('perioperative');
  assert.ok(periop.expandedTerms.includes('perioperatoire'));
  assert.ok(periop.expandedTerms.includes('pause'));
  assert.ok(periop.expandedTerms.includes('preoperatoire'));
  assert.ok(periop.expandedTerms.includes('euglycemic'));
  assert.ok(periop.expandedTerms.includes('dka'));

  const meno = expandClinicalTerms('menopause');
  assert.ok(meno.expandedTerms.includes('hormonotherapie'));
  assert.ok(meno.expandedTerms.includes('mht'));
  assert.ok(meno.expandedTerms.includes('ths'));
  assert.ok(meno.expandedTerms.includes('vasomotor'));
  assert.ok(meno.expandedTerms.includes('fezolinetant'));
  assert.ok(meno.expandedTerms.includes('gsm'));

  const usp795 = expandClinicalTerms('USP 795');
  assert.ok(usp795.expandedTerms.includes('2012'));
  assert.ok(usp795.expandedTerms.includes('2014'));
  assert.ok(usp795.expandedTerms.includes('magistrale'));
  assert.ok(usp795.expandedTerms.includes('compounding'));
  assert.ok(usp795.expandedTerms.includes('dlu'));
  assert.equal(usp795.expandedTerms.includes('cytisine'), false, 'USP 795 must not pollute smoking cessation terms');

  const cyt = expandClinicalTerms('cytisine');
  assert.ok(cyt.expandedTerms.includes('trnc'));
  assert.ok(cyt.expandedTerms.includes('varenicline'));
  assert.equal(cyt.expandedTerms.includes('magistrale'), false, 'cytisine must not pollute USP 795 terms');

  // Generic single-drug queries must NOT be polluted by any Wave 3B cluster
  const met = expandClinicalTerms('metformine');
  for (const forbidden of ['penfast', 'reactivity', 'equianalgesic', 'perioperatoire', 'fezolinetant', 'compounding', 'cytisine']) {
    assert.equal(met.expandedTerms.includes(forbidden), false, `metformine polluted with "${forbidden}"`);
  }

  const amox = expandClinicalTerms('amoxicilline');
  for (const forbidden of ['penfast', 'reactivity', 'r1', 'equianalgesic', 'perioperatoire', 'fezolinetant', 'compounding', 'cytisine']) {
    assert.equal(amox.expandedTerms.includes(forbidden), false, `amoxicilline polluted with "${forbidden}"`);
  }
});

test('compileAll({ onlyDpd: true }) compiles only pharmasoins-dpd-products without recompiling conditions', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-only-dpd-'));
  try {
    const condDir = path.join(tmp, 'protocols', 'conditions');
    fs.mkdirSync(condDir, { recursive: true });
    // Intentionally invalid protocol JSON would fail if conditions were compiled
    fs.writeFileSync(path.join(condDir, 'broken-should-not-run.json'), '{ "id": "broken" }', 'utf8');

    assert.throws(
      () => compileAll({ root: tmp, outDir: path.join(tmp, 'out'), onlyDpd: true, dpdRecords: [] }),
      /--only-dpd requires --dpd-json/,
    );

    const compiled = compileAll({
      root: tmp,
      outDir: path.join(tmp, 'out'),
      onlyDpd: true,
      dpdRecords: [
        {
          drugCode: 99901,
          din: '02999901',
          brandName: 'SYNTHETIC DPD TAB',
          activeIngredients: 'AMOXICILLIN 500MG',
          dosageForm: 'TABLET',
          route: 'ORAL',
          companyName: 'EXAMPLE PHARMA INC.',
          productStatus: 'MARKETED',
          sourceUrl: 'https://health-products.canada.ca/dpd-bdpp/info?lang=eng&code=99901',
          matchedInns: ['amoxicilline'],
        },
      ],
    });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, 'pharmasoins-dpd-products');
    assert.ok(compiled.totalTriples >= 10);
    assert.ok(fs.existsSync(compiled.assets[0].ntPath));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('audit-swm-parity counts local protocol directories accurately, detects parity/truncation mismatches, and validates SSH host', () => {
  const liveLocal = countLocalProtocolInventory(ROOT);
  assert.ok(liveLocal.packs.conditions >= 59, `expected >= 59 conditions, got ${liveLocal.packs.conditions}`);
  assert.ok(liveLocal.packs.guidelines >= 33, `expected >= 33 guidelines, got ${liveLocal.packs.guidelines}`);
  assert.ok(liveLocal.packs['clinical-evidence'] >= 16);
  assert.ok(liveLocal.packs['drug-references'] >= 7);
  assert.ok(liveLocal.packs['drug-interactions'] >= 4);
  assert.ok(liveLocal.packs['counter-matrices'] >= 4);
  assert.equal(liveLocal.packs['references-catalog.json'], 1);
  assert.equal(liveLocal.entities.ClinicalProtocol, liveLocal.packs.conditions);
  assert.equal(liveLocal.entities.ClinicalGuideline, liveLocal.packs.guidelines);
  assert.ok(liveLocal.entities.ClinicalEvidenceItem >= 289);
  assert.ok(liveLocal.entities.DrugReferenceEntry >= 355);
  assert.ok(liveLocal.entities.InteractionPair >= 127);
  assert.ok(liveLocal.entities.LactationPregnancyProfile >= 83);
  assert.ok(liveLocal.entities.PediatricDosingRule >= 28);
  assert.ok(liveLocal.entities.RenalHepaticDosingRule >= 53);
  assert.equal(liveLocal.entities.DosageFormSafetyRule, 50);
  assert.equal(liveLocal.entities.OpenedProductStabilityRule, 36);
  assert.equal(liveLocal.entities.InhalerDevicePlatform, 9);
  assert.equal(liveLocal.entities.TopicalSteroidRule, 20);
  assert.equal(liveLocal.entities.FtuBodyAreaRule, 5);
  assert.ok(liveLocal.entities.LabInterval >= 76);
  assert.ok(liveLocal.entities.LabRequisitionTest >= 120);
  assert.ok(liveLocal.entities.LabFollowUpPanel >= 18);
  assert.ok(liveLocal.entities.PiqVaccine >= 40);
  assert.ok(liveLocal.entities.TravelDestination >= 57);
  assert.ok(liveLocal.entities.SafetyAlert >= 250);
  assert.ok(liveLocal.entities.BillingAct >= 40);
  assert.ok(liveLocal.entities.ProfessionalActivity >= 16);
  assert.ok(liveLocal.entities.PracticeNote >= 7);
  assert.ok(liveLocal.entities.ReferenceCatalogEntry >= 116);

  // Synthetic exact parity test
  const swmClean = {
    totalTriples: 50000,
    distinctSubjects: 5000,
    classCounts: { ...liveLocal.entities, ProductMetadata: 200 },
    duplicateHashes: [],
    subGraphs: {
      'practice-notes': {
        totalTriples: 300,
        distinctSubjects: 20,
        classCounts: { PracticeNote: liveLocal.entities.PracticeNote },
        duplicateHashes: [],
      },
    },
  };
  const mcpClean = {
    mcpUrl: 'https://mcp.example.invalid/mcp',
    toolCount: 36,
    listTopics: {
      totalProtocols: liveLocal.entities.ClinicalProtocol,
      totalGuidelines: liveLocal.entities.ClinicalGuideline,
      totalClinicalEvidence: liveLocal.entities.ClinicalEvidenceItem,
      totalDrugReferences: liveLocal.entities.DrugReferenceEntry,
      totalDrugInteractions: liveLocal.entities.InteractionPair,
      totalLactationPregnancy: liveLocal.entities.LactationPregnancyProfile,
      totalPediatricDosingRules: liveLocal.entities.PediatricDosingRule,
      totalRenalHepaticDosingRules: liveLocal.entities.RenalHepaticDosingRule,
      totalCounterMatrixItems: liveLocal.entities.DosageFormSafetyRule
        + liveLocal.entities.OpenedProductStabilityRule
        + liveLocal.entities.InhalerDevicePlatform
        + liveLocal.entities.TopicalSteroidRule,
      totalLabIntervals: liveLocal.entities.LabInterval,
      totalLabRequisitions: liveLocal.entities.LabRequisitionTest,
      totalLabFollowUpPanels: liveLocal.entities.LabFollowUpPanel,
      totalPiqVaccines: liveLocal.entities.PiqVaccine,
      totalTravelDestinations: liveLocal.entities.TravelDestination,
      totalSafetyAlerts: liveLocal.entities.SafetyAlert,
      totalBillingActs: liveLocal.entities.BillingAct,
      totalBillingItems: liveLocal.entities.BillingItem,
      totalProfessionalActivities: liveLocal.entities.ProfessionalActivity,
      totalPracticeQuestions: liveLocal.entities.PracticeQuestion,
      totalPracticeNotes: liveLocal.entities.PracticeNote,
    },
    listGuidelines: {
      total: liveLocal.entities.ClinicalGuideline,
      returnedCount: Math.min(liveLocal.entities.ClinicalGuideline, 100),
      limit: 100,
    },
    listClinicalEvidence: {
      total: liveLocal.entities.ClinicalEvidenceItem,
      returnedCount: Math.min(liveLocal.entities.ClinicalEvidenceItem, 100),
      limit: 100,
    },
    searchProtocols: {
      total: liveLocal.entities.ClinicalProtocol,
      returnedCount: Math.min(liveLocal.entities.ClinicalProtocol, 100),
      limit: 100,
    },
  };

  const passReport = compareSwmParity({ local: liveLocal, swm: swmClean, mcp: mcpClean });
  assert.equal(passReport.ok, true, JSON.stringify(passReport.mismatches));
  assert.equal(passReport.mismatches.length, 0);

  // Detect silent truncation (25 guidelines returned out of 33+) AND duplicate sha256 hash
  const swmWithDup = structuredClone(swmClean);
  swmWithDup.duplicateHashes = [{ subject: 'https://pharmasoins.ca/ka/guideline/g1', predicate: 'guidelineSha256', hashCount: 2 }];
  const mcpTruncated = structuredClone(mcpClean);
  mcpTruncated.listGuidelines.total = 25;
  mcpTruncated.listGuidelines.returnedCount = 25;

  const failReport = compareSwmParity({ local: liveLocal, swm: swmWithDup, mcp: mcpTruncated });
  assert.equal(failReport.ok, false);
  assert.ok(failReport.mismatches.some((m) => m.scope === 'swm-duplicates'));
  assert.ok(failReport.mismatches.some((m) => m.key === 'list_guidelines.total'));

  // Reject unsafe SSH hosts before invoking ssh
  assert.throws(
    () => queryRemoteSwmParity({ host: '-oProxyCommand=evil', graphId: 'pharmasoins' }),
    /Invalid SSH host/,
  );
});
