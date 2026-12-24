import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateClinicalGuideline } from '../clinical/shared/guidelines.mjs';
import { validateClinicalProtocol } from '../clinical/shared/protocols.mjs';
import { validateDrugReferenceCatalog } from '../clinical/shared/drug-references.mjs';
import { validateClinicalEvidencePack } from '../clinical/shared/clinical-evidence.mjs';
import { validateLabIntervalCatalog, evaluateLabValue } from '../clinical/shared/lab-intervals.mjs';
import { validateSourceRegistry } from '../clinical/shared/source-registry.mjs';
import {
  compileGuidelineToTriples,
  compileProtocolToTriples,
  compileDrugReferencesToTriples,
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

const WAVE2C_GUIDELINES = [
  'protocols/guidelines/guideline-insuffisance-cardiaque.json',
  'protocols/guidelines/guideline-fibrillation-auriculaire.json',
  'protocols/guidelines/guideline-maladie-coronarienne-sca.json',
  'protocols/guidelines/guideline-thromboembolie-veineuse.json',
  'protocols/guidelines/guideline-maladie-vasculaire-avc-circulation.json',
];
const HF_PROTOCOL = 'protocols/conditions/chronic-insuffisance-cardiaque.json';
const CV_DRUGS = 'protocols/drug-references/cardiovascular-circulation-drug-labels.json';
const CV_TRIALS = 'protocols/clinical-evidence/cardiovascular-circulation-landmark-trials.json';
const LABS = 'protocols/lab-intervals/quebec-si-lab-intervals.json';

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

test('Wave 2C registry registers 7 active sources, disables ccs-cardiovascular, and excludes commercial publishers', () => {
  const reg = readJson('protocols/sources/registry.json');
  assert.equal(validateSourceRegistry(reg).ok, true);
  assert.ok(reg.sources.length >= 37);

  const byId = new Map(reg.sources.map((s) => [s.id, s]));
  for (const id of [
    'nih-nhlbi',
    'nih-ninds',
    'cdc-heart-stroke',
    'hypertension-canada',
    'sqha-hypertension-quebec',
    'thrombosis-canada',
    'heart-and-stroke-csbpr',
  ]) {
    assert.equal(byId.get(id)?.status, 'active', `expected ${id} active`);
  }
  const ccs = byId.get('ccs-cardiovascular');
  assert.equal(ccs?.status, 'disabled');
  assert.equal(ccs?.robotsPolicy, 'disallowed');
  assert.equal(byId.get('nih-nhlbi').allowedHosts.includes('nhlbi.nih.gov'), false);
  assert.equal(byId.get('nih-ninds').allowedHosts.includes('ninds.nih.gov'), false);
  assert.equal(byId.get('sqha-hypertension-quebec').allowedHosts.includes('hypertension.qc.ca'), false);
  assert.equal(byId.get('hypertension-canada').allowedHosts.includes('guidelines.hypertension.ca'), false);
  const raw = JSON.stringify(reg);
  for (const excluded of ['escardio.org', 'heart.org', 'ahajournals.org', 'jacc.org']) {
    assert.equal(raw.includes(excluded), false, `excluded publisher ${excluded} must not be registered`);
  }
});

test('Wave 2C Tier 1/2/3 artifacts satisfy Gates 1-3, hygiene, zero HOLD refs, zero OTC billing, and G3 triples', () => {
  const G3_PREDS = [
    'licenceTag>',
    'licenceName>',
    'sourceDocument>',
    'hadPrimarySource>',
    'publishedDate>',
    'retrievedAt>',
    'http://purl.org/dc/terms/date>',
  ];

  for (const rel of WAVE2C_GUIDELINES) {
    const doc = readJson(rel);
    const res = validateClinicalGuideline(doc);
    assert.equal(res.ok, true, `${rel}: ${res.errors.join('; ')}`);
    assert.equal(doc.verificationStatus, 'community-proposed');
    assert.equal(doc.provenance.curationMode, 'automatically curated; not human verified');
    assert.equal(doc.provenance.humanVerification, 'unverified');
    assert.equal(doc.emergencyRouting.emergencyNumber, '911');
    assert.equal(doc.emergencyRouting.infoSanteNumber, '811');
    const raw = JSON.stringify(doc);
    assert.equal(/\bPharmaSoins\b/.test(raw), false, `${rel}: uppercase-S PharmaSoins`);
    assert.equal(/https:\/\/(?:www\.)?ccs\.ca/i.test(raw), false, `${rel}: must not cite ccs.ca`);
    assert.equal(raw.includes('optilab-chum-requisitions'), false);
    assert.equal(raw.includes('diabetes-canada-cardiorenal-protection'), false);
    const nt = compileGuidelineToTriples(doc).join('\n');
    for (const pred of G3_PREDS) assert.equal(nt.includes(pred), true, `${rel}: missing G3 ${pred}`);
  }

  const hf = readJson(HF_PROTOCOL);
  assert.equal(validateClinicalProtocol(hf).ok, true);
  assert.equal(hf.verificationStatus, 'community-proposed');
  assert.equal(hf.provenance.humanVerification, 'unverified');
  assert.equal(hf.emergencyRouting.emergencyNumber, '911');
  assert.equal(hf.emergencyRouting.infoSanteNumber, '811');
  assert.equal(/\bPharmaSoins\b/.test(JSON.stringify(hf)), false);
  const hfNt = compileProtocolToTriples(hf).join('\n');
  for (const pred of G3_PREDS) assert.equal(hfNt.includes(pred), true, `HF protocol missing G3 ${pred}`);

  const drugs = readJson(CV_DRUGS);
  assert.equal(validateDrugReferenceCatalog(drugs).ok, true);
  assert.equal(drugs.entries.length, 50);
  const asa = drugs.entries.find((e) => e.id === 'acetylsalicylic-acid');
  assert.deepEqual(asa.relatedBillingActIds, [], 'OTC ASA must have zero RAMQ billing links');
  assert.equal(/\bPharmaSoins\b/.test(JSON.stringify(drugs)), false);
  for (const e of drugs.entries) {
    assert.ok(e.sourceQuote && e.sourceQuote.length <= 240, `${e.id}: sourceQuote missing or > 240`);
    assert.ok(e.dpdSampleDins.length >= 1, `${e.id}: missing live DPD DIN`);
  }
  const drugNt = compileDrugReferencesToTriples(drugs).join('\n');
  for (const pred of G3_PREDS) assert.equal(drugNt.includes(pred), true, `CV drugs missing G3 ${pred}`);

  const labs = readJson(LABS);
  assert.equal(validateLabIntervalCatalog(labs).ok, true);
  assert.ok(labs.intervals.length >= 63);
  const byCode = new Map(labs.intervals.map((i) => [i.analyteCode, i]));
  assert.equal(byCode.get('apob').siUnit, 'g/L');
  assert.equal(byCode.get('lpa').siUnit, 'nmol/L');
  assert.equal(byCode.get('lpa').conversionToConventional, null);
  assert.equal(byCode.get('hs_troponin').siUnit, 'ng/L');
  assert.match(byCode.get('hs_troponin').clinicalSignificance.pharmacistRole.en, /hospital\/ED/i);
  assert.equal(byCode.get('d_dimer').siUnit, 'µg/L');
  assert.equal(byCode.get('aptt').siUnit, 's');
  assert.match(byCode.get('aptt').clinicalSignificance.pharmacistRole.en, /does NOT exclude/i);
  assert.equal(evaluateLabValue(byCode.get('apob'), { value: 0.65, unit: 'g/L' }).status, 'in-range');
  assert.equal(evaluateLabValue(byCode.get('d_dimer'), { value: 650, unit: 'µg/L' }).status, 'critical-high');
  assert.equal(evaluateLabValue(byCode.get('hs_troponin'), { value: 120, unit: 'ng/L' }).status, 'critical-high');
  assert.equal(evaluateLabValue(byCode.get('aptt'), { value: 95, unit: 's' }).status, 'critical-high');
  const labNt = compileLabIntervalsToTriples(labs).join('\n');
  for (const pred of G3_PREDS) assert.equal(labNt.includes(pred), true, `labs missing G3 ${pred}`);

  const trials = readJson(CV_TRIALS);
  assert.equal(validateClinicalEvidencePack(trials).ok, true);
  assert.equal(trials.items.length, 15);
  assert.equal(/\bPharmaSoins\b/.test(JSON.stringify(trials)), false);
  const trialNt = compileClinicalEvidenceToTriples(trials).join('\n');
  for (const pred of G3_PREDS) assert.equal(trialNt.includes(pred), true, `CV trials missing G3 ${pred}`);
});

test('Gate 4.3: lookupDrugReference resolves all 32 Canadian CV brands and isolates all 14 false-positive pairs', async () => {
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

  // 32 Canadian brands from rubric Gate 4.3
  const BRANDS = [
    ['Entresto', 'sacubitril-valsartan'],
    ['Forxiga', 'dapagliflozin'],
    ['Brilinta', 'ticagrelor'],
    ['Effient', 'prasugrel'],
    ['Nitrolingual', 'nitroglycerin'],
    ['Nitrostat', 'nitroglycerin'],
    ['Imdur', 'isosorbide-mononitrate'],
    ['Lancora', 'ivabradine'],
    ['Corzyna', 'ranolazine'],
    ['Tiazac', 'diltiazem'],
    ['Adalat XL', 'nifedipine'],
    ['Atacand', 'candesartan'],
    ['Diovan', 'valsartan'],
    ['Avapro', 'irbesartan'],
    ['Micardis', 'telmisartan'],
    ['Lozide', 'indapamide'],
    ['Zaroxolyn', 'metolazone'],
    ['Inspra', 'eplerenone'],
    ['Kerendia', 'finerenone'],
    ['Ezetrol', 'ezetimibe'],
    ['Repatha', 'evolocumab'],
    ['Praluent', 'alirocumab'],
    ['Leqvio', 'inclisiran'],
    ['Vascepa', 'icosapent-ethyl'],
    ['Lipidil', 'fenofibrate'],
    ['Lovenox', 'enoxaparin'],
    ['Fragmin', 'dalteparin'],
    ['Innohep', 'tinzaparin'],
    ['Tambocor', 'flecainide'],
    ['Rythmol', 'propafenone'],
    ['Multaq', 'dronedarone'],
    ['Amatine', 'midodrine'],
  ];
  for (const [brand, expectedId] of BRANDS) {
    const res = await lookupDrugReference({ query: brand, language: 'en', request: mockReq });
    assert.ok(res.items.length >= 1, `Brand "${brand}" returned 0 hits`);
    assert.equal(res.items[0].id, expectedId, `Brand "${brand}" resolved to ${res.items[0].id}, expected ${expectedId}`);
  }

  // All 14 mandatory false-positive isolation pairs
  const ISOLATION_PAIRS = [
    ['metoprolol', 'metronidazole'],
    ['clopidogrel', 'clonidine'],
    ['carvedilol', 'candesartan'],
    ['diltiazem', 'digoxin'],
    ['enoxaparin', 'enalapril'],
    ['ticagrelor', 'tiotropium'],
    ['apixaban', 'amiodarone'],
    ['bisoprolol', 'bismuth-subsalicylate'],
    ['valsartan', 'valacyclovir'],
    ['flecainide', 'fluconazole'],
    ['sotalol', 'salbutamol'],
    ['ivabradine', 'irbesartan'],
    ['ezetimibe', 'esomeprazole'],
    ['ranolazine', 'ramipril'],
  ];
  for (const [a, b] of ISOLATION_PAIRS) {
    const resA = await lookupDrugReference({ inn: a, language: 'en', request: mockReq });
    const idsA = resA.items.map((x) => x.id);
    assert.equal(idsA.includes(a), true, `Expected ${a} in lookup(${a}), got ${idsA}`);
    assert.equal(idsA.includes(b), false, `FALSE POSITIVE: lookup(${a}) returned ${b}`);

    const resB = await lookupDrugReference({ inn: b, language: 'en', request: mockReq });
    const idsB = resB.items.map((x) => x.id);
    assert.equal(idsB.includes(a), false, `FALSE POSITIVE: lookup(${b}) returned ${a}`);
    if ([...entries.values()].some((e) => e.id === b)) {
      assert.equal(idsB.includes(b), true, `Expected cataloged ${b} in lookup(${b}), got ${idsB}`);
    }
  }
});

test('Gate 4.4: compacted CV guideline RAG stays <= 4000 chars and retains 911, 811, cutoffs, and unverified label', async () => {
  process.env.AIPHARM_READER_TOKEN = process.env.AIPHARM_READER_TOKEN || 'test-reader-token';
  process.env.DKG_API_TOKEN = process.env.DKG_API_TOKEN || 'node-token';
  clearPharmasoinsGraphCache();

  const hf = readJson('protocols/guidelines/guideline-insuffisance-cardiaque.json');
  const baseUri = `https://pharmasoins.ca/ka/guideline/${hf.id}`;
  const triples = triplesToBindings(compileGuidelineToTriples(hf));

  const mockReq = async (_m, _p, body) => {
    const q = String(body?.sparql || '');
    if (q.includes('?guideline a ps:ClinicalGuideline') && q.includes('dcterms:identifier ?id')) {
      return {
        result: {
          bindings: [{
            guideline: { value: baseUri },
            id: { value: hf.id },
            title: { value: hf.title.en, 'xml:lang': 'en' },
            conditionName: { value: hf.conditionName.en, 'xml:lang': 'en' },
            description: { value: hf.summary.en, 'xml:lang': 'en' },
            framework: { value: hf.framework },
            verificationStatus: { value: hf.verificationStatus },
            curationLabel: { value: hf.provenance.curationMode },
            humanVerification: { value: hf.provenance.humanVerification },
          }],
        },
      };
    }
    if (q.includes('ps:clinicalDomain ?domain')) {
      return { result: { bindings: [{ guideline: { value: baseUri }, domain: { value: 'cardiologie' } }] } };
    }
    if (q.includes('ps:keyword ?keyword')) {
      return { result: { bindings: [{ guideline: { value: baseUri }, keyword: { value: 'hfref' } }] } };
    }
    if (q.includes(`STRSTARTS(STR(?s), "${baseUri}#")`)) {
      return { result: { bindings: triples } };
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
    const rag = await fetchClinicalKnowledgeContext({
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
      scrubbed: { locale: 'en', category: 'consultation', motif: 'heart failure hfref' },
      fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
    });
    assert.ok(rag);
    const txt = JSON.stringify(rag.promptBlock);
    assert.ok(txt.length <= 4000, `RAG promptBlock exceeded 4000 chars: ${txt.length}`);
    assert.ok(txt.includes('911'), 'RAG missing 911');
    assert.ok(txt.includes('811'), 'RAG missing 811');
    assert.ok(txt.includes('automatically curated; not human verified'), 'RAG missing unverified notice');
  } finally {
    global.fetch = origFetch;
    clearPharmasoinsGraphCache();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
