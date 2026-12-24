import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DRUG_INTERACTIONS_V1_SCHEMA_VERSION,
  FORBIDDEN_BASE_DOMAINS,
  VALID_INTERACTION_CLUSTERS,
  summarizeDrugInteractionCatalog,
  validateDrugInteractionCatalog,
} from '../clinical/shared/drug-interactions.mjs';
import {
  auditDrugInteractionDoc,
  auditLabRequisitionDoc,
  loadCorpusDocs,
} from '../scripts/audit-clinical-evidence.mjs';
import {
  compileAll,
  compileDrugInteractionsToTriples,
} from '../scripts/compile-protocols-to-dkg.mjs';
import { auditSourcesAndFreshness } from '../scripts/refresh-sources.mjs';
import { collectCitationUrls } from '../scripts/verify-citation-urls.mjs';
import {
  clearPharmasoinsGraphCache,
  listPharmasoinsTopics,
  lookupDrugInteraction,
  searchClinicalKnowledge,
} from '../pharmasoins-graph.mjs';
import { fetchClinicalKnowledgeContext } from '../clinical/shared/dkg-rag.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACK_PATH = path.join(ROOT, 'protocols', 'drug-interactions', 'high-risk-retail-interactions.json');
const PS = 'https://pharmasoins.ca/ontology#';

function clonePack() {
  return JSON.parse(fs.readFileSync(PACK_PATH, 'utf8'));
}

function buildMockSparqlForPairs(doc) {
  const baseUri = `https://pharmasoins.ca/ka/drug-interactions/${doc.id}`;
  return async (_method, _path, body) => {
    const q = String(body?.sparql || '');
    if (q.includes('?pair a ps:InteractionPair') && q.includes('dcterms:identifier ?id')) {
      return {
        results: {
          bindings: doc.interactions.map((pair) => ({
            pair: { value: `${baseUri}#pair/${pair.id}` },
            id: { value: pair.id },
            cluster: { value: pair.cluster },
            interactionType: { value: pair.interactionType },
            severity: { value: pair.severity },
            evidenceLevel: { value: pair.evidenceLevel },
            retrievedAt: { value: pair.retrievedAt },
            ttlDays: { value: String(pair.ttlDays) },
          })),
        },
      };
    }
    if (q.includes('?pair a ps:InteractionPair') && q.includes('VALUES ?pred {')) {
      const bindings = [];
      for (const pair of doc.interactions) {
        const uri = `${baseUri}#pair/${pair.id}`;
        const addLoc = (pred, val) => {
          if (!val) return;
          bindings.push({ pair: { value: uri }, pred: { value: `${PS}${pred}` }, val: { value: val.fr, 'xml:lang': 'fr' } });
          bindings.push({ pair: { value: uri }, pred: { value: `${PS}${pred}` }, val: { value: val.en, 'xml:lang': 'en' } });
        };
        addLoc('objectDrug', pair.objectDrug);
        addLoc('objectClass', pair.objectClass);
        addLoc('precipitantDrug', pair.precipitantDrug);
        addLoc('precipitantClass', pair.precipitantClass);
        addLoc('mechanism', pair.mechanism);
        addLoc('clinicalEffect', pair.clinicalEffect);
        addLoc('managementGuidance', pair.managementGuidance);
        if (pair.monitoringParameters) addLoc('monitoringParameters', pair.monitoringParameters);
        if (pair.quebecContextNote) addLoc('quebecContextNote', pair.quebecContextNote);
        if (pair.sourceQuote) bindings.push({ pair: { value: uri }, pred: { value: `${PS}sourceQuote` }, val: { value: pair.sourceQuote } });
        for (const a of pair.objectAliases ?? []) bindings.push({ pair: { value: uri }, pred: { value: `${PS}objectAlias` }, val: { value: a } });
        for (const a of pair.precipitantAliases ?? []) bindings.push({ pair: { value: uri }, pred: { value: `${PS}precipitantAlias` }, val: { value: a } });
        for (const pid of pair.relatedProtocolIds ?? []) bindings.push({ pair: { value: uri }, pred: { value: `${PS}relatedProtocolId` }, val: { value: pid } });
        for (const lc of pair.relatedLabIntervalCodes ?? []) bindings.push({ pair: { value: uri }, pred: { value: `${PS}relatedLabIntervalCode` }, val: { value: lc } });
      }
      return { results: { bindings } };
    }
    if (q.includes('?pair ps:hasCitation')) {
      const bindings = [];
      for (const pair of doc.interactions) {
        const uri = `${baseUri}#pair/${pair.id}`;
        for (const c of pair.citations ?? []) {
          bindings.push({
            pair: { value: uri },
            c: { value: `${uri}/citation/${c.id}` },
            authority: { value: c.authority },
            title: { value: c.title },
            url: { value: c.url },
            date: { value: c.publishedDate },
            jurisdiction: { value: c.sourceJurisdiction },
            sourceId: { value: c.sourceId },
            licenceTag: { value: c.licenceTag },
          });
        }
      }
      return { results: { bindings } };
    }
    if (q.includes('GROUP BY ?type')) {
      return {
        results: {
          bindings: [{ type: { value: `${PS}InteractionPair` }, count: { value: String(doc.interactions.length) } }],
        },
      };
    }
    return { results: { bindings: [] } };
  };
}

test('high-risk-retail-interactions.json satisfies schema, all 8 clusters, Health Canada caveats, provenance, and cross-refs', () => {
  const doc = clonePack();
  const res = validateDrugInteractionCatalog(doc);
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.equal(doc.schemaVersion, DRUG_INTERACTIONS_V1_SCHEMA_VERSION);
  assert.equal(doc.verificationStatus, 'community-proposed');
  assert.equal(doc.provenance.curationMode, 'automatically curated; not human verified');
  assert.equal(doc.provenance.humanVerification, 'unverified');

  const summary = summarizeDrugInteractionCatalog(doc);
  assert.ok(summary.totalInteractions >= 60 && summary.totalInteractions <= 90, `unexpected count ${summary.totalInteractions}`);
  assert.equal(summary.withSourceQuote, summary.totalInteractions);
  assert.ok(summary.maxSourceQuoteLength <= 240);
  for (const cluster of VALID_INTERACTION_CLUSTERS) {
    assert.ok((summary.byCluster[cluster] || 0) >= 5, `cluster ${cluster} should have >= 5 pairs`);
  }

  // Gate 2 checks: Health Canada domperidone 30 mg/day, Paxlovid renal/washout, citalopram/escitalopram/hydroxyzine caps
  const domp = doc.interactions.find((p) => p.id === 'domperidone-clarithromycin-azoles');
  assert.ok(domp && domp.severity === 'contraindicated');
  assert.match(domp.managementGuidance.fr, /30\s*mg\/j/i);
  assert.match(domp.managementGuidance.en, /30\s*mg\/day/i);
  assert.ok(domp.citations.some((c) => c.licenceTag === 'OGL-Canada-2.0'));

  const paxSim = doc.interactions.find((p) => p.id === 'paxlovid-simvastatin-lovastatin');
  assert.ok(paxSim && paxSim.severity === 'contraindicated');
  assert.match(paxSim.managementGuidance.en, /eGFR 30–59|eGFR 30-59/i);
  assert.match(paxSim.managementGuidance.en, /not recommended/i);
  assert.match(paxSim.managementGuidance.en, /3–5 days|3-5 days/i);

  const citQt = doc.interactions.find((p) => p.id === 'citalopram-escitalopram-qt-cyp2c19');
  assert.ok(citQt);
  assert.match(citQt.managementGuidance.en, /20 mg\/day/i);
  assert.match(citQt.managementGuidance.en, /10 mg\/day/i);

  const hydQt = doc.interactions.find((p) => p.id === 'hydroxyzine-qt-prolonging-drugs');
  assert.ok(hydQt && hydQt.severity === 'contraindicated');
  assert.match(hydQt.managementGuidance.en, /100 mg\/day/i);
  assert.match(hydQt.managementGuidance.en, /50 mg\/day/i);

  const triptan = doc.interactions.find((p) => p.id === 'ssri-snri-triptans');
  assert.ok(triptan && triptan.severity === 'moderate', 'triptan + SSRI should be nuanced (not contraindicated)');

  const pde5 = doc.interactions.find((p) => p.id === 'pde5i-nitrates-riociguat');
  assert.ok(pde5 && pde5.severity === 'contraindicated' && pde5.relatedProtocolIds.includes('pl67-dysfonction-erectile'));

  // Zero RAMQ billing links on NHP/food/cannabis pairs
  for (const pair of doc.interactions.filter((p) => p.cluster === 'nhp-food-cannabis')) {
    assert.equal(pair.relatedBillingActIds, undefined);
  }

  // Referential integrity + registry source alignment
  const validProtoIds = new Set(
    fs.readdirSync(path.join(ROOT, 'protocols', 'conditions'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'conditions', f), 'utf8')).id),
  );
  const validLabCodes = new Set(
    JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'lab-intervals', 'quebec-si-lab-intervals.json'), 'utf8')).intervals.map((i) => i.analyteCode),
  );
  const regMap = new Map(
    JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'sources', 'registry.json'), 'utf8')).sources.map((s) => [s.id, s]),
  );

  for (const pair of doc.interactions) {
    for (const pid of pair.relatedProtocolIds ?? []) assert.ok(validProtoIds.has(pid), `Unknown protocol ${pid} in ${pair.id}`);
    for (const lc of pair.relatedLabIntervalCodes ?? []) assert.ok(validLabCodes.has(lc), `Unknown lab code ${lc} in ${pair.id}`);
    for (const c of pair.citations) {
      const regSrc = regMap.get(c.sourceId);
      assert.ok(regSrc, `Unknown sourceId ${c.sourceId} in ${pair.id}`);
      assert.equal(c.licenceTag, regSrc.licence.spdxOrTag, `Licence tag mismatch in ${pair.id}`);
      const host = new URL(c.url).hostname.toLowerCase();
      assert.ok(regSrc.allowedHosts.includes(host), `Host ${host} not allowed for ${c.sourceId}`);
    }
  }
});

test('validateDrugInteractionCatalog rejects forbidden domains, PHI, >240 quotes, capital-S brand, and missing 911/811', () => {
  assert.ok(FORBIDDEN_BASE_DOMAINS.includes('vigilance.ca'));

  {
    const bad = clonePack();
    bad.interactions[0].citations[0].url = 'https://www.rxvigilance.com/interactions';
    assert.match(validateDrugInteractionCatalog(bad).errors.join('\n'), /forbidden/i);
  }
  {
    const bad = clonePack();
    bad.disclaimer.fr = 'Consultez un pharmacien avant action.';
    assert.match(validateDrugInteractionCatalog(bad).errors.join('\n'), /911.*811/);
  }
  {
    const bad = clonePack();
    bad.interactions[0].sourceQuote = 'A'.repeat(241);
    assert.match(validateDrugInteractionCatalog(bad).errors.join('\n'), /240/);
  }
  {
    const bad = clonePack();
    bad.interactions[0].quebecContextNote.en = 'Checked by PharmaSoins automated engine.';
    assert.match(validateDrugInteractionCatalog(bad).errors.join('\n'), /lowercase "s"/);
  }
  {
    const bad = clonePack();
    bad.interactions[0].managementGuidance.fr = 'Patient ABCD12345678 tel 514-555-0199 test@example.com';
    const errs = validateDrugInteractionCatalog(bad).errors.join('\n');
    assert.match(errs, /RAMQ/);
    assert.match(errs, /email/i);
    assert.match(errs, /phone/i);
  }
});

test('auditDrugInteractionDoc catches 12-word shingle overlap and verifies quotes; auditLabRequisitionDoc validates CHUM pack', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-di-audit-'));
  try {
    const rawFile = path.join(tmp, 'source.txt');
    const copied = 'This exact synthetic clinical sentence is intentionally repeated word for word across twelve tokens to prove overlap detection works.';
    fs.writeFileSync(rawFile, copied, 'utf8');
    const corpus = loadCorpusDocs([tmp], 12);

    const doc = clonePack();
    doc.interactions[0].mechanism.en = copied;
    const overlapRes = auditDrugInteractionDoc(doc, { corpusShingles: corpus, maxOverlapShingles: 0 });
    assert.equal(overlapRes.ok, false);
    assert.ok(overlapRes.errors.some((e) => e.includes('matching 12-word shingles')));

    const reqPack = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'lab-requisitions', 'optilab-chum-requisitions.json'), 'utf8'));
    const reqAudit = auditLabRequisitionDoc(reqPack);
    assert.equal(reqAudit.ok, true, reqAudit.errors.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('compileDrugInteractionsToTriples emits deterministic N-Triples and compileAll(--only-drug-interactions) isolates asset', () => {
  const doc = clonePack();
  const triplesA = compileDrugInteractionsToTriples(doc);
  const triplesB = compileDrugInteractionsToTriples(doc);
  assert.deepEqual(triplesA, triplesB);
  const joined = triplesA.join('\n');
  assert.ok(joined.includes(`<${PS}DrugInteractionCatalog>`));
  assert.ok(joined.includes(`<${PS}InteractionPair>`));
  assert.ok(joined.includes(`<${PS}drugInteractionSha256>`));
  assert.ok(joined.includes(`<${PS}licenceTag>`));
  assert.ok(joined.includes('"automatically curated; not human verified"'));

  const tmp = fs.mkdtempSync(path.join(ROOT, '.tmp-di-compile-'));
  try {
    const dir = path.join(tmp, 'protocols', 'drug-interactions');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${doc.id}.json`), JSON.stringify(doc), 'utf8');
    const compiled = compileAll({ root: tmp, outDir: path.join(tmp, 'dist'), onlyDrugInteractions: true });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, `drug-interactions-${doc.id}`);
    assert.equal(compiled.assets[0].tripleCount, triplesA.length);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('lookupDrugInteraction, semantic search, HTTP API, MCP tool, and RAG honor symmetry, false-positive isolation, PHI guard, and <=4000 cap', async () => {
  const env = process.env;
  env[['DKG', 'API', 'TOKEN'].join('_')] ||= 'node-token';
  env[['AIPHARM', 'READER', 'TOKEN'].join('_')] ||= 'test-reader-token';
  env[['AIPHARM', 'GRAPH', 'ID'].join('_')] = 'aipharmagent';
  clearPharmasoinsGraphCache();

  const doc = clonePack();
  const mockSparql = buildMockSparqlForPairs(doc);

  // Symmetric (A, B) == (B, A)
  const fwd = await lookupDrugInteraction({ drugA: 'warfarin', drugB: 'clarithromycin', request: mockSparql });
  const rev = await lookupDrugInteraction({ drugA: 'clarithromycin', drugB: 'warfarin', request: mockSparql });
  assert.ok(fwd.total >= 1);
  assert.deepEqual(fwd.items.map((i) => i.id), rev.items.map((i) => i.id));
  assert.ok(fwd.items.some((i) => i.id === 'warfarin-clarithromycin-macrolides'));

  // Cross-drug false-positive isolation (Gate 4.3)
  assert.equal((await lookupDrugInteraction({ drugA: 'citalopram', drugB: 'ciprofloxacin', request: mockSparql })).total, 0);
  assert.equal((await lookupDrugInteraction({ drugA: 'metoprolol', drugB: 'metronidazole', request: mockSparql })).total, 0);
  assert.equal((await lookupDrugInteraction({ drugA: 'clopidogrel', drugB: 'clonazepam', request: mockSparql })).total, 0);

  // PHI rejection
  await assert.rejects(() => lookupDrugInteraction({ query: 'ABCD12345678', request: mockSparql }), /Patient-identifying/i);
  await assert.rejects(() => lookupDrugInteraction({ drug: 'patient@example.com', request: mockSparql }), /Patient-identifying/i);
  await assert.rejects(() => lookupDrugInteraction({ drugA: '514-555-0199', request: mockSparql }), /Patient-identifying/i);

  // Semantic search matches drug interaction pair without polluting unrelated query
  const semHit = await searchClinicalKnowledge({
    query: 'interaction warfarine clarithromycine RIN',
    medications: ['warfarin', 'clarithromycin'],
    includeCatalog: false,
    language: 'fr',
    request: mockSparql,
  });
  assert.ok(semHit.matchedDrugInteractions.length >= 1);
  assert.ok(semHit.matchedDrugInteractions.some((i) => i.id === 'warfarin-clarithromycin-macrolides'));

  const semClean = await searchClinicalKnowledge({
    query: 'pédiculose poux perméthrine',
    includeCatalog: false,
    language: 'fr',
    request: mockSparql,
  });
  assert.equal(semClean.matchedDrugInteractions.length, 0);

  const topics = await listPharmasoinsTopics({ request: mockSparql });
  assert.equal(topics.totalDrugInteractions, doc.interactions.length);

  // HTTP /api/drug-interactions, MCP tools/call lookup_drug_interaction, and RAG <= 4000 char cap
  const origFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (!String(url).includes('/api/query')) return origFetch(url, opts);
    const body = JSON.parse(opts?.body || '{}');
    return new Response(JSON.stringify(await mockSparql('POST', '/api/query', body)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const httpRes = await origFetch(`${origin}/api/drug-interactions?drugA=domperidone&drugB=clarithromycin&language=fr`);
    assert.equal(httpRes.status, 200);
    const httpJson = await httpRes.json();
    assert.ok(httpJson.items.some((i) => i.id === 'domperidone-clarithromycin-azoles'));

    const httpPhi = await origFetch(`${origin}/api/drug-interactions?q=ABCD12345678`);
    assert.equal(httpPhi.status, 400);

    const rpcRes = await origFetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 91,
        method: 'tools/call',
        params: { name: 'lookup_drug_interaction', arguments: { drugA: 'sildenafil', drugB: 'nitroglycerin', language: 'en' } },
      }),
    });
    assert.equal(rpcRes.status, 200);
    assert.match(await rpcRes.text(), /pde5i-nitrates-riociguat/);

    const ragRes = await fetchClinicalKnowledgeContext({
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
      scrubbed: { locale: 'fr', category: 'interaction', motif: 'interaction dompéridone clarithromycine QT' },
      fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
    });
    assert.ok(ragRes);
    assert.ok(ragRes.knowledgeMeta.drugInteractionCount >= 1);
    const serialized = JSON.stringify(ragRes.promptBlock);
    assert.ok(serialized.length <= 4000);
    const diBlock = ragRes.promptBlock.drugInteractions[0];
    assert.equal(diBlock.severity, 'contraindicated');
    assert.equal(diBlock.emergencyNotice, '911 / Info-Santé 811');
    assert.equal(diBlock.curationLabel, 'automatically curated; not human verified');
    assert.match(diBlock.managementGuidance, /30 mg|azithromycine/i);
  } finally {
    global.fetch = origFetch;
    clearPharmasoinsGraphCache();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('auditSourcesAndFreshness and collectCitationUrls include drug-interactions cleanly', () => {
  const report = auditSourcesAndFreshness({
    root: ROOT,
    nowMs: Date.parse('2026-12-22T12:00:00.000Z'),
  });
  assert.equal(report.ok, true);
  assert.equal(report.packCounts.byFolder['drug-interactions'].total, 4);
  assert.equal(report.packCounts.byFolder['drug-interactions'].stale, 0);

  const urls = collectCitationUrls({ root: ROOT, includeCatalog: false });
  assert.ok(urls.some((u) => u.sources.some((s) => s.startsWith('drugint:high-risk-retail-interactions/'))));
  assert.ok(urls.some((u) => u.sources.some((s) => s.startsWith('labreq:optilab-chum-requisitions/'))));
});
