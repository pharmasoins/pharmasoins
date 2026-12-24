import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateClinicalGuideline } from '../clinical/shared/guidelines.mjs';
import { validateDrugReferenceCatalog } from '../clinical/shared/drug-references.mjs';
import { validateDrugInteractionCatalog } from '../clinical/shared/drug-interactions.mjs';
import { validateClinicalEvidencePack } from '../clinical/shared/clinical-evidence.mjs';
import { validateLabIntervalCatalog, evaluateLabValue } from '../clinical/shared/lab-intervals.mjs';
import { validateSourceRegistry } from '../clinical/shared/source-registry.mjs';
import {
  compileGuidelineToTriples,
  compileDrugReferencesToTriples,
  compileDrugInteractionsToTriples,
  compileClinicalEvidenceToTriples,
  compileLabIntervalsToTriples,
} from '../scripts/compile-protocols-to-dkg.mjs';
import {
  lookupDrugReference,
  clearPharmasoinsGraphCache,
} from '../pharmasoins-graph.mjs';
import { fetchClinicalKnowledgeContext } from '../clinical/shared/dkg-rag.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const WAVE2EB_GUIDELINES = [
  'protocols/guidelines/guideline-urologie-hbp-vessie-hyperactive.json',
  'protocols/guidelines/guideline-dermatologie-courante.json',
  'protocols/guidelines/guideline-anaphylaxie-epinephrine.json',
  'protocols/guidelines/guideline-ophtalmologie-orl.json',
  'protocols/guidelines/guideline-neurologie-geriatrie-deprescription.json',
];
const DR_PACK = 'protocols/drug-references/urology-derm-eye-neuro-drug-labels.json';
const DDI_PACK = 'protocols/drug-interactions/urology-derm-eye-neuro-interactions.json';
const TRIAL_PACK = 'protocols/clinical-evidence/urology-derm-eye-neuro-landmark-trials.json';
const LABS_PACK = 'protocols/lab-intervals/quebec-si-lab-intervals.json';

const DISCLOSED_NULL_IDS = [
  'bilastine',
  'rupatadine',
  'levodopa-benserazide',
  'pyrantel-pamoate',
];

const OTC_ZERO_BILLING_IDS = [
  'loratadine',
  'fexofenadine',
  'desloratadine',
  'pyrantel-pamoate',
  'ketoconazole',
];

const EXCLUDED_TRAP_IDS = [
  'vibegron',
  'zonisamide',
  'opicapone',
  'istradefylline',
  'netarsudil',
  'albendazole',
  'spinosad',
  'emerade',
  'allerject',
  'vonoprazan',
  'insulin-detemir',
];

function triplesToBindings(triples) {
  return triples.map((line) => {
    const m = /^<([^>]+)>\s+<([^>]+)>\s+(.+)\s+\.$/u.exec(line);
    const s = { value: m[1] };
    const p = { value: m[2] };
    const rawO = m[3];
    if (rawO.startsWith('<')) return { s, p, o: { value: rawO.slice(1, -1) } };
    const langM = /^"(.*)"@([a-z-]+)$/u.exec(rawO);
    if (langM) return { s, p, o: { value: JSON.parse(`"${langM[1]}"`), 'xml:lang': langM[2] } };
    const typeM = /^"(.*)"\^\^<[^>]+>$/u.exec(rawO);
    if (typeM) return { s, p, o: { value: JSON.parse(`"${typeM[1]}"`) } };
    return { s, p, o: { value: JSON.parse(rawO) } };
  });
}

test('Wave 2E-B registry retains 70 sources (4 disabled blockers) and excludes parked clae.org', () => {
  const reg = readJson('protocols/sources/registry.json');
  assert.equal(validateSourceRegistry(reg).ok, true);
  assert.equal(reg.sources.length, 70);
  const byId = new Map(reg.sources.map((s) => [s.id, s]));
  for (const [id, policy] of [
    ['nih-ods', 'waf-challenge'],
    ['nih-niaid', 'disallowed'],
    ['nih-niams', 'disallowed'],
    ['food-allergy-canada', 'waf-challenge'],
  ]) {
    const src = byId.get(id);
    assert.equal(src?.status, 'disabled', `${id} must be disabled`);
    assert.equal(src?.robotsPolicy, policy, `${id} policy mismatch`);
  }
  const raw = JSON.stringify(reg);
  assert.equal(raw.includes('"clae.org"'), false);
  assert.equal(raw.includes('"www.clae.org"'), false);
  assert.equal(raw.includes('"www.claegroup.org"'), false);
});

test('Wave 2E-B Tier 1/2/3 artifacts satisfy Gates 1-3, OPQ scope, LP-L3, zero HOLD refs, and all 7 G3 predicates', () => {
  const G3_PREDS = [
    'licenceTag>',
    'licenceName>',
    'sourceDocument>',
    'hadPrimarySource>',
    'publishedDate>',
    'retrievedAt>',
    'http://purl.org/dc/terms/date>',
  ];
  const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/;

  const assertHygiene = (doc, label) => {
    const raw = JSON.stringify(doc);
    assert.equal(doc.verificationStatus, 'community-proposed', `${label}: verificationStatus`);
    assert.equal(doc.provenance.curationMode, 'automatically curated; not human verified', `${label}: curationMode`);
    assert.equal(doc.provenance.humanVerification, 'unverified', `${label}: humanVerification`);
    assert.equal(/\bPharmaSoins\b/.test(raw), false, `${label}: uppercase-S PharmaSoins`);
    assert.equal(raw.includes('optilab-chum-requisitions'), false, `${label}: held CHUM ref`);
    assert.equal(raw.includes('diabetes-canada-cardiorenal-protection'), false, `${label}: held DC ref`);
    assert.equal(/https:\/\/(?:www\.)?(?:ods\.od\.nih\.gov|niaid\.nih\.gov|niams\.nih\.gov|foodallergycanada\.ca|clae\.org|medlineplus\.gov\/(?:ency|druginfo)|nationalpaincentre\.mcmaster\.ca|guidelines\.diabetes\.ca)/i.test(raw), false, `${label}: blocked/excluded/legacy URL`);
    assert.equal(PHONE_RE.test(raw), false, `${label}: unexpected 10-digit phone pattern`);
  };

  for (const rel of WAVE2EB_GUIDELINES) {
    const doc = readJson(rel);
    assert.equal(validateClinicalGuideline(doc).ok, true, `${rel}: ${validateClinicalGuideline(doc).errors.join('; ')}`);
    assertHygiene(doc, rel);
    assert.equal(doc.emergencyRouting.emergencyNumber, '911');
    assert.equal(doc.emergencyRouting.infoSanteNumber, '811');
    for (const lang of ['fr', 'en']) {
      const lead = doc.emergencyRouting.emergencyGuidance[lang].slice(0, 180);
      assert.ok(lead.includes('911'), `${rel}.${lang}: 911 not front-loaded`);
      assert.ok(lead.includes('811'), `${rel}.${lang}: 811 not front-loaded`);
      if (rel.includes('neurologie-geriatrie-deprescription')) {
        assert.ok(lead.includes('988'), `${rel}.${lang}: 988 not front-loaded`);
        assert.ok(lead.includes('1-866-APPELLE'), `${rel}.${lang}: 1-866-APPELLE not front-loaded`);
        assert.ok(lead.includes('Info-Social 811 (option 2)'), `${rel}.${lang}: Info-Social 811 (option 2) not front-loaded`);
      }
    }
    const nt = compileGuidelineToTriples(doc).join('\n');
    for (const pred of G3_PREDS) assert.equal(nt.includes(pred), true, `${rel} missing G3 ${pred}`);
  }

  // Verify strict OPQ otoscopic & glaucoma diagnostic scope boundaries
  const eyeEar = JSON.stringify(readJson('protocols/guidelines/guideline-ophtalmologie-orl.json'));
  assert.match(eyeEar, /otoscop/i);
  assert.match(eyeEar, /IOP|intraocular pressure|pression intraoculaire/i);

  const dr = readJson(DR_PACK);
  assert.equal(validateDrugReferenceCatalog(dr).ok, true, validateDrugReferenceCatalog(dr).errors.join('; '));
  assertHygiene(dr, DR_PACK);
  assert.equal(dr.entries.length, 50);
  const drMap = new Map(dr.entries.map((e) => [e.id, e]));
  assert.equal(drMap.get('loratadine')?.dpdSampleDins.includes('02243690'), false, 'W2E-B-H1: wrong-ingredient oxymetazoline DIN 02243690 must be excluded from loratadine');
  for (const id of EXCLUDED_TRAP_IDS) assert.equal(drMap.has(id), false, `excluded trap ${id} must not be present`);
  for (const id of OTC_ZERO_BILLING_IDS) {
    assert.deepEqual(drMap.get(id)?.relatedBillingActIds, [], `${id} OTC must have zero RAMQ billing links`);
  }
  let nullCount = 0;
  for (const e of dr.entries) {
    assert.ok(e.dpdSampleDins.length >= 1, `${e.id}: missing live Marketed DPD DIN`);
    if (e.sourceQuote === null) {
      assert.ok(DISCLOSED_NULL_IDS.includes(e.id), `undisclosed null sourceQuote: ${e.id}`);
      nullCount += 1;
    } else {
      assert.ok(e.sourceQuote.length <= 240, `${e.id}: sourceQuote > 240`);
    }
  }
  assert.equal(nullCount, 4);
  const drNt = compileDrugReferencesToTriples(dr).join('\n');
  for (const pred of G3_PREDS) assert.equal(drNt.includes(pred), true, `DR missing G3 ${pred}`);

  const ddi = readJson(DDI_PACK);
  assert.equal(validateDrugInteractionCatalog(ddi).ok, true, validateDrugInteractionCatalog(ddi).errors.join('; '));
  assertHygiene(ddi, DDI_PACK);
  assert.equal(ddi.interactions.length, 10);
  for (const p of ddi.interactions) {
    assert.ok(p.sourceQuote && p.sourceQuote.length <= 240, `${p.id}: sourceQuote missing or > 240`);
  }
  const ddiNt = compileDrugInteractionsToTriples(ddi).join('\n');
  for (const pred of G3_PREDS) assert.equal(ddiNt.includes(pred), true, `DDI missing G3 ${pred}`);

  const trials = readJson(TRIAL_PACK);
  assert.equal(validateClinicalEvidencePack(trials).ok, true, validateClinicalEvidencePack(trials).errors.join('; '));
  assertHygiene(trials, TRIAL_PACK);
  assert.equal(trials.items.length, 10);
  const EXPECTED_PMIDS = ['14681504', '19825505', '23182126', '12049574', '30862377', '33838757', '33838758', '24928805', '22397651', '31233095', '30422193'];
  const trialRaw = JSON.stringify(trials);
  for (const pmid of EXPECTED_PMIDS) assert.ok(trialRaw.includes(pmid), `Missing rubric PMID ${pmid}`);
  for (const it of trials.items) {
    assert.ok(it.sourceQuote && it.sourceQuote.length <= 240, `${it.id}: sourceQuote missing or > 240`);
    assert.notEqual(it.sourceId, 'europe-pmc', `${it.id}: publisher abstract quote forbidden`);
  }
  const trialNt = compileClinicalEvidenceToTriples(trials).join('\n');
  for (const pred of G3_PREDS) assert.equal(trialNt.includes(pred), true, `Trials missing G3 ${pred}`);

  const labs = readJson(LABS_PACK);
  assert.equal(validateLabIntervalCatalog(labs).ok, true, validateLabIntervalCatalog(labs).errors.join('; '));
  assert.equal(labs.intervals.length, 76);
  // LP-L3: zero legacy guidelines.diabetes.ca URLs in quebec-si-lab-intervals.json
  assert.equal(JSON.stringify(labs).includes('guidelines.diabetes.ca'), false, 'LP-L3: legacy guidelines.diabetes.ca must be canonicalized to www.diabetes.ca');
  const psa = labs.intervals.find((i) => i.analyteCode === 'aps_psa');
  assert.ok(psa, 'Missing aps_psa interval');
  assert.equal(psa.panel, 'autres');
  assert.equal(psa.siUnit, 'µg/L');
  assert.equal(evaluateLabValue(psa, { value: 25, unit: 'µg/L' }).status, 'critical-high');
  assert.match(JSON.stringify(psa), /x 2/);
  const labNt = compileLabIntervalsToTriples(labs).join('\n');
  for (const pred of G3_PREDS) assert.equal(labNt.includes(pred), true, `Labs missing G3 ${pred}`);
});

test('Gate 4.3: lookupDrugReference resolves all 17 Wave 2E-B Canadian brands and isolates all 9 LASA pairs via { inn } and { query } across 355 entries', async () => {
  clearPharmasoinsGraphCache();
  const allBindings = [];
  for (const file of fs.readdirSync(path.join(ROOT, 'protocols', 'drug-references')).filter((f) => f.endsWith('.json')).sort()) {
    const doc = readJson(`protocols/drug-references/${file}`);
    allBindings.push(...triplesToBindings(compileDrugReferencesToTriples(doc)));
  }

  const PS = 'https://pharmasoins.ca/ontology#';
  const DCT = 'http://purl.org/dc/terms/';
  const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

  const entries = new Map();
  for (const t of allBindings) {
    if (t.p.value === RDF_TYPE && t.o.value === `${PS}DrugReferenceEntry`) {
      entries.set(t.s.value, { id: '', retrievedAt: '', tags: [] });
    }
  }
  for (const t of allBindings) {
    const rec = entries.get(t.s.value);
    if (!rec) continue;
    if (t.p.value === `${DCT}identifier`) rec.id = t.o.value;
    if (t.p.value === `${PS}retrievedAt`) rec.retrievedAt = t.o.value;
    if ([
      `${PS}inn`, `${PS}alias`, `${PS}therapeuticClass`, `${PS}boxedWarnings`,
      `${PS}renalHepaticDosing`, `${PS}pregnancyLactation`, `${PS}bill67Scope`,
      `${PS}dpdDin`, `${PS}relatedProtocolId`, `${PS}relatedBillingActId`,
    ].includes(t.p.value)) {
      rec.tags.push({ entry: { value: t.s.value }, pred: { value: t.p.value }, val: t.o });
    }
  }
  assert.equal(entries.size, 355);
  const allTagRows = [...entries.values()].flatMap((e) => e.tags);

  const mockReq = async (_m, _p, body) => {
    const q = String(body?.sparql || '');
    if (q.includes('?entry a ps:DrugReferenceEntry') && q.includes('dcterms:identifier ?id')) {
      return {
        result: {
          bindings: [...entries.entries()].map(([uri, e]) => ({
            entry: { value: uri },
            id: { value: e.id },
            retrievedAt: { value: e.retrievedAt },
          })),
        },
      };
    }
    if (q.includes('VALUES ?pred { ps:inn ps:alias')) {
      return { result: { bindings: allTagRows } };
    }
    return { result: { bindings: [] } };
  };

  const BRANDS_17 = [
    ['Myrbetriq', 'mirabegron'],
    ['Blexten', 'bilastine'],
    ['Rupall', 'rupatadine'],
    ['Rosiver', 'ivermectin'],
    ['Stromectol', 'ivermectin'],
    ['Combantrin', 'pyrantel-pamoate'],
    ['Vermox', 'mebendazole'],
    ['EpiPen', 'epinephrine'],
    ['Neffy', 'epinephrine'],
    ['Xalatan', 'latanoprost'],
    ['Xiidra', 'lifitegrast'],
    ['Ciprodex', 'ciprofloxacin-dexamethasone-otic'],
    ['Keppra', 'levetiracetam'],
    ['Prolopa', 'levodopa-benserazide'],
    ['Stalevo', 'entacapone'],
    ['Aricept', 'donepezil'],
    ['Exelon', 'rivastigmine'],
  ];
  for (const [brand, expectedId] of BRANDS_17) {
    const res = await lookupDrugReference({ query: brand, language: 'en', request: mockReq });
    assert.ok(res.items.length >= 1, `Brand "${brand}" returned 0 hits`);
    assert.equal(res.items[0].id, expectedId, `Brand "${brand}" resolved to ${res.items[0].id}, expected ${expectedId}`);
  }

  const LASA_9 = [
    ['tamsulosin', 'topiramate'],
    ['finasteride', 'fluconazole'],
    ['solifenacin', 'silodosin'],
    ['oxybutynin', 'oxycodone'],
    ['clobetasol', 'clobazam'],
    ['latanoprost', 'travoprost'],
    ['levetiracetam', 'levothyroxine'],
    ['ropinirole', 'risperidone'],
    ['donepezil', 'doxepin'],
  ];
  const allIds = new Set([...entries.values()].map((e) => e.id));
  for (const [a, b] of LASA_9) {
    for (const mode of ['inn', 'query']) {
      const resA = await lookupDrugReference({ [mode]: a, language: 'en', request: mockReq });
      const idsA = resA.items.map((x) => x.id);
      if (allIds.has(a)) assert.equal(idsA.includes(a), true, `[${mode}] Expected ${a} in lookup(${a}), got ${idsA}`);
      assert.equal(idsA.includes(b), false, `[${mode}] FALSE POSITIVE: lookup(${a}) returned ${b}`);

      const resB = await lookupDrugReference({ [mode]: b, language: 'en', request: mockReq });
      const idsB = resB.items.map((x) => x.id);
      if (allIds.has(b)) assert.equal(idsB.includes(b), true, `[${mode}] Expected ${b} in lookup(${b}), got ${idsB}`);
      assert.equal(idsB.includes(a), false, `[${mode}] FALSE POSITIVE: lookup(${b}) returned ${a}`);
    }
  }
});

test('Gate 4.4: compacted Wave 2E-B guideline RAG stays <= 4000 chars and retains 911, 811, cutoffs, OPQ scope, and unverified notice', async () => {
  process.env.AIPHARM_READER_TOKEN = process.env.AIPHARM_READER_TOKEN || 'test-reader-token';
  process.env.DKG_API_TOKEN = process.env.DKG_API_TOKEN || 'node-token';
  clearPharmasoinsGraphCache();

  const docs = WAVE2EB_GUIDELINES.map((rel) => readJson(rel));
  const triples = docs.flatMap((d) => triplesToBindings(compileGuidelineToTriples(d)));

  const mockReq = async (_m, _p, body) => {
    const q = String(body?.sparql || '');
    if (q.includes('?guideline a ps:ClinicalGuideline') && q.includes('dcterms:identifier ?id')) {
      return {
        result: {
          bindings: docs.map((d) => ({
            guideline: { value: `https://pharmasoins.ca/ka/guideline/${d.id}` },
            id: { value: d.id },
            title: { value: d.title.en, 'xml:lang': 'en' },
            conditionName: { value: d.conditionName.en, 'xml:lang': 'en' },
            description: { value: d.summary.en, 'xml:lang': 'en' },
            framework: { value: d.framework },
            verificationStatus: { value: d.verificationStatus },
            curationLabel: { value: d.provenance.curationMode },
            humanVerification: { value: d.provenance.humanVerification },
          })),
        },
      };
    }
    if (q.includes('ps:clinicalDomain ?domain')) {
      return {
        result: {
          bindings: docs.map((d) => ({
            guideline: { value: `https://pharmasoins.ca/ka/guideline/${d.id}` },
            domain: { value: d.clinicalDomains[0] },
          })),
        },
      };
    }
    if (q.includes('ps:keyword ?keyword')) {
      return {
        result: {
          bindings: docs.flatMap((d) => d.keywords.slice(0, 8).map((kw) => ({
            guideline: { value: `https://pharmasoins.ca/ka/guideline/${d.id}` },
            keyword: { value: kw },
          }))),
        },
      };
    }
    const baseMatch = /STRSTARTS\(STR\(\?s\), "([^"]+)#"\)/.exec(q);
    if (baseMatch) {
      const root = baseMatch[1];
      const prefix = `${root}#`;
      return { result: { bindings: triples.filter((t) => t.s.value === root || t.s.value.startsWith(prefix)) } };
    }
    return { result: { bindings: [] } };
  };

  const origFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (!String(url).includes('/api/query')) return origFetch(url, opts);
    const body = JSON.parse(opts?.body || '{}');
    return new Response(JSON.stringify(await mockReq('POST', '/api/query', body)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const [motif, mustMatch] of [
      ['urologie hbp tamsulosin ifis aps_psa finasteride', /IFIS|aps_psa|x 2/i],
      ['anaphylaxie epipen neffy epinephrine', /EpiPen|Neffy|15–30/i],
      ['glaucome timolol brimonidine otite externe ciprodex', /timolol|brimonidine|otoscop/i],
      ['epilepsie parkinson levodopa rivastigmine donepezil', /988|levodopa|metoclopramide|rivastigmine/i],
    ]) {
      const rag = await fetchClinicalKnowledgeContext({
        env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
        scrubbed: { locale: 'en', category: 'consultation', motif },
        fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
      });
      assert.ok(rag, `Expected RAG result for "${motif}"`);
      const txt = JSON.stringify(rag.promptBlock);
      assert.ok(txt.length <= 4000, `RAG exceeded 4000 chars for "${motif}": ${txt.length}`);
      assert.ok(txt.includes('911'), `RAG missing 911 for "${motif}"`);
      assert.ok(txt.includes('811'), `RAG missing 811 for "${motif}"`);
      assert.ok(txt.includes('automatically curated; not human verified'), `RAG missing unverified notice for "${motif}"`);
      assert.match(txt, mustMatch, `RAG missing cutoff ${mustMatch} for "${motif}"`);
    }
    for (const locale of ['fr', 'en']) {
      const rag = await fetchClinicalKnowledgeContext({
        env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
        scrubbed: { locale, category: 'consultation', motif: 'epilepsie parkinson levodopa rivastigmine donepezil' },
        fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
      });
      assert.ok(rag, `Expected neuro RAG result for locale "${locale}"`);
      const txt = JSON.stringify(rag.promptBlock);
      assert.ok(txt.length <= 4000, `Neuro RAG (${locale}) exceeded 4000 chars: ${txt.length}`);
      assert.ok(txt.includes('Info-Social 811'), `Neuro RAG (${locale}) missing Info-Social 811`);
    }
  } finally {
    global.fetch = origFetch;
    clearPharmasoinsGraphCache();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
