// Clinical AI engine tests — CQL Canada direct (non-Cloudflare ZDR endpoint) via Montréal proxy.
//
// The AI engine is server-side, stateless and pinned to https://direct.api.cql.ca/v1 (ca-bc-direct)
// behind the Montréal Oracle VPS proxy (ca-montreal-1). There is no BYOK header path, no provider
// pool and no third-party cloud fallback: every remote call goes through invokeCqlChatCompletion and
// every failure degrades to the local protocol engine.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { test } from 'node:test';

import {
  AI_PRIVACY_NOTICE,
  analyzeConsultation,
  assistConsultation,
  detectConsultationTopic,
  ensureSevenDimensions,
  fetchClinicalKnowledgeContext,
  formatStructuredClinicalNote,
  gatherCandidateCatalogReferences,
  generateAdaptiveQuestions,
  generateDocumentationDraft,
  generateEvaluationDraft,
  generateFollowUpSuggestion,
  generateInterventionDraft,
  generateTechGuidance,
  ingestClinicalData,
  isDuplicateFixedFormQuestion,
  parseClinicalTextOffline,
  parseNaturalFollowUpText,
  questionsMatchLocale,
  sanitizeImages,
  scrubClinicalPayloadForAi,
  scrubTextForAi,
  translateClinicalSummary,
} from '../clinical/shared/ai-clinical.mjs';
import {
  AI_DEFAULT_PROVIDER,
  AI_FALLBACK_PROVIDER,
  AI_PROVIDERS,
  ALLOWED_CQL_MODELS,
  CQL_DEFAULT_BASE_URL,
  CQL_DEFAULT_COMPLEX_MODEL,
  CQL_DEFAULT_LIGHT_MODEL,
  CQL_REGION,
  CQL_REQUIRED_HOST,
  computeClinicalReasoningEffort,
  getPublicAiStatus,
  invokeClinicalAi,
  modelDisplayLabel,
  resetPoolState,
  testAiConnection,
} from '../clinical/shared/ai-provider.mjs';
import { clearDkgRagCache, DEFAULT_PHARMASOINS_DKG_GRAPH_ID } from '../clinical/shared/dkg-rag.mjs';
import { onRequest as analyzeOnRequest } from '../functions/api/ai/analyze.js';
import { onRequest as assistOnRequest } from '../functions/api/ai/assist.js';
import { onRequest as translateOnRequest } from '../functions/api/ai/translate.js';
import { onRequest as testOnRequest } from '../functions/api/ai/test.js';
import {
  AI_DISCLAIMERS,
  SEVEN_DIMENSION_IDS,
  SUPPORTED_LOCALES,
  getLocalizedCouProtocol,
  getLocalizedGeneralProtocol,
  getLocalizedHypertensionProtocol,
  getLocalizedNewFileProtocol,
  getLocalizedVoyageProtocol,
} from '../clinical/shared/cou-questions-i18n.mjs';

const catalogRaw = await fs.readFile(new URL('../protocols/references-catalog.json', import.meta.url), 'utf8');
const catalogUrls = new Set(JSON.parse(catalogRaw).references.map((r) => r.url));

// ---------------------------------------------------------------------------
// CQL Canada fixtures: test API key + direct.api.cql.ca fetch adapter.
// ---------------------------------------------------------------------------

const TEST_CQL_KEY = 'cql-test-key-secret-do-not-leak';

function cqlEnv(overrides = {}) {
  return {
    CQL_API_KEY: TEST_CQL_KEY,
    CQL_BASE_URL: CQL_DEFAULT_BASE_URL,
    CQL_COMPLEX_MODEL: CQL_DEFAULT_COMPLEX_MODEL,
    CQL_LIGHT_MODEL: CQL_DEFAULT_LIGHT_MODEL,
    ...overrides,
  };
}

function cqlJson(content, { model = CQL_DEFAULT_COMPLEX_MODEL, finishReason = 'stop', promptTokens = 120, cachedTokens = 0, completionTokens = 60 } = {}) {
  return new Response(JSON.stringify({
    model,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: typeof content === 'string' ? content : JSON.stringify(content),
      },
      finish_reason: finishReason,
    }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      prompt_tokens_details: { cached_tokens: cachedTokens },
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

/**
 * Fetch adapter: forwards every CQL /chat/completions call to `handler`
 * and records the exact JSON payload leaving the proxy.
 */
function cqlFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), headers: init?.headers ?? {}, body });
    return handler(String(url), init, body);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

/** Joins every text part of an OpenAI-compatible payload (system + user turns). */
function cqlWireText(payload) {
  return JSON.stringify(payload ?? {});
}

function resetAll() {
  resetPoolState();
}

// ---------------------------------------------------------------------------
// PII firewall (scrubClinicalPayloadForAi)
// ---------------------------------------------------------------------------

test('scrubClinicalPayloadForAi strips all PII and photos while emitting a 5-year age band', () => {
  const scrubbedText = scrubTextForAi(
    'Patient Jean Tremblay RAMQ ABCD95031500 tel 514-555-0199 courriel jean@example.com H2X 1Y4 souffre de toux.',
  );
  assert.doesNotMatch(scrubbedText, /ABCD\s?9503\s?1500/i);
  assert.doesNotMatch(scrubbedText, /514-555-0199/);
  assert.doesNotMatch(scrubbedText, /jean@example\.com/);
  assert.doesNotMatch(scrubbedText, /H2X\s?1Y4/);
  assert.match(scrubbedText, /\[REDACTED(?:_[A-Z]+)?\]/);

  const scrubbed = scrubClinicalPayloadForAi({
    form: {
      locale: 'fr',
      intent: 'symptoms',
      identity: {
        firstName: 'Camille',
        lastName: 'Bouchard',
        fullName: 'Camille Bouchard',
        ramq: 'BOUC95031500',
        dateOfBirth: '1995-03-15',
        phone: '514-555-0144',
        email: 'camille@example.com',
        address: '123 Rue Sainte-Catherine',
        postalCode: 'H2X 1Y4',
        sex: 'female',
        allergies: 'Pénicilline',
        intolerances: 'Aucune',
      },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge intense. Me joindre au 514-555-0144 ou BOUC95031500.',
        photoAttachment: { dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQ==' },
        dynamicQa: [
          { id: 'throat_fever', group: 'clinical', question: 'Fièvre ?', answer: 'Oui', isRedFlag: false },
        ],
      },
    },
    clinical: {
      pharmacistClarification: 'Exsudats blancs observés (camille@example.com).',
    },
  });

  const serialized = JSON.stringify(scrubbed);
  assert.doesNotMatch(serialized, /Camille/i);
  assert.doesNotMatch(serialized, /Bouchard/i);
  assert.doesNotMatch(serialized, /BOUC95031500/);
  assert.doesNotMatch(serialized, /1995-03-15/);
  assert.doesNotMatch(serialized, /514-555-0144/);
  assert.doesNotMatch(serialized, /camille@example\.com/);
  assert.doesNotMatch(serialized, /123 Rue Sainte-Catherine/);
  assert.doesNotMatch(serialized, /H2X 1Y4/);
  assert.doesNotMatch(serialized, /data:image\/jpeg/);

  // Only a coarse cohort leaves the device.
  assert.match(scrubbed.ageBand, /^\d+-\d+\s+ans$|^85\+\s+ans$/);
  assert.equal(scrubbed.ageYears, undefined, 'exact age must not be serialized');
  assert.equal(scrubbed.dateOfBirth, undefined, 'date of birth must not be serialized');
  assert.equal(scrubbed.allergies, 'Pénicilline');
  assert.equal(scrubbed.category, 'consultation');
  assert.match(serialized, /\[REDACTED/);
  assert.doesNotMatch(serialized, /\[masqué\]/);
});

test('scrubClinicalPayloadForAi handles Unicode French names, phone/RAMQ variants, DOBs and blank numbers', () => {
  const scrubbed = scrubClinicalPayloadForAi({
    identity: {
      firstName: 'Émilie',
      lastName: 'Côté',
      fullName: 'Émilie Jean-François Côté',
      dateOfBirth: '1988-04-12',
      ramq: 'BOUC-9503-1500',
      phone: '(514) 555-0199',
      email: 'emilie.cote@example.invalid',
      address: '1234 rue Masson',
      postalCode: 'H1Y 2X1',
    },
    answers: {
      reason: 'Émilie Côté (Jean-François) 1988-04-12 joindre au 5145550199 ou +1 514-555-0199, RAMQ BOUC-9503-1500, 1234 rue Masson.',
      intensity: '',
    },
    clinical: {
      vitals: [{ kind: 'blood-pressure', measuredOn: '2026-12-01', sbp: '', dbp: null, glucose: '' }],
      labs: [{ name: 'Créatinine de Émilie Côté', value: '82', unit: 'µmol/L', date: '2026-12-01' }],
    },
  });

  assert.equal(scrubbed.intensity, null);
  assert.equal(scrubbed.vitals[0].sbp, null);
  assert.equal(scrubbed.vitals[0].dbp, null);
  assert.equal(scrubbed.vitals[0].glucose, null);

  const wire = JSON.stringify(scrubbed);
  for (const leak of ['Émilie', 'Côté', 'Jean-François', '1988-04-12', '5145550199', '514-555-0199', 'BOUC-9503-1500', 'Masson']) {
    assert.equal(wire.includes(leak), false, `scrubber leaked ${leak}`);
  }
});

test('scrubClinicalPayloadForAi ignores an invalid calendar DOB instead of inventing an age band', () => {
  const scrubbed = scrubClinicalPayloadForAi({
    identity: { firstName: 'Jean', lastName: 'Test', dateOfBirth: '1960-00-00' },
    answers: { reason: 'Mal de gorge' },
  });
  assert.ok(!scrubbed.ageBand, 'no age band may be derived from an invalid date');
  assert.equal(scrubbed.ageYears, undefined);
});

// ---------------------------------------------------------------------------
// Adaptive questions & protocol localization
// ---------------------------------------------------------------------------

test('generateAdaptiveQuestions returns tailored local protocols for consultation, voyage and vaccination', async () => {
  const throat = await generateAdaptiveQuestions({ locale: 'fr', category: 'consultation', motif: 'Mal de gorge et fièvre depuis 2 jours' });
  assert.equal(throat.ok, true);
  assert.equal(throat.source, 'protocol-local');
  assert.equal(throat.privacyNotice, AI_PRIVACY_NOTICE);
  assert.ok(throat.questions.length >= 5);
  assert.ok(throat.questions.some((q) => q.group === 'red_flags' && q.redFlagIf === 'yes'));

  const travel = await generateAdaptiveQuestions({ locale: 'fr', category: 'voyage', motif: 'Voyage au Costa Rica' });
  assert.equal(travel.ok, true);
  assert.equal(travel.category, 'voyage');
  assert.ok(travel.questions.length >= 4);

  const vaccine = await generateAdaptiveQuestions({ locale: 'fr', category: 'vaccination', motif: 'Vaccin zona Shingrix' });
  assert.equal(vaccine.ok, true);
  assert.equal(vaccine.category, 'vaccination');
  assert.ok(vaccine.questions.length >= 4);
});

test('generateAdaptiveQuestions injects mal-de-gorge practice-note clinical checks without billing leaks and preserves deterministic Centor questions', async () => {
  resetAll();
  const fetchImpl = cqlFetch(async () => cqlJson({ topicLabel: 'Mal de gorge', questions: [] }));
  await generateAdaptiveQuestions(
    { locale: 'fr', category: 'consultation', motif: 'Mal de gorge et fièvre depuis 2 jours' },
    { env: cqlEnv(), fetchImpl },
  );
  assert.equal(fetchImpl.calls.length, 1, 'practice-note hints must not add any extra network call');
  const sent = fetchImpl.calls[0].body;
  const systemPrompt = sent.messages[0].content;
  const userPrompt = JSON.parse(sent.messages[1].content);
  assert.match(systemPrompt, /requiredClinicalChecks/);
  assert.ok(Array.isArray(userPrompt.requiredClinicalChecks));
  assert.ok(userPrompt.requiredClinicalChecks.length >= 3);
  const checksJoined = JSON.stringify(userPrompt.requiredClinicalChecks);
  assert.doesNotMatch(checksJoined, /\b(RAMQ|Règle 30|Rule 30|facturation|billing|Annexe I)\b/i);
  assert.equal('documentationChecklist' in userPrompt, false);
  assert.equal(systemPrompt.includes('Avez-vous eu de la fièvre'), false, 'system prompt stays static (no per-case hints)');

  resetAll();
  const enFetch = cqlFetch(async () => cqlJson({ topicLabel: 'Sore throat', questions: [] }));
  await generateAdaptiveQuestions(
    { locale: 'en', category: 'consultation', motif: 'sore throat with fever' },
    { env: cqlEnv(), fetchImpl: enFetch },
  );
  const enUser = JSON.parse(enFetch.calls[0].body.messages[1].content);
  assert.ok(enUser.requiredClinicalChecks.some((line) => /Have you had a fever/i.test(line)));

  resetAll();
  const travelFetch = cqlFetch(async () => cqlJson({ topicLabel: 'Voyage', questions: [] }));
  await generateAdaptiveQuestions(
    { locale: 'fr', category: 'voyage', motif: 'Voyage au Costa Rica' },
    { env: cqlEnv(), fetchImpl: travelFetch },
  );
  const travelUser = JSON.parse(travelFetch.calls[0].body.messages[1].content);
  assert.equal('requiredClinicalChecks' in travelUser, false);

  const local = await generateAdaptiveQuestions({
    locale: 'fr',
    category: 'consultation',
    motif: 'Mal de gorge et fièvre depuis 2 jours',
  });
  assert.equal(local.source, 'protocol-local');
  const localIds = new Set(local.questions.map((q) => q.id));
  for (const id of ['throat_fever', 'throat_cough', 'throat_nodes', 'throat_exudate']) {
    assert.ok(localIds.has(id), `deterministic Centor question ${id} must remain intact`);
  }
});

test('generateAdaptiveQuestions bounds a stalled CQL call and falls back to protocol-local', async () => {
  const slowFetch = (_url, init) => new Promise((_resolve, reject) => {
    const onAbort = () => reject(init?.signal?.reason || new DOMException('Aborted', 'TimeoutError'));
    if (init?.signal?.aborted) return onAbort();
    init?.signal?.addEventListener('abort', onAbort, { once: true });
  });
  resetAll();
  const startedAt = Date.now();
  const result = await generateAdaptiveQuestions(
    { locale: 'fr', category: 'consultation', motif: 'Mal de gorge et fièvre depuis 2 jours' },
    { env: cqlEnv(), fetchImpl: slowFetch, timeoutMs: 120 },
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 1000, `expected bounded abort fallback < 1000ms, got ${elapsed}ms`);
  assert.equal(result.ok, true);
  assert.equal(result.source, 'protocol-local');
  assert.ok(result.questions.some((q) => String(q.id).startsWith('throat_')));
});

const ADAPTIVE_CASES = [
  ['cou', getLocalizedCouProtocol, { category: 'cou', motif: '' }],
  ['hypertension', getLocalizedHypertensionProtocol, { category: 'consultation', motif: 'Hypertension artérielle' }],
  ['voyage', getLocalizedVoyageProtocol, { category: 'voyage', motif: 'Voyage au Costa Rica' }],
  ['consultation', getLocalizedGeneralProtocol, { category: 'consultation', motif: 'Consultation générale' }],
];

// Distinctive French strings that must never leak into another locale.
const FRENCH_LEAK = /(grossesse|Avez-vous|Êtes-vous|Quel est le délai|dernières menstruations|Souhaitez-vous|Contraception orale|Tension artérielle|Santé voyage|Évaluation clinique générale|Depuis quand ce problème|Intensité de la gêne|Qu’avez-vous déjà essayé|Date de départ|Vaccins déjà reçus|Préoccupations particulières|médicaments qui accélèrent|test de grossesse)/i;

test('generateAdaptiveQuestions is fully localized for cou, hypertension, voyage and consultation in all 8 locales', async () => {
  assert.deepEqual(SUPPORTED_LOCALES, ['fr', 'en', 'vi', 'es', 'el', 'it', 'zh-Hans', 'zh-Hant']);

  for (const [kind, getProtocol, input] of ADAPTIVE_CASES) {
    const french = getProtocol('fr');
    const frenchLabels = new Set(french.questions.map((q) => q.label));

    for (const locale of SUPPORTED_LOCALES) {
      const out = await generateAdaptiveQuestions({ ...input, locale });
      const expected = getProtocol(locale);
      const label = `${kind}/${locale}`;

      assert.equal(out.ok, true, label);
      assert.equal(out.source, 'protocol-local', label);
      assert.equal(out.privacyNotice, AI_PRIVACY_NOTICE, label);
      assert.ok(out.questions.length >= 4, label);
      assert.equal(questionsMatchLocale(out.questions, locale), true, `${label} locale match`);

      if (locale !== 'fr') {
        assert.doesNotMatch(JSON.stringify(out.questions), FRENCH_LEAK, `${label} French leak`);
        const localized = new Set(expected.questions.map((q) => q.label));
        assert.ok(
          out.questions.filter((q) => localized.has(q.label) || !frenchLabels.has(q.label)).length >= 4,
          `${label} translated question labels`,
        );
      }
    }
  }
});

test('fixed-form topics are detected as duplicates while COU keeps its two clinical exceptions', () => {
  // Generic intake questions already covered by the fixed form are dupes.
  for (const topic of ['voyage', 'vaccination', 'hypertension']) {
    assert.equal(
      isDuplicateFixedFormQuestion('Êtes-vous enceinte ou allaitante ?', topic),
      true,
      `${topic}: pregnancy question duplicates the fixed form`,
    );
  }
  // COU exceptions: a pregnancy-test result question and a severe-asthma question stay useful.
  assert.equal(
    isDuplicateFixedFormQuestion('Avez-vous fait un test de grossesse positif ?', 'cou'),
    false,
    'COU keeps the pregnancy-test result question',
  );
  assert.equal(
    isDuplicateFixedFormQuestion('Avez-vous un asthme sévère non contrôlé ?', 'cou'),
    false,
    'COU keeps the severe-asthma question',
  );
  assert.equal(detectConsultationTopic('', 'nouveau-dossier'), 'nouveau-dossier');
  assert.equal(detectConsultationTopic('Transfert de pharmacie', 'nouveau-dossier'), 'nouveau-dossier');
  assert.equal(detectConsultationTopic('Contraception orale d’urgence', 'cou'), 'cou');
});

test("'nouveau-dossier' is supported in topic/category normalization and the local protocol works in all 8 locales", () => {
  const scrubbed = scrubClinicalPayloadForAi({
    form: { locale: 'fr', answers: { category: 'nouveau-dossier', reason: 'Ouverture de dossier' } },
  });
  assert.equal(scrubbed.category, 'nouveau-dossier');

  const fr = getLocalizedNewFileProtocol('fr');
  assert.equal(fr.topicLabel, 'Nouveau dossier — Collecte de données');
  assert.deepEqual(
    fr.questions.map((question) => question.id),
    ['nd_conditions', 'nd_meds_current', 'nd_prev_pharmacy', 'nd_family_doctor', 'nd_adherence', 'nd_recent_hospital', 'nd_delivery', 'nd_priority_question'],
  );

  const frLabels = new Set(fr.questions.map((question) => question.label));
  for (const locale of SUPPORTED_LOCALES) {
    const protocol = getLocalizedNewFileProtocol(locale);
    assert.ok(protocol.topicLabel.length > 3, `${locale} topicLabel`);
    assert.deepEqual(
      protocol.questions.map((question) => question.id),
      fr.questions.map((question) => question.id),
      `${locale} question ids`,
    );
    if (locale !== 'fr') {
      assert.notEqual(protocol.topicLabel, fr.topicLabel, `${locale} topicLabel must be translated`);
      const localized = new Set(protocol.questions.map((question) => question.label));
      assert.ok(
        [...localized].filter((label) => !frLabels.has(label)).length >= 6,
        `${locale} must translate the fixed new-file questions`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// analyzeConsultation — local protocol engine
// ---------------------------------------------------------------------------

test('analyzeConsultation computes Centor/McIsaac score, escalates red flags, and filters non-catalog URLs', async () => {
  const analysis = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '1995-03-15', sex: 'female', allergies: 'Pénicilline' },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge intense sans toux',
        dynamicQa: [
          { id: 'throat_fever', group: 'clinical', question: 'Fièvre > 38 °C ?', answer: 'Oui', isRedFlag: false },
          { id: 'throat_cough', group: 'clinical', question: 'Toux présente ?', answer: 'Non', isRedFlag: false },
          { id: 'throat_nodes', group: 'clinical', question: 'Ganglions sensibles ?', answer: 'Oui', isRedFlag: false },
          { id: 'throat_exudate', group: 'clinical', question: 'Amygdales avec points blancs ?', answer: 'Oui', isRedFlag: false },
        ],
      },
    },
    pharmacistClarification: 'Test rapide strep disponible sur place.',
  });
  assert.equal(analysis.ok, true);
  assert.equal(analysis.source, 'protocol-local');
  assert.equal(analysis.documentationOnly, true);
  assert.equal(analysis.decisionRapide.triage, null);
  assert.equal(analysis.decisionRapide.triageLabel, '');
  assert.deepEqual(analysis.planRapide, []);
  assert.ok(analysis.decisionRapide.scores.length >= 1);
  assert.equal(analysis.decisionRapide.scores[0].score, 4);
  assert.ok(analysis.explainer.factsUsed.some((line) => line.includes('Test rapide strep disponible')));
  assert.ok(analysis.references.length >= 1);
  for (const ref of analysis.references) {
    assert.ok(catalogUrls.has(ref.url), `reference URL must exist in catalog: ${ref.url}`);
  }

  const emergency = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '1990-01-01', sex: 'male' },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge',
        dynamicQa: [
          { id: 'rf_airway', group: 'red_flags', question: 'Difficulté à respirer ou à avaler votre salive ?', answer: 'Oui', isRedFlag: true },
        ],
      },
    },
  });
  assert.equal(emergency.documentationOnly, true);
  assert.equal(emergency.decisionRapide.triage, null);
  assert.equal(emergency.decisionRapide.triageLabel, '');
  assert.deepEqual(emergency.planRapide, []);
  assert.ok(emergency.decisionRapide.reportedRedFlags.length >= 1);
  assert.match(emergency.decisionRapide.reportedRedFlags[0], /respirer|avaler/i);
});

test('analyzeConsultation emits compact documentation summary and AQPP claimability RAG across rules', async () => {
  const strep = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '1992-07-10', sex: 'female' },
      answers: { category: 'consultation', reason: 'Mal de gorge intense et fièvre depuis 24h' },
    },
  });
  assert.equal(strep.documentationOnly, true);
  assert.ok(strep.decisionRapide.headline.length <= 95);
  assert.ok(strep.decisionRapide.rationale.length <= 240);
  assert.ok(strep.decisionRapide.attentionPoints.length <= 3);
  assert.deepEqual(strep.planRapide, []);
  assert.equal(strep.claimability.rule, 'Règle 30');
  assert.equal(strep.claimability.status, 'potentially-claimable');
  assert.match(strep.claimability.disclaimer, /pharmacien/i);

  const vacc = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '1960-02-01', sex: 'male' },
      answers: { category: 'vaccination', reason: 'Vaccination zona Shingrix et grippe' },
    },
  });
  assert.equal(vacc.claimability.rule, 'Règle 42');
  assert.notEqual(vacc.claimability.rule, 'Règle 31');
});

test('analyzeConsultation infers relevantCalculators contextually across acute, COU, renal and cardiometabolic cases', async () => {
  const viral = await analyzeConsultation({
    locale: 'fr',
    category: 'consultation',
    motif: 'Mal de gorge léger sans fièvre depuis 2 jours',
  });
  assert.deepEqual(viral.relevantCalculators, []);

  const routineNew = await analyzeConsultation({ locale: 'fr', category: 'nouveau-dossier', motif: '' });
  assert.deepEqual(routineNew.relevantCalculators, []);

  const cou = await analyzeConsultation({ locale: 'fr', category: 'cou', motif: 'Contraception orale d’urgence demandée' });
  assert.ok(cou.relevantCalculators.includes('bmi'));

  const uti = await analyzeConsultation({
    locale: 'fr',
    category: 'consultation',
    motif: 'Brûlures mictionnelles et cystite non compliquée',
    labs: [{ name: 'Créatinine', value: 92, unit: 'umol/L' }],
  });
  assert.ok(uti.relevantCalculators.includes('clcr'));
  assert.ok(uti.relevantCalculators.includes('egfr'));

  const hta = await analyzeConsultation({
    locale: 'fr',
    category: 'consultation',
    motif: 'Suivi hypertension artérielle et dyslipidémie',
    vitals: [{ kind: 'blood-pressure', sbp: 148, dbp: 92 }],
  });
  for (const id of ['bmi', 'egfr', 'frs']) {
    assert.ok(hta.relevantCalculators.includes(id), `HTA/dyslipidemia should include ${id}`);
  }
});

test('routine nouveau-dossier submissions return no plan, references or claimability', async () => {
  for (const reason of ['', 'Nouveau dossier patient', 'Ouverture de dossier']) {
    const label = reason || '<empty>';
    const out = await analyzeConsultation({ form: { locale: 'fr', answers: { category: 'nouveau-dossier', reason } } });
    assert.equal(out.ok, true, label);
    assert.equal(out.documentationOnly, true, label);
    assert.deepEqual(out.planRapide, [], `${label}: no pharmacist plan`);
    assert.deepEqual(out.references, [], `${label}: no references`);
    assert.equal(out.claimability, null, `${label}: no claimability`);
    assert.equal(out.decisionRapide.triage, null, `${label}: documentation-only without triage`);
    assert.equal(out.template, 'soap', `${label}: default template soap`);
    assert.ok(typeof out.soapDraft === 'string' && out.soapDraft.length > 40, `${label}: routine new file emits chart-ready soapDraft`);
    for (const heading of ['S — Subjectif :', 'O — Objectif :', 'A — Analyse :', 'P — Plan d’intervention :']) {
      assert.ok(out.soapDraft.includes(heading), `${label}: soapDraft includes ${heading}`);
    }
  }
});

// ---------------------------------------------------------------------------
// analyzeConsultation — CQL Canada direct path
// ---------------------------------------------------------------------------

test('analyzeConsultation Option A reuses cachedDkgContext + previousAnalysis on low effort and escalates on risk deltas', async () => {
  resetAll();
  clearDkgRagCache();
  const capturedMcp = [];
  const capturedLlm = [];

  const mockFetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (String(url).endsWith('/api/clinical-search')) {
      capturedMcp.push(body);
      return Response.json({
        contextGraphId: DEFAULT_PHARMASOINS_DKG_GRAPH_ID,
        matchedProtocols: [{
          id: 'pharyngite',
          title: 'Pharyngite aiguë (INESSS)',
          framework: 'PL 31 / INESSS',
          score: 21,
          citations: [{
            id: 'dkg-pharyngite-opt',
            title: 'Protocole Pharyngite INESSS',
            authority: 'INESSS',
            url: 'https://www.inesss.qc.ca/dkg-opt-pharyngite',
          }],
        }],
        catalogReferences: [],
      });
    }
    capturedLlm.push(body);
    return cqlJson({
      patientSummary: 'Note patient mise à jour avec vos précisions.',
      decisionRapide: {
        triage: 'pharmacist-manageable',
        headline: 'Évaluation pharyngite actualisée',
        rationale: 'Contexte précédent fusionné sans perte de note manuelle.',
        attentionPoints: ['Confirmer tolérance'],
      },
      planRapide: [{ id: 'p1', category: 'Test', label: 'RADT', detail: 'Selon protocole' }],
      explainer: { factsUsed: ['Mal de gorge'], reasoningSteps: ['Fusion Option A'], missingInfo: [] },
      soapDraft: 'S — Subjectif : Mal de gorge.\nO — Objectif : Afébrile, préférence format liquide.\nA — Analyse : Note manuelle conservée.\nP — Plan d’intervention : RADT puis traitement adapté.',
      actType: 'minor-ailment',
      followUpSuggestion: {
        recommended: true,
        actType: 'suivi-clinique',
        firstDueInDays: 3,
        intervalDays: 3,
        plannedCount: 1,
        note: 'Suivi à 72 h si fièvre persistante.',
        rationale: 'Contrôle standard pharyngite.',
      },
    });
  };

  const baseCase = {
    form: {
      locale: 'fr',
      identity: { firstName: 'SecretInc', lastName: 'TestPatient', ramq: 'SECI88010100' },
      answers: { category: 'consultation', reason: 'Mal de gorge depuis 2 jours chez SecretInc' },
    },
    clinical: { evaluation: { meds: 'Acétaminophène' } },
  };
  const env = cqlEnv({ PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' });

  const userPayloadOf = (payload) => {
    const userTurn = (payload?.messages ?? []).find((turn) => turn.role === 'user');
    return JSON.parse(typeof userTurn?.content === 'string' ? userTurn.content : '');
  };

  const initial = await analyzeConsultation(baseCase, { env, fetchImpl: mockFetch });
  assert.equal(initial.ok, true);
  assert.equal(capturedMcp.length, 1);
  assert.equal(initial.aiMeta?.reasoningEffort, 'low');
  assert.ok(initial.dkgCache?.queryFingerprint);
  assert.equal(initial.template, 'soap');
  assert.ok(typeof initial.soapDraft === 'string' && initial.soapDraft.length > 0);

  const existingSoap = 'S — Toux et mal de gorge pour SecretInc SECI88010100.\nO — Afébrile.\nA — Note manuelle du pharmacien conservée.\nP — Test rapide.';
  const nonRiskUpdate = await analyzeConsultation({
    ...baseCase,
    pharmacistClarification: 'Patient préfère un format liquide facile à avaler pour SecretInc',
    previousAnalysis: {
      triage: initial.decisionRapide?.triage,
      headline: initial.decisionRapide?.headline,
      rationale: initial.decisionRapide?.rationale,
      claimabilityRule: initial.claimability?.rule,
      planLabels: (initial.planRapide || []).map((p) => p.label),
      clarificationSnapshot: '',
    },
    existingSoapNote: existingSoap,
    existingPatientSummary: 'Résumé initial rédigé par le pharmacien.',
    cachedDkgContext: initial.dkgCache,
  }, { env, fetchImpl: mockFetch });

  assert.equal(nonRiskUpdate.ok, true);
  assert.equal(capturedMcp.length, 1, 'cachedDkgContext must skip redundant MCP DKG fetch on non-clinical clarification');
  assert.equal(nonRiskUpdate.aiMeta.reasoningEffort, 'low', 'non-risk incremental update must stay on low effort');
  assert.ok(typeof nonRiskUpdate.soapDraft === 'string' && nonRiskUpdate.soapDraft.includes('Note manuelle conservée'));
  assert.ok(nonRiskUpdate.followUpSuggestion?.recommended);

  const wireIncremental = cqlWireText(capturedLlm[1]);
  for (const secret of ['SecretInc', 'TestPatient', 'SECI88010100']) {
    assert.equal(wireIncremental.includes(secret), false, `incremental payload leaked ${secret}`);
  }
  const incUserMsg = userPayloadOf(capturedLlm[1]);
  assert.ok(incUserMsg.previousAnalysis);
  assert.ok(incUserMsg.existingSoapNote.includes('Note manuelle du pharmacien'));

  const riskDeltaUpdate = await analyzeConsultation({
    ...baseCase,
    pharmacistClarification: 'Ajout contexte : prend warfarine et DFGe 32 mL/min',
    previousAnalysis: {
      triage: initial.decisionRapide?.triage,
      headline: initial.decisionRapide?.headline,
      rationale: initial.decisionRapide?.rationale,
    },
    existingSoapNote: existingSoap,
    cachedDkgContext: initial.dkgCache,
  }, { env, fetchImpl: mockFetch });

  assert.equal(riskDeltaUpdate.ok, true);
  assert.equal(capturedMcp.length, 2, 'clinical delta (warfarine/DFGe) must invalidate cachedDkgContext fingerprint');
  assert.equal(riskDeltaUpdate.aiMeta.reasoningEffort, 'high', 'high-risk clinical delta must escalate reasoning to high');
});

test('analyzeConsultation sends a zero-PII CQL Canada payload, pins direct.api.cql.ca and drops hallucinated URLs', async () => {
  resetAll();
  const fetchImpl = cqlFetch(async () => cqlJson({
    patientSummary: 'Pharyngite à évaluer',
    decisionRapide: {
      triage: 'further-assessment',
      headline: 'Test rapide streptococcique indiqué',
      rationale: 'Critères cliniques suggestifs selon INESSS.',
      attentionPoints: ['Allergie pénicilline déclarée'],
    },
    planRapide: [{ id: 'p1', category: 'Test', label: 'Effectuer RADT', detail: 'INESSS' }],
    explainer: {
      factsUsed: ['Fièvre', 'Allergie pénicilline'],
      reasoningSteps: ['Vérifier critères', 'Écarter contre-indications'],
      missingInfo: [],
    },
    references: [
      { id: 'nonexistent-hallucinated-id', url: 'https://evil.invalid/fake-guideline', whyRelevant: 'invented' },
      { id: 'ines-maux-gorge-2016', whyRelevant: 'Protocole pharyngite' },
    ],
  }));

  const result = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: {
        firstName: 'JeanSecret',
        lastName: 'PatientPrive',
        ramq: 'PATJ88041200',
        dateOfBirth: '1988-04-12',
        phone: '514-555-9876',
        email: 'jeansecret@example.com',
        allergies: 'Pénicilline',
      },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge pour JeanSecret PATJ88041200',
        photoAttachment: { dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQ==' },
      },
    },
  }, { env: cqlEnv(), fetchImpl });

  assert.equal(result.source, 'cql');
  assert.equal(result.aiMeta?.region, CQL_REGION);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, `${CQL_DEFAULT_BASE_URL}/chat/completions`);
  assert.equal(fetchImpl.calls[0].headers['User-Agent'], 'Pharmasoins-Proxy/1.0');

  // Routine adult sore throat without red flags/fever runs with reasoning_effort off by default on CQL.
  assert.equal(fetchImpl.calls[0].body.reasoning_effort, 'off');

  const wireText = cqlWireText(fetchImpl.calls[0].body);
  assert.doesNotMatch(wireText, /JeanSecret/);
  assert.doesNotMatch(wireText, /PatientPrive/);
  assert.doesNotMatch(wireText, /PATJ88041200/);
  assert.doesNotMatch(wireText, /514-555-9876/);
  assert.doesNotMatch(wireText, /jeansecret@example\.com/);
  assert.doesNotMatch(wireText, /data:image\/jpeg/);
  // ZDR payload: no tools, grounding, caching or storage fields.
  for (const forbidden of ['"tools"', '"toolConfig"', '"guardrailConfig"', '"googleSearch"', '"cachedContent"', '"store"']) {
    assert.equal(wireText.includes(forbidden), false, `CQL payload must not carry ${forbidden}`);
  }

  assert.ok(result.references.every((r) => catalogUrls.has(r.url)));
  assert.equal(result.references.some((r) => /evil\.invalid/.test(r.url)), false);
  assert.ok(result.decisionRapide.headline.length <= 95);
  assert.ok(result.decisionRapide.rationale.length <= 240);
  assert.ok(result.claimability && typeof result.claimability.rule === 'string');
  assert.equal(result.aiMeta?.provider, 'cql');
  assert.equal(result.aiMeta?.region, CQL_REGION);
  assert.equal(JSON.stringify(result).includes(TEST_CQL_KEY), false);
});

test('analyzeConsultation degrades to protocol-local on CQL 429/503 without any fallback provider', async () => {
  for (const upstreamStatus of [429, 500, 503]) {
    resetAll();
    const fetchImpl = cqlFetch(async () => new Response('{"error":{}}', { status: upstreamStatus }));
    const out = await analyzeConsultation({
      form: { locale: 'fr', answers: { category: 'consultation', reason: 'Mal de gorge intense' } },
    }, { env: cqlEnv(), fetchImpl });

    assert.equal(out.ok, true, `upstream ${upstreamStatus} still returns a local analysis`);
    assert.equal(out.source, 'protocol-local');
    assert.equal(out.documentationOnly, true);
    assert.equal(out.decisionRapide?.triage, null, 'documentation-only mode omits triage classification');
    assert.ok(out.decisionRapide?.headline, 'local documentation summary always produced');
    assert.deepEqual(out.planRapide, []);
    assert.equal(fetchImpl.calls.length, 1, `upstream ${upstreamStatus}: exactly one model call`);
  }
});

// ---------------------------------------------------------------------------
// assistConsultation (5 deterministic modes + CQL Canada intervention)
// ---------------------------------------------------------------------------

test('assistConsultation supports all 5 zero-PII clinical modes deterministically', async () => {
  const secretForm = {
    locale: 'fr',
    intent: 'symptoms',
    identity: {
      firstName: 'SecretPatient',
      lastName: 'NomConfidentiel',
      ramq: 'SECP90010100',
      dateOfBirth: '1990-01-01',
      phone: '514-555-7777',
      email: 'secret@example.com',
      address: '999 Rue Privée',
      sex: 'female',
      allergies: 'Sulfamides',
    },
    answers: {
      category: 'consultation',
      reason: 'Brûlure urinaire pour SecretPatient SECP90010100 tel 514-555-7777',
    },
  };

  for (const mode of ['tech-guidance', 'evaluation', 'intervention', 'documentation', 'followup']) {
    const out = await assistConsultation({
      mode,
      template: 'soap',
      form: secretForm,
      evalNotes: 'Cystite aiguë simple chez SecretPatient.',
      interventionNotes: 'Traitement prescrit après DSQ.',
    });
    assert.equal(out.ok, true, mode);
    assert.equal(out.source, 'protocol-local', mode);
    assert.equal(out.privacyNotice, AI_PRIVACY_NOTICE, mode);
    const dumped = JSON.stringify(out);
    assert.doesNotMatch(dumped, /SecretPatient/);
    assert.doesNotMatch(dumped, /NomConfidentiel/);
    assert.doesNotMatch(dumped, /SECP90010100/);
    assert.doesNotMatch(dumped, /1990-01-01/);
    assert.doesNotMatch(dumped, /514-555-7777/);
    assert.doesNotMatch(dumped, /secret@example\.com/);
    assert.doesNotMatch(dumped, /999 Rue Privée/);
  }

  const bad = await assistConsultation({ mode: 'unknown-mode' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'mode-invalid');
});

test('intervention assist returns a simplified plain-language patient summary', async () => {
  const form = { locale: 'fr', answers: { category: 'consultation', reason: 'HTA non contrôlée' } };
  const offline = await assistConsultation({
    mode: 'intervention',
    form,
    interventionNotes: 'Ajuster amlodipine PRN BID',
  });
  assert.equal(offline.ok, true);
  assert.equal(offline.source, 'protocol-local');
  assert.equal(typeof offline.patientSummary, 'string');
  assert.ok(offline.patientSummary.length > 40);
  assert.doesNotMatch(offline.patientSummary, /\bHTA\b|\bPRN\b|\bBID\b|\bPO\b/, 'jargon abbreviations must be expanded');
  assert.doesNotMatch(offline.patientSummary, /Subjectif|Objectif|Appréciation|Analyse|Plan d’intervention/, 'the patient summary must not be a SOAP note');
  assert.match(offline.patientSummary, /pharmacien/i);
  assert.match(offline.patientSummary, /811|911/);
});

test('assistConsultation intervention runs through CQL Canada and keeps PII local', async () => {
  resetAll();
  const secretForm = {
    locale: 'fr',
    identity: {
      firstName: 'SecretPatient',
      lastName: 'NomConfidentiel',
      ramq: 'SECP90010100',
      dateOfBirth: '1990-01-01',
      phone: '514-555-7777',
      email: 'secret@example.com',
      address: '999 Rue Privée',
      allergies: 'Sulfamides',
    },
    answers: {
      category: 'consultation',
      reason: 'Brûlure urinaire pour SecretPatient SECP90010100 tel 514-555-7777',
    },
  };

  const fetchImpl = cqlFetch(async () => cqlJson({
    actType: 'minor-ailment',
    internalNotes: 'Prescription triméthoprime-sulfaméthoxazole évitée vu allergie sulfamides.',
    patientSummary: 'Hydratation et traitement sécuritaire remis. Consulter si fièvre ou douleur lombaire.',
  }));

  const liveInt = await assistConsultation({
    mode: 'intervention',
    form: secretForm,
    interventionNotes: 'Option sans sulfa choisie pour SecretPatient',
  }, { env: cqlEnv(), fetchImpl });

  assert.equal(liveInt.ok, true);
  assert.equal(liveInt.source, 'cql');
  assert.equal(liveInt.actType, 'minor-ailment');
  assert.match(liveInt.patientSummary, /Hydratation/);

  const wire = cqlWireText(fetchImpl.calls[0].body);
  assert.doesNotMatch(wire, /SecretPatient/);
  assert.doesNotMatch(wire, /NomConfidentiel/);
  assert.doesNotMatch(wire, /SECP90010100/);
  assert.doesNotMatch(wire, /1990-01-01/);
  assert.doesNotMatch(wire, /514-555-7777/);
  assert.doesNotMatch(wire, /secret@example\.com/);
  assert.doesNotMatch(wire, /999 Rue Privée/);
});

test('generateEvaluationDraft, generateInterventionDraft and generateDocumentationDraft route CQL reasoning effort cleanly and emit merged follow-up suggestions', async () => {
  resetAll();
  const fetchImpl = cqlFetch(async () => cqlJson({
    template: 'soap',
    actType: 'minor-ailment',
    text: 'S — Subjectif : Voyage\nO — Objectif : RAS\nA — Analyse : Prévention\nP — Plan d’intervention : Conseils',
    internalNotes: 'Note interne',
    finalNote: 'NOTE CLINIQUE PHARMACIE — [Patient]\n\nMOTIF : Santé voyage',
    patientSummary: 'Prenez vos comprimés selon nos instructions.',
    followUpSuggestion: {
      recommended: true,
      actType: 'suivi-clinique',
      firstDueInDays: 10,
      intervalDays: 10,
      plannedCount: 1,
      note: 'Vérifier tolérance pré-départ.',
      rationale: 'Contrôle recommandé avant le départ.',
    },
  }));

  const draftInput = { locale: 'fr', category: 'voyage', form: { answers: { reason: 'Santé voyage' } } };
  const evalDraft = await generateEvaluationDraft(draftInput, { env: cqlEnv(), fetchImpl });
  assert.equal(evalDraft.source, 'cql');
  assert.equal(evalDraft.followUpSuggestion?.recommended, true);
  assert.equal(evalDraft.followUpSuggestion?.firstDueInDays, 10);

  const interDraft = await generateInterventionDraft(draftInput, { env: cqlEnv(), fetchImpl });
  assert.equal(interDraft.followUpSuggestion?.note, 'Vérifier tolérance pré-départ.');

  const docDraft = await generateDocumentationDraft(draftInput, { env: cqlEnv(), fetchImpl });
  assert.equal(docDraft.source, 'cql');

  assert.equal(fetchImpl.calls.length, 3, 'one CQL call per draft');
  // Routine tasks run with reasoning_effort off by default on Digby-Dart-1.
  assert.equal(fetchImpl.calls[0].body.reasoning_effort, 'off');
  assert.equal(fetchImpl.calls[1].body.reasoning_effort, 'off');
  assert.equal(fetchImpl.calls[2].body.reasoning_effort, 'off');
});

test('generateAdaptiveQuestions routes the fast intake call on CQL reasoning_effort OFF', async () => {
  resetAll();
  const fetchImpl = cqlFetch(async () => cqlJson({ topicLabel: 'Mal de gorge', questions: [] }));
  await generateAdaptiveQuestions(
    { locale: 'fr', category: 'consultation', motif: 'Mal de gorge et fièvre depuis 2 jours' },
    { env: cqlEnv(), fetchImpl },
  );

  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].body.reasoning_effort, 'off');
});

test('generateTechGuidance runs on the fast low/off CQL budget', async () => {
  resetAll();
  const fetchImpl = cqlFetch(async () => cqlJson({
    needsCollection: false,
    summary: 'Validation dossier',
    suggestedVitals: [],
    suggestedLabs: [],
    rationale: 'Motif courant.',
  }));

  const guidance = await generateTechGuidance(
    { locale: 'fr', category: 'voyage', form: { answers: { reason: 'Santé voyage Vietnam' } } },
    { env: cqlEnv(), fetchImpl },
  );
  assert.equal(guidance.ok, true);
  assert.equal(guidance.source, 'cql');
  const sent = fetchImpl.calls[0].body;
  assert.equal(sent.temperature, 0.1);
  assert.equal(sent.reasoning_effort, 'off');
});

// ---------------------------------------------------------------------------
// translateClinicalSummary
// ---------------------------------------------------------------------------

function optionLabel(protocol, questionId, value) {
  return protocol.questions.find((q) => q.id === questionId).options.find((o) => o.value === value).label;
}

test('translateClinicalSummary is a noop when opted out or empty, and synthesizes same-locale subjectiveSummary by default', async () => {
  const optedOut = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'fr',
    includeSubjectiveSummary: false,
    motif: 'Mal de gorge',
    dynamicQa: [{ id: 'cou_delay', question: 'x', answer: 'Moins de 24 h' }],
  });
  assert.equal(optedOut.ok, true);
  assert.equal(optedOut.translated, false);
  assert.equal(optedOut.source, 'noop');
  assert.equal(optedOut.subjectiveSummary, '');
  assert.equal(optedOut.motif, 'Mal de gorge');
  assert.equal(optedOut.privacyNotice, AI_PRIVACY_NOTICE);

  const sameDefault = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'fr',
    motif: 'Mal de gorge',
    dynamicQa: [{ id: 'cou_delay', question: 'x', answer: 'Moins de 24 h' }],
  });
  assert.equal(sameDefault.ok, true);
  assert.equal(sameDefault.translated, false);
  assert.equal(sameDefault.source, 'protocol-local');
  assert.match(sameDefault.subjectiveSummary, /Mal de gorge/);
  assert.match(sameDefault.subjectiveSummary, /Moins de 24 h/);

  const empty = await translateClinicalSummary({ sourceLocale: 'fr', targetLocale: 'en' });
  assert.equal(empty.translated, false);
  assert.equal(empty.source, 'noop');
  assert.deepEqual(empty.dynamicQa, []);
});

test('translateClinicalSummary uses exact local protocol translations for vi/es/en to fr/en', async () => {
  const couFr = getLocalizedCouProtocol('fr');
  for (const [sourceLocale, targetLocale, answerValue, expectedAnswer] of [
    ['vi', 'fr', optionLabel(getLocalizedCouProtocol('vi'), 'cou_delay', 'lt24'), optionLabel(couFr, 'cou_delay', 'lt24')],
    ['es', 'en', optionLabel(getLocalizedCouProtocol('es'), 'cou_delay', 'lt24'), optionLabel(getLocalizedCouProtocol('en'), 'cou_delay', 'lt24')],
    ['en', 'fr', optionLabel(getLocalizedCouProtocol('en'), 'cou_reason', 'condom'), optionLabel(couFr, 'cou_reason', 'condom')],
  ]) {
    const sourceProtocol = getLocalizedCouProtocol(sourceLocale);
    const targetProtocol = getLocalizedCouProtocol(targetLocale);
    const id = sourceLocale === 'en' ? 'cou_reason' : 'cou_delay';
    const question = sourceProtocol.questions.find((q) => q.id === id).label;
    const out = await translateClinicalSummary({
      sourceLocale,
      targetLocale,
      motif: '',
      dynamicQa: [{ id, question, answer: answerValue }],
    });
    assert.equal(out.translated, true, `${sourceLocale}->${targetLocale}`);
    assert.equal(out.source, 'protocol-local', `${sourceLocale}->${targetLocale}`);
    assert.equal(out.dynamicQa[0].question, targetProtocol.questions.find((q) => q.id === id).label);
    assert.equal(out.dynamicQa[0].answer, expectedAnswer);
  }
});

test('translateClinicalSummary calls CQL Canada with strict JSON for genuine free text', async () => {
  resetAll();
  const fetchImpl = cqlFetch(async () => cqlJson({
    motif: 'Sore throat for two days',
    dynamicQa: [],
    clinicalTexts: { onset: 'for two days' },
  }));

  const out = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'en',
    motif: 'Mal de gorge depuis deux jours',
    dynamicQa: [],
    clinicalTexts: { onset: 'depuis deux jours' },
  }, { env: cqlEnv(), fetchImpl });

  assert.equal(out.source, 'cql');
  assert.equal(out.translated, true);
  assert.equal(out.model, CQL_DEFAULT_COMPLEX_MODEL);
  assert.equal(out.motif, 'Sore throat for two days');
  assert.equal(out.clinicalTexts.onset, 'for two days');
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].body.reasoning_effort, 'off');
  const payloadSent = fetchImpl.calls[0].body;
  const userText = (payloadSent.messages ?? [])
    .filter((turn) => turn.role === 'user')
    .map((turn) => (typeof turn.content === 'string' ? turn.content : ''))
    .join('\n');
  assert.match(userText, /Mal de gorge depuis deux jours/);
});

test('translateClinicalSummary falls back locally when CQL is offline, rate-limited or unconfigured', async () => {
  const fallbackInput = {
    sourceLocale: 'fr',
    targetLocale: 'en',
    motif: 'Douleur dorsale atypique non répertoriée',
    dynamicQa: [],
  };

  resetAll();
  const offline = await translateClinicalSummary(fallbackInput, {
    env: cqlEnv(),
    fetchImpl: async () => { throw new TypeError('network down'); },
  });
  assert.equal(offline.ok, true);
  assert.equal(offline.translated, false);
  assert.ok(['noop', 'protocol-local'].includes(offline.source), offline.source);
  assert.equal(offline.motif, fallbackInput.motif, 'the original text is returned untouched');

  for (const status of [401, 429, 503]) {
    resetAll();
    const limited = await translateClinicalSummary(fallbackInput, {
      env: cqlEnv(),
      fetchImpl: cqlFetch(async () => new Response('err', { status })),
    });
    assert.equal(limited.ok, true, `status ${status}`);
    assert.equal(limited.translated, false, `status ${status}`);
    assert.ok(['noop', 'protocol-local'].includes(limited.source), `status ${status}: ${limited.source}`);
  }

  const unconfigured = await translateClinicalSummary(fallbackInput, { env: {} });
  assert.equal(unconfigured.ok, true);
  assert.equal(unconfigured.translated, false);
});

test('translateClinicalSummary scrubs every outbound and returned identifier', async () => {
  resetAll();
  const fetchImpl = cqlFetch(async () => cqlJson({
    motif: 'Sore throat',
    dynamicQa: [],
    clinicalTexts: { allergies: 'Pénicilline' },
  }));

  const out = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'en',
    // Structured identifiers are the Layer-1 signal that also bans free-text tokens.
    firstName: 'Jean',
    lastName: 'Tremblay',
    ramq: 'TREM85541201',
    phone: '514-555-0199',
    motif: 'Jean Tremblay 514-555-0199 a mal à la gorge',
    dynamicQa: [],
    clinicalTexts: { onset: 'Depuis 2 jours, RAMQ TREM85541201' },
  }, { env: cqlEnv(), fetchImpl });

  const wire = cqlWireText(fetchImpl.calls[0].body);
  for (const secret of ['TREM85541201', '514-555-0199', 'Tremblay']) {
    assert.equal(wire.includes(secret), false, `translation request leaked ${secret}`);
  }
  const returned = JSON.stringify(out);
  assert.equal(returned.includes('TREM85541201'), false);
  assert.equal(returned.includes('514-555-0199'), false);
  assert.equal(returned.includes('Tremblay'), false);
});

// ---------------------------------------------------------------------------
// Ingest, parsing and notes
// ---------------------------------------------------------------------------

const DSQ_TEXT = [
  'Créatinine 95 µmol/L, DFGe 60 mL/min, potassium 4.2 mmol/L, HbA1c 7.1 %,',
  'LDL 2.4 mmol/L, TSH 2.5 mUI/L, INR 2.3.',
  'TA 145/92, pouls 78, glycémie 7.2 mmol/L.',
  'Poids 82 kg, taille 172 cm.',
  'Diagnostic : HTA et diabète de type 2. Médication : amlodipine, metformine.',
].join(' ');

test('ingestClinicalData extracts DSQ labs, vitals and biometrics deterministically offline', async () => {
  const first = await ingestClinicalData({ text: DSQ_TEXT, locale: 'fr' });
  assert.equal(first.ok, true);
  assert.equal(first.source, 'protocol-local');
  assert.equal(first.privacyNotice, AI_PRIVACY_NOTICE);

  const labs = new Map(first.extractedLabs.map((lab) => [lab.key, lab]));
  for (const key of ['creatinine', 'dfge', 'potassium', 'hba1c', 'ldl', 'tsh', 'inr']) {
    assert.ok(labs.has(key), `missing DSQ lab: ${key}`);
    assert.ok(labs.get(key).value.length > 0, `${key} must carry a numeric value`);
  }
  assert.equal(labs.get('creatinine').value, '95');
  assert.equal(labs.get('dfge').value, '60');
  assert.equal(labs.get('potassium').value, '4.2');
  assert.equal(labs.get('hba1c').value, '7.1');
  assert.equal(labs.get('ldl').value, '2.4');
  assert.equal(labs.get('tsh').value, '2.5');
  assert.equal(labs.get('inr').value, '2.3');

  const bp = first.extractedVitals.find((vital) => vital.kind === 'blood-pressure');
  assert.ok(bp, 'blood pressure must be extracted');
  assert.equal(bp.sbp, 145);
  assert.equal(bp.dbp, 92);
  assert.equal(first.extractedVitals.find((vital) => vital.kind === 'heart-rate')?.pulse, 78);
  assert.ok(first.extractedVitals.some((vital) => vital.kind === 'glycemia' && vital.glucose === 7.2));

  assert.equal(first.extractedBiometrics.weightKg, 82);
  assert.equal(first.extractedBiometrics.heightCm, 172);
  assert.ok(first.extractedConditions.includes('Hypertension'));
  assert.ok(first.extractedConditions.includes('Diabète'));
  assert.ok(first.extractedMeds.includes('Amlodipine'));
  assert.ok(first.extractedMeds.includes('Metformine'));

  const second = await ingestClinicalData({ text: DSQ_TEXT, locale: 'fr' });
  assert.deepEqual(second.extractedLabs, first.extractedLabs, 'offline extraction must be deterministic');

  const viaAssist = await assistConsultation({ mode: 'ingest-data', text: DSQ_TEXT, locale: 'fr' });
  assert.equal(viaAssist.ok, true);
  assert.equal(viaAssist.source, 'protocol-local');
  assert.deepEqual(viaAssist.extractedLabs, first.extractedLabs);
});

test('ingestClinicalData keeps managed vision off and never forwards image bytes to CQL', async () => {
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw8hLQAAAABJRU5ErkJggg==';
  const validJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQ==';
  const oversized = `data:image/png;base64,${'A'.repeat(950_001)}`;

  assert.deepEqual(
    sanitizeImages([validPng, 'not-a-data-url', 'http://example.invalid/a.png', 'data:image/gif;base64,AAAA', oversized, validJpeg]),
    [validPng, validJpeg],
    'only bounded png/jpeg/webp data URLs survive sanitization',
  );
  assert.equal(sanitizeImages(Array(10).fill(validPng)).length, 4, 'images are capped at four');

  resetAll();
  const fetchImpl = cqlFetch(async () => cqlJson({ extractedLabs: [], extractedVitals: [], extractedBiometrics: {} }));
  const result = await ingestClinicalData({
    text: DSQ_TEXT,
    locale: 'fr',
    images: [validPng, 'not-a-data-url', oversized, validJpeg],
    imagesDeidentifiedConfirmed: true,
  }, { env: cqlEnv(), fetchImpl });

  assert.equal(result.ok, true);
  assert.equal(fetchImpl.calls.length, 1);
  const wire = cqlWireText(fetchImpl.calls[0].body);
  assert.doesNotMatch(wire, /data:image\//, 'managed CQL vision stays disabled: no image bytes leave the server');
  const inlineImages = (fetchImpl.calls[0].body.messages ?? [])
    .filter((turn) => Array.isArray(turn.content))
    .flatMap((turn) => turn.content)
    .filter((part) => part.image || part.image_url || part.inlineData);
  assert.equal(inlineImages.length, 0, 'no inline images are attached while managed vision is disabled');
});

test('vision safety: image analysis is disabled on the managed CQL path and requires the crop attestation', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw8hLQAAAABJRU5ErkJggg==';
  const apiRequest = (headers = {}) => new Request('https://pharmasoins.ca/api/ai/analyze', {
    method: 'POST',
    headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ form: { locale: 'fr', answers: { reason: 'Éruption cutanée' } }, images: [png] }),
  });

  resetAll();
  const managedVision = await analyzeOnRequest({ request: apiRequest(), env: cqlEnv() });
  assert.equal(managedVision.status, 403);
  assert.equal((await managedVision.json()).code, 'vision-disabled');

  const legacyByok = await analyzeOnRequest({
    request: apiRequest({ 'x-ps-ai-provider': 'openai', 'x-ps-ai-key': 'sk-test-byok-key-12345' }),
    env: cqlEnv(),
  });
  assert.equal(legacyByok.status, 400);
  assert.equal((await legacyByok.json()).code, 'byok-removed');

  const assistVision = await assistOnRequest({
    request: new Request('https://pharmasoins.ca/api/ai/assist', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'ingest-data', text: 'TA 128/82', images: [png] }),
    }),
    env: cqlEnv(),
  });
  assert.equal(assistVision.status, 403);
  assert.equal((await assistVision.json()).code, 'vision-disabled');

  const directAnalyze = await analyzeConsultation({ form: { locale: 'fr', answers: { reason: 'Éruption' } }, images: [png] });
  assert.equal(directAnalyze.visionBlocked, true);
  assert.match(directAnalyze.visionBlockedReason, /vision-(?:byok-required|disabled)/);

  const directIngest = await ingestClinicalData({ text: 'TA 128/82', images: [png] });
  assert.equal(directIngest.visionBlocked, true);
  assert.match(directIngest.visionBlockedReason, /vision-(?:byok-required|disabled)/);
});

test('parseClinicalTextOffline converts imperial and metric biometrics without unit false positives', () => {
  const biometrics = (text) => parseClinicalTextOffline(text, '2026-12-01').extractedBiometrics;

  assert.deepEqual(biometrics('50lbs 175cm'), { weightKg: 22.7, heightCm: 175 });
  assert.equal(biometrics('160 lb').weightKg, 72.6);
  assert.equal(biometrics(`5'10"`).heightCm, 177.8);
  assert.equal(biometrics('69 po').heightCm, 175.3);
  assert.equal(biometrics('1.75 m').heightCm, 175);

  // mmol/L and the word "pièces" must not be mistaken for metres / feet / inches.
  for (const text of ['1.75 mmol/L', '5 pièces']) {
    const parsed = biometrics(text);
    assert.equal(parsed.weightKg, null, `${text} carries no weight`);
    assert.equal(parsed.heightCm, null, `${text} carries no height`);
  }
});

test('formatStructuredClinicalNote emits newline-separated S/O/A/P headers', () => {
  const note = formatStructuredClinicalNote(
    'S Subjectif : douleur. O Objectif : TA 145/92. A Appréciation : HTA. P Plan : ajuster la dose.',
  );
  const lines = note.split('\n');
  for (const header of ['S — Subjectif :', 'O — Objectif :', 'A — Analyse :', 'P — Plan d’intervention :']) {
    assert.ok(lines.includes(header), `missing standalone header: ${header}`);
  }
  assert.match(note, /(^|\n)S — Subjectif :\n\S/);
  assert.match(note, /(^|\n)O — Objectif :\n\S/);
  assert.match(note, /(^|\n)A — Analyse :\n\S/);
  assert.match(note, /(^|\n)P — Plan d’intervention :\n\S/);
  assert.doesNotMatch(note, /Subjectif :.*Objectif :/, 'sections must not collapse on one line');
});

test('parseNaturalFollowUpText splits multi-cadence requests and honours explicit negation', async () => {
  const request = 'suivi TA aux mois pour 2 reprises et prise de sang dans 8 semaines';

  const parsed = parseNaturalFollowUpText(request);
  assert.equal(parsed.recommended, true);
  assert.equal(parsed.items.length, 2);
  assert.deepEqual(
    {
      actType: parsed.items[0].actType,
      firstDueInDays: parsed.items[0].firstDueInDays,
      intervalDays: parsed.items[0].intervalDays,
      plannedCount: parsed.items[0].plannedCount,
    },
    { actType: 'suivi-clinique', firstDueInDays: 30, intervalDays: 30, plannedCount: 2 },
  );
  assert.deepEqual(
    {
      actType: parsed.items[1].actType,
      firstDueInDays: parsed.items[1].firstDueInDays,
      intervalDays: parsed.items[1].intervalDays,
      plannedCount: parsed.items[1].plannedCount,
    },
    { actType: 'labo', firstDueInDays: 56, intervalDays: 56, plannedCount: 1 },
  );

  const assisted = await assistConsultation({ mode: 'followup', naturalRequest: request });
  assert.equal(assisted.ok, true);
  assert.equal(assisted.source, 'protocol-local');
  assert.equal(assisted.items[0].actType, 'suivi-clinique');
  assert.equal(assisted.items[1].actType, 'labo');

  const negated = parseNaturalFollowUpText('aucun suivi');
  assert.equal(negated.recommended, false);
  assert.deepEqual(negated.items, []);

  // An explicit negation must short-circuit before any remote call.
  resetAll();
  let remoteCalls = 0;
  const negatedAssist = await generateFollowUpSuggestion({
    naturalRequest: 'Aucun suivi requis pour ce dossier.',
    form: { locale: 'fr', answers: { reason: 'Pharyngite' } },
  }, {
    env: cqlEnv(),
    fetchImpl: cqlFetch(async () => {
      remoteCalls += 1;
      return cqlJson({ recommended: false, items: [] });
    }),
  });
  assert.equal(remoteCalls, 0);
  assert.equal(negatedAssist.recommended, false);
  assert.deepEqual(negatedAssist.items, []);
});

// ---------------------------------------------------------------------------
// Reasoning effort & 5-year cohorts
// ---------------------------------------------------------------------------

test('computeClinicalReasoningEffort defaults to low on fast tasks/routine adults and escalates on clinical complexity', () => {
  assert.equal(computeClinicalReasoningEffort({ task: 'questions', scrubbed: { ageYears: 4 } }).effort, 'low');
  assert.equal(computeClinicalReasoningEffort({ task: 'translate', scrubbed: { ageYears: 82 } }).effort, 'low');
  assert.equal(computeClinicalReasoningEffort({ task: 'tech-guidance', scrubbed: { pregnant: 'yes' } }).effort, 'low');

  const routine = computeClinicalReasoningEffort({
    task: 'analyze',
    scrubbed: { ageYears: 34, motif: 'Mal de gorge léger sans fièvre', allergies: 'Aucune' },
  });
  assert.equal(routine.effort, 'low');
  assert.deepEqual(routine.reasons, []);

  assert.equal(computeClinicalReasoningEffort({ task: 'analyze', scrubbed: { ageYears: 7 } }).effort, 'high');
  assert.equal(computeClinicalReasoningEffort({ task: 'analyze', scrubbed: { ageYears: 78 } }).effort, 'high');
  assert.equal(computeClinicalReasoningEffort({ task: 'analyze', scrubbed: { ageBand: '80-84 ans' } }).effort, 'high');
  assert.equal(computeClinicalReasoningEffort({ task: 'analyze', scrubbed: { ageYears: 29, pregnant: 'yes' } }).effort, 'high');
  assert.equal(computeClinicalReasoningEffort({ task: 'analyze', scrubbed: { ageYears: 62 }, extra: { metrics: { egfr: 42 } } }).effort, 'high');
  assert.equal(computeClinicalReasoningEffort({
    task: 'analyze',
    scrubbed: { ageYears: 58, extractedMeds: 'Metformine, Ramipril, Atorvastatine, Bisoprolol, Apixaban' },
  }).effort, 'high');
  assert.equal(computeClinicalReasoningEffort({
    task: 'analyze',
    scrubbed: { ageYears: 45, motif: 'Douleur thoracique' },
    signals: { redFlagsPresent: [{ label: 'Douleur thoracique' }] },
  }).effort, 'high');
  assert.equal(computeClinicalReasoningEffort({ task: 'analyze', scrubbed: { ageYears: 34 }, userPreference: 'high' }).effort, 'high');
});

// ---------------------------------------------------------------------------
// DKG RAG (MCP-first, fail open)
// ---------------------------------------------------------------------------

test('fetchClinicalKnowledgeContext queries MCP /api/clinical-search, scrubs PII, and supports MCP_ORIGIN', async () => {
  clearDkgRagCache();
  const mcpCalls = [];
  const mockFetch = async (url, init) => {
    mcpCalls.push({ url: String(url), headers: init.headers || {}, body: JSON.parse(init.body) });
    return Response.json({
      contextGraphId: DEFAULT_PHARMASOINS_DKG_GRAPH_ID,
      matchedProtocols: [
        {
          id: 'pharyngite',
          title: 'Pharyngite aiguë (INESSS)',
          framework: 'PL 31 / INESSS',
          score: 18,
          description: 'Prise en charge de la pharyngite aiguë streptococcique.',
          redFlags: [{ severity: 'emergency', label: 'Dysphagie sévère ou stridor' }],
          therapeuticOptions: [{ line: '1re ligne', medicationInn: 'Pénicilline V', regimen: '500 mg BID', duration: '10 jours' }],
          citations: [
            { id: 'inesss-pharyngite', title: 'Guide INESSS pharyngite', authority: 'INESSS', url: 'https://www.inesss.qc.ca/dkg-pharyngite' },
            { id: 'insecure-cite', title: 'HTTP non sécurisé', authority: 'Test', url: 'http://insecure.invalid/doc' },
          ],
        },
      ],
      catalogReferences: [],
    });
  };

  const dirtyScrubbed = {
    locale: 'fr',
    category: 'consultation',
    motif: 'Mal de gorge BOUC95031500 camille@example.com 514-555-0144 H2X 1Y4',
    associated: 'Fièvre 38.5',
    tried: 'Acétaminophène',
    allergies: 'Pénicilline',
    firstName: 'Camille',
    lastName: 'Bouchard',
    ramq: 'BOUC95031500',
    phone: '514-555-0144',
    email: 'camille@example.com',
    address: '123 Rue Privée',
    dateOfBirth: '1995-03-15',
  };

  const res = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test/', AIPHARM_READER_TOKEN: 'reader-secret-tok' },
    scrubbed: dirtyScrubbed,
    extra: {
      conditionsText: 'Asthme',
      medsText: 'Salbutamol BOUC95031500',
      evalNotes: 'Joindre au 514-555-0144 ou H2X 1Y4',
    },
    task: 'analyze',
    fetchImpl: mockFetch,
  });

  assert.ok(res);
  assert.equal(mcpCalls.length, 1);
  assert.equal(mcpCalls[0].url, 'https://mcp.pharmasoins.test/api/clinical-search');
  assert.equal(mcpCalls[0].headers.authorization, 'Bearer reader-secret-tok');
  const wire = JSON.stringify(mcpCalls[0].body);
  for (const pii of ['Camille', 'Bouchard', 'BOUC95031500', 'camille@example.com', '514-555-0144', 'H2X 1Y4', '123 Rue Privée', '1995-03-15']) {
    assert.equal(wire.includes(pii), false, `MCP payload leaked PII: ${pii}`);
  }
  assert.equal(res.knowledgeMeta.source, 'dkg-pharmasoins');
  assert.equal(res.knowledgeMeta.transport, 'mcp-api');
  assert.equal(res.knowledgeMeta.matchedProtocols[0].id, 'pharyngite');
  assert.ok(res.citations.every((c) => c.url.startsWith('https://')));
  assert.equal(res.citations.some((c) => /insecure\.invalid/.test(c.url)), false);

  const aliasRes = await fetchClinicalKnowledgeContext({
    env: { MCP_ORIGIN: 'https://alias-mcp.pharmasoins.test' },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Mal de gorge' },
    fetchImpl: mockFetch,
  });
  assert.equal(mcpCalls.length, 2);
  assert.equal(mcpCalls[1].url, 'https://alias-mcp.pharmasoins.test/api/clinical-search');
  assert.equal(aliasRes.knowledgeMeta.transport, 'mcp-api');
});

test('fetchClinicalKnowledgeContext falls back to DKG SWM (/api/query) and fails open on 503 or timeout', async () => {
  clearDkgRagCache();
  const swmCalls = [];
  const fallbackFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith('/api/clinical-search')) {
      return new Response('Service Unavailable', { status: 503 });
    }
    swmCalls.push({ url: String(url), headers: init.headers || {}, body });
    if (body.sparql.includes('?protocol a ps:ClinicalProtocol')) {
      return Response.json({
        result: {
          bindings: [{
            protocol: 'https://pharmasoins.ca/ka/protocol/pharyngite',
            id: '"pharyngite"',
            title: '"Pharyngite aiguë"@fr',
            description: '"Protocole mal de gorge streptocoque"@fr',
            framework: '"INESSS"',
            category: '"consultation"',
          }],
        },
      });
    }
    const base = 'https://pharmasoins.ca/ka/protocol/pharyngite';
    return Response.json({
      result: {
        bindings: [
          { s: base, p: 'http://purl.org/dc/terms/identifier', o: '"pharyngite"' },
          { s: base, p: 'http://purl.org/dc/terms/title', o: '"Pharyngite aiguë"@fr' },
          { s: base, p: 'https://pharmasoins.ca/ontology#framework', o: '"INESSS"' },
          { s: base, p: 'https://pharmasoins.ca/ontology#hasCitation', o: `${base}#citation/ines-1` },
          { s: `${base}#citation/ines-1`, p: 'https://pharmasoins.ca/ontology#authority', o: '"INESSS"' },
          { s: `${base}#citation/ines-1`, p: 'http://purl.org/dc/terms/title', o: '"Guide pharyngite DKG"@fr' },
          { s: `${base}#citation/ines-1`, p: 'https://pharmasoins.ca/ontology#sourceDocument', o: '"https://www.inesss.qc.ca/dkg-swm-pharyngite"' },
        ],
      },
    });
  };

  const swmRes = await fetchClinicalKnowledgeContext({
    env: {
      PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test',
      DKG_API_URL: 'https://dkg.pharmasoins.test',
      DKG_API_TOKEN: 'dkg-token-123',
    },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Mal de gorge aigu' },
    fetchImpl: fallbackFetch,
  });

  assert.ok(swmRes);
  assert.equal(swmRes.knowledgeMeta.transport, 'dkg-swm');
  assert.equal(swmRes.knowledgeMeta.matchedProtocols[0].id, 'pharyngite');
  assert.equal(swmRes.citations[0].url, 'https://www.inesss.qc.ca/dkg-swm-pharyngite');
  assert.equal(swmCalls.length, 2);
  assert.equal(swmCalls[0].url, 'https://dkg.pharmasoins.test/api/query');
  assert.equal(swmCalls[0].headers.authorization, 'Bearer dkg-token-123');
  assert.equal(swmCalls[0].body.view, 'shared-working-memory');

  const failing503Fetch = async () => new Response('Unavailable', { status: 503 });
  const downRes = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test', DKG_API_URL: 'https://dkg.pharmasoins.test' },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Mal de gorge' },
    fetchImpl: failing503Fetch,
  });
  assert.equal(downRes, null);

  const slowFetch = (_url, init) => new Promise((_resolve, reject) => {
    const onAbort = () => reject(init?.signal?.reason || new DOMException('Aborted', 'AbortError'));
    if (init?.signal?.aborted) return onAbort();
    init?.signal?.addEventListener('abort', onAbort, { once: true });
  });
  const started = Date.now();
  const timedOut = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Mal de gorge' },
    fetchImpl: slowFetch,
    timeoutMs: 60,
  });
  assert.equal(timedOut, null);
  assert.ok(Date.now() - started < 1000, 'timeout fail-open must resolve promptly');

  let calledRoutine = false;
  const routineRes = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
    scrubbed: { locale: 'fr', category: 'nouveau-dossier', motif: '' },
    routineNewFile: true,
    fetchImpl: async () => { calledRoutine = true; return new Response('{}', { status: 200 }); },
  });
  assert.equal(routineRes, null);
  assert.equal(calledRoutine, false);
});

// ---------------------------------------------------------------------------
// Provider contract: CQL Canada direct only (no third-party cloud fallback)
// ---------------------------------------------------------------------------

test('AI provider inventory is Canadian-only, zero-secret and free of Bedrock/Vertex/BYOK/pool providers', () => {
  assert.equal(AI_DEFAULT_PROVIDER, 'cql');
  assert.equal(AI_FALLBACK_PROVIDER, 'none');
  assert.deepEqual(Object.keys(AI_PROVIDERS), ['cql', 'self-hosted-openai']);
  assert.equal(AI_PROVIDERS.cql.region, CQL_REGION);
  assert.equal(AI_PROVIDERS.cql.serverSide, true);
  assert.equal(AI_PROVIDERS.cql.zdrGuaranteed, true);
  assert.equal(modelDisplayLabel('cql', 'DeepSeek-V4.1-Flash-1214'), 'DeepSeek-V4.1-Flash-1214 (CQL Canada · ZDR)');
  assert.equal(modelDisplayLabel('cql', 'Digby-Dart-1'), 'Digby-Dart-1 (CQL Canada · ZDR)');

  const env = cqlEnv();
  const status = getPublicAiStatus(env);
  assert.equal(status.ok, true);
  assert.equal(status.defaultProvider, 'cql');
  assert.equal(status.defaultProviderLabel, 'CQL Canada direct (Colombie-Britannique) via proxy Montréal (ca-montreal-1)');
  assert.equal(status.defaultModel, CQL_DEFAULT_COMPLEX_MODEL);
  assert.equal(status.residency, 'canada-qc-proxy-bc-zdr');
  assert.equal(status.defaultConfigured, true);
  assert.equal(status.primaryConfigured, true);
  assert.equal(status.fallbackProvider, 'none');
  assert.equal(status.fallbackEnabled, false);
  assert.equal(status.fallbackConfigured, false);
  assert.equal(status.region, CQL_REGION);
  assert.equal(status.host, CQL_REQUIRED_HOST);
  assert.equal(status.regionPinned, true);
  assert.equal(status.stateless, true);
  assert.equal(status.noTraining, true);
  assert.equal(status.zdrGuaranteed, true);
  assert.deepEqual(status.allowedModels, [...ALLOWED_CQL_MODELS]);
  assert.equal(status.providers.some((p) => p.id === 'vertex-montreal' || p.id === 'bedrock-canada'), false);

  const staleLegacyStatus = getPublicAiStatus({
    AI_DEFAULT_PROVIDER: 'bedrock-canada',
    AWS_SECRET_ACCESS_KEY: 'stale-aws-secret-must-not-leak',
    GCP_PRIVATE_KEY: 'stale-vertex-secret-must-not-leak',
  });
  assert.equal(staleLegacyStatus.defaultConfigured, false);
  assert.equal(staleLegacyStatus.primaryConfigured, false);
  assert.equal(staleLegacyStatus.fallbackEnabled, false);
  assert.equal(staleLegacyStatus.fallbackConfigured, false);
  assert.equal(staleLegacyStatus.activeProvider, 'cql');
  assert.equal(staleLegacyStatus.activeRegion, CQL_REGION);

  const serialized = JSON.stringify({ status, staleLegacyStatus });
  assert.doesNotMatch(serialized, /PRIVATE KEY|ya29\.|AKIA|stale-vertex-secret|stale-aws-secret/);
  assert.equal(serialized.includes(TEST_CQL_KEY), false, 'CQL secret must never be serialized');
  assert.equal('fallbackPoolCount' in status, false);
  assert.equal(status.providers.some((p) => /bedrock|vertex|openrouter|groq|zai|opencode/i.test(p.id)), false);

  const unconfigured = getPublicAiStatus({});
  assert.equal(unconfigured.defaultConfigured, false);
  assert.equal(unconfigured.region, CQL_REGION);
  assert.equal(unconfigured.allowedModels.includes('gpt-4o'), false);
});

test('invokeClinicalAi returns a Canadian answer and zero-secret metadata on CQL Canada', async () => {
  resetAll();
  const fetchImpl = cqlFetch(async () => cqlJson('{"ok":true}'));
  const res = await invokeClinicalAi({
    env: cqlEnv(),
    messages: [{ role: 'system', content: 'Retourne du JSON strict.' }, { role: 'user', content: '{"ping":true}' }],
    reasoningEffort: 'high',
    reasoningReasons: ['Âge ≥ 75 ans'],
    fetchImpl,
  });

  assert.equal(res.data.ok, true);
  assert.equal(res.source, 'cql');
  assert.equal(res.model, CQL_DEFAULT_COMPLEX_MODEL);
  assert.equal(res.region, CQL_REGION);
  assert.equal(res.aiMeta.provider, 'cql');
  assert.equal(res.aiMeta.upstream, CQL_REQUIRED_HOST);
  assert.equal(res.aiMeta.fallbackUsed, false);
  assert.equal(res.aiMeta.modelDisplay, `${CQL_DEFAULT_COMPLEX_MODEL} (CQL Canada · ZDR)`);
  assert.equal(res.aiMeta.zdrGuaranteed, true);
  assert.equal(res.aiMeta.reasoningEffort, 'high');
  assert.equal(res.aiMeta.cqlReasoningEffort, 'low');
  assert.deepEqual(res.aiMeta.reasoningReasons, ['Âge ≥ 75 ans']);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, `${CQL_DEFAULT_BASE_URL}/chat/completions`);
  assert.equal(fetchImpl.calls[0].body.reasoning_effort, 'low');
  assert.equal(JSON.stringify(res).includes(TEST_CQL_KEY), false);
});

test('invokeClinicalAi degrades to protocol-local on 429/503 with AI_CANADA_UNAVAILABLE and zero cloud fallback', async () => {
  for (const upstreamStatus of [429, 500, 503]) {
    resetAll();
    const fetchImpl = cqlFetch(async () => new Response('{"error":{}}', { status: upstreamStatus }));
    const res = await invokeClinicalAi({
      env: cqlEnv(),
      messages: [{ role: 'user', content: '{}' }],
      fetchImpl,
    });
    assert.equal(res.data, null, `status ${upstreamStatus}`);
    assert.equal(res.source, 'protocol-local', `status ${upstreamStatus}`);
    assert.equal(res.model, 'protocol-qc-v1');
    assert.equal(res.aiUnavailable?.error, 'AI_CANADA_UNAVAILABLE');
    assert.equal(res.aiUnavailable?.region, CQL_REGION);
    assert.equal(res.aiUnavailable?.retryable, true);
    assert.equal('vertexUnavailable' in res, false);
    assert.equal(fetchImpl.calls.length, 1, `status ${upstreamStatus}: single CQL call without cloud fallback`);
    for (const url of fetchImpl.calls.map((call) => call.url)) {
      assert.ok(url.startsWith(CQL_DEFAULT_BASE_URL), url);
    }
  }
});

test('invokeClinicalAi fails closed on non-direct CQL host, bad reasoning effort or missing credentials', async () => {
  resetAll();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return cqlJson('{"ok":true}');
  };

  const cloudflareProxied = await invokeClinicalAi({
    env: cqlEnv({ CQL_BASE_URL: 'https://api.cql.ca/v1' }),
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl,
  });
  assert.equal(cloudflareProxied.data, null);
  assert.equal(cloudflareProxied.source, 'protocol-local');
  assert.equal(cloudflareProxied.aiMeta?.lastFailureCode, 'config-invalid');

  const badEffort = await invokeClinicalAi({
    env: cqlEnv({ CQL_COMPLEX_REASONING_EFFORT: 'ultra-mega' }),
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl,
  });
  assert.equal(badEffort.data, null);
  assert.equal(badEffort.aiMeta?.lastFailureCode, 'config-invalid');

  const unconfigured = await invokeClinicalAi({ env: {}, messages: [{ role: 'user', content: '{}' }], fetchImpl });
  assert.equal(unconfigured.data, null);
  assert.equal(unconfigured.source, 'protocol-local');
  assert.equal(unconfigured.aiMeta, null);
  assert.equal(calls, 0, 'no upstream call for invalid configurations');
});

test('testAiConnection reports not-configured, invalid host, success and upstream failure without leaking secrets', async () => {
  resetAll();
  const notConfigured = await testAiConnection({ env: {} });
  assert.equal(notConfigured.ok, false);
  assert.equal(notConfigured.code, 'not-configured');
  assert.equal(notConfigured.region, CQL_REGION);

  const nonDirect = await testAiConnection({ env: cqlEnv({ CQL_BASE_URL: 'https://api.cql.ca/v1' }) });
  assert.equal(nonDirect.ok, false);
  assert.equal(nonDirect.code, 'config-invalid');

  const fetchImpl = cqlFetch(async () => cqlJson('{"ok":true}'));
  const ok = await testAiConnection({ env: cqlEnv(), fetchImpl });
  assert.equal(ok.ok, true);
  assert.equal(ok.region, CQL_REGION);
  assert.equal(ok.aiMeta.provider, 'cql');
  assert.equal(ok.aiMeta.model, CQL_DEFAULT_LIGHT_MODEL);
  assert.equal(ok.aiMeta.fallbackUsed, false);
  assert.ok(ok.latencyMs >= 1);
  const sent = fetchImpl.calls[0].body;
  assert.equal(sent.reasoning_effort, 'off', 'connectivity probe runs with reasoning_effort off');
  assert.equal(sent.max_tokens, 128);
  assert.equal(JSON.stringify(ok).includes(TEST_CQL_KEY), false);

  resetAll();
  const failing = await testAiConnection({
    env: cqlEnv(),
    fetchImpl: cqlFetch(async () => new Response('err', { status: 503 })),
  });
  assert.equal(failing.ok, false);
  assert.equal(failing.code, 'provider-error');
  assert.equal(failing.region, CQL_REGION);
  assert.equal(JSON.stringify(failing).includes(TEST_CQL_KEY), false);
});

// ---------------------------------------------------------------------------
// Endpoint contract (/api/ai/*)
// ---------------------------------------------------------------------------

function apiPost(path, body, headers = {}) {
  return new Request(`https://pharmasoins.ca${path}`, {
    method: 'POST',
    headers: {
      origin: 'https://pharmasoins.ca',
      'sec-fetch-site': 'same-origin',
      'cf-connecting-ip': '198.51.100.91',
      'content-type': 'application/json',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('/api/ai/* refuses legacy BYOK credentials with 400 byok-removed', async () => {
  resetAll();
  const cases = [
    ['/api/ai/analyze', analyzeOnRequest, { locale: 'fr', form: { answers: { motif: 'Mal de gorge' } } }],
    ['/api/ai/assist', assistOnRequest, { mode: 'evaluation', form: { answers: { motif: 'Mal de gorge' } } }],
    ['/api/ai/translate', translateOnRequest, { sourceLocale: 'fr', targetLocale: 'en', motif: 'Mal de gorge' }],
    ['/api/ai/test', testOnRequest, {}],
  ];
  for (const [path, handler, body] of cases) {
    const viaHeader = await handler({
      request: apiPost(path, body, { 'x-ps-ai-provider': 'openrouter', 'x-ps-ai-key': 'sk-or-browser-owned' }),
      env: cqlEnv(),
    });
    assert.equal(viaHeader.status, 400, `${path} header`);
    assert.equal((await viaHeader.json()).code, 'byok-removed', `${path} header`);

    const viaKeyOnly = await handler({
      request: apiPost(path, body, { 'x-ps-ai-key': 'sk-or-browser-owned' }),
      env: cqlEnv(),
    });
    assert.equal(viaKeyOnly.status, 400, `${path} key header`);
    assert.equal((await viaKeyOnly.json()).code, 'byok-removed', `${path} key header`);
  }

  // The probe endpoint also rejects BYOK credentials smuggled in the JSON body.
  const testBody = await testOnRequest({
    request: apiPost('/api/ai/test', { apiKey: 'sk-or-browser-owned', provider: 'openai' }),
    env: cqlEnv(),
  });
  assert.equal(testBody.status, 400);
  assert.equal((await testBody.json()).code, 'byok-removed');
});

test('/api/ai/analyze|assist|translate map upstream 429/503 to AI_CANADA_UNAVAILABLE without cloud fallback', async () => {
  const { resetPagesRateLimits } = await import('../cloudflare/worker/pages-guard.mjs');
  const cases = [
    ['/api/ai/analyze', analyzeOnRequest, { locale: 'fr', form: { answers: { motif: 'Mal de gorge', category: 'consultation' } } }],
    ['/api/ai/assist', assistOnRequest, { locale: 'fr', mode: 'tech-guidance', form: { answers: { motif: 'Mal de gorge' } } }],
    ['/api/ai/translate', translateOnRequest, { sourceLocale: 'fr', targetLocale: 'en', motif: 'Mal de gorge depuis deux jours' }],
  ];

  for (const [path, handler, body] of cases) {
    for (const [upstreamStatus, expectedStatus] of [[429, 429], [500, 503], [503, 503]]) {
      resetPagesRateLimits();
      resetAll();
      let modelCalls = 0;
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async () => {
        modelCalls += 1;
        return new Response('{"error":{}}', { status: upstreamStatus });
      };
      try {
        const res = await handler({ request: apiPost(path, body), env: cqlEnv() });
        assert.equal(res.status, expectedStatus, `${path} upstream ${upstreamStatus}`);
        const payload = await res.json();
        assert.equal(payload.error, 'AI_CANADA_UNAVAILABLE', `${path} upstream ${upstreamStatus}`);
        assert.equal(payload.region, CQL_REGION);
        assert.equal(modelCalls, 1, `${path}: exactly one CQL call`);
      } finally {
        globalThis.fetch = originalFetch;
        resetPagesRateLimits();
        resetAll();
      }
    }
  }
});

test('/api/ai/test returns managed-ready without probing upstream for non-loopback readiness checks', async () => {
  resetAll();
  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls += 1;
    return cqlJson('{"ok":true}');
  };
  try {
    const res = await testOnRequest({ request: apiPost('/api/ai/test', {}), env: cqlEnv() });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.statusOnly, true);
    assert.equal(body.code, 'managed-ready');
    assert.equal(body.aiMeta.provider, 'cql');
    assert.equal(body.aiMeta.model, CQL_DEFAULT_COMPLEX_MODEL);
    assert.equal(body.fallbackProvider, 'none');
    assert.equal(body.fallbackConfigured, false);
    assert.equal(body.aiMeta.providerLabel, 'CQL Canada direct (Colombie-Britannique) via proxy Montréal (ca-montreal-1)');
    assert.equal(calls, 0, 'readiness must not spend an upstream call');
  } finally {
    globalThis.fetch = originalFetch;
    resetAll();
  }
});

// ---------------------------------------------------------------------------
// Misc invariants kept from the pre-migration suite
// ---------------------------------------------------------------------------

test('gatherCandidateCatalogReferences only returns catalog-verified URLs', () => {
  const refs = gatherCandidateCatalogReferences(
    { motif: 'Mal de gorge streptococcique', category: 'consultation' },
    'pharyngitis',
  );
  assert.ok(Array.isArray(refs));
  for (const ref of refs) {
    assert.ok(catalogUrls.has(ref.url), `uncatalogued URL: ${ref.url}`);
  }
});

test('ensureSevenDimensions appends the 7 OPQ dimensions without duplicates', () => {
  assert.deepEqual([...SEVEN_DIMENSION_IDS], ['gen_onset', 'gen_location', 'gen_quality', 'gen_intensity', 'gen_circumstances', 'gen_factors', 'gen_associated']);
  const questions = ensureSevenDimensions([{ id: 'gen_onset', group: 'clinical', question: 'Depuis quand ?', type: 'text' }], 'fr');
  assert.equal(questions.length, 7);
  assert.deepEqual(questions.map((q) => q.id), [...SEVEN_DIMENSION_IDS]);
  assert.ok(AI_DISCLAIMERS.fr.length > 0);
});

test('5A SaMD hardening: strict documentation-only output strips LLM triage and planRapide while surfacing verbatim reportedRedFlags', async () => {
  resetAll();
  const fetchConflictDowngrade = cqlFetch(async () => cqlJson({
    patientSummary: 'Conseils simplifiés de pharyngite.',
    decisionRapide: {
      triage: 'pharmacy-treatable',
      headline: 'Synthèse documentaire',
      rationale: 'Le modèle tente d’émettre un triage.',
      attentionPoints: ['Allergie pénicilline'],
    },
    planRapide: [
      { id: 'p1', category: 'Décision', label: 'Surveiller à domicile', detail: 'Sans urgence' },
      { id: 'p2', category: 'Conseils', label: 'Donner consignes 811/911', detail: '', basis: 'Norme OPQ — filet de sécurité' },
    ],
    explainer: { factsUsed: ['Drapeau rouge'], reasoningSteps: ['Règle locale'], missingInfo: [] },
    soapDraft: 'S — Subjectif : Difficulté à avaler salive.\nO — Objectif : À vérifier.\nA — Analyse : Drapeau rouge.\nP — Plan d’intervention : Orienter 911.',
  }));

  const emergencyRes = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '1985-05-05', sex: 'female' },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge sévère',
        dynamicQa: [
          { id: 'rf_airway', group: 'red_flags', question: 'Difficulté à respirer ou à avaler votre salive ?', answer: 'Oui', isRedFlag: true },
        ],
      },
    },
  }, { env: cqlEnv(), fetchImpl: fetchConflictDowngrade });

  assert.equal(emergencyRes.documentationOnly, true);
  assert.equal(emergencyRes.decisionRapide.documentationOnly, true);
  assert.equal(emergencyRes.decisionRapide.triage, null, 'LLM triage must always be stripped');
  assert.equal(emergencyRes.decisionRapide.triageLabel, '');
  assert.equal('triageBasis' in emergencyRes.decisionRapide, false);
  assert.equal('triageSource' in emergencyRes.decisionRapide, false);
  assert.deepEqual(emergencyRes.planRapide, [], 'planRapide must always be stripped to empty array');
  assert.equal(emergencyRes.decisionRapide.reportedRedFlags.length, 1);
  assert.match(emergencyRes.decisionRapide.reportedRedFlags[0], /Difficulté à respirer ou à avaler votre salive/i);
  assert.equal(emergencyRes.patientSummaryRequiresPharmacistReview, true);

  resetAll();
  const fetchConflictEscalate = cqlFetch(async () => cqlJson({
    patientSummary: 'Gargarismes d’eau salée.',
    decisionRapide: {
      triage: 'emergency-911',
      headline: 'Synthèse gorge légère',
      rationale: 'Aucun signal d’alarme.',
      attentionPoints: [],
    },
    planRapide: [{ id: 'p1', category: 'Conseils', label: 'Soulagement MVL', detail: 'Acétaminophène' }],
    explainer: { factsUsed: ['Mal de gorge léger'], reasoningSteps: ['Centor faible'], missingInfo: [] },
    soapDraft: 'S — Subjectif : Gorge qui gratte.\nO — Objectif : Afébrile.\nA — Analyse : Viral probable.\nP — Plan d’intervention : MVL.',
  }));

  const mildRes = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '1995-03-10', sex: 'male' },
      answers: { category: 'consultation', reason: 'Mal de gorge léger sans fièvre' },
    },
  }, { env: cqlEnv(), fetchImpl: fetchConflictEscalate });

  assert.equal(mildRes.documentationOnly, true);
  assert.equal(mildRes.decisionRapide.triage, null, 'LLM escalation triage must be stripped');
  assert.equal(mildRes.decisionRapide.triageLabel, '');
  assert.deepEqual(mildRes.decisionRapide.reportedRedFlags, []);
  assert.deepEqual(mildRes.planRapide, []);
  assert.equal(mildRes.patientSummaryRequiresPharmacistReview, true);

  resetAll();
  const localOnly = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '1995-03-10', sex: 'male' },
      answers: { category: 'consultation', reason: 'Mal de gorge léger' },
    },
  });
  assert.equal(localOnly.source, 'protocol-local');
  assert.equal(localOnly.documentationOnly, true);
  assert.equal(localOnly.decisionRapide.triage, null);
  assert.equal(localOnly.decisionRapide.triageLabel, '');
  assert.deepEqual(localOnly.planRapide, []);
  assert.equal(localOnly.patientSummaryRequiresPharmacistReview, true);
});
