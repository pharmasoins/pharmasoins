import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateClinicalGuideline } from '../clinical/shared/guidelines.mjs';
import { validateClinicalProtocol } from '../clinical/shared/protocols.mjs';
import { validateDrugReferenceCatalog } from '../clinical/shared/drug-references.mjs';
import { validateDrugInteractionCatalog } from '../clinical/shared/drug-interactions.mjs';
import { validateClinicalEvidencePack } from '../clinical/shared/clinical-evidence.mjs';
import { validateLabIntervalCatalog, evaluateLabValue } from '../clinical/shared/lab-intervals.mjs';
import { validateSourceRegistry } from '../clinical/shared/source-registry.mjs';
import {
  compileGuidelineToTriples,
  compileProtocolToTriples,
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

const WAVE2EA_GUIDELINES = [
  'protocols/guidelines/guideline-douleur-chronique-arthrose.json',
  'protocols/guidelines/guideline-goutte.json',
  'protocols/guidelines/guideline-osteoporose.json',
  'protocols/guidelines/guideline-troubles-gastro-intestinaux.json',
  'protocols/guidelines/guideline-maladie-renale-chronique.json',
  'protocols/guidelines/guideline-endocrinologie-anemie-diabete-type-1.json',
];
const KH_PROTOCOL = 'protocols/conditions/chronic-douleur-chronique.json';
const DR_PACK = 'protocols/drug-references/pain-gi-renal-endocrine-drug-labels.json';
const DDI_PACK = 'protocols/drug-interactions/pain-gi-renal-endocrine-interactions.json';
const TRIAL_PACK = 'protocols/clinical-evidence/pain-gi-renal-endocrine-landmark-trials.json';
const LABS_PACK = 'protocols/lab-intervals/quebec-si-lab-intervals.json';

const DISCLOSED_NULL_IDS = [
  'pinaverium',
  'trimebutine',
  'alfacalcidol',
  'tibolone',
  'cholecalciferol',
  'insulin-icodec',
  'gliclazide',
];

const OTC_ZERO_BILLING_IDS = [
  'polyethylene-glycol-3350',
  'sennosides',
  'bisacodyl',
  'ferrous-fumarate',
  'cholecalciferol',
  'cyanocobalamin',
];

const EXCLUDED_TRAP_IDS = [
  'vonoprazan',
  'insulin-detemir',
  'vibegron',
  'zonisamide',
  'abaloparatide',
  'lesinurad',
  'pegloticase',
  'carisoprodol',
  'metaxalone',
  'lubiprostone',
  'tegaserod',
  'opicapone',
  'istradefylline',
  'netarsudil',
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

test('Wave 2E registry registers 70 sources (17 active + 4 disabled blockers) and excludes parked clae.org', () => {
  const reg = readJson('protocols/sources/registry.json');
  assert.equal(validateSourceRegistry(reg).ok, true);
  assert.equal(reg.sources.length, 70);

  const byId = new Map(reg.sources.map((s) => [s.id, s]));
  const activeSpecs = [
    ['nih-niddk', ['www.niddk.nih.gov']],
    ['nih-nei', ['www.nei.nih.gov']],
    ['nih-nia', ['www.nia.nih.gov']],
    ['nih-nidcd', ['www.nidcd.nih.gov']],
    ['nlm-medlineplus-topics', ['medlineplus.gov']],
    ['cdc-chronic-diseases', ['www.cdc.gov']],
    ['osteoporosis-canada', ['osteoporosis.ca']],
    ['cag-gastroenterology', ['www.cag-acg.org']],
    ['cua-urology', ['www.cua.org', 'cua.org']],
    ['cda-dermatology', ['dermatology.ca']],
    ['csaci-allergy', ['www.csaci.ca']],
    ['cos-ophthalmology', ['www.cos-sco.ca']],
    ['sogc-gynaecology', ['sogc.org', 'www.sogc.org']],
    ['clae-epilepsy', ['claegroup.org']],
    ['parkinson-canada', ['www.parkinson.ca']],
    ['alzheimer-canada', ['alzheimer.ca']],
    ['mcmaster-national-pain-centre', ['npc.healthsci.mcmaster.ca']],
  ];
  for (const [id, hosts] of activeSpecs) {
    const src = byId.get(id);
    assert.equal(src?.status, 'active', `${id} must be active`);
    assert.deepEqual(src.allowedHosts, hosts, `hosts mismatch for ${id}`);
  }
  assert.equal(byId.get('alzheimer-canada').robotsPolicy, 'no-robots-404');
  assert.equal(byId.get('mcmaster-national-pain-centre').robotsPolicy, 'no-robots-404');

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
  assert.equal(raw.includes('"clae.org"'), false, 'parked clae.org must never be registered');
  assert.equal(raw.includes('"www.clae.org"'), false);
  assert.equal(raw.includes('"www.claegroup.org"'), false);
});

test('Wave 2E-A Tier 1/2/3 artifacts satisfy Gates 1-3, front-loaded 911/811, zero HOLD refs, and all 7 G3 predicates', () => {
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
    assert.equal(/https:\/\/(?:www\.)?(?:ods\.od\.nih\.gov|niaid\.nih\.gov|niams\.nih\.gov|foodallergycanada\.ca|clae\.org|medlineplus\.gov\/(?:ency|druginfo)|nationalpaincentre\.mcmaster\.ca)/i.test(raw), false, `${label}: blocked/excluded URL`);
    assert.equal(PHONE_RE.test(raw), false, `${label}: unexpected 10-digit phone pattern`);
  };

  for (const rel of WAVE2EA_GUIDELINES) {
    const doc = readJson(rel);
    assert.equal(validateClinicalGuideline(doc).ok, true, rel);
    assertHygiene(doc, rel);
    assert.equal(doc.emergencyRouting.emergencyNumber, '911');
    assert.equal(doc.emergencyRouting.infoSanteNumber, '811');
    for (const lang of ['fr', 'en']) {
      const lead = doc.emergencyRouting.emergencyGuidance[lang].slice(0, 180);
      assert.ok(lead.includes('911'), `${rel}.${lang}: 911 not front-loaded`);
      assert.ok(lead.includes('811'), `${rel}.${lang}: 811 not front-loaded`);
    }
    const nt = compileGuidelineToTriples(doc).join('\n');
    for (const pred of G3_PREDS) assert.equal(nt.includes(pred), true, `${rel} missing G3 ${pred}`);
  }

  const kh = readJson(KH_PROTOCOL);
  assert.equal(validateClinicalProtocol(kh).ok, true);
  assertHygiene(kh, KH_PROTOCOL);
  for (const lang of ['fr', 'en']) {
    const lead = kh.emergencyRouting.emergencyGuidance[lang].slice(0, 180);
    assert.ok(lead.includes('911') && lead.includes('988') && lead.includes('811'), `KH.${lang}: crisis routing not front-loaded`);
  }
  const khNt = compileProtocolToTriples(kh).join('\n');
  for (const pred of G3_PREDS) assert.equal(khNt.includes(pred), true, `KH missing G3 ${pred}`);

  const dr = readJson(DR_PACK);
  assert.equal(validateDrugReferenceCatalog(dr).ok, true);
  assertHygiene(dr, DR_PACK);
  assert.equal(dr.entries.length, 63);
  const drMap = new Map(dr.entries.map((e) => [e.id, e]));
  for (const id of EXCLUDED_TRAP_IDS) assert.equal(drMap.has(id), false, `excluded trap ${id} must not be present`);
  for (const id of OTC_ZERO_BILLING_IDS) {
    assert.deepEqual(drMap.get(id).relatedBillingActIds, [], `${id} OTC must have zero RAMQ billing links`);
  }
  let nullCount = 0;
  for (const e of dr.entries) {
    assert.ok(e.dpdSampleDins.length >= 1, `${e.id}: missing live DPD DIN`);
    if (e.sourceQuote === null) {
      assert.ok(DISCLOSED_NULL_IDS.includes(e.id), `undisclosed null sourceQuote: ${e.id}`);
      nullCount += 1;
    } else {
      assert.ok(e.sourceQuote.length <= 240, `${e.id}: sourceQuote > 240`);
    }
  }
  assert.equal(nullCount, 7);
  const drNt = compileDrugReferencesToTriples(dr).join('\n');
  for (const pred of G3_PREDS) assert.equal(drNt.includes(pred), true, `DR missing G3 ${pred}`);

  const ddi = readJson(DDI_PACK);
  assert.equal(validateDrugInteractionCatalog(ddi).ok, true);
  assertHygiene(ddi, DDI_PACK);
  assert.equal(ddi.interactions.length, 14);
  for (const p of ddi.interactions) {
    assert.ok(p.sourceQuote && p.sourceQuote.length <= 240, `${p.id}: sourceQuote missing or > 240`);
  }
  const ddiNt = compileDrugInteractionsToTriples(ddi).join('\n');
  for (const pred of G3_PREDS) assert.equal(ddiNt.includes(pred), true, `DDI missing G3 ${pred}`);

  const trials = readJson(TRIAL_PACK);
  assert.equal(validateClinicalEvidencePack(trials).ok, true);
  assertHygiene(trials, TRIAL_PACK);
  assert.equal(trials.items.length, 12);
  for (const it of trials.items) {
    assert.ok(it.sourceQuote && it.sourceQuote.length <= 240, `${it.id}: sourceQuote missing or > 240`);
  }
  const trialNt = compileClinicalEvidenceToTriples(trials).join('\n');
  for (const pred of G3_PREDS) assert.equal(trialNt.includes(pred), true, `Trials missing G3 ${pred}`);

  const labs = readJson(LABS_PACK);
  assert.equal(validateLabIntervalCatalog(labs).ok, true);
  assert.ok(labs.intervals.length >= 75);
  const byCode = new Map(labs.intervals.map((i) => [i.analyteCode, i]));
  for (const [code, panel, unit] of [
    ['pth', 'autres', 'pmol/L'],
    ['ca_ionise', 'autres', 'mmol/L'],
    ['cetones_sang', 'diabete', 'mmol/L'],
    ['calprotectine_fecale', 'autres', 'µg/g'],
    ['reticulocytes', 'fsc', '10^9/L'],
    ['trab', 'thyroide', 'IU/L'],
  ]) {
    assert.equal(byCode.get(code)?.panel, panel, `panel mismatch for ${code}`);
    assert.equal(byCode.get(code)?.siUnit, unit, `siUnit mismatch for ${code}`);
  }
  assert.equal(evaluateLabValue(byCode.get('ca_ionise'), { value: 0.9, unit: 'mmol/L' }).status, 'critical-low');
  assert.equal(evaluateLabValue(byCode.get('cetones_sang'), { value: 2.1, unit: 'mmol/L' }).status, 'critical-high');
  assert.equal(evaluateLabValue(byCode.get('calprotectine_fecale'), { value: 320, unit: 'µg/g' }).status, 'critical-high');
  const labNt = compileLabIntervalsToTriples(labs).join('\n');
  for (const pred of G3_PREDS) assert.equal(labNt.includes(pred), true, `Labs missing G3 ${pred}`);
});

test('Gate 4.3: lookupDrugReference resolves all 29 Wave 2E-A Canadian brands and isolates all 9 LASA pairs across 305 entries', async () => {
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
  assert.ok(entries.size >= 305);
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

  const BRANDS = [
    ['Celebrex', 'celecoxib'],
    ['Dilaudid', 'hydromorphone'],
    ['OxyNEO', 'oxycodone'],
    ['Butrans', 'buprenorphine-transdermal'],
    ['Nucynta', 'tapentadol'],
    ['Actonel', 'risedronate'],
    ['Evenity', 'romosozumab'],
    ['Osnuvo', 'teriparatide'],
    ['Losec', 'omeprazole'],
    ['Nexium', 'esomeprazole'],
    ['Pariet', 'rabeprazole'],
    ['Dexilant', 'dexlansoprazole'],
    ['Resotran', 'prucalopride'],
    ['Constella', 'linaclotide'],
    ['Dicetel', 'pinaverium'],
    ['Mezavant', 'mesalamine'],
    ['Pentasa', 'mesalamine'],
    ['Lokelma', 'sodium-zirconium-cyclosilicate'],
    ['Veltassa', 'patiromer'],
    ['One-Alpha', 'alfacalcidol'],
    ['Estradot', 'estradiol'],
    ['Prometrium', 'progesterone-micronized'],
    ['Tibella', 'tibolone'],
    ['Veozah', 'fezolinetant'],
    ['Tresiba', 'insulin-degludec'],
    ['Awiqli', 'insulin-icodec'],
    ['Baqsimi', 'glucagon'],
    ['Diamicron MR', 'gliclazide'],
    ['Mounjaro', 'tirzepatide'],
  ];
  for (const [brand, expectedId] of BRANDS) {
    const res = await lookupDrugReference({ query: brand, language: 'en', request: mockReq });
    assert.ok(res.items.length >= 1, `Brand "${brand}" returned 0 hits`);
    assert.equal(res.items[0].id, expectedId, `Brand "${brand}" resolved to ${res.items[0].id}, expected ${expectedId}`);
  }

  const lisproRes = await lookupDrugReference({ query: 'insulin lispro', language: 'en', request: mockReq });
  assert.deepEqual(
    lisproRes.items.map((x) => x.id),
    ['insulin-lispro'],
    'Exact query "insulin lispro" must not leak partial-token insulins',
  );

  const LASA_PAIRS = [
    ['morphine', 'hydromorphone'],
    ['celecoxib', 'citalopram'],
    ['tramadol', 'trazodone'],
    ['prednisone', 'prazosin'],
    ['risedronate', 'risperidone'],
    ['methimazole', 'metronidazole'],
    ['gliclazide', 'glyburide'],
    ['insulin-lispro', 'insulin-aspart'],
    ['insulin-degludec', 'insulin-icodec'],
    ['insulin-lispro', 'insulin-degludec'],
    ['sitagliptin', 'linagliptin'],
  ];
  const allIds = new Set([...entries.values()].map((e) => e.id));
  for (const [a, b] of LASA_PAIRS) {
    const resA = await lookupDrugReference({ inn: a, language: 'en', request: mockReq });
    const idsA = resA.items.map((x) => x.id);
    if (allIds.has(a)) assert.equal(idsA.includes(a), true, `Expected ${a} in lookup(${a}), got ${idsA}`);
    assert.equal(idsA.includes(b), false, `FALSE POSITIVE: lookup(${a}) returned ${b}`);

    const resB = await lookupDrugReference({ inn: b, language: 'en', request: mockReq });
    const idsB = resB.items.map((x) => x.id);
    if (allIds.has(b)) assert.equal(idsB.includes(b), true, `Expected ${b} in lookup(${b}), got ${idsB}`);
    assert.equal(idsB.includes(a), false, `FALSE POSITIVE: lookup(${b}) returned ${a}`);
  }
});

test('Gate 4.4: compacted Wave 2E-A guideline RAG stays <= 4000 chars and retains 911, 811, cutoffs, and unverified label', async () => {
  process.env.AIPHARM_READER_TOKEN = process.env.AIPHARM_READER_TOKEN || 'test-reader-token';
  process.env.DKG_API_TOKEN = process.env.DKG_API_TOKEN || 'node-token';
  clearPharmasoinsGraphCache();

  const docs = [
    readJson('protocols/guidelines/guideline-osteoporose.json'),
    readJson('protocols/guidelines/guideline-douleur-chronique-arthrose.json'),
    readJson('protocols/guidelines/guideline-endocrinologie-anemie-diabete-type-1.json'),
    readJson('protocols/guidelines/guideline-maladie-renale-chronique.json'),
  ];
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
      ['osteoporose denosumab rebound', /denosumab|ca_ionise|1\.00/i],
      ['douleur chronique fentanyl MED', /fentanyl|MED|naloxone/i],
      ['hyperthyroidie methimazole cetones dka', /methimazole|DKA|Baqsimi|cetones/i],
      ['maladie renale chronique kdigo dfge', /eGFR|20|Lokelma|Veltassa/i],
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
  } finally {
    global.fetch = origFetch;
    clearPharmasoinsGraphCache();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
