import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { clearVertexTokenCacheForTests } from '../clinical/shared/vertex-auth.mjs';

import {
  AQPP_DECISION_TREES,
  COVERAGE_REGIMES,
  LISTE_6_2_4_1_EXCLUSIONS,
  PL67_BILLING_PRINCIPLES,
  PL67_DECISION_TREES,
  REGLE_30_NAMED_OTC_EXCEPTIONS,
  REGLE_31_NAMED_OTC_EXCEPTIONS,
  REGLE_32_TARGETED_CHRONIC_FIELDS,
  buildCompactDecisionTreeGuidance,
  evaluateChronic383210Tree,
  evaluateRegle30Tree,
  evaluateRegle31Tree,
  evaluateRegle38CessationTree,
  matchAqppClaimabilityRules,
} from '../clinical/shared/aqpp-claimability-data.mjs';
import {
  analyzeConsultation,
  generateDocumentationDraft,
  generateEvaluationDraft,
  generateFollowUpSuggestion,
  getPublicAiStatus,
} from '../clinical/shared/ai-clinical.mjs';
import {
  DEFAULT_PHARMASOINS_DKG_GRAPH_ID,
  clearMcpTransportCache,
  fetchClinicalKnowledgeContext,
} from '../clinical/shared/dkg-rag.mjs';
import {
  clearPharmasoinsGraphCache,
  getDecisionTree,
  listDecisionTrees,
  searchClinicalKnowledge,
} from '../pharmasoins-graph.mjs';
import {
  PHARMASOINS_GRAPH_ID_DEFAULT,
  pharmasoinsGraphId,
} from '../scripts/dkg.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { privateKey: TEST_VERTEX_PRIVATE_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

function vertexTestEnv(extra = {}) {
  return {
    VERTEX_PROJECT_ID: 'pharmasoins-pl67-test',
    VERTEX_REGION: 'northamerica-northeast1',
    GCP_CLIENT_EMAIL: 'vertex@pharmasoins-pl67-test.iam.gserviceaccount.com',
    GCP_PRIVATE_KEY: TEST_VERTEX_PRIVATE_KEY,
    ...extra,
  };
}

function vertexJsonResponse(payload) {
  return Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
  });
}

function walkFiles(dirPath) {
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(full, ...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

test('les référentiels PL 67 / RAMQ ont les comptes exacts et sont gelés en profondeur', () => {
  assert.equal(LISTE_6_2_4_1_EXCLUSIONS.length, 11);
  assert.equal(REGLE_30_NAMED_OTC_EXCEPTIONS.length, 17);
  assert.equal(REGLE_31_NAMED_OTC_EXCEPTIONS.length, 4);
  assert.equal(REGLE_32_TARGETED_CHRONIC_FIELDS.length, 11);
  assert.equal(REGLE_32_TARGETED_CHRONIC_FIELDS.filter((f) => f.isNewPl67).length, 3);
  assert.deepEqual(
    Object.keys(PL67_DECISION_TREES).sort(),
    ['chronique-38-32-10', 'regle-30', 'regle-31', 'regle-38-cessation'],
  );
  assert.equal(AQPP_DECISION_TREES, PL67_DECISION_TREES);

  assert.equal(Object.isFrozen(PL67_DECISION_TREES), true);
  assert.equal(Object.isFrozen(PL67_DECISION_TREES['regle-30'].nodes), true);
  assert.equal(Object.isFrozen(LISTE_6_2_4_1_EXCLUSIONS), true);
  assert.equal(Object.isFrozen(LISTE_6_2_4_1_EXCLUSIONS[0]), true);
  assert.equal(Object.isFrozen(REGLE_30_NAMED_OTC_EXCEPTIONS), true);
  assert.equal(Object.isFrozen(REGLE_31_NAMED_OTC_EXCEPTIONS), true);
  assert.equal(Object.isFrozen(REGLE_32_TARGETED_CHRONIC_FIELDS), true);
  assert.equal(Object.isFrozen(COVERAGE_REGIMES), true);
  assert.equal(Object.isFrozen(PL67_BILLING_PRINCIPLES), true);
});

test('evaluateRegle30Tree couvre les 9 cas pratiques et les branches incomplètes', () => {
  // Cas 1 — Pharyngite (Annexe I)
  const cas1 = evaluateRegle30Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: false,
    schedule1Evaluation: true,
  });
  assert.equal(cas1.status, 'potentially-claimable');
  assert.equal(cas1.outcomeCode, 'admissible_r30');
  assert.equal(cas1.coverageRegime, 'couverture-universelle');
  assert.equal(cas1.payableWithoutPrescription, true);

  // Cas 2 — Impétigo (MVL approprié, non nommé)
  const cas2 = evaluateRegle30Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: true,
    namedInRegle30: false,
  });
  assert.equal(cas2.status, 'non-claimable');
  assert.equal(cas2.outcomeCode, 'non_admissible');
  assert.equal(cas2.zeroTariffIfNonBillable, true);

  // Cas 3 — Oxyurose + allergie pamoate de pyrantel (mébendazole Annexe I)
  const cas3 = evaluateRegle30Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: false,
    schedule1Evaluation: true,
  });
  assert.equal(cas3.status, 'potentially-claimable');

  // Cas 4 — Vaginite à levure (exception nommée)
  const cas4 = evaluateRegle30Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: true,
    conditionId: 'vaginite-levure',
  });
  assert.equal(cas4.status, 'potentially-claimable');
  assert.equal(cas4.matchedException, 'Vaginite à levure');

  // Cas 5 — Douleur neuropathique post-zostérienne 3 mois post-zona
  const cas5 = evaluateRegle30Tree({ goodProfessional: false });
  assert.equal(cas5.status, 'non-claimable');

  // Cas 6 — Sinusite bactérienne > 10 jours (amoxicilline Annexe I)
  const cas6 = evaluateRegle30Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: false,
    schedule1Evaluation: true,
  });
  assert.equal(cas6.status, 'potentially-claimable');

  // Cas 6.1 — Douleur associée à la sinusite (naproxène 500 mg MVL)
  const cas61 = evaluateRegle30Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: true,
    namedInRegle30: false,
  });
  assert.equal(cas61.status, 'non-claimable');

  // Cas 7 — Verrue (acide salicylique topique non nommé)
  const cas7 = evaluateRegle30Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: true,
    namedInRegle30: false,
  });
  assert.equal(cas7.status, 'non-claimable');

  // Cas 8 — Eczéma / dermatite atopique (exception nommée)
  const cas8 = evaluateRegle30Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: true,
    conditionId: 'dermatite-atopique',
  });
  assert.equal(cas8.status, 'potentially-claimable');

  // Exclusion article 6.2.4.1 & évaluation hors annexe I & faits incomplets
  const excl = evaluateRegle30Tree({ goodProfessional: true, exclusionId: 'docusate' });
  assert.equal(excl.status, 'non-claimable');
  assert.match(excl.rationale, /6\.2\.4\.1/);

  const notSched1 = evaluateRegle30Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: false,
    schedule1Evaluation: false,
  });
  assert.equal(notSched1.status, 'non-claimable');

  const incomplete = evaluateRegle30Tree({ goodProfessional: true, excluded6241: false });
  assert.equal(incomplete.status, 'verify-criteria');
  assert.ok(incomplete.nextQuestions.length >= 1);
});

test('evaluateRegle31Tree couvre les 5 cas pratiques, l’exclusion vaccination vers Règle 42 et l’article 6.2.4.1', () => {
  // Cas 1 — Cessation tabagique (exception nommée)
  const cas1 = evaluateRegle31Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: true,
    conditionId: 'cessation-tabagique',
    isVaccination: false,
  });
  assert.equal(cas1.status, 'potentially-claimable');
  assert.match(cas1.conditionsToVerify[0], /année/i);

  // Cas 2 — Contraception orale d'urgence (lévonorgestrel = Annexe I au Québec)
  const cas2 = evaluateRegle31Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: false,
    schedule1Evaluation: true,
    isVaccination: false,
  });
  assert.equal(cas2.status, 'potentially-claimable');

  // Cas 3 — Prévention CV (statine chez diabétique à risque CV avec bilan normal)
  const cas3 = evaluateRegle31Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: false,
    schedule1Evaluation: true,
    isVaccination: false,
  });
  assert.equal(cas3.status, 'potentially-claimable');

  // Cas 4 — PrEP VIH
  const cas4 = evaluateRegle31Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: false,
    schedule1Evaluation: true,
    isVaccination: false,
  });
  assert.equal(cas4.status, 'potentially-claimable');

  // Cas 5 — Mal des transports
  const cas5 = evaluateRegle31Tree({ isMotionSickness: true });
  assert.equal(cas5.status, 'non-claimable');
  assert.equal(cas5.outcomeCode, 'non_admissible_mal_des_transports');

  // Vaccination exclue -> Règle 42
  const vacc = evaluateRegle31Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: false,
    schedule1Evaluation: true,
    isVaccination: true,
  });
  assert.equal(vacc.status, 'non-claimable');
  assert.equal(vacc.redirectRule, 'Règle 42');
  assert.equal(vacc.outcomeCode, 'non_admissible_vaccination_voir_r42');

  // Hors exception en MVL + incomplete
  const nonNamed = evaluateRegle31Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: true,
    namedInRegle31: false,
  });
  assert.equal(nonNamed.status, 'non-claimable');

  const incomplete = evaluateRegle31Tree({
    goodProfessional: true,
    excluded6241: false,
    otcAppropriate: false,
    schedule1Evaluation: true,
  });
  assert.equal(incomplete.status, 'verify-criteria');
  assert.ok(incomplete.nextQuestions.some((q) => /vaccination/i.test(q)));
});

test('evaluateChronic383210Tree gère les 2 voies, les retours Voie A, la concomitance et les 3 nouveaux champs R32', () => {
  // Nouveau champ TAG + acceptation PEC + ajustement dose R38 concomitant
  const tagConcomitant = evaluateChronic383210Tree({
    diagnosedChronic: true,
    chronicFieldId: 'trouble-anxiete-generalise',
    targetReached: false,
    patientAcceptsPec: true,
    interventionNeeded: true,
    actionType: 'modification',
  });
  assert.equal(tagConcomitant.status, 'potentially-claimable');
  assert.equal(tagConcomitant.pecEligible, true);
  assert.deepEqual(tagConcomitant.applicableRules, ['Règle 38', 'Règle 32']);
  assert.equal(tagConcomitant.coverageByRule['Règle 38'], 'rgam');
  assert.equal(tagConcomitant.coverageByRule['Règle 32'], 'couverture-universelle');
  assert.equal(tagConcomitant.combinableRules.length, 1);

  // Nouveau champ Insuffisance cardiaque avec suivi en clinique spécialisée d'IC -> exclu R32, remonte Voie A
  const hfClinic = evaluateChronic383210Tree({
    diagnosedChronic: true,
    chronicFieldId: 'insuffisance-cardiaque-coronarienne',
    followedBySpecializedHfClinic: true,
    targetReached: false,
    patientAcceptsPec: true,
    interventionNeeded: true,
    actionType: 'opinion',
    opinionForRgamInitiation: true,
  });
  assert.equal(hfClinic.pecEligible, false);
  assert.equal(hfClinic.fallbackToTrackA, true);
  assert.deepEqual(hfClinic.applicableRules, ['Règle 10']);
  assert.equal(hfClinic.coverageByRule['Règle 10'], 'assurance-medicaments');

  // IC SANS clinique spécialisée + cible non atteinte + consentement + R10 concomitante
  const hfEligible = evaluateChronic383210Tree({
    diagnosedChronic: true,
    chronicFieldId: 'insuffisance-cardiaque-coronarienne',
    followedBySpecializedHfClinic: false,
    targetReached: false,
    patientAcceptsPec: true,
    interventionNeeded: true,
    actionType: 'opinion',
    opinionForRgamInitiation: true,
  });
  assert.equal(hfEligible.pecEligible, true);
  assert.deepEqual(hfEligible.applicableRules, ['Règle 10', 'Règle 32']);

  // Cible atteinte -> remonte en Voie A ; refus PEC -> remonte en Voie A
  const targetReached = evaluateChronic383210Tree({
    diagnosedChronic: true,
    chronicFieldId: 'trouble-depressif-majeur',
    targetReached: true,
    interventionNeeded: true,
    actionType: 'prescription',
    excluded6241: false,
  });
  assert.equal(targetReached.pecEligible, false);
  assert.equal(targetReached.fallbackToTrackA, true);
  assert.deepEqual(targetReached.applicableRules, ['Règle 38']);
  assert.equal(targetReached.coverageByRule['Règle 38'], 'couverture-universelle');

  const refusedPec = evaluateChronic383210Tree({
    diagnosedChronic: true,
    chronicFieldId: 'diabete',
    targetReached: false,
    patientAcceptsPec: false,
    interventionNeeded: true,
    actionType: 'prescription',
    excluded6241: false,
  });
  assert.equal(refusedPec.pecEligible, false);
  assert.equal(refusedPec.fallbackToTrackA, true);
  assert.deepEqual(refusedPec.applicableRules, ['Règle 38']);

  // Modification non payable (répartition dose quotidienne / forme / voie / reprise après suspension)
  const nonPayableMod = evaluateChronic383210Tree({
    diagnosedChronic: true,
    inR32List: false,
    interventionNeeded: true,
    actionType: 'modification',
    nonPayableModificationType: true,
  });
  assert.equal(nonPayableMod.status, 'non-claimable');
  assert.deepEqual(nonPayableMod.applicableRules, []);

  // Prescription chronique visée à l'article 6.2.4.1 -> non admissible
  const exclChron = evaluateChronic383210Tree({
    diagnosedChronic: true,
    inR32List: false,
    interventionNeeded: true,
    actionType: 'prescription',
    excluded6241: true,
  });
  assert.equal(exclChron.status, 'non-claimable');
});

test('evaluateRegle38CessationTree couvre toutes les portes dont les exceptions 7 j / 90 j et le cas sémaglutide + sitagliptine', () => {
  // 1. Cessé par un autre professionnel
  const otherProf = evaluateRegle38CessationTree({ pharmacistInitiative: false });
  assert.equal(otherProf.status, 'non-claimable');

  // 2. Tenue de dossier hors exceptions
  const plainFileMaint = evaluateRegle38CessationTree({
    pharmacistInitiative: true,
    activeAlreadyStarted: false,
    unservedAntibioticNegTestWithin7d: false,
    unservedControlledSubstanceWithin90d: false,
  });
  assert.equal(plainFileMaint.status, 'non-claimable');

  // 3. Exception 1 : antibiotique jamais servi sur test négatif ≤ 7 jours
  const abxException = evaluateRegle38CessationTree({
    pharmacistInitiative: true,
    activeAlreadyStarted: false,
    unservedAntibioticNegTestWithin7d: true,
  });
  assert.equal(abxException.status, 'potentially-claimable');
  assert.equal(abxException.outcomeCode, 'admissible_r38_cessation');

  // 4. Exception 2 : substance désignée jamais servie ≤ 90 jours
  const csException = evaluateRegle38CessationTree({
    pharmacistInitiative: true,
    activeAlreadyStarted: false,
    unservedControlledSubstanceWithin90d: true,
  });
  assert.equal(csException.status, 'potentially-claimable');

  // 5. Actif sans justification clinique
  const noJustif = evaluateRegle38CessationTree({
    pharmacistInitiative: true,
    activeAlreadyStarted: true,
    clinicalJustification: false,
  });
  assert.equal(noJustif.status, 'non-claimable');

  // 6. Cas pratique sémaglutide prescrit (R38) + cessation sitagliptine -> non admissible
  const sitagliptinCase = evaluateRegle38CessationTree({
    pharmacistInitiative: true,
    activeAlreadyStarted: true,
    clinicalJustification: true,
    followsBillableActR30R31R37R38: true,
  });
  assert.equal(sitagliptinCase.status, 'non-claimable');
  assert.equal(sitagliptinCase.outcomeCode, 'non_admissible');

  // 7. Cessation autonome d'un traitement actif justifiée et hors acte R30/31/37/38
  const standalone = evaluateRegle38CessationTree({
    pharmacistInitiative: true,
    activeAlreadyStarted: true,
    clinicalJustification: true,
    followsBillableActR30R31R37R38: false,
  });
  assert.equal(standalone.status, 'potentially-claimable');
});

test('matchAqppClaimabilityRules et buildCompactDecisionTreeGuidance intègrent les cas PL 67 sans PII ni dates ISO', () => {
  const isoDateRe = /\b\d{4}-\d{2}-\d{2}\b/;
  const compact = buildCompactDecisionTreeGuidance(['Règle 30', 'Règle 32', 'regle-38-cessation']);
  assert.equal(compact.length, 2);
  assert.equal(isoDateRe.test(JSON.stringify(compact)), false);

  // Cessation concomitante à une prescription de sémaglutide -> Règle 38 orientée vers arbre cessation
  const cessMatch = matchAqppClaimabilityRules({
    motif: 'Diabète type 2 : prescrire sémaglutide et cessation de sitagliptine',
    category: 'consultation',
  }, 'diabetes');
  assert.equal(cessMatch[0].rule, 'Règle 38');
  assert.equal(cessMatch[0].decisionTreeId, 'regle-38-cessation');
  assert.match(cessMatch[0].matchReason, /Règles 30, 31, 37 ou 38/i);
  assert.equal(isoDateRe.test(JSON.stringify(cessMatch)), false);

  // Clinique spécialisée d'insuffisance cardiaque -> Règle 32 non-claimable et Règle 38 en tête
  const hfMatches = matchAqppClaimabilityRules({
    motif: 'Insuffisance cardiaque suivie en clinique spécialisée d’insuffisance cardiaque, ajustement de dose',
    category: 'consultation',
  });
  const r32 = hfMatches.find((m) => m.rule === 'Règle 32');
  assert.equal(hfMatches[0].rule, 'Règle 38');
  assert.equal(r32?.defaultStatus, 'non-claimable');

  // Sémaglutide pour diabète ne doit PAS être bloqué par la détection « perte de poids »
  const dmSema = matchAqppClaimabilityRules({
    motif: 'Diabète de type 2, HbA1c non à cible, ajout de sémaglutide et perte de poids souhaitée',
    category: 'consultation',
  }, 'diabetes');
  assert.notEqual(dmSema[0].defaultStatus, 'non-claimable');

  // Perte de poids isolée sans diabète -> Liste 6.2.4.1 non-claimable
  const weightLoss = matchAqppClaimabilityRules({
    motif: 'Prescription pour perte de poids uniquement',
    category: 'consultation',
  });
  assert.equal(weightLoss[0].defaultStatus, 'non-claimable');
  assert.match(weightLoss[0].matchReason, /6\.2\.4\.1/);

  // Voyage + Q&A vaccins déjà reçus ne doit PAS exclure la chimioprophylaxie Règle 31 vers Règle 42
  const voyageConsult = matchAqppClaimabilityRules({
    motif: 'Prophylaxie paludisme et diarrhée du voyageur pour séjour au Mexique',
    category: 'voyage',
    dynamicQa: [
      { id: 'voy_vaccines', question: 'Vaccins déjà reçus ?', answer: 'Oui' },
      { id: 'voy_immuno', question: 'Vaccin vivant récent ?', answer: 'Non' },
    ],
  }, 'voyage');
  assert.equal(voyageConsult[0].rule, 'Règle 31');
  assert.notEqual(voyageConsult[0].rule, 'Règle 42');

  // Nausées de grossesse ayant essayé Gravol ne doit PAS être rejetée comme mal des transports
  const nvpWithGravol = matchAqppClaimabilityRules({
    motif: 'Nausées et vomissements de grossesse depuis 4 jours',
    category: 'consultation',
    tried: 'Gravol (dimenhydrinate) sans soulagement',
  });
  assert.notEqual(nvpWithGravol[0].defaultStatus, 'non-claimable');

  // RGO avec question « perte de poids involontaire ? » répondue « Non » ne déclenche PAS Liste 6.2.4.1
  const gerdNegatedWeightLoss = matchAqppClaimabilityRules({
    motif: 'Reflux gastro-œsophagien et brûlures d’estomac',
    category: 'consultation',
    dynamicQa: [{ id: 'rf_weight_loss', question: 'Avez-vous eu une perte de poids involontaire ?', answer: 'Non' }],
  });
  assert.notEqual(gerdNegatedWeightLoss[0].defaultStatus, 'non-claimable');

  // Médicaments au profil (docusate, tadalafil) lors d'une pharyngite ne doivent PAS exclure la pharyngite (Règle 30)
  const strepWithBackgroundMeds = matchAqppClaimabilityRules({
    motif: 'Mal de gorge intense et fièvre',
    category: 'consultation',
    meds: ['Docusate sodique 100 mg', 'Tadalafil 5 mg DIE (HBP)'],
  }, 'pharyngitis');
  assert.equal(strepWithBackgroundMeds[0].rule, 'Règle 30');
});

test('analyzeConsultation, generateEvaluationDraft et generateDocumentationDraft transmettent pl67DecisionTrees/Guidance sans PII', async () => {
  clearVertexTokenCacheForTests();
  const capturedBodies = [];
  const mockFetch = async (url, init) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'ya29.pl67-test', expires_in: 3600 });
    }
    const body = JSON.parse(init.body);
    capturedBodies.push(body);
    const sys = body.systemInstruction?.parts?.[0]?.text ?? '';
    if (sys.includes('note clinique finale')) {
      return vertexJsonResponse({ finalNote: 'NOTE FINALE' });
    }
    if (sys.includes('ébauche concise')) {
      return vertexJsonResponse({
        template: 'soap',
        text: 'S — Subjectif : Pharyngite.\nO — Objectif : Fièvre.\nA — Analyse : Strep possible.\nP — Plan d’intervention : RADT.',
        patientSummary: 'Votre pharmacien évaluera votre gorge.',
        actType: 'minor-ailment',
      });
    }
    return vertexJsonResponse({
      patientSummary: 'Pharyngite à évaluer',
      decisionRapide: {
        triage: 'further-assessment',
        headline: 'Test streptocoque indiqué',
        rationale: 'Évaluation annexe I Règle 30.',
        attentionPoints: [],
      },
      claimability: {
        status: 'potentially-claimable',
        rule: 'Règle 30',
        title: 'Condition courante',
        rationale: 'Médicament annexe I évalué.',
        conditionsToVerify: ['Collecte de données suffisante'],
      },
      planRapide: [{ id: 'p1', category: 'Test', label: 'RADT', detail: 'PUC hors PEC' }],
      explainer: { factsUsed: ['Fièvre'], reasoningSteps: ['Règle 30'], missingInfo: [] },
      references: [],
    });
  };

  const piiInput = {
    template: 'soap',
    form: {
      locale: 'fr',
      identity: {
        firstName: 'JeanSecret',
        lastName: 'Confidentiel',
        ramq: 'CONJ90010100',
        phone: '514-555-0199',
        email: 'jean.secret@example.com',
      },
      answers: {
        category: 'consultation',
        reason: 'Mal de gorge et fièvre pour JeanSecret CONJ90010100',
      },
    },
  };
  const env = vertexTestEnv();

  try {
    const analysis = await analyzeConsultation(piiInput, { env, fetchImpl: mockFetch });
    assert.equal(analysis.claimability.rule, 'Règle 30');
    assert.equal(analysis.claimability.coverageRegime, 'couverture-universelle');
    assert.equal(analysis.claimability.decisionTreeId, 'regle-30');

    const analyzeUser = JSON.parse(capturedBodies[0].contents[0].parts[0].text);
    assert.ok(Array.isArray(analyzeUser.pl67DecisionTrees) && analyzeUser.pl67DecisionTrees.length >= 1);
    assert.equal(analyzeUser.pl67DecisionTrees[0].id, 'regle-30');
    assert.equal(analyzeUser.pl67DecisionTrees[0].namedExceptions17.length, 17);
    assert.equal(analyzeUser.aqppDecisionTrees, undefined);

    await generateEvaluationDraft(piiInput, { env, fetchImpl: mockFetch });
    const evalUser = JSON.parse(capturedBodies[1].contents[0].parts[0].text);
    assert.equal(evalUser.pl67DecisionGuidance.decisionTreeId, 'regle-30');
    assert.equal(evalUser.pl67DecisionGuidance.coverageRegime, 'couverture-universelle');

    await generateDocumentationDraft(piiInput, { env, fetchImpl: mockFetch });
    const docUser = JSON.parse(capturedBodies[2].contents[0].parts[0].text);
    assert.equal(docUser.pl67DecisionGuidance.decisionTreeId, 'regle-30');

    for (const body of capturedBodies) {
      const wire = JSON.stringify(body);
      for (const secret of ['JeanSecret', 'Confidentiel', 'CONJ90010100', '514-555-0199', 'jean.secret@example.com']) {
        assert.equal(wire.includes(secret), false, `wire leaked ${secret}`);
      }
    }
  } finally {
    clearVertexTokenCacheForTests();
  }
});

test('evaluateChronic383210Tree keeps omitted exclusions unverified and honors HF clinic exclusion without chronicFieldId', () => {
  const rxUnknownExcl = evaluateChronic383210Tree({
    diagnosedChronic: true,
    interventionNeeded: true,
    actionType: 'prescription',
  });
  assert.equal(rxUnknownExcl.status, 'verify-criteria');
  assert.deepEqual(rxUnknownExcl.applicableRules, []);
  assert.ok(rxUnknownExcl.nextQuestions.some((q) => /6\.2\.4\.1/.test(q)));

  const opinionUnknownInit = evaluateChronic383210Tree({
    diagnosedChronic: true,
    interventionNeeded: true,
    actionType: 'opinion',
  });
  assert.equal(opinionUnknownInit.status, 'verify-criteria');
  assert.deepEqual(opinionUnknownInit.applicableRules, []);
  assert.ok(opinionUnknownInit.nextQuestions.some((q) => /RGAM/i.test(q)));

  const hfWithoutField = evaluateChronic383210Tree({
    diagnosedChronic: true,
    inR32List: true,
    followedBySpecializedHfClinic: true,
    targetReached: false,
    patientAcceptsPec: true,
    interventionNeeded: false,
  });
  assert.equal(hfWithoutField.pecEligible, false);
  assert.equal(hfWithoutField.status, 'non-claimable');
  assert.deepEqual(hfWithoutField.applicableRules, []);
});

test('docs/ ne contient aucune mention ni aucun nom de fichier AQPP (cadre Loi 67)', () => {
  const docsDir = path.join(REPO_ROOT, 'docs');
  const entries = walkFiles(docsDir);
  assert.ok(entries.length > 0);
  for (const entryPath of entries) {
    assert.equal(
      /aqpp/i.test(path.basename(entryPath)),
      false,
      `Nom de fichier AQPP interdit dans docs/: ${path.relative(REPO_ROOT, entryPath)}`,
    );
    if (fs.statSync(entryPath).isFile()) {
      const content = fs.readFileSync(entryPath, 'utf8');
      assert.equal(
        /\baqpp\b|aqpp/i.test(content),
        false,
        `Mention AQPP interdite dans ${path.relative(REPO_ROOT, entryPath)}`,
      );
    }
  }
});

test('pharmasoinsGraphId et fetchClinicalKnowledgeContext normalisent pharmasoins vers le graphe canonique 0x6c6ad145... en lecture seule', async () => {
  assert.equal(PHARMASOINS_GRAPH_ID_DEFAULT, '0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins');
  assert.equal(DEFAULT_PHARMASOINS_DKG_GRAPH_ID, PHARMASOINS_GRAPH_ID_DEFAULT);
  assert.equal(pharmasoinsGraphId({}), PHARMASOINS_GRAPH_ID_DEFAULT);
  assert.equal(pharmasoinsGraphId({ PHARMASOINS_DKG_GRAPH_ID: 'pharmasoins' }), PHARMASOINS_GRAPH_ID_DEFAULT);
  assert.throws(() => pharmasoinsGraphId({ PHARMASOINS_DKG_GRAPH_ID: 'https://evil.example/graph' }));

  const swmCalls = [];
  const baseUri = 'https://pharmasoins.ca/ka/protocol/hypertension';
  const mockSwmFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    swmCalls.push({ url, body });
    if (swmCalls.length === 1) {
      return new Response(JSON.stringify({
        result: {
          bindings: [
            {
              protocol: baseUri,
              id: '"hypertension"',
              title: '"Ajustement de l’hypertension"@fr',
              titleEn: '"Hypertension adjustment"@en',
              description: '"Prise en charge chronique HTA"@fr',
              framework: '"PL67"',
              category: '"chronic-adjustment"',
            },
          ],
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      result: {
        bindings: [
          { s: baseUri, p: 'http://purl.org/dc/terms/identifier', o: '"hypertension"' },
          { s: baseUri, p: 'http://purl.org/dc/terms/title', o: '"Ajustement de l’hypertension"@fr' },
          { s: baseUri, p: 'http://purl.org/dc/terms/title', o: '"Hypertension adjustment"@en' },
          { s: baseUri, p: 'https://pharmasoins.ca/ontology#framework', o: '"PL67"' },
          { s: baseUri, p: 'https://pharmasoins.ca/ontology#hasRegulatoryEligibility', o: `${baseUri}#eligibility` },
          { s: `${baseUri}#eligibility`, p: 'https://pharmasoins.ca/ontology#framework', o: '"PL67"' },
          { s: `${baseUri}#eligibility`, p: 'https://pharmasoins.ca/ontology#activeLawSummary', o: '"Loi sur la pharmacie — ajustement chronique FR"@fr' },
          { s: `${baseUri}#eligibility`, p: 'https://pharmasoins.ca/ontology#activeLawSummary', o: '"Pharmacy Act — chronic adjustment EN"@en' },
          { s: `${baseUri}#eligibility`, p: 'https://pharmasoins.ca/ontology#physicianCommunicationRequired', o: '"true"' },
          { s: `${baseUri}#eligibility`, p: 'https://pharmasoins.ca/ontology#hasPrerequisite', o: `${baseUri}#prereq/1` },
          { s: `${baseUri}#prereq/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Diagnostic documenté"@fr' },
          { s: `${baseUri}#prereq/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Documented diagnosis"@en' },
          { s: `${baseUri}#eligibility`, p: 'https://pharmasoins.ca/ontology#hasLegalExclusion', o: `${baseUri}#excl/1` },
          { s: `${baseUri}#excl/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Instabilité hémodynamique"@fr' },
          { s: `${baseUri}#excl/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Hemodynamic instability"@en' },
          { s: `${baseUri}#eligibility`, p: 'https://pharmasoins.ca/ontology#requiresDocumentation', o: `${baseUri}#doc/1` },
          { s: `${baseUri}#doc/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Avis transmis au prescripteur"@fr' },
          { s: `${baseUri}#doc/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Notice sent to prescriber"@en' },
          { s: baseUri, p: 'https://pharmasoins.ca/ontology#hasDecisionNode', o: `${baseUri}#node/2` },
          { s: `${baseUri}#node/2`, p: 'https://pharmasoins.ca/ontology#priority', o: '"2"' },
          { s: `${baseUri}#node/2`, p: 'https://pharmasoins.ca/ontology#outcome', o: '"adjust-dose"' },
          { s: `${baseUri}#node/2`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Adjust antihypertensive"@en' },
          { s: baseUri, p: 'https://pharmasoins.ca/ontology#hasDecisionNode', o: `${baseUri}#node/1` },
          { s: `${baseUri}#node/1`, p: 'https://pharmasoins.ca/ontology#priority', o: '"1"' },
          { s: `${baseUri}#node/1`, p: 'https://pharmasoins.ca/ontology#outcome', o: '"urgent-911"' },
          { s: `${baseUri}#node/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Call 911 if hypertensive crisis"@en' },
          { s: baseUri, p: 'https://pharmasoins.ca/ontology#hasChecklistItem', o: `${baseUri}#ck/1` },
          { s: `${baseUri}#ck/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Verify recent BP measurements"@en' },
          { s: baseUri, p: 'https://pharmasoins.ca/ontology#hasExternalCatalogLink', o: `${baseUri}#ext/abcpq` },
          { s: `${baseUri}#ext/abcpq`, p: 'http://purl.org/dc/terms/identifier', o: '"abcpq-hta"' },
          { s: `${baseUri}#ext/abcpq`, p: 'http://purl.org/dc/terms/title', o: '"Aide-mémoire ABCPQ HTA"@en' },
          { s: `${baseUri}#ext/abcpq`, p: 'https://pharmasoins.ca/ontology#authority', o: '"ABCPQ"' },
          { s: `${baseUri}#ext/abcpq`, p: 'https://pharmasoins.ca/ontology#officialUrl', o: '"https://www.abcpq.example/hta"' },
        ],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const enRes = await fetchClinicalKnowledgeContext({
    env: {
      DKG_API_URL: 'https://dkg.pharmasoins.test',
      DKG_API_TOKEN: 'test-token',
      PHARMASOINS_DKG_GRAPH_ID: 'pharmasoins',
    },
    scrubbed: {
      locale: 'en',
      category: 'consultation',
      motif: 'High tension arterielle check',
    },
    fetchImpl: mockSwmFetch,
  });

  assert.ok(enRes);
  assert.equal(swmCalls.length, 2);
  assert.equal(swmCalls[0].body.contextGraphId, PHARMASOINS_GRAPH_ID_DEFAULT);
  assert.equal(swmCalls[1].body.contextGraphId, PHARMASOINS_GRAPH_ID_DEFAULT);
  assert.equal(enRes.knowledgeMeta.graphId, PHARMASOINS_GRAPH_ID_DEFAULT);
  assert.equal(enRes.promptBlock.graphId, PHARMASOINS_GRAPH_ID_DEFAULT);

  const proto = enRes.promptBlock.matchedProtocols[0];
  assert.equal(proto.id, 'hypertension');
  assert.equal(proto.regulatoryEligibility.activeLawSummary, 'Pharmacy Act — chronic adjustment EN');
  assert.equal(proto.regulatoryEligibility.physicianCommunicationRequired, true);
  assert.deepEqual(proto.regulatoryEligibility.prerequisites, ['Documented diagnosis']);
  assert.deepEqual(proto.regulatoryEligibility.legalExclusions, ['Hemodynamic instability']);
  assert.deepEqual(proto.regulatoryEligibility.documentationRequired, ['Notice sent to prescriber']);
  assert.equal(proto.decisionTree[0].outcome, 'urgent-911');
  assert.equal(proto.decisionTree[1].outcome, 'adjust-dose');
  assert.deepEqual(proto.pl67Checklist, ['Verify recent BP measurements']);
  assert.equal(enRes.citations[0].url, 'https://www.abcpq.example/hta');
});

test('fetchClinicalKnowledgeContext bascule vers ps:ReferenceCatalogEntry et couvre les synonymes chroniques / PL 31 / PL 41', async () => {
  // 1. Repli ps:ReferenceCatalogEntry lorsque aucun ClinicalProtocol ni BillingDecisionTree ne correspond
  const catalogCalls = [];
  const catalogFallbackFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    catalogCalls.push(body);
    if (body.sparql.includes('ReferenceCatalogEntry')) {
      return new Response(JSON.stringify({
        result: {
          bindings: [
            {
              entry: 'https://pharmasoins.ca/ka/catalog/abcpq-dyslipidemie',
              id: '"abcpq-dyslipidemie"',
              title: '"Algorithme ABCPQ dyslipidémie et statines"@fr',
              authority: '"ABCPQ"',
              url: '"https://www.abcpq.example/dyslipidemie"',
              category: '"chronique"',
              description: '"Ajustement LDL et surveillance hépatique"',
              curationLabel: '"automatically curated; not human verified"',
            },
            {
              entry: 'https://pharmasoins.ca/ka/catalog/inesss-zona',
              id: '"inesss-zona"',
              title: '"Protocole INESSS zona herpès zoster"@fr',
              authority: '"INESSS"',
              url: '"https://www.inesss.qc.ca/zona"',
              category: '"pl67"',
              description: '"Valacyclovir oral"',
              curationLabel: '"automatically curated; not human verified"',
            },
          ],
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ result: { bindings: [] } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const catalogRes = await fetchClinicalKnowledgeContext({
    env: { DKG_API_URL: 'https://dkg.pharmasoins.test' },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Ajustement statines cholestérol LDL' },
    fetchImpl: catalogFallbackFetch,
  });

  assert.ok(catalogRes);
  assert.ok(catalogCalls.some((c) => /ReferenceCatalogEntry/.test(c.sparql)));
  assert.equal(catalogRes.knowledgeMeta.catalogCount, 1);
  assert.equal(catalogRes.promptBlock.catalogReferences[0].authority, 'ABCPQ');
  assert.equal(catalogRes.citations[0].url, 'https://www.abcpq.example/dyslipidemie');

  // 2. Correspondance par synonymes (glycémie -> diabète ; éruption vésiculaire -> zona)
  for (const [motif, expectedId] of [
    ['Suivi glycemie hba1c', 'diabete'],
    ['Eruption vesiculaire douloureuse', 'herpes-zoster'],
  ]) {
    let step = 0;
    const targetUri = `https://pharmasoins.ca/ka/protocol/${expectedId}`;
    const res = await fetchClinicalKnowledgeContext({
      env: { DKG_API_URL: 'https://dkg.pharmasoins.test' },
      scrubbed: { locale: 'fr', category: 'consultation', motif },
      fetchImpl: async () => {
        step += 1;
        if (step === 1) {
          return new Response(JSON.stringify({
            result: {
              bindings: [
                {
                  protocol: targetUri,
                  id: `"${expectedId}"`,
                  title: `"Protocole ${expectedId}"@fr`,
                  category: '"clinical"',
                },
              ],
            },
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          result: {
            bindings: [
              { s: targetUri, p: 'http://purl.org/dc/terms/identifier', o: `"${expectedId}"` },
              { s: targetUri, p: 'http://purl.org/dc/terms/title', o: `"Protocole ${expectedId}"@fr` },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    assert.ok(res, `Expected SWM match for motif "${motif}"`);
    assert.equal(res.knowledgeMeta.matchedProtocols[0].id, expectedId);
  }
});

test('fetchClinicalKnowledgeContext récupère ps:BillingDecisionTree en SWM direct et expose /api/decision-trees + /api/clinical-search', async () => {
  const treeBase = 'https://pharmasoins.ca/ka/decision-tree/regle-38-cessation';
  const treeBindings = [
    { s: treeBase, p: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type', o: 'https://pharmasoins.ca/ontology#BillingDecisionTree' },
    { s: treeBase, p: 'http://purl.org/dc/terms/identifier', o: '"regle-38-cessation"' },
    { s: treeBase, p: 'http://purl.org/dc/terms/title', o: '"Règle 38 – Volet cessation (Arbre décisionnel)"@fr' },
    { s: treeBase, p: 'https://pharmasoins.ca/ontology#framework', o: '"PL67"' },
    { s: treeBase, p: 'https://pharmasoins.ca/ontology#coverageRegime', o: '"rgam"' },
    { s: treeBase, p: 'https://pharmasoins.ca/ontology#ramqRule', o: '"Règle 38"' },
    { s: treeBase, p: 'https://pharmasoins.ca/ontology#curationLabel', o: '"automatically curated; not human verified"' },
    { s: treeBase, p: 'https://pharmasoins.ca/ontology#disclaimer', o: '"Vérification requise par le pharmacien."@fr' },
    { s: treeBase, p: 'https://pharmasoins.ca/ontology#hasCompactStep', o: `${treeBase}#step/1` },
    { s: `${treeBase}#step/1`, p: 'https://pharmasoins.ca/ontology#priority', o: '"1"' },
    { s: `${treeBase}#step/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"1. Cessation à l’initiative du pharmacien."@fr' },
    { s: treeBase, p: 'https://pharmasoins.ca/ontology#hasNonCumulationRule', o: `${treeBase}#noncumul/1` },
    { s: `${treeBase}#noncumul/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Non facturable après Règle 30, 31, 37 ou 38."@fr' },
    { s: treeBase, p: 'https://pharmasoins.ca/ontology#hasDecisionNode', o: `${treeBase}#node/1` },
    { s: `${treeBase}#node/1`, p: 'http://purl.org/dc/terms/identifier', o: '"n1_pharmacist_initiative"' },
    { s: `${treeBase}#node/1`, p: 'https://pharmasoins.ca/ontology#priority', o: '"1"' },
    { s: `${treeBase}#node/1`, p: 'https://pharmasoins.ca/ontology#factKey', o: '"pharmacistInitiative"' },
    { s: `${treeBase}#node/1`, p: 'http://www.w3.org/2000/01/rdf-schema#label', o: '"Initiative du pharmacien?"@fr' },
    { s: treeBase, p: 'https://pharmasoins.ca/ontology#hasCitation', o: `${treeBase}#citation/ramq` },
    { s: `${treeBase}#citation/ramq`, p: 'https://pharmasoins.ca/ontology#authority', o: '"RAMQ"' },
    { s: `${treeBase}#citation/ramq`, p: 'http://purl.org/dc/terms/title', o: '"Manuel des pharmaciens"' },
    { s: `${treeBase}#citation/ramq`, p: 'https://pharmasoins.ca/ontology#sourceDocument', o: 'https://www.ramq.gouv.qc.ca/fr/professionnels/pharmaciens' },
  ];

  // 1. Direct SWM fallback vers ps:BillingDecisionTree
  const swmRes = await fetchClinicalKnowledgeContext({
    env: { DKG_API_URL: 'https://dkg.pharmasoins.test' },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Facturation cessation Règle 38' },
    fetchImpl: async (_url, init) => {
      const { sparql } = JSON.parse(init.body);
      if (sparql.includes('?tree a ps:BillingDecisionTree')) {
        return new Response(JSON.stringify({
          result: {
            bindings: [{
              tree: treeBase,
              id: '"regle-38-cessation"',
              title: '"Règle 38 – Volet cessation"@fr',
              framework: '"PL67"',
              coverageRegime: '"rgam"',
            }],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (sparql.includes('ps:ramqRule ?rule')) {
        return new Response(JSON.stringify({
          result: { bindings: [{ tree: treeBase, rule: '"Règle 38"' }] },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (sparql.includes('ps:keyword ?keyword')) {
        return new Response(JSON.stringify({
          result: { bindings: [{ tree: treeBase, keyword: '"cessation"' }] },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (sparql.includes(`STRSTARTS(STR(?s), "${treeBase}#")`)) {
        return new Response(JSON.stringify({ result: { bindings: treeBindings } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ result: { bindings: [] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  assert.ok(swmRes);
  assert.equal(swmRes.knowledgeMeta.decisionTreeCount, 1);
  assert.equal(swmRes.knowledgeMeta.matchedDecisionTrees[0].id, 'regle-38-cessation');
  assert.equal(swmRes.promptBlock.matchedDecisionTrees[0].coverageRegime, 'rgam');
  assert.match(swmRes.promptBlock.matchedDecisionTrees[0].compactSteps[0], /Initiative du pharmacien/i);
  assert.equal(swmRes.citations[0].url, 'https://www.ramq.gouv.qc.ca/fr/professionnels/pharmaciens');

  // 2. pharmasoins-graph.mjs + server.mjs (/api/decision-trees et /api/clinical-search)
  clearPharmasoinsGraphCache();
  const mockGraphRequest = async (_method, _path, body) => {
    const { sparql } = body || {};
    if (sparql.includes('?tree a ps:BillingDecisionTree')) {
      return {
        result: {
          bindings: [{
            tree: { value: treeBase },
            id: { value: 'regle-38-cessation' },
            title: { value: 'Règle 38 – Volet cessation', 'xml:lang': 'fr' },
            framework: { value: 'PL67' },
            coverageRegime: { value: 'rgam' },
          }],
        },
      };
    }
    if (sparql.includes('ps:ramqRule ?rule')) {
      return { result: { bindings: [{ tree: { value: treeBase }, rule: { value: 'Règle 38' } }] } };
    }
    if (sparql.includes('ps:keyword ?keyword')) {
      return { result: { bindings: [{ tree: { value: treeBase }, keyword: { value: 'cessation' } }] } };
    }
    if (sparql.includes(`STRSTARTS(STR(?s), "${treeBase}#")`)) {
      return {
        result: {
          bindings: treeBindings.map((b) => ({ s: { value: b.s }, p: { value: b.p }, o: { value: b.o.replace(/^"|"(@[a-z]+)?$/g, '') } })),
        },
      };
    }
    return { result: { bindings: [] } };
  };

  try {
    const listed = await listDecisionTrees({ request: mockGraphRequest });
    assert.equal(listed.decisionTrees.length, 1);
    assert.equal(listed.decisionTrees[0].id, 'regle-38-cessation');

    const one = await getDecisionTree('regle-38-cessation', { request: mockGraphRequest });
    assert.equal(one.decisionTree.nodes.length, 1);
    assert.equal(one.decisionTree.nodes[0].factKey, 'pharmacistInitiative');

    const combined = await searchClinicalKnowledge({
      query: 'cessation regle 38',
      includeCatalog: false,
      request: mockGraphRequest,
    });
    assert.equal(combined.matchedDecisionTrees[0].id, 'regle-38-cessation');

    process.env.AIPHARM_READER_TOKEN = process.env.AIPHARM_READER_TOKEN || 'test-reader-token';
    process.env.AIPHARM_GRAPH_ID = 'aipharmagent';
    process.env.DKG_API_TOKEN = process.env.DKG_API_TOKEN || 'node-token';
    const { createApp } = await import('../server.mjs');
    const origFetch = global.fetch;
    global.fetch = async (url, init) => {
      if (!String(url).includes('/api/query')) return origFetch(url, init);
      const body = JSON.parse(init?.body || '{}');
      return new Response(JSON.stringify(await mockGraphRequest('POST', '/api/query', body)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const app = createApp();
    const srv = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const origin = `http://127.0.0.1:${srv.address().port}`;
      const resTree = await fetch(`${origin}/api/decision-trees?id=regle-38-cessation`);
      assert.equal(resTree.status, 200);
      const treePayload = await resTree.json();
      assert.equal(treePayload.decisionTree.id, 'regle-38-cessation');

      const ragOverMcp = await fetchClinicalKnowledgeContext({
        env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.test' },
        scrubbed: { locale: 'fr', category: 'consultation', motif: 'Facturation cessation Règle 38' },
        fetchImpl: (url, init) => origFetch(String(url).replace('https://mcp.pharmasoins.test', origin), init),
      });
      assert.ok(ragOverMcp);
      assert.equal(ragOverMcp.knowledgeMeta.transport, 'mcp-api');
      assert.equal(ragOverMcp.knowledgeMeta.matchedDecisionTrees[0].id, 'regle-38-cessation');
      assert.equal(ragOverMcp.promptBlock.matchedDecisionTrees[0].coverageRegime, 'rgam');

      const rpcListRes = await origFetch(`${origin}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 70, method: 'tools/call', params: { name: 'list_decision_trees', arguments: {} } }),
      });
      assert.equal(rpcListRes.status, 200);
      const rpcListText = await rpcListRes.text();
      assert.match(rpcListText, /regle-38-cessation/);

      const rpcOneRes = await origFetch(`${origin}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 71, method: 'tools/call', params: { name: 'get_decision_tree', arguments: { id: 'regle-38-cessation' } } }),
      });
      assert.equal(rpcOneRes.status, 200);
      const rpcOneText = await rpcOneRes.text();
      assert.match(rpcOneText, /pharmacistInitiative/);
    } finally {
      global.fetch = origFetch;
      await new Promise((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
    }
  } finally {
    clearPharmasoinsGraphCache();
  }
});

test('fetchClinicalKnowledgeContext bascule automatiquement sur 404 vers POST /mcp (SSE & JSON) et accepte un endpoint /mcp direct', async () => {
  clearMcpTransportCache();
  const sampleResult = {
    contextGraphId: PHARMASOINS_GRAPH_ID_DEFAULT,
    matchedProtocols: [{
      id: 'pl67-pharyngite-streptocoque',
      title: 'Pharyngite aiguë (PL 67)',
      framework: 'PL67',
      citations: [{ id: 'ines', authority: 'INESSS', title: 'Guide pharyngite', url: 'https://www.inesss.qc.ca/pharyngite' }],
    }],
    matchedDecisionTrees: [{
      id: 'regle-30',
      title: 'Règle 30 — Condition courante',
      framework: 'PL67',
      coverageRegime: 'couverture-universelle',
      compactSteps: ['1. Bon professionnel'],
      citations: [{ id: 'ramq', authority: 'RAMQ', title: 'Manuel pharmaciens', url: 'https://www.ramq.gouv.qc.ca/fr/professionnels/pharmaciens' }],
    }],
    catalogReferences: [],
  };

  // 1. 404 sur /api/clinical-search -> repli automatique vers POST /mcp (réponse SSE text/event-stream)
  const sseCalls = [];
  const sseFallbackRes = await fetchClinicalKnowledgeContext({
    env: { MCP_ORIGIN: 'https://mcp.pharmasoins.example' },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Pharyngite fièvre Règle 30' },
    fetchImpl: async (url, init) => {
      sseCalls.push({ url, body: JSON.parse(init.body) });
      if (String(url).endsWith('/api/clinical-search')) {
        return new Response('Not Found', { status: 404 });
      }
      assert.equal(String(url), 'https://mcp.pharmasoins.example/mcp');
      assert.equal(sseCalls[1].body.method, 'tools/call');
      assert.equal(sseCalls[1].body.params.name, 'semantic_clinical_search');
      const rpcPayload = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(sampleResult) }] } };
      return new Response(`event: message\ndata: ${JSON.stringify(rpcPayload)}\n\n`, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  assert.ok(sseFallbackRes);
  assert.equal(sseCalls.length, 2);
  assert.equal(sseFallbackRes.knowledgeMeta.transport, 'mcp-rpc');
  assert.equal(sseFallbackRes.knowledgeMeta.matchedProtocols[0].id, 'pl67-pharyngite-streptocoque');
  assert.equal(sseFallbackRes.knowledgeMeta.matchedDecisionTrees[0].id, 'regle-30');
  assert.equal(sseFallbackRes.citations.length, 2);

  // 2. Endpoint /mcp direct (ex. https://pharmasoins.ca/mcp) en 1 seul appel JSON
  const directCalls = [];
  const directJsonRes = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'https://pharmasoins.example/mcp' },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Pharyngite Règle 30' },
    fetchImpl: async (url, init) => {
      directCalls.push(url);
      assert.equal(String(url), 'https://pharmasoins.example/mcp');
      const rpc = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(sampleResult) }] } };
      return new Response(JSON.stringify(rpc), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.ok(directJsonRes);
  assert.equal(directCalls.length, 1);
  assert.equal(directJsonRes.knowledgeMeta.transport, 'mcp-rpc');
});

test('generateDocumentationDraft, generateFollowUpSuggestion et getPublicAiStatus gèrent dkgRag sans fuite et hors-ligne par défaut', async () => {
  assert.equal(getPublicAiStatus({}).dkgRagConfigured, false);
  const statusWithMcp = getPublicAiStatus({ MCP_ORIGIN: 'https://secret-internal.example/mcp' });
  assert.equal(statusWithMcp.dkgRagConfigured, true);
  assert.equal(JSON.stringify(statusWithMcp).includes('secret-internal.example'), false);

  const sampleInput = {
    template: 'soap',
    evalNotes: 'Évaluation pharyngite SGA complétée.',
    interventionNotes: 'Test RADT effectué.',
    form: {
      locale: 'fr',
      identity: { firstName: 'JeanSecret', lastName: 'NomPrivé', ramq: 'NOMJ90010100' },
      answers: { category: 'consultation', reason: 'Mal de gorge pharyngite' },
    },
  };

  // Hors ligne par défaut : 0 appel réseau si aucun MCP/AI configuré
  let networkCount = 0;
  const offlineDoc = await generateDocumentationDraft(sampleInput, {
    env: {},
    fetchImpl: async () => {
      networkCount += 1;
      throw new Error('should not fetch');
    },
  });
  const offlineFu = await generateFollowUpSuggestion(sampleInput, {
    env: {},
    fetchImpl: async () => {
      networkCount += 1;
      throw new Error('should not fetch');
    },
  });
  assert.equal(networkCount, 0);
  assert.equal('knowledgeMeta' in offlineDoc, false);
  assert.equal('knowledgeMeta' in offlineFu, false);

  clearVertexTokenCacheForTests();
  // Avec MCP + Vertex AI Montréal : injection de dkgKnowledgeContext et retour de knowledgeMeta
  const aiBodies = [];
  const ragEnv = vertexTestEnv({
    PHARMASOINS_MCP_ORIGIN: 'https://pharmasoins.example/mcp',
  });
  const ragMockFetch = async (url, init) => {
    const u = String(url);
    if (u === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'ya29.pl67-rag', expires_in: 3600 });
    }
    if (u.endsWith('/mcp')) {
      const mcpResult = {
        contextGraphId: PHARMASOINS_GRAPH_ID_DEFAULT,
        matchedProtocols: [{
          id: 'pl67-pharyngite-streptocoque',
          title: 'Pharyngite streptocoque',
          framework: 'PL67',
          followUpPlan: [{ timeframe: '48 à 72 h', criteria: 'Fièvre persistante', actionIfNotImproved: 'Consulter un médecin' }],
          citations: [{ id: 'c1', authority: 'INESSS', title: 'Guide SGA', url: 'https://www.inesss.qc.ca/sga' }],
        }],
        matchedDecisionTrees: [{
          id: 'regle-30',
          title: 'Règle 30 — Condition courante',
          framework: 'PL67',
          coverageRegime: 'couverture-universelle',
          compactSteps: ['1. Bon professionnel'],
        }],
        catalogReferences: [],
      };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(mcpResult) }] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(init.body);
    aiBodies.push(body);
    const sys = body.systemInstruction?.parts?.[0]?.text ?? '';
    if (sys.includes('note clinique finale')) {
      return vertexJsonResponse({ finalNote: 'NOTE AVEC DKG RAG' });
    }
    return vertexJsonResponse({
      recommended: true,
      actType: 'suivi-clinique',
      firstDueInDays: 3,
      intervalDays: 3,
      plannedCount: 1,
      note: 'Vérifier amélioration à 48-72 h',
      rationale: 'Protocole DKG SGA',
    });
  };

  try {
    const docRes = await generateDocumentationDraft(sampleInput, { env: ragEnv, fetchImpl: ragMockFetch });
    assert.equal(docRes.knowledgeMeta?.transport, 'mcp-rpc');
    assert.equal(docRes.knowledgeMeta?.matchedDecisionTrees?.[0]?.id, 'regle-30');
    const docUser = JSON.parse(aiBodies[0].contents[0].parts[0].text);
    assert.equal(docUser.dkgKnowledgeContext.matchedProtocols[0].id, 'pl67-pharyngite-streptocoque');

    const fuRes = await generateFollowUpSuggestion(sampleInput, { env: ragEnv, fetchImpl: ragMockFetch });
    assert.equal(fuRes.knowledgeMeta?.transport, 'mcp-rpc');
    assert.equal(fuRes.knowledgeMeta?.matchedProtocols?.[0]?.id, 'pl67-pharyngite-streptocoque');
    const fuUser = JSON.parse(aiBodies[1].contents[0].parts[0].text);
    assert.equal(fuUser.dkgKnowledgeContext.matchedProtocols[0].followUpPlan[0].timeframe, '48 à 72 h');

    for (const body of aiBodies) {
      const wire = JSON.stringify(body);
      for (const secret of ['JeanSecret', 'NomPrivé', 'NOMJ90010100']) {
        assert.equal(wire.includes(secret), false, `AI payload leaked ${secret}`);
      }
    }
  } finally {
    clearVertexTokenCacheForTests();
  }
});
