import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PIQ_VACCINES_V1_SCHEMA_VERSION,
  validatePiqVaccineCatalog,
  summarizePiqVaccineCatalog,
} from '../clinical/shared/piq-vaccines.mjs';
import { auditPiqVaccineDoc } from '../scripts/audit-clinical-evidence.mjs';
import { compilePiqVaccinesToTriples, compileAll } from '../scripts/compile-protocols-to-dkg.mjs';
import {
  lookupPiqVaccine,
  searchClinicalKnowledge,
  listPharmasoinsTopics,
  clearPharmasoinsGraphCache,
} from '../pharmasoins-graph.mjs';
import { fetchClinicalKnowledgeContext } from '../clinical/shared/dkg-rag.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function makeSamplePiqCatalog() {
  return {
    schemaVersion: PIQ_VACCINES_V1_SCHEMA_VERSION,
    id: 'test-piq-vaccines',
    jurisdiction: 'QC',
    effectiveDate: '2026-12-10',
    title: {
      fr: 'Catalogue test vaccins PIQ',
      en: 'Test PIQ Vaccine Catalog',
    },
    description: {
      fr: 'Monographies vaccinales synthétiques pour valider le schéma et les outils MCP du PIQ.',
      en: 'Synthetic PIQ vaccine monographs to validate schema and MCP lookup.',
    },
    disclaimer: {
      fr: 'Soutien documentaire uniquement; un pharmacien doit vérifier l’éligibilité au programme gratuit du PIQ avant l’administration. Urgence : 911 ou Info-Santé 811.',
      en: 'Documentation support only; a pharmacist must verify current PIQ public program eligibility before administration. Emergency: 911 or Info-Santé 811.',
    },
    verificationStatus: 'community-proposed',
    provenance: {
      curationMode: 'automatically curated; not human verified',
      humanVerification: 'unverified',
      cleanRoomBasis: 'Synthesized clean-room from MSSS Protocole d\'immunisation du Québec (PIQ) public chapters.',
      lastReviewedAt: '2026-12-10',
      sourceAuthority: 'MSSS — Protocole d\'immunisation du Québec (PIQ)',
      sourceUrls: [
        'https://msss.gouv.qc.ca/professionnels/vaccination/piq-vaccins/zona-su-vaccin-sous-unitaire-contre-le-zona/',
      ],
    },
    vaccines: [
      {
        id: 'zona-su',
        piqCode: 'Zona-SU',
        name: { fr: 'Vaccin sous-unitaire contre le zona', en: 'Recombinant zoster subunit vaccine' },
        category: 'routine-adult',
        vaccineType: 'subunit-recombinant',
        commercialNames: ['Shingrix'],
        availableInCanada: true,
        coverageSummary: {
          hasFree: true,
          hasRecommended: true,
          hasAuthorized: true,
          summary: {
            fr: 'Gratuit (G) dès 71 ans et chez les immunodéprimés de 18 ans et plus; recommandé (R) dès 50 ans; autorisé (A) de 18 à 49 ans avec maladies chroniques ciblées.',
            en: 'Free (G) at age 71+ and in immunocompromised adults aged 18+; recommended (R) at age 50+; authorized (A) ages 18-49 with listed chronic conditions.',
          },
        },
        indications: [
          {
            code: 'G',
            population: { fr: 'Adultes de 71 ans et plus', en: 'Adults aged 71 years and older' },
            criteria: {
              fr: 'Admissible sans frais dans le calendrier régulier québécois pour toute personne âgée de 71 ans et plus.',
              en: 'Publicly funded without charge under the Quebec regular immunization schedule for adults aged 71 and older.',
            },
          },
          {
            code: 'R',
            population: { fr: 'Adultes de 50 ans et plus', en: 'Adults aged 50 years and older' },
            criteria: {
              fr: 'Vaccination recommandée dès 50 ans (non couverte par le programme public sauf condition gratuite applicable).',
              en: 'Recommended from age 50 onward (privately paid unless a public-funding criterion applies).',
            },
          },
          {
            code: 'A',
            population: { fr: 'Adultes de 18 à 49 ans avec maladie chronique à risque', en: 'Adults ages 18-49 with listed chronic conditions' },
            criteria: {
              fr: 'Autorisé chez les personnes de 18 à 49 ans atteintes notamment de diabète insulinodépendant, MPOC/asthme, IRC ou maladie inflammatoire chronique.',
              en: 'Authorized for adults ages 18-49 with higher-risk chronic conditions including insulin-dependent diabetes, COPD/asthma, CKD, or IBD.',
            },
          },
        ],
        dosingSchedules: [
          {
            population: { fr: 'Adultes de 18 ans et plus', en: 'Adults aged 18 years and older' },
            doses: '2 doses',
            route: 'IM',
            schedule: {
              fr: 'Administrer 2 doses par voie intramusculaire avec un intervalle habituel de 2 à 12 mois.',
              en: 'Administer 2 intramuscular doses spaced 2 to 12 months apart.',
            },
            minimumIntervals: {
              fr: 'Intervalle minimal de 4 semaines entre les deux doses (préférer 2 mois en immunodépression).',
              en: 'Minimum interval of 4 weeks between doses (2 months preferred in immunocompromised hosts).',
            },
            booster: null,
          },
        ],
        contraindications: [
          {
            fr: 'Réaction anaphylactique à une dose précédente ou à l’un des composants du produit.',
            en: 'Anaphylaxis following a previous dose or to any vaccine component.',
          },
        ],
        precautions: [
          {
            fr: 'Reporter après la grossesse ou l’allaitement compte tenu du caractère non urgent et des données limitées.',
            en: 'Defer until after pregnancy or breastfeeding given non-urgent timing and limited clinical data.',
          },
        ],
        interchangeability: null,
        pregnancyLactation: {
          fr: 'Non étudié durant la grossesse et l’allaitement : attendre après cette période s’il n’y a pas d’urgence.',
          en: 'Not studied in pregnancy or lactation; defer until afterward unless urgent.',
        },
        relatedProtocolIds: ['pl31-zona'],
        relatedBillingActIds: ['prescription-vaccin', 'administration-vaccination-pharmacien'],
        piqUpdatedDate: '2026-01-29',
        sourceQuote: 'Vacciner les personnes âgées de 71 ans et plus.',
        retrievedAt: '2026-12-10',
        ttlDays: 180,
        citations: [
          {
            id: 'piq-zona-su',
            authority: 'MSSS — PIQ',
            title: 'Zona-SU : vaccin sous-unitaire contre le zona',
            url: 'https://msss.gouv.qc.ca/professionnels/vaccination/piq-vaccins/zona-su-vaccin-sous-unitaire-contre-le-zona/',
            publishedDate: '2026-01-29',
            sourceJurisdiction: 'CA',
          },
        ],
      },
      {
        id: 'tct',
        piqCode: 'TCT',
        name: { fr: 'Test cutané à la tuberculine', en: 'Tuberculin skin test' },
        category: 'diagnostic-tst',
        vaccineType: 'diagnostic',
        commercialNames: ['Tubersol'],
        availableInCanada: true,
        coverageSummary: {
          hasFree: false,
          hasRecommended: false,
          hasAuthorized: true,
          summary: {
            fr: 'Test diagnostique autorisé (A) selon l’indication clinique de dépistage tuberculeux.',
            en: 'Diagnostic test authorized (A) for targeted tuberculosis screening indications.',
          },
        },
        indications: [
          {
            code: 'A',
            population: { fr: 'Personnes ciblées pour dépistage de l’infection tuberculeuse', en: 'Persons targeted for TB infection screening' },
            criteria: {
              fr: 'Administré par voie intradermique selon les protocoles de dépistage avant emploi ou exposition.',
              en: 'Administered intradermally under screening protocols prior to employment or after exposure.',
            },
          },
        ],
        dosingSchedules: [
          {
            population: { fr: 'Tous les âges admissibles', en: 'Eligible ages' },
            doses: '1 test (0,1 mL)',
            route: 'ID',
            schedule: {
              fr: 'Injection intradermique de 0,1 mL (5 UT) à lire après 48 à 72 heures.',
              en: 'Intradermal injection of 0.1 mL (5 TU), read 48 to 72 hours later.',
            },
            minimumIntervals: null,
            booster: null,
          },
        ],
        contraindications: [
          {
            fr: 'Réaction vésiculaire grave ou nécrotique antérieure au TCT.',
            en: 'Prior severe blistering or necrotic reaction to tuberculin skin testing.',
          },
        ],
        precautions: [
          {
            fr: 'Respecter l’intervalle avec les vaccins vivants injectables (simultané ou 4 semaines plus tard).',
            en: 'Observe spacing with live parenteral vaccines (same day or wait 4 weeks).',
          },
        ],
        interchangeability: null,
        pregnancyLactation: null,
        relatedProtocolIds: [],
        relatedBillingActIds: ['administration-vaccination-pharmacien'],
        piqUpdatedDate: null,
        sourceQuote: 'Tubersol (Sanofi Pasteur) est distribué au Canada.',
        retrievedAt: '2026-12-10',
        ttlDays: 180,
        citations: [
          {
            id: 'piq-tct',
            authority: 'MSSS — PIQ',
            title: 'Test cutané à la tuberculine (TCT)',
            url: 'https://msss.gouv.qc.ca/professionnels/vaccination/piq-vaccins/vaccins-et-test-cutane-a-la-tuberculine/',
            publishedDate: '2026-12-10',
            sourceJurisdiction: 'CA',
          },
        ],
      },
    ],
  };
}

test('validatePiqVaccineCatalog enforces coverageSummary parity, strict null discipline, 911/811, and PII guards', () => {
  const valid = makeSamplePiqCatalog();
  assert.deepEqual(validatePiqVaccineCatalog(valid), { ok: true, errors: [] });

  const summary = summarizePiqVaccineCatalog(valid);
  assert.equal(summary.totalVaccines, 2);
  assert.equal(summary.byCoverageCode.G, 1);
  assert.equal(summary.byCoverageCode.R, 1);
  assert.equal(summary.byCoverageCode.A, 2);
  assert.equal(summary.totalIndications, 4);

  const badFlag = structuredClone(valid);
  badFlag.vaccines[1].coverageSummary.hasFree = true;
  assert.match(validatePiqVaccineCatalog(badFlag).errors.join(' '), /must match presence of indication code "G"/);

  const missingNull = structuredClone(valid);
  delete missingNull.vaccines[0].interchangeability;
  assert.equal(validatePiqVaccineCatalog(missingNull).ok, false);

  const forbidden = structuredClone(valid);
  forbidden.vaccines[0].citations[0].url = 'https://www.inspq.qc.ca/immunisation';
  assert.match(validatePiqVaccineCatalog(forbidden).errors.join(' '), /forbidden host/);

  const ramq = structuredClone(valid);
  ramq.vaccines[0].coverageSummary.summary.fr = 'Dossier ABCD12345678 pour Shingrix.';
  assert.match(validatePiqVaccineCatalog(ramq).errors.join(' '), /RAMQ identifier/);

  const badAudit = auditPiqVaccineDoc(valid, {
    protocolIds: new Set(['pl67-pharyngite']),
    billingActIds: new Set(['prescription-vaccin']),
  });
  assert.equal(badAudit.ok, false);
  assert.match(badAudit.errors.join(' '), /unknown protocol|unknown billing act/);
});

test('compilePiqVaccinesToTriples emits PiqVaccine RDF and respects explicit nulls', () => {
  const doc = makeSamplePiqCatalog();
  const triples = compilePiqVaccinesToTriples(doc);
  const nt = triples.join('\n');
  assert.match(nt, /PiqVaccineCatalog>/);
  assert.match(nt, /PiqVaccine>/);
  assert.match(nt, /piqVaccineSha256>/);
  assert.match(nt, /piqCode> "Zona-SU"/);
  assert.match(nt, /coverageCode> "G"/);
  assert.match(nt, /hasFreeProgram> "true"/);
  // TCT (#vaccine/tct) must NOT emit null fields
  assert.equal(/#vaccine\/tct>[^>]+pregnancyLactation>/.test(nt), false);
  assert.equal(/#vaccine\/tct>[^>]+piqUpdatedDate>/.test(nt), false);

  const tmp = fs.mkdtempSync(path.join(ROOT, '.tmp-pv-compile-'));
  try {
    const dir = path.join(tmp, 'protocols', 'piq-vaccines');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${doc.id}.json`), JSON.stringify(doc), 'utf8');
    const compiled = compileAll({ root: tmp, outDir: path.join(tmp, 'dist'), onlyPiqVaccines: true });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, `piq-vaccines-${doc.id}`);
    assert.equal(compiled.assets[0].tripleCount, triples.length);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pharmasoins-graph, server (/api/piq-vaccines & /mcp), and dkg-rag handle PIQ vaccines safely', async () => {
  const env = process.env;
  env[['DKG', 'API', 'TOKEN'].join('_')] ||= 'node-token';
  env[['AIPHARM', 'READER', 'TOKEN'].join('_')] ||= 'test-reader-token';
  env[['AIPHARM', 'GRAPH', 'ID'].join('_')] = 'aipharmagent';
  clearPharmasoinsGraphCache();

  const doc = makeSamplePiqCatalog();
  const zona = doc.vaccines[0];
  const baseUri = `https://pharmasoins.ca/ka/piq-vaccines/${doc.id}`;
  const zonaUri = `${baseUri}#vaccine/${zona.id}`;
  const pneuUri = `${baseUri}#vaccine/pneu-c`;

  const mockRequest = async (_method, _path, body) => {
    const sparql = body?.sparql || '';
    if (sparql.includes('?vac a ps:PiqVaccine') && sparql.includes('ps:piqCode ?piqCode')) {
      return {
        result: {
          bindings: [
            {
              vac: { value: zonaUri },
              id: { value: zona.id },
              piqCode: { value: zona.piqCode },
              category: { value: zona.category },
              vaccineType: { value: zona.vaccineType },
              availableInCanada: { value: 'true' },
              hasFree: { value: 'true' },
              hasRec: { value: 'true' },
              hasAuth: { value: 'true' },
              piqUpdatedDate: { value: zona.piqUpdatedDate },
              retrievedAt: { value: zona.retrievedAt },
              ttlDays: { value: String(zona.ttlDays) },
            },
            {
              vac: { value: pneuUri },
              id: { value: 'pneu-c' },
              piqCode: { value: 'Pneu-C' },
              category: { value: 'routine-pediatric' },
              vaccineType: { value: 'conjugated-inactivated' },
              availableInCanada: { value: 'true' },
              hasFree: { value: 'true' },
              hasRec: { value: 'false' },
              hasAuth: { value: 'true' },
              piqUpdatedDate: { value: '2026-06-01' },
              retrievedAt: { value: '2026-12-10' },
              ttlDays: { value: '180' },
            },
          ],
        },
      };
    }
    if (sparql.includes('VALUES ?pred { ps:vaccineName')) {
      return {
        result: {
          bindings: [
            { vac: { value: zonaUri }, pred: { value: 'https://pharmasoins.ca/ontology#vaccineName' }, val: { value: zona.name.fr, 'xml:lang': 'fr' } },
            { vac: { value: zonaUri }, pred: { value: 'https://pharmasoins.ca/ontology#coverageSummary' }, val: { value: zona.coverageSummary.summary.fr, 'xml:lang': 'fr' } },
            { vac: { value: zonaUri }, pred: { value: 'https://pharmasoins.ca/ontology#commercialName' }, val: { value: 'Shingrix' } },
            { vac: { value: zonaUri }, pred: { value: 'https://pharmasoins.ca/ontology#coverageCode' }, val: { value: 'G' } },
            { vac: { value: zonaUri }, pred: { value: 'https://pharmasoins.ca/ontology#coverageCode' }, val: { value: 'R' } },
            { vac: { value: zonaUri }, pred: { value: 'https://pharmasoins.ca/ontology#coverageCode' }, val: { value: 'A' } },
            { vac: { value: zonaUri }, pred: { value: 'https://pharmasoins.ca/ontology#pregnancyLactation' }, val: { value: zona.pregnancyLactation.fr, 'xml:lang': 'fr' } },
            { vac: { value: pneuUri }, pred: { value: 'https://pharmasoins.ca/ontology#vaccineName' }, val: { value: 'Vaccin conjugué contre le pneumocoque', 'xml:lang': 'fr' } },
            { vac: { value: pneuUri }, pred: { value: 'https://pharmasoins.ca/ontology#coverageSummary' }, val: { value: 'Gratuit (G) chez les nourrissons et les adultes de 65 ans et plus.', 'xml:lang': 'fr' } },
            { vac: { value: pneuUri }, pred: { value: 'https://pharmasoins.ca/ontology#commercialName' }, val: { value: 'Capvaxive' } },
            { vac: { value: pneuUri }, pred: { value: 'https://pharmasoins.ca/ontology#commercialName' }, val: { value: 'Prevnar 20' } },
            { vac: { value: pneuUri }, pred: { value: 'https://pharmasoins.ca/ontology#coverageCode' }, val: { value: 'G' } },
            { vac: { value: pneuUri }, pred: { value: 'https://pharmasoins.ca/ontology#coverageCode' }, val: { value: 'A' } },
          ],
        },
      };
    }
    if (sparql.includes('ps:hasIndication')) {
      return {
        result: {
          bindings: [
            { vac: { value: zonaUri }, ind: { value: `${zonaUri}/indication/0` }, pred: { value: 'https://pharmasoins.ca/ontology#coverageCode' }, val: { value: 'G' } },
            { vac: { value: zonaUri }, ind: { value: `${zonaUri}/indication/0` }, pred: { value: 'https://pharmasoins.ca/ontology#population' }, val: { value: zona.indications[0].population.fr, 'xml:lang': 'fr' } },
            { vac: { value: zonaUri }, ind: { value: `${zonaUri}/indication/0` }, pred: { value: 'https://pharmasoins.ca/ontology#criteria' }, val: { value: zona.indications[0].criteria.fr, 'xml:lang': 'fr' } },
          ],
        },
      };
    }
    if (sparql.includes('ps:hasDosingSchedule')) {
      return {
        result: {
          bindings: [
            { vac: { value: zonaUri }, ds: { value: `${zonaUri}/dosing/0` }, pred: { value: 'https://pharmasoins.ca/ontology#population' }, val: { value: zona.dosingSchedules[0].population.fr, 'xml:lang': 'fr' } },
            { vac: { value: zonaUri }, ds: { value: `${zonaUri}/dosing/0` }, pred: { value: 'https://pharmasoins.ca/ontology#doses' }, val: { value: '2 doses' } },
            { vac: { value: zonaUri }, ds: { value: `${zonaUri}/dosing/0` }, pred: { value: 'https://pharmasoins.ca/ontology#route' }, val: { value: 'IM' } },
            { vac: { value: zonaUri }, ds: { value: `${zonaUri}/dosing/0` }, pred: { value: 'https://pharmasoins.ca/ontology#schedule' }, val: { value: zona.dosingSchedules[0].schedule.fr, 'xml:lang': 'fr' } },
          ],
        },
      };
    }
    if (sparql.includes('VALUES ?listPred { ps:contraindication')) {
      return {
        result: {
          bindings: [
            { vac: { value: zonaUri }, listPred: { value: 'https://pharmasoins.ca/ontology#contraindication' }, node: { value: `${zonaUri}/ci/0` }, label: { value: zona.contraindications[0].fr, 'xml:lang': 'fr' } },
          ],
        },
      };
    }
    if (sparql.includes('?vac ps:hasCitation')) {
      return {
        result: {
          bindings: zona.citations.map((c) => ({
            vac: { value: zonaUri },
            c: { value: `${zonaUri}/citation/${c.id}` },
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
      return { result: { bindings: [{ type: { value: 'https://pharmasoins.ca/ontology#PiqVaccine' }, count: { value: '2' } }] } };
    }
    return { result: { bindings: [] } };
  };

  await assert.rejects(() => lookupPiqVaccine({ query: 'ABCD12345678', request: mockRequest }), /Patient-identifying/i);
  await assert.rejects(() => lookupPiqVaccine({ coverageCode: 'X', request: mockRequest }), /Invalid coverageCode/i);

  const byBrand = await lookupPiqVaccine({ query: 'Shingrix', coverageCode: 'g', freeOnly: true, request: mockRequest });
  assert.equal(byBrand.total, 1);
  assert.equal(byBrand.items[0].id, 'zona-su');
  assert.equal(byBrand.items[0].indications[0].code, 'G');
  assert.equal(byBrand.items[0].dosingSchedules[0].route, 'IM');
  assert.equal(byBrand.items[0].citations.length, 1);

  const byCapvaxive = await lookupPiqVaccine({ query: 'Capvaxive', request: mockRequest });
  assert.equal(byCapvaxive.total, 1);
  assert.equal(byCapvaxive.items[0].id, 'pneu-c');

  const byPneumo = await lookupPiqVaccine({ query: 'pneumocoque', request: mockRequest });
  assert.equal(byPneumo.total, 1);
  assert.equal(byPneumo.items[0].id, 'pneu-c');

  const semVac = await searchClinicalKnowledge({ query: 'vaccin Shingrix 71 ans gratuit', includeCatalog: false, request: mockRequest });
  assert.equal(semVac.matchedPiqVaccines.length, 2);
  assert.equal(semVac.matchedPiqVaccines[0].id, 'zona-su');

  const semNonVac = await searchClinicalKnowledge({ query: 'cystite aigue nitrofurantoine', includeCatalog: false, request: mockRequest });
  assert.equal(semNonVac.matchedPiqVaccines.length, 0);

  const topics = await listPharmasoinsTopics({ request: mockRequest });
  assert.equal(topics.totalPiqVaccines, 2);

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
    const httpRes = await origFetch(`${origin}/api/piq-vaccines?piqCode=Zona-SU`);
    assert.equal(httpRes.status, 200);
    const httpJson = await httpRes.json();
    assert.equal(httpJson.items[0].id, 'zona-su');

    const httpPhi = await origFetch(`${origin}/api/piq-vaccines?q=ABCD12345678`);
    assert.equal(httpPhi.status, 400);

    const rpcRes = await origFetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 89,
        method: 'tools/call',
        params: { name: 'lookup_piq_vaccine', arguments: { query: 'Shingrix', freeOnly: true } },
      }),
    });
    assert.equal(rpcRes.status, 200);
    assert.match(await rpcRes.text(), /Zona-SU/);

    const ragRes = await fetchClinicalKnowledgeContext({
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
      scrubbed: { locale: 'fr', category: 'vaccination', motif: 'Vaccin Shingrix 71 ans gratuit PIQ' },
      fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
    });
    assert.ok(ragRes);
    assert.equal(ragRes.knowledgeMeta.piqVaccineCount, 2);
    assert.equal(ragRes.promptBlock.piqVaccines[0].id, 'zona-su');
    assert.ok(JSON.stringify(ragRes.promptBlock).length <= 4000);
  } finally {
    global.fetch = origFetch;
    clearPharmasoinsGraphCache();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
