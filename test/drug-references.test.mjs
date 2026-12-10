import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DRUG_REFERENCE_V1_SCHEMA_VERSION,
  validateDrugReferenceCatalog,
  summarizeDrugReferenceCatalog,
} from '../clinical/shared/drug-references.mjs';
import { auditDrugReferenceDoc } from '../scripts/audit-clinical-evidence.mjs';
import { compileDrugReferencesToTriples, compileAll } from '../scripts/compile-protocols-to-dkg.mjs';
import {
  lookupDrugReference,
  searchClinicalKnowledge,
  listPharmasoinsTopics,
  clearPharmasoinsGraphCache,
} from '../pharmasoins-graph.mjs';
import { fetchClinicalKnowledgeContext } from '../clinical/shared/dkg-rag.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function makeSampleDrugCatalog() {
  return {
    schemaVersion: DRUG_REFERENCE_V1_SCHEMA_VERSION,
    id: 'test-bill67-drugs',
    jurisdiction: 'QC',
    effectiveDate: '2026-12-09',
    title: {
      fr: 'Catalogue test médicaments PL 67',
      en: 'Test Bill 67 Drug Reference Catalog',
    },
    description: {
      fr: 'Fiches médicaments synthétiques pour valider la compilation et la recherche.',
      en: 'Synthetic drug reference entries for compilation and search validation.',
    },
    disclaimer: {
      fr: 'Soutien documentaire uniquement; vérifier la monographie officielle par un pharmacien. Urgence : 911 ou Info-Santé 811.',
      en: 'Documentation support only; a pharmacist must verify official monographs. Emergency: 911 or Info-Santé 811.',
    },
    verificationStatus: 'community-proposed',
    provenance: {
      curationMode: 'automatically curated; not human verified',
      humanVerification: 'unverified',
      cleanRoomBasis: 'Reconstructed from Health Canada DPD API and FDA/DailyMed label facts.',
      lastReviewedAt: '2026-12-09',
      sourceAuthority: 'Health Canada DPD / openFDA / DailyMed',
      sourceUrls: [
        'https://health-products.canada.ca/api/drug/drugproduct/?lang=fr&type=json&din=02242924',
        'https://dailymed.nlm.nih.gov/dailymed/',
      ],
    },
    entries: [
      {
        id: 'amoxicilline',
        inn: { fr: 'Amoxicilline', en: 'Amoxicillin' },
        therapeuticClass: { fr: 'Pénicilline / bêta-lactamine', en: 'Penicillin / beta-lactam' },
        bill67Scope: ['pl67-pharyngite-streptocoque', 'pl67-sinusite-bacterienne-aigue'],
        dpdSampleDins: ['02242924'],
        boxedWarnings: {
          fr: 'Aucune mise en garde encadrée FDA; surveiller les réactions d’hypersensibilité grave aux bêta-lactamines.',
          en: 'No FDA boxed warning; monitor for serious beta-lactam hypersensitivity reactions.',
        },
        contraindications: [
          {
            fr: 'Antécédent d’anaphylaxie ou de réaction cutanée grave aux pénicillines.',
            en: 'History of anaphylaxis or severe cutaneous reaction to penicillins.',
          },
        ],
        renalHepaticDosing: {
          fr: 'Réduire l’intervalle posologique si DFGe < 30 mL/min (ex. 500 mg q12h ou q24h si < 10 mL/min).',
          en: 'Extend dosing interval when eGFR < 30 mL/min (e.g., 500 mg q12h, or q24h if < 10 mL/min).',
        },
        keyInteractions: [
          {
            fr: 'Warfarine : élévation possible du RNI; contrôler le RNI pendant l’antibiothérapie.',
            en: 'Warfarin: potential INR elevation; monitor INR during therapy.',
          },
        ],
        pregnancyLactation: {
          fr: 'Compatible durant la grossesse et l’allaitement; observer le nourrisson pour candidose ou diarrhée.',
          en: 'Compatible in pregnancy and lactation; monitor infant for thrush or loose stools.',
        },
        relatedProtocolIds: ['pl67-pharyngite-streptocoque', 'pl67-sinusite-bacterienne-aigue'],
        relatedBillingActIds: ['probleme-sante-courant-evaluation', 'ajustement-therapie'],
        retrievedAt: '2026-12-09',
        citations: [
          {
            id: 'dpd-amox',
            authority: 'Santé Canada DPD',
            title: 'Amoxicilline DIN 02242924',
            url: 'https://health-products.canada.ca/api/drug/drugproduct/?lang=fr&type=json&din=02242924',
            publishedDate: '2026-12-09',
            sourceJurisdiction: 'CA',
          },
          {
            id: 'dailymed-amox',
            authority: 'DailyMed / FDA',
            title: 'Amoxicillin Prescribing Information',
            url: 'https://dailymed.nlm.nih.gov/dailymed/',
            publishedDate: '2026-12-09',
            sourceJurisdiction: 'US',
          },
        ],
      },
    ],
  };
}

test('validateDrugReferenceCatalog enforces DINs, 911/811, HTTPS, and PII guards', () => {
  const valid = makeSampleDrugCatalog();
  assert.deepEqual(validateDrugReferenceCatalog(valid), { ok: true, errors: [] });

  const summary = summarizeDrugReferenceCatalog(valid);
  assert.equal(summary.totalEntries, 1);
  assert.equal(summary.totalDins, 1);

  const badDin = structuredClone(valid);
  badDin.entries[0].dpdSampleDins = ['12345'];
  assert.equal(validateDrugReferenceCatalog(badDin).ok, false);

  const no911 = structuredClone(valid);
  no911.disclaimer.en = 'Pharmacist verification required.';
  assert.equal(validateDrugReferenceCatalog(no911).ok, false);

  const ramq = structuredClone(valid);
  ramq.entries[0].renalHepaticDosing.fr = 'Ajuster pour dossier ABCD12345678.';
  assert.match(validateDrugReferenceCatalog(ramq).errors.join(' '), /RAMQ identifier/);

  const badAudit = auditDrugReferenceDoc(valid, {
    protocolIds: new Set(['pl67-pharyngite-streptocoque']),
    billingActIds: new Set(['probleme-sante-courant-evaluation']),
  });
  assert.equal(badAudit.ok, false);
  assert.match(badAudit.errors.join(' '), /unknown protocol/);

  // Explicit null discipline: null allowed for boxedWarnings/renalHepaticDosing/pregnancyLactation, undefined rejected
  const nullable = structuredClone(valid);
  nullable.entries[0].boxedWarnings = null;
  nullable.entries[0].renalHepaticDosing = null;
  nullable.entries[0].pregnancyLactation = null;
  nullable.entries[0].sourceQuote = 'Extended-spectrum penicillin with renal interval extension below 30 mL/min.';
  assert.deepEqual(validateDrugReferenceCatalog(nullable), { ok: true, errors: [] });
  const nullSummary = summarizeDrugReferenceCatalog(nullable);
  assert.equal(nullSummary.entriesWithSourceQuote, 1);
  assert.equal(nullSummary.nullFieldCounts.boxedWarnings, 1);
  assert.equal(nullSummary.nullFieldCounts.renalHepaticDosing, 1);
  assert.equal(nullSummary.nullFieldCounts.pregnancyLactation, 1);
  const nullTriples = compileDrugReferencesToTriples(nullable).join('\n');
  assert.equal(/boxedWarnings>/.test(nullTriples), false);
  assert.equal(/renalHepaticDosing>/.test(nullTriples), false);
  assert.equal(/pregnancyLactation>/.test(nullTriples), false);
  assert.match(nullTriples, /sourceQuote>/);

  const missingRenal = structuredClone(nullable);
  delete missingRenal.entries[0].renalHepaticDosing;
  assert.equal(validateDrugReferenceCatalog(missingRenal).ok, false);
});

test('compileDrugReferencesToTriples emits DrugReferenceEntry triples and compiles via compileAll', () => {
  const doc = makeSampleDrugCatalog();
  const triples = compileDrugReferencesToTriples(doc);
  const nt = triples.join('\n');
  assert.match(nt, /DrugReferenceCatalog>/);
  assert.match(nt, /DrugReferenceEntry>/);
  assert.match(nt, /dpdDin> "02242924"/);
  assert.match(nt, /boxedWarnings>/);
  assert.match(nt, /renalHepaticDosing>/);
  assert.match(nt, /pregnancyLactation>/);
  assert.match(nt, /drugRefSha256>/);
  assert.match(nt, /sourceJurisdiction> "CA"/);

  const tmp = fs.mkdtempSync(path.join(ROOT, '.tmp-dr-compile-'));
  try {
    const dir = path.join(tmp, 'protocols', 'drug-references');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${doc.id}.json`), JSON.stringify(doc), 'utf8');
    const compiled = compileAll({ root: tmp, outDir: path.join(tmp, 'dist'), onlyDrugRefs: true });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, `drugref-${doc.id}`);
    assert.equal(compiled.assets[0].tripleCount, triples.length);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pharmasoins-graph, server (/api/drug-references & /mcp), and dkg-rag expose drug references', async () => {
  const env = process.env;
  env[['DKG', 'API', 'TOKEN'].join('_')] ||= 'node-token';
  env[['AIPHARM', 'READER', 'TOKEN'].join('_')] ||= 'test-reader-token';
  env[['AIPHARM', 'GRAPH', 'ID'].join('_')] = 'aipharmagent';
  clearPharmasoinsGraphCache();

  const doc = makeSampleDrugCatalog();
  const entry = doc.entries[0];
  const baseUri = `https://pharmasoins.ca/ka/drug-ref/${doc.id}`;
  const entryUri = `${baseUri}#drug/${entry.id}`;

  const mockRequest = async (_method, _path, body) => {
    const sparql = body?.sparql || '';
    if (sparql.includes('?entry a ps:DrugReferenceEntry') && sparql.includes('dcterms:identifier ?id')) {
      return {
        result: {
          bindings: [{
            entry: { value: entryUri },
            id: { value: entry.id },
            retrievedAt: { value: entry.retrievedAt },
          }],
        },
      };
    }
    if (sparql.includes('VALUES ?pred { ps:inn')) {
      return {
        result: {
          bindings: [
            { entry: { value: entryUri }, pred: { value: 'https://pharmasoins.ca/ontology#inn' }, val: { value: entry.inn.fr, 'xml:lang': 'fr' } },
            { entry: { value: entryUri }, pred: { value: 'https://pharmasoins.ca/ontology#therapeuticClass' }, val: { value: entry.therapeuticClass.fr, 'xml:lang': 'fr' } },
            { entry: { value: entryUri }, pred: { value: 'https://pharmasoins.ca/ontology#boxedWarnings' }, val: { value: entry.boxedWarnings.fr, 'xml:lang': 'fr' } },
            { entry: { value: entryUri }, pred: { value: 'https://pharmasoins.ca/ontology#renalHepaticDosing' }, val: { value: entry.renalHepaticDosing.fr, 'xml:lang': 'fr' } },
            { entry: { value: entryUri }, pred: { value: 'https://pharmasoins.ca/ontology#pregnancyLactation' }, val: { value: entry.pregnancyLactation.fr, 'xml:lang': 'fr' } },
            { entry: { value: entryUri }, pred: { value: 'https://pharmasoins.ca/ontology#bill67Scope' }, val: { value: 'pl67-pharyngite-streptocoque' } },
            { entry: { value: entryUri }, pred: { value: 'https://pharmasoins.ca/ontology#dpdDin' }, val: { value: '02242924' } },
            { entry: { value: entryUri }, pred: { value: 'https://pharmasoins.ca/ontology#relatedProtocolId' }, val: { value: 'pl67-pharyngite-streptocoque' } },
          ],
        },
      };
    }
    if (sparql.includes('VALUES ?pred { ps:contraindication')) {
      return {
        result: {
          bindings: [
            { entry: { value: entryUri }, pred: { value: 'https://pharmasoins.ca/ontology#contraindication' }, node: { value: `${entryUri}/ci/0` }, label: { value: entry.contraindications[0].fr, 'xml:lang': 'fr' } },
            { entry: { value: entryUri }, pred: { value: 'https://pharmasoins.ca/ontology#keyInteraction' }, node: { value: `${entryUri}/interaction/0` }, label: { value: entry.keyInteractions[0].fr, 'xml:lang': 'fr' } },
          ],
        },
      };
    }
    if (sparql.includes('hasCitation')) {
      return {
        result: {
          bindings: entry.citations.map((c) => ({
            entry: { value: entryUri },
            c: { value: `${entryUri}/citation/${c.id}` },
            authority: { value: c.authority },
            title: { value: c.title },
            url: { value: c.url },
            date: { value: c.publishedDate },
            jurisdiction: { value: c.sourceJurisdiction },
          })),
        },
      };
    }
    if (sparql.includes('GROUP BY ?type')) {
      return { result: { bindings: [{ type: { value: 'https://pharmasoins.ca/ontology#DrugReferenceEntry' }, count: { value: '1' } }] } };
    }
    return { result: { bindings: [] } };
  };

  await assert.rejects(() => lookupDrugReference({ query: 'ABCD12345678', request: mockRequest }), /Patient-identifying/i);
  await assert.rejects(() => lookupDrugReference({ id: 'bad id', request: mockRequest }), /Invalid drug reference id/i);

  const lookedUp = await lookupDrugReference({ query: 'amoxicilline', request: mockRequest });
  assert.equal(lookedUp.total, 1);
  assert.deepEqual(lookedUp.items[0].dpdSampleDins, ['02242924']);
  assert.equal(lookedUp.items[0].contraindications.length, 1);
  assert.equal(lookedUp.items[0].keyInteractions.length, 1);
  assert.equal(lookedUp.items[0].citations.length, 2);

  const sem = await searchClinicalKnowledge({ query: 'pharyngite', medications: ['amoxicilline'], includeCatalog: false, request: mockRequest });
  assert.equal(sem.matchedDrugReferences.length, 1);
  assert.equal(sem.matchedDrugReferences[0].id, 'amoxicilline');

  const topics = await listPharmasoinsTopics({ request: mockRequest });
  assert.equal(topics.totalDrugReferences, 1);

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
    const httpRes = await origFetch(`${origin}/api/drug-references?q=amoxicilline`);
    assert.equal(httpRes.status, 200);
    const httpJson = await httpRes.json();
    assert.equal(httpJson.items[0].id, 'amoxicilline');

    const httpPhi = await origFetch(`${origin}/api/drug-references?q=ABCD12345678`);
    assert.equal(httpPhi.status, 400);

    const rpcRes = await origFetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 77,
        method: 'tools/call',
        params: { name: 'lookup_drug_reference', arguments: { inn: 'amoxicilline' } },
      }),
    });
    assert.equal(rpcRes.status, 200);
    assert.match(await rpcRes.text(), /02242924/);

    const ragRes = await fetchClinicalKnowledgeContext({
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
      scrubbed: { locale: 'fr', category: 'consultation', motif: 'Mal de gorge', tried: 'amoxicilline' },
      fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
    });
    assert.ok(ragRes);
    assert.equal(ragRes.knowledgeMeta.drugReferenceCount, 1);
    assert.equal(ragRes.promptBlock.drugReferences[0].id, 'amoxicilline');
    assert.ok(JSON.stringify(ragRes.promptBlock).length <= 4000);
  } finally {
    global.fetch = origFetch;
    clearPharmasoinsGraphCache();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
