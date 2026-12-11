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
  gatherCandidateCatalogReferences,
  generateAdaptiveQuestions,
  generateEvaluationDraft,
  generateInterventionDraft,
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
  computeClinicalReasoningEffort,
  exchangeOpenRouterPkce,
  extractUserAiFromHeaders,
  getPublicAiStatus,
  invokeClinicalAi,
  modelReasoningKind,
  resetPoolState,
  sanitizeUserAiConfig,
  testAiConnection,
} from '../clinical/shared/ai-provider.mjs';
import {
  formatStructuredClinicalNote,
  generateFollowUpSuggestion,
  generateTechGuidance,
  ingestClinicalData,
} from '../clinical/shared/ai-workflow-assist.mjs';
import { clearDkgRagCache, DEFAULT_PHARMASOINS_DKG_GRAPH_ID } from '../clinical/shared/dkg-rag.mjs';
import { onRequest as analyzeOnRequest } from '../functions/api/ai/analyze.js';
import { onRequest as assistOnRequest } from '../functions/api/ai/assist.js';
import { onRequest as translateOnRequest } from '../functions/api/ai/translate.js';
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

test('scrubClinicalPayloadForAi strips all PII and photos while computing ageYears', () => {
  const scrubbedText = scrubTextForAi(
    'Patient Jean Tremblay RAMQ ABCD95031500 tel 514-555-0199 courriel jean@example.com H2X 1Y4 souffre de toux.',
  );
  assert.doesNotMatch(scrubbedText, /ABCD\s?9503\s?1500/i);
  assert.doesNotMatch(scrubbedText, /514-555-0199/);
  assert.doesNotMatch(scrubbedText, /jean@example\.com/);
  assert.doesNotMatch(scrubbedText, /H2X\s?1Y4/);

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
  assert.ok(Number.isInteger(scrubbed.ageYears) && scrubbed.ageYears >= 25);
  assert.equal(scrubbed.allergies, 'Pénicilline');
  assert.equal(scrubbed.category, 'consultation');
});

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

test('generateAdaptiveQuestions bounds stalled OpenCode Go calls cleanly and falls back to protocol-local', async () => {
  const slowFetch = (_url, init) => new Promise((_resolve, reject) => {
    const onAbort = () => reject(init?.signal?.reason || new DOMException('Aborted', 'TimeoutError'));
    if (init?.signal?.aborted) return onAbort();
    init?.signal?.addEventListener('abort', onAbort, { once: true });
  });
  const startedAt = Date.now();
  const result = await generateAdaptiveQuestions(
    { locale: 'fr', category: 'consultation', motif: 'Mal de gorge et fièvre depuis 2 jours' },
    { env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' }, fetchImpl: slowFetch, timeoutMs: 120 },
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 1000, `expected bounded abort fallback < 1000ms, got ${elapsed}ms`);
  assert.equal(result.ok, true);
  assert.equal(result.source, 'protocol-local');
  assert.ok(result.questions.some((q) => String(q.id).startsWith('throat_')));
});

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
  assert.equal(analysis.decisionRapide.triage, 'further-assessment');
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
  assert.equal(emergency.decisionRapide.triage, 'emergency-911');
});

test('OpenCode Go integration uses zero-PII outbound payload and drops hallucinated URLs', async () => {
  const capturedBodies = [];
  const mockFetch = async (url, init) => {
    capturedBodies.push({ url, headers: init.headers || {}, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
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
          }),
        },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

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
  }, {
    env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' },
    fetchImpl: mockFetch,
  });

  assert.equal(result.source, 'opencode-go');
  assert.equal(capturedBodies.length, 1);
  assert.equal(capturedBodies[0].url, 'https://opencode.ai/zen/go/v1/chat/completions');
  assert.equal(capturedBodies[0].body.model, 'deepseek-v4.1-flash');
  assert.equal(capturedBodies[0].body.reasoning_effort, 'low');
  assert.match(String(capturedBodies[0].headers['x-opencode-session'] ?? ''), /^ses_[a-z0-9]+$/i);

  const wireText = JSON.stringify(capturedBodies[0].body);
  assert.doesNotMatch(wireText, /JeanSecret/);
  assert.doesNotMatch(wireText, /PatientPrive/);
  assert.doesNotMatch(wireText, /PATJ88041200/);
  assert.doesNotMatch(wireText, /514-555-9876/);
  assert.doesNotMatch(wireText, /jeansecret@example\.com/);
  assert.doesNotMatch(wireText, /data:image\/jpeg/);

  assert.ok(result.references.every((r) => catalogUrls.has(r.url)));
  assert.equal(result.references.some((r) => /evil\.invalid/.test(r.url)), false);
  assert.ok(result.decisionRapide.headline.length <= 95);
  assert.ok(result.decisionRapide.rationale.length <= 240);
  assert.ok(result.claimability && typeof result.claimability.rule === 'string');
});

test('analyzeConsultation emits compact Décision rapide and AQPP claimability RAG across rules', async () => {
  const strep = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '1992-07-10', sex: 'female' },
      answers: { category: 'consultation', reason: 'Mal de gorge intense et fièvre depuis 24h' },
    },
  });
  assert.ok(strep.decisionRapide.headline.length <= 95);
  assert.ok(strep.decisionRapide.rationale.length <= 240);
  assert.ok(strep.decisionRapide.attentionPoints.length <= 3);
  assert.ok(strep.planRapide.length >= 3 && strep.planRapide.length <= 4);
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

test('assistConsultation supports all 5 zero-PII clinical modes deterministically and via mocked OpenCode Go', async () => {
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

  const captured = [];
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    captured.push(body);
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            actType: 'minor-ailment',
            internalNotes: 'Prescription triméthoprime-sulfaméthoxazole évitée vu allergie sulfamides.',
            patientSummary: 'Hydratation et traitement sécuritaire remis. Consulter si fièvre ou douleur lombaire.',
          }),
        },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const liveInt = await assistConsultation({
    mode: 'intervention',
    form: secretForm,
    interventionNotes: 'Option sans sulfa choisie pour SecretPatient',
  }, { env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' }, fetchImpl: mockFetch });
  assert.equal(liveInt.ok, true);
  assert.equal(liveInt.source, 'opencode-go');
  assert.equal(liveInt.actType, 'minor-ailment');
  const wire = JSON.stringify(captured[0]);
  assert.doesNotMatch(wire, /SecretPatient/);
  assert.doesNotMatch(wire, /SECP90010100/);
  assert.doesNotMatch(wire, /514-555-7777/);
  assert.doesNotMatch(wire, /secret@example\.com/);
  assert.doesNotMatch(wire, /999 Rue Privée/);

  const bad = await assistConsultation({ mode: 'unknown-mode' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'mode-invalid');
});

// ---------------------------------------------------------------------------
// Adaptive questions: every locale must be fully localized.
// ---------------------------------------------------------------------------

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
      assert.equal(out.topicLabel, expected.topicLabel, `${label} topic label`);
      assert.deepEqual(out.questions, expected.questions, `${label} questions`);
      assert.equal(out.disclaimer, AI_DISCLAIMERS[locale], `${label} disclaimer`);
      assert.ok(out.questions.length >= 4, `${label} has a useful number of questions`);

      if (locale !== 'fr') {
        assert.notEqual(out.topicLabel, french.topicLabel, `${label} topic label is not French`);
        assert.notEqual(out.disclaimer, AI_DISCLAIMERS.fr, `${label} disclaimer is not French`);
        assert.doesNotMatch(out.disclaimer, /pharmacien/i, `${label} disclaimer avoids French`);
        for (const question of out.questions) {
          assert.ok(!frenchLabels.has(question.label), `${label} reuses a French question: ${question.label}`);
        }
        assert.doesNotMatch(
          JSON.stringify({ topicLabel: out.topicLabel, questions: out.questions, disclaimer: out.disclaimer }),
          FRENCH_LEAK,
          `${label} contains a French leak`,
        );
      }
    }
  }
});

test('fixed-form topics are detected as duplicates while COU keeps its two clinical exceptions', async () => {
  const duplicates = [
    'Are you pregnant?',
    'Are you currently breastfeeding?',
    'Do you have any allergies?',
    'Do you have food intolerances?',
    'What is your height?',
    'What is your weight?',
    'What is your BMI?',
    'Do you smoke?',
    'Do you drink alcohol?',
    'Do you use another pharmacy?',
    'Did you get a new prescription?',
    'Have you tried OTC products?',
    'Avez-vous une grossesse en cours ?',
    'Quel est votre poids ?',
    'Quel est votre IMC ?',
  ];
  for (const question of duplicates) {
    assert.equal(isDuplicateFixedFormQuestion(question, 'consultation'), true, question);
  }

  const unique = [
    'Do you have a fever?',
    'When did the sore throat start?',
    'Have you ever had a severe allergic reaction (anaphylaxis)?',
    'Depuis quand avez-vous mal à la gorge ?',
  ];
  for (const question of unique) {
    assert.equal(isDuplicateFixedFormQuestion(question, 'consultation'), false, question);
  }

  const cou = getLocalizedCouProtocol('fr');
  const pregnancyTest = cou.questions.find((q) => q.id === 'cou_pregnancy_test');
  const liverMeds = cou.questions.find((q) => q.id === 'cou_liver_meds');
  assert.ok(pregnancyTest && liverMeds);

  // The positive-pregnancy-test check and the enzyme-inducer safety check survive for COU only.
  assert.equal(isDuplicateFixedFormQuestion(pregnancyTest.label, 'cou'), false);
  assert.equal(isDuplicateFixedFormQuestion(pregnancyTest.label, 'consultation'), true);
  assert.equal(isDuplicateFixedFormQuestion(liverMeds.label, 'cou'), false);
  assert.equal(isDuplicateFixedFormQuestion('Avez-vous fait récemment un test de grossesse positif ?', 'cou'), false);
  assert.equal(isDuplicateFixedFormQuestion('Avez-vous fait récemment un test de grossesse ?', 'cou'), true);

  const couResult = await generateAdaptiveQuestions({ locale: 'fr', category: 'cou' });
  const couIds = couResult.questions.map((q) => q.id);
  assert.ok(couIds.includes('cou_pregnancy_test'), 'COU keeps the pregnancy-test question');
  assert.ok(couIds.includes('cou_liver_meds'), 'COU keeps the enzyme-inducer safety question');
});

test('AI questions that duplicate the fixed intake form are dropped and the localized protocol tops the list up', async () => {
  const captured = [];
  const mockFetch = async (_url, init) => {
    captured.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            topicLabel: 'Huyết áp',
            questions: [
              { id: 'ai_measure', group: 'clinical', type: 'yesno', label: 'Các chỉ số của bạn có ổn định trong tuần qua không?' },
              { id: 'ai_timing', group: 'context', type: 'text', label: 'Bạn uống thuốc vào thời điểm nào trong ngày?' },
              { id: 'dup_allergy', group: 'clinical', type: 'yesno', label: 'Bạn có bị dị ứng không?' },
              { id: 'dup_weight', group: 'clinical', type: 'text', label: 'Cân nặng của bạn là bao nhiêu?' },
              { id: 'dup_pregnancy', group: 'clinical', type: 'yesno', label: 'Êtes-vous enceinte ?' },
            ],
          }),
        },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const out = await generateAdaptiveQuestions(
    { locale: 'vi', category: 'consultation', motif: 'Hypertension artérielle' },
    { env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' }, fetchImpl: mockFetch },
  );
  assert.equal(captured.length, 1);
  assert.equal(out.source, 'opencode-go');
  assert.ok(out.questions.length >= 5);
  assert.equal(out.questions[0].id, 'ai_measure');
  assert.equal(out.questions[1].id, 'ai_timing');
  for (const question of out.questions) {
    assert.equal(isDuplicateFixedFormQuestion(question.label, 'hypertension'), false, question.label);
  }
  const viLabels = new Set(getLocalizedHypertensionProtocol('vi').questions.map((q) => q.label));
  assert.ok(
    out.questions.slice(2).every((q) => viLabels.has(q.label)),
    'the top-up questions come from the localized Vietnamese protocol',
  );
  assert.doesNotMatch(JSON.stringify(out.questions), /allergies|poids|enceinte|dị ứng|Cân nặng|mang thai/i);

  // An AI reply made entirely of duplicates falls back to the localized protocol.
  const onlyDuplicates = async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          questions: [
            { id: 'dup1', group: 'clinical', type: 'yesno', label: 'Avez-vous des allergies ?' },
            { id: 'dup2', group: 'clinical', type: 'text', label: 'Quel est votre poids ?' },
          ],
        }),
      },
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const fallback = await generateAdaptiveQuestions(
    { locale: 'fr', category: 'consultation', motif: 'Hypertension artérielle' },
    { env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' }, fetchImpl: onlyDuplicates },
  );
  assert.equal(fallback.source, 'protocol-local');
  assert.deepEqual(fallback.questions, getLocalizedHypertensionProtocol('fr').questions);
});

// ---------------------------------------------------------------------------
// translateClinicalSummary
// ---------------------------------------------------------------------------

function optionLabel(protocol, questionId, value) {
  return protocol.questions.find((q) => q.id === questionId).options.find((o) => o.value === value).label;
}

function openCodeJson(content) {
  return new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(content) } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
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
  assert.equal(sameDefault.motif, 'Mal de gorge');
  assert.match(sameDefault.subjectiveSummary, /Mal de gorge/);
  assert.match(sameDefault.subjectiveSummary, /Moins de 24 h/);

  const empty = await translateClinicalSummary({ sourceLocale: 'fr', targetLocale: 'en' });
  assert.equal(empty.translated, false);
  assert.equal(empty.source, 'noop');
  assert.equal(empty.subjectiveSummary, '');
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

  // A motif that exactly matches a protocol question is also translated locally.
  const viReason = getLocalizedCouProtocol('vi').questions.find((q) => q.id === 'cou_reason').label;
  const motif = await translateClinicalSummary({
    sourceLocale: 'vi',
    targetLocale: 'fr',
    motif: viReason,
    dynamicQa: [],
  });
  assert.equal(motif.source, 'protocol-local');
  assert.equal(motif.translated, true);
  assert.equal(motif.motif, couFr.questions.find((q) => q.id === 'cou_reason').label);
});

test('translateClinicalSummary calls OpenCode Go with strict JSON for genuine free text', async () => {
  const captured = [];
  const fetchImpl = async (url, init) => {
    captured.push({ url, body: JSON.parse(init.body) });
    return openCodeJson({
      motif: 'Sore throat for two days',
      dynamicQa: [],
      clinicalTexts: { onset: 'for two days' },
    });
  };

  const out = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'en',
    motif: 'Mal de gorge depuis deux jours',
    dynamicQa: [],
    clinicalTexts: { onset: 'depuis deux jours' },
  }, { env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' }, fetchImpl });

  assert.equal(out.source, 'opencode-go');
  assert.equal(out.translated, true);
  assert.equal(out.model, 'deepseek-v4.1-flash');
  assert.equal(out.motif, 'Sore throat for two days');
  assert.equal(out.clinicalTexts.onset, 'for two days');
  assert.equal(captured.length, 1);
  assert.match(captured[0].url, /\/chat\/completions$/);
  const user = JSON.parse(captured[0].body.messages.find((m) => m.role === 'user').content);
  assert.equal(user.sourceLocale, 'fr');
  assert.equal(user.targetLocale, 'en');
  assert.equal(user.motif, 'Mal de gorge depuis deux jours');
  assert.equal(user.clinicalTexts.onset, 'depuis deux jours');
});

test('translateClinicalSummary falls back locally when OpenCode Go is offline or has no key', async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    throw new Error('network down');
  };

  const unbudgeted = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'en',
    motif: 'Mal de gorge depuis deux jours',
    clinicalTexts: { onset: 'depuis deux jours' },
  });
  assert.equal(called, false, 'an unset key must never reach the network');
  assert.equal(unbudgeted.source, 'noop');
  assert.equal(unbudgeted.translated, false);
  assert.equal(unbudgeted.motif, 'Mal de gorge depuis deux jours');
  assert.equal(unbudgeted.clinicalTexts.onset, 'depuis deux jours');

  // A reachable-looking key that fails still keeps the local protocol translation.
  const protocolQa = {
    id: 'cou_delay',
    question: getLocalizedCouProtocol('fr').questions.find((q) => q.id === 'cou_delay').label,
    answer: optionLabel(getLocalizedCouProtocol('fr'), 'cou_delay', 'lt24'),
  };
  const partial = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'en',
    motif: 'Mal de gorge depuis deux jours',
    dynamicQa: [protocolQa],
    clinicalTexts: {},
  }, { env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' }, fetchImpl });
  assert.equal(called, true);
  assert.equal(partial.source, 'protocol-local');
  assert.equal(partial.translated, true);
  assert.equal(partial.dynamicQa[0].question, getLocalizedCouProtocol('en').questions.find((q) => q.id === 'cou_delay').label);
  assert.equal(partial.dynamicQa[0].answer, optionLabel(getLocalizedCouProtocol('en'), 'cou_delay', 'lt24'));
  assert.equal(partial.motif, 'Mal de gorge depuis deux jours', 'unmatched free text is never invented offline');
});

test('translateClinicalSummary scrubs every outbound and returned identifier', async () => {
  const captured = [];
  const fetchImpl = async (_url, init) => {
    captured.push(JSON.parse(init.body));
    return openCodeJson({
      motif: 'Masked clinical reason',
      dynamicQa: [],
      clinicalTexts: { onset: 'for two days', tried: 'already tried' },
    });
  };

  const out = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'en',
    identity: {
      firstName: 'JeanSecret',
      lastName: 'PatientPrive',
      ramq: 'PATJ88041200',
      phone: '514-555-9876',
      email: 'jeansecret@example.com',
    },
    motif: 'JeanSecret PatientPrive RAMQ PATJ88041200 tel 514-555-9876 courriel jeansecret@example.com',
    dynamicQa: [{
      id: 'cou_delay',
      question: getLocalizedCouProtocol('fr').questions.find((q) => q.id === 'cou_delay').label,
      answer: optionLabel(getLocalizedCouProtocol('fr'), 'cou_delay', 'lt24'),
    }],
    clinicalTexts: {
      onset: 'JeanSecret depuis 2 jours',
      tried: 'PatientPrive a pris 514-555-9876',
    },
  }, { env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' }, fetchImpl });

  assert.equal(out.source, 'opencode-go');
  assert.equal(captured.length, 1);
  const wire = JSON.stringify(captured[0]);
  const returned = JSON.stringify(out);
  for (const secret of ['JeanSecret', 'PatientPrive', 'PATJ88041200', '514-555-9876', 'jeansecret@example.com']) {
    assert.ok(!wire.includes(secret), `outbound payload leaked ${secret}`);
    assert.ok(!returned.includes(secret), `returned summary leaked ${secret}`);
  }
  assert.match(wire, /\[masqué\]/);
});

// ---------------------------------------------------------------------------
// Phase-2 clinical catalogue, multimodal ingest, SOAP formatting and
// Nouveau dossier contracts.
// ---------------------------------------------------------------------------

const HTA_FORM = {
  locale: 'fr',
  answers: {
    category: 'consultation',
    reason: 'Hypertension artérielle non contrôlée, suivi chronique',
  },
};

test('HTA candidates and analysis never surface Warfarine, Hypolipémiants or ophtalmologie references', async () => {
  const scrubbed = scrubClinicalPayloadForAi({ form: HTA_FORM });
  assert.equal(scrubbed.category, 'consultation');

  const candidates = gatherCandidateCatalogReferences(scrubbed, 'hypertension');
  assert.ok(candidates.length >= 2, `expected hypertension candidates, got ${candidates.length}`);
  const candidateText = JSON.stringify(candidates);
  assert.doesNotMatch(candidateText, /warfarine|warfarin/i, 'Warfarine reference leaked into hypertension candidates');
  assert.doesNotMatch(candidateText, /\binr\b/i, 'INR reference leaked into hypertension candidates');
  assert.doesNotMatch(candidateText, /hypolip[ée]miants?|hypolipemiants?/i, 'Hypolipémiants leaked into hypertension candidates');
  assert.doesNotMatch(candidateText, /ophtalm/i, 'ophtalmologie reference leaked into hypertension candidates');
  assert.ok(candidates.some((ref) => ref.id === 'sqha-hta-lignes-directrices'));
  assert.ok(candidates.some((ref) => ref.id === 'appsq-boite-a-outils-hta'));

  const analysis = await analyzeConsultation({ form: HTA_FORM });
  assert.equal(analysis.ok, true);
  assert.ok(analysis.references.length >= 2);
  const analysisText = JSON.stringify(analysis.references);
  assert.doesNotMatch(analysisText, /warfarine|warfarin/i, 'Warfarine leaked into HTA analysis references');
  assert.doesNotMatch(analysisText, /\binr\b/i, 'INR leaked into HTA analysis references');
  assert.doesNotMatch(analysisText, /hypolip[ée]miants?|hypolipemiants?/i, 'Hypolipémiants leaked into HTA analysis references');
  assert.doesNotMatch(analysisText, /ophtalm/i, 'ophtalmologie leaked into HTA analysis references');
  for (const ref of analysis.references) {
    assert.ok(catalogUrls.has(ref.url), `reference URL must exist in catalog: ${ref.url}`);
  }
});

const DSQ_TEXT = [
  'DSQ : Créatinine 95 µmol/L, DFGe 60 mL/min, Potassium 4.2 mmol/L, Sodium 139 mmol/L,',
  'HbA1c 7.1 %, LDL 2.4 mmol/L, TSH 2.5 mUI/L, RIN 2.3, ALT 31 U/L.',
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
  const pulse = first.extractedVitals.find((vital) => vital.kind === 'heart-rate');
  assert.equal(pulse?.pulse, 78);
  assert.ok(first.extractedVitals.some((vital) => vital.kind === 'glycemia' && vital.glucose === 7.2));

  assert.equal(first.extractedBiometrics.weightKg, 82);
  assert.equal(first.extractedBiometrics.heightCm, 172);
  assert.ok(first.extractedConditions.includes('Hypertension'));
  assert.ok(first.extractedConditions.includes('Diabète'));
  assert.ok(first.extractedMeds.includes('Amlodipine'));
  assert.ok(first.extractedMeds.includes('Metformine'));

  const second = await ingestClinicalData({ text: DSQ_TEXT, locale: 'fr' });
  assert.deepEqual(second.extractedLabs, first.extractedLabs, 'offline extraction must be deterministic');
  assert.deepEqual(second.extractedVitals, first.extractedVitals);
  assert.deepEqual(second.extractedBiometrics, first.extractedBiometrics);

  const viaAssist = await assistConsultation({ mode: 'ingest-data', text: DSQ_TEXT, locale: 'fr' });
  assert.equal(viaAssist.ok, true);
  assert.equal(viaAssist.source, 'protocol-local');
  assert.deepEqual(viaAssist.extractedLabs, first.extractedLabs);
  assert.deepEqual(viaAssist.extractedVitals, first.extractedVitals);
});

test('ingestClinicalData accepts bounded image data URLs while dropping invalid, non-image and oversized entries', async () => {
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw8hLQAAAABJRU5ErkJggg==';
  const validJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQ==';
  const oversized = `data:image/png;base64,${'A'.repeat(950_001)}`;

  assert.deepEqual(
    sanitizeImages([validPng, 'not-a-data-url', 'http://example.invalid/a.png', 'data:image/gif;base64,AAAA', oversized, validJpeg]),
    [validPng, validJpeg],
    'only bounded png/jpeg/webp data URLs survive sanitization',
  );
  assert.equal(sanitizeImages(Array(10).fill(validPng)).length, 4, 'images are capped at four');

  const offline = await ingestClinicalData({
    text: DSQ_TEXT,
    locale: 'fr',
    images: [validPng, 'not-a-data-url', oversized],
    imagesDeidentifiedConfirmed: true,
  }, {
    userAi: { provider: 'openai', apiKey: 'sk-test-byok-key-12345' },
    fetchImpl: async () => new Response('upstream unavailable', { status: 500 }),
  });
  assert.equal(offline.ok, true);
  assert.equal(offline.source, 'protocol-local');
  assert.ok(offline.extractedLabs.length >= 7, 'offline extraction still runs when images are dropped');

  const captured = [];
  const fetchImpl = async (_url, init) => {
    captured.push(JSON.parse(init.body));
    return openCodeJson({});
  };
  await ingestClinicalData({
    text: DSQ_TEXT,
    locale: 'fr',
    images: [validPng, 'not-a-data-url', oversized, validJpeg],
    imagesDeidentifiedConfirmed: true,
  }, {
    userAi: { provider: 'opencode-go', apiKey: 'sk-test-opencode-key-1234' },
    fetchImpl,
  });

  assert.equal(captured.length, 1);
  const userContent = captured[0].messages.find((message) => message.role === 'user').content;
  assert.ok(Array.isArray(userContent));
  const images = userContent.filter((part) => part.type === 'image_url');
  assert.equal(images.length, 2, 'only the two valid images are forwarded');
  assert.deepEqual(images.map((part) => part.image_url.url), [validPng, validJpeg]);
});

test('vision safety: Functions and direct helpers require BYOK plus explicit crop confirmation', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw8hLQAAAABJRU5ErkJggg==';
  const apiRequest = (headers = {}) => new Request('https://pharmasoins.ca/api/ai/analyze', {
    method: 'POST',
    headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ form: { locale: 'fr', answers: { reason: 'Éruption cutanée' } }, images: [png] }),
  });

  const analyzeNoByok = await analyzeOnRequest({ request: apiRequest(), env: {} });
  assert.equal(analyzeNoByok.status, 403);
  assert.equal((await analyzeNoByok.json()).code, 'vision-byok-required');

  const byokHeaders = { 'x-ps-ai-provider': 'openai', 'x-ps-ai-key': 'sk-test-byok-key-12345' };
  const analyzeNoCrop = await analyzeOnRequest({ request: apiRequest(byokHeaders), env: {} });
  assert.equal(analyzeNoCrop.status, 400);
  assert.equal((await analyzeNoCrop.json()).code, 'vision-crop-confirmation-required');

  const assistRequest = (headers = {}) => new Request('https://pharmasoins.ca/api/ai/assist', {
    method: 'POST',
    headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ mode: 'ingest-data', text: 'TA 128/82', images: [png] }),
  });
  const assistNoByok = await assistOnRequest({ request: assistRequest(), env: {} });
  assert.equal(assistNoByok.status, 403);
  assert.equal((await assistNoByok.json()).code, 'vision-byok-required');
  const assistNoCrop = await assistOnRequest({ request: assistRequest(byokHeaders), env: {} });
  assert.equal(assistNoCrop.status, 400);
  assert.equal((await assistNoCrop.json()).code, 'vision-crop-confirmation-required');

  const directAnalyze = await analyzeConsultation({ form: { locale: 'fr', answers: { reason: 'Éruption' } }, images: [png] });
  assert.equal(directAnalyze.visionBlocked, true);
  assert.equal(directAnalyze.visionBlockedReason, 'vision-byok-required');
  const directAnalyzeCrop = await analyzeConsultation({
    form: { locale: 'fr', answers: { reason: 'Éruption' } },
    images: [png],
  }, { env: { ALLOW_MANAGED_VISION: 'true' } });
  assert.equal(directAnalyzeCrop.visionBlocked, true);
  assert.equal(directAnalyzeCrop.visionBlockedReason, 'vision-crop-confirmation-required');

  const directIngest = await ingestClinicalData({ text: 'TA 128/82', images: [png] });
  assert.equal(directIngest.visionBlocked, true);
  assert.equal(directIngest.visionBlockedReason, 'vision-byok-required');
  const directIngestCrop = await ingestClinicalData({ text: 'TA 128/82', images: [png] }, {
    env: { ALLOW_MANAGED_VISION: 'true' },
  });
  assert.equal(directIngestCrop.visionBlocked, true);
  assert.equal(directIngestCrop.visionBlockedReason, 'vision-crop-confirmation-required');

  // Direct BYOK calls without the crop attestation must forward a text-only payload.
  const captured = [];
  const mockFetch = async (_url, init) => {
    captured.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  await analyzeConsultation({
    form: { locale: 'fr', answers: { reason: 'Éruption' } },
    images: [png],
  }, {
    userAi: { provider: 'openai', apiKey: 'sk-test-byok-key-12345' },
    fetchImpl: mockFetch,
  });
  await ingestClinicalData({ text: 'TA 128/82', images: [png] }, {
    userAi: { provider: 'openai', apiKey: 'sk-test-byok-key-12345' },
    fetchImpl: mockFetch,
  });
  assert.equal(captured.length >= 1, true);
  for (const body of captured) {
    for (const message of body.messages ?? []) {
      assert.equal(typeof message.content, 'string', 'blocked images must never become multimodal content');
    }
    assert.doesNotMatch(JSON.stringify(body), /data:image\//);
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

test('intervention assist returns a simplified plain-language patient summary', async () => {
  const form = {
    locale: 'fr',
    answers: { category: 'consultation', reason: 'HTA non contrôlée' },
  };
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

  const fetchImpl = async () => openCodeJson({
    actType: 'adaptation',
    finalizedNote: 'S — Subjectif : HTA.\nO — Objectif : TA 145/92.\nA — Analyse : à ajuster.\nP — Plan d’intervention : ajuster.',
    internalNotes: 'Ajuster amlodipine.',
    patientSummary: 'Prenez votre HTA PRN BID et PO.',
  });
  const live = await assistConsultation({
    mode: 'intervention',
    form,
    interventionNotes: 'Ajuster amlodipine',
  }, { env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' }, fetchImpl });
  assert.equal(live.source, 'opencode-go');
  assert.match(live.patientSummary, /tension artérielle/);
  assert.match(live.patientSummary, /au besoin/);
  assert.match(live.patientSummary, /deux fois par jour/);
  assert.doesNotMatch(live.patientSummary, /\bHTA\b|\bPRN\b|\bBID\b|\bPO\b/);
});

test("'nouveau-dossier' is supported in topic/category normalization and the local protocol works in all 8 locales", () => {
  const scrubbed = scrubClinicalPayloadForAi({
    form: { locale: 'fr', answers: { category: 'nouveau-dossier', reason: 'Ouverture de dossier' } },
  });
  assert.equal(scrubbed.category, 'nouveau-dossier');
  assert.equal(detectConsultationTopic('', 'nouveau-dossier'), 'nouveau-dossier');
  assert.equal(detectConsultationTopic('Transfert de pharmacie', 'nouveau-dossier'), 'nouveau-dossier');

  const fr = getLocalizedNewFileProtocol('fr');
  assert.equal(fr.topicLabel, 'Nouveau dossier — Collecte de données');
  assert.equal(fr.questions.length, 8);
  assert.deepEqual(
    fr.questions.map((question) => question.id),
    ['nd_conditions', 'nd_meds_current', 'nd_prev_pharmacy', 'nd_family_doctor', 'nd_adherence', 'nd_recent_hospital', 'nd_delivery', 'nd_priority_question'],
  );

  assert.deepEqual(SUPPORTED_LOCALES, ['fr', 'en', 'vi', 'es', 'el', 'it', 'zh-Hans', 'zh-Hant']);
  const frLabels = new Set(fr.questions.map((question) => question.label));
  for (const locale of SUPPORTED_LOCALES) {
    const protocol = getLocalizedNewFileProtocol(locale);
    assert.ok(protocol.topicLabel.length > 3, `${locale} topicLabel`);
    assert.equal(protocol.questions.length, fr.questions.length, `${locale} question count`);
    assert.deepEqual(
      protocol.questions.map((question) => question.id),
      fr.questions.map((question) => question.id),
      `${locale} question ids`,
    );
    for (const question of protocol.questions) {
      assert.ok(question.label && question.label.length >= 5, `${locale} ${question.id} label`);
    }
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
// Offline biometric parsing: imperial/metric conversion and unit false positives.
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Nouveau dossier: routine global review vs. clinical priority filtering.
// ---------------------------------------------------------------------------

test('routine nouveau-dossier submissions return no plan, references or claimability', async () => {
  for (const reason of ['', 'Nouveau dossier patient', 'Ouverture de dossier']) {
    const label = reason || '<empty>';
    const out = await analyzeConsultation({
      form: { locale: 'fr', answers: { category: 'nouveau-dossier', reason } },
    });
    assert.equal(out.ok, true, label);
    assert.deepEqual(out.planRapide, [], `${label}: no pharmacist plan`);
    assert.deepEqual(out.references, [], `${label}: no references`);
    assert.equal(out.claimability, null, `${label}: no claimability`);
    assert.equal(out.decisionRapide.triage, 'pharmacy-treatable', `${label}: global review triage`);
    assert.match(out.decisionRapide.headline, /Nouveau dossier|global/i, `${label}: global headline`);
    assert.match(
      out.decisionRapide.rationale,
      /Aucun motif clinique|validation globale|sans intervention/i,
      `${label}: global rationale`,
    );
    assert.equal(out.template, 'soap', `${label}: default template soap`);
    assert.ok(typeof out.soapDraft === 'string' && out.soapDraft.length > 40, `${label}: routine new file emits chart-ready soapDraft`);
    for (const heading of ['S — Subjectif :', 'O — Objectif :', 'A — Analyse :', 'P — Plan d’intervention :']) {
      assert.ok(out.soapDraft.includes(heading), `${label}: soapDraft includes ${heading}`);
    }
  }
});

test('clinical nouveau-dossier filters tech/ATP logistics out of the pharmacist plan', async () => {
  const LOGISTICS = /livraison|delivery|ramassage|pickup|transfert|pilulier/i;
  const form = {
    locale: 'fr',
    answers: {
      category: 'nouveau-dossier',
      reason: 'Nouveau dossier patient',
      dynamicQa: [{
        id: 'nd_priority_question',
        group: 'clinical',
        question: 'Questions précises sur mes médicaments',
        answer: 'Mes nouveaux médicaments interagissent-ils avec la warfarine ?',
        isRedFlag: false,
      }],
    },
  };

  // Offline fallback must not propose logistics either.
  const offline = await analyzeConsultation({ form });
  assert.equal(offline.ok, true);
  assert.ok(offline.planRapide.length >= 1, 'a clinical priority still produces a pharmacist plan');
  assert.doesNotMatch(JSON.stringify(offline.planRapide), LOGISTICS, 'offline plan has no logistics');
  assert.notEqual(offline.claimability, null, 'a clinical priority keeps claimability');

  // An AI plan that mixes logistics with a real clinical action keeps only the clinical action.
  const mockFetch = async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          decisionRapide: {
            triage: 'further-assessment',
            headline: 'Validation clinique requise',
            rationale: 'Vérifier les interactions médicamenteuses.',
          },
          claimability: null,
          planRapide: [
            { id: 'log1', category: 'Logistique', label: 'Organiser la livraison à domicile', detail: 'Livraison' },
            { id: 'log2', category: 'Administratif', label: 'Transfert de pharmacie et ramassage', detail: 'pickup' },
            { id: 'log3', category: 'Logistique', label: 'Préparer le pilulier', detail: 'Pilulier' },
            { id: 'clin1', category: 'Clinique', label: 'Vérifier les interactions avec la warfarine', detail: 'DSQ' },
          ],
          explainer: { factsUsed: [], reasoningSteps: [], missingInfo: [] },
          references: [],
        }),
      },
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  const live = await analyzeConsultation({ form }, {
    env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' },
    fetchImpl: mockFetch,
  });
  assert.equal(live.source, 'opencode-go');
  assert.deepEqual(live.planRapide.map((item) => item.id), ['clin1'], 'logistics items are dropped');
  assert.doesNotMatch(JSON.stringify(live.planRapide), LOGISTICS, 'AI plan has no logistics');
});

// ---------------------------------------------------------------------------
// Natural follow-up parsing: multi-cadence requests and explicit negation.
// ---------------------------------------------------------------------------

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
  assert.equal(assisted.recommended, true);
  assert.equal(assisted.items.length, 2);
  assert.equal(assisted.items[0].actType, 'suivi-clinique');
  assert.equal(assisted.items[0].firstDueInDays, 30);
  assert.equal(assisted.items[0].intervalDays, 30);
  assert.equal(assisted.items[0].plannedCount, 2);
  assert.equal(assisted.items[1].actType, 'labo');
  assert.equal(assisted.items[1].firstDueInDays, 56);
  assert.equal(assisted.items[1].intervalDays, 56);
  assert.equal(assisted.items[1].plannedCount, 1);

  const negated = parseNaturalFollowUpText('aucun suivi');
  assert.equal(negated.recommended, false);
  assert.deepEqual(negated.items, []);

  const negatedAssist = await assistConsultation({ mode: 'followup', naturalRequest: 'aucun suivi' });
  assert.equal(negatedAssist.ok, true);
  assert.equal(negatedAssist.recommended, false);
  assert.deepEqual(negatedAssist.items, []);
});

test('all symptom consultation protocols and mocked OpenCode Go output include the 7 OPQ dimensions', async () => {
  const expectedDims = ['gen_onset', 'gen_location', 'gen_quality', 'gen_intensity', 'gen_circumstances', 'gen_factors', 'gen_associated'];
  assert.deepEqual([...SEVEN_DIMENSION_IDS], expectedDims);

  const symptomMotifs = [
    'Mal de gorge depuis 2 jours',
    'Brûlures mictionnelles',
    'Oeil rouge et larmoiement',
    'Éruption cutanée sur le bras',
    'Toux sèche nocturne',
    'Nausées et diarrhée aiguë',
    'Consultation générale',
  ];
  for (const motif of symptomMotifs) {
    const out = await generateAdaptiveQuestions({ category: 'consultation', motif, locale: 'fr' });
    assert.equal(out.ok, true, motif);
    const ids = new Set(out.questions.map((q) => q.id));
    for (const dim of expectedDims) {
      assert.ok(ids.has(dim), `${motif} missing dimension ${dim}`);
    }
    const intensity = out.questions.find((q) => q.id === 'gen_intensity');
    assert.equal(intensity?.type, 'scale');
    assert.match(intensity?.label ?? '', /1\s*(?:à|to|-)\s*10/);
  }

  // Mocked OpenCode Go returns personalized wording for 2 dimensions + an extra question;
  // ensureSevenDimensions keeps the AI labels intact and appends any missing dimensions.
  const mockFetch = async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          topicLabel: 'Évaluation mal de gorge',
          questions: [
            { id: 'gen_onset', group: 'context', label: 'Depuis exactement combien d’heures avez-vous mal à la gorge ?', type: 'text' },
            { id: 'gen_location', group: 'clinical', label: 'La douleur est-elle d’un seul côté de la gorge ?', type: 'single', options: ['Oui', 'Des deux côtés'] },
            { id: 'ai_fever_check', group: 'red_flags', label: 'Avez-vous mesuré votre température ?', type: 'boolean' },
          ],
        }),
      },
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  const live = await generateAdaptiveQuestions(
    { category: 'consultation', motif: 'Mal de gorge intense', locale: 'fr' },
    { env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' }, fetchImpl: mockFetch },
  );
  assert.equal(live.ok, true);
  assert.equal(live.source, 'opencode-go');
  const byId = new Map(live.questions.map((q) => [q.id, q]));
  assert.equal(byId.get('gen_onset')?.label, 'Depuis exactement combien d’heures avez-vous mal à la gorge ?');
  assert.equal(byId.get('ai_fever_check')?.label, 'Avez-vous mesuré votre température ?');
  for (const dim of expectedDims) {
    assert.ok(byId.has(dim), `OpenCode Go output missing ${dim}`);
  }
  const padded = ensureSevenDimensions([{ id: 'gen_onset', label: 'Custom', type: 'text' }], 'en');
  assert.equal(padded[0].label, 'Custom');
  assert.equal(new Set(padded.map((q) => q.id)).size, expectedDims.length);
});

test('generateAdaptiveQuestions rejects French-leaked LLM output for non-French locales and supports 8-locale nouveau-dossier', async () => {
  const frenchLeakFetch = async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          topicLabel: 'Mal de gorge',
          questions: [
            { id: 'gen_onset', group: 'clinical', type: 'text', label: 'Depuis quand avez-vous mal à la gorge ?' },
            { id: 'q_fever', group: 'clinical', type: 'yesno', label: 'Avez-vous de la fièvre ?' },
            { id: 'q_cough', group: 'clinical', type: 'yesno', label: 'Avez-vous de la toux ?' },
          ],
        }),
      },
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  for (const locale of ['zh-Hans', 'zh-Hant', 'vi', 'el']) {
    const out = await generateAdaptiveQuestions(
      { category: 'consultation', motif: 'Mal de gorge', locale },
      { env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' }, fetchImpl: frenchLeakFetch },
    );
    assert.equal(out.ok, true, locale);
    assert.equal(out.source, 'protocol-local', `${locale} must discard leaked French AI output`);
    assert.equal(questionsMatchLocale(out.questions, locale), true, locale);
    assert.doesNotMatch(JSON.stringify(out), FRENCH_LEAK, `${locale} must contain zero French leaks`);
  }

  for (const locale of SUPPORTED_LOCALES) {
    const out = await generateAdaptiveQuestions({ category: 'nouveau-dossier', motif: '', locale });
    assert.equal(out.ok, true, locale);
    assert.equal(out.source, 'protocol-local', locale);
    assert.equal(out.questions.length, 8, locale);
    if (locale !== 'fr') {
      assert.doesNotMatch(JSON.stringify(out), FRENCH_LEAK, `nouveau-dossier ${locale} must contain zero French leaks`);
    }
  }
});

test('evaluation assist defaults to SOAP with Analyse/Plan d’intervention and returns plain-language patientSummary and actType', async () => {
  const out = await assistConsultation({
    mode: 'evaluation',
    form: {
      locale: 'fr',
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge et fièvre depuis 2 jours',
      },
    },
  });
  assert.equal(out.ok, true);
  assert.equal(out.template, 'soap');
  for (const header of ['S — Subjectif :', 'O — Objectif :', 'A — Analyse :', 'P — Plan d’intervention :']) {
    assert.ok(out.text.includes(header), `evaluation draft must include ${header}`);
  }
  assert.equal(typeof out.patientSummary, 'string');
  assert.ok(out.patientSummary.length > 25);
  assert.doesNotMatch(out.patientSummary, /Subjectif|Objectif|Appréciation|Analyse|Plan d’intervention/, 'patientSummary must not leak SOAP headings');
  assert.doesNotMatch(out.patientSummary, /\bHTA\b|\bPRN\b|\bBID\b|\bPO\b/, 'patientSummary must expand medical abbreviations');
  assert.equal(typeof out.actType, 'string');
  assert.ok(out.actType.length > 0);
});

test('analyzeConsultation infers relevantCalculators contextually across acute, COU, renal and cardiometabolic cases', async () => {
  const viral = await analyzeConsultation({
    locale: 'fr',
    category: 'consultation',
    motif: 'Mal de gorge léger sans fièvre depuis 2 jours',
  });
  assert.deepEqual(viral.relevantCalculators, []);

  const routineNew = await analyzeConsultation({
    locale: 'fr',
    category: 'nouveau-dossier',
    motif: '',
  });
  assert.deepEqual(routineNew.relevantCalculators, []);

  const cou = await analyzeConsultation({
    locale: 'fr',
    category: 'cou',
    motif: 'Contraception orale d’urgence demandée',
  });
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

test('scrubClinicalPayloadForAi rejects invalid calendar DOB such as 1960-00-00', () => {
  const scrubbed = scrubClinicalPayloadForAi({
    identity: { firstName: 'Jean', lastName: 'Test', dateOfBirth: '1960-00-00' },
    answers: { reason: 'Mal de gorge' },
  });
  assert.equal(scrubbed.ageYears, null);
});

test('computeClinicalReasoningEffort defaults to low on fast tasks/routine adults and escalates to high on clinical complexity', () => {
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
  assert.equal(computeClinicalReasoningEffort({
    task: 'analyze',
    scrubbed: { ageYears: 34 },
    userPreference: 'high',
  }).effort, 'high');
});

test('extractUserAiFromHeaders rejects arbitrary URL overrides and validates allowed providers', () => {
  const valid = extractUserAiFromHeaders(new Headers({
    'x-ps-ai-provider': 'openrouter',
    'x-ps-ai-key': 'sk-or-v1-testkey-123456',
    'x-ps-ai-model': 'deepseek/deepseek-r1',
    'x-ps-ai-zdr': '1',
    'x-ps-ai-reasoning': 'high',
    'x-ps-ai-auth': 'oauth-pkce',
  }));
  assert.deepEqual(valid, {
    provider: 'openrouter',
    apiKey: 'sk-or-v1-testkey-123456',
    model: 'deepseek/deepseek-r1',
    zdr: true,
    reasoningMode: 'high',
    authMethod: 'oauth-pkce',
  });

  // SSRF / arbitrary baseUrl/endpoint is completely ignored / never returned.
  const noSsrf = sanitizeUserAiConfig({
    provider: 'openai',
    apiKey: 'sk-openai-validkey-1234',
    baseUrl: 'https://evil.internal/v1',
    endpoint: 'http://169.254.169.254/',
  });
  assert.equal(noSsrf.provider, 'openai');
  assert.equal('baseUrl' in noSsrf, false);
  assert.equal('endpoint' in noSsrf, false);

  assert.equal(sanitizeUserAiConfig({ provider: 'evil-custom', apiKey: 'sk-1234567890' }), null);
  assert.equal(extractUserAiFromHeaders(new Headers({ 'x-ps-ai-provider': 'openai', 'x-ps-ai-key': 'short' })), null);
});

test('invokeClinicalAi supports OpenRouter ZDR, OpenAI, Gemini, Anthropic, and strips rejected reasoning params on HTTP 400', async () => {
  resetPoolState();
  const seen = [];

  // OpenRouter with strict ZDR + reasoning
  const orFetch = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
  };
  const orRes = await invokeClinicalAi({
    userAi: { provider: 'openrouter', apiKey: 'sk-or-test-key-1234', model: 'deepseek/deepseek-r1', zdr: true },
    messages: [{ role: 'user', content: '{}' }],
    reasoningEffort: 'high',
    fetchImpl: orFetch,
  });
  assert.equal(orRes.source, 'byok:openrouter');
  assert.equal(orRes.aiMeta.zdrEnforced, true);
  assert.equal(seen[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.deepEqual(seen[0].body.provider, { data_collection: 'deny', zdr: true });
  assert.deepEqual(seen[0].body.reasoning, { effort: 'high', exclude: true });

  // OpenAI o4-mini vs gpt-4.1-mini
  assert.equal(modelReasoningKind('openai', 'o4-mini'), 'openai_reasoning');
  assert.equal(modelReasoningKind('openai', 'gpt-4.1-mini'), 'none');

  // Gemini x-goog-api-key + thinkingConfig
  const gemCalls = [];
  const gemRes = await invokeClinicalAi({
    userAi: { provider: 'gemini', apiKey: 'AIzaTestKey1234567890', model: 'gemini-2.5-flash' },
    messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'usr' }],
    reasoningEffort: 'high',
    fetchImpl: async (url, init) => {
      gemCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
      }), { status: 200 });
    },
  });
  assert.equal(gemRes.source, 'byok:gemini');
  assert.equal(gemCalls[0].headers['x-goog-api-key'], 'AIzaTestKey1234567890');
  assert.equal(gemCalls[0].body.generationConfig.thinkingConfig.thinkingBudget, 2048);

  // Anthropic x-api-key + thinking
  const antCalls = [];
  const antRes = await invokeClinicalAi({
    userAi: { provider: 'anthropic', apiKey: 'sk-ant-testkey-123456', model: 'claude-sonnet-4-20250514' },
    messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'usr' }],
    reasoningEffort: 'high',
    fetchImpl: async (url, init) => {
      antCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({
        content: [{ type: 'text', text: '{"ok":true}' }],
      }), { status: 200 });
    },
  });
  assert.equal(antRes.source, 'byok:anthropic');
  assert.equal(antCalls[0].headers['x-api-key'], 'sk-ant-testkey-123456');
  assert.equal(antCalls[0].body.thinking.type, 'enabled');

  // HTTP 400 unsupported reasoning parameter triggers clean strip-and-retry
  const retryBodies = [];
  const retryRes = await invokeClinicalAi({
    userAi: { provider: 'opencode-go', apiKey: 'sk-ocg-test-123456' },
    messages: [{ role: 'user', content: '{}' }],
    reasoningEffort: 'high',
    fetchImpl: async (_url, init) => {
      const parsed = JSON.parse(init.body);
      retryBodies.push(parsed);
      if (retryBodies.length === 1) {
        return new Response('{"error":{"message":"Unsupported parameter: reasoning_effort"}}', { status: 400 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
    },
  });
  assert.equal(retryRes.source, 'byok:opencode-go');
  assert.equal(retryBodies.length, 2);
  assert.equal('reasoning_effort' in retryBodies[0], true);
  assert.equal('reasoning_effort' in retryBodies[1], false);
});

test('routing honors opencode-first vs pool-first, cools down 429 providers, and supports testAiConnection / PKCE / getPublicAiStatus', async () => {
  resetPoolState();
  const calls = [];
  const env = {
    OPENCODE_GO_API_KEY: 'sk-ocg-key-12345678',
    GROQ_API_KEY: 'gsk-groq-key-12345678',
    OPENROUTER_API_KEY: 'sk-or-pool-key-12345678',
  };

  // Default: OpenCode Go 429 -> fallback to pool -> succeeds
  const fallbackRes = await invokeClinicalAi({
    env,
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.includes('opencode.ai')) return new Response('rate limited', { status: 429 });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
    },
  });
  assert.match(calls[0], /opencode\.ai/);
  assert.equal(fallbackRes.aiMeta.fallbackUsed, true);
  assert.match(fallbackRes.source, /^pool:/);

  // pool-first routing toggle tries pool before OpenCode Go
  resetPoolState();
  const poolFirstCalls = [];
  const poolFirstRes = await invokeClinicalAi({
    env: { ...env, AI_ROUTING_MODE: 'pool-first' },
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async (url) => {
      poolFirstCalls.push(url);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
    },
  });
  assert.equal(poolFirstCalls[0].includes('opencode.ai'), false);
  assert.match(poolFirstRes.source, /^pool:/);

  // Status inventory stays secret-free
  const pubStatus = getPublicAiStatus(env);
  assert.equal(pubStatus.ok, true);
  assert.equal(pubStatus.defaultProvider, 'opencode-go');
  assert.equal(pubStatus.noTraining, true);
  assert.equal(pubStatus.zdrGuaranteed, false);
  assert.equal(pubStatus.fallbackPoolCount, 2);
  assert.doesNotMatch(JSON.stringify(pubStatus), /sk-ocg-key|gsk-groq|sk-or-pool/);

  // testAiConnection returns latency & model metadata without leaking key
  const testOk = await testAiConnection({
    userAi: { provider: 'openai', apiKey: 'sk-openai-12345678' },
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 }),
  });
  assert.equal(testOk.ok, true);
  assert.equal(testOk.aiMeta.provider, 'openai');

  // exchangeOpenRouterPkce exchanges code + verifier for key
  const verifier = 'a'.repeat(48);
  const pkceRes = await exchangeOpenRouterPkce({
    code: 'auth-code-123',
    codeVerifier: verifier,
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/auth/keys');
      const reqBody = JSON.parse(init.body);
      assert.equal(reqBody.code, 'auth-code-123');
      assert.equal(reqBody.code_verifier, verifier);
      assert.equal(reqBody.code_challenge_method, 'S256');
      return new Response(JSON.stringify({ key: 'sk-or-oauth-returned-1234' }), { status: 200 });
    },
  });
  assert.equal(pkceRes.ok, true);
  assert.equal(pkceRes.key, 'sk-or-oauth-returned-1234');
});

// ---------------------------------------------------------------------------
// Zero-PII Semantic Clinical Knowledge Retrieval (DKG RAG) integration
// ---------------------------------------------------------------------------

test('fetchClinicalKnowledgeContext queries MCP /api/clinical-search, scrubs PII, and supports MCP_ORIGIN', async () => {
  const mcpCalls = [];
  const mockFetch = async (url, init) => {
    mcpCalls.push({ url, headers: init.headers || {}, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({
      contextGraphId: '0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins',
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
      catalogReferences: [
        { id: 'cat-pharyngite', title: 'Référence pharyngite', authority: 'INESSS', url: 'https://www.inesss.qc.ca/fileadmin/doc/INESSS/Rapports/Medicaments/GUO_Maux_gorge_FR.pdf' },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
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
  assert.equal(res.promptBlock.matchedProtocols[0].id, 'pharyngite');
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
  const swmCalls = [];
  const fallbackFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/api/clinical-search')) {
      return new Response('Service Unavailable', { status: 503 });
    }
    swmCalls.push({ url, headers: init.headers || {}, body });
    if (body.sparql.includes('?protocol a ps:ClinicalProtocol')) {
      return new Response(JSON.stringify({
        result: {
          bindings: [
            {
              protocol: 'https://pharmasoins.ca/ka/protocol/pharyngite',
              id: '"pharyngite"',
              title: '"Pharyngite aiguë"@fr',
              description: '"Protocole mal de gorge streptocoque"@fr',
              framework: '"INESSS"',
              category: '"consultation"',
            },
          ],
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const base = 'https://pharmasoins.ca/ka/protocol/pharyngite';
    return new Response(JSON.stringify({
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
    }), { status: 200, headers: { 'content-type': 'application/json' } });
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
    env: {
      PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test',
      DKG_API_URL: 'https://dkg.pharmasoins.test',
    },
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

test('analyzeConsultation grounds LLM in dkgKnowledgeContext, merges DKG citations, keeps routine multi-protocol at low effort, and emits unified drafts', async () => {
  resetPoolState();
  clearDkgRagCache();
  const capturedMcp = [];
  const capturedLlm = [];

  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/api/clinical-search')) {
      capturedMcp.push(body);
      return new Response(JSON.stringify({
        contextGraphId: '0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins',
        matchedProtocols: [
          {
            id: 'pharyngite',
            title: 'Pharyngite aiguë (INESSS)',
            framework: 'PL 31 / INESSS',
            score: 20,
            citations: [
              {
                id: 'dkg-dup-catalog',
                title: 'GUO Maux de gorge (doublon catalogue)',
                authority: 'INESSS',
                url: 'https://www.inesss.qc.ca/fileadmin/doc/INESSS/Rapports/Medicaments/GUO_Maux_gorge_FR.pdf',
              },
              {
                id: 'dkg-pharyngite-1',
                title: 'Protocole DKG Pharyngite',
                authority: 'INESSS',
                url: 'https://www.inesss.qc.ca/dkg-protocol-pharyngite',
              },
              {
                id: 'dkg-unsafe-http',
                title: 'Lien HTTP non chiffré',
                authority: 'Test',
                url: 'http://unsafe.invalid/pharyngite',
              },
            ],
          },
          {
            id: 'douleur-legere',
            title: 'Analgésie / douleur aiguë légère',
            framework: 'OPQ',
            score: 12,
            citations: [
              {
                id: 'dkg-douleur-1',
                title: 'Guide analgésie Pharmasoins DKG',
                authority: 'OPQ',
                url: 'https://www.opq.org/dkg-analgesie-guide',
              },
            ],
          },
        ],
        catalogReferences: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    capturedLlm.push({ url, body });
    return openCodeJson({
      patientSummary: 'Pharyngite à évaluer avec test rapide.',
      decisionRapide: {
        triage: 'further-assessment',
        headline: 'Test rapide streptococcique indiqué',
        rationale: 'Selon le protocole INESSS dans dkgKnowledgeContext.',
        attentionPoints: ['Allergie à vérifier'],
      },
      planRapide: [{ id: 'p1', category: 'Test', label: 'Réaliser RADT', detail: 'INESSS' }],
      explainer: { factsUsed: ['Mal de gorge'], reasoningSteps: ['Vérifier Centor'], missingInfo: [] },
      references: [
        { id: 'fake-ref', url: 'https://evil.invalid/hallucinated-guideline', whyRelevant: 'invented' },
        { id: 'ines-maux-gorge-2016', whyRelevant: 'Guide officiel pharyngite' },
      ],
    });
  };

  const piiInput = {
    form: {
      locale: 'fr',
      identity: {
        firstName: 'JeanSecret',
        lastName: 'PatientPrive',
        ramq: 'PATJ88041200',
        dateOfBirth: '1992-05-10',
        phone: '514-555-9876',
        email: 'jeansecret@example.com',
        postalCode: 'H2X 1Y4',
      },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge et douleur depuis 2 jours pour JeanSecret PATJ88041200',
        photoAttachment: { dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQ==' },
      },
    },
    clinical: {
      evaluation: { meds: 'Acétaminophène JeanSecret' },
    },
  };

  const env = {
    OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234',
    PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test',
  };

  const result = await analyzeConsultation(piiInput, { env, fetchImpl: mockFetch });
  assert.equal(result.ok, true);
  assert.equal(result.source, 'opencode-go');
  assert.equal(capturedMcp.length, 1);
  assert.equal(capturedLlm.length, 1);

  for (const wire of [JSON.stringify(capturedMcp[0]), JSON.stringify(capturedLlm[0])]) {
    for (const secret of ['JeanSecret', 'PatientPrive', 'PATJ88041200', '514-555-9876', 'jeansecret@example.com', 'H2X 1Y4', 'data:image/jpeg']) {
      assert.equal(wire.includes(secret), false, `wire payload leaked ${secret}`);
    }
  }

  const sysMsg = capturedLlm[0].body.messages.find((m) => m.role === 'system').content;
  const userMsg = JSON.parse(capturedLlm[0].body.messages.find((m) => m.role === 'user').content);
  assert.match(sysMsg, /dkgKnowledgeContext/);
  assert.ok(userMsg.dkgKnowledgeContext);
  assert.equal(userMsg.dkgKnowledgeContext.matchedProtocols.length, 2);

  assert.equal(capturedLlm[0].body.reasoning_effort, 'low');
  assert.equal(result.aiMeta.reasoningEffort, 'low');
  assert.equal(result.aiMeta.reasoningReasons.includes('Multiples protocoles DKG à concilier'), false);
  assert.equal(result.template, 'soap');
  assert.ok(typeof result.soapDraft === 'string' && result.soapDraft.length > 0);
  assert.ok(typeof result.actType === 'string' && result.actType.length > 0);
  assert.ok(result.dkgCache?.queryFingerprint);
  assert.equal(result.knowledgeMeta.source, 'dkg-pharmasoins');
  assert.equal(result.knowledgeMeta.matchedProtocols.length, 2);

  const urls = result.references.map((r) => r.url);
  assert.ok(result.references.length <= 6);
  assert.equal(new Set(urls).size, urls.length, 'references must be deduplicated by URL');
  assert.equal(urls.some((u) => /evil\.invalid|unsafe\.invalid/.test(u)), false);
  assert.ok(urls.includes('https://www.inesss.qc.ca/dkg-protocol-pharyngite'));
  assert.ok(urls.includes('https://www.opq.org/dkg-analgesie-guide'));
  assert.ok(urls.some((u) => catalogUrls.has(u)), 'catalog-verified references must be preserved');

  // Forced reasoningMode: 'low' keeps effort low even when clinical complexity would escalate
  const forcedLow = await analyzeConsultation({
    ...piiInput,
    clinical: { evaluation: { meds: 'Warfarine', conditions: 'Insuffisance rénale DFGe 34' } },
  }, {
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
    userAi: { provider: 'opencode-go', apiKey: 'sk-byok-opencode-1234', reasoningMode: 'low' },
    fetchImpl: mockFetch,
  });
  assert.equal(capturedLlm[1].body.reasoning_effort, 'low');
  assert.equal(forcedLow.aiMeta.reasoningEffort, 'low');
  assert.equal(forcedLow.aiMeta.reasoningReasons.includes('Multiples protocoles DKG à concilier'), false);

  // Protocol-local fallback path also preserves knowledgeMeta, unified drafts, low routine effort, and verified DKG citations
  const localOnly = await analyzeConsultation(piiInput, {
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
    fetchImpl: mockFetch,
  });
  assert.equal(localOnly.source, 'protocol-local');
  assert.equal(localOnly.aiMeta.reasoningEffort, 'low');
  assert.equal(localOnly.aiMeta.reasoningReasons.includes('Multiples protocoles DKG à concilier'), false);
  assert.equal(localOnly.template, 'soap');
  assert.ok(typeof localOnly.soapDraft === 'string' && localOnly.soapDraft.length > 0);
  assert.ok(typeof localOnly.actType === 'string' && localOnly.actType.length > 0);
  assert.equal(localOnly.knowledgeMeta.source, 'dkg-pharmasoins');
  assert.ok(localOnly.references.some((r) => r.url === 'https://www.inesss.qc.ca/dkg-protocol-pharyngite'));
});

test('generateEvaluationDraft and generateInterventionDraft ground prompts in dkgKnowledgeContext and return knowledgeMeta', async () => {
  resetPoolState();
  const capturedMcp = [];
  const capturedLlm = [];

  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/api/clinical-search')) {
      capturedMcp.push(body);
      return new Response(JSON.stringify({
        contextGraphId: '0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins',
        matchedProtocols: [
          {
            id: 'pharyngite',
            title: 'Pharyngite aiguë (INESSS)',
            framework: 'PL 31 / INESSS',
            score: 19,
            therapeuticOptions: [{ line: '1re ligne', medicationInn: 'Pénicilline V', regimen: '500 mg BID', duration: '10 jours' }],
            followUpPlan: [{ timeframe: '48-72 h', criteria: 'Persistance fièvre', actionIfNotImproved: 'Réévaluation médicale' }],
          },
        ],
        catalogReferences: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    capturedLlm.push({ url, body });
    const sys = body.messages.find((m) => m.role === 'system').content;
    if (sys.includes('finalise la note clinique')) {
      return openCodeJson({
        actType: 'minor-ailment',
        finalizedNote: 'S — Subjectif : Mal de gorge.\nO — Objectif : Fièvre 38,5 °C.\nA — Analyse : Pharyngite.\nP — Plan d’intervention : RADT puis Pénicilline V 500 mg BID 10 j.',
        internalNotes: 'Protocole DKG pharyngite vérifié.',
        patientSummary: 'Prenez le traitement prescrit selon les directives. Consulter si fièvre persistante après 48-72 h.',
      });
    }
    return openCodeJson({
      template: 'soap',
      text: 'S — Subjectif : Mal de gorge depuis 2 jours.\nO — Objectif : Pas d’allergie.\nA — Analyse : Critères Centor.\nP — Plan d’intervention : Test rapide strep.',
      patientSummary: 'Votre pharmacien vous propose un test rapide en pharmacie.',
      actType: 'minor-ailment',
    });
  };

  const baseInput = {
    template: 'soap',
    form: {
      locale: 'fr',
      identity: {
        firstName: 'SecretEval',
        lastName: 'PatientName',
        ramq: 'SECE90010100',
        phone: '514-555-3333',
        email: 'secreteval@example.com',
      },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge intense chez SecretEval',
      },
    },
    clinical: {
      evaluation: {
        conditions: 'Aucune',
        meds: 'Acétaminophène',
        assessment: 'Exsudats amygdaliens pour SecretEval SECE90010100',
      },
      intervention: {
        summary: 'Test rapide positif, traitement initié',
      },
    },
  };

  const env = {
    OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234',
    PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test',
  };

  const evalRes = await generateEvaluationDraft(baseInput, { env, fetchImpl: mockFetch });
  assert.equal(evalRes.ok, true);
  assert.equal(evalRes.source, 'opencode-go');
  assert.equal(evalRes.knowledgeMeta.source, 'dkg-pharmasoins');
  assert.equal(evalRes.knowledgeMeta.matchedProtocols[0].id, 'pharyngite');

  const evalPayload = JSON.parse(capturedLlm[0].body.messages.find((m) => m.role === 'user').content);
  assert.ok(evalPayload.dkgKnowledgeContext);
  assert.equal(evalPayload.dkgKnowledgeContext.matchedProtocols[0].id, 'pharyngite');

  const intRes = await generateInterventionDraft(baseInput, { env, fetchImpl: mockFetch });
  assert.equal(intRes.ok, true);
  assert.equal(intRes.source, 'opencode-go');
  assert.equal(intRes.knowledgeMeta.source, 'dkg-pharmasoins');
  assert.equal(intRes.knowledgeMeta.matchedProtocols[0].id, 'pharyngite');

  const intPayload = JSON.parse(capturedLlm[1].body.messages.find((m) => m.role === 'user').content);
  assert.ok(intPayload.dkgKnowledgeContext);
  assert.equal(intPayload.dkgKnowledgeContext.matchedProtocols[0].id, 'pharyngite');

  for (const wire of [...capturedMcp.map((x) => JSON.stringify(x)), ...capturedLlm.map((x) => JSON.stringify(x))]) {
    for (const secret of ['SecretEval', 'PatientName', 'SECE90010100', '514-555-3333', 'secreteval@example.com']) {
      assert.equal(wire.includes(secret), false, `workflow assist leaked ${secret}`);
    }
  }

  // Fail-open when MCP returns HTTP 503: workflow still succeeds cleanly without knowledgeMeta
  const mcpDownRes = await generateInterventionDraft(baseInput, {
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
    fetchImpl: async () => new Response('Unavailable', { status: 503 }),
  });
  assert.equal(mcpDownRes.ok, true);
  assert.equal(mcpDownRes.source, 'protocol-local');
  assert.equal('knowledgeMeta' in mcpDownRes, false);
});

test('strict OpenRouter ZDR BYOK never falls back to non-ZDR managed or pool providers on error', async () => {
  resetPoolState();
  const urls = [];
  const res = await invokeClinicalAi({
    env: {
      OPENCODE_GO_API_KEY: 'sk-ocg-nonzdr-1234',
      GROQ_API_KEY: 'gsk-groq-nonzdr-1234',
      ZAI_API_KEY: 'zai-nonzdr-1234',
    },
    userAi: {
      provider: 'openrouter',
      apiKey: 'sk-or-byok-key-1234',
      model: 'deepseek/deepseek-r1',
      zdr: true,
    },
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async (url) => {
      urls.push(String(url));
      return new Response('No ZDR endpoints found', { status: 404 });
    },
  });
  assert.equal(urls.length, 1);
  assert.match(urls[0], /openrouter\.ai/);
  assert.equal(res.source, 'protocol-local');
  assert.equal(res.aiMeta?.byokError, 'HTTP 404');
  assert.equal(res.aiMeta?.zdrFallbackBlocked, true);
});

test('scrubClinicalPayloadForAi handles Unicode French names, phone/RAMQ variants, DOBs/addresses, and null/blank numbers', () => {
  const scrubbed = scrubClinicalPayloadForAi({
    ageYears: null,
    weightKg: '',
    heightCm: null,
    form: {
      identity: {
        firstName: 'Émilie',
        lastName: 'Côté',
        fullName: 'Émilie Jean-François Côté',
        dateOfBirth: '',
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
    },
    clinical: {
      vitals: [{ kind: 'blood-pressure', measuredOn: '2026-12-01', sbp: '', dbp: null, glucose: '' }],
      labs: [{ name: 'Créatinine de Émilie Côté', value: '82', unit: 'µmol/L', date: '2026-12-01' }],
    },
  });

  assert.equal(scrubbed.ageYears, null);
  assert.equal(scrubbed.weightKg, null);
  assert.equal(scrubbed.heightCm, null);
  assert.equal(scrubbed.intensity, null);
  assert.equal(scrubbed.vitals[0].sbp, null);
  assert.equal(scrubbed.vitals[0].dbp, null);
  assert.equal(scrubbed.vitals[0].glucose, null);

  const wire = JSON.stringify(scrubbed);
  for (const leak of ['Émilie', 'Côté', 'Jean-François', '1988-04-12', '5145550199', '514-555-0199', 'BOUC-9503-1500', 'Masson']) {
    assert.equal(wire.includes(leak), false, `scrubber leaked ${leak}`);
  }
});

test('sanitizeExtraContext forwards canonical computeDashboardMetrics keys into evaluation drafts', async () => {
  const captured = [];
  const res = await generateEvaluationDraft({
    form: { locale: 'fr', identity: { dateOfBirth: '1970-01-15', sex: 'male' }, answers: { category: 'consultation', reason: 'Suivi HTA' } },
    metrics: {
      age: 56,
      bmi: { value: 26.4 },
      egfrCkdEpi: { value: 75 },
      clcr: { value: 82 },
      frs: { score: 11 },
    },
  }, {
    env: { OPENCODE_GO_API_KEY: 'sk-ocg-key-123456' },
    fetchImpl: async (_url, init) => {
      captured.push(JSON.parse(init.body));
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ template: 'soap', text: 'Note SOAP' }) } }],
      }), { status: 200 });
    },
  });
  assert.equal(res.ok, true);
  const userPayload = JSON.parse(captured[0].messages.find((m) => m.role === 'user').content);
  assert.equal(userPayload.metrics.ageYears, 56);
  assert.equal(userPayload.metrics.bmi, 26.4);
  assert.equal(userPayload.metrics.egfr, 75);
  assert.equal(userPayload.metrics.crcl, 82);
  assert.equal(userPayload.metrics.frs10Pct, 11);
});

test('AI provider enforces body-read timeout, cumulative multi-candidate deadline, thinkingBudget=0 on testAiConnection, and skips retry on 429/timeout/auth', async () => {
  resetPoolState();
  // 1. Stalled response body aborts within timeoutMs
  const stalledBodyFetch = async (_url, init) => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    text: () => new Promise((_resolve, reject) => {
      const abort = () => reject(init?.signal?.reason || new DOMException('Timeout', 'TimeoutError'));
      if (init?.signal?.aborted) return abort();
      init?.signal?.addEventListener('abort', abort, { once: true });
    }),
  });
  const startedStall = Date.now();
  const stallRes = await invokeClinicalAi({
    env: { OPENCODE_GO_API_KEY: 'sk-ocg-stall-123456' },
    messages: [{ role: 'user', content: '{}' }],
    timeoutMs: 120,
    fetchImpl: stalledBodyFetch,
  });
  assert.equal(stallRes.data, null);
  assert.equal(stallRes.aiMeta?.lastFailureCode, 'timeout');
  assert.ok(Date.now() - startedStall < 800);

  // 2. Cumulative deadline prevents multiplying timeoutMs across candidate chain
  resetPoolState();
  let multiCalls = 0;
  const startedMulti = Date.now();
  const multiRes = await invokeClinicalAi({
    env: {
      OPENCODE_GO_API_KEY: 'sk-ocg-12345678',
      GROQ_API_KEY: 'gsk-groq-12345678',
      ZAI_API_KEY: 'zai-key-12345678',
      OPENROUTER_API_KEY: 'sk-or-12345678',
    },
    messages: [{ role: 'user', content: '{}' }],
    timeoutMs: 140,
    fetchImpl: async (_url, init) => {
      multiCalls += 1;
      await new Promise((_resolve, reject) => {
        const abort = () => reject(init?.signal?.reason || new DOMException('Timeout', 'TimeoutError'));
        if (init?.signal?.aborted) return abort();
        init?.signal?.addEventListener('abort', abort, { once: true });
      });
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(multiRes.data, null);
  assert.ok(Date.now() - startedMulti < 800);
  assert.ok(multiCalls <= 2, `expected cumulative deadline to cap retries, ran ${multiCalls}`);

  // 3. testAiConnection disables Gemini thinkingBudget and raises token ceiling >= 512
  let geminiTestBody = null;
  const gemTest = await testAiConnection({
    userAi: { provider: 'gemini', apiKey: 'AIzaTestKey1234567890', model: 'gemini-2.5-flash' },
    fetchImpl: async (_url, init) => {
      geminiTestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }), { status: 200 });
    },
  });
  assert.equal(gemTest.ok, true);
  assert.equal(geminiTestBody.generationConfig.thinkingConfig.thinkingBudget, 0);
  assert.ok(geminiTestBody.generationConfig.maxOutputTokens >= 512);

  // 4. ingestClinicalData skips second text-only pass on 429 rate-limit or 401 auth errors
  for (const status of [429, 401]) {
    resetPoolState();
    let ingestCalls = 0;
    const ingRes = await ingestClinicalData({
      text: 'TA 130/80 mmHg',
      images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='],
      imagesDeidentifiedConfirmed: true,
    }, {
      userAi: { provider: 'opencode-go', apiKey: 'sk-ocg-ingest-123456' },
      fetchImpl: async () => {
        ingestCalls += 1;
        return new Response('err', { status });
      },
    });
    assert.equal(ingRes.ok, true);
    assert.equal(ingestCalls, 1, `status ${status} should not double-invoke provider chain`);
  }
});

test('DKG RAG rejects non-public HTTPS citation URLs and preserves curation warning', async () => {
  const res = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Mal de gorge' },
    task: 'analyze',
    fetchImpl: async () => new Response(JSON.stringify({
      contextGraphId: '0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins',
      matchedProtocols: [
        {
          id: 'pharyngite',
          title: 'Pharyngite',
          citations: [
            { id: 'c-local', title: 'Loopback', authority: 'Test', url: 'https://127.0.0.1/doc' },
            { id: 'c-intranet', title: 'Local', authority: 'Test', url: 'https://intranet.local/doc' },
            { id: 'c-ok', title: 'INESSS', authority: 'INESSS', url: 'https://www.inesss.qc.ca/doc' },
          ],
        },
      ],
      catalogReferences: [],
    }), { status: 200 }),
  });
  assert.equal(res.promptBlock.curationNotice, 'automatically curated; not human verified');
  assert.match(res.knowledgeMeta.warning, /automatically curated; not human verified/);
  assert.deepEqual(res.citations.map((c) => c.url), ['https://www.inesss.qc.ca/doc']);
});

test('Wave 3A: INESSS McIsaac thresholds, age < 3 exclusion, negated follow-up short-circuit, translate aiMeta fallback, graph-ID allowlist, and pool 401/403/404 cooldown', async () => {
  // 1. Adult with 2 Centor criteria -> score 2 -> low risk / viral (RADT not indicated by default)
  const score2 = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '1995-03-15', sex: 'female' },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge',
        dynamicQa: [
          { id: 'throat_fever', question: 'Fièvre ?', answer: 'Oui' },
          { id: 'throat_cough', question: 'Toux ?', answer: 'Non' },
        ],
      },
    },
  }, { env: {} });
  assert.equal(score2.decisionRapide.triage, 'pharmacy-treatable');
  assert.equal(score2.decisionRapide.scores[0]?.score, 2);
  assert.match(score2.decisionRapide.scores[0]?.interpretation || '', /≤ 2/);

  // 2. Adult with 3 criteria -> score 3 -> RADT indicated
  const score3 = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '1995-03-15', sex: 'female' },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge',
        dynamicQa: [
          { id: 'throat_fever', question: 'Fièvre ?', answer: 'Oui' },
          { id: 'throat_cough', question: 'Toux ?', answer: 'Non' },
          { id: 'throat_exudate', question: 'Exsudat ?', answer: 'Oui' },
        ],
      },
    },
  }, { env: {} });
  assert.equal(score3.decisionRapide.triage, 'further-assessment');
  assert.equal(score3.decisionRapide.scores[0]?.score, 3);
  assert.match(score3.decisionRapide.scores[0]?.interpretation || '', /RADT/);

  // 3. Pediatric < 3 years excluded from strep pharmacy protocol (no McIsaac RADT recommendation)
  const childUnder3 = await analyzeConsultation({
    form: {
      locale: 'fr',
      identity: { dateOfBirth: '2024-06-01', sex: 'male' },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge',
        dynamicQa: [
          { id: 'throat_fever', question: 'Fièvre ?', answer: 'Oui' },
          { id: 'throat_cough', question: 'Toux ?', answer: 'Non' },
          { id: 'throat_exudate', question: 'Exsudat ?', answer: 'Oui' },
        ],
      },
    },
  }, { env: {} });
  assert.equal(childUnder3.decisionRapide.triage, 'medical-referral');
  assert.equal(childUnder3.decisionRapide.scores.length, 0);
  assert.ok(childUnder3.decisionRapide.attentionPoints.some((p) => /moins de 3 ans/i.test(p)));

  // 4. Negated follow-up short-circuits without calling remote LLM
  let fuCalls = 0;
  const negatedFu = await generateFollowUpSuggestion({
    naturalRequest: 'Aucun suivi requis pour ce dossier.',
    form: { locale: 'fr', answers: { reason: 'Pharyngite' } },
  }, {
    env: { OPENCODE_GO_API_KEY: 'sk-ocg-must-not-run' },
    fetchImpl: async () => {
      fuCalls += 1;
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(fuCalls, 0);
  assert.equal(negatedFu.recommended, false);
  assert.deepEqual(negatedFu.items, []);

  // 5. translateClinicalSummary preserves aiMeta / byokError when remote BYOK fails
  const trFallback = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'en',
    motif: 'Douleur dorsale atypique non repertoriée',
  }, {
    userAi: { provider: 'openrouter', apiKey: 'sk-or-v1-testkey123456', zdr: true },
    fetchImpl: async () => new Response('unauthorized', { status: 401 }),
  });
  assert.equal(trFallback.aiMeta?.byokError, 'HTTP 401');
  assert.equal(trFallback.aiMeta?.zdrFallbackBlocked, true);

  // 6. dkg-rag falls back to DEFAULT_PHARMASOINS_DKG_GRAPH_ID when env graph ID violates allowlist
  const badGraphRes = await fetchClinicalKnowledgeContext({
    env: {
      PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test',
      PHARMASOINS_DKG_GRAPH_ID: 'https://evil.example/graph',
    },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Mal de gorge' },
    task: 'analyze',
    fetchImpl: async () => new Response(JSON.stringify({
      matchedProtocols: [{ id: 'pl67-pharyngite-streptocoque', title: 'Pharyngite', citations: [] }],
      catalogReferences: [],
    }), { status: 200 }),
  });
  assert.equal(badGraphRes.knowledgeMeta.graphId, DEFAULT_PHARMASOINS_DKG_GRAPH_ID);

  // 7. invokeClinicalAi places failing free-pool candidate on cooldown after HTTP 404/401/403
  for (const status of [404, 401, 403]) {
    resetPoolState();
    let groqHits = 0;
    const poolEnv = {
      AI_ROUTING_MODE: 'pool-first',
      GROQ_API_KEY: 'gsk-pool-test-123456',
      OPENCODE_GO_API_KEY: 'sk-managed-test-123456',
    };
    const mockFetch = async (url) => {
      if (String(url).includes('groq')) {
        groqHits += 1;
        return new Response('err', { status });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 });
    };
    await invokeClinicalAi({ env: poolEnv, messages: [{ role: 'user', content: '{}' }], fetchImpl: mockFetch });
    await invokeClinicalAi({ env: poolEnv, messages: [{ role: 'user', content: '{}' }], fetchImpl: mockFetch });
    assert.equal(groqHits, 1, `pool status ${status} should cool down after first failure`);
  }
  resetPoolState();
});

test('UX & speed: disableThinking for fast tasks, bundled techGuidance, merged followUpSuggestion, and Vietnamese negative cleanup', async () => {
  const capturedBodies = [];
  const fastFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    capturedBodies.push(body);
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            needsCollection: false,
            summary: 'Validation dossier',
            suggestedVitals: [],
            suggestedLabs: [],
            rationale: 'Motif courant.',
            template: 'soap',
            actType: 'minor-ailment',
            text: 'S — Subjectif : Voyage\nO — Objectif : RAS\nA — Analyse : Prévention\nP — Plan d’intervention : Conseils',
            finalizedNote: 'S — Subjectif : Voyage\nO — Objectif : RAS\nA — Analyse : Prévention\nP — Plan d’intervention : Conseils',
            internalNotes: 'Note interne',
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
          }),
        },
      }],
    }), { status: 200 });
  };

  // 1. generateTechGuidance sends low-temperature fast params
  const guidance = await generateTechGuidance(
    { locale: 'fr', category: 'voyage', form: { answers: { reason: 'Santé voyage Vietnam' } } },
    { env: { OPENCODE_GO_API_KEY: 'sk-ocg-fast' }, fetchImpl: fastFetch },
  );
  assert.equal(guidance.ok, true);
  assert.equal(capturedBodies[0].temperature, 0.1);
  assert.equal(capturedBodies[0].reasoning_effort, 'low');

  // 2. analyzeConsultation bundles techGuidance + keeps planRapide
  const analyzed = await analyzeConsultation({
    locale: 'fr',
    category: 'voyage',
    allergies: 'Không có',
    form: { locale: 'fr', answers: { reason: 'Santé voyage Vietnam' } },
  });
  assert.equal(analyzed.ok, true);
  assert.ok(analyzed.techGuidance?.ok, 'analyzeConsultation bundles techGuidance');
  assert.ok(Array.isArray(analyzed.planRapide), 'analyzeConsultation preserves planRapide');
  assert.equal(
    analyzed.decisionRapide.attentionPoints.some((pt) => /Không/i.test(pt)),
    false,
    'Vietnamese negative allergy must not appear as reported allergy',
  );

  // 3. generateEvaluationDraft and generateInterventionDraft emit merged followUpSuggestion
  const evalDraft = await generateEvaluationDraft(
    { locale: 'fr', category: 'voyage', form: { answers: { reason: 'Santé voyage' } } },
    { env: { OPENCODE_GO_API_KEY: 'sk-ocg-fast' }, fetchImpl: fastFetch },
  );
  assert.equal(evalDraft.followUpSuggestion?.recommended, true);
  assert.equal(evalDraft.followUpSuggestion?.firstDueInDays, 10);
  assert.equal(evalDraft.followUpSuggestion?.items?.length, 1);

  const interDraft = await generateInterventionDraft(
    { locale: 'fr', category: 'voyage', form: { answers: { reason: 'Santé voyage' } } },
    { env: { OPENCODE_GO_API_KEY: 'sk-ocg-fast' }, fetchImpl: fastFetch },
  );
  assert.equal(interDraft.followUpSuggestion?.recommended, true);
  assert.equal(interDraft.followUpSuggestion?.note, 'Vérifier tolérance pré-départ.');

  // 4. translateClinicalSummary deterministically normalizes Vietnamese negative intolerances -> Aucune
  const viTr = await translateClinicalSummary({
    sourceLocale: 'vi',
    targetLocale: 'fr',
    motif: 'Tư vấn du lịch Việt Nam',
    clinicalTexts: {
      allergies: 'Không có dị ứng',
      intolerances: 'Không',
    },
  });
  assert.equal(viTr.clinicalTexts.allergies, 'Aucune');
  assert.equal(viTr.clinicalTexts.intolerances, 'Aucune');
});

test('analyzeConsultation Option A reuses cachedDkgContext + previousAnalysis on low effort and escalates on risk deltas', async () => {
  resetPoolState();
  clearDkgRagCache();
  const capturedMcp = [];
  const capturedLlm = [];

  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/api/clinical-search')) {
      capturedMcp.push(body);
      return new Response(JSON.stringify({
        contextGraphId: '0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins',
        matchedProtocols: [
          {
            id: 'pharyngite',
            title: 'Pharyngite aiguë (INESSS)',
            framework: 'PL 31 / INESSS',
            score: 21,
            citations: [
              {
                id: 'dkg-pharyngite-opt',
                title: 'Protocole Pharyngite INESSS',
                authority: 'INESSS',
                url: 'https://www.inesss.qc.ca/dkg-opt-pharyngite',
              },
            ],
          },
        ],
        catalogReferences: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    capturedLlm.push(body);
    return openCodeJson({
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
      identity: {
        firstName: 'SecretInc',
        lastName: 'TestPatient',
        ramq: 'SECI88010100',
      },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge depuis 2 jours chez SecretInc',
      },
    },
    clinical: {
      evaluation: { meds: 'Acétaminophène' },
    },
  };
  const env = {
    OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234',
    PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test',
  };

  const initial = await analyzeConsultation(baseCase, { env, fetchImpl: mockFetch });
  assert.equal(initial.ok, true);
  assert.equal(capturedMcp.length, 1);
  assert.equal(capturedLlm[0].reasoning_effort, 'low');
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
  assert.equal(capturedLlm[1].reasoning_effort, 'low', 'non-risk incremental update must stay on low effort');
  assert.equal(nonRiskUpdate.aiMeta.reasoningEffort, 'low');
  assert.ok(typeof nonRiskUpdate.soapDraft === 'string' && nonRiskUpdate.soapDraft.includes('Note manuelle conservée'));
  assert.ok(nonRiskUpdate.followUpSuggestion?.recommended);

  const wireIncremental = JSON.stringify(capturedLlm[1]);
  for (const secret of ['SecretInc', 'TestPatient', 'SECI88010100']) {
    assert.equal(wireIncremental.includes(secret), false, `incremental payload leaked ${secret}`);
  }
  const incUserMsg = JSON.parse(capturedLlm[1].messages.find((m) => m.role === 'user').content);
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
  assert.equal(capturedLlm[2].reasoning_effort, 'high', 'high-risk clinical delta must escalate reasoning to high');
  assert.equal(riskDeltaUpdate.aiMeta.reasoningEffort, 'high');
});

test('generateInterventionDraft reuses cachedDkgContext and runs at low effort with existingNote', async () => {
  resetPoolState();
  clearDkgRagCache();
  const capturedMcp = [];
  const capturedLlm = [];

  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/api/clinical-search')) {
      capturedMcp.push(body);
      return new Response(JSON.stringify({
        contextGraphId: '0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins',
        matchedProtocols: [
          { id: 'pharyngite', title: 'Pharyngite aiguë', framework: 'INESSS', score: 18 },
        ],
        catalogReferences: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    capturedLlm.push(body);
    return openCodeJson({
      actType: 'minor-ailment',
      finalizedNote: 'S — Mal de gorge.\nO — RADT +.\nA — Pharyngite.\nP — Pénicilline V.',
      internalNotes: 'Cohérent avec DKG.',
      patientSummary: 'Terminez le traitement complet et consultez au besoin après 48-72 h.',
    });
  };

  const baseCase = {
    form: {
      locale: 'fr',
      answers: { category: 'consultation', reason: 'Mal de gorge aigu' },
    },
    clinical: { evaluation: { meds: 'Acétaminophène' } },
  };
  const env = {
    OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234',
    PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test',
  };

  const analyzed = await analyzeConsultation(baseCase, { env, fetchImpl: mockFetch });
  assert.equal(capturedMcp.length, 1);

  const polished = await generateInterventionDraft({
    ...baseCase,
    existingNote: 'Brouillon de résumé patient à polir pour la sortie.',
    evalNotes: 'S — Mal de gorge. O — Afébrile. A — Pharyngite probable. P — Test rapide.',
    previousAnalysis: {
      triage: analyzed.decisionRapide?.triage,
      headline: analyzed.decisionRapide?.headline,
      rationale: analyzed.decisionRapide?.rationale,
    },
    cachedDkgContext: analyzed.dkgCache,
  }, { env, fetchImpl: mockFetch });

  assert.equal(polished.ok, true);
  assert.equal(capturedMcp.length, 1, 'generateInterventionDraft must reuse cachedDkgContext when fingerprint matches');
  assert.equal(capturedLlm[1].reasoning_effort, 'low', 'existing intervention draft polish must run on low effort');
  assert.ok(polished.patientSummary);
});

test('Spanish nouveau-dossier and new-prescription consultation flow translates into French Subjectif and emits file-ready SOAP', async () => {
  resetPoolState();
  clearDkgRagCache();
  const capturedPrompts = [];

  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    capturedPrompts.push(body);
    const sys = body.messages.find((m) => m.role === 'system')?.content || '';
    if (sys.includes('medical translator')) {
      return openCodeJson({
        motif: 'Ouverture de nouveau dossier pour nouvelle ordonnance d’amoxicilline',
        dynamicQa: [
          {
            index: 0,
            question: 'Quels médicaments prenez-vous chaque jour ?',
            answer: 'Metformine 500 mg deux fois par jour',
          },
        ],
        clinicalTexts: {
          allergies: 'Aucune allergie connue',
          medsChangedDetails: 'Nouvelle ordonnance d’amoxicilline 500 mg trois fois par jour',
          otcNaturalDetails: 'Acétaminophène au besoin pour fièvre',
        },
      });
    }
    if (sys.includes('pharmacien clinicien au Québec')) {
      return openCodeJson({
        template: 'soap',
        text: [
          'S — Subjectif :',
          'Ouverture de nouveau dossier pharmaceutique et nouvelle ordonnance d’amoxicilline. Collecte patient : Metformine 500 mg BID.',
          'O — Objectif :',
          'Aucune allergie connue · Médication actuelle : Metformine 500 mg BID.',
          'A — Analyse :',
          'Ouverture de dossier et validation sécuritaire de la nouvelle ordonnance d’amoxicilline au DSQ.',
          'P — Plan d’intervention :',
          '- Créer le dossier et valider la nouvelle ordonnance.',
        ].join('\n'),
        patientSummary: 'Votre nouveau dossier et votre nouvelle ordonnance ont été vérifiés.',
        actType: 'consultation',
      });
    }
    return openCodeJson({
      patientSummary: 'Votre nouveau dossier pharmaceutique et votre nouvelle ordonnance ont été vérifiés.',
      decisionRapide: {
        triage: 'pharmacy-treatable',
        headline: 'Ouverture de dossier et nouvelle ordonnance',
        rationale: 'Validation globale du dossier et vérification sécuritaire de la nouvelle ordonnance.',
        attentionPoints: ['Confirmer les allergies au DSQ'],
      },
      planRapide: [{ id: 'p1', category: 'Validation', label: 'Vérifier DSQ et interactions', detail: 'Amoxicilline + metformine' }],
      explainer: { factsUsed: ['Nouveau dossier', 'Nouvelle ordonnance'], reasoningSteps: ['Validation DSQ'], missingInfo: [] },
      soapDraft: [
        'S — Subjectif :',
        'Ouverture de dossier pour nouvelle ordonnance d’amoxicilline ; prend metformine 500 mg BID.',
        'O — Objectif :',
        'Allergies : aucune connue.',
        'A — Analyse :',
        'Validation globale du nouveau dossier et vérification de l’ordonnance au DSQ.',
        'P — Plan d’intervention :',
        '- Créer le dossier, remettre l’ordonnance et conseiller le patient (811/911).',
      ].join('\n'),
      actType: 'consultation',
    });
  };

  const env = { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' };

  // a. translateClinicalSummary translates medsChangedDetails & otcNaturalDetails with motif & dynamicQa
  const translated = await translateClinicalSummary({
    sourceLocale: 'es',
    targetLocale: 'fr',
    motif: 'Nuevo expediente para nueva receta de amoxicilina',
    dynamicQa: [
      { id: 'nd_meds_current', question: '¿Qué medicamentos toma cada día?', answer: 'Metformina 500 mg dos veces al día' },
    ],
    clinicalTexts: {
      allergies: 'Ninguna alergia conocida',
      medsChangedDetails: 'Nueva receta de amoxicilina 500 mg cada 8 horas',
      otcNaturalDetails: 'Paracetamol si fiebre',
    },
  }, { env, fetchImpl: mockFetch });
  assert.equal(translated.translated, true);
  assert.equal(translated.clinicalTexts.medsChangedDetails, 'Nouvelle ordonnance d’amoxicilline 500 mg trois fois par jour');
  assert.equal(translated.clinicalTexts.otcNaturalDetails, 'Acétaminophène au besoin pour fièvre');
  assert.match(translated.motif, /nouveau dossier|nouvelle ordonnance/i);

  // b. Patient selected category 'consultation' by mistake for a Spanish new file + new prescription
  const mistakenConsultationCase = {
    locale: 'fr',
    category: 'consultation',
    motif: 'Nuevo expediente para nueva receta de amoxicilina',
    allergies: 'Aucune allergie connue',
    form: {
      locale: 'fr',
      answers: {
        category: 'consultation',
        reason: 'Nuevo expediente para nueva receta de amoxicilina',
        medsChangedDetails: translated.clinicalTexts.medsChangedDetails,
        otcNaturalDetails: translated.clinicalTexts.otcNaturalDetails,
        dynamicQa: translated.dynamicQa,
      },
    },
  };

  const analyzed = await analyzeConsultation(mistakenConsultationCase, { env, fetchImpl: mockFetch });
  assert.equal(analyzed.ok, true);
  assert.equal(analyzed.template, 'soap');
  for (const heading of ['S — Subjectif :', 'O — Objectif :', 'A — Analyse :', 'P — Plan d’intervention :']) {
    assert.ok(analyzed.soapDraft.includes(heading), `analyzed.soapDraft must include ${heading}`);
  }
  const analyzeSys = capturedPrompts[1].messages.find((m) => m.role === 'system').content;
  assert.match(analyzeSys, /traduis-les TOUJOURS fidèlement en français/i);
  assert.match(analyzeSys, /nouveau dossier et\/ou nouvelle ordonnance/i);

  const offlineAnalyzed = await analyzeConsultation({
    locale: 'fr',
    category: 'consultation',
    motif: 'Ouverture de dossier pour nouvelle ordonnance amoxicilline',
    form: {
      locale: 'fr',
      answers: {
        category: 'consultation',
        reason: 'Ouverture de dossier pour nouvelle ordonnance amoxicilline',
      },
    },
  });
  assert.equal(offlineAnalyzed.source, 'protocol-local');
  for (const heading of ['S — Subjectif :', 'O — Objectif :', 'A — Analyse :', 'P — Plan d’intervention :']) {
    assert.ok(offlineAnalyzed.soapDraft.includes(heading), `offline SOAP must include ${heading}`);
  }
  assert.match(offlineAnalyzed.soapDraft, /nouveau dossier|nouvelle ordonnance/i);

  // c. generateEvaluationDraft emits French-translation & new-file SOAP guidance
  const evalDraft = await generateEvaluationDraft(mistakenConsultationCase, { env, fetchImpl: mockFetch });
  assert.equal(evalDraft.ok, true);
  const evalSys = capturedPrompts[2].messages.find((m) => m.role === 'system').content;
  assert.match(evalSys, /traduis-les TOUJOURS fidèlement en français/i);
  assert.match(evalSys, /Contexte nouveau dossier \/ nouvelle ordonnance/i);

  // d. site/tableau.js keeps translated overlays across template, zero-PII payload, keys, and eval button
  const tableauJs = await fs.readFile(new URL('../site/tableau.js', import.meta.url), 'utf8');
  assert.match(tableauJs, /function buildEvaluationTemplate\([\s\S]*?caseTranslationCache\.get/);
  assert.match(tableauJs, /medsChangedDetails[\s\S]*otcNaturalDetails/);
  assert.match(tableauJs, /const overlay = k === 'reason' \? \(tr\?\.motif \|\| v\) : \(trTexts\[k\] \|\| v\);/);
  assert.match(tableauJs, /\$\('eval-ai-generate-btn'\)\?\.addEventListener\('click'[\s\S]*?await ensureCaseTranslation\(/);
});

test('OpenCode Go disables thinking on low/fast calls, lifts max_tokens on high, rescues length truncation, and avoids invalid-json cooldown', async () => {
  resetPoolState();
  const calls = [];
  const env = { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' };

  // 1. low effort sends thinking.type === 'disabled' and reasoning_effort === 'low'
  await invokeClinicalAi({
    env,
    reasoningEffort: 'low',
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async (_url, init) => {
      calls.push(JSON.parse(init.body));
      return openCodeJson({ ok: true });
    },
  });
  assert.equal(calls[0].reasoning_effort, 'low');
  assert.deepEqual(calls[0].thinking, { type: 'disabled' });

  // 2. high effort raises max_tokens >= 8192 and omits thinking.disabled
  await invokeClinicalAi({
    env,
    reasoningEffort: 'high',
    maxTokens: 3200,
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async (_url, init) => {
      calls.push(JSON.parse(init.body));
      return openCodeJson({ ok: true });
    },
  });
  assert.equal(calls[1].reasoning_effort, 'high');
  assert.equal(calls[1].thinking, undefined);
  assert.ok(calls[1].max_tokens >= 8192);

  // 3. high effort hitting finish_reason: 'length' / invalid JSON retries once fast on same candidate & skips cooldown
  let seq = 0;
  const rescueRes = await invokeClinicalAi({
    env,
    reasoningEffort: 'high',
    reasoningReasons: ['Âge >= 75 ans'],
    maxTokens: 3600,
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async (_url, init) => {
      seq += 1;
      const body = JSON.parse(init.body);
      calls.push(body);
      if (seq === 1) {
        return new Response(JSON.stringify({
          choices: [{ finish_reason: 'length', message: { content: '{"truncated":' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return openCodeJson({ rescued: true });
    },
  });
  assert.equal(seq, 2);
  assert.equal(rescueRes.source, 'opencode-go');
  assert.deepEqual(rescueRes.data, { rescued: true });
  assert.equal(rescueRes.aiMeta.reasoningEffort, 'low');
  assert.equal(rescueRes.aiMeta.reasoningDowngraded, true);
  assert.deepEqual(calls[3].thinking, { type: 'disabled' });

  // 4. synthetic 502 invalid-json on exhausted low call does not cool down managed opencode-go for the next request
  await invokeClinicalAi({
    env,
    reasoningEffort: 'low',
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'length', message: { content: '{bad-json' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  const nextCall = await invokeClinicalAi({
    env,
    reasoningEffort: 'low',
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async () => openCodeJson({ stillActive: true }),
  });
  assert.equal(nextCall.source, 'opencode-go');
  assert.deepEqual(nextCall.data, { stillActive: true });
});

test('computeClinicalReasoningEffort ignores generic Règle 10/41 overlap for uncomplicated acute cough while keeping real complexity high', () => {
  const simpleCough = computeClinicalReasoningEffort({
    task: 'analyze',
    scrubbed: { ageYears: 60, motif: 'Toux depuis 3 jours, intensité 7/10', allergies: 'Aucune' },
    aqppCandidates: [
      { code: '10', rule: 'Règle 10', category: 'opinion', defaultStatus: 'potentially-claimable' },
      { code: '30', rule: 'Règle 30', category: 'minor-ailment', defaultStatus: 'potentially-claimable' },
    ],
  });
  assert.equal(simpleCough.effort, 'low');
  assert.equal(simpleCough.reasons.includes('Multiples cadres cliniques à concilier'), false);

  const overlappingSpecific = computeClinicalReasoningEffort({
    task: 'analyze',
    scrubbed: { ageYears: 60, motif: 'Condition mineure et suivi chronique' },
    aqppCandidates: [
      { code: '30', rule: 'Règle 30', category: 'minor-ailment', defaultStatus: 'potentially-claimable' },
      { code: '32', rule: 'Règle 32', category: 'chronic-care', defaultStatus: 'potentially-claimable' },
    ],
  });
  assert.equal(overlappingSpecific.effort, 'high');
  assert.ok(overlappingSpecific.reasons.includes('Multiples cadres cliniques à concilier'));
});

test('Vietnamese diacritic-free "Bi ho" propagates patientLocale, reconstructs diacritics across questions/translation/analyze/assist, and expands cough DKG RAG', async () => {
  resetPoolState();
  clearDkgRagCache();

  assert.equal(detectConsultationTopic('Bi ho', 'consultation', 'vi'), 'respiratory');
  assert.equal(detectConsultationTopic('đau họng', 'consultation', 'vi'), 'pharyngitis');

  const scrubbedVi = scrubClinicalPayloadForAi({
    locale: 'fr',
    patientLocale: 'vi',
    form: {
      locale: 'vi',
      identity: { firstName: 'NamSecret', lastName: 'PhamPrive', ramq: 'PHAN65010100', sex: 'male', dateOfBirth: '1966-01-01', allergies: 'Aucune' },
      answers: { category: 'consultation', reason: 'Bi ho' },
    },
  });
  assert.equal(scrubbedVi.locale, 'fr');
  assert.equal(scrubbedVi.patientLocale, 'vi');
  assert.equal(scrubbedVi.patientLanguage, 'Vietnamese');

  const capturedMcp = [];
  const capturedLlm = [];
  const env = {
    OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234',
    PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test',
  };

  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith('/api/clinical-search')) {
      capturedMcp.push(body);
      return new Response(JSON.stringify({
        contextGraphId: '0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins',
        matchedProtocols: [{ id: 'toux-aigue', title: 'Toux aiguë', framework: 'OPQ / PL67', score: 22 }],
        matchedBillingActs: [{ id: 'regle-30', title: 'Règle 30', feeAmountCad: 20, legalInstrument: 'RGAM' }],
        catalogReferences: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    capturedLlm.push(body);
    const sys = body.messages.find((m) => m.role === 'system')?.content || '';
    if (sys.includes('preparing targeted intake questions')) {
      return openCodeJson({
        topicLabel: 'Ho',
        questions: [
          { id: 'gen_redflag', group: 'red_flags', type: 'yesno', label: 'Bạn có khó thở hay đau ngực không?', redFlagIf: 'yes' },
          { id: 'gen_onset', group: 'clinical', type: 'text', label: 'Bạn bị ho từ khi nào?' },
          { id: 'gen_quality', group: 'clinical', type: 'text', label: 'Ho khan hay ho có đờm?' },
        ],
      });
    }
    if (sys.includes('medical translator')) {
      return openCodeJson({
        motif: 'Toux',
        dynamicQa: [{ index: 0, question: 'Depuis quand toussez-vous ?', answer: '3 jours' }],
        clinicalTexts: {},
      });
    }
    if (sys.includes('technicien / ATP')) {
      return openCodeJson({
        needsCollection: true,
        summary: 'Prendre température et vérifier SpO2/essoufflement.',
        suggestedVitals: ['Température (°C)'],
        suggestedLabs: [],
        rationale: 'Toux depuis 3 jours chez adulte de 60 ans.',
      });
    }
    if (sys.includes('pharmacien du Québec à l’étape Intervention') || sys.includes('ébauche concise, structurée et modifiable')) {
      const baseNote = {
        template: 'soap',
        text: 'S — Subjectif :\nToux depuis 3 jours sans amélioration avec sirop MVL.\nO — Objectif :\n60 ans · H · Aucune allergie.\nA — Analyse :\nToux aiguë sans drapeau rouge.\nP — Plan d’intervention :\nHydratation, miel/dextrométhorphane si compatible au DSQ, reconsulter si aggravation ou > 3 semaines.',
        finalizedNote: 'S — Subjectif :\nToux depuis 3 jours.\nO — Objectif :\n60 ans · H.\nA — Analyse :\nToux aiguë sans drapeau rouge.\nP — Plan d’intervention :\nConseils MVL + signes d’alarme.',
        internalNotes: 'Vérifier DSQ/IECA.',
        patientSummary: 'Hydratez-vous bien et reconsultez si fièvre, essoufflement ou toux persistante.',
        actType: 'otc-recommendation',
      };
      return openCodeJson(baseNote);
    }
    return openCodeJson({
      patientSummary: 'Hydratez-vous bien et reconsultez si fièvre, essoufflement ou toux > 3 semaines.',
      decisionRapide: {
        triage: 'pharmacy-treatable',
        headline: 'Toux aiguë sans drapeau rouge',
        rationale: 'Évaluation clinique en pharmacie après vérification DSQ.',
        attentionPoints: ['Exclure prise d’IECA'],
      },
      planRapide: [{ id: 'p1', category: 'Conseil', label: 'Mesures non pharm. et sirop adapté', detail: 'Hydratation / DXM' }],
      explainer: { factsUsed: ['Toux 7/10 x 3 j'], reasoningSteps: ['Origine virale probable'], missingInfo: [] },
      soapDraft: [
        'S — Subjectif :',
        'Patient de 60 ans consultant pour toux depuis 3 jours (intensité 7/10), échec sirop MVL, aucun drapeau rouge.',
        'O — Objectif :',
        'Aucune allergie connue.',
        'A — Analyse :',
        'Toux aiguë probable d’origine virale sans critère d’alarme ; vérifier IECA/DSQ et admissibilité Règle 30.',
        'P — Plan d’intervention :',
        '- Hydratation et miel ; option dextrométhorphane si compatible au DSQ ; consulter si fièvre, dyspnée ou durée > 3 semaines.',
      ].join('\n'),
      actType: 'otc-recommendation',
    });
  };

  // a. generateAdaptiveQuestions disables thinking & includes diacritic-free instruction
  const qRes = await generateAdaptiveQuestions({ locale: 'vi', category: 'consultation', motif: 'Bi ho' }, { env, fetchImpl: mockFetch });
  assert.equal(qRes.ok, true);
  assert.deepEqual(capturedLlm[0].thinking, { type: 'disabled' });
  assert.match(capturedLlm[0].messages[0].content, /"Bi ho" = "bị ho"/);

  // b. translateClinicalSummary sends sourceLanguage + diacritic-free Vietnamese reconstruction rule
  const trRes = await translateClinicalSummary({
    sourceLocale: 'vi',
    targetLocale: 'fr',
    motif: 'Bi ho',
    dynamicQa: [{ id: 'gen_onset', question: 'Bạn bị ho từ khi nào?', answer: '3 ngay' }],
    clinicalTexts: { allergies: 'Khong' },
  }, { env, fetchImpl: mockFetch });
  assert.equal(trRes.translated, true);
  assert.equal(trRes.motif, 'Toux');
  assert.match(capturedLlm[1].messages[0].content, /Vietnamese.*sourceLocale: "vi"/);
  assert.match(capturedLlm[1].messages[0].content, /"bi ho" = "bị ho"/);
  assert.equal(JSON.parse(capturedLlm[1].messages[1].content).sourceLanguage, 'Vietnamese');

  // c. DKG RAG expands toux / bi ho synonyms
  const ragRes = await fetchClinicalKnowledgeContext({
    env,
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Bi ho toux sirop bronchite' },
    fetchImpl: mockFetch,
  });
  assert.ok(ragRes?.knowledgeMeta);
  assert.match(capturedMcp[0].query, /dextromethorphane|bronchite/i);

  // d. analyzeConsultation, generateTechGuidance, generateEvaluationDraft & generateInterventionDraft preserve patientLocale='vi'
  const casePayload = {
    locale: 'fr',
    patientLocale: 'vi',
    sourceLocale: 'vi',
    category: 'consultation',
    motif: 'Toux',
    ageYears: 60,
    sex: 'male',
    allergies: 'Aucune allergie',
    form: { locale: 'vi', answers: { category: 'consultation', reason: 'Toux' } },
  };
  const analyzed = await analyzeConsultation(casePayload, { env, fetchImpl: mockFetch });
  assert.equal(analyzed.source, 'opencode-go');
  assert.equal(analyzed.aiMeta.reasoningEffort, 'low');
  assert.ok(analyzed.knowledgeMeta?.matchedProtocols?.length);
  const analyzeReq = capturedLlm[2];
  assert.match(analyzeReq.messages[0].content, /Patient source language context: .*Vietnamese \(vi\)/);
  assert.equal(JSON.parse(analyzeReq.messages[1].content).clinicalFacts.patientLocale, 'vi');

  await generateTechGuidance(casePayload, { env, fetchImpl: mockFetch });
  assert.match(capturedLlm[3].messages[0].content, /Vietnamese \(vi\)/);

  await generateEvaluationDraft(casePayload, { env, fetchImpl: mockFetch });
  assert.match(capturedLlm[4].messages[0].content, /Vietnamese \(vi\)/);

  await generateInterventionDraft(casePayload, { env, fetchImpl: mockFetch });
  assert.match(capturedLlm[5].messages[0].content, /Vietnamese \(vi\)/);

  const combinedLlm = JSON.stringify(capturedLlm);
  assert.doesNotMatch(combinedLlm, /NamSecret|PhamPrive|PHAN65010100/);
});

test('translateClinicalSummary synthesizes concise SOAP-S subjectiveSummary for fr->fr and vi ("Bi ho")->fr without repeating Non or leaking PII', async () => {
  resetPoolState();

  // 1. Same-language fr -> fr deterministic local fallback
  const frLocal = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'fr',
    identity: {
      firstName: 'ClaireSecret',
      lastName: 'TremblayPrive',
      ramq: 'TREC90010100',
      phone: '514-555-0199',
    },
    motif: 'Mal de gorge intense pour ClaireSecret TREC90010100',
    clinicalTexts: {
      onset: 'depuis 2 jours',
      tried: 'Acétaminophène',
      allergies: 'Aucune',
    },
    dynamicQa: [
      { id: 'throat_breath', group: 'red_flags', isRedFlag: true, question: 'Difficulté à respirer ?', answer: 'Non' },
      { id: 'throat_neck', group: 'red_flags', isRedFlag: true, question: 'Raideur de la nuque ?', answer: 'Non' },
      { id: 'throat_cough', group: 'clinical', isRedFlag: false, question: 'Toux ?', answer: 'Non' },
      { id: 'throat_fever', group: 'clinical', isRedFlag: false, question: 'Fièvre ≥ 38,0 °C ?', answer: 'Oui' },
      { id: 'throat_exudate', group: 'clinical', isRedFlag: false, question: 'Plaques blanches sur les amygdales ?', answer: 'Oui' },
    ],
  });
  assert.equal(frLocal.ok, true);
  assert.equal(frLocal.translated, false);
  assert.equal(frLocal.source, 'protocol-local');
  assert.match(frLocal.subjectiveSummary, /Mal de gorge intense/);
  assert.match(frLocal.subjectiveSummary, /depuis 2 jours/);
  assert.match(frLocal.subjectiveSummary, /Fièvre/);
  assert.match(frLocal.subjectiveSummary, /Acétaminophène/);
  assert.match(frLocal.subjectiveSummary, /Aucun symptôme d’alarme/i);
  assert.doesNotMatch(frLocal.subjectiveSummary, /\bNon\b/);
  assert.doesNotMatch(frLocal.subjectiveSummary, /ClaireSecret|TremblayPrive|TREC90010100|514-555-0199/);

  // 2. Same-language fr -> fr with mocked LLM
  const frCaptured = [];
  const frLive = await translateClinicalSummary({
    sourceLocale: 'fr',
    targetLocale: 'fr',
    motif: 'Douleur pharyngée',
    dynamicQa: [{ id: 'throat_breath', group: 'red_flags', isRedFlag: true, question: 'Dyspnée ?', answer: 'Non' }],
  }, {
    env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' },
    fetchImpl: async (_url, init) => {
      frCaptured.push(JSON.parse(init.body));
      return openCodeJson({
        subjectiveSummary: 'Consultation pour douleur pharyngée aiguë. Aucun symptôme d’alarme signalé au questionnaire.',
      });
    },
  });
  assert.equal(frLive.ok, true);
  assert.equal(frLive.translated, false);
  assert.equal(frLive.source, 'opencode-go');
  assert.equal(frCaptured[0].reasoning_effort, 'low');
  assert.deepEqual(frCaptured[0].thinking, { type: 'disabled' });
  assert.match(frLive.subjectiveSummary, /douleur pharyngée/);

  // 3. Cross-language Vietnamese diacritic-free "Bi ho" -> fr (AI returns translated fields + omits subjectiveSummary so deterministic SOAP-S fallback kicks in cleanly)
  const viCaptured = [];
  const viTranslated = await translateClinicalSummary({
    sourceLocale: 'vi',
    targetLocale: 'fr',
    identity: { firstName: 'MinhSecret', lastName: 'PhamPrive', ramq: 'PHAM85010100' },
    motif: 'Bi ho pour MinhSecret PHAM85010100',
    clinicalTexts: { allergies: 'Không có dị ứng', tried: 'thuoc ho' },
    dynamicQa: [
      { id: 'resp_dyspnea', group: 'red_flags', isRedFlag: true, question: 'Bạn có khó thở không?', answer: 'Không' },
      { id: 'resp_fever', group: 'clinical', isRedFlag: false, question: 'Bạn có sốt không?', answer: 'Không' },
      { id: 'resp_duration', group: 'context', isRedFlag: false, question: 'Bạn bị ho từ khi nào?', answer: '3 ngay' },
    ],
  }, {
    env: { OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234' },
    fetchImpl: async (_url, init) => {
      viCaptured.push(JSON.parse(init.body));
      return openCodeJson({
        motif: 'Toux',
        dynamicQa: [
          { index: 0, question: 'Essoufflement au repos ?', answer: 'Non' },
          { index: 1, question: 'Fièvre depuis plus de 48 heures ?', answer: 'Non' },
          { index: 2, question: 'Depuis combien de jours toussez-vous ?', answer: '3 jours' },
        ],
        clinicalTexts: { tried: 'Sirop contre la toux' },
      });
    },
  });
  assert.equal(viTranslated.ok, true);
  assert.equal(viTranslated.translated, true);
  assert.equal(viTranslated.source, 'opencode-go');
  assert.equal(viTranslated.motif, 'Toux');
  assert.match(viTranslated.subjectiveSummary, /Consultation pour Toux/i);
  assert.match(viTranslated.subjectiveSummary, /3 jours/);
  assert.match(viTranslated.subjectiveSummary, /Sirop contre la toux/);
  assert.match(viTranslated.subjectiveSummary, /aucune allergie connue/i);
  assert.match(viTranslated.subjectiveSummary, /Aucun symptôme d’alarme/i);
  assert.doesNotMatch(viTranslated.subjectiveSummary, /\bNon\b|\bKhông\b/);
  const viJoined = JSON.stringify({ wire: viCaptured, out: viTranslated });
  assert.doesNotMatch(viJoined, /MinhSecret|PhamPrive|PHAM85010100/);

  // 4. /api/ai/translate endpoint forwards includeSubjectiveSummary and returns subjectiveSummary
  const httpDefault = await translateOnRequest({
    request: new Request('https://pharmasoins.ca/api/ai/translate', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceLocale: 'fr',
        targetLocale: 'fr',
        motif: 'Toux sèche depuis 3 jours',
        dynamicQa: [{ id: 'resp_dyspnea', group: 'red_flags', isRedFlag: true, question: 'Essoufflement ?', answer: 'Non' }],
      }),
    }),
    env: {},
  });
  assert.equal(httpDefault.status, 200);
  const httpDefaultBody = await httpDefault.json();
  assert.equal(httpDefaultBody.ok, true);
  assert.equal(httpDefaultBody.translated, false);
  assert.match(httpDefaultBody.subjectiveSummary, /Toux sèche/);
  assert.doesNotMatch(httpDefaultBody.subjectiveSummary, /\bNon\b/);

  const httpOptOut = await translateOnRequest({
    request: new Request('https://pharmasoins.ca/api/ai/translate', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceLocale: 'fr',
        targetLocale: 'fr',
        includeSubjectiveSummary: false,
        motif: 'Toux sèche depuis 3 jours',
      }),
    }),
    env: {},
  });
  assert.equal(httpOptOut.status, 200);
  const httpOptOutBody = await httpOptOut.json();
  assert.equal(httpOptOutBody.source, 'noop');
  assert.equal(httpOptOutBody.subjectiveSummary, '');
});

test('analyzeConsultation integrates subjectiveSummary + Tech notes, supports requestedTemplate soapier, and emits zero Pharmasoins MCP / DKG clinique in user-facing output', async () => {
  resetPoolState();
  clearDkgRagCache();

  const soapierHeaders = [
    'S — Subjectif :',
    'O — Objectif :',
    'A — Analyse :',
    'P — Plan d’intervention :',
    'I — Intervention :',
    'E — Évaluation :',
    'R — Révision / Suivi :',
  ];

  const baseInput = {
    requestedTemplate: 'soapier',
    subjectiveSummary: 'Consultation pour toux sèche depuis 4 jours chez SecretPatient TREP80010100. Aucun symptôme d’alarme signalé.',
    notes: ['TA 134/82 mmHg prise assise', 'DFGe 58 mL/min au DSQ', 'Poids 78 kg pour SecretPatient'],
    form: {
      locale: 'fr',
      identity: {
        firstName: 'SecretPatient',
        lastName: 'ConfidNom',
        ramq: 'TREP80010100',
        dateOfBirth: '1978-05-12',
        phone: '514-555-8888',
        sex: 'female',
        allergies: 'Aucune',
      },
      answers: {
        category: 'consultation',
        reason: 'Toux sèche persistante',
      },
    },
  };

  // 1. Offline deterministic SOAPIER + extraction from Tech notes
  const offline = await analyzeConsultation(baseInput);
  assert.equal(offline.ok, true);
  assert.equal(offline.source, 'protocol-local');
  assert.equal(offline.template, 'soapier');
  for (const h of soapierHeaders) {
    assert.ok(offline.soapDraft.includes(h), `offline soapDraft missing SOAPIER header: ${h}`);
  }
  assert.match(offline.soapDraft, /toux sèche depuis 4 jours/i);
  assert.match(offline.soapDraft, /TA 134\/82 mmHg prise assise/);
  assert.ok(offline.extractedVitals.some((v) => v.kind === 'blood-pressure' && v.sbp === 134 && v.dbp === 82));
  assert.ok(offline.extractedLabs.some((l) => l.key === 'dfge' && l.value === '58'));
  assert.equal(offline.extractedBiometrics.weightKg, 78);
  assert.ok(offline.claimability && typeof offline.claimability.rule === 'string');
  assert.ok(typeof offline.patientSummary === 'string' && offline.patientSummary.length > 20);
  assert.ok(offline.followUpSuggestion && typeof offline.followUpSuggestion.note === 'string');

  const offlineUserText = JSON.stringify({
    subjectiveSummary: offline.subjectiveSummary,
    decisionRapide: offline.decisionRapide,
    claimability: offline.claimability,
    soapDraft: offline.soapDraft,
    patientSummary: offline.patientSummary,
    explainer: offline.explainer,
    followUpSuggestion: offline.followUpSuggestion,
  });
  assert.doesNotMatch(offlineUserText, /SecretPatient|ConfidNom|TREP80010100|514-555-8888/);
  assert.doesNotMatch(offlineUserText, /Pharmasoins MCP|DKG clinique/i);

  // 2. Live mocked OpenCode Go + silent MCP DKG RAG: strips any leaked "Pharmasoins MCP" / "DKG clinique" from user-facing output
  const capturedMcp = [];
  const capturedLlm = [];
  const env = {
    OPENCODE_GO_API_KEY: 'sk-test-opencode-key-1234',
    PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test',
  };
  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith('/api/clinical-search')) {
      capturedMcp.push(body);
      return new Response(JSON.stringify({
        contextGraphId: '0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins',
        matchedProtocols: [{ id: 'toux-aigue', title: 'Toux aiguë', framework: 'OPQ', score: 22 }],
        matchedBillingActs: [{ id: 'regle-30', title: 'Règle 30', feeAmountCad: 20, legalInstrument: 'RGAM' }],
        catalogReferences: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    capturedLlm.push(body);
    return openCodeJson({
      patientSummary: 'Hydratez-vous bien selon Pharmasoins MCP et reconsultez si fièvre.',
      decisionRapide: {
        triage: 'pharmacy-treatable',
        headline: 'Toux sèche évaluée (DKG clinique)',
        rationale: 'Selon Pharmasoins MCP et DKG clinique, prise en charge sécuritaire en pharmacie.',
        attentionPoints: ['Vérifier DFGe 58 mL/min via Pharmasoins MCP'],
      },
      claimability: {
        status: 'potentially-claimable',
        rule: 'Règle 30',
        title: 'Condition courante — DKG clinique',
        rationale: 'Critères vérifiés selon Pharmasoins MCP.',
        conditionsToVerify: ['Confirmer absence de drapeau rouge'],
      },
      planRapide: [{ id: 'p1', category: 'Conseil', label: 'Hydratation et miel', detail: 'Option MVL sûre' }],
      explainer: {
        factsUsed: ['Toux sèche 4 j', 'TA 134/82 mmHg'],
        reasoningSteps: ['Analyse silencieuse via Pharmasoins MCP et DKG clinique'],
        missingInfo: [],
      },
      actType: 'otc-recommendation',
      soapDraft: [
        'S — Subjectif :',
        'Toux sèche depuis 4 jours, sans signal d’alarme.',
        'O — Objectif :',
        'TA 134/82 mmHg · DFGe 58 mL/min · Poids 78 kg.',
        'A — Analyse :',
        'Selon Pharmasoins MCP, toux aiguë compatible avec mesures de confort ; DFGe 58 pris en compte.',
        'P — Plan d’intervention :',
        'Hydratation, miel, pastilles ; éviter AINS/décongestionnants.',
        'I — Intervention :',
        'Conseils remis au patient et vérification DSQ complétée.',
        'E — Évaluation :',
        'Compréhension des consignes confirmée d’après DKG clinique.',
        'R — Révision / Suivi :',
        'Suivi à 72 h si persistance ou fièvre ; 811/911 si dyspnée.',
      ].join('\n'),
      followUpSuggestion: {
        recommended: true,
        actType: 'suivi-clinique',
        firstDueInDays: 3,
        intervalDays: 3,
        plannedCount: 1,
        note: 'Suivi clinique à 72 h selon DKG clinique.',
        rationale: 'Vérifier évolution selon Pharmasoins MCP.',
      },
    });
  };

  const live = await analyzeConsultation(baseInput, { env, fetchImpl: mockFetch });
  assert.equal(live.ok, true);
  assert.equal(live.source, 'opencode-go');
  assert.equal(live.template, 'soapier');
  assert.equal(capturedMcp.length, 1);
  assert.equal(capturedLlm.length, 1);
  assert.ok(live.knowledgeMeta?.matchedProtocols?.length, 'silent MCP/DKG RAG still populates knowledgeMeta');

  const llmSys = capturedLlm[0].messages.find((m) => m.role === 'system').content;
  const llmUser = JSON.parse(capturedLlm[0].messages.find((m) => m.role === 'user').content);
  assert.equal(llmUser.requestedTemplate, 'soapier');
  assert.match(llmUser.subjectiveSummary, /toux sèche depuis 4 jours/i);
  assert.deepEqual(llmUser.notes, ['TA 134/82 mmHg prise assise', 'DFGe 58 mL/min au DSQ', 'Poids 78 kg pour [masqué]']);
  assert.ok(llmUser.dkgKnowledgeContext);
  assert.match(llmSys, /soapier/);
  assert.match(llmSys, /I — Intervention :/);

  for (const h of soapierHeaders) {
    assert.ok(live.soapDraft.includes(h), `live soapDraft missing SOAPIER header: ${h}`);
  }
  assert.equal(live.claimability.rule, 'Règle 30');
  assert.equal(live.followUpSuggestion.recommended, true);

  const liveUserFacing = JSON.stringify({
    decisionRapide: live.decisionRapide,
    claimability: live.claimability,
    soapDraft: live.soapDraft,
    patientSummary: live.patientSummary,
    explainer: live.explainer,
    followUpSuggestion: live.followUpSuggestion,
  });
  assert.doesNotMatch(liveUserFacing, /Pharmasoins MCP|DKG clinique/i);
  assert.doesNotMatch(JSON.stringify({ capturedMcp, capturedLlm, live }), /SecretPatient|ConfidNom|TREP80010100|514-555-8888/);

  // 3. All evaluation templates (soap, soapier, plan-de-soins, dap, condition-mineure, ajustement) produce clean structured output
  for (const tpl of ['soap', 'soapier', 'plan-de-soins', 'dap', 'condition-mineure', 'ajustement']) {
    const evalOut = await generateEvaluationDraft({ ...baseInput, template: tpl });
    assert.equal(evalOut.ok, true, tpl);
    assert.equal(evalOut.template, tpl, tpl);
    assert.ok(evalOut.text.length > 40, tpl);
    assert.doesNotMatch(evalOut.text, /SecretPatient|TREP80010100|Pharmasoins MCP|DKG clinique/i);
    if (tpl === 'soapier') {
      for (const h of soapierHeaders) {
        assert.ok(evalOut.text.includes(h), `generateEvaluationDraft soapier missing ${h}`);
      }
    }
  }
});
