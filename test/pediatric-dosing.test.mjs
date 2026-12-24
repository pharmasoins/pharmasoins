import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PEDIATRIC_DOSING_V1_SCHEMA_VERSION,
  summarizePediatricDosingCatalog,
  validatePediatricDosingCatalog,
} from '../clinical/shared/pediatric-dosing.mjs';
import { auditPediatricDosingDoc } from '../scripts/audit-clinical-evidence.mjs';
import {
  compileAll,
  compilePediatricDosingToTriples,
} from '../scripts/compile-protocols-to-dkg.mjs';
import {
  clearPharmasoinsGraphCache,
  lookupPediatricDosing,
  searchClinicalKnowledge,
} from '../pharmasoins-graph.mjs';
import { compactPediatricDosingForPrompt, fetchClinicalKnowledgeContext } from '../clinical/shared/dkg-rag.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACK_PATH = path.join(ROOT, 'protocols', 'pediatric-dosing', 'quebec-pediatric-dosing-and-bud.json');
const PS = 'https://pharmasoins.ca/ontology#';

function clonePack() {
  return JSON.parse(fs.readFileSync(PACK_PATH, 'utf8'));
}

function buildMockSparqlForPedDose(doc) {
  const baseUri = `https://pharmasoins.ca/ka/pediatric-dosing/${doc.id}`;
  return async (_method, _path, body) => {
    const q = String(body?.sparql || '');
    if (q.includes('?r a ps:PediatricDosingRule') && q.includes('dcterms:identifier ?id')) {
      return {
        results: {
          bindings: doc.rules.map((r) => ({
            r: { value: `${baseUri}#rule/${r.id}` },
            id: { value: r.id },
            category: { value: r.category },
            minAge: { value: String(r.minAgeMonths) },
            ...(r.reconstitutionBud.budDays !== null ? { budDays: { value: String(r.reconstitutionBud.budDays) } } : {}),
            storageMode: { value: r.reconstitutionBud.storageMode },
            ...(r.fdaSetId ? { fdaSetId: { value: r.fdaSetId } } : {}),
            ...(r.fdaEffectiveTime ? { fdaTime: { value: r.fdaEffectiveTime } } : {}),
            retrievedAt: { value: r.retrievedAt },
            ttlDays: { value: String(r.ttlDays) },
          })),
        },
      };
    }
    if (q.includes('?r a ps:PediatricDosingRule') && q.includes('VALUES ?pred {')) {
      const bindings = [];
      for (const r of doc.rules) {
        const uri = `${baseUri}#rule/${r.id}`;
        const addLoc = (pred, val) => {
          if (!val) return;
          bindings.push({ r: { value: uri }, pred: { value: `${PS}${pred}` }, val: { value: val.fr, 'xml:lang': 'fr' } });
          bindings.push({ r: { value: uri }, pred: { value: `${PS}${pred}` }, val: { value: val.en, 'xml:lang': 'en' } });
        };
        addLoc('inn', r.drugName);
        addLoc('indication', r.indication);
        addLoc('weightBasedDose', r.weightBasedDose);
        addLoc('maxSingleDose', r.maxSingleDose);
        addLoc('maxDailyCap', r.maxDailyCap);
        addLoc('storageInstructions', r.reconstitutionBud.storageInstructions);
        if (r.concentrationSafetyWarning) addLoc('concentrationSafetyWarning', r.concentrationSafetyWarning);
        addLoc('counselingNotes', r.counselingNotes);
        if (r.healthCanadaDivergenceNote) addLoc('healthCanadaDivergenceNote', r.healthCanadaDivergenceNote);
        if (r.quebecContextNote) addLoc('quebecContextNote', r.quebecContextNote);
        if (r.sourceQuote) bindings.push({ r: { value: uri }, pred: { value: `${PS}sourceQuote` }, val: { value: r.sourceQuote } });
        for (const c of r.canadianConcentrations ?? []) bindings.push({ r: { value: uri }, pred: { value: `${PS}canadianConcentration` }, val: { value: c } });
        for (const a of r.aliases ?? []) bindings.push({ r: { value: uri }, pred: { value: `${PS}keyword` }, val: { value: a } });
        for (const pid of r.relatedProtocolIds ?? []) bindings.push({ r: { value: uri }, pred: { value: `${PS}relatedProtocolId` }, val: { value: pid } });
        for (const lc of r.relatedLabIntervalCodes ?? []) bindings.push({ r: { value: uri }, pred: { value: `${PS}relatedLabIntervalCode` }, val: { value: lc } });
      }
      return { results: { bindings } };
    }
    if (q.includes('?e a ps:PediatricHardExclusion')) {
      const bindings = [];
      for (const ex of doc.hardExclusions ?? []) {
        const uri = `${baseUri}#exclusion/${ex.id}`;
        bindings.push({ e: { value: uri }, id: { value: ex.id }, pred: { value: 'http://www.w3.org/2000/01/rdf-schema#label' }, val: { value: ex.drugOrProduct.fr, 'xml:lang': 'fr' } });
        bindings.push({ e: { value: uri }, id: { value: ex.id }, pred: { value: 'http://www.w3.org/2000/01/rdf-schema#label' }, val: { value: ex.drugOrProduct.en, 'xml:lang': 'en' } });
        bindings.push({ e: { value: uri }, id: { value: ex.id }, pred: { value: `${PS}exclusionCondition` }, val: { value: ex.minAgeOrExclusion.fr, 'xml:lang': 'fr' } });
        bindings.push({ e: { value: uri }, id: { value: ex.id }, pred: { value: `${PS}exclusionCondition` }, val: { value: ex.minAgeOrExclusion.en, 'xml:lang': 'en' } });
      }
      return { results: { bindings } };
    }
    if (q.includes('?r ps:hasCitation')) {
      const bindings = [];
      for (const r of doc.rules) {
        const uri = `${baseUri}#rule/${r.id}`;
        for (const c of r.citations ?? []) {
          bindings.push({
            r: { value: uri },
            c: { value: `${uri}/citation/${c.id}` },
            authority: { value: c.authority },
            title: { value: c.title },
            url: { value: c.url },
            date: { value: c.publishedDate },
            sourceId: { value: c.sourceId },
            licenceTag: { value: c.licenceTag },
          });
        }
      }
      return { results: { bindings } };
    }
    return { results: { bindings: [] } };
  };
}

test('quebec-pediatric-dosing-and-bud.json validates cleanly with all 28 core drugs, Canadian traps, BUD rules, and hard exclusions', () => {
  const doc = clonePack();
  const res = validatePediatricDosingCatalog(doc);
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.equal(doc.schemaVersion, PEDIATRIC_DOSING_V1_SCHEMA_VERSION);
  assert.equal(doc.verificationStatus, 'community-proposed');
  assert.equal(doc.provenance.curationMode, 'automatically curated; not human verified');

  const summary = summarizePediatricDosingCatalog(doc);
  assert.equal(summary.totalRules, 28);
  assert.equal(summary.withSourceQuote, 28);
  assert.ok(summary.maxSourceQuoteLength <= 240);
  assert.equal(doc.hardExclusions.length, 6);

  const byId = new Map(doc.rules.map((r) => [r.id, r]));

  // Canadian concentration traps
  const acet = byId.get('acetaminophen');
  assert.ok(acet.canadianConcentrations.some((c) => c.includes('80 mg/mL')));
  assert.ok(acet.canadianConcentrations.some((c) => c.includes('160 mg/5 mL')));
  assert.ok(acet.aliases.includes('tylenol nourrisson'));
  assert.match(acet.counselingNotes.en, /1-800-463-5060/);
  assert.match(acet.counselingNotes.en, /< 3 months/);

  // Stage 4 polish regression assertions
  assert.match(byId.get('oral-rehydration-solution').sourceQuote, /oral rehydration therapy/i);
  assert.doesNotMatch(byId.get('amoxicillin-clavulanate').sourceQuote, /600 mg\/42\.9 mg/);
  assert.ok(byId.get('amoxicillin-clavulanate').weightBasedDose.en.length <= 180);
  assert.ok(byId.get('amoxicillin-clavulanate').weightBasedDose.fr.length <= 180);
  assert.doesNotMatch(byId.get('dexamethasone-oral').sourceQuote, /we l -established/);

  const ibu = byId.get('ibuprofen');
  assert.equal(ibu.minAgeMonths, 6);
  assert.ok(ibu.canadianConcentrations.some((c) => c.includes('40 mg/mL')));
  assert.ok(ibu.canadianConcentrations.some((c) => c.includes('100 mg/5 mL')));

  const clav = byId.get('amoxicillin-clavulanate');
  assert.match(clav.concentrationSafetyWarning.en, /14:1/);
  assert.match(clav.concentrationSafetyWarning.en, /NOT standardly marketed in Canada/i);
  assert.equal(clav.reconstitutionBud.storageMode, 'refrigerate-only');
  assert.equal(clav.reconstitutionBud.budDays, 7);
  assert.match(clav.reconstitutionBud.storageInstructions.en, /10 DAYS/);

  const pred = byId.get('prednisolone-oral');
  assert.equal(pred.reconstitutionBud.storageMode, 'room-temp-do-not-refrigerate');
  assert.match(pred.concentrationSafetyWarning.en, /5 mg\/5 mL/);
  assert.match(pred.concentrationSafetyWarning.en, /15 mg\/5 mL/);

  // DO NOT REFRIGERATE antibiotics
  assert.equal(byId.get('clarithromycin').reconstitutionBud.storageMode, 'room-temp-do-not-refrigerate');
  assert.equal(byId.get('clindamycin').reconstitutionBud.storageMode, 'room-temp-do-not-refrigerate');

  // Dual storage BUDs
  assert.equal(byId.get('amoxicillin').reconstitutionBud.budDays, 14);
  assert.equal(byId.get('oseltamivir').reconstitutionBud.budDays, 17);
  assert.equal(byId.get('azithromycin').reconstitutionBud.budDays, 10);
  assert.equal(byId.get('oral-rehydration-solution').reconstitutionBud.budDays, 2);

  // Vitamin D3 trap & diphenhydramine safety
  assert.match(byId.get('vitamin-d3-infant').concentrationSafetyWarning.en, /400 IU\/DROP/);
  assert.match(byId.get('vitamin-d3-infant').concentrationSafetyWarning.en, /400 IU\/mL/);
  assert.equal(byId.get('diphenhydramine').minAgeMonths, 24);
  assert.match(byId.get('diphenhydramine').concentrationSafetyWarning.en, /NEVER give for pediatric sleep/i);

  // Zero RAMQ billing acts on OTC/NHP items
  for (const otcId of ['acetaminophen', 'ibuprofen', 'vitamin-d3-infant', 'oral-rehydration-solution', 'peg3350', 'diphenhydramine']) {
    assert.deepEqual(byId.get(otcId).relatedBillingActIds, [], `${otcId} should have zero RAMQ billing links`);
  }

  // Zero cite-only verbatim quotes & full registry audit
  const regMap = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols/sources/registry.json'), 'utf8')).sources.map((s) => [s.id, s]));
  const auditRes = auditPediatricDosingDoc(doc, { sourceRegistryMap: regMap });
  assert.equal(auditRes.ok, true, auditRes.errors.join('\n'));
});

test('validator allowlists CAPQ 1-800-463-5060 while rejecting arbitrary personal phones and PharmaSoins casing', () => {
  const doc = clonePack();
  doc.rules[0].counselingNotes.en = 'Overdose hotline: 1-800-463-5060 (CAPQ)';
  assert.equal(validatePediatricDosingCatalog(doc).ok, true);

  doc.rules[0].counselingNotes.en = 'Personal mobile: 514-555-0199';
  const badPhone = validatePediatricDosingCatalog(doc);
  assert.equal(badPhone.ok, false);
  assert.match(badPhone.errors.join('\n'), /phone/i);

  doc.rules[0].counselingNotes.en = 'PharmaSoins synthetic check';
  const badBrand = validatePediatricDosingCatalog(doc);
  assert.equal(badBrand.ok, false);
  assert.match(badBrand.errors.join('\n'), /lowercase "s"/i);
});

test('lookupPediatricDosing resolves Canadian brands and prevents cross-drug false positives', async () => {
  clearPharmasoinsGraphCache();
  const doc = clonePack();
  const req = buildMockSparqlForPedDose(doc);

  const clav = await lookupPediatricDosing({ drug: 'Clavulin', language: 'en', request: req });
  assert.deepEqual(clav.items.map((x) => x.id), ['amoxicillin-clavulanate']);

  const amox = await lookupPediatricDosing({ drug: 'amoxicillin', language: 'en', request: req });
  assert.deepEqual(amox.items.map((x) => x.id), ['amoxicillin']);

  const clar = await lookupPediatricDosing({ drug: 'clarithromycin', language: 'en', request: req });
  assert.deepEqual(clar.items.map((x) => x.id), ['clarithromycin']);

  const clin = await lookupPediatricDosing({ drug: 'clindamycin', language: 'en', request: req });
  assert.deepEqual(clin.items.map((x) => x.id), ['clindamycin']);

  const ceph = await lookupPediatricDosing({ drug: 'cephalexin', language: 'en', request: req });
  assert.deepEqual(ceph.items.map((x) => x.id), ['cephalexin']);

  const pediapred = await lookupPediatricDosing({ drug: 'Pediapred', language: 'en', request: req });
  assert.deepEqual(pediapred.items.map((x) => x.id), ['prednisolone-oral']);

  const dnr = await lookupPediatricDosing({ storageMode: 'room-temp-do-not-refrigerate', language: 'en', request: req });
  assert.deepEqual(dnr.items.map((x) => x.id).sort(), ['clarithromycin', 'clindamycin', 'prednisolone-oral']);
  assert.equal(dnr.hardExclusions.length, 6);

  // PHI rejection
  await assert.rejects(() => lookupPediatricDosing({ query: 'AAAA01010101', request: req }));

  // Semantic search + RAG compaction <= 4,000 chars preserving safety/BUD/911/811/unverified label
  const sem = await searchClinicalKnowledge({ query: 'pediatrique clarithromycine', language: 'fr', request: req });
  assert.ok(sem.matchedPediatricDosing.some((x) => x.id === 'clarithromycin'));

  const compacted = compactPediatricDosingForPrompt(sem.matchedPediatricDosing[0]);
  assert.ok(compacted.emergencyNotice.includes('911') && compacted.emergencyNotice.includes('811'));
  assert.equal(compacted.curationLabel, 'automatically curated; not human verified');
  assert.equal(compacted.reconstitutionStorage, 'room-temp-do-not-refrigerate');
  assert.match(compacted.hardExclusions, /codeine\/tramadol <18y/);
  assert.match(compacted.hardExclusions, /fever <3mo = ED\/911/);

  const tylNour = await lookupPediatricDosing({ drug: 'tylenol nourrisson', language: 'fr', request: req });
  assert.deepEqual(tylNour.items.map((x) => x.id), ['acetaminophen']);

  const rag = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
    scrubbed: { locale: 'fr', category: 'pediatrique', motif: 'pediatrique suspension clarithromycine Clavulin' },
    fetchImpl: async () => new Response(JSON.stringify({
      contextGraphId: 'pharmasoins',
      matchedPediatricDosing: clav.items.concat(clar.items),
      warning: 'Automatically curated; not human verified.',
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  assert.ok(rag);
  assert.ok(rag.knowledgeMeta.pediatricDosingCount >= 1);
  assert.ok(JSON.stringify(rag.promptBlock).length <= 4000);
  assert.equal(rag.promptBlock.curationNotice, 'automatically curated; not human verified');
  assert.ok(rag.promptBlock.pediatricDosing[0].emergencyNotice.includes('911') && rag.promptBlock.pediatricDosing[0].emergencyNotice.includes('811'));
  assert.equal(rag.promptBlock.pediatricDosing[0].curationLabel, 'automatically curated; not human verified');
});

test('local .nt compiler emits deterministic licence/provenance/hard-exclusion triples and HTTP /api/pediatric-dosing works', async () => {
  const doc = clonePack();
  const triples = compilePediatricDosingToTriples(doc);
  assert.ok(triples.length > 900);
  assert.ok(triples.some((t) => t.includes('PediatricDosingRule>')));
  assert.ok(triples.some((t) => t.includes('PediatricHardExclusion>')));
  assert.ok(triples.some((t) => t.includes('licenceTag')));
  assert.ok(triples.some((t) => t.includes('automatically curated; not human verified')));

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-pd-nt-'));
  try {
    const compiled = compileAll({ root: ROOT, outDir: tmpOut, onlyPediatricDosing: true });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, 'pediatric-dosing-quebec-pediatric-dosing-and-bud');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }

  const app = createApp({ readerToken: 'pd-test-reader', ownerToken: 'pd-test-owner', publicRead: false });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const port = server.address().port;
    const unauth = await fetch(`http://127.0.0.1:${port}/api/pediatric-dosing?drug=amoxicillin`);
    assert.equal(unauth.status, 401);
    const badStorage = await fetch(`http://127.0.0.1:${port}/api/pediatric-dosing?storageMode=invalid`, {
      headers: { authorization: 'Bearer pd-test-reader' },
    });
    assert.equal(badStorage.status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
