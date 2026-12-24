import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  RENAL_HEPATIC_DOSING_V1_SCHEMA_VERSION,
  VALID_SADMANS_LETTERS,
  summarizeRenalHepaticDosingCatalog,
  validateRenalHepaticDosingCatalog,
} from '../clinical/shared/renal-hepatic-dosing.mjs';
import { auditRenalHepaticDosingDoc } from '../scripts/audit-clinical-evidence.mjs';
import {
  compileAll,
  compileRenalHepaticDosingToTriples,
} from '../scripts/compile-protocols-to-dkg.mjs';
import {
  clearPharmasoinsGraphCache,
  lookupRenalHepaticDosing,
  searchClinicalKnowledge,
} from '../pharmasoins-graph.mjs';
import {
  compactRenalHepaticDosingForPrompt,
  compactSickDayRuleForPrompt,
  fetchClinicalKnowledgeContext,
} from '../clinical/shared/dkg-rag.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACK_PATH = path.join(ROOT, 'protocols', 'renal-hepatic-dosing', 'quebec-renal-hepatic-sadmans.json');
const PS = 'https://pharmasoins.ca/ontology#';

function clonePack() {
  return JSON.parse(fs.readFileSync(PACK_PATH, 'utf8'));
}

function nums(s) {
  return [...String(s || '').replace(/[\u00A0\u202F ]+(?=\d{3}\b)/g, '').replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/(\d),(\d)/g, '$1.$2').matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]).sort().join(',');
}

function buildMockSparqlForRenalHep(doc) {
  const baseUri = `https://pharmasoins.ca/ka/renal-hepatic-dosing/${doc.id}`;
  return async (_method, _path, body) => {
    const q = String(body?.sparql || '');
    if (q.includes('?r a ps:RenalHepaticDosingRule') && q.includes('dcterms:identifier ?id')) {
      return {
        results: {
          bindings: doc.rules.map((r) => ({
            r: { value: `${baseUri}#rule/${r.id}` },
            id: { value: r.id },
            category: { value: r.category },
            organDomain: { value: r.organDomain },
            renalMetric: { value: r.renalMetric },
            ...(r.sadmansLetter ? { sadmansLetter: { value: r.sadmansLetter } } : {}),
            ...(r.fdaSetId ? { fdaSetId: { value: r.fdaSetId } } : {}),
            ...(r.fdaEffectiveTime ? { fdaTime: { value: r.fdaEffectiveTime } } : {}),
            retrievedAt: { value: r.retrievedAt },
            ttlDays: { value: String(r.ttlDays) },
          })),
        },
      };
    }
    if (q.includes('?r a ps:RenalHepaticDosingRule') && q.includes('VALUES ?pred {')) {
      const bindings = [];
      for (const r of doc.rules) {
        const uri = `${baseUri}#rule/${r.id}`;
        const addLoc = (pred, val) => {
          if (!val) return;
          bindings.push({ r: { value: uri }, pred: { value: `${PS}${pred}` }, val: { value: val.fr, 'xml:lang': 'fr' } });
          bindings.push({ r: { value: uri }, pred: { value: `${PS}${pred}` }, val: { value: val.en, 'xml:lang': 'en' } });
        };
        addLoc('inn', r.drugName);
        addLoc('drugClass', r.drugClass);
        addLoc('renalContraindicationCutoff', r.renalContraindicationCutoff);
        addLoc('hepaticChildPughGuidance', r.hepaticChildPughGuidance);
        addLoc('dialysisNote', r.dialysisNote);
        if (r.saferAlternative) addLoc('saferAlternative', r.saferAlternative);
        if (r.neverAbruptlyStopWarning) addLoc('neverAbruptlyStopWarning', r.neverAbruptlyStopWarning);
        if (r.healthCanadaDivergenceNote) addLoc('healthCanadaDivergenceNote', r.healthCanadaDivergenceNote);
        if (r.quebecContextNote) addLoc('quebecContextNote', r.quebecContextNote);
        addLoc('emergencyGuidance', r.emergencyGuidance);
        bindings.push({ r: { value: uri }, pred: { value: `${PS}renalDosingTiers` }, val: { value: JSON.stringify(r.renalDosingTiers) } });
        if (r.sourceQuote) bindings.push({ r: { value: uri }, pred: { value: `${PS}sourceQuote` }, val: { value: r.sourceQuote } });
        for (const a of r.aliases ?? []) bindings.push({ r: { value: uri }, pred: { value: `${PS}keyword` }, val: { value: a } });
        for (const pid of r.relatedProtocolIds ?? []) bindings.push({ r: { value: uri }, pred: { value: `${PS}relatedProtocolId` }, val: { value: pid } });
        for (const lc of r.relatedLabIntervalCodes ?? []) bindings.push({ r: { value: uri }, pred: { value: `${PS}relatedLabIntervalCode` }, val: { value: lc } });
      }
      return { results: { bindings } };
    }
    if (q.includes('?s a ps:SickDayRule') && q.includes('dcterms:identifier ?id')) {
      return {
        results: {
          bindings: doc.sickDayRules.map((s) => ({
            s: { value: `${baseUri}#sick-day/${s.id}` },
            id: { value: s.id },
            sadmansLetter: { value: s.sadmansLetter },
            ...(s.fdaSetId ? { fdaSetId: { value: s.fdaSetId } } : {}),
            ...(s.fdaEffectiveTime ? { fdaTime: { value: s.fdaEffectiveTime } } : {}),
            retrievedAt: { value: s.retrievedAt },
            ttlDays: { value: String(s.ttlDays) },
          })),
        },
      };
    }
    if (q.includes('?s a ps:SickDayRule') && q.includes('VALUES ?pred {')) {
      const bindings = [];
      for (const s of doc.sickDayRules) {
        const uri = `${baseUri}#sick-day/${s.id}`;
        const addLoc = (pred, val) => {
          if (!val) return;
          bindings.push({ s: { value: uri }, pred: { value: pred.startsWith('http') ? pred : `${PS}${pred}` }, val: { value: val.fr, 'xml:lang': 'fr' } });
          bindings.push({ s: { value: uri }, pred: { value: pred.startsWith('http') ? pred : `${PS}${pred}` }, val: { value: val.en, 'xml:lang': 'en' } });
        };
        addLoc('http://www.w3.org/2000/01/rdf-schema#label', s.drugClassLabel);
        addLoc('sadmansHoldTriggers', s.holdTriggers);
        addLoc('sadmansRestartGuidance', s.restartGuidance);
        addLoc('counselingNotes', s.specialWarnings);
        if (s.euglycemicDkaWarning) addLoc('euglycemicDkaWarning', s.euglycemicDkaWarning);
        addLoc('emergencyGuidance', s.emergencyGuidance);
        if (s.sourceQuote) bindings.push({ s: { value: uri }, pred: { value: `${PS}sourceQuote` }, val: { value: s.sourceQuote } });
        for (const d of s.exemplarDrugs ?? []) bindings.push({ s: { value: uri }, pred: { value: `${PS}inn` }, val: { value: d } });
        for (const a of s.aliases ?? []) bindings.push({ s: { value: uri }, pred: { value: `${PS}keyword` }, val: { value: a } });
      }
      return { results: { bindings } };
    }
    if (q.includes('ps:hasCitation')) {
      const bindings = [];
      for (const r of doc.rules) {
        const uri = `${baseUri}#rule/${r.id}`;
        for (const c of r.citations ?? []) {
          bindings.push({
            r: { value: uri }, c: { value: `${uri}/citation/${c.id}` },
            authority: { value: c.authority }, title: { value: c.title }, url: { value: c.url },
            date: { value: c.publishedDate }, sourceId: { value: c.sourceId }, licenceTag: { value: c.licenceTag },
          });
        }
      }
      for (const s of doc.sickDayRules) {
        const uri = `${baseUri}#sick-day/${s.id}`;
        for (const c of s.citations ?? []) {
          bindings.push({
            s: { value: uri }, c: { value: `${uri}/citation/${c.id}` },
            authority: { value: c.authority }, title: { value: c.title }, url: { value: c.url },
            date: { value: c.publishedDate }, sourceId: { value: c.sourceId }, licenceTag: { value: c.licenceTag },
          });
        }
      }
      return { results: { bindings } };
    }
    return { results: { bindings: [] } };
  };
}

test('quebec-renal-hepatic-sadmans.json validates cleanly with 53 rules, 7 SADMANS classes, exact SI/HC guardrails, and FR/EN numeric parity', () => {
  const doc = clonePack();
  const res = validateRenalHepaticDosingCatalog(doc);
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.equal(doc.schemaVersion, RENAL_HEPATIC_DOSING_V1_SCHEMA_VERSION);
  assert.equal(doc.verificationStatus, 'community-proposed');
  assert.equal(doc.provenance.curationMode, 'automatically curated; not human verified');
  assert.match(doc.disclaimer.en, /NOT an automated patient-specific dosing calculator/i);
  assert.match(doc.disclaimer.fr, /911/);
  assert.match(doc.disclaimer.fr, /811/);

  const summary = summarizeRenalHepaticDosingCatalog(doc);
  assert.equal(summary.totalRules, 53);
  assert.equal(summary.totalSickDayRules, 7);
  assert.ok(summary.maxSourceQuoteLength <= 240);

  const byId = new Map(doc.rules.map((r) => [r.id, r]));

  // Mandatory Gate 2 clinical pass standards
  assert.equal(byId.get('apixaban').renalMetric, 'cockcroft-gault-crcl');
  assert.match(byId.get('apixaban').renalDosingTiers[0].guidance.en, /133 µmol\/L/);
  assert.match(byId.get('rivaroxaban').hepaticChildPughGuidance.en, /Child-Pugh B and C/);
  assert.match(byId.get('dabigatran').healthCanadaDivergenceNote.en, /110 mg BID/);
  assert.match(byId.get('dabigatran').healthCanadaDivergenceNote.en, /75 mg BID/);
  assert.match(byId.get('edoxaban').renalContraindicationCutoff.en, /> 95 mL\/min/);
  assert.match(byId.get('nirmatrelvir-ritonavir').healthCanadaDivergenceNote.en, /< 30/);
  assert.match(byId.get('metformin').renalDosingTiers[1].guidance.en, /1,000 mg\/day/);
  assert.match(byId.get('nitrofurantoin').renalContraindicationCutoff.en, /< 30 mL\/min/);
  assert.match(byId.get('empagliflozin').renalContraindicationCutoff.en, />= 20/);
  assert.match(byId.get('canagliflozin').healthCanadaDivergenceNote.en, /exclude.*heart failure/i);
  assert.equal(byId.get('finerenone').fdaSetId, 'fc726765-5d5a-4d6e-b037-b847bda9fb7c');
  assert.match(byId.get('acetaminophen').hepaticChildPughGuidance.en, /2,000 mg\/day/);
  assert.match(byId.get('domperidone').hepaticChildPughGuidance.en, /Child-Pugh B and C/);
  assert.match(byId.get('domperidone').healthCanadaDivergenceNote.en, /Sept 2023 SSR/);
  assert.equal(byId.get('gliclazide').sourceQuote, null);
  assert.match(byId.get('glyburide').renalContraindicationCutoff.en, /50–60/);
  assert.match(byId.get('baclofen').renalContraindicationCutoff.en, /< 30/);
  assert.match(byId.get('sotalol').renalContraindicationCutoff.en, /< 40/);
  assert.match(byId.get('atenolol').renalDosingTiers[1].guidance.en, /50 mg\/day/);
  assert.match(byId.get('sitagliptin').renalDosingTiers[2].guidance.en, /25 mg OD/);
  assert.match(byId.get('metronidazole').hepaticChildPughGuidance.en, /50%/);
  assert.match(byId.get('rosuvastatin').renalContraindicationCutoff.en, /10 mg\/day/);
  assert.match(byId.get('morphine').renalContraindicationCutoff.en, /M3G\/M6G/);
  assert.match(byId.get('lithium').emergencyGuidance.en, /1\.5 mmol\/L/);

  // OTC billing hygiene
  for (const otcId of ['acetaminophen', 'famotidine', 'nsaids-oral']) {
    assert.deepEqual(byId.get(otcId).relatedBillingActIds, [], `${otcId} must have zero RAMQ billing links`);
  }
  assert.deepEqual(doc.sickDayRules.find((s) => s.sadmansLetter === 'N-nsaid').relatedBillingActIds, []);

  // All 7 SADMANS classes & key warnings
  assert.deepEqual(doc.sickDayRules.map((s) => s.sadmansLetter).sort(), [...VALID_SADMANS_LETTERS].sort());
  assert.match(doc.sickDayRules.find((s) => s.sadmansLetter === 'S-sglt2i').euglycemicDkaWarning.en, /11–14 mmol\/L/);
  assert.match(doc.sickDayRules.find((s) => s.sadmansLetter === 'D-diuretic').restartGuidance.en, /2 kg/);
  assert.match(doc.sickDayRules.find((s) => s.sadmansLetter === 'M-metformin').specialWarnings.en, /NEVER stop basal insulin/);

  // Exact FR/EN numeric parity across rules and sick-day rules
  for (const r of doc.rules) {
    for (const f of ['renalContraindicationCutoff', 'hepaticChildPughGuidance', 'dialysisNote']) {
      assert.equal(nums(r[f].fr), nums(r[f].en), `numeric mismatch on ${r.id}.${f}`);
    }
  }
  for (const sd of doc.sickDayRules) {
    for (const f of ['holdTriggers', 'restartGuidance', 'specialWarnings']) {
      assert.equal(nums(sd[f].fr), nums(sd[f].en), `numeric mismatch on ${sd.id}.${f}`);
    }
  }

  // Registry cross-check (zero cite-only quotes, kdigo apex only)
  const regMap = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols/sources/registry.json'), 'utf8')).sources.map((s) => [s.id, s]));
  const auditRes = auditRenalHepaticDosingDoc(doc, { sourceRegistryMap: regMap });
  assert.equal(auditRes.ok, true, auditRes.errors.join('\n'));
});

test('validator rejects PHI, arbitrary phones, forbidden domains, missing calculator disclaimer, and PharmaSoins casing', () => {
  const doc = clonePack();
  doc.disclaimer.en = 'Automatically curated; not human verified. 911 / 811.';
  assert.equal(validateRenalHepaticDosingCatalog(doc).ok, false);

  const doc2 = clonePack();
  doc2.rules[0].quebecContextNote.en = 'Visit cps.pharmacists.ca PharmaSoins 514-555-0199';
  const bad = validateRenalHepaticDosingCatalog(doc2);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join('\n'), /forbidden domain/i);
  assert.match(bad.errors.join('\n'), /lowercase "s"/i);
  assert.match(bad.errors.join('\n'), /phone/i);
});

test('lookupRenalHepaticDosing resolves Canadian brands and prevents all 8 mandatory cross-drug false positives', async () => {
  clearPharmasoinsGraphCache();
  const doc = clonePack();
  const req = buildMockSparqlForRenalHep(doc);

  const pairs = [
    ['metformin', 'metformin'],
    ['metronidazole', 'metronidazole'],
    ['glyburide', 'glyburide'],
    ['gliclazide', 'gliclazide'],
    ['rosuvastatin', 'rosuvastatin'],
    ['atorvastatin', 'atorvastatin'],
    ['morphine', 'morphine'],
    ['hydromorphone', 'hydromorphone'],
    ['allopurinol', 'allopurinol'],
    ['clarithromycin', 'clarithromycin'],
    ['sitagliptin', 'sitagliptin'],
    ['simvastatin', 'simvastatin'],
    ['empagliflozin', 'empagliflozin'],
    ['Eliquis', 'apixaban'],
    ['Xarelto', 'rivaroxaban'],
    ['Pradaxa', 'dabigatran'],
    ['Lixiana', 'edoxaban'],
    ['Kerendia', 'finerenone'],
    ['Diamicron', 'gliclazide'],
    ['Januvia', 'sitagliptin'],
    ['Crestor', 'rosuvastatin'],
    ['Lipitor', 'atorvastatin'],
    ['Pepcid', 'famotidine'],
    ['Lovenox', 'enoxaparin'],
    ['Truvada', 'tenofovir-disoproxil-fumarate-emtricitabine'],
  ];
  for (const [query, expectedId] of pairs) {
    const res = await lookupRenalHepaticDosing({ drug: query, language: 'en', request: req });
    assert.deepEqual(res.items.map((x) => x.id), [expectedId], `drug lookup failed for "${query}"`);
  }
  const alb = await lookupRenalHepaticDosing({ drug: 'albuterol', language: 'en', request: req });
  assert.equal(alb.items.length, 0);
  const enal = await lookupRenalHepaticDosing({ drug: 'enalapril', language: 'en', request: req });
  assert.equal(enal.items.length, 0);
  assert.equal(enal.sickDayRules.length, 1);
  assert.equal(enal.sickDayRules[0].sadmansLetter, 'A-acei');
  const clin = await lookupRenalHepaticDosing({ drug: 'clindamycin', language: 'en', request: req });
  assert.equal(clin.items.length, 0);

  // PHI rejection
  await assert.rejects(() => lookupRenalHepaticDosing({ query: 'AAAA01010101', request: req }));

  // Semantic search + RAG compaction <= 4,000 chars preserving cutoffs, DKA, 911/811 & unverified label
  const sem = await searchClinicalKnowledge({ query: 'sadmans egfr empagliflozine', language: 'fr', request: req });
  assert.ok(sem.matchedRenalHepaticDosing.some((x) => x.id === 'empagliflozin'));
  assert.ok(sem.matchedSickDayRules.some((x) => x.sadmansLetter === 'S-sglt2i'));

  const cRh = compactRenalHepaticDosingForPrompt(sem.matchedRenalHepaticDosing[0]);
  assert.equal(cRh.emergencyNotice, '911 / Info-Santé 811');
  assert.equal(cRh.curationLabel, 'automatically curated; not human verified');
  const cSd = compactSickDayRuleForPrompt(sem.matchedSickDayRules[0]);
  assert.match(cSd.euglycemicDkaWarning, /11–14 mmol\/L/);

  const rag = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
    scrubbed: { locale: 'fr', category: 'diabete', motif: 'sadmans egfr empagliflozine' },
    fetchImpl: async () => new Response(JSON.stringify({
      contextGraphId: 'pharmasoins',
      matchedRenalHepaticDosing: sem.matchedRenalHepaticDosing,
      matchedSickDayRules: sem.matchedSickDayRules,
      warning: 'Automatically curated; not human verified.',
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  assert.ok(rag);
  assert.ok(rag.knowledgeMeta.renalHepaticDosingCount >= 1);
  assert.ok(rag.knowledgeMeta.sickDayRuleCount >= 1);
  assert.ok(JSON.stringify(rag.promptBlock).length <= 4000);
  assert.equal(rag.promptBlock.curationNotice, 'automatically curated; not human verified');
});

test('local .nt compiler emits deterministic Wave 2B triples and HTTP /api/renal-hepatic-dosing enforces 401/400', async () => {
  const doc = clonePack();
  const triples = compileRenalHepaticDosingToTriples(doc);
  assert.ok(triples.length > 2500);
  assert.ok(triples.some((t) => t.includes('RenalHepaticDosingRule>')));
  assert.ok(triples.some((t) => t.includes('SickDayRule>')));
  assert.ok(triples.some((t) => t.includes('licenceTag')));
  assert.ok(triples.some((t) => t.includes('automatically curated; not human verified')));

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-rh-nt-'));
  try {
    const compiled = compileAll({ root: ROOT, outDir: tmpOut, onlyRenalHepaticDosing: true });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, 'renal-hepatic-dosing-quebec-renal-hepatic-sadmans');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }

  const app = createApp({ readerToken: 'rh-test-reader', ownerToken: 'rh-test-owner', publicRead: false });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const port = server.address().port;
    const unauth = await fetch(`http://127.0.0.1:${port}/api/renal-hepatic-dosing?drug=metformin`);
    assert.equal(unauth.status, 401);
    const badOrg = await fetch(`http://127.0.0.1:${port}/api/renal-hepatic-dosing?organDomain=invalid`, {
      headers: { authorization: 'Bearer rh-test-reader' },
    });
    assert.equal(badOrg.status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
