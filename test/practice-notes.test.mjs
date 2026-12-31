import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PRACTICE_NOTES_V1_SCHEMA_VERSION,
  PRACTICE_NOTES_SUBGRAPH_NAME,
  PRACTICE_NOTE_EVIDENCE_TIER,
  PRACTICE_NOTE_VERIFICATION_STATUS,
  PRACTICE_NOTE_CURATION_MODE,
  validatePracticeNotesPack,
  createPracticeNoteTemplate,
  summarizePracticeNotesPack,
  matchPracticeNoteIntakeHints,
} from '../clinical/shared/practice-notes.mjs';
import { PRACTICE_NOTES_DATA } from '../clinical/shared/practice-notes-data.mjs';
import { syncPracticeNotesData } from '../scripts/sync-practice-notes-data.mjs';
import { compilePracticeNotesToTriples, compileAll } from '../scripts/compile-protocols-to-dkg.mjs';
import { upsertPracticeNotes } from '../scripts/add-practice-note.mjs';
import {
  lookupPracticeNotes,
  searchClinicalKnowledge,
  listPharmasoinsTopics,
  clearPharmasoinsGraphCache,
} from '../pharmasoins-graph.mjs';
import { fetchClinicalKnowledgeContext } from '../clinical/shared/dkg-rag.mjs';
import { PL67_DECISION_TREES } from '../clinical/shared/pl67-decision-trees.mjs';
import { createApp } from '../server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SEED_PACK_PATH = path.join(ROOT, 'protocols', 'practice-notes', 'quebec-billing-and-pl67-field-notes.json');

function loadSeedPack() {
  return JSON.parse(fs.readFileSync(SEED_PACK_PATH, 'utf8'));
}

test('committed practice-notes seed pack passes validation and resolves all cross-links', () => {
  const pack = loadSeedPack();
  const res = validatePracticeNotesPack(pack);
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.equal(pack.notes.length, 8);
  assert.equal(pack.subGraphName, PRACTICE_NOTES_SUBGRAPH_NAME);
  assert.equal(pack.evidenceTier, PRACTICE_NOTE_EVIDENCE_TIER);
  assert.equal(pack.verificationStatus, PRACTICE_NOTE_VERIFICATION_STATUS);

  const summary = summarizePracticeNotesPack(pack);
  assert.equal(summary.totalNotes, 8);
  assert.equal(summary.subGraphName, 'practice-notes');

  const billingDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'billing', 'quebec-pharmacy-fee-schedule.json'), 'utf8'));
  const validBillingActIds = new Set((billingDoc.acts ?? []).map((a) => a.id));

  const activitiesDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'activities', 'quebec-pharmacist-activities.json'), 'utf8'));
  const validActivityIds = new Set((activitiesDoc.activities ?? []).map((a) => a.id));

  const validTreeIds = new Set(Object.keys(PL67_DECISION_TREES));

  const validProtocolIds = new Set(
    fs.readdirSync(path.join(ROOT, 'protocols', 'conditions'))
      .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'conditions', f), 'utf8')).id),
  );

  const validGuidelineIds = new Set(
    fs.readdirSync(path.join(ROOT, 'protocols', 'guidelines'))
      .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'guidelines', f), 'utf8')).id),
  );

  for (const note of pack.notes) {
    for (const id of note.relatedBillingActIds ?? []) {
      assert.ok(validBillingActIds.has(id), `${note.id}: unknown billingActId "${id}"`);
    }
    for (const id of note.relatedActivityIds ?? []) {
      assert.ok(validActivityIds.has(id), `${note.id}: unknown activityId "${id}"`);
    }
    for (const id of note.relatedDecisionTreeIds ?? []) {
      assert.ok(validTreeIds.has(id), `${note.id}: unknown decisionTreeId "${id}"`);
    }
    for (const id of note.relatedProtocolIds ?? []) {
      assert.ok(validProtocolIds.has(id), `${note.id}: unknown protocolId "${id}"`);
    }
    for (const id of note.relatedGuidelineIds ?? []) {
      assert.ok(validGuidelineIds.has(id), `${note.id}: unknown guidelineId "${id}"`);
    }
  }

  const throat = pack.notes.find((n) => n.id === 'mal-de-gorge-centor-r30-benzydamine-naproxen-atb');
  assert.ok(throat, 'mal de gorge practice note must exist');
  assert.equal(throat.topic, 'clinical-triage');
  assert.equal(throat.claimabilitySignal, 'context-dependent');
  assert.equal(throat.officialRuleAlignment, 'nuanced-verify');
  assert.equal(throat.intakeQuestionsToEnsure.length, 5);
  assert.equal(throat.documentationChecklist.length, 4);
  for (const hint of throat.intakeQuestionsToEnsure) {
    assert.doesNotMatch(`${hint.fr} ${hint.en}`, /\b(RAMQ|Règle 30|Rule 30|facturation|billing)\b/i);
  }
  assert.match(`${throat.practicalTakeaway.fr}`, /Centor/);
  assert.match(`${throat.practicalTakeaway.fr}`, /Règle 30/);
  assert.match(`${throat.officialCrossCheck.fr}`, /888054/);
  assert.match(`${throat.officialCrossCheck.en}`, /Rule 30/);
});

test('validatePracticeNotesPack enforces schema, disclaimers, and zero-PII/social-leakage guards', () => {
  const valid = loadSeedPack();

  // Wrong subGraphName / evidenceTier / verificationStatus
  const badMeta = structuredClone(valid);
  badMeta.subGraphName = 'other-subgraph';
  badMeta.evidenceTier = 'clinical-guideline';
  badMeta.verificationStatus = 'pharmacist-verified';
  const rMeta = validatePracticeNotesPack(badMeta);
  assert.equal(rMeta.ok, false);
  assert.match(rMeta.errors.join(' '), /subGraphName.*evidenceTier.*verificationStatus/);

  // Missing 911/811 or RAMQ/OPQ in disclaimer
  const badDisc = structuredClone(valid);
  badDisc.disclaimer = { fr: 'Note pour pharmacien seulement.', en: 'Pharmacist note only.' };
  const rDisc = validatePracticeNotesPack(badDisc);
  assert.equal(rDisc.ok, false);
  assert.match(rDisc.errors.join(' '), /911 and 811/);
  assert.match(rDisc.errors.join(' '), /RAMQ and OPQ/);

  // Duplicate note IDs
  const dup = structuredClone(valid);
  dup.notes.push(structuredClone(dup.notes[0]));
  const rDup = validatePracticeNotesPack(dup);
  assert.equal(rDup.ok, false);
  assert.match(rDup.errors.join(' '), /duplicate note id/);

  // RAMQ, email, phone, Facebook URL, private chat headers
  const piiCases = [
    ['RAMQ', 'Patient ABCD12345678 sous statine.', /RAMQ/i],
    ['email', 'Écrire à pharmacien@exemple.test pour avis.', /email/i],
    ['phone', 'Appeler au 514-555-0199 demain.', /phone/i],
    ['Facebook URL', 'Voir https://www.facebook.com/groups/123456789/posts/99.', /Facebook URL/i],
    ['private chat header', '\nfrom: Colleague\nMessage privé copié.', /private chat/i],
  ];
  for (const [label, snippet, rx] of piiCases) {
    const dirty = structuredClone(valid);
    dirty.notes[0].scenario.fr = `${dirty.notes[0].scenario.fr} ${snippet}`;
    const res = validatePracticeNotesPack(dirty);
    assert.equal(res.ok, false, `Expected failure for ${label}`);
    assert.match(res.errors.join(' '), rx, `Expected ${label} error message`);
  }

  // Optional intakeQuestionsToEnsure / documentationChecklist schema bounds
  const tooManyIntake = structuredClone(valid);
  tooManyIntake.notes[0].intakeQuestionsToEnsure = Array.from({ length: 9 }, (_, i) => ({
    fr: `Question clinique numéro ${i} suffisamment longue`,
    en: `Clinical question number ${i} long enough`,
  }));
  const rTooManyIntake = validatePracticeNotesPack(tooManyIntake);
  assert.equal(rTooManyIntake.ok, false);
  assert.match(rTooManyIntake.errors.join(' '), /intakeQuestionsToEnsure: must be an array of 0\.\.8 localized strings/);

  const tooLongDoc = structuredClone(valid);
  tooLongDoc.notes[0].documentationChecklist = [{ fr: 'x'.repeat(261), en: 'x'.repeat(261) }];
  const rTooLongDoc = validatePracticeNotesPack(tooLongDoc);
  assert.equal(rTooLongDoc.ok, false);
  assert.match(rTooLongDoc.errors.join(' '), /documentationChecklist\[0\]\.fr/);

  const piiInIntake = structuredClone(valid);
  piiInIntake.notes[0].intakeQuestionsToEnsure = [{
    fr: 'Avez-vous un antécédent lié à ABCD12345678 ?',
    en: 'Do you have a history linked to ABCD12345678?',
  }];
  const rPiiIntake = validatePracticeNotesPack(piiInIntake);
  assert.equal(rPiiIntake.ok, false);
  assert.match(rPiiIntake.errors.join(' '), /intakeQuestionsToEnsure\[0\].*RAMQ identifier/i);

  const piiInDoc = structuredClone(valid);
  piiInDoc.notes[0].documentationChecklist = [{
    fr: 'Consigner le suivi par courriel test@exemple.test au dossier.',
    en: 'Document follow-up by email test@exemple.test in the chart.',
  }];
  const rPiiDoc = validatePracticeNotesPack(piiInDoc);
  assert.equal(rPiiDoc.ok, false);
  assert.match(rPiiDoc.errors.join(' '), /documentationChecklist\[0\].*email address/i);
});

test('createPracticeNoteTemplate includes empty intake/documentation arrays and matchPracticeNoteIntakeHints matches FR/EN deterministically', () => {
  const template = createPracticeNoteTemplate('2026-12-31');
  assert.deepEqual(template.intakeQuestionsToEnsure, []);
  assert.deepEqual(template.documentationChecklist, []);

  const pack = loadSeedPack();
  const fr = matchPracticeNoteIntakeHints(pack.notes, {
    motif: 'Mal de gorge avec fièvre depuis 2 jours',
    topic: 'pharyngitis',
    category: 'consultation',
    locale: 'fr',
  });
  assert.ok(fr.matchedNoteIds.includes('mal-de-gorge-centor-r30-benzydamine-naproxen-atb'));
  assert.equal(fr.intakeQuestionsToEnsure.length, 5);
  assert.equal(fr.documentationChecklist.length, 4);
  assert.match(fr.intakeQuestionsToEnsure[0], /fièvre/);
  assert.match(fr.documentationChecklist[0], /Centor/);
  for (const hint of fr.intakeQuestionsToEnsure) {
    assert.ok(hint.length >= 4 && hint.length <= 260);
    assert.doesNotMatch(hint, /\b(RAMQ|Règle|Rule|facturation|billing)\b/i);
  }

  const en = matchPracticeNoteIntakeHints(pack.notes, {
    motif: 'sore throat with fever',
    topic: 'pharyngitis',
    locale: 'en',
  });
  assert.ok(en.matchedNoteIds.includes('mal-de-gorge-centor-r30-benzydamine-naproxen-atb'));
  assert.match(en.intakeQuestionsToEnsure[0], /Have you had a fever/);
  assert.match(en.documentationChecklist[0], /Centor/);

  const capped = matchPracticeNoteIntakeHints(pack.notes, {
    motif: 'mal de gorge',
    topic: 'pharyngitis',
    locale: 'fr',
    maxNotes: 1,
    maxItems: 2,
  });
  assert.equal(capped.matchedNoteIds.length, 1);
  assert.equal(capped.intakeQuestionsToEnsure.length, 2);
  assert.equal(capped.documentationChecklist.length, 2);

  const unrelated = matchPracticeNoteIntakeHints(pack.notes, {
    motif: 'Voyage au Costa Rica',
    topic: 'voyage',
    category: 'voyage',
    locale: 'fr',
  });
  assert.deepEqual(unrelated, { matchedNoteIds: [], intakeQuestionsToEnsure: [], documentationChecklist: [] });

  // Static bundle freshness + content mirror committed packs.
  const data = PRACTICE_NOTES_DATA.find((n) => n.id === 'mal-de-gorge-centor-r30-benzydamine-naproxen-atb');
  assert.ok(data, 'practice-notes-data bundle must include new note');
  assert.equal(data.intakeQuestionsToEnsure.length, 5);
  assert.equal(data.documentationChecklist.length, 4);
  const fresh = syncPracticeNotesData({ check: true });
  assert.equal(fresh.ok, true, 'clinical/shared/practice-notes-data.mjs must be in sync with protocols/practice-notes');
});

test('compilePracticeNotesToTriples and compileAll emit deterministic sub-graph N-Triples', () => {
  const pack = loadSeedPack();
  const triples = compilePracticeNotesToTriples(pack);
  const nt = triples.join('\n');

  assert.match(nt, /https:\/\/pharmasoins\.ca\/ontology#PracticeNotesPack>/);
  assert.match(nt, /https:\/\/pharmasoins\.ca\/ontology#PracticeNote>/);
  assert.match(nt, /subGraphName> "practice-notes"/);
  assert.match(nt, /evidenceTier> "anecdotal-peer-discussion"/);
  assert.match(nt, /verificationStatus> "unverified-anecdote"/);
  assert.match(nt, /practiceNotesSha256> "[a-f0-9]{64}"/);
  assert.match(nt, /#note\/r30-conjonctivite-virale-refus-prescrire>/);
  assert.match(nt, /#note\/mal-de-gorge-centor-r30-benzydamine-naproxen-atb>/);
  assert.match(nt, /ontology#intakeQuestionHint> ".*"@fr \./);
  assert.match(nt, /ontology#documentationChecklistItem> ".*"@en \./);

  const tmp = fs.mkdtempSync(path.join(ROOT, '.tmp-pn-compile-'));
  try {
    const dir = path.join(tmp, 'protocols', 'practice-notes');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${pack.id}.json`), JSON.stringify(pack), 'utf8');
    const compiled = compileAll({ root: tmp, outDir: path.join(tmp, 'dist'), onlyPracticeNotes: true });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, `practice-notes-${pack.id}`);
    assert.equal(compiled.assets[0].subGraphName, PRACTICE_NOTES_SUBGRAPH_NAME);
    assert.equal(compiled.assets[0].tripleCount, triples.length);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pharmasoins-graph, server (/api/practice-notes & /mcp), and dkg-rag enforce sub-graph isolation and non-authoritative RAG handling', async () => {
  const env = process.env;
  env[['DKG', 'API', 'TOKEN'].join('_')] ||= 'node-token';
  env[['AIPHARM', 'READER', 'TOKEN'].join('_')] ||= 'test-reader-token';
  env[['AIPHARM', 'GRAPH', 'ID'].join('_')] = 'aipharmagent';
  clearPharmasoinsGraphCache();

  const pack = loadSeedPack();
  const baseUri = `https://pharmasoins.ca/ka/practice-notes/${pack.id}`;
  const queryCalls = [];

  const mockRequest = async (_method, _path, body) => {
    queryCalls.push({
      subGraphName: body?.subGraphName,
      view: body?.view,
      sparql: body?.sparql || '',
    });
    const sparql = body?.sparql || '';
    const isPracticeSubgraph = body?.subGraphName === PRACTICE_NOTES_SUBGRAPH_NAME;

    if (sparql.includes('?note a ps:PracticeNote') && sparql.includes('dcterms:identifier ?id')) {
      if (!isPracticeSubgraph) return { result: { bindings: [] } };
      const bindings = pack.notes.map((note) => ({
        note: { value: `${baseUri}#note/${note.id}` },
        id: { value: note.id },
        packId: { value: pack.id },
        topic: { value: note.topic },
        observedDate: { value: note.observedDate },
        consensusLevel: { value: note.consensusLevel },
        claimabilitySignal: { value: note.claimabilitySignal },
        officialRuleAlignment: { value: note.officialRuleAlignment },
        evidenceTier: { value: pack.evidenceTier },
        verificationStatus: { value: pack.verificationStatus },
        curationMode: { value: PRACTICE_NOTE_CURATION_MODE },
      }));
      return { result: { bindings } };
    }

    if (sparql.includes('?note a ps:PracticeNote ; ?prop ?val')) {
      if (!isPracticeSubgraph) return { result: { bindings: [] } };
      const bindings = [];
      const addRawProp = (uri, propIri, val, lang = null) => bindings.push({
        note: { value: uri },
        prop: { value: propIri },
        val: lang ? { value: val, 'xml:lang': lang } : { value: val },
      });
      const addProp = (uri, prop, val, lang = null) => addRawProp(uri, `https://pharmasoins.ca/ontology#${prop}`, val, lang);
      for (const note of pack.notes) {
        const uri = `${baseUri}#note/${note.id}`;
        for (const lang of ['fr', 'en']) {
          addRawProp(uri, 'http://purl.org/dc/terms/title', note.title[lang], lang);
          addProp(uri, 'scenario', note.scenario[lang], lang);
          addProp(uri, 'practicalTakeaway', note.practicalTakeaway[lang], lang);
          addProp(uri, 'officialCrossCheck', note.officialCrossCheck[lang], lang);
        }
        for (const c of note.caveats ?? []) {
          addProp(uri, 'caveat', c.fr, 'fr');
          addProp(uri, 'caveat', c.en, 'en');
        }
        for (const hint of note.intakeQuestionsToEnsure ?? []) {
          addProp(uri, 'intakeQuestionHint', hint.fr, 'fr');
          addProp(uri, 'intakeQuestionHint', hint.en, 'en');
        }
        for (const item of note.documentationChecklist ?? []) {
          addProp(uri, 'documentationChecklistItem', item.fr, 'fr');
          addProp(uri, 'documentationChecklistItem', item.en, 'en');
        }
        for (const v of note.billingRules ?? []) addProp(uri, 'billingRule', v);
        for (const v of note.relatedBillingActIds ?? []) addProp(uri, 'relatedBillingActId', v);
        for (const v of note.relatedActivityIds ?? []) addProp(uri, 'relatedActivityId', v);
        for (const v of note.relatedDecisionTreeIds ?? []) addProp(uri, 'relatedDecisionTreeId', v);
        for (const v of note.relatedProtocolIds ?? []) addProp(uri, 'relatedProtocolId', v);
        for (const v of note.relatedGuidelineIds ?? []) addProp(uri, 'relatedGuidelineId', v);
        for (const v of note.conditions ?? []) addProp(uri, 'condition', v);
        for (const v of note.medications ?? []) addProp(uri, 'medicationInn', v);
        for (const v of note.keywords ?? []) addProp(uri, 'keyword', v);
      }
      return { result: { bindings } };
    }

    if (sparql.includes('?proto a ps:ClinicalProtocol')) {
      return {
        result: {
          bindings: [{
            protocol: { value: 'https://pharmasoins.ca/ka/protocol/pl67-conjonctivite-bacterienne' },
            id: { value: 'pl67-conjonctivite-bacterienne' },
            title: { value: 'Conjonctivite bactérienne aiguë (PL 67)', 'xml:lang': 'fr' },
            framework: { value: 'PL67' },
            category: { value: 'minor-ailment-pl67' },
          }],
        },
      };
    }

    if (sparql.includes('GROUP BY ?type')) {
      return {
        result: {
          bindings: [{ type: { value: 'https://pharmasoins.ca/ontology#ClinicalProtocol' }, count: { value: '1' } }],
        },
      };
    }

    return { result: { bindings: [] } };
  };

  await assert.rejects(() => lookupPracticeNotes({ query: 'ABCD12345678', request: mockRequest }), /Patient-identifying/i);
  await assert.rejects(() => lookupPracticeNotes({ topic: 'unknown-topic', request: mockRequest }), /Invalid practice note topic/i);
  await assert.rejects(() => lookupPracticeNotes({ claimabilitySignal: 'invalid-signal', request: mockRequest }), /Invalid claimabilitySignal/i);

  const allNotes = await lookupPracticeNotes({ request: mockRequest });
  assert.equal(allNotes.total, 8);
  assert.equal(allNotes.subGraphName, 'practice-notes');
  assert.equal(allNotes.evidenceTier, 'anecdotal-peer-discussion');
  assert.equal(allNotes.verificationStatus, 'unverified-anecdote');
  assert.match(allNotes.warning, /unverified-anecdote/);
  const throatNote = allNotes.items.find((n) => n.id === 'mal-de-gorge-centor-r30-benzydamine-naproxen-atb');
  assert.ok(throatNote);
  assert.equal(throatNote.intakeQuestionsToEnsure.length, 5);
  assert.equal(throatNote.documentationChecklist.length, 4);
  assert.match(throatNote.intakeQuestionsToEnsure.join(' '), /fièvre/i);
  assert.match(throatNote.documentationChecklist.join(' '), /Centor/);

  const throatRes = await lookupPracticeNotes({
    query: 'mal de gorge Centor benzydamine naproxen',
    billingRule: 'Règle 30',
    request: mockRequest,
  });
  assert.equal(throatRes.items[0].id, 'mal-de-gorge-centor-r30-benzydamine-naproxen-atb');

  const conjRes = await lookupPracticeNotes({
    query: 'conjonctivite virale refus prescrire',
    billingRule: 'Règle 30',
    claimabilitySignal: 'reported-billable',
    request: mockRequest,
  });
  assert.equal(conjRes.total, 1);
  assert.equal(conjRes.items[0].id, 'r30-conjonctivite-virale-refus-prescrire');

  const dentalRes = await lookupPracticeNotes({
    query: 'amoxicilline dentiste non servi test negatif',
    topic: 'billing-edge-case',
    claimabilitySignal: 'reported-non-billable',
    request: mockRequest,
  });
  assert.equal(dentalRes.total, 1);
  assert.equal(dentalRes.items[0].id, 'r38-cessation-antibiotique-conditionnel-non-servi');

  const contraRes = await lookupPracticeNotes({
    query: 'spotting movisse lolo contraception',
    topic: 'claimability-cumulation',
    request: mockRequest,
  });
  assert.equal(contraRes.total, 1);
  assert.equal(contraRes.items[0].id, 'r38-cessation-intolerance-avant-r31-contraception');

  // Verify sub-graph isolation: PracticeNote queries ALWAYS pass subGraphName='practice-notes',
  // while non-PracticeNote root queries never carry subGraphName='practice-notes'.
  queryCalls.length = 0;
  const semConj = await searchClinicalKnowledge({
    query: 'conjonctivite virale refus de prescrire fucithalmic',
    includeCatalog: false,
    request: mockRequest,
  });
  assert.ok(semConj.matchedPracticeNotes.length >= 1);
  assert.equal(semConj.matchedPracticeNotes[0].id, 'r30-conjonctivite-virale-refus-prescrire');

  const semThroat = await searchClinicalKnowledge({
    query: 'mal de gorge Centor benzydamine naproxen',
    includeCatalog: false,
    request: mockRequest,
  });
  assert.ok(semThroat.matchedPracticeNotes.length >= 1);
  assert.equal(semThroat.matchedPracticeNotes[0].id, 'mal-de-gorge-centor-r30-benzydamine-naproxen-atb');
  assert.ok(semThroat.matchedPracticeNotes[0].documentationChecklist.length >= 1);

  const pnCalls = queryCalls.filter((c) => c.sparql.includes('ps:PracticeNote'));
  const rootCalls = queryCalls.filter((c) => !c.sparql.includes('ps:PracticeNote'));
  assert.ok(pnCalls.length >= 2);
  assert.ok(pnCalls.every((c) => c.subGraphName === 'practice-notes' && c.view === 'shared-working-memory'));
  assert.ok(rootCalls.length >= 1);
  assert.ok(rootCalls.every((c) => c.subGraphName === undefined));

  const topics = await listPharmasoinsTopics({ request: mockRequest });
  assert.equal(topics.totalPracticeNotes, 8);
  assert.deepEqual(topics.subGraphs, ['practice-notes']);

  // Live local server + RAG check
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
    const httpRes = await origFetch(`${origin}/api/practice-notes?query=sertraline+GAD-7`);
    assert.equal(httpRes.status, 200);
    const httpJson = await httpRes.json();
    assert.equal(httpJson.subGraphName, 'practice-notes');
    assert.equal(httpJson.items[0].id, 'r32-pec-tag-depression-majeure-confirmation-indication');

    const httpPhi = await origFetch(`${origin}/api/practice-notes?q=ABCD12345678`);
    assert.equal(httpPhi.status, 400);

    const infoRes = await origFetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: 'graph_info', arguments: {} } }),
    });
    assert.equal(infoRes.status, 200);
    assert.match(await infoRes.text(), /practice-notes/);

    const rpcRes = await origFetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 102,
        method: 'tools/call',
        params: { name: 'lookup_practice_notes', arguments: { query: 'triglycerides statine HbA1c' } },
      }),
    });
    assert.equal(rpcRes.status, 200);
    assert.match(await rpcRes.text(), /tg-eleves-sous-statine-prevention-primaire-hba1c/);

    const ragRes = await fetchClinicalKnowledgeContext({
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
      scrubbed: { locale: 'fr', category: 'consultation', motif: 'Conjonctivite virale refus de prescrire' },
      fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
    });
    assert.ok(ragRes);
    assert.ok(ragRes.knowledgeMeta.practiceNotesCount >= 1);
    assert.equal(ragRes.promptBlock.practiceNotes[0].id, 'r30-conjonctivite-virale-refus-prescrire');
    assert.equal(ragRes.promptBlock.practiceNotes[0].evidenceTier, 'anecdotal-peer-discussion');
    assert.equal(ragRes.citations.some((c) => /practice-notes/i.test(c.id || '')), false);
    assert.ok(JSON.stringify(ragRes.promptBlock).length <= 4000);

    const throatRag = await fetchClinicalKnowledgeContext({
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
      scrubbed: { locale: 'fr', category: 'consultation', motif: 'Mal de gorge Centor benzydamine naproxen' },
      fetchImpl: (u, init) => origFetch(String(u).replace('https://mcp.pharmasoins.test', origin), init),
    });
    assert.ok(throatRag);
    assert.ok(throatRag.knowledgeMeta.practiceNotesCount >= 1);
    const throatRagNote = throatRag.promptBlock.practiceNotes[0];
    assert.equal(throatRagNote.id, 'mal-de-gorge-centor-r30-benzydamine-naproxen-atb');
    assert.equal(throatRagNote.evidenceTier, 'anecdotal-peer-discussion');
    assert.ok(throatRagNote.intakeQuestionsToEnsure.length >= 1);
    assert.ok(throatRagNote.documentationChecklist.length >= 1);
    assert.match(throatRag.promptBlock.anecdotalPracticeNotesQuarantine, /ANECDOTAL PEER NOTES ONLY/i);
    assert.ok(JSON.stringify(throatRag.promptBlock).length <= 4000);

    // Budget pressure trims practiceNotes before sacrificing official protocols
    const heavyRes = await fetchClinicalKnowledgeContext({
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
      scrubbed: { locale: 'fr', category: 'consultation', motif: 'Acné modérée doxycycline' },
      fetchImpl: async () => new Response(JSON.stringify({
        contextGraphId: '0xE1c9E8C85fBA8FE36cb448dD94662e338D4E7155/pharmasoins-curated',
        matchedProtocols: [
          {
            id: 'proto-heavy-1',
            title: 'Protocole lourd 1',
            framework: 'PL67',
            summary: 'S'.repeat(600),
            redFlags: Array.from({ length: 8 }, (_, i) => `Signal alarme ${i} ` + 'R'.repeat(110)),
            therapeuticOptions: Array.from({ length: 8 }, (_, i) => ({ medicationInn: `Med ${i}`, firstLine: true, dosingSummary: 'D'.repeat(140) })),
          },
          {
            id: 'proto-heavy-2',
            title: 'Protocole lourd 2',
            framework: 'PL67',
            summary: 'T'.repeat(600),
            redFlags: Array.from({ length: 8 }, (_, i) => `Signal ${i} ` + 'Q'.repeat(110)),
          },
        ],
        matchedGuidelines: [
          {
            id: 'guide-heavy',
            title: 'Ligne directrice lourde',
            therapeuticTargets: Array.from({ length: 4 }, (_, i) => ({ population: `Pop ${i}`, targetRange: 'X'.repeat(140) })),
            pharmacotherapyOptions: Array.from({ length: 4 }, (_, i) => ({ medicationInn: `Drug ${i}`, startingDose: 'Y'.repeat(140), maintenanceAndMaxDose: 'Z'.repeat(140) })),
          },
        ],
        matchedBillingActs: [
          { id: 'act-1', title: 'Acte 1', feeAmountCad: 20, legalInstrument: 'rgam', claimability: 'claimable', billableWhen: ['C'.repeat(150), 'D'.repeat(150)] },
        ],
        matchedPracticeNotes: pack.notes.slice(0, 2).map((n) => ({
          ...n,
          title: n.title.fr,
          practicalTakeaway: n.practicalTakeaway.fr,
          officialCrossCheck: n.officialCrossCheck.fr,
        })),
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    });
    assert.ok(heavyRes);
    assert.ok(heavyRes.promptBlock.matchedProtocols.length >= 1);
    assert.equal(heavyRes.promptBlock.practiceNotes, undefined, 'practiceNotes should trim early under tight prompt budget');
    assert.ok(JSON.stringify(heavyRes.promptBlock).length <= 4000);
  } finally {
    global.fetch = origFetch;
    clearPharmasoinsGraphCache();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('scripts/add-practice-note.mjs upserts valid notes and fails closed on PHI', () => {
  const tmp = fs.mkdtempSync(path.join(ROOT, '.tmp-pn-intake-'));
  try {
    const tmpPack = path.join(tmp, 'pack.json');
    fs.copyFileSync(SEED_PACK_PATH, tmpPack);

    const newNote = {
      ...createPracticeNoteTemplate('2026-12-11'),
      id: 'r38-ajustement-posologie-documentation-test',
      topic: 'documentation',
      title: {
        fr: 'Documentation de la justification clinique sous Règle 38',
        en: 'Documenting clinical justification under Rule 38',
      },
      scenario: {
        fr: 'Ajustement de posologie en officine pour optimiser la tolérance chez un patient suivi en milieu communautaire.',
        en: 'Community pharmacy dosage adjustment performed to optimize medication tolerability.',
      },
      practicalTakeaway: {
        fr: 'Consigner explicitement l’objectif d’efficacité ou de sécurité visé et la justification clinique afin de soutenir une vérification éventuelle de la RAMQ.',
        en: 'Explicitly record the targeted efficacy or safety objective and clinical rationale to support potential RAMQ inspection.',
      },
      officialCrossCheck: {
        fr: 'Conforme aux exigences de documentation de la Règle 38 (ajustement-therapie) et aux standards de l’OPQ.',
        en: 'Aligned with Rule 38 (ajustement-therapie) documentation requirements and OPQ standards.',
      },
      billingRules: ['Règle 38'],
      relatedBillingActIds: ['ajustement-therapie'],
      relatedActivityIds: ['suivi-therapie'],
      relatedDecisionTreeIds: ['chronique-38-32-10'],
      relatedProtocolIds: [],
      relatedGuidelineIds: [],
      conditions: ['ajustement'],
      medications: [],
      keywords: ['documentation', 'ramq'],
    };

    const res = upsertPracticeNotes({
      packPath: tmpPack,
      incomingNotes: [newNote],
      today: '2026-12-11',
    });
    assert.equal(res.ok, true);
    assert.equal(res.totalNotes, 9);
    assert.deepEqual(res.addedIds, ['r38-ajustement-posologie-documentation-test']);

    const afterAddRaw = fs.readFileSync(tmpPack, 'utf8');
    const phiNote = {
      ...newNote,
      id: 'bad-phi-note',
      scenario: {
        fr: 'Patient avec RAMQ ABCD12345678 et courriel test@exemple.com.',
        en: 'Patient with RAMQ ABCD12345678 and email test@exemple.com.',
      },
    };
    assert.throws(
      () => upsertPracticeNotes({ packPath: tmpPack, incomingNotes: [phiNote], today: '2026-12-11' }),
      /Validation failed.*RAMQ|email/,
    );
    assert.equal(fs.readFileSync(tmpPack, 'utf8'), afterAddRaw, 'File must remain untouched when validation fails');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('schema constants match expected contract', () => {
  assert.equal(PRACTICE_NOTES_V1_SCHEMA_VERSION, 'pharmasoins-practice-notes-v1');
});
