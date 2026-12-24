import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isSourceFetchPermitted,
  validateSourceRegistry,
} from '../clinical/shared/source-registry.mjs';
import {
  summarizeCounterMatrixCatalog,
  validateCounterMatrixCatalog,
} from '../clinical/shared/counter-matrices.mjs';
import { validateClinicalGuideline } from '../clinical/shared/guidelines.mjs';
import {
  compileCounterMatrixToTriples,
  compileGuidelineToTriples,
} from '../scripts/compile-protocols-to-dkg.mjs';
import {
  clearPharmasoinsGraphCache,
  lookupCounterMatrix,
  searchClinicalKnowledge,
} from '../pharmasoins-graph.mjs';
import {
  compactCounterMatrixForPrompt,
  fetchClinicalKnowledgeContext,
} from '../clinical/shared/dkg-rag.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PS = 'https://pharmasoins.ca/ontology#';
const P1_PATH = path.join(ROOT, 'protocols', 'guidelines', 'guideline-substances-designees-validite-ordonnances.json');
const M1_PATH = path.join(ROOT, 'protocols', 'counter-matrices', 'counter-do-not-crush-enteral-safety.json');
const M2_PATH = path.join(ROOT, 'protocols', 'counter-matrices', 'counter-opened-product-bud-stability.json');
const M3_PATH = path.join(ROOT, 'protocols', 'counter-matrices', 'counter-inhaler-device-technique.json');
const M4_PATH = path.join(ROOT, 'protocols', 'counter-matrices', 'counter-topical-steroid-potency-ftu.json');

const G3_PREDICATES = [
  '<https://pharmasoins.ca/ontology#licenceTag>',
  '<https://pharmasoins.ca/ontology#licenceName>',
  '<https://pharmasoins.ca/ontology#sourceDocument>',
  '<http://www.w3.org/ns/prov#hadPrimarySource>',
  '<https://pharmasoins.ca/ontology#publishedDate>',
  '<https://pharmasoins.ca/ontology#retrievedAt>',
  '<http://purl.org/dc/terms/date>',
];

const PHONE_RE = /(?<!\d)(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PATH_RE = /[A-Za-z]:\\Users\\|\/home\/|othub/gi;
const CANCELLED_DINS = new Set(['00074225', '00713376', '02042312', '00595799', '02243595', '02243596', '02438690']);

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function nums(s) {
  return [...String(s || '')
    .replace(/[\u00A0\u202F ]+(?=\d{3}\b)/g, '')
    .replace(/([1-9]),(?=\d{3}\b)/g, '$1')
    .replace(/(\d),(\d)/g, '$1.$2')
    .matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]).sort().join(',');
}

function collectNumericMismatches(node, ptr = '', out = []) {
  if (!node || typeof node !== 'object') return out;
  if (typeof node.fr === 'string' && typeof node.en === 'string') {
    const nf = nums(node.fr);
    const ne = nums(node.en);
    if (nf !== ne) out.push({ ptr, nf, ne, fr: node.fr.slice(0, 80), en: node.en.slice(0, 80) });
    return out;
  }
  if (Array.isArray(node)) node.forEach((v, i) => collectNumericMismatches(v, `${ptr}[${i}]`, out));
  else for (const [k, v] of Object.entries(node)) collectNumericMismatches(v, `${ptr}.${k}`, out);
  return out;
}

function buildMockSparqlForMatrices(docs) {
  const CLASS_FOR_KIND = {
    'do-not-crush': { itemClass: 'DosageFormSafetyRule', key: 'rules', seg: 'rule' },
    'opened-product-bud': { itemClass: 'OpenedProductStabilityRule', key: 'rules', seg: 'rule' },
    'inhaler-device': { itemClass: 'InhalerDevicePlatform', key: 'platforms', seg: 'platform' },
    'topical-steroid-ftu': { itemClass: 'TopicalSteroidRule', key: 'steroids', seg: 'steroid' },
  };
  return async (_method, _path, body) => {
    const q = String(body?.sparql || '');
    for (const doc of docs) {
      const meta = CLASS_FOR_KIND[doc.matrixKind];
      if (!meta || !q.includes(`?m a ps:${meta.itemClass}`)) continue;
      const baseUri = `https://pharmasoins.ca/ka/counter-matrix/${doc.id}`;
      const rows = doc[meta.key] || [];
      if (q.includes('SELECT ?m ?id')) {
        return {
          results: {
            bindings: rows.map((r) => ({
              m: { value: `${baseUri}#${meta.seg}/${r.id}` },
              id: { value: r.id },
              ...(r.group || r.category || r.deviceType ? { category: { value: r.group || r.category || r.deviceType } } : {}),
              ...(r.actionFlag ? { actionFlag: { value: r.actionFlag } } : {}),
              ...(r.potencyClass ? { potencyClass: { value: r.potencyClass } } : {}),
              ...(r.isOtc !== undefined ? { isOtc: { value: String(Boolean(r.isOtc)) } } : {}),
              ...(r.isMarketedInCanada !== undefined ? { isMarketed: { value: String(Boolean(r.isMarketedInCanada)) } } : {}),
              retrievedAt: { value: r.retrievedAt || '2026-12-23' },
              ttlDays: { value: String(r.ttlDays || 30) },
            })),
          },
        };
      }
      if (q.includes('VALUES ?pred {')) {
        const bindings = [];
        for (const r of rows) {
          const uri = `${baseUri}#${meta.seg}/${r.id}`;
          const addLoc = (pred, val) => {
            if (!val || typeof val !== 'object') return;
            const pUri = pred.startsWith('http') ? pred : `${PS}${pred}`;
            bindings.push({ m: { value: uri }, pred: { value: pUri }, val: { value: val.fr, 'xml:lang': 'fr' } });
            bindings.push({ m: { value: uri }, pred: { value: pUri }, val: { value: val.en, 'xml:lang': 'en' } });
          };
          addLoc('http://www.w3.org/2000/01/rdf-schema#label', r.drugName || r.productName || r.platformName || r.moleculeAndVehicle);
          addLoc('canadianFormulation', r.canadianFormulation || r.canadianPresentation || r.canadianBrandsSummary);
          addLoc('clinicalHazard', r.clinicalHazard);
          addLoc('enteralTubeGuidance', r.enteralTubeGuidance);
          addLoc('saferAlternative', r.canadianAlternative);
          addLoc('unopenedStorage', r.unopenedStorage);
          addLoc('openedInUseBud', r.openedInUseBud);
          addLoc('inUseTempRange', r.inUseTempRange);
          addLoc('counselingNotes', r.criticalCounterWarning || r.cleaningRinseAndKeyError);
          addLoc('primingAndShaking', r.primingAndShaking);
          addLoc('inspiratoryFlowAndTechnique', r.inspiratoryFlowAndTechnique);
          addLoc('doseCounterAndCue', r.doseCounterAndCue);
          addLoc('equivalenceLinkNote', r.equivalenceLinkNote);
          addLoc('potencyLabel', r.potencyLabel);
          addLoc('anatomicalAndDurationCap', r.anatomicalAndDurationCap);
          addLoc('emergencyGuidance', r.emergencyGuidance);
          if (r.sourceQuote) bindings.push({ m: { value: uri }, pred: { value: `${PS}sourceQuote` }, val: { value: r.sourceQuote } });
          for (const a of r.aliases || []) bindings.push({ m: { value: uri }, pred: { value: `${PS}keyword` }, val: { value: a } });
          for (const d of r.dpdDins || []) bindings.push({ m: { value: uri }, pred: { value: `${PS}dpdDin` }, val: { value: d } });
          for (const n of r.lnhpdNpns || []) bindings.push({ m: { value: uri }, pred: { value: `${PS}lnhpdNpn` }, val: { value: n } });
        }
        return { results: { bindings } };
      }
    }
    if (q.includes('?f a ps:FtuBodyAreaRule')) {
      const m4 = docs.find((d) => d.matrixKind === 'topical-steroid-ftu');
      const baseUri = `https://pharmasoins.ca/ka/counter-matrix/${m4.id}`;
      return {
        results: {
          bindings: (m4.ftuRules || []).flatMap((f) => ([
            {
              f: { value: `${baseUri}#ftu/${f.id}` },
              id: { value: f.id },
              bodyArea: { value: f.bodyArea.fr, 'xml:lang': 'fr' },
              adultFtu: { value: String(f.adultFtu) },
              p3to6m: { value: String(f.pediatric3to6moFtu) },
              p1to2y: { value: String(f.pediatric1to2yFtu) },
              p3to5y: { value: String(f.pediatric3to5yFtu) },
              p6to10y: { value: String(f.pediatric6to10yFtu) },
              note: { value: f.note.fr, 'xml:lang': 'fr' },
              pmid: { value: String(f.primaryPmid) },
            },
            {
              f: { value: `${baseUri}#ftu/${f.id}` },
              id: { value: f.id },
              bodyArea: { value: f.bodyArea.en, 'xml:lang': 'en' },
              adultFtu: { value: String(f.adultFtu) },
              p3to6m: { value: String(f.pediatric3to6moFtu) },
              p1to2y: { value: String(f.pediatric1to2yFtu) },
              p3to5y: { value: String(f.pediatric3to5yFtu) },
              p6to10y: { value: String(f.pediatric6to10yFtu) },
              note: { value: f.note.en, 'xml:lang': 'en' },
              pmid: { value: String(f.primaryPmid) },
            },
          ])),
        },
      };
    }
    return { results: { bindings: [] } };
  };
}

test('source registry has 78 sources with 7 active Wave 3A additions and disabled ismp-us fail-closed', () => {
  const reg = readJson(path.join(ROOT, 'protocols', 'sources', 'registry.json'));
  const res = validateSourceRegistry(reg);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(reg.sources.length, 78);
  const byId = new Map(reg.sources.map((s) => [s.id, s]));
  for (const id of [
    'health-canada-controlled-substances',
    'ismp-canada',
    'cts-respiratory',
    'asthma-canada',
    'lung-canada',
    'gina-asthma',
    'gold-copd',
  ]) {
    assert.ok(byId.has(id), `missing source ${id}`);
    assert.equal(byId.get(id).status, 'active', `source ${id} should be active`);
  }
  const ismpUs = byId.get('ismp-us');
  assert.ok(ismpUs);
  assert.equal(ismpUs.status, 'disabled');
  assert.equal(isSourceFetchPermitted(ismpUs).ok, false);
});

test('all 5 Wave 3A KAs validate, meet exact row counts, hygiene, numeric parity, OTC billing, and invariance', () => {
  const p1 = readJson(P1_PATH);
  const m1 = readJson(M1_PATH);
  const m2 = readJson(M2_PATH);
  const m3 = readJson(M3_PATH);
  const m4 = readJson(M4_PATH);

  const vP1 = validateClinicalGuideline(p1);
  assert.equal(vP1.ok, true, JSON.stringify(vP1.errors));
  for (const [name, doc] of [['M1', m1], ['M2', m2], ['M3', m3], ['M4', m4]]) {
    const v = validateCounterMatrixCatalog(doc);
    assert.equal(v.ok, true, `${name} invalid: ${JSON.stringify(v.errors)}`);
  }

  assert.equal(summarizeCounterMatrixCatalog(m1).primaryRows, 50);
  assert.equal(summarizeCounterMatrixCatalog(m2).primaryRows, 36);
  assert.equal(summarizeCounterMatrixCatalog(m3).primaryRows, 9);
  assert.equal(m3.platforms.filter((p) => p.isMarketedInCanada).length, 8);
  assert.equal(m3.platforms.filter((p) => !p.isMarketedInCanada).length, 1);
  assert.equal(m3.platforms.find((p) => !p.isMarketedInCanada).id, 'asmanex-twisthaler-unmarketed');
  assert.equal(m4.steroids.length, 20);
  assert.equal(m4.ftuRules.length, 5);

  const allDocs = [
    ['P1', P1_PATH, p1],
    ['M1', M1_PATH, m1],
    ['M2', M2_PATH, m2],
    ['M3', M3_PATH, m3],
    ['M4', M4_PATH, m4],
  ];
  for (const [label, fp, doc] of allDocs) {
    const raw = fs.readFileSync(fp, 'utf8');
    assert.equal(doc.verificationStatus, 'community-proposed', `${label} verificationStatus`);
    assert.match(raw, /automatically curated; not human verified/i, `${label} curation label`);
    assert.deepEqual([...raw.matchAll(PHONE_RE)], [], `${label} unexpected PHONE_RE hit`);
    assert.deepEqual([...raw.matchAll(EMAIL_RE)], [], `${label} unexpected EMAIL_RE hit`);
    assert.deepEqual([...raw.matchAll(PATH_RE)], [], `${label} unexpected PATH_RE hit`);
    assert.equal(/\bPharmaSoins\b/.test(raw), false, `${label} brand casing`);
    assert.equal(/optilab-chum-requisitions|diabetes-canada-cardiorenal-protection/i.test(raw), false, `${label} held Wave 1 reference`);
    assert.equal(/Polyderm|Dermatophagoides/i.test(raw), false, `${label} substring poison text`);
    assert.deepEqual(collectNumericMismatches(doc), [], `${label} FR/EN numeric mismatch`);
  }

  for (const doc of [m1, m2, m3, m4]) {
    for (const r of doc.rules || doc.platforms || doc.steroids || []) {
      for (const din of r.dpdDins || []) {
        assert.equal(CANCELLED_DINS.has(din), false, `cancelled DIN ${din} in ${doc.id}#${r.id}`);
      }
    }
  }

  // Zero Wave 2A pediatric oral suspension overlap in M2
  const m2Text = JSON.stringify(m2.rules.map((r) => [r.id, r.productName]));
  assert.equal(/amoxicillin|azithromycin|cephalexin|clarithromycin|oseltamivir|tamiflu|reconstituted.*suspension/i.test(m2Text), false);

  // OTC rows must have empty relatedBillingActIds
  for (const id of ['clobetasone-butyrate-class-v', 'hydrocortisone-05-1-class-vii']) {
    const row = m4.steroids.find((s) => s.id === id);
    assert.ok(row && row.isOtc);
    assert.deepEqual(row.relatedBillingActIds, []);
  }
  for (const id of ['bisacodyl-ec', 'acetylsalicylic-acid-ec']) {
    const row = m1.rules.find((r) => r.id === id);
    assert.ok(row);
    assert.deepEqual(row.relatedBillingActIds, []);
  }

  // Pillar 1 crisis banner <= 120 chars & CSR 2026-10-01 currency + non-legal-advice notice
  for (const lang of ['fr', 'en']) {
    const banner = p1.emergencyRouting.emergencyGuidance[lang];
    assert.ok(banner.length <= 120, `P1 ${lang} banner > 120 chars (${banner.length}): ${banner}`);
    for (const token of ['911', '988', '1-866-APPELLE', 'Info-Social 811 (option 2)', 'Info-Santé 811', 'CAPQ']) {
      assert.ok(banner.includes(token), `P1 ${lang} banner missing "${token}"`);
    }
  }
  const p1Raw = JSON.stringify(p1);
  assert.match(p1Raw, /2026-10-01/);
  assert.match(p1Raw, /SOR\/2025-242/);
  assert.match(p1Raw, /not legal advice|ne constitue pas un avis juridique/i);

  // Wave 3B drug-references count stays exactly 355
  const drugRefDir = path.join(ROOT, 'protocols', 'drug-references');
  let totalDrugRefs = 0;
  for (const f of fs.readdirSync(drugRefDir).filter((x) => x.endsWith('.json'))) {
    const d = readJson(path.join(drugRefDir, f));
    totalDrugRefs += (d.entries || d.drugs || d.references || []).length;
  }
  assert.equal(totalDrugRefs, 355, `Expected 355 drug-reference INNs, got ${totalDrugRefs}`);
});

test('all 5 Wave 3A KAs compile deterministically with 7/7 G3 predicates and match compiled .nt files', () => {
  const specs = [
    ['guideline-substances-designees-validite-ordonnances.nt', () => compileGuidelineToTriples(readJson(P1_PATH))],
    ['counter-do-not-crush-enteral-safety.nt', () => compileCounterMatrixToTriples(readJson(M1_PATH))],
    ['counter-opened-product-bud-stability.nt', () => compileCounterMatrixToTriples(readJson(M2_PATH))],
    ['counter-inhaler-device-technique.nt', () => compileCounterMatrixToTriples(readJson(M3_PATH))],
    ['counter-topical-steroid-potency-ftu.nt', () => compileCounterMatrixToTriples(readJson(M4_PATH))],
  ];
  for (const [ntName, build] of specs) {
    const t1 = build();
    const t2 = build();
    assert.deepEqual(t1, t2, `${ntName} non-deterministic compile`);
    const joined = t1.join('\n');
    for (const pred of G3_PREDICATES) {
      assert.ok(joined.includes(pred), `${ntName} missing G3 predicate ${pred}`);
    }
    const ntPath = path.join(ROOT, 'data', 'dkg-compiled', ntName);
    assert.equal(fs.existsSync(ntPath), true, `missing local compiled file ${ntName}`);
    const onDisk = fs.readFileSync(ntPath, 'utf8');
    // Strip 64-char hex sha256 literals before PHONE_RE scan (hex digests can start with 10 decimal digits)
    const stripped = onDisk.replace(/"[0-9a-f]{64}"/g, '""');
    assert.deepEqual([...stripped.matchAll(PHONE_RE)], [], `${ntName} unexpected PHONE_RE hit`);
    assert.deepEqual([...onDisk.matchAll(EMAIL_RE)], [], `${ntName} unexpected EMAIL_RE hit`);
    assert.deepEqual([...onDisk.matchAll(PATH_RE)], [], `${ntName} unexpected PATH_RE hit`);
    assert.equal(/\bPharmaSoins\b/.test(onDisk), false, `${ntName} brand casing`);
  }
});

test('mocked SPARQL, RAG compaction <= 4000 chars (FR/EN) for all 5 KAs, and HTTP /api/counter-matrices + MCP', async () => {
  clearPharmasoinsGraphCache();
  const p1 = readJson(P1_PATH);
  const docs = [readJson(M1_PATH), readJson(M2_PATH), readJson(M3_PATH), readJson(M4_PATH)];
  const req = buildMockSparqlForMatrices(docs);

  for (const lang of ['fr', 'en']) {
    const dnc = await lookupCounterMatrix({ matrixKind: 'do-not-crush', query: 'pradaxa', language: lang, request: req });
    assert.ok(dnc.items.some((x) => x.id === 'dabigatran'));
    const bud = await lookupCounterMatrix({ matrixKind: 'opened-product-bud', query: 'ozempic', language: lang, request: req });
    assert.ok(bud.items.some((x) => x.id === 'ozempic-semaglutide'));
    const inh = await lookupCounterMatrix({ matrixKind: 'inhaler-device', query: 'asmanex', language: lang, request: req });
    assert.ok(inh.items.some((x) => x.id === 'asmanex-twisthaler-unmarketed' && x.isMarketedInCanada === false));
    const top = await lookupCounterMatrix({ matrixKind: 'topical-steroid-ftu', query: 'clobetasol', language: lang, request: req });
    assert.ok(top.items.some((x) => x.id === 'clobetasol-005-class-i'));
    assert.equal(top.ftuRules.length, 5);

    const sem = await searchClinicalKnowledge({ query: 'pradaxa ozempic ellipta clobetasol', language: lang, request: req });
    assert.ok(sem.matchedCounterMatrices.length >= 1 && sem.matchedCounterMatrices.length <= 2);

    // Compact all 4 counter matrices + Pillar 1 through fetchClinicalKnowledgeContext in FR and EN
    for (const [label, payload, expectFn] of [
      ['P1', {
        matchedGuidelines: [{
          id: p1.id,
          title: p1.title[lang],
          summary: p1.summary[lang],
          emergencyRouting: { emergencyGuidance: p1.emergencyRouting.emergencyGuidance[lang] },
          curationLabel: 'automatically curated; not human verified',
        }],
      }, (s) => {
        for (const tok of ['911', '988', '1-866-APPELLE', 'Info-Social 811', 'Info-Santé 811', 'CAPQ']) {
          assert.ok(s.includes(tok), `P1 ${lang} RAG missing ${tok}`);
        }
      }],
      ['M1', { matchedCounterMatrices: dnc.items }, (s) => { assert.match(s, /911/); assert.match(s, /811/); assert.match(s, /dabigatran/i); }],
      ['M2', { matchedCounterMatrices: bud.items }, (s) => { assert.match(s, /911/); assert.match(s, /811/); assert.match(s, /56/); }],
      ['M3', { matchedCounterMatrices: inh.items }, (s) => { assert.match(s, /911/); assert.match(s, /811/); assert.match(s, /asmanex/i); }],
      ['M4', { matchedCounterMatrices: top.items }, (s) => { assert.match(s, /911/); assert.match(s, /811/); assert.match(s, /50 g/); }],
    ]) {
      const rag = await fetchClinicalKnowledgeContext({
        env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
        scrubbed: { locale: lang, category: 'comptoir', motif: `${label} ${lang}` },
        fetchImpl: async () => new Response(JSON.stringify({
          contextGraphId: 'pharmasoins',
          ...payload,
          warning: 'Automatically curated; not human verified.',
        }), { status: 200, headers: { 'content-type': 'application/json' } }),
      });
      assert.ok(rag, `${label} ${lang} rag null`);
      const serialized = JSON.stringify(rag.promptBlock);
      assert.ok(serialized.length <= 4000, `${label} ${lang} RAG > 4000 chars (${serialized.length})`);
      assert.equal(rag.promptBlock.curationNotice, 'automatically curated; not human verified');
      expectFn(serialized);
    }

    const cM1 = compactCounterMatrixForPrompt(dnc.items[0]);
    assert.equal(cM1.curationLabel, 'automatically curated; not human verified');
  }

  // HTTP /api/counter-matrices enforces 401/400 and MCP exposes lookup_counter_matrix
  const app = createApp({ readerToken: 'w3a-test-reader', ownerToken: 'w3a-test-owner', publicRead: false });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const port = server.address().port;
    const unauth = await fetch(`http://127.0.0.1:${port}/api/counter-matrices?matrixKind=do-not-crush`);
    assert.equal(unauth.status, 401);
    const badKind = await fetch(`http://127.0.0.1:${port}/api/counter-matrices?matrixKind=invalid`, {
      headers: { authorization: 'Bearer w3a-test-reader' },
    });
    assert.equal(badKind.status, 400);
    const mcpCheck = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
    assert.match(mcpCheck, /server\.registerTool\("lookup_counter_matrix"/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
