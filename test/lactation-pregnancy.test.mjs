import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LACTATION_PREGNANCY_V1_SCHEMA_VERSION,
  VALID_LACTATION_CATEGORIES,
  summarizeLactationPregnancyCatalog,
  validateLactationPregnancyCatalog,
} from '../clinical/shared/lactation-pregnancy.mjs';
import { auditLactationPregnancyDoc } from '../scripts/audit-clinical-evidence.mjs';
import {
  compileAll,
  compileLactationPregnancyToTriples,
} from '../scripts/compile-protocols-to-dkg.mjs';
import {
  clearPharmasoinsGraphCache,
  lookupLactationPregnancy,
  searchClinicalKnowledge,
} from '../pharmasoins-graph.mjs';
import { compactLactationPregnancyForPrompt, fetchClinicalKnowledgeContext } from '../clinical/shared/dkg-rag.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACK_PATH = path.join(ROOT, 'protocols', 'lactation-pregnancy', 'retail-lactation-pregnancy-safety.json');
const PS = 'https://pharmasoins.ca/ontology#';

function clonePack() {
  return JSON.parse(fs.readFileSync(PACK_PATH, 'utf8'));
}

function buildMockSparqlForLactPreg(doc) {
  const baseUri = `https://pharmasoins.ca/ka/lactation-pregnancy/${doc.id}`;
  return async (_method, _path, body) => {
    const q = String(body?.sparql || '');
    if (q.includes('?p a ps:LactationPregnancyProfile') && q.includes('dcterms:identifier ?id')) {
      return {
        results: {
          bindings: doc.profiles.map((p) => ({
            p: { value: `${baseUri}#profile/${p.id}` },
            id: { value: p.id },
            category: { value: p.category },
            lactCompat: { value: p.lactationCompatibility },
            lactTier: { value: p.lactationRiskTier },
            ...(p.relativeInfantDosePercent ? { rid: { value: p.relativeInfantDosePercent } } : {}),
            milkCat: { value: p.milkSupplyCategory },
            pregRisk: { value: p.pregnancyRiskCategory },
            terato: { value: String(Boolean(p.teratogenicityFlag)) },
            ...(p.lactmedNbkId ? { nbkId: { value: p.lactmedNbkId } } : {}),
            ...(p.lactmedNbkUrl ? { nbkUrl: { value: p.lactmedNbkUrl } } : {}),
            ...(p.lactmedRevisionDate ? { nbkDate: { value: p.lactmedRevisionDate } } : {}),
            ...(p.fdaSetId ? { fdaSetId: { value: p.fdaSetId } } : {}),
            ...(p.fdaEffectiveTime ? { fdaTime: { value: p.fdaEffectiveTime } } : {}),
            retrievedAt: { value: p.retrievedAt },
            ttlDays: { value: String(p.ttlDays) },
          })),
        },
      };
    }
    if (q.includes('?p a ps:LactationPregnancyProfile') && q.includes('VALUES ?pred {')) {
      const bindings = [];
      for (const p of doc.profiles) {
        const uri = `${baseUri}#profile/${p.id}`;
        const addLoc = (pred, val) => {
          if (!val) return;
          bindings.push({ p: { value: uri }, pred: { value: `${PS}${pred}` }, val: { value: val.fr, 'xml:lang': 'fr' } });
          bindings.push({ p: { value: uri }, pred: { value: `${PS}${pred}` }, val: { value: val.en, 'xml:lang': 'en' } });
        };
        addLoc('inn', p.drugName);
        addLoc('drugClass', p.drugClass);
        addLoc('lactationSummary', p.lactationSummary);
        addLoc('pregnancySummary', p.pregnancySummary);
        if (p.infantMonitoring) addLoc('infantMonitoring', p.infantMonitoring);
        if (p.milkSupplyEffect) addLoc('milkSupplyEffect', p.milkSupplyEffect);
        if (p.saferAlternative) addLoc('saferAlternative', p.saferAlternative);
        if (p.healthCanadaDivergenceNote) addLoc('healthCanadaDivergenceNote', p.healthCanadaDivergenceNote);
        if (p.quebecContextNote) addLoc('quebecContextNote', p.quebecContextNote);
        if (p.sourceQuote) bindings.push({ p: { value: uri }, pred: { value: `${PS}sourceQuote` }, val: { value: p.sourceQuote } });
        for (const a of p.aliases ?? []) bindings.push({ p: { value: uri }, pred: { value: `${PS}keyword` }, val: { value: a } });
        for (const pid of p.relatedProtocolIds ?? []) bindings.push({ p: { value: uri }, pred: { value: `${PS}relatedProtocolId` }, val: { value: pid } });
        for (const lc of p.relatedLabIntervalCodes ?? []) bindings.push({ p: { value: uri }, pred: { value: `${PS}relatedLabIntervalCode` }, val: { value: lc } });
      }
      return { results: { bindings } };
    }
    if (q.includes('?p ps:hasCitation')) {
      const bindings = [];
      for (const p of doc.profiles) {
        const uri = `${baseUri}#profile/${p.id}`;
        for (const c of p.citations ?? []) {
          bindings.push({
            p: { value: uri },
            c: { value: `${uri}/citation/${c.id}` },
            authority: { value: c.authority },
            title: { value: c.title },
            url: { value: c.url },
            date: { value: c.publishedDate },
            sourceId: { value: c.sourceId },
            licenceTag: { value: c.licenceTag },
          });
        }
      }
      return { results: { bindings } };
    }
    return { results: { bindings: [] } };
  };
}

test('retail-lactation-pregnancy-safety.json validates cleanly and satisfies all Health Canada & rubric guardrails', () => {
  const doc = clonePack();
  const res = validateLactationPregnancyCatalog(doc);
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.equal(doc.schemaVersion, LACTATION_PREGNANCY_V1_SCHEMA_VERSION);
  assert.equal(doc.verificationStatus, 'community-proposed');
  assert.equal(doc.provenance.curationMode, 'automatically curated; not human verified');
  assert.equal(doc.provenance.humanVerification, 'unverified');

  const summary = summarizeLactationPregnancyCatalog(doc);
  assert.ok(summary.totalProfiles >= 58, `expected >= 58 profiles, got ${summary.totalProfiles}`);
  assert.ok(summary.withLactmedNbk >= 55, `expected >= 55 LactMed NBKs, got ${summary.withLactmedNbk}`);
  assert.equal(summary.withSourceQuote, summary.totalProfiles);
  assert.ok(summary.maxSourceQuoteLength <= 240);
  for (const cat of VALID_LACTATION_CATEGORIES) {
    assert.ok((summary.byCategory[cat] || 0) >= 1, `category ${cat} should be populated`);
  }

  // Gate 2 clinical reconciliations
  const byId = new Map(doc.profiles.map((p) => [p.id, p]));
  const ibu = byId.get('ibuprofen');
  assert.match(ibu.pregnancySummary.fr, /20 à 28 semaines/);
  assert.match(ibu.pregnancySummary.en, /> 28 weeks/);
  assert.match(ibu.pregnancySummary.en, /81 mg\/day/);
  assert.match(ibu.healthCanadaDivergenceNote.en, /30 weeks/);

  const domp = byId.get('domperidone');
  assert.match(domp.lactationSummary.en, /NOT AUTHORIZED/i);
  assert.match(domp.lactationSummary.en, /30 mg\/day/i);
  assert.match(domp.lactationSummary.en, /2023 SSR/i);
  assert.match(domp.lactationSummary.en, /psychiatric withdrawal/i);

  const uli = byId.get('ulipristal-acetate');
  assert.match(uli.lactationSummary.en, /1 WEEK/i);
  assert.match(uli.lactationSummary.en, /24-HOUR/i);

  const cod = byId.get('codeine');
  const tra = byId.get('tramadol');
  assert.equal(cod.lactationRiskTier, 'contraindicated');
  assert.equal(tra.lactationRiskTier, 'contraindicated');

  const pse = byId.get('pseudoephedrine');
  assert.equal(pse.milkSupplyCategory, 'may-decrease');
  assert.match(pse.lactationSummary.en, /24%/);

  const coc = byId.get('ethinyl-estradiol-levonorgestrel-coc');
  assert.match(coc.lactationSummary.en, /6 weeks/);

  const flu = byId.get('fluconazole');
  assert.match(flu.pregnancySummary.en, /150 mg/);

  const val = byId.get('valproic-acid');
  assert.match(val.pregnancySummary.en, /3 months/);
  assert.match(val.pregnancySummary.en, /NEVER abruptly stop/i);

  // Stage 4 polish regression assertions
  assert.ok(domp.citations.some((c) => c.id === 'hc-domp-2023-ssr' && c.url.includes('SSR1691692252806')));
  const topir = byId.get('topiramate');
  assert.ok(topir.citations.some((c) => c.id === 'hc-topiramate-2023-infowatch' && c.url.includes('august-2023.html#a3-2-2')));
  assert.match(byId.get('isotretinoin').infantMonitoring.fr, /811/);
  assert.match(byId.get('isotretinoin').infantMonitoring.en, /811/);
  assert.match(byId.get('finasteride-dutasteride').infantMonitoring.fr, /911/);
  assert.match(byId.get('finasteride-dutasteride').infantMonitoring.en, /911/);
  assert.doesNotMatch(byId.get('doacs-apixaban-rivaroxaban').pregnancySummary.en, /TRIMESTRES/);
  assert.match(byId.get('doacs-apixaban-rivaroxaban').pregnancySummary.en, /ALL TRIMESTERS/);
  const nihLactmedCount = doc.profiles.reduce((n, p) => n + p.citations.filter((c) => c.sourceId === 'nih-lactmed' && c.licenceTag === 'US-Gov-Public-Domain').length, 0);
  const pubmedEutilsCount = doc.profiles.reduce((n, p) => n + p.citations.filter((c) => c.sourceId === 'pubmed-eutilities').length, 0);
  assert.equal(nihLactmedCount, 81);
  assert.equal(pubmedEutilsCount, 0);
  // Ensure RAG compaction keeps unclipped critical endings
  const dompRag = compactLactationPregnancyForPrompt({ ...domp, drugName: domp.drugName.en, lactationSummary: domp.lactationSummary.en, pregnancySummary: domp.pregnancySummary.en });
  assert.match(dompRag.lactationSummary, /2023 SSR.*gradual medical taper required/);
  const valRag = compactLactationPregnancyForPrompt({ ...val, drugName: val.drugName.en, lactationSummary: val.lactationSummary.en, pregnancySummary: val.pregnancySummary.en });
  assert.match(valRag.pregnancySummary, /NEVER abruptly stop/);
  const ibuRag = compactLactationPregnancyForPrompt({ ...ibu, drugName: ibu.drugName.en, lactationSummary: ibu.lactationSummary.en, pregnancySummary: ibu.pregnancySummary.en });
  assert.match(ibuRag.pregnancySummary, /low-dose ASA 81 mg\/day/);

  const fen = byId.get('fenugreek');
  assert.deepEqual(fen.relatedBillingActIds, []);

  // Zero cite-only verbatim quotes and strict registry alignment
  const regMap = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols/sources/registry.json'), 'utf8')).sources.map((s) => [s.id, s]));
  const auditRes = auditLactationPregnancyDoc(doc, { sourceRegistryMap: regMap });
  assert.equal(auditRes.ok, true, auditRes.errors.join('\n'));
});

test('validator rejects PHI, personal phones (while allowing CAPQ 1-800-463-5060), forbidden domains, and PharmaSoins casing', () => {
  {
    const doc = clonePack();
    doc.profiles[0].lactationSummary.en = 'Patient synthetic@example.invalid call 514-555-0199';
    const res = validateLactationPregnancyCatalog(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /email|phone/i);
  }
  {
    const doc = clonePack();
    doc.profiles[0].quebecContextNote.en = 'Visit cps.pharmacists.ca for PharmaSoins note';
    const res = validateLactationPregnancyCatalog(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /forbidden domain/i);
    assert.match(res.errors.join('\n'), /lowercase "s"/i);
  }
  {
    const doc = clonePack();
    doc.profiles[0].lactationCompatibility = 'avoid-or-contraindicated';
    doc.profiles[0].saferAlternative = null;
    const res = validateLactationPregnancyCatalog(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /saferAlternative/i);
  }
});

test('lookupLactationPregnancy resolves Canadian brands and prevents cross-drug false positives', async () => {
  clearPharmasoinsGraphCache();
  const doc = clonePack();
  const req = buildMockSparqlForLactPreg(doc);

  const pax = await lookupLactationPregnancy({ drug: 'Paxlovid', language: 'en', request: req });
  assert.equal(pax.total, 1);
  assert.equal(pax.items[0].id, 'nirmatrelvir-ritonavir');

  const planB = await lookupLactationPregnancy({ drug: 'Plan B', language: 'en', request: req });
  assert.equal(planB.total, 1);
  assert.equal(planB.items[0].id, 'levonorgestrel-ec');

  const ella = await lookupLactationPregnancy({ drug: 'Ella', language: 'en', request: req });
  assert.equal(ella.total, 1);
  assert.equal(ella.items[0].id, 'ulipristal-acetate');

  // False-positive isolation checks
  const cit = await lookupLactationPregnancy({ drug: 'citalopram', language: 'en', request: req });
  assert.deepEqual(cit.items.map((x) => x.id), ['citalopram']);

  const metro = await lookupLactationPregnancy({ drug: 'metronidazole', language: 'en', request: req });
  assert.deepEqual(metro.items.map((x) => x.id), ['metronidazole']);

  const amox = await lookupLactationPregnancy({ drug: 'amoxicillin', language: 'en', request: req });
  assert.deepEqual(amox.items.map((x) => x.id), ['amoxicillin']);

  // PHI rejection on query
  await assert.rejects(() => lookupLactationPregnancy({ query: 'AAAA01010101', request: req }));

  // Semantic search gate + RAG <= 4,000 char compaction check
  const sem = await searchClinicalKnowledge({ query: 'allaitement domperidone', language: 'fr', request: req });
  assert.ok(sem.matchedLactationPregnancy.some((x) => x.id === 'domperidone'));

  const compacted = compactLactationPregnancyForPrompt(sem.matchedLactationPregnancy[0]);
  assert.ok(JSON.stringify(compacted).length <= 1500);
  assert.equal(compacted.emergencyNotice, '911 / Info-Santé 811');
  assert.equal(compacted.curationLabel, 'automatically curated; not human verified');

  const rag = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
    scrubbed: { locale: 'fr', category: 'grossesse', motif: 'allaitement grossesse ibuprofène dompéridone' },
    fetchImpl: async () => new Response(JSON.stringify({
      contextGraphId: 'pharmasoins',
      matchedLactationPregnancy: pax.items.concat(ella.items),
      warning: 'Automatically curated; not human verified.',
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  assert.ok(rag);
  assert.ok(rag.knowledgeMeta.lactationPregnancyCount >= 1);
  assert.ok(JSON.stringify(rag.promptBlock).length <= 4000);
  assert.equal(rag.promptBlock.curationNotice, 'automatically curated; not human verified');
  assert.equal(rag.promptBlock.lactationPregnancy[0].emergencyNotice, '911 / Info-Santé 811');
  assert.equal(rag.promptBlock.lactationPregnancy[0].curationLabel, 'automatically curated; not human verified');
});

test('local .nt compiler emits deterministic licence/provenance triples and HTTP /api/lactation-pregnancy works', async () => {
  const doc = clonePack();
  const triples = compileLactationPregnancyToTriples(doc);
  assert.ok(triples.length > 2000);
  assert.ok(triples.some((t) => t.includes('ps:LactationPregnancyProfile') || t.includes('LactationPregnancyProfile>')));
  assert.ok(triples.some((t) => t.includes('licenceTag')));
  assert.ok(triples.some((t) => t.includes('automatically curated; not human verified')));
  assert.ok(triples.some((t) => t.includes('community-proposed')));

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-lp-nt-'));
  try {
    const compiled = compileAll({ root: ROOT, outDir: tmpOut, onlyLactationPregnancy: true });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, 'lactation-pregnancy-retail-lactation-pregnancy-safety');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }

  const app = createApp({ readerToken: 'lp-test-reader', ownerToken: 'lp-test-owner', publicRead: false });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const port = server.address().port;
    const unauth = await fetch(`http://127.0.0.1:${port}/api/lactation-pregnancy?drug=ibuprofen`);
    assert.equal(unauth.status, 401);
    const badCat = await fetch(`http://127.0.0.1:${port}/api/lactation-pregnancy?category=invalid`, {
      headers: { authorization: 'Bearer lp-test-reader' },
    });
    assert.equal(badCat.status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
