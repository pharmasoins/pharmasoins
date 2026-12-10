import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TRAVEL_DESTINATIONS_V1_SCHEMA_VERSION,
  validateTravelDestinationCatalog,
  summarizeTravelDestinationCatalog,
} from '../clinical/shared/travel-destinations.mjs';
import { auditTravelDestinationDoc } from '../scripts/audit-clinical-evidence.mjs';
import { compileTravelDestinationsToTriples, compileAll } from '../scripts/compile-protocols-to-dkg.mjs';
import {
  lookupTravelDestination,
  searchClinicalKnowledge,
  listPharmasoinsTopics,
  clearPharmasoinsGraphCache,
} from '../pharmasoins-graph.mjs';
import { fetchClinicalKnowledgeContext } from '../clinical/shared/dkg-rag.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function makeSampleTravelCatalog() {
  return {
    schemaVersion: TRAVEL_DESTINATIONS_V1_SCHEMA_VERSION,
    id: 'test-travel-destinations',
    jurisdiction: 'QC',
    effectiveDate: '2026-12-10',
    title: {
      fr: 'Catalogue test destinations voyage',
      en: 'Test Travel Destination Catalog',
    },
    description: {
      fr: 'Profils santé-voyage synthétiques pour valider le schéma et les outils MCP.',
      en: 'Synthetic travel-health profiles to validate schema and MCP lookup.',
    },
    disclaimer: {
      fr: 'Soutien documentaire uniquement; un pharmacien doit vérifier les avis officiels avant départ. Urgence : 911 ou Info-Santé 811.',
      en: 'Documentation support only; a pharmacist must verify official travel notices before departure. Emergency: 911 or Info-Santé 811.',
    },
    verificationStatus: 'community-proposed',
    provenance: {
      curationMode: 'automatically curated; not human verified',
      humanVerification: 'unverified',
      cleanRoomBasis: 'Synthesized from Global Affairs Canada / PHAC and CDC Travelers Health public guidance.',
      lastReviewedAt: '2026-12-10',
      sourceAuthority: 'Global Affairs Canada / PHAC; US CDC Travelers Health',
      sourceUrls: [
        'https://voyage.gc.ca/destinations/perou',
        'https://wwwnc.cdc.gov/travel/destinations/traveler/none/peru',
      ],
    },
    destinations: [
      {
        id: 'peru',
        iso2: 'PE',
        name: { fr: 'Pérou', en: 'Peru' },
        region: 'South America',
        popularQuebecDestination: true,
        recommendedVaccines: ['hepatite-a', 'typhoide', 'fievre-jaune'],
        requiredVaccines: [],
        yellowFeverRequirement: {
          fr: 'Vaccin non exigé à l’entrée, mais recommandé pour l’Amazonie (< 2 300 m) au moins 10 jours avant l’arrivée.',
          en: 'Not required for entry, but recommended for jungle travel below 2,300 m at least 10 days before arrival.',
        },
        malariaRisk: 'low-regional',
        malariaProphylaxisGuidance: {
          fr: 'Risque régional de paludisme en zone amazonienne (< 2 000 m), nul à Lima et Cusco; choisir atovaquone-proguanil ou doxycycline.',
          en: 'Regional malaria risk in Amazon lowlands below 2,000 m, absent in Lima and Cusco; use atovaquone-proguanil or doxycycline.',
        },
        altitudeRisk: {
          fr: 'Risque élevé d’altitude aiguë à Cusco (3 400 m) et Puno (3 830 m); ascension graduelle et acétazolamide selon l’itinéraire.',
          en: 'High acute altitude risk in Cusco (3,400 m) and Puno (3,830 m); gradual ascent and acetazolamide per itinerary.',
        },
        vectorBorneRisks: ['dengue', 'zika', 'fievre-jaune', 'paludisme'],
        travelersDiarrheaRisk: 'high',
        keyClinicalNotes: [
          {
            fr: 'Vérifier l’itinéraire exact (Côte/Cusco vs Amazonie) avant de prescrire antipaludéen ou d’orienter vers une clinique fièvre jaune.',
            en: 'Verify exact itinerary (coast/Cusco vs Amazon basin) before recommending malaria prophylaxis or Yellow Fever referral.',
          },
        ],
        relatedProtocolIds: ['pl41-mal-aigu-montagnes', 'pl41-prophylaxie-paludisme', 'pl41-diarrhee-voyageur'],
        relatedBillingActIds: ['prescription-preventive', 'prescription-vaccin'],
        sourceQuote: 'Yellow fever vaccination is recommended for all travelers aged 9 months or older visiting Amazon jungle areas below 2,300 m.',
        retrievedAt: '2026-12-10',
        ttlDays: 180,
        citations: [
          {
            id: 'gac-pe',
            authority: 'Gouvernement du Canada / ASPC',
            title: 'Conseils aux voyageurs et avertissements – Pérou',
            url: 'https://voyage.gc.ca/destinations/perou',
            publishedDate: '2026-12-10',
            sourceJurisdiction: 'CA',
          },
          {
            id: 'cdc-pe',
            authority: 'CDC Travelers Health',
            title: 'Travelers Health – Peru',
            url: 'https://wwwnc.cdc.gov/travel/destinations/traveler/none/peru',
            publishedDate: '2026-12-10',
            sourceJurisdiction: 'US',
          },
        ],
      },
      {
        id: 'france',
        iso2: 'FR',
        name: { fr: 'France', en: 'France' },
        region: 'Europe',
        popularQuebecDestination: true,
        recommendedVaccines: ['hepatite-a', 'tetanos-diphterie'],
        requiredVaccines: [],
        yellowFeverRequirement: null,
        malariaRisk: 'none',
        malariaProphylaxisGuidance: null,
        altitudeRisk: null,
        vectorBorneRisks: ['tiques'],
        travelersDiarrheaRisk: 'low',
        keyClinicalNotes: [
          {
            fr: 'Vérifier la mise à jour de la vaccination de base (dCaT, RRO, influenza) avant le départ.',
            en: 'Confirm routine immunizations (Tdap, MMR, influenza) are up to date before departure.',
          },
        ],
        relatedProtocolIds: [],
        relatedBillingActIds: ['prescription-vaccin'],
        sourceQuote: 'Make sure you are up to date on routine vaccines before any international trip.',
        retrievedAt: '2026-12-10',
        ttlDays: 180,
        citations: [
          {
            id: 'gac-fr',
            authority: 'Gouvernement du Canada',
            title: 'Conseils aux voyageurs – France',
            url: 'https://voyage.gc.ca/destinations/france',
            publishedDate: '2026-12-10',
            sourceJurisdiction: 'CA',
          },
        ],
      },
    ],
  };
}

test('validateTravelDestinationCatalog enforces null discipline, malaria rules, 911/811, and PII guards', () => {
  const valid = makeSampleTravelCatalog();
  assert.deepEqual(validateTravelDestinationCatalog(valid), { ok: true, errors: [] });

  const summary = summarizeTravelDestinationCatalog(valid);
  assert.equal(summary.totalDestinations, 2);
  assert.equal(summary.yellowFeverCount, 1);
  assert.equal(summary.altitudeRiskCount, 1);
  assert.equal(summary.byMalariaRisk.none, 1);
  assert.equal(summary.byMalariaRisk['low-regional'], 1);

  const badMalariaNull = structuredClone(valid);
  badMalariaNull.destinations[1].malariaProphylaxisGuidance = { fr: 'Inutile', en: 'Unnecessary' };
  assert.match(validateTravelDestinationCatalog(badMalariaNull).errors.join(' '), /must be explicit null when malariaRisk is "none"/);

  const missingAltitudeNull = structuredClone(valid);
  delete missingAltitudeNull.destinations[1].altitudeRisk;
  assert.equal(validateTravelDestinationCatalog(missingAltitudeNull).ok, false);

  const forbidden = structuredClone(valid);
  forbidden.destinations[0].citations[0].url = 'https://www.inspq.qc.ca/sante-voyage/guide';
  assert.match(validateTravelDestinationCatalog(forbidden).errors.join(' '), /forbidden host/);

  const ramq = structuredClone(valid);
  ramq.destinations[0].keyClinicalNotes[0].fr = 'Dossier ABCD12345678 pour le Pérou.';
  assert.match(validateTravelDestinationCatalog(ramq).errors.join(' '), /RAMQ identifier/);

  const badAudit = auditTravelDestinationDoc(valid, {
    protocolIds: new Set(['pl41-mal-aigu-montagnes']),
    billingActIds: new Set(['prescription-preventive']),
  });
  assert.equal(badAudit.ok, false);
  assert.match(badAudit.errors.join(' '), /unknown protocol/);
});

test('compileTravelDestinationsToTriples emits TravelDestination RDF and skips null fields cleanly', () => {
  const doc = makeSampleTravelCatalog();
  const triples = compileTravelDestinationsToTriples(doc);
  const nt = triples.join('\n');
  assert.match(nt, /TravelDestinationCatalog>/);
  assert.match(nt, /TravelDestination>/);
  assert.match(nt, /travelDestSha256>/);
  assert.match(nt, /iso2> "PE"/);
  assert.match(nt, /yellowFeverRequirement>/);
  assert.match(nt, /altitudeRisk>/);
  // France (#dest/france) must NOT have yellowFeverRequirement/malariaProphylaxisGuidance/altitudeRisk triples
  assert.equal(/#dest\/france>[^>]+yellowFeverRequirement>/.test(nt), false);
  assert.equal(/#dest\/france>[^>]+malariaProphylaxisGuidance>/.test(nt), false);

  const tmp = fs.mkdtempSync(path.join(ROOT, '.tmp-td-compile-'));
  try {
    const dir = path.join(tmp, 'protocols', 'travel-destinations');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${doc.id}.json`), JSON.stringify(doc), 'utf8');
    const compiled = compileAll({ root: tmp, outDir: path.join(tmp, 'dist'), onlyTravelDests: true });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, `travel-dest-${doc.id}`);
    assert.equal(compiled.assets[0].tripleCount, triples.length);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pharmasoins-graph, server (/api/travel-destinations & /mcp), and dkg-rag handle travel destinations safely', async () => {
  const env = process.env;
  env[['DKG', 'API', 'TOKEN'].join('_')] ||= 'node-token';
  env[['AIPHARM', 'READER', 'TOKEN'].join('_')] ||= 'test-reader-token';
  env[['AIPHARM', 'GRAPH', 'ID'].join('_')] = 'aipharmagent';
  clearPharmasoinsGraphCache();

  const doc = makeSampleTravelCatalog();
  const peru = doc.destinations[0];
  const baseUri = `https://pharmasoins.ca/ka/travel-dest/${doc.id}`;
  const peruUri = `${baseUri}#dest/${peru.id}`;

  const mockRequest = async (_method, _path, body) => {
    const sparql = body?.sparql || '';
    if (sparql.includes('?dest a ps:TravelDestination') && sparql.includes('dcterms:identifier ?id')) {
      return {
        result: {
          bindings: [{
            dest: { value: peruUri },
            id: { value: peru.id },
            iso2: { value: peru.iso2 },
            region: { value: peru.region },
            popular: { value: 'true' },
            malariaRisk: { value: peru.malariaRisk },
            diarrheaRisk: { value: peru.travelersDiarrheaRisk },
            retrievedAt: { value: peru.retrievedAt },
            ttlDays: { value: String(peru.ttlDays) },
          }],
        },
      };
    }
    if (sparql.includes('VALUES ?pred { ps:countryName')) {
      return {
        result: {
          bindings: [
            { dest: { value: peruUri }, pred: { value: 'https://pharmasoins.ca/ontology#countryName' }, val: { value: peru.name.fr, 'xml:lang': 'fr' } },
            { dest: { value: peruUri }, pred: { value: 'https://pharmasoins.ca/ontology#yellowFeverRequirement' }, val: { value: peru.yellowFeverRequirement.fr, 'xml:lang': 'fr' } },
            { dest: { value: peruUri }, pred: { value: 'https://pharmasoins.ca/ontology#malariaProphylaxisGuidance' }, val: { value: peru.malariaProphylaxisGuidance.fr, 'xml:lang': 'fr' } },
            { dest: { value: peruUri }, pred: { value: 'https://pharmasoins.ca/ontology#altitudeRisk' }, val: { value: peru.altitudeRisk.fr, 'xml:lang': 'fr' } },
            { dest: { value: peruUri }, pred: { value: 'https://pharmasoins.ca/ontology#recommendedVaccine' }, val: { value: 'hepatite-a' } },
            { dest: { value: peruUri }, pred: { value: 'https://pharmasoins.ca/ontology#relatedProtocolId' }, val: { value: 'pl41-mal-aigu-montagnes' } },
          ],
        },
      };
    }
    if (sparql.includes('ps:clinicalNote')) {
      return {
        result: {
          bindings: [{
            dest: { value: peruUri },
            node: { value: `${peruUri}/note/0` },
            label: { value: peru.keyClinicalNotes[0].fr, 'xml:lang': 'fr' },
          }],
        },
      };
    }
    if (sparql.includes('?dest ps:hasCitation')) {
      return {
        result: {
          bindings: peru.citations.map((c) => ({
            dest: { value: peruUri },
            c: { value: `${peruUri}/citation/${c.id}` },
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
      return { result: { bindings: [{ type: { value: 'https://pharmasoins.ca/ontology#TravelDestination' }, count: { value: '1' } }] } };
    }
    return { result: { bindings: [] } };
  };

  await assert.rejects(() => lookupTravelDestination({ country: 'ABCD12345678', request: mockRequest }), /Patient-identifying/i);
  await assert.rejects(() => lookupTravelDestination({ iso2: 'PER', request: mockRequest }), /Invalid iso2/i);

  const byIso = await lookupTravelDestination({ iso2: 'PE', request: mockRequest });
  assert.equal(byIso.total, 1);
  assert.equal(byIso.items[0].id, 'peru');
  assert.match(byIso.items[0].altitudeRisk, /Cusco/);
  assert.equal(byIso.items[0].citations.length, 2);

  // Conditional YF transit notices (Peru requiredVaccines=[]) must NOT match yellowFeverRequired: true
  const strictYf = await lookupTravelDestination({ yellowFeverRequired: true, request: mockRequest });
  assert.equal(strictYf.total, 0);
  const nonMandateYf = await lookupTravelDestination({ yellowFeverRequired: false, request: mockRequest });
  assert.equal(nonMandateYf.total, 1);

  // Semantic search matches Peru when named, never pollutes non-travel queries like diabète
  const semPeru = await searchClinicalKnowledge({ query: 'altitude Pérou acétazolamide', includeCatalog: false, request: mockRequest });
  assert.equal(semPeru.matchedTravelDestinations.length, 1);
  assert.equal(semPeru.matchedTravelDestinations[0].id, 'peru');

  const semNonTravel = await searchClinicalKnowledge({ query: 'diabète metformine', includeCatalog: false, request: mockRequest });
  assert.equal(semNonTravel.matchedTravelDestinations.length, 0);

  const topics = await listPharmasoinsTopics({ request: mockRequest });
  assert.equal(topics.totalTravelDestinations, 1);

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
    const httpRes = await origFetch(`${origin}/api/travel-destinations?iso2=PE`);
    assert.equal(httpRes.status, 200);
    const httpJson = await httpRes.json();
    assert.equal(httpJson.items[0].id, 'peru');

    const httpPhi = await origFetch(`${origin}/api/travel-destinations?q=ABCD12345678`);
    assert.equal(httpPhi.status, 400);

    const rpcRes = await origFetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 88,
        method: 'tools/call',
        params: { name: 'lookup_travel_destination', arguments: { country: 'Pérou' } },
      }),
    });
    assert.equal(rpcRes.status, 200);
    assert.match(await rpcRes.text(), /Cusco/);

    const ragRes = await fetchClinicalKnowledgeContext({
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
      scrubbed: { locale: 'fr', category: 'voyage', motif: 'Altitude Pérou acétazolamide' },
      fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
    });
    assert.ok(ragRes);
    assert.equal(ragRes.knowledgeMeta.travelDestinationCount, 1);
    assert.equal(ragRes.promptBlock.travelDestinations[0].id, 'peru');
    assert.ok(JSON.stringify(ragRes.promptBlock).length <= 4000);
  } finally {
    global.fetch = origFetch;
    clearPharmasoinsGraphCache();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
