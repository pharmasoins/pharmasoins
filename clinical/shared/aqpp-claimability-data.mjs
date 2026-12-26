// Structured Quebec Pharmacy Remuneration & Bill 67 Rules Reference (Loi sur la pharmacie / PL 67 / RAMQ).
// Pure ESM, ZERO PII. Documentation support only; pharmacist verification required.

import {
  AQPP_DECISION_TREES,
  COVERAGE_REGIMES,
  LISTE_6_2_4_1_EXCLUSIONS,
  PL67_BILLING_PRINCIPLES,
  PL67_DECISION_TREES,
  PL67_SCOPE_CRITERIA,
  REGLE_30_NAMED_OTC_EXCEPTIONS,
  REGLE_31_NAMED_OTC_EXCEPTIONS,
  REGLE_32_TARGETED_CHRONIC_FIELDS,
  buildCompactDecisionTreeGuidance,
  evaluateChronic383210Tree,
  evaluateRegle30Tree,
  evaluateRegle31Tree,
  evaluateRegle38CessationTree,
} from './pl67-decision-trees.mjs';

export {
  AQPP_DECISION_TREES,
  COVERAGE_REGIMES,
  LISTE_6_2_4_1_EXCLUSIONS,
  PL67_BILLING_PRINCIPLES,
  PL67_DECISION_TREES,
  PL67_SCOPE_CRITERIA,
  REGLE_30_NAMED_OTC_EXCEPTIONS,
  REGLE_31_NAMED_OTC_EXCEPTIONS,
  REGLE_32_TARGETED_CHRONIC_FIELDS,
  buildCompactDecisionTreeGuidance,
  evaluateChronic383210Tree,
  evaluateRegle30Tree,
  evaluateRegle31Tree,
  evaluateRegle38CessationTree,
};

export const AQPP_DISCLAIMER =
  'Aide documentaire PL 67 / RAMQ : vérification et soumission manuelle par le pharmacien requises.';

function freezeRule(entry) {
  return Object.freeze({
    ...entry,
    keywords: Object.freeze([...(entry.keywords ?? [])]),
    topics: Object.freeze([...(entry.topics ?? [])]),
    conditionsToVerify: Object.freeze([...(entry.conditionsToVerify ?? [])]),
    exclusions: Object.freeze([...(entry.exclusions ?? [])]),
    decisionSteps: Object.freeze([...(entry.decisionSteps ?? [])]),
  });
}

export const AQPP_CLAIMABILITY_RULES = Object.freeze([
  freezeRule({
    rule: 'Règle 10',
    code: '10',
    title: 'Opinion pharmaceutique sur l’amorce d’un traitement médicamenteux',
    category: 'opinion',
    defaultStatus: 'verify-criteria',
    coverageRegime: 'assurance-medicaments',
    decisionTreeId: 'chronique-38-32-10',
    topics: ['general', 'pain', 'respiratory', 'gi'],
    keywords: [
      'opinion', 'amorce', 'interaction', 'duplication', 'contre-indication', 'allergie',
      'ordonnance', 'optimisation', 'medecin', 'prescripteur', 'refus', 'plan d action',
    ],
    conditionsToVerify: [
      'Recommandation écrite du pharmacien propre à la personne visée transmise au prescripteur',
      'Vise l’amorce de médicament(s) dont au moins 1 est prescrit et assuré dans le cadre du RGAM pour optimiser une condition diagnostiquée',
      '1 tarif par recommandation pour une même condition diagnostiquée (plusieurs tarifs possibles si conditions distinctes) ; cumulable avec Règle 32 (PEC)',
    ],
    exclusions: [
      'Non cumulable lorsque le pharmacien prescrit lui-même sous les Règles 30, 31 ou 38',
    ],
    decisionSteps: PL67_DECISION_TREES['chronique-38-32-10'].compactSteps,
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 10',
  }),
  freezeRule({
    rule: 'Règle 30',
    code: '30',
    title: 'Prescription d’un médicament pour un problème de santé courant (PL 67)',
    category: 'minor-ailment',
    defaultStatus: 'potentially-claimable',
    coverageRegime: 'couverture-universelle',
    decisionTreeId: 'regle-30',
    topics: ['pharyngitis', 'uti', 'eye', 'skin', 'gi', 'respiratory'],
    keywords: [
      'condition mineure', 'probleme courant', 'pharyngite', 'streptocoque', 'strep', 'mal de gorge', 'gorge',
      'angine', 'radt', 'urinaire', 'cystite', 'dysurie', 'impetigo', 'conjonctivite', 'oeil',
      'candidose', 'muguet', 'eczema', 'dermatite', 'reflux', 'dyspepsie', 'oxyurose',
      'herpes', 'feu sauvage', 'rhinite', 'otite', 'sinusite', 'eruption', 'peau', 'fievre',
      'verrue', 'acne', 'aphtes', 'hemorroides', 'dysmenorrhee', 'erytheme fessier', 'pediculose', 'poux',
    ],
    conditionsToVerify: [
      'Collecte de données suffisante (ATP/TP + pharmacien) confirmant que le pharmacien est le professionnel approprié',
      'Condition hors exclusions de l’article 6.2.4.1 de la Liste des médicaments (esthétique, alopécie, DE, perte de poids, docusate, etc.)',
      'Évaluation d’un médicament d’annexe I (annexes II/III/hors annexe non appropriés) OU condition parmi les 17 exceptions nommées à la Règle 30',
      'Payable qu’il y ait ou non prescription (couverture universelle) ; tests hors PEC (ex. RADT) facturables au PUC au patient',
    ],
    exclusions: [
      'Article 6.2.4.1 de la Liste des médicaments (esthétique, alopécie/calvitie, dysfonction érectile, perte de poids, cachexie, docusate, etc.)',
      'Si traitement d’annexe II/III/hors annexe approprié hors des 17 exceptions nommées : service assuré tarifé à 0 $ (aucuns frais au patient)',
      'Opinion pharmaceutique (Règle 10) et cessation consécutive (Règle 38) non facturables',
    ],
    decisionSteps: PL67_DECISION_TREES['regle-30'].compactSteps,
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 30 & art. 6.2.4.1',
  }),
  freezeRule({
    rule: 'Règle 31',
    code: '31',
    title: 'Amorce d’une thérapie médicamenteuse à titre préventif (PL 67)',
    category: 'prevention',
    defaultStatus: 'verify-criteria',
    coverageRegime: 'couverture-universelle',
    decisionTreeId: 'regle-31',
    topics: ['voyage', 'cou'],
    keywords: [
      'preventif', 'prevention', 'prophylaxie', 'voyage', 'diarrhee du voyageur', 'paludisme', 'malaria',
      'cessation tabagique', 'tabac', 'fumeur', 'timbre', 'prep', 'ppe', 'doxycycline', 'altitude', 'vitamines',
      'perinatalite', 'acide folique', 'cou', 'contraception', 'contraception orale', 'contraception hormonale',
      'ulipristal', 'levonorgestrel', 'plan b', 'ella', 'lyme', 'tique', 'statine prevention',
    ],
    conditionsToVerify: [
      'Collecte de données suffisante confirmant que le pharmacien est le professionnel approprié et que la condition est hors article 6.2.4.1',
      'Évaluation d’un médicament d’annexe I (ex. lévonorgestrel COU au Québec, PrEP VIH, statine en prévention CV) OU 1 des 4 exceptions nommées',
      '4 exceptions nommées même si annexe II/III/hors annexe : cessation tabagique (max 1x/type/an), diarrhée voyageur, vitamines périnatales, nausées/vomissements (hors mal des transports)',
      'Payable qu’il y ait ou non prescription (couverture universelle) ; si non admissible : service assuré tarifé à 0 $',
    ],
    exclusions: [
      'Vaccination explicitement EXCLUE de la Règle 31 (voir la Règle 42)',
      'Mal des transports explicitement exclu de la Règle 31 (service assuré tarifé à 0 $)',
      'Opinion pharmaceutique (Règle 10) et cessation consécutive (Règle 38) non facturables',
    ],
    decisionSteps: PL67_DECISION_TREES['regle-31'].compactSteps,
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 31',
  }),
  freezeRule({
    rule: 'Règle 32',
    code: '32',
    title: 'Prise en charge de maladies chroniques ciblées (PEC)',
    category: 'chronic-care',
    defaultStatus: 'potentially-claimable',
    coverageRegime: 'couverture-universelle',
    decisionTreeId: 'chronique-38-32-10',
    topics: [
      'general', 'pain',
      'hypertension', 'diabetes', 'dyslipidemia', 'hypothyroidism', 'asthma', 'migraine',
    ],
    keywords: [
      'pec', 'prise en charge', 'chronique', 'hta', 'hypertension', 'tension', 'diabete',
      'glycemie', 'hba1c', 'dyslipidemie', 'cholesterol', 'hypothyroidie', 'tsh', 'asthme',
      'mpoc', 'anxiete', 'anxiete generalisee', 'tag', 'depression', 'depression majeure',
      'insuffisance cardiaque', 'insuffisance coronarienne', 'migraine', 'douleur chronique',
    ],
    conditionsToVerify: [
      'Condition parmi les 11 champs ciblés (dont TAG, trouble dépressif majeur, et insuffisance cardiaque/coronarienne sans suivi en clinique spécialisée d’IC)',
      'Cibles thérapeutiques non atteintes au début et acceptation explicite de la PEC par le patient (sinon renvoyer vers Règle 38 / Règle 10 / Référence)',
      'Démarche proactive distincte de la surveillance usuelle (couverture universelle ; max 2 suivis / 12 mois / champ thérapeutique)',
    ],
    exclusions: [
      'Cibles déjà atteintes, refus du patient ou suivi en clinique spécialisée d’insuffisance cardiaque',
      'Autres actes cliniques en PEC inclus (SAUF Règle 38 et Règle 10 combinables) ; tests en PEC = frais accessoires non facturables (sauf prélèvements sanguins par infirmière)',
    ],
    decisionSteps: PL67_DECISION_TREES['chronique-38-32-10'].compactSteps,
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 32',
  }),
  freezeRule({
    rule: 'Règle 33',
    code: '33',
    title: 'Soutien à la déprescription et cessation sécuritaire',
    category: 'deprescribing',
    defaultStatus: 'verify-criteria',
    coverageRegime: 'couverture-universelle',
    topics: ['general', 'gi', 'pain'],
    keywords: [
      'deprescription', 'deprescrire', 'sevrage', 'ipp', 'benzodiazepine',
      'polypharmacie', 'chute', 'reduire dose',
    ],
    conditionsToVerify: [
      'Plan de déprescription structuré axé sur l’usage optimal et le besoin d’accompagnement du patient',
      'Intensité du suivi modulée selon le jugement clinique et communication au prescripteur consignée',
    ],
    exclusions: [
      'Simple non-renouvellement passif à la demande du patient sans encadrement clinique',
    ],
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 33',
  }),
  freezeRule({
    rule: 'Règle 35',
    code: '35',
    title: 'Prolongation d’ordonnance par le pharmacien',
    category: 'renewal',
    defaultStatus: 'potentially-claimable',
    coverageRegime: 'rgam',
    topics: ['general'],
    keywords: [
      'prolongation', 'prolonger', 'renouvellement', 'depannage', 'ordonnance expiree',
      'rupture ordonnance', 'continuité',
    ],
    conditionsToVerify: [
      'Respect de la limite de 3 évaluations/prolongations par période de 12 mois (RGAM)',
      'Enregistrer la durée réelle prolongée au champ dédié et l’évaluation de stabilité clinique au dossier',
    ],
    exclusions: [
      'Substances contrôlées / stupéfiants hors cadre dérogatoire fédéral autorisé',
    ],
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 35',
  }),
  freezeRule({
    rule: 'Règle 36',
    code: '36',
    title: 'Administration d’un médicament (SC / IM / démonstration)',
    category: 'administration',
    defaultStatus: 'verify-criteria',
    coverageRegime: 'couverture-universelle (thérapeutique) / rgam (démonstration)',
    topics: ['general'],
    keywords: [
      'administration', 'injection', 'sous-cutanee', 'intramusculaire', 'sc', 'im', 'b12',
      'denosumab', 'prolia', 'methotrexate', 'biologique',
    ],
    conditionsToVerify: [
      'Administration d’un médicament inscrit par voie SC/IM/ID à des fins thérapeutiques (couverture universelle) ou de démonstration (RGAM)',
      'Évaluation des bénéfices et capacité du patient/entourage documentées au dossier',
    ],
    exclusions: [
      'Insuline et stylos auto-injecteurs d’insuline exclus de la Règle 36',
      'Démonstration par voie autre que SC/ID/IM ou situation hors critères = service assuré tarifé à 0 $',
    ],
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 36',
  }),
  freezeRule({
    rule: 'Règle 37',
    code: '37',
    title: 'Substitution thérapeutique',
    category: 'substitution',
    defaultStatus: 'verify-criteria',
    coverageRegime: 'rgam',
    topics: ['general'],
    keywords: [
      'substitution', 'substituer', 'rupture', 'penurie', 'boite manquante', 'backorder',
      'equivalence', 'remplacer medicament',
    ],
    conditionsToVerify: [
      'Rupture confirmée OU besoin clinique / risque d’effets indésirables avec amorce rapide requise et prescripteur injoignable à temps',
      '1 seul tarif même si plusieurs principes actifs ; documentation complète au dossier',
    ],
    exclusions: [
      'Substitution même dénomination commune, biosimilaire/biologique de référence ou médicament non couvert = service assuré tarifé à 0 $',
      'Une cessation effectuée à la suite d’une substitution Règle 37 n’est pas facturable séparément',
    ],
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 37',
  }),
  freezeRule({
    rule: 'Règle 38',
    code: '38',
    title: 'Modification, prescription chronique autonome ou cessation de thérapie (PL 67)',
    category: 'adjustment',
    defaultStatus: 'potentially-claimable',
    coverageRegime: 'couverture-universelle (prescription) / rgam (modification & cessation)',
    decisionTreeId: 'chronique-38-32-10',
    cessationTreeId: 'regle-38-cessation',
    topics: [
      'general', 'pain',
      'hypertension', 'diabetes', 'dyslipidemia', 'hypothyroidism', 'asthma', 'migraine',
    ],
    keywords: [
      'ajustement', 'ajuster', 'modifier', 'posologie', 'dose', 'titration', 'hta',
      'diabete', 'dyslipidemie', 'antibiotherapie', 'creatinine', 'dfge', 'chronique',
      'prescription autonome', 'cible', 'cessation', 'cesser', 'suspension', 'tenue de dossier',
      'semaglutide', 'sitagliptine', 'substance designee',
    ],
    conditionsToVerify: [
      'Volet modification/suspension (RGAM) : retrait de la liste fermée de motifs, mais justification clinique documentée obligatoire (risque inspection RAMQ)',
      'Volet prescription autonome (couverture universelle) : maladie chronique diagnostiquée par un professionnel habilité, faible risque à court terme, hors Liste 6.2.4.1',
      'Volet cessation : initiative du pharmacien + traitement actif avec justification clinique (ou exception tenue de dossier ≤ 7 j antibiotique test négatif / ≤ 90 j substance désignée) hors suite d’un acte R30/31/37/38',
      '1 seul paiement même si le médicament comporte plus d’un principe actif',
    ],
    exclusions: [
      'Non payable : ajustement de forme, voie ou quantité, répartition d’une même dose quotidienne, ou reprise après suspension par un pharmacien',
      'Non cumulable avec la Règle 10 (opinion) lorsque le pharmacien prescrit pour une maladie chronique ; cessation suivant un acte R30/31/37/38 non facturable',
    ],
    decisionSteps: PL67_DECISION_TREES['chronique-38-32-10'].compactSteps,
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 38',
  }),
  freezeRule({
    rule: 'Règle 40',
    code: '40',
    title: 'Prise en charge après hospitalisation (bilan comparatif / transition)',
    category: 'post-hospital',
    defaultStatus: 'verify-criteria',
    coverageRegime: 'rgam',
    topics: ['general'],
    keywords: [
      'hospitalisation', 'conge hopital', 'sortie hopital', 'bilan comparatif', 'bcm', 'transition',
    ],
    conditionsToVerify: [
      'Patient libéré d’un établissement hospitalier avec changements médicamenteux pour une condition nécessitant ≥ 90 jours de traitement',
      'Revue complète des divergences et suivi post-congé documentés au dossier (RGAM)',
    ],
    exclusions: [],
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 40',
  }),
  freezeRule({
    rule: 'Règle 41',
    code: '41',
    title: 'Demande de consultation pharmacologique',
    category: 'consultation',
    defaultStatus: 'verify-criteria',
    coverageRegime: 'couverture-universelle',
    topics: ['general'],
    keywords: [
      'consultation pharmacologique', 'demande de consultation', 'recommandation specifique',
      'mvl', 'conseil', 'question medicament',
    ],
    conditionsToVerify: [
      'Demande explicite et analyse pharmacologique transmise avec recommandation spécifique au patient consignée au dossier',
      'Couverture universelle ; vérifier les critères de l’entente applicables',
    ],
    exclusions: [
      'Consultation recommandant uniquement une PEC chronique, palliative ou déprescription dans la même pharmacie',
      'Information générale ou vérification administrative courante sans recommandation spécifique au patient',
    ],
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 41',
  }),
  freezeRule({
    rule: 'Règle 42',
    code: '42',
    title: 'Vaccination (évaluation pré-vaccinale et administration PIQ)',
    category: 'vaccination',
    defaultStatus: 'potentially-claimable',
    coverageRegime: 'couverture-universelle',
    topics: ['vaccination'],
    keywords: [
      'vaccin', 'vaccination', 'immunisation', 'antigrippal', 'influenza', 'covid', 'zona',
      'shingrix', 'pneumocoque', 'rsv', 'vrs', 'tetanos', 'piq', 'registre vaccinal',
    ],
    conditionsToVerify: [
      'Admissibilité selon le Programme d’immunisation du Québec (PIQ) ou programme gratuit MSSS (couverture universelle)',
      'Saisie conforme au registre vaccinal du Québec et consentement documenté',
    ],
    exclusions: [
      'Règle spécifique à la vaccination (distincte de l’amorce thérapeutique préventive générale)',
      'Vaccins voyage non couverts facturés hors régime public (selon tarification pharmacie)',
    ],
    decisionSteps: [
      '1. Vérifier l’admissibilité au PIQ ou au programme gratuit MSSS et l’historique au registre vaccinal.',
      '2. Évaluer les précautions et contre-indications cliniques et recueillir le consentement.',
      '3. Administrer le vaccin (pharmacien ou employé autorisé) et consigner au registre vaccinal du Québec.',
    ],
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 42 (Vaccination PIQ)',
  }),
  freezeRule({
    rule: 'Règle 44',
    code: '44',
    title: 'Prise en charge en oncologie orale',
    category: 'oncology',
    defaultStatus: 'verify-criteria',
    coverageRegime: 'couverture-universelle',
    topics: ['general'],
    keywords: [
      'oncologie', 'cancer', 'chimiotherapie orale', 'antineoplasique', 'mavo', 'capecitabine',
      'imatinib', 'tamoxifene', 'letrozole', 'inhibiteur kinase',
    ],
    conditionsToVerify: [
      'Diagnostic de cancer + MAVO inscrit à la Liste (hors anti-œstrogènes et anti-androgènes) non servi par l’établissement',
      'Plan de suivi transmis par l’équipe d’oncologie et plan de prise en charge documentés (max 24 mois, 1 initiale + max 5 suivis/12 mois)',
      'Cumulable avec Règle 38 (modification/prescription chronique), Règle 10 et Règle 42 (vaccination)',
    ],
    exclusions: [
      'MAVO servi par l’établissement de santé, classe anti-œstrogène/anti-androgène, ou traitement > 24 mois',
    ],
    sourceRef: 'Loi sur la pharmacie (PL 67) · Entente MSSS–pharmaciens / RAMQ · Règle 44',
  }),
]);

function fold(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isNegatedAnswer(answer) {
  const folded = fold(answer).trim();
  if (!folded) return false;
  return /^(?:non|no|aucun[e]?|jamais|n\/a|ras|rien|neant|ne\s+sais\s+pas|unknown)$/i.test(folded);
}

function collectPrimaryIntentText(scrubbed) {
  if (!scrubbed || typeof scrubbed !== 'object') return '';
  const parts = [
    scrubbed.motif,
    scrubbed.category,
    scrubbed.intent,
    scrubbed.pharmacistClarification,
  ];
  if (Array.isArray(scrubbed.dynamicQa)) {
    for (const qa of scrubbed.dynamicQa) {
      if (isNegatedAnswer(qa?.answer)) continue;
      if (qa?.answer) parts.push(qa.answer);
    }
  }
  return fold(parts.filter(Boolean).join(' '));
}

function collectSafeText(scrubbed) {
  if (!scrubbed || typeof scrubbed !== 'object') return '';
  const parts = [
    scrubbed.motif,
    scrubbed.category,
    scrubbed.intent,
    scrubbed.pharmacistClarification,
    scrubbed.tried,
    scrubbed.associated,
    scrubbed.location,
  ];
  if (Array.isArray(scrubbed.dynamicQa)) {
    for (const qa of scrubbed.dynamicQa) {
      if (isNegatedAnswer(qa?.answer)) continue;
      if (qa?.question) parts.push(qa.question);
      if (qa?.answer) parts.push(qa.answer);
    }
  }
  if (Array.isArray(scrubbed.conditions)) parts.push(...scrubbed.conditions);
  if (typeof scrubbed.conditions === 'string') parts.push(scrubbed.conditions);
  if (Array.isArray(scrubbed.meds)) parts.push(...scrubbed.meds);
  if (typeof scrubbed.meds === 'string') parts.push(scrubbed.meds);
  return fold(parts.filter(Boolean).join(' '));
}

function toOutput(
  ruleEntry,
  defaultStatusOverride = null,
  matchReason = '',
  combinableHint = '',
  overrides = null,
) {
  const treeId = overrides?.decisionTreeId ?? ruleEntry.decisionTreeId ?? null;
  const treeSteps = overrides?.decisionSteps
    ?? (treeId && PL67_DECISION_TREES[treeId]?.compactSteps ? [...PL67_DECISION_TREES[treeId].compactSteps] : [...(ruleEntry.decisionSteps ?? [])]);
  const out = {
    rule: ruleEntry.rule,
    title: ruleEntry.title,
    category: ruleEntry.category,
    defaultStatus: defaultStatusOverride || ruleEntry.defaultStatus,
    coverageRegime: overrides?.coverageRegime || ruleEntry.coverageRegime || 'couverture-universelle',
    ...(treeId ? { decisionTreeId: treeId } : {}),
    conditionsToVerify: [...(overrides?.conditionsToVerify ?? ruleEntry.conditionsToVerify)],
    exclusions: [...(overrides?.exclusions ?? ruleEntry.exclusions)],
    decisionSteps: treeSteps,
    sourceRef: ruleEntry.sourceRef,
    matchReason: matchReason || `${ruleEntry.rule} — ${ruleEntry.title}`,
  };
  if (combinableHint) out.combinableHint = combinableHint;
  return out;
}

const CHRONIC_TOPICS = new Set([
  'hypertension', 'diabetes', 'dyslipidemia', 'hypothyroidism', 'asthma', 'migraine',
]);
const CHRONIC_BLOB_RE = /(hta|hypertension|diabete|dyslipidemie|hypothyroidie|asthme|mpoc|migraine|douleur chronique|anxiete|depression|depressif|insuffisance cardiaque|insuffisance coronarienne|chronique|glycemie|hba1c|tension art|pression art)/;
// Only an explicit physician-only / contraindication trigger should let Règle 10 outrank
// the autonomous adjustment and chronic-care acts (Règles 32 / 38).
const EXPLICIT_PHYSICIAN_RE = /(contre.?indication|interaction majeure|physician.?only|medecin seulement|avis medical obligatoire|refus du pharmacien|necessite une opinion)/;

function buildCombinableHint(codes, chronicCase) {
  if (chronicCase && codes.has('32') && codes.has('38')) {
    return 'Combinable selon critères : Règle 32 (PEC chronique, cibles non atteintes + consentement) cumulable avec Règle 38 (modification/prescription) ou Règle 10 (opinion amorce RGAM) ; Règle 38 prescription autonome non cumulable avec Règle 10.';
  }
  if (chronicCase && (codes.has('32') || codes.has('38'))) {
    return 'Combinable selon critères : Règle 32 (PEC chronique) cumulable avec Règle 38 (modification/prescription) ou Règle 10 (opinion amorce RGAM) ; Règle 38 prescription autonome non cumulable avec Règle 10.';
  }
  if (codes.has('30') && codes.has('31')) {
    return 'Combinable selon critères : Règle 30 (Condition mineure) et Règle 31 (Amorce préventive) si deux évaluations cliniques distinctes sont documentées.';
  }
  if (codes.has('35') && (codes.has('32') || codes.has('38'))) {
    return 'Combinable selon critères : Règle 35 (Prolongation RGAM) avec Règle 32/38 si une prise en charge ou une modification est documentée.';
  }
  return '';
}

function buildContextualRegle31(safeBlob, safeCategory, safeTopic) {
  const universalBullet = 'Couverture universelle (avec ou sans prescription) ; si non admissible : service assuré tarifé à 0 $';
  if (
    safeCategory === 'voyage'
    || safeTopic === 'voyage'
    || /\b(voyage|diarrhee du voyageur|paludisme|malaria|altitude|tourista|vietnam|tropiq|prophylaxie.*voyage)\b/.test(safeBlob)
  ) {
    return {
      matchReason: 'Santé voyage : amorce préventive visée par la Règle 31 (prophylaxie annexe I ou exception nommée diarrhée du voyageur).',
      conditionsToVerify: [
        'Collecte de données confirmant que le pharmacien est le bon professionnel et motif hors article 6.2.4.1',
        'Admissible si médicament d’annexe I (ex. prophylaxie paludisme/altitude) OU exception nommée diarrhée du voyageur (même hors annexe I)',
        universalBullet,
      ],
    };
  }
  if (
    safeCategory === 'cou'
    || safeTopic === 'cou'
    || /\b(contraception.*urgence|levonorgestrel|ulipristal|plan b|ella|cou)\b/.test(safeBlob)
  ) {
    return {
      matchReason: 'Contraception orale d’urgence (COU) : amorce préventive annexe I visée par la Règle 31.',
      conditionsToVerify: [
        'Collecte de données confirmant l’éligibilité et absence d’exclusion (art. 6.2.4.1)',
        'Évaluation d’une contraception orale d’urgence (annexe I au Québec : lévonorgestrel ou ulipristal)',
        universalBullet,
      ],
    };
  }
  if (/\b(cessation tabagique|tabac|fumeur|timbre|nicotin)\b/.test(safeBlob)) {
    return {
      matchReason: 'Cessation tabagique : exception nommée permettant l’amorce sous la Règle 31.',
      conditionsToVerify: [
        'Collecte de données confirmant l’admissibilité (hors article 6.2.4.1)',
        'Exception nommée cessation tabagique (max 1x/type de produit/an même si annexe II/III)',
        universalBullet,
      ],
    };
  }
  if (/\b(perinatal|acide folique|vitamines.*grossesse|prenatal)\b/.test(safeBlob)) {
    return {
      matchReason: 'Vitamines périnatales : exception nommée permettant l’amorce sous la Règle 31.',
      conditionsToVerify: [
        'Collecte de données confirmant l’admissibilité et le besoin périnatal',
        'Exception nommée vitamines périnatales / acide folique (même hors annexe I)',
        universalBullet,
      ],
    };
  }
  if (/\b(nausees?\s+de\s+grossesse|vomissements?\s+de\s+grossesse|nvg)\b/.test(safeBlob)) {
    return {
      matchReason: 'Nausées et vomissements de grossesse : exception nommée visée par la Règle 31.',
      conditionsToVerify: [
        'Collecte de données confirmant l’origine gestationnelle (hors mal des transports)',
        'Exception nommée nausées et vomissements de grossesse (annexe I ou exception nommée)',
        universalBullet,
      ],
    };
  }
  return {
    matchReason: 'Amorce d’une thérapie médicamenteuse à titre préventif visée par la Règle 31 (PL 67).',
    conditionsToVerify: [
      'Collecte de données confirmant que le pharmacien est le bon professionnel et motif hors article 6.2.4.1',
      'Vérifier si le médicament visé est d’annexe I ou relève d’une exception nommée applicable à ce motif',
      universalBullet,
    ],
  };
}

/**
 * Score AQPP/RAMQ claimability rules from strictly de-identified clinical payload + topic.
 * Never echoes patient identifiers and enforces Centrale PL 67 decision-tree guardrails.
 */
export function matchAqppClaimabilityRules(scrubbed = {}, topic = '') {
  const primaryBlob = collectPrimaryIntentText(scrubbed);
  const safeBlob = collectSafeText(scrubbed);
  const safeCategory = fold(scrubbed?.category ?? '');
  const safeIntent = fold(scrubbed?.intent ?? '');
  const safeTopic = fold(topic);

  const isTravelChemoprophylaxis = (safeCategory === 'voyage' || safeTopic === 'voyage')
    && /\b(paludisme|malaria|diarrhee du voyageur|tourista|altitude|malarone|atovaquone|doxycycline|azithromycine|acetazolamide|chimioprophylax\w*|prevention.*voyage|voyage)\b/.test(primaryBlob);
  const hasPrimaryVaccinationMotif = /\b(vaccin\w*|immunis\w*|antigrippal\w*|shingrix|piq)\b/.test(primaryBlob);
  const isVaccination = safeCategory === 'vaccination' || safeTopic === 'vaccination'
    || (hasPrimaryVaccinationMotif && !isTravelChemoprophylaxis);
  const isPregnancyNvp = /\b(grossesse|enceinte|nausees?\s+de\s+grossesse|vomissements?\s+de\s+grossesse|nvg)\b/.test(safeBlob);
  const isMotionSickness = !isPregnancyNvp
    && /mal des transports|cinetose|dimenhydrinate|gravol|scopolamine/.test(primaryBlob);
  const isDiabetesContext = /\b(diabet\w*|hba1c|glycem\w*)\b/.test(primaryBlob)
    || /\b(diabet\w*|hba1c|glycem\w*)\b/.test(safeBlob);
  const isListe6241Excluded = /alopecie|calvitie|finasteride.*esthet|minoxidil.*esthet|esthetique|cosmetiq|dysfonction erectile|sildenafil|tadalafil|vardenafil|cachexie|docusate|symdeko|capteur.*glucose|mesure du glucose en continu/.test(primaryBlob)
    || (!isDiabetesContext && /(perte de poids|amaigrissement|wegovy|saxenda|orlistat)/.test(primaryBlob));

  if (isMotionSickness) {
    const r31 = AQPP_CLAIMABILITY_RULES.find((r) => r.code === '31');
    const r41 = AQPP_CLAIMABILITY_RULES.find((r) => r.code === '41');
    return [
      toOutput(
        r31,
        'non-claimable',
        'Exclusion Règle 31 : le mal des transports n’est pas admissible à la facturation (service assuré tarifé à 0 $).',
      ),
      toOutput(r41, 'non-claimable', 'Demande hors couverture préventive Règle 31 (conseil MVL / service assuré à 0 $).'),
    ];
  }

  if (isListe6241Excluded) {
    const r30 = AQPP_CLAIMABILITY_RULES.find((r) => r.code === '30');
    const r41 = AQPP_CLAIMABILITY_RULES.find((r) => r.code === '41');
    return [
      toOutput(
        r30,
        'non-claimable',
        'Exclusion Liste 6.2.4.1 (Règles 30/31/38) : affection ou produit exclu — service assuré tarifé à 0 $.',
      ),
      toOutput(r41, 'verify-criteria', 'Vérifier si une autre indication médicale admissible hors Liste 6.2.4.1 s’applique.'),
    ];
  }

  const minorAilmentCase = ['pharyngitis', 'uti', 'eye', 'skin'].includes(safeTopic)
    || /\b(gorge|pharyng\w*|strep\w*|angine|urinaire|cystite|impetigo|conjonctiv\w*|eczema|dermatit\w*|candidose|reflux|herpes|oxyurose|otite|sinusite|verrue|dysmenorrhee|erytheme fessier|hemorroide|aphte|rhinite|acne|nausee|pediculose|poux)\b/.test(safeBlob);
  const preventiveCase = safeCategory === 'voyage' || safeCategory === 'cou' || safeTopic === 'cou' || safeTopic === 'voyage'
    || /\b(prep|ppe|prophylaxie.*vih|contraception hormonale|piqure de tique|lyme|porteur.*valve|prevention.*cardiovasc|statine.*prevention|cessation tabagique|timbre.*fumer)\b/.test(safeBlob);
  const renewalCase = safeIntent === 'renewal' || /prolong\w*|renouvel\w*|depannage/.test(safeBlob);
  const cessationCase = /\b(cessation|cesser|discontinuer|arret\w*\s+(?:de\s+|du\s+|d['’])?(?:traitement|medicament|ordonnance)|tenue de dossier|test negatif)\b/.test(safeBlob);
  const cessationFollowsBillable = cessationCase
    && /\b(prescri\w*|semaglutide|substitu\w*|r30|r31|r37|r38|suite d['’] ?une|concomitan\w*)\b/.test(safeBlob);
  const specializedHfClinic = /clinique\s+specialis\w*.*insuffisance\s+cardiaque/.test(safeBlob);
  const chronicCase = CHRONIC_TOPICS.has(safeTopic)
    || safeIntent === 'chronic-followup'
    || CHRONIC_BLOB_RE.test(safeBlob);
  const explicitPhysician = EXPLICIT_PHYSICIAN_RE.test(safeBlob);
  const autonomousCase = minorAilmentCase || preventiveCase || renewalCase || chronicCase || cessationCase;

const NEGATION_BEFORE_RE = /\b(?:pas\s+de|pas\s+d['’]|sans|aucun(?:e)?|ni|nie|absence\s+de|absence\s+d['’]|no|without|denies|negative\s+for)\s+$/i;

function isKeywordAffirmedInBlob(blob, kwFolded) {
  if (!kwFolded || !blob) return false;
  let idx = blob.indexOf(kwFolded);
  while (idx !== -1) {
    const before = blob.slice(Math.max(0, idx - 24), idx);
    if (!NEGATION_BEFORE_RE.test(before)) return true;
    idx = blob.indexOf(kwFolded, idx + kwFolded.length);
  }
  return false;
}

  const scored = AQPP_CLAIMABILITY_RULES.map((entry) => {
    let score = 0;
    const matchedKeywords = [];

    if (safeTopic && entry.topics.includes(safeTopic)) score += 12;
    if (preventiveCase && entry.code === '31') score += 26;
    if ((safeCategory === 'voyage' || safeCategory === 'cou' || safeTopic === 'cou' || safeTopic === 'voyage') && entry.code === '31') score += 18;
    if (safeIntent === 'renewal' && entry.code === '35') score += 20;
    if (chronicCase && (entry.code === '32' || entry.code === '38')) {
      score += 22;
    }
    if (minorAilmentCase && entry.code === '30') {
      score += 30;
    }
    if (renewalCase && entry.code === '35') {
      score += 28;
    }
    if (cessationCase && entry.code === '38') {
      score += 48;
    }

    for (const kw of entry.keywords) {
      const k = fold(kw);
      if (!k) continue;
      if (isKeywordAffirmedInBlob(safeBlob, k)) {
        score += k.length >= 7 ? 10 : 6;
        if (matchedKeywords.length < 3) matchedKeywords.push(kw);
      }
    }

    if (isVaccination) {
      if (entry.code === '42') score += 80;
      if (entry.code === '31') score = -100;
    }

    // Autonomous pharmacist acts (PEC, dose/therapy adjustment, minor ailment,
    // preventive start, prolongation, cessation) outrank an opinion request unless escalated.
    if (chronicCase && !explicitPhysician) {
      if (entry.code === '32') score += specializedHfClinic ? 5 : 45;
      if (entry.code === '38') score += specializedHfClinic ? 55 : 40;
    }
    if (autonomousCase && !explicitPhysician && entry.code === '10') {
      score -= 45;
    }

    let overrides = null;
    let defaultStatusOverride = null;
    let matchReason = entry.code === '42' && isVaccination
      ? 'Acte vaccinal identifié : Règle 42 applicable selon le PIQ.'
      : matchedKeywords.length
        ? `Mots-clés cliniques repérés : ${matchedKeywords.join(', ')}.`
        : `${entry.rule} — ${entry.title}`;

    if (entry.code === '38' && cessationCase) {
      overrides = {
        decisionTreeId: 'regle-38-cessation',
        decisionSteps: [...PL67_DECISION_TREES['regle-38-cessation'].compactSteps],
      };
      if (cessationFollowsBillable) {
        defaultStatusOverride = 'verify-criteria';
        matchReason = 'Volet cessation (Règle 38) : vérifier si la cessation suit un acte facturable (Règles 30, 31, 37 ou 38) — si oui, cessation non facturable séparément.';
        overrides.conditionsToVerify = [
          'Une cessation suivant un acte facturable (Règles 30, 31, 37 ou 38) n’est PAS admissible à une facturation séparée',
          ...entry.conditionsToVerify.slice(0, 2),
        ];
      } else {
        defaultStatusOverride = 'verify-criteria';
        matchReason = 'Volet cessation (Règle 38) : vérifier initiative du pharmacien, traitement débuté + justification clinique (ou exception 7 j / 90 j) et absence d’acte R30/31/37/38 préalable.';
      }
    } else if (entry.code === '31' && !isMotionSickness && !isListe6241Excluded && !isVaccination) {
      const ctx31 = buildContextualRegle31(safeBlob, safeCategory, safeTopic);
      if (ctx31) {
        matchReason = ctx31.matchReason;
        overrides = { conditionsToVerify: ctx31.conditionsToVerify };
      }
    } else if (entry.code === '32' && specializedHfClinic) {
      defaultStatusOverride = 'non-claimable';
      matchReason = 'Exclusion Règle 32 : suivi en clinique spécialisée d’insuffisance cardiaque — remonter vers la Voie A (Règle 38 / Règle 10 / Référence).';
    }

    return { entry, score, matchReason, defaultStatusOverride, overrides };
  });

  scored.sort((a, b) => b.score - a.score);
  const top = scored.filter((s) => s.score > 0).slice(0, 3);

  if (!top.length) {
    const r41 = AQPP_CLAIMABILITY_RULES.find((r) => r.code === '41');
    const r30 = AQPP_CLAIMABILITY_RULES.find((r) => r.code === '30');
    const r32 = AQPP_CLAIMABILITY_RULES.find((r) => r.code === '32');
    return [
      toOutput(r41, 'verify-criteria', 'Motif général : vérifier critères de consultation pharmacologique (Règle 41).'),
      toOutput(r30, 'verify-criteria', 'Vérifier si problème de santé courant admissible (Règle 30).'),
      toOutput(r32, 'verify-criteria', 'Vérifier si prise en charge d’une maladie chronique ciblée (Règle 32).'),
    ];
  }

  const topCodes = new Set(top.map((item) => item.entry.code));
  const combinableHint = buildCombinableHint(topCodes, chronicCase);
  return top.map((item) => toOutput(
    item.entry,
    item.defaultStatusOverride,
    item.matchReason,
    combinableHint,
    item.overrides,
  ));
}
