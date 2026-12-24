import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLINICAL_EVIDENCE_V1_SCHEMA_VERSION,
  validateClinicalEvidencePack,
  summarizeClinicalEvidencePack,
} from '../clinical/shared/clinical-evidence.mjs';
import { auditClinicalEvidencePack, auditAllClinicalEvidence } from '../scripts/audit-clinical-evidence.mjs';
import { compileClinicalEvidenceToTriples, compileAll } from '../scripts/compile-protocols-to-dkg.mjs';
import {
  expandClinicalTerms,
  listClinicalEvidence,
  getClinicalEvidence,
  searchClinicalKnowledge,
  listPharmasoinsTopics,
  clearPharmasoinsGraphCache,
} from '../pharmasoins-graph.mjs';
import { fetchClinicalKnowledgeContext } from '../clinical/shared/dkg-rag.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function makeSamplePack() {
  return {
    schemaVersion: CLINICAL_EVIDENCE_V1_SCHEMA_VERSION,
    id: 'test-rule32-evidence',
    jurisdiction: 'QC',
    effectiveDate: '2026-12-09',
    title: {
      fr: 'Synthèse clinique test Règle 32',
      en: 'Test Rule 32 Clinical Evidence Pack',
    },
    description: {
      fr: 'Données cliniques synthétiques pour valider le schéma et la récupération.',
      en: 'Synthetic clinical evidence pack to validate schema and retrieval.',
    },
    disclaimer: {
      fr: 'Soutien documentaire uniquement; non vérifié par un pharmacien. En cas d’urgence appeler le 911 ou Info-Santé 811.',
      en: 'Documentation support only; not verified by a pharmacist. For emergencies call 911 or Info-Santé 811.',
    },
    verificationStatus: 'community-proposed',
    provenance: {
      curationMode: 'automatically curated; not human verified',
      humanVerification: 'unverified',
      cleanRoomBasis: 'Synthesized clean-room clinical takeaways from open-access primary literature.',
      lastReviewedAt: '2026-12-09',
      sourceAuthority: 'PubMed / Europe PMC',
      sourceUrls: ['https://pubmed.ncbi.nlm.nih.gov/39506371/'],
    },
    items: [
      {
        id: 'canmat-depression-ssri-first-line',
        sourceId: 'canmat-2023-mdd',
        sourceType: 'guideline-summary',
        clinicalScope: 'chronic-condition',
        title: {
          fr: 'Dépression majeure — ISRS en première intention et suivi (PMID 39506371)',
          en: 'Major depressive disorder — first-line SSRI selection and monitoring (PMID 39506371)',
        },
        summary: {
          fr: 'Les inhibiteurs sélectifs de la recapture de la sérotonine demeurent des options de première intention avec réévaluation précoce de la tolérance et du risque suicidaire.',
          en: 'Selective serotonin reuptake inhibitors remain first-line pharmacotherapy with early tolerability and suicidality reassessment.',
        },
        clinicalTakeaways: [
          {
            fr: 'Réévaluer tolérance et idéation suicidaire dans les 1 à 2 premières semaines après l’amorce.',
            en: 'Reassess tolerability and suicidal ideation within the first 1 to 2 weeks after initiation.',
          },
          {
            fr: 'Poursuivre un traitement adéquat pendant au moins 4 à 8 semaines avant d’évaluer la réponse complète.',
            en: 'Maintain an adequate therapeutic trial for 4 to 8 weeks before concluding non-response.',
          },
        ],
        conditions: ['depression majeure', 'major depressive disorder', 'KM'],
        medications: ['sertraline', 'escitalopram'],
        relatedProtocolIds: ['chronic-hypertension-arterielle'],
        relatedBillingActIds: ['prise-en-charge-chronique-initiale', 'ajustement-therapie'],
        publishedDate: '2026-01-15',
        retrievedAt: '2026-12-09',
        ttlDays: 180,
        licence: 'Open Access — Attribution',
        sourceQuote: 'First-line SSRIs require early monitoring and 4 to 8 weeks for full antidepressant response.',
        citations: [
          {
            id: 'canmat-cit-1',
            authority: 'CANMAT',
            title: 'Clinical Guidelines for Major Depressive Disorder (PMID 39506371)',
            url: 'https://pubmed.ncbi.nlm.nih.gov/39506371/',
            publishedDate: '2026-01-15',
            pmid: '39506371',
            doi: '10.1177/07067437241245384',
          },
        ],
      },
    ],
  };
}

test('validateClinicalEvidencePack enforces schema, 911/811, HTTPS, PMID allowance, and RAMQ PII exclusion', () => {
  const valid = makeSamplePack();
  assert.deepEqual(validateClinicalEvidencePack(valid), { ok: true, errors: [] });

  const summary = summarizeClinicalEvidencePack(valid);
  assert.equal(summary.totalItems, 1);
  assert.equal(summary.byScope['chronic-condition'], 1);

  const badScope = structuredClone(valid);
  badScope.items[0].clinicalScope = 'inpatient-icu';
  assert.equal(validateClinicalEvidencePack(badScope).ok, false);

  const validTravel = structuredClone(valid);
  validTravel.items[0].clinicalScope = 'travel-health';
  assert.deepEqual(validateClinicalEvidencePack(validTravel), { ok: true, errors: [] });

  const badType = structuredClone(valid);
  badType.items[0].sourceType = 'blog-post';
  assert.equal(validateClinicalEvidencePack(badType).ok, false);

  const no911 = structuredClone(valid);
  no911.disclaimer.fr = 'Vérification par un pharmacien requise.';
  assert.match(validateClinicalEvidencePack(no911).errors.join(' '), /911 and 811/);

  const badUrl = structuredClone(valid);
  badUrl.items[0].citations[0].url = 'http://pubmed.ncbi.nlm.nih.gov/39506371/';
  assert.equal(validateClinicalEvidencePack(badUrl).ok, false);

  const forbidden = structuredClone(valid);
  forbidden.items[0].citations[0].url = 'https://reclamacie.com/algo';
  assert.match(validateClinicalEvidencePack(forbidden).errors.join(' '), /forbidden host/);

  const ramq = structuredClone(valid);
  ramq.items[0].summary.fr = 'Patient ABCD12345678 sous sertraline depuis deux semaines.';
  assert.match(validateClinicalEvidencePack(ramq).errors.join(' '), /RAMQ identifier/);
});

test('auditClinicalEvidencePack detects forbidden links, unknown IDs, and 12-word shingle overlap', () => {
  const valid = makeSamplePack();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-ev-audit-'));
  try {
    const corpusFile = path.join(tmpDir, 'source.txt');
    fs.writeFileSync(corpusFile, 'Unrelated clinical background text with zero shared twelve word phrases here.', 'utf8');

    const cleanAudit = auditClinicalEvidencePack(valid, {
      protocolIds: new Set(['chronic-hypertension-arterielle']),
      billingActIds: new Set(['prise-en-charge-chronique-initiale', 'ajustement-therapie']),
    });
    assert.equal(cleanAudit.ok, true);
    assert.equal(cleanAudit.overlapMatches, 0);

    const copied = structuredClone(valid);
    const copiedPhrase = 'Les inhibiteurs selectifs de la recapture de la serotonine demeurent des options de premiere intention avec reevaluation precoce';
    fs.writeFileSync(corpusFile, `${copiedPhrase} et autres recommandations cliniques publiques.`, 'utf8');
    // Confirm 12-word shingle check catches verbatim copying when loaded via auditAllClinicalEvidence or direct tokens
    const evDir = path.join(tmpDir, 'repo', 'protocols', 'clinical-evidence');
    fs.mkdirSync(evDir, { recursive: true });
    fs.writeFileSync(path.join(evDir, 'test-pack.json'), JSON.stringify(copied), 'utf8');
    const shingleReport = auditAllClinicalEvidence({ root: path.join(tmpDir, 'repo'), corpusDirs: [tmpDir] });
    assert.equal(shingleReport.ok, false);
    assert.match(shingleReport.failures[0].errors.join(' '), /12-word shingles/);
    // Also check unknown protocol / billing act
    const badLink = structuredClone(valid);
    badLink.items[0].relatedProtocolIds = ['nonexistent-proto'];
    badLink.items[0].relatedBillingActIds = ['nonexistent-act'];
    const badAudit = auditClinicalEvidencePack(badLink, {
      protocolIds: new Set(['chronic-hypertension-arterielle']),
      billingActIds: new Set(['ajustement-therapie']),
    });
    assert.equal(badAudit.ok, false);
    assert.match(badAudit.errors.join(' '), /unknown protocol/);
    assert.match(badAudit.errors.join(' '), /unknown billing act/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('compileClinicalEvidenceToTriples emits expected RDF and compiles via compileAll', () => {
  const pack = makeSamplePack();
  const triples = compileClinicalEvidenceToTriples(pack);
  const nt = triples.join('\n');
  assert.match(nt, /ClinicalEvidencePack>/);
  assert.match(nt, /ClinicalEvidenceItem>/);
  assert.match(nt, /clinicalTakeaway>/);
  assert.match(nt, /conditionTag> "depression majeure"/);
  assert.match(nt, /medicationInn> "sertraline"/);
  assert.match(nt, /relatedBillingActId> "prise-en-charge-chronique-initiale"/);
  assert.match(nt, /evidenceSha256>/);
  assert.match(nt, /pmid> "39506371"/);
  assert.match(nt, /doi> "10\.1177\/07067437241245384"/);

  const tmp = fs.mkdtempSync(path.join(ROOT, '.tmp-ev-compile-'));
  try {
    const dir = path.join(tmp, 'protocols', 'clinical-evidence');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${pack.id}.json`), JSON.stringify(pack), 'utf8');
    const compiled = compileAll({ root: tmp, outDir: path.join(tmp, 'dist'), onlyEvidence: true });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, `evidence-${pack.id}`);
    assert.equal(compiled.assets[0].tripleCount, triples.length);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pharmasoins-graph, server (/api/clinical-evidence & /mcp), and dkg-rag handle clinical evidence & prompt bounds', async () => {
  const env = process.env;
  env[['DKG', 'API', 'TOKEN'].join('_')] ||= 'node-token';
  env[['AIPHARM', 'READER', 'TOKEN'].join('_')] ||= 'test-reader-token';
  env[['AIPHARM', 'GRAPH', 'ID'].join('_')] = 'aipharmagent';
  clearPharmasoinsGraphCache();

  const pack = makeSamplePack();
  const item = pack.items[0];
  const baseUri = `https://pharmasoins.ca/ka/evidence/${pack.id}`;
  const itemUri = `${baseUri}#item/${item.id}`;

  const triples = compileClinicalEvidenceToTriples(pack).map((line) => {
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

  const mockRequest = async (_method, _path, body) => {
    const sparql = body?.sparql || '';
    if (sparql.includes('?item a ps:ClinicalEvidenceItem') && sparql.includes('dcterms:identifier "')) {
      return { result: { bindings: [{ item: { value: itemUri } }] } };
    }
    if (sparql.includes('?item a ps:ClinicalEvidenceItem') && sparql.includes('dcterms:identifier ?id')) {
      return {
        result: {
          bindings: [{
            item: { value: itemUri },
            id: { value: item.id },
            title: { value: item.title.fr, 'xml:lang': 'fr' },
            summary: { value: item.summary.fr, 'xml:lang': 'fr' },
            sourceId: { value: item.sourceId },
            sourceType: { value: item.sourceType },
            scope: { value: item.clinicalScope },
            publishedDate: { value: item.publishedDate },
            retrievedAt: { value: item.retrievedAt },
            ttlDays: { value: String(item.ttlDays) },
            licence: { value: item.licence },
            sourceQuote: { value: item.sourceQuote },
          }],
        },
      };
    }
    if (sparql.includes('VALUES ?pred { dcterms:title dcterms:description')) {
      return {
        result: {
          bindings: [
            { item: { value: itemUri }, pred: { value: 'http://purl.org/dc/terms/title' }, val: { value: item.title.fr, 'xml:lang': 'fr' } },
            { item: { value: itemUri }, pred: { value: 'http://purl.org/dc/terms/description' }, val: { value: item.summary.fr, 'xml:lang': 'fr' } },
            { item: { value: itemUri }, pred: { value: 'https://pharmasoins.ca/ontology#conditionTag' }, val: { value: 'depression majeure' } },
            { item: { value: itemUri }, pred: { value: 'https://pharmasoins.ca/ontology#medicationInn' }, val: { value: 'sertraline' } },
            { item: { value: itemUri }, pred: { value: 'https://pharmasoins.ca/ontology#relatedBillingActId' }, val: { value: 'prise-en-charge-chronique-initiale' } },
          ],
        },
      };
    }
    if (sparql.includes('STRSTARTS(STR(?s), "')) {
      return { result: { bindings: triples } };
    }
    if (sparql.includes('hasCitation')) {
      return {
        result: {
          bindings: [{
            c: { value: `${itemUri}/citation/${item.citations[0].id}` },
            authority: { value: item.citations[0].authority },
            title: { value: item.citations[0].title },
            url: { value: item.citations[0].url },
            date: { value: item.citations[0].publishedDate },
            pmid: { value: item.citations[0].pmid },
            doi: { value: item.citations[0].doi },
          }],
        },
      };
    }
    if (sparql.includes('GROUP BY ?type')) {
      return { result: { bindings: [{ type: { value: 'https://pharmasoins.ca/ontology#ClinicalEvidenceItem' }, count: { value: '1' } }] } };
    }
    return { result: { bindings: [] } };
  };

  await assert.rejects(() => listClinicalEvidence({ query: 'ABCD12345678', request: mockRequest }), /Patient-identifying/i);
  await assert.rejects(() => getClinicalEvidence('ABCD12345678', { request: mockRequest }), /Patient-identifying/i);
  await assert.rejects(() => getClinicalEvidence('bad id', { request: mockRequest }), /Invalid clinical evidence id/i);

  const listed = await listClinicalEvidence({ query: 'dépression sertraline', request: mockRequest });
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].id, item.id);

  const detail = await getClinicalEvidence(item.id, { request: mockRequest });
  assert.equal(detail.item.id, item.id);
  assert.equal(detail.item.clinicalTakeaways.length, 2);
  assert.equal(detail.item.citations[0].pmid, '39506371');

  const sem = await searchClinicalKnowledge({ query: 'dépression sertraline', includeCatalog: false, request: mockRequest });
  assert.equal(sem.matchedClinicalEvidence.length, 1);
  assert.equal(sem.matchedClinicalEvidence[0].id, item.id);

  const topics = await listPharmasoinsTopics({ request: mockRequest });
  assert.equal(topics.totalClinicalEvidence, 1);
  assert.equal(topics.entityCounts.ClinicalEvidenceItem, 1);

  const origFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (!String(url).includes('/api/query')) return origFetch(url, opts);
    const body = JSON.parse(opts?.body || '{}');
    return new Response(JSON.stringify(await mockRequest('POST', '/api/query', body)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const httpList = await origFetch(`${origin}/api/clinical-evidence?q=sertraline`);
    assert.equal(httpList.status, 200);
    assert.equal((await httpList.json()).items[0].id, item.id);

    const httpGet = await origFetch(`${origin}/api/clinical-evidence/${item.id}`);
    assert.equal(httpGet.status, 200);
    assert.equal((await httpGet.json()).item.citations[0].pmid, '39506371');

    const httpPhi = await origFetch(`${origin}/api/clinical-evidence?q=ABCD12345678`);
    assert.equal(httpPhi.status, 400);

    const ragRes = await fetchClinicalKnowledgeContext({
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
      scrubbed: { locale: 'fr', category: 'consultation', motif: 'Dépression sertraline' },
      fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
    });
    assert.ok(ragRes);
    assert.equal(ragRes.knowledgeMeta.clinicalEvidenceCount, 1);
    assert.equal(ragRes.promptBlock.clinicalEvidence[0].id, item.id);
    // Verify PMID 39506371 is NOT stripped by RAMQ_RE
    assert.match(ragRes.promptBlock.clinicalEvidence[0].title, /PMID 39506371/);
    assert.match(ragRes.citations[0].title, /PMID 39506371/);
    assert.ok(JSON.stringify(ragRes.promptBlock).length <= 4000);

    // Oversized payload compaction check: serialized promptBlock MUST remain <= 4000 chars
    const bigString = 'Motif clinique détaillé avec suivi complet et surveillance rigoureuse des paramètres rénaux et hépatiques. '.repeat(12);
    const oversizedPayload = {
      contextGraphId: '0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins',
      matchedProtocols: [1, 2].map((n) => ({
        id: `proto-${n}`,
        title: `Protocole ${n}: ${bigString}`,
        description: bigString,
        redFlags: [1, 2, 3, 4, 5].map((i) => ({ severity: 'urgent', label: `Drapeau ${i}: ${bigString}` })),
        therapeuticOptions: [1, 2, 3, 4].map((i) => ({ line: '1st', medicationInn: `med-${i}`, regimen: bigString, duration: '10 jours', cautions: bigString })),
        citations: [],
      })),
      matchedGuidelines: [{
        id: 'guide-big',
        title: `Ligne directrice: ${bigString}`,
        therapeuticTargets: [1, 2, 3].map((i) => ({ population: `Pop ${i}: ${bigString}`, targetRange: bigString })),
        pharmacotherapyOptions: [1, 2, 3].map((i) => ({ medicationInn: `drug-${i}`, therapyRole: '1st', startingDose: bigString, maintenanceAndMaxDose: bigString })),
        citations: [],
      }],
      matchedDecisionTrees: [1, 2].map((n) => ({
        id: `tree-${n}`,
        title: `Arbre ${n}: ${bigString}`,
        compactSteps: [1, 2, 3, 4].map((i) => `Étape ${i}: ${bigString}`),
        citations: [],
      })),
      matchedBillingActs: [1, 2, 3].map((n) => ({ id: `act-${n}`, title: `Acte ${n}: ${bigString}`, feeAmountCad: 25, feeUnit: 'per-act', legalInstrument: 'rgam', claimability: 'claimable' })),
      matchedClinicalEvidence: [1, 2].map((n) => ({ id: `ev-${n}`, title: `Evidence ${n}: ${bigString}`, summary: bigString, clinicalTakeaways: [bigString, bigString], citations: [] })),
      matchedDrugReferences: [1, 2].map((n) => ({ id: `dr-${n}`, inn: `Drug ${n}`, boxedWarnings: bigString, renalHepaticDosing: bigString, pregnancyLactation: bigString, citations: [] })),
      matchedProfessionalActivities: [{ id: 'act-prof-1', title: bigString, category: 'prescription', status: 'authorized', legalBasis: bigString }],
      matchedPracticeQuestions: [{ id: 'pq-1', question: bigString }],
    };
    const boundedRes = await fetchClinicalKnowledgeContext({
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test/mcp' },
      scrubbed: { locale: 'fr', category: 'consultation', motif: 'Ajustement complexe' },
      fetchImpl: async () => new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { content: [{ type: 'text', text: JSON.stringify(oversizedPayload) }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    });
    assert.ok(boundedRes);
    assert.ok(JSON.stringify(boundedRes.promptBlock).length <= 4000, `Expected <= 4000 chars, got ${JSON.stringify(boundedRes.promptBlock).length}`);
  } finally {
    global.fetch = origFetch;
    clearPharmasoinsGraphCache();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('on-demand --verify-quotes / --require-quotes checks verbatim quotes without tripping shingle overlap', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-quote-check-'));
  try {
    const repoDir = path.join(tmpDir, 'repo');
    const evDir = path.join(repoDir, 'protocols', 'clinical-evidence');
    const condDir = path.join(repoDir, 'protocols', 'conditions');
    const billDir = path.join(repoDir, 'protocols', 'billing');
    const corpusDir = path.join(tmpDir, 'corpus');
    fs.mkdirSync(evDir, { recursive: true });
    fs.mkdirSync(condDir, { recursive: true });
    fs.mkdirSync(billDir, { recursive: true });
    fs.mkdirSync(corpusDir, { recursive: true });

    const pack = makeSamplePack();
    const quoteText = 'First-line SSRIs require early monitoring and 4 to 8 weeks for full antidepressant response.';
    pack.items[0].sourceQuote = quoteText;
    fs.writeFileSync(path.join(evDir, 'sample.json'), JSON.stringify(pack), 'utf8');
    fs.writeFileSync(path.join(corpusDir, 'source.md'), `# Source Guideline\n\nSome header.\n${quoteText}\nExtra clinical table text here.\n`, 'utf8');

    const okReport = auditAllClinicalEvidence({
      root: repoDir,
      corpusDirs: [corpusDir],
      verifyQuotes: true,
      requireQuotes: true,
      onlyFiles: ['sample.json'],
    });
    assert.equal(okReport.ok, true);
    assert.equal(okReport.results[0].overlapMatches, 0);
    assert.equal(okReport.results[0].quoteStats.verifiedInCorpus, 1);

    const badPack = structuredClone(pack);
    badPack.items[0].sourceQuote = 'Paraphrased sentence that was never in the downloaded source document.';
    fs.writeFileSync(path.join(evDir, 'sample.json'), JSON.stringify(badPack), 'utf8');
    const badReport = auditAllClinicalEvidence({
      root: repoDir,
      corpusDirs: [corpusDir],
      verifyQuotes: true,
      requireQuotes: true,
      onlyFiles: ['sample.json'],
    });
    assert.equal(badReport.ok, false);
    assert.match(badReport.failures[0].errors.join(' '), /not found verbatim in corpus/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('travel synonym expansion prevents cross-domain pollution across yellow fever, altitude, motion sickness, malaria, and TD', () => {
  const yf = expandClinicalTerms('vaccin fièvre jaune voyage');
  assert.equal(yf.expandedTerms.includes('douleur'), false);
  assert.equal(yf.expandedTerms.includes('acetaminophene'), false);
  assert.ok(yf.expandedTerms.includes('yellow'));
  assert.ok(yf.expandedTerms.includes('fever'));

  const alt = expandClinicalTerms('altitude Pérou acétazolamide');
  assert.equal(alt.expandedTerms.includes('paludisme'), false);
  assert.equal(alt.expandedTerms.includes('turista'), false);
  assert.ok(alt.expandedTerms.includes('diamox'));

  const motion = expandClinicalTerms('mal des transports scopolamine');
  assert.equal(motion.expandedTerms.includes('grossesse'), false);
  assert.equal(motion.expandedTerms.includes('doxylamine'), false);
  assert.ok(motion.expandedTerms.includes('dimenhydrinate'));

  const malDoxy = expandClinicalTerms('prophylaxie paludisme doxycycline');
  assert.equal(malDoxy.expandedTerms.includes('chlamydia'), false);
  assert.equal(malDoxy.expandedTerms.includes('gonorrhee'), false);
  assert.equal(malDoxy.expandedTerms.includes('vih'), false);
  assert.equal(malDoxy.expandedTerms.includes('lyme'), false);
  assert.ok(malDoxy.expandedTerms.includes('atovaquone'));

  const tdAzith = expandClinicalTerms('diarrhée du voyageur azithromycine');
  assert.equal(tdAzith.expandedTerms.includes('chlamydia'), false);
  assert.equal(tdAzith.expandedTerms.includes('gonorrhee'), false);
  assert.ok(tdAzith.expandedTerms.includes('loperamide'));
  assert.ok(tdAzith.expandedTerms.includes('rifaximine'));
});

test('phytosterols-cardiosmile-dyslipidemia pack validates cleanly and phytosterol synonyms do not pollute statin queries', () => {
  const packPath = path.join(ROOT, 'protocols', 'clinical-evidence', 'phytosterols-cardiosmile-dyslipidemia.json');
  const pack = JSON.parse(fs.readFileSync(packPath, 'utf8'));
  assert.deepEqual(validateClinicalEvidencePack(pack), { ok: true, errors: [] });
  assert.equal(pack.items.length, 6);
  for (const item of pack.items) {
    assert.ok((item.relatedProtocolIds || []).includes('chronic-dyslipidemie'), `Expected chronic-dyslipidemie link on ${item.id}`);
  }

  const counselingItem = pack.items.find((item) => item.id === 'cardiosmile-npn-80118222-clinical-counseling-and-interactions');
  assert.ok(counselingItem);
  assert.match(counselingItem.summary.en, /NPN 80118222/);
  assert.match(counselingItem.summary.en, /75% beta-sitosterol/);
  assert.match(counselingItem.summary.en, /7\.5% campesterol/);
  assert.match(counselingItem.summary.en, /0\.6% stigmasterol/);
  assert.match(counselingItem.summary.en, /sitosterolemia/i);
  assert.match(counselingItem.summary.en, /adults >= 18 years only/i);
  assert.equal((counselingItem.relatedBillingActIds || []).includes('ajustement-therapie'), false);
  assert.equal(JSON.stringify(pack).includes('cardiosmile.ca'), false);
  assert.equal(JSON.stringify(pack).includes('cardiosmile-ref'), false);

  const ccsItem = pack.items.find((item) => item.id === 'phytosterols-ccs-2021-dyslipidemia-guidelines');
  assert.match(ccsItem.summary.en, /NOT a standalone phytosterol supplement/i);

  const palmeiroItem = pack.items.find((item) => item.id === 'cardiosmile-palmeiro-silva-2020-metabolic-syndrome-rct');
  assert.match(palmeiroItem.summary.en, /LDL-P/i);
  assert.match(palmeiroItem.summary.en, /not uniform/i);

  const shaghaghiItem = pack.items.find((item) => item.id === 'cardiosmile-shaghaghi-2014-crossover-rct');
  assert.ok(shaghaghiItem);
  assert.match(shaghaghiItem.summary.en, /NOT statistically significant compared with placebo/i);

  const triples = compileClinicalEvidenceToTriples(pack);
  assert.ok(triples.length > 0);
  const audit = auditClinicalEvidencePack(pack, {
    fileLabel: 'phytosterols-cardiosmile-dyslipidemia.json',
    protocolIds: new Set(['chronic-dyslipidemie']),
    billingActIds: new Set(['prise-en-charge-chronique-initiale', 'prise-en-charge-chronique-suivi', 'ajustement-therapie', 'opinion-pharmaceutique']),
  });
  assert.equal(audit.ok, true);
  assert.equal(audit.overlapMatches, 0);

  const phy = expandClinicalTerms('Cardiosmile phytostérols');
  assert.ok(phy.expandedTerms.includes('cardiosmile'));
  assert.ok(phy.expandedTerms.includes('phytosterols'));
  assert.ok(phy.expandedTerms.includes('dyslipidemie'));
  assert.ok(phy.expandedTerms.includes('cholesterol'));
  assert.ok(phy.expandedTerms.includes('ldl'));

  const statin = expandClinicalTerms('atorvastatine myalgie');
  assert.equal(statin.expandedTerms.includes('cardiosmile'), false);
});

test('diabetes-canada-cardiorenal-protection pack validates cleanly and cardiorenal synonyms expand without polluting generic queries', () => {
  const packPath = path.join(ROOT, 'protocols', 'clinical-evidence', 'diabetes-canada-cardiorenal-protection.json');
  const pack = JSON.parse(fs.readFileSync(packPath, 'utf8'));
  assert.deepEqual(validateClinicalEvidencePack(pack), { ok: true, errors: [] });
  assert.equal(pack.items.length, 5);
  for (const item of pack.items) {
    assert.ok((item.relatedProtocolIds || []).includes('chronic-diabete-type-2'), `Expected chronic-diabete-type-2 link on ${item.id}`);
  }

  const statinItem = pack.items.find((item) => item.id === 'dc-2025-cardiorenal-statin-indications-and-targets');
  assert.ok(statinItem);
  assert.match(statinItem.summary.en, /MASLD/);
  assert.match(statinItem.summary.en, /microvascular complications at any age/i);
  assert.match(statinItem.summary.en, />= 2\.0 mmol\/L/);

  const aceiItem = pack.items.find((item) => item.id === 'dc-2025-cardiorenal-acei-arb-vascular-doses-and-bp');
  assert.ok(aceiItem);
  assert.match(aceiItem.summary.en, /Coversyl®\) 8 mg once daily/i);
  assert.doesNotMatch(aceiItem.summary.en, /16 mg/);
  assert.doesNotMatch(aceiItem.summary.fr, /16 mg/);
  assert.match(aceiItem.summary.en, /HOPE cardiovascular-protection target/i);

  const glp1Item = pack.items.find((item) => item.id === 'dc-2025-cardiorenal-glp1-ra-ascvd-and-antiplatelet');
  assert.ok(glp1Item);
  assert.match(glp1Item.summary.en, /not authorized for type 1 diabetes|not approved/i);

  const sglt2Item = pack.items.find((item) => item.id === 'dc-2025-cardiorenal-sglt2i-hf-and-sick-day-rules');
  assert.ok(sglt2Item);
  assert.match(sglt2Item.summary.en, /not approved by Health Canada for type 1 diabetes/i);
  assert.match(sglt2Item.summary.en, /canagliflozin does NOT have a dedicated Canadian HF indication/i);
  assert.match(sglt2Item.summary.fr, /canagliflozine n’a PAS d’indication IC au Canada/i);
  assert.match(sglt2Item.summary.en, /eGFR >= 20 mL\/min\/1\.73 m²/);
  assert.match(sglt2Item.summary.en, /sick-day/i);

  const finItem = pack.items.find((item) => item.id === 'dc-2025-cardiorenal-finerenone-nsmra-diabetic-ckd');
  assert.ok(finItem);
  assert.match(finItem.summary.en, /10 mg/);
  assert.match(finItem.summary.en, /20 mg/);
  assert.match(finItem.summary.en, /eGFR/);
  assert.match(finItem.summary.en, /K\+ > 5\.5 mmol\/L/);
  assert.match(finItem.summary.en, /4-week up-titration/i);
  assert.equal(pack.provenance.sourceUrls.includes('https://guidelines.diabetes.ca/'), false);
  assert.equal(pack.provenance.sourceUrls.includes('https://www.diabetes.ca/for-professionals/full-guidelines'), true);

  const triples = compileClinicalEvidenceToTriples(pack);
  assert.ok(triples.length > 0);
  const audit = auditClinicalEvidencePack(pack, {
    fileLabel: 'diabetes-canada-cardiorenal-protection.json',
    protocolIds: new Set(['chronic-diabete-type-2', 'chronic-dyslipidemie', 'chronic-hypertension-arterielle']),
    billingActIds: new Set(['prise-en-charge-chronique-initiale', 'prise-en-charge-chronique-suivi', 'ajustement-therapie', 'opinion-pharmaceutique']),
  });
  assert.equal(audit.ok, true);
  assert.equal(audit.overlapMatches, 0);

  const cr = expandClinicalTerms('finerenone protection cardiorénale');
  assert.ok(cr.expandedTerms.includes('finerenone'));
  assert.ok(cr.expandedTerms.includes('diabete'));
  assert.ok(cr.expandedTerms.includes('sglt2'));
  assert.ok(cr.expandedTerms.includes('semaglutide'));

  const met = expandClinicalTerms('metformine glycémie');
  assert.equal(met.expandedTerms.includes('finerenone'), false);
});
