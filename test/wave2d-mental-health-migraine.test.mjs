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

const WAVE2D_GUIDELINES = [
  'protocols/guidelines/guideline-depression-majeure.json',
  'protocols/guidelines/guideline-troubles-anxieux-toc-tspt.json',
  'protocols/guidelines/guideline-trouble-bipolaire.json',
  'protocols/guidelines/guideline-schizophrenie-psychose.json',
  'protocols/guidelines/guideline-insomnie-sommeil.json',
  'protocols/guidelines/guideline-tdah.json',
  'protocols/guidelines/guideline-troubles-usage-substances.json',
  'protocols/guidelines/guideline-cephalees-tension-algie-cam.json',
];
const WAVE2D_PROTOCOLS = [
  'protocols/conditions/chronic-depression-majeure.json',
  'protocols/conditions/chronic-anxiete-generalisee.json',
];
const PSYCH_DRUGS = 'protocols/drug-references/mental-health-migraine-drug-labels.json';
const PSYCH_DDIS = 'protocols/drug-interactions/mental-health-migraine-interactions.json';
const BASE_DDIS = 'protocols/drug-interactions/high-risk-retail-interactions.json';
const PSYCH_TRIALS = 'protocols/clinical-evidence/mental-health-migraine-landmark-trials.json';
const LABS = 'protocols/lab-intervals/quebec-si-lab-intervals.json';

const CANADIAN_ONLY_IDS = ['zopiclone', 'moclobemide', 'methotrimeprazine', 'flunarizine', 'pizotifen'];
const EXCLUDED_US_ONLY_IDS = [
  'suvorexant',
  'ramelteon',
  'lasmiditan',
  'zavegepant',
  'lumateperone',
  'pimavanserin',
  'iloperidone',
  'xanomeline-trospium',
  'dextromethorphan-bupropion',
  'dexmethylphenidate',
  'viloxazine',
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

test('Wave 2D registry registers 49 sources (9 active + 3 fail-closed blockers) and excludes 7 commercial publishers', () => {
  const reg = readJson('protocols/sources/registry.json');
  assert.equal(validateSourceRegistry(reg).ok, true);
  assert.ok(reg.sources.length >= 49);

  const byId = new Map(reg.sources.map((s) => [s.id, s]));
  const activeSpecs = [
    ['nih-nimh', ['www.nimh.nih.gov'], 'nimh.nih.gov'],
    ['nih-nida', ['nida.nih.gov'], 'www.nida.nih.gov'],
    ['nih-niaaa', ['www.niaaa.nih.gov'], 'niaaa.nih.gov'],
    ['cdc-mental-health-overdose', ['www.cdc.gov'], null],
    ['canmat-guidelines', ['www.canmat.org'], 'canmat.org'],
    ['caddra-adhd', ['www.caddra.ca', 'caddra.ca'], null],
    ['chs-headache', ['www.headachesociety.ca'], 'headachesociety.ca'],
    ['crism-icras', ['crism.ca'], 'www.crism.ca'],
    ['camh-clinical', ['www.camh.ca', 'camh.ca'], null],
  ];
  for (const [id, expectedHosts, forbiddenHost] of activeSpecs) {
    const src = byId.get(id);
    assert.equal(src?.status, 'active', `expected ${id} active`);
    assert.deepEqual(src.allowedHosts, expectedHosts, `unexpected allowedHosts for ${id}`);
    if (forbiddenHost) {
      assert.equal(src.allowedHosts.includes(forbiddenHost), false, `${id} must exclude ${forbiddenHost}`);
    }
  }
  assert.equal(byId.get('camh-clinical').robotsPolicy, 'no-robots-404');

  const cpa = byId.get('cpa-psychiatry');
  assert.equal(cpa?.status, 'disabled');
  assert.equal(cpa?.robotsPolicy, 'disallowed');

  const justice = byId.get('justice-canada-federal-laws');
  assert.equal(justice?.status, 'manual-drop');
  assert.equal(justice?.accessMethod, 'manual-drop');
  assert.equal(justice?.robotsPolicy, 'waf-challenge');

  const samhsa = byId.get('samhsa-gov');
  assert.equal(samhsa?.status, 'disabled');
  assert.equal(samhsa?.robotsPolicy, 'waf-challenge');

  const raw = JSON.stringify(reg);
  for (const pub of [
    'psychiatryonline.org',
    'journals.sagepub.com',
    'thelancet.com',
    'jamanetwork.com',
    'onlinelibrary.wiley.com',
    'nature.com',
    'sciencedirect.com',
  ]) {
    assert.equal(raw.includes(pub), false, `commercial publisher ${pub} must not be registered`);
  }
});

test('Wave 2D Tier 1/2/3 artifacts satisfy Gates 1-3, crisis routing, zero HOLD refs, zero DDI overlap, and all 7 G3 predicates', () => {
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

  const assertCommonHygiene = (doc, label) => {
    const raw = JSON.stringify(doc);
    assert.equal(doc.verificationStatus, 'community-proposed', `${label}: verificationStatus`);
    assert.equal(doc.provenance.curationMode, 'automatically curated; not human verified', `${label}: curationMode`);
    assert.equal(doc.provenance.humanVerification, 'unverified', `${label}: humanVerification`);
    assert.equal(/\bPharmaSoins\b/.test(raw), false, `${label}: uppercase-S PharmaSoins`);
    assert.equal(/https:\/\/(?:www\.)?cpa-apc\.org/i.test(raw), false, `${label}: must not cite cpa-apc.org`);
    assert.equal(/https:\/\/(?:www\.)?samhsa\.gov/i.test(raw), false, `${label}: must not cite samhsa.gov`);
    assert.equal(raw.includes('diabetes-canada-cardiorenal-protection'), false, `${label}: held Wave 1 ref`);
    assert.equal(raw.includes('phenytoin_tdm'), false, `${label}: must use exact French phenytoine_tdm spelling`);
    const scrubbedChum = raw.replace(/zero links to held optilab-chum-requisitions\.json/gi, '');
    assert.equal(scrubbedChum.includes('optilab-chum-requisitions'), false, `${label}: must stay isolated from held CHUM pack`);
    assert.equal(PHONE_RE.test(raw), false, `${label}: unexpected 10-digit phone pattern`);
    for (const tok of ['911', '988', '1-866-APPELLE', 'Info-Social 811', 'Info-Santé 811']) {
      assert.equal(raw.includes(tok), true, `${label}: missing crisis token "${tok}"`);
    }
  };

  for (const rel of WAVE2D_GUIDELINES) {
    const doc = readJson(rel);
    const res = validateClinicalGuideline(doc);
    assert.equal(res.ok, true, `${rel}: ${res.errors.join('; ')}`);
    assertCommonHygiene(doc, rel);
    assert.equal(doc.emergencyRouting.emergencyNumber, '911');
    assert.equal(doc.emergencyRouting.infoSanteNumber, '811');
    const nt = compileGuidelineToTriples(doc).join('\n');
    for (const pred of G3_PREDS) assert.equal(nt.includes(pred), true, `${rel}: missing G3 ${pred}`);
  }

  for (const rel of WAVE2D_PROTOCOLS) {
    const doc = readJson(rel);
    const res = validateClinicalProtocol(doc);
    assert.equal(res.ok, true, `${rel}: ${res.errors.join('; ')}`);
    assertCommonHygiene(doc, rel);
    assert.equal(doc.emergencyRouting.emergencyNumber, '911');
    assert.equal(doc.emergencyRouting.infoSanteNumber, '811');
    const nt = compileProtocolToTriples(doc).join('\n');
    for (const pred of G3_PREDS) assert.equal(nt.includes(pred), true, `${rel}: missing G3 ${pred}`);
  }

  const drugs = readJson(PSYCH_DRUGS);
  assert.equal(validateDrugReferenceCatalog(drugs).ok, true);
  assert.equal(drugs.entries.length, 68);
  assertCommonHygiene(drugs, PSYCH_DRUGS);
  const drugIds = new Set(drugs.entries.map((e) => e.id));
  for (const excl of EXCLUDED_US_ONLY_IDS) {
    assert.equal(drugIds.has(excl), false, `excluded US-only/cancelled drug ${excl} must not be cataloged`);
  }
  let quoted = 0;
  let nullCount = 0;
  for (const e of drugs.entries) {
    assert.ok(e.dpdSampleDins.length >= 1, `${e.id}: missing live DPD DIN`);
    if (CANADIAN_ONLY_IDS.includes(e.id)) {
      assert.equal(e.sourceQuote, null, `${e.id}: expected disclosed Canadian-only null sourceQuote`);
      nullCount += 1;
    } else {
      assert.ok(e.sourceQuote && e.sourceQuote.length <= 240, `${e.id}: sourceQuote missing or > 240`);
      quoted += 1;
    }
  }
  assert.equal(quoted, 63);
  assert.equal(nullCount, 5);
  const drugNt = compileDrugReferencesToTriples(drugs).join('\n');
  for (const pred of G3_PREDS) assert.equal(drugNt.includes(pred), true, `psych drugs missing G3 ${pred}`);

  const baseDdis = readJson(BASE_DDIS);
  const psychDdis = readJson(PSYCH_DDIS);
  assert.equal(validateDrugInteractionCatalog(psychDdis).ok, true);
  assert.equal(baseDdis.interactions.length, 85);
  assert.equal(psychDdis.interactions.length, 18);
  assertCommonHygiene(psychDdis, PSYCH_DDIS);
  const baseIds = new Set(baseDdis.interactions.map((i) => i.id));
  const combinedIds = new Set(baseIds);
  for (const pair of psychDdis.interactions) {
    assert.equal(baseIds.has(pair.id), false, `DDI overlap with Wave 1B: ${pair.id}`);
    assert.ok(pair.sourceQuote && pair.sourceQuote.length <= 240, `${pair.id}: sourceQuote missing or > 240`);
    combinedIds.add(pair.id);
  }
  assert.equal(combinedIds.size, 103);
  const ddiNt = compileDrugInteractionsToTriples(psychDdis).join('\n');
  for (const pred of G3_PREDS) assert.equal(ddiNt.includes(pred), true, `psych DDIs missing G3 ${pred}`);

  const labs = readJson(LABS);
  assert.equal(validateLabIntervalCatalog(labs).ok, true);
  assert.ok(labs.intervals.length >= 69);
  const byCode = new Map(labs.intervals.map((i) => [i.analyteCode, i]));
  assert.equal(byCode.has('phenytoine_tdm'), true);
  assert.equal(byCode.has('phenytoin_tdm'), false);
  for (const [code, panel, unit] of [
    ['anc', 'fsc', '10^9/L'],
    ['prolactine', 'autres', 'µg/L'],
    ['ammoniaque', 'hepatique', 'µmol/L'],
    ['clozapine_tdm', 'tdm', 'nmol/L'],
    ['lamotrigine_tdm', 'tdm', 'µmol/L'],
    ['beta_hcg', 'autres', 'IU/L'],
  ]) {
    assert.equal(byCode.get(code)?.panel, panel, `panel mismatch for ${code}`);
    assert.equal(byCode.get(code)?.siUnit, unit, `siUnit mismatch for ${code}`);
  }
  assert.equal(evaluateLabValue(byCode.get('anc'), { value: 1.2, unit: '10^9/L' }).status, 'critical-low');
  assert.equal(evaluateLabValue(byCode.get('clozapine_tdm'), { value: 1400, unit: 'nmol/L' }).status, 'in-range');
  const labNt = compileLabIntervalsToTriples(labs).join('\n');
  for (const pred of G3_PREDS) assert.equal(labNt.includes(pred), true, `labs missing G3 ${pred}`);

  const trials = readJson(PSYCH_TRIALS);
  assert.equal(validateClinicalEvidencePack(trials).ok, true);
  assert.equal(trials.items.length, 18);
  assertCommonHygiene(trials, PSYCH_TRIALS);
  for (const it of trials.items) {
    assert.ok(it.sourceQuote && it.sourceQuote.length <= 240, `${it.id}: sourceQuote missing or > 240`);
  }
  const trialNt = compileClinicalEvidenceToTriples(trials).join('\n');
  for (const pred of G3_PREDS) assert.equal(trialNt.includes(pred), true, `psych trials missing G3 ${pred}`);
});

test('Gate 4.3: lookupDrugReference resolves all 25 Canadian brands and isolates all 16 mandatory LASA pairs', async () => {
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
  assert.ok(entries.size >= 242);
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
    ['Imovane', 'zopiclone'],
    ['Sublinox', 'zolpidem'],
    ['Dayvigo', 'lemborexant'],
    ['Quviviq', 'daridorexant'],
    ['Silenor', 'doxepin'],
    ['Nurtec', 'rimegepant'],
    ['Ubrelvy', 'ubrogepant'],
    ['Qulipta', 'atogepant'],
    ['Aimovig', 'erenumab'],
    ['Ajovy', 'fremanezumab'],
    ['Emgality', 'galcanezumab'],
    ['Trintellix', 'vortioxetine'],
    ['Viibryd', 'vilazodone'],
    ['Latuda', 'lurasidone'],
    ['Invega', 'paliperidone'],
    ['Rexulti', 'brexpiprazole'],
    ['Abilify', 'aripiprazole'],
    ['Clozaril', 'clozapine'],
    ['Nozinan', 'methotrimeprazine'],
    ['Intuniv XR', 'guanfacine'],
    ['Adderall XR', 'mixed-amphetamine-salts'],
    ['Biphentin', 'methylphenidate'],
    ['Foquest', 'methylphenidate'],
    ['Suboxone', 'buprenorphine-naloxone'],
    ['Narcan', 'naloxone'],
  ];
  for (const [brand, expectedId] of BRANDS) {
    const res = await lookupDrugReference({ query: brand, language: 'en', request: mockReq });
    assert.ok(res.items.length >= 1, `Brand "${brand}" returned 0 hits`);
    assert.equal(res.items[0].id, expectedId, `Brand "${brand}" resolved to ${res.items[0].id}, expected ${expectedId}`);
  }

  const LASA_PAIRS = [
    ['clonazepam', 'clozapine'],
    ['bupropion', 'buspirone'],
    ['naloxone', 'naltrexone'],
    ['methadone', 'methylphenidate'],
    ['trazodone', 'tramadol'],
    ['hydroxyzine', 'hydralazine'],
    ['duloxetine', 'fluoxetine'],
    ['lamotrigine', 'levothyroxine'],
    ['sertraline', 'citalopram'],
    ['olanzapine', 'quetiapine'],
    ['sumatriptan', 'rizatriptan'],
    ['topiramate', 'tamsulosin'],
    ['aripiprazole', 'rabeprazole'],
    ['zopiclone', 'zolpidem'],
    ['risperidone', 'ropinirole'],
    ['oxcarbazepine', 'carbamazepine'],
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

test('Gate 4.4: compacted schizophrenia & bipolar RAG stays <= 4000 chars and retains 911, 988, 811, cutoffs, and unverified notice', async () => {
  process.env.AIPHARM_READER_TOKEN = process.env.AIPHARM_READER_TOKEN || 'test-reader-token';
  process.env.DKG_API_TOKEN = process.env.DKG_API_TOKEN || 'node-token';
  clearPharmasoinsGraphCache();

  const scz = readJson('protocols/guidelines/guideline-schizophrenie-psychose.json');
  const bd = readJson('protocols/guidelines/guideline-trouble-bipolaire.json');
  const docs = [scz, bd];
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
            domain: { value: 'sante-mentale' },
          })),
        },
      };
    }
    if (q.includes('ps:keyword ?keyword')) {
      return {
        result: {
          bindings: docs.flatMap((d) => d.keywords.slice(0, 6).map((kw) => ({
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
      ['schizophrenie clozapine anc', /ANC|48/i],
      ['bipolar lithium lamotrigine', /lithium|1\.5|lamotrigine/i],
    ]) {
      const rag = await fetchClinicalKnowledgeContext({
        env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
        scrubbed: { locale: 'en', category: 'consultation', motif },
        fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
      });
      assert.ok(rag, `Expected RAG result for "${motif}"`);
      const txt = JSON.stringify(rag.promptBlock);
      assert.ok(txt.length <= 4000, `RAG promptBlock exceeded 4000 chars for "${motif}": ${txt.length}`);
      assert.ok(txt.includes('911'), `RAG missing 911 for "${motif}"`);
      assert.ok(txt.includes('811'), `RAG missing 811 for "${motif}"`);
      assert.ok(txt.includes('988'), `RAG missing 988 for "${motif}"`);
      assert.ok(txt.includes('automatically curated; not human verified'), `RAG missing unverified notice for "${motif}"`);
      assert.match(txt, mustMatch, `RAG missing safety cutoff ${mustMatch} for "${motif}"`);
    }
  } finally {
    global.fetch = origFetch;
    clearPharmasoinsGraphCache();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
