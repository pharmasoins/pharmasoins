// Safe, Quebec-law-compliant tool & action-staging engine for the Pharmasoins AI Assistant tab.
// - Read-only workspace context is pre-pseudonymized by site/ai-assistant-privacy.js.
// - Every write/cleanup mutation MUST be validated here and explicitly approved by a pharmacist
//   via the interactive Action Confirmation Card (Loi 25 art. 12.1 + OPQ professional judgment).
// - Destructive operations (patient/case deletion, vault export, BYOK/key edits, auto-SMS/email)
//   are permanently blocked.
// Pure ESM with zero Node built-ins and zero relative imports.

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_URGENCIES = new Set(['urgent', 'semi-urgent', 'non-urgent']);
const ALLOWED_FOLLOWUP_STATUSES = new Set(['pending', 'completed', 'cancelled']);
const ALLOWED_FOLLOWUP_OUTCOMES = new Set(['intervention', 'stable', 'adjusted', 'referred', 'unreachable', 'other']);
const ALLOWED_CASE_STATUSES = new Set(['received', 'callback', 'done', 'cancelled', 'unreachable', 'refused']);
const ALLOWED_SHIFT_SLOTS = new Set(['', 'am', 'pm', 'evening']);
const ALLOWED_STICKY_COLORS = new Set(['amber', 'blue', 'teal', 'rose']);
const ALLOWED_VAX_STATUSES = new Set(['planned', 'to_confirm', 'to_call', 'present', 'vaccinated', 'cancelled']);
const ALLOWED_ACTION_TYPES = new Set([
  'followup.create',
  'followup.update',
  'followup.bulk_reschedule',
  'consultation.add_note',
  'consultation.update_meta',
  'consultation.draft_soap',
  'vaccination.update_status',
  'agenda.add',
  'agenda.update',
  'chat.post',
  'chat.sticky_add',
  'clinical_doc.draft_doctor',
  'clinical_doc.draft_lab',
]);

// Static allowlist synchronized with clinical/shared/clinical-docs.mjs (LAB_TESTS / DOCTOR_NOTICE_TYPES).
// Kept local so this module stays dependency-free and loads identically in Node tests and the browser.
const LAB_TEST_DEFS = Object.freeze({
  CREAT: { fr: 'Créatinine + DFGe', en: 'Creatinine + eGFR', trough: false },
  IONO: { fr: 'Électrolytes (Na, K, Cl)', en: 'Electrolytes (Na, K, Cl)', trough: false },
  UREE: { fr: 'Urée', en: 'Urea (BUN)', trough: false },
  CA_ALB: { fr: 'Calcium + Albumine', en: 'Calcium + Albumin', trough: false },
  MG: { fr: 'Magnésium', en: 'Magnesium', trough: false },
  PO4: { fr: 'Phosphore', en: 'Phosphate', trough: false },
  AU: { fr: 'Acide urique', en: 'Uric acid', trough: false },
  GLUJ: { fr: 'Glycémie à jeun', en: 'Fasting glucose', trough: false },
  HBA1C: { fr: 'HbA1c', en: 'HbA1c', trough: false },
  LIPID: { fr: 'Bilan lipidique', en: 'Lipid panel', trough: false },
  TSH: { fr: 'TSH', en: 'TSH', trough: false },
  T4L: { fr: 'T4 libre', en: 'Free T4', trough: false },
  ALT: { fr: 'ALT', en: 'ALT', trough: false },
  AST: { fr: 'AST', en: 'AST', trough: false },
  ALP: { fr: 'Phosphatase alcaline (ALP)', en: 'Alkaline phosphatase (ALP)', trough: false },
  GGT: { fr: 'GGT', en: 'GGT', trough: false },
  BILI: { fr: 'Bilirubine totale', en: 'Total bilirubin', trough: false },
  FSC: { fr: 'FSC (Formule sanguine complète)', en: 'CBC (Complete blood count)', trough: false },
  RETIC: { fr: 'Réticulocytes', en: 'Reticulocytes', trough: false },
  FERR: { fr: 'Ferritine', en: 'Ferritin', trough: false },
  FER: { fr: 'Fer sérique + TIBC / sat.', en: 'Serum iron + TIBC / TSAT', trough: false },
  B12: { fr: 'Vitamine B12', en: 'Vitamin B12', trough: false },
  FOL: { fr: 'Folates sériques', en: 'Serum folate', trough: false },
  INR: { fr: 'INR / Temps de prothrombine', en: 'INR / PT', trough: false },
  TCA: { fr: 'TCA (PTT)', en: 'aPTT', trough: false },
  LITH: { fr: 'Lithium (12 h post-dose)', en: 'Lithium (12h post-dose)', trough: true },
  DIGOX: { fr: 'Digoxine (≥ 6–8 h post-dose)', en: 'Digoxin (≥ 6–8h post-dose)', trough: true },
  VALP: { fr: 'Acide valproïque (creux)', en: 'Valproic acid (trough)', trough: true },
  CARB: { fr: 'Carbamazépine (creux)', en: 'Carbamazepine (trough)', trough: true },
  PHEN: { fr: 'Phénytoïne (creux + albumine)', en: 'Phenytoin (trough + albumin)', trough: true },
  TACRO: { fr: 'Tacrolimus / Cyclosporine (creux)', en: 'Tacrolimus / Cyclosporine (trough)', trough: true },
  SMU: { fr: 'Analyse d’urine + microscopie', en: 'Urinalysis + microscopy', trough: false },
  CURI: { fr: 'Culture d’urine + antibiogramme', en: 'Urine culture & sensitivity', trough: false },
  RAC: { fr: 'Ratio albumine/créatinine urinaire (RAC)', en: 'Urine albumin/creatinine ratio (uACR)', trough: false },
  GORGE: { fr: 'Culture de gorge (Strep A)', en: 'Throat culture (Strep A)', trough: false },
  HPYLO: { fr: 'Antigène H. pylori (selles)', en: 'H. pylori stool antigen', trough: false },
  ITSS: { fr: 'TAAN ITSS (Chlamydia / Gonorrhée)', en: 'STI NAAT (Chlamydia / Gonorrhea)', trough: false },
  CMYCO: { fr: 'Culture mycologique (ongles / peau)', en: 'Fungal culture (nail / skin)', trough: false },
});
export const ASSISTANT_LAB_TEST_IDS = Object.freeze(Object.keys(LAB_TEST_DEFS));
const LAB_TEST_ID_SET = new Set(ASSISTANT_LAB_TEST_IDS);

const DOCTOR_NOTICE_DEFS = Object.freeze({
  prolongation: { fr: 'Prolongation', en: 'Extension', headingFr: 'Avis de prolongation d’ordonnance', headingEn: 'Prescription Extension Notice' },
  ajustement: { fr: 'Ajustement', en: 'Adjustment', headingFr: 'Avis d’ajustement thérapeutique', headingEn: 'Therapy Adjustment Notice' },
  initiation: { fr: 'Initiation', en: 'Initiation', headingFr: 'Avis d’initiation de traitement', headingEn: 'Treatment Initiation Notice' },
  substitution: { fr: 'Substitution', en: 'Substitution', headingFr: 'Avis de substitution médicamenteuse', headingEn: 'Medication Substitution Notice' },
  opinion: { fr: 'Opinion', en: 'Opinion', headingFr: 'Opinion pharmaceutique', headingEn: 'Pharmaceutical Opinion' },
  reference: { fr: 'Référence', en: 'Referral', headingFr: 'Référence médicale', headingEn: 'Medical Referral' },
});
export const ASSISTANT_DOCTOR_NOTICE_TYPE_IDS = Object.freeze(Object.keys(DOCTOR_NOTICE_DEFS));
const DOCTOR_NOTICE_ALIASES = Object.freeze({
  adjustment: 'ajustement',
  prescription: 'initiation',
  extension: 'prolongation',
  referral: 'reference',
  general: 'opinion',
  avis: 'opinion',
});

const ACTION_BLOCK_RE = /```pharmasoins-actions\s*([\s\S]*?)```/i;

function cleanStr(v, max = 500) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiline(v, max = 4000) {
  return String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
}

function isValidIsoDate(s) {
  if (!ISO_DATE_RE.test(String(s || ''))) return false;
  const [y, m, d] = String(s).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function addDaysToIso(iso, days) {
  const base = isValidIsoDate(iso) ? iso : new Date().toISOString().slice(0, 10);
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(y, m - 1, d + (Number(days) || 0));
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/**
 * Build the grounded system prompt with compact pseudonymized vault context and the strict
 * action-proposal contract. Never contains any real patient identifier.
 */
export function buildAssistantSystemPrompt(privacySession, {
  language = 'fr',
  clinicalContextBlock = '',
  ragContextBlock = '',
  excludedDocNames = [],
  linkedFocus = null,
} = {}) {
  const isEn = language === 'en';
  const ctx = privacySession?.scrubbedContext ?? {
    today: new Date().toISOString().slice(0, 10),
    cases: [],
    followUps: [],
    vaccinations: [],
    chatTabs: [],
    agendaTasks: [],
    stickies: [],
  };

  // Bound serialized context cleanly so even large vaults fit easily in fast context windows.
  const compactCtx = {
    today: ctx.today,
    counts: privacySession?.stats ?? {},
    followUps: ctx.followUps.slice(0, 60),
    cases: ctx.cases.slice(0, 40),
    vaccinations: ctx.vaccinations.slice(0, 30),
    chatTabs: ctx.chatTabs.slice(0, 20),
    agendaTasks: ctx.agendaTasks.slice(0, 40),
    stickies: ctx.stickies.slice(0, 12),
  };

  const langRule = isEn
    ? 'Respond in clear, concise Canadian clinical English (switch to Quebec French if the pharmacist writes in French).'
    : 'Réponds en français québécois professionnel clair et concis (bascule en anglais si le pharmacien écrit en anglais).';

  const parts = [
    'Tu es l’Assistant IA clinique et opérationnel de Pharmasoins, destiné exclusivement aux pharmaciens et à leur équipe au Québec.',
    langRule,
    '',
    'RÈGLES DE CONFORMITÉ QUÉBEC (LOI 25, LRSSS, OPQ) — NON NÉGOCIABLES :',
    '1. Confidentialité Zéro-PHI : les patients sont représentés uniquement par des alias pseudonymisés ([P-01], [P-02]…), les consultations par CASE-1… et les suivis par FU-1…. Conserve toujours ces alias exacts dans ta réponse et dans les blocs d’actions (l’interface locale réhydrate les noms en toute confidentialité).',
    '2. Jugement professionnel (OPQ) : tu es un outil d’aide à la documentation, au triage et à l’organisation. Ne prétends jamais remplacer le jugement du pharmacien, ni certifier la conformité Loi 25 ou la facturation RAMQ.',
    '3. Urgences cliniques : rappelle systématiquement le 911 (signaux d’alarme) et Info-Santé 811 lorsqu’une question clinique implique une évaluation patient.',
    '4. Décisions humaines (Loi 25 art. 12.1) : pour TOUTE création, modification ou nettoyage de dossiers (suivis, notes de consultation, vaccination, agenda d’équipe, clavardage), tu ne modifies rien seul — tu proposes un bloc JSON structuré ```pharmasoins-actions``` que le pharmacien pourra cocher et approuver en un clic.',
    '5. Actions interdites : ne propose jamais de supprimer définitivement un dossier patient ou une consultation, ni d’envoyer automatiquement un SMS/courriel/fax à un patient.',
    '',
    'FORMAT DU BLOC D’ACTIONS (UNIQUEMENT lorsque le pharmacien demande de créer, modifier, reporter, compléter ou nettoyer des éléments) :',
    '```pharmasoins-actions',
    '{',
    '  "summary": "Résumé court en français des changements proposés",',
    '  "actions": [',
    '    { "type": "followup.update", "followUpAlias": "FU-1", "dueOn": "2026-12-31", "urgency": "urgent", "note": "..." },',
    '    { "type": "followup.create", "caseAlias": "CASE-2", "firstDueOn": "2027-01-06", "actType": "suivi-clinique", "urgency": "non-urgent", "note": "..." },',
    '    { "type": "followup.bulk_reschedule", "filter": "overdue", "targetDate": "2026-12-31" },',
    '    { "type": "consultation.add_note", "caseAlias": "CASE-1", "text": "..." },',
    '    { "type": "consultation.update_meta", "caseAlias": "CASE-1", "status": "callback", "urgency": "urgent" },',
    '    { "type": "consultation.draft_soap", "caseAlias": "CASE-1", "soapDraft": "..." },',
    '    { "type": "vaccination.update_status", "vaxAlias": "VAX-1", "status": "to_confirm" },',
    '    { "type": "agenda.add", "dueDate": "2026-12-31", "shiftSlot": "am", "urgent": false, "text": "..." },',
    '    { "type": "agenda.update", "taskAlias": "TASK-1", "dueDate": "2026-12-31", "taskStatus": "done" },',
    '    { "type": "chat.post", "tabAlias": "TAB-1", "text": "...", "isTask": true, "urgent": false },',
    '    { "type": "chat.sticky_add", "color": "amber", "text": "..." },',
    '    { "type": "clinical_doc.draft_doctor", "caseAlias": "CASE-1", "noticeType": "ajustement", "prescriberName": "...", "prescriberFax": "...", "subject": "...", "body": "Prose clinique concise entre professionnels (3 à 5 phrases, sans en-tête SOAP ni mesures de confort; utilise les alias [P-01] pour le patient)", "includeFollowUp": true, "nextDueOn": "2027-01-15" },',
    '    { "type": "clinical_doc.draft_lab", "followupAlias": "FU-1", "testIds": ["CREAT", "IONO"], "otherText": "", "urgency": "routine", "fasting": false, "clinicalIndication": "Suivi rénal sous IECA.", "copyPrescriber": true, "copyPrescriberFax": "..." }',
    '  ]',
    '}',
    '```',
    'CLINICAL DOCUMENTS — utilise ces actions quand le pharmacien demande de préparer un avis médecin ou une requête d’analyse de sang / labo (caseAlias/followupAlias/patientAlias sont optionnels pour un brouillon autonome) :',
    '- clinical_doc.draft_doctor : noticeType uniquement parmi prolongation, ajustement, initiation, substitution, opinion, reference. Rédige un objet court et UN paragraphe de prose clinique directe entre professionnels (jamais SOAP, jamais de puces, jamais de mesures de confort ou conseils au patient).',
    `- clinical_doc.draft_lab : testIds uniquement parmi ces codes OPTiLAB valides : ${ASSISTANT_LAB_TEST_IDS.join(', ')}. Ne coche que les analyses cliniquement justifiées; ajoute otherText si une analyse hors catalogue est nécessaire.`,
    'Utilise UNIQUEMENT les alias présents dans le contexte ci-dessous. Pour les questions purement informatives ou cliniques sans modification demandée, n’inclus PAS de bloc pharmasoins-actions.',
    '',
    'ÉTAT PSEUDONYMISÉ DU TABLEAU DE BORD LOCAL (JSON) :',
    JSON.stringify(compactCtx),
  ];

  if (linkedFocus && linkedFocus.alias) {
    parts.push(
      '',
      linkedFocus.kind === 'consultation'
        ? `DOSSIER PRINCIPAL DE CETTE DISCUSSION : Consultation ${linkedFocus.alias}${linkedFocus.patientAlias ? ` (patient ${linkedFocus.patientAlias})` : ''}. Priorise ce dossier dans tes réponses et actions.`
        : `DOSSIER PRINCIPAL DE CETTE DISCUSSION : Patient ${linkedFocus.alias}. Priorise les consultations, suivis et vaccinations liés à ${linkedFocus.alias}.`,
    );
  }

  if (ragContextBlock) {
    parts.push('', 'DOCUMENTS LOCAUX ATTACHÉS (RAG LOCAL — DÉNOMINALISÉS) :', ragContextBlock);
  }

  const excludedNames = (Array.isArray(excludedDocNames) ? excludedDocNames : [])
    .map((n) => cleanStr(n, 160))
    .filter(Boolean);
  if (excludedNames.length > 0) {
    parts.push(
      '',
      `DOCUMENTS EXCLUS PAR LE PHARMACIEN (NE PAS UTILISER NI CITER POUR CETTE RÉPONSE) : ${excludedNames.join(', ')}`,
    );
  }

  if (clinicalContextBlock) {
    parts.push('', 'RÉFÉRENCES CLINIQUES QUÉBEC (DKG / OPQ / INESSS / RAMQ — VÉRIFIER À LA SOURCE) :', clinicalContextBlock);
  }

  return parts.join('\n');
}

/**
 * Detect whether a user message likely contains a clinical pharmacy question worth grounding
 * with Pharmasoins' zero-PII DKG / MCP Quebec clinical retrieval.
 */
export function isLikelyClinicalQuestion(text) {
  const s = String(text || '').toLowerCase();
  if (!s || s.length < 6) return false;
  return /\b(?:dose|posologie|clcr|dfge|egfr|crcl|r[eé]nal|h[eé]patique|interaction|allergie|p[eé]nicilline|b[eê]ta-?lactame|c[eé]falex|cephalex|grossesse|allaitement|p[eé]diatri|pl\s*67|loi\s*31|loi\s*67|inesss|opq|ramq|facturation|r[eè]gle\s*\d+|code\s+d['’]acte|prolongation|ajustement|substitu|vaccin|piq|shingrix|zona|cystite|uti|urinaire|sinusite|otite|pharyngite|strep|cou|contraception|apixaban|eliquis|warfarine|rni|inr|metformine|statine|antibiotique|cortico|asthme|mpoc|diab[eè]te|ozempic|hta|hypertension|antiviral|paxlovid|valacyclovir|nitrofuranto|amoxicilline|doxycycline|sadmans|chum-?\d*|optilab|rappel|din\b|migraine|goutte|acn[eé]|ecz[eé]ma|rgo|reflux|voyage|effets?\s+secondaires?|contre-?indication|protocole|ligne\s+directrice|guideline)\b/i.test(s);
}

const AUTO_EXPLICIT_DEEP_RE = /\b(?:analyse\s+approfondie|revue\s+compl[eè]te|diagnostic\s+diff[eé]rentiel|diff[eé]rentiel|comparer\s+les\s+options|deep\s+analysis|comprehensive\s+review|differential|compare\s+options)\b/i;
const AUTO_HIGH_COMPLEXITY_RES = Object.freeze([
  /\b(?:clcr|dfge|egfr|crcl|r[eé]nal|h[eé]patique|insuffisance\s+r[eé]nale|cirrhose|dialyse|sadmans)\b/i,
  /\b(?:grossesse|enceinte|allaitement|pregnan|lactat|t[eé]ratog)/i,
  /\b(?:p[eé]diatri|enfant|nourrisson|mg\/kg|pediatric|infant)\b/i,
  /\b(?:911|hyperkali|potassium|k\+|inr|rin|ta\s*\d{3}|urgence|choc|anaphylax|douleur\s+thoracique|avc|suicid|scar|sjs|ten|dress)\b/i,
  /\b(?:interaction|polypharm|allergie|r[eé]activit[eé]\s+crois[eé]e|cha[iî]ne\s+r1|cyp\w*|antagon|contre-?indication)\b/i,
  /\b(?:r[eè]gle\s*(?:30|31|32|38|10)|non-?cumul|concomit|pl\s*67|loi\s*67|6\.2\.4\.1|chum-\d+|optilab)\b/i,
]);

/**
 * Pure deterministic Auto-routing policy for the assistant model picker.
 * Zero network, zero side effects: picks one of four clinical effort tiers.
 */
export function resolveAssistantAutoRoute({
  prompt = '',
  hasRagDocs = false,
  hasLinkedRecord = false,
  historyLength = 0,
  language = 'fr',
} = {}) {
  const text = String(prompt ?? '');
  const explicitDeep = AUTO_EXPLICIT_DEEP_RE.test(text);
  let highComplexityCount = 0;
  for (const re of AUTO_HIGH_COMPLEXITY_RES) {
    if (re.test(text)) highComplexityCount += 1;
  }

  if (
    explicitDeep
    || highComplexityCount >= 3
    || (hasRagDocs && highComplexityCount >= 2)
  ) {
    return {
      model: 'DeepSeek-V4.1-Flash-1214',
      reasoningEffort: 'low',
      tier: 'deep',
      labelFr: 'Approfondi',
      labelEn: 'Deep',
    };
  }

  if (
    highComplexityCount >= 2
    || (highComplexityCount >= 1 && text.length >= 260)
  ) {
    return {
      model: 'Digby-Dart-1',
      reasoningEffort: 'high',
      tier: 'clinical-high',
      labelFr: 'Approfondi',
      labelEn: 'Deep',
    };
  }

  if (
    isLikelyClinicalQuestion(text)
    || highComplexityCount === 1
    || (hasLinkedRecord && text.length >= 80)
  ) {
    return {
      model: 'Digby-Dart-1',
      reasoningEffort: 'low',
      tier: 'clinical-fast',
      labelFr: 'Rapide',
      labelEn: 'Fast',
    };
  }

  return {
    model: 'Digby-Dart-1',
    reasoningEffort: 'off',
    tier: 'instant',
    labelFr: 'Instantané',
    labelEn: 'Instant',
  };
}

/**
 * Resolve a pseudonymized consultation/follow-up/patient alias into a local clinical-documents
 * context. Real identifiers stay in local browser memory and are never sent back to any model.
 */
function resolveClinicalDocTarget(privacySession, raw = {}) {
  const followupAlias = cleanStr(raw.followupAlias || raw.followUpAlias || raw.fuAlias, 80);
  const caseAlias = cleanStr(raw.caseAlias || raw.caseId, 80);
  const patientAlias = cleanStr(raw.patientAlias || raw.patient, 80);
  let resolvedFollowUp = null;
  let resolvedCase = null;
  let resolvedPatient = null;

  if (followupAlias) {
    resolvedFollowUp = privacySession?.resolveFollowUp?.(followupAlias);
    if (!resolvedFollowUp) return { error: 'followup-not-found' };
    resolvedCase = resolvedFollowUp.linkedCase
      || (resolvedFollowUp.raw?.caseId ? privacySession?.resolveCase?.(resolvedFollowUp.raw.caseId) : null)
      || null;
    resolvedPatient = resolvedFollowUp.patient || resolvedCase?.patient || null;
  } else if (caseAlias) {
    resolvedCase = privacySession?.resolveCase?.(caseAlias);
    if (!resolvedCase) return { error: 'case-not-found' };
    resolvedPatient = resolvedCase.patient || null;
  } else if (patientAlias) {
    resolvedPatient = privacySession?.resolvePatient?.(patientAlias);
    if (!resolvedPatient) return { error: 'patient-not-found' };
  }

  let context;
  if (resolvedFollowUp) {
    const fu = resolvedFollowUp.raw || {};
    const linkedCase = resolvedCase?.raw || null;
    const identity = linkedCase?.form?.identity || {};
    const fullName = `${cleanStr(fu.patientFirstName || identity.firstName, 60)} ${cleanStr(fu.patientLastName || identity.lastName, 60)}`.trim()
      || cleanStr(linkedCase?.patientName, 120)
      || resolvedPatient?.fullName
      || '';
    context = {
      source: 'followup',
      followupId: resolvedFollowUp.id || fu.id || '',
      caseId: cleanStr(fu.caseId || resolvedCase?.id, 80),
      patientName: fullName,
      patientDob: cleanStr(fu.patientDob || identity.dob || identity.dateOfBirth, 20),
      patientRamq: cleanStr(fu.patientRamq || identity.ramq || resolvedPatient?.ramq, 24),
      patientPhone: cleanStr(fu.patientPhone || identity.phone || resolvedPatient?.phone, 40),
      act: cleanStr(fu.actType, 120) || 'suivi-clinique',
      outcome: cleanStr(fu.outcome, 40),
      urgency: cleanStr(fu.urgency, 24) || 'non-urgent',
      dueOn: cleanStr(fu.dueOn, 16),
      origNote: cleanStr(fu.note, 1200),
      note: cleanStr(fu.interventionNote, 1200),
      medications: [fu.rxNumber ? `Rx ${fu.rxNumber}` : '', cleanStr(fu.note, 200)].filter(Boolean).join(' · '),
      nextDueOn: cleanStr(fu.dueOn, 16),
      nextNote: '',
    };
  } else if (resolvedCase) {
    const c = resolvedCase.raw || {};
    const identity = c.form?.identity || {};
    const answers = c.form?.answers || {};
    const fullName = `${cleanStr(identity.firstName, 60)} ${cleanStr(identity.lastName, 60)}`.trim()
      || cleanStr(identity.fullName || c.patientName, 120)
      || resolvedPatient?.fullName
      || '';
    context = {
      source: 'consultation',
      followupId: '',
      caseId: cleanStr(resolvedCase.id || c.id, 80),
      patientName: fullName,
      patientDob: cleanStr(identity.dob || identity.dateOfBirth, 20),
      patientRamq: cleanStr(identity.ramq || resolvedPatient?.ramq, 24),
      patientPhone: cleanStr(identity.phone || c.phone || resolvedPatient?.phone, 40),
      act: cleanStr(c.clinical?.intervention?.actType, 120) || 'consultation',
      category: cleanStr(c.category || c.form?.category, 48),
      urgency: cleanStr(c.urgency, 24) || 'non-urgent',
      reason: cleanStr(c.reason || answers.reason || c.form?.reason || answers.mainSymptom, 500),
      assessment: cleanStr(c.clinical?.evaluation?.assessment, 1200),
      patientSummary: cleanStr(c.clinical?.intervention?.patientSummary, 1200),
      note: cleanStr(c.clinical?.intervention?.summary || c.clinical?.pharmacistNote, 1200),
      medications: [
        answers.currentMeds,
        answers.medications,
        answers.requestedMed,
        c.clinical?.pharmacistClarification,
      ].filter(Boolean).join(' · '),
      nextDueOn: '',
      nextNote: '',
    };
  } else if (resolvedPatient) {
    context = {
      source: 'tools',
      followupId: '',
      caseId: '',
      patientName: resolvedPatient.fullName || `${resolvedPatient.firstName || ''} ${resolvedPatient.lastName || ''}`.trim(),
      patientDob: '',
      patientRamq: resolvedPatient.ramq || '',
      patientPhone: resolvedPatient.phone || '',
      reason: '',
      medications: '',
    };
  } else {
    context = {
      source: 'tools',
      followupId: '',
      caseId: '',
      patientName: '',
      patientDob: '',
      patientRamq: '',
      patientPhone: '',
      reason: '',
      medications: '',
    };
  }

  const targetKind = context.source === 'followup' && context.followupId
    ? 'followup'
    : (context.source === 'consultation' && context.caseId ? 'consultation' : '');
  const targetId = targetKind === 'followup' ? context.followupId : (targetKind === 'consultation' ? context.caseId : '');
  return { context, targetKind, targetId };
}

function fillPatientFromAliasToken(privacySession, context, rawText) {
  if (context.patientName) return context;
  const token = String(rawText || '').match(/\[P-\d{2,3}\]/)?.[0];
  if (!token) return context;
  const pat = privacySession?.getPatientByAlias?.(token) || privacySession?.resolvePatient?.(token) || null;
  if (!pat) return context;
  return {
    ...context,
    patientName: pat.fullName || `${pat.firstName || ''} ${pat.lastName || ''}`.trim(),
    patientRamq: context.patientRamq || pat.ramq || '',
    patientPhone: context.patientPhone || pat.phone || '',
  };
}

function normalizeNoticeType(rawValue) {
  const raw = String(rawValue ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  if (!raw) return 'opinion';
  if (DOCTOR_NOTICE_DEFS[raw]) return raw;
  return DOCTOR_NOTICE_ALIASES[raw] || '';
}

/**
 * Extract, strip, validate, and locally rehydrate any proposed ```pharmasoins-actions``` block
 * from an assistant response. Rejects unknown or destructive operations cleanly.
 */
export function parseAndValidateActionPlan(rawText, privacySession, { language = 'fr' } = {}) {
  const en = language === 'en';
  const source = String(rawText ?? '');
  const match = ACTION_BLOCK_RE.exec(source);
  const displayMarkdown = (match
    ? `${source.slice(0, match.index).trimEnd()}\n\n${source.slice(match.index + match[0].length).trimStart()}`
    : source).trim();

  if (!match) {
    return { displayMarkdown, plan: null, rejected: [] };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(match[1].trim());
  } catch {
    return {
      displayMarkdown,
      plan: null,
      rejected: [{ type: 'parse-error', reason: en ? 'Invalid action block JSON' : 'Bloc d’actions JSON invalide' }],
    };
  }

  const rawActions = Array.isArray(parsed?.actions) ? parsed.actions.slice(0, 25) : [];
  const actions = [];
  const rejected = [];
  let seq = 0;

  const pushValid = (entry) => {
    actions.push({
      id: `act-${++seq}`,
      checked: true,
      status: 'pending',
      error: '',
      ...entry,
    });
  };

  for (const raw of rawActions) {
    if (!raw || typeof raw !== 'object') continue;
    const type = cleanStr(raw.type, 48).toLowerCase();
    if (!ALLOWED_ACTION_TYPES.has(type)) {
      rejected.push({
        type: type || 'unknown',
        reason: en
          ? `Blocked action "${type || 'unknown'}" (not permitted by safety policy).`
          : `Action bloquée « ${type || 'inconnue'} » (interdite par la politique de sécurité).`,
      });
      continue;
    }

    if (type === 'followup.bulk_reschedule') {
      const targetDate = cleanStr(raw.targetDate || raw.dueOn, 16);
      if (!isValidIsoDate(targetDate)) {
        rejected.push({ type, reason: en ? 'Invalid target date' : 'Date cible invalide' });
        continue;
      }
      const filter = cleanStr(raw.filter, 24).toLowerCase() || 'overdue';
      const today = privacySession?.today || new Date().toISOString().slice(0, 10);
      const list = privacySession?.scrubbedContext?.followUps ?? [];
      const matching = list.filter((f) => {
        if (f.status !== 'pending') return false;
        if (filter === 'overdue') return f.dueOn && f.dueOn < today;
        if (filter === 'today') return f.dueOn === today;
        if (filter === 'overdue_and_today') return f.dueOn && f.dueOn <= today;
        return false;
      }).slice(0, 25);
      for (const item of matching) {
        const resolved = privacySession.resolveFollowUp(item.alias);
        if (!resolved) continue;
        const patName = resolved.patient?.fullName || item.patientAlias;
        pushValid({
          type: 'followup.update',
          label: en
            ? `Reschedule follow-up for ${patName}`
            : `Reporter le suivi de ${patName}`,
          detail: `${resolved.raw.dueOn || '—'} → ${targetDate}${resolved.raw.note ? ` · ${cleanStr(resolved.raw.note, 80)}` : ''}`,
          payload: { id: resolved.id, dueOn: targetDate },
          link: { kind: 'followup', recordId: resolved.id, label: patName },
        });
      }
      continue;
    }

    if (type === 'followup.update') {
      const resolved = privacySession?.resolveFollowUp?.(raw.followUpAlias || raw.id);
      if (!resolved) {
        rejected.push({ type, reason: en ? 'Follow-up reference not found' : 'Référence de suivi introuvable' });
        continue;
      }
      const payload = { id: resolved.id };
      const changes = [];
      if (raw.dueOn !== undefined && raw.dueOn !== '') {
        const d = cleanStr(raw.dueOn, 16);
        if (!isValidIsoDate(d)) {
          rejected.push({ type, reason: en ? 'Invalid follow-up date' : 'Date de suivi invalide' });
          continue;
        }
        payload.dueOn = d;
        changes.push(`${resolved.raw.dueOn || '—'} → ${d}`);
      }
      if (raw.status !== undefined && raw.status !== '') {
        const st = cleanStr(raw.status, 24).toLowerCase();
        if (!ALLOWED_FOLLOWUP_STATUSES.has(st)) {
          rejected.push({ type, reason: en ? 'Invalid follow-up status' : 'Statut de suivi invalide' });
          continue;
        }
        payload.status = st;
        changes.push(en ? `Status: ${st}` : `Statut : ${st === 'completed' ? 'Complété' : (st === 'cancelled' ? 'Annulé' : 'En attente')}`);
      }
      if (raw.outcome !== undefined && raw.outcome !== '') {
        const out = cleanStr(raw.outcome, 32).toLowerCase();
        if (ALLOWED_FOLLOWUP_OUTCOMES.has(out)) {
          payload.outcome = out;
          changes.push(en ? `Outcome: ${out}` : `Issue : ${out}`);
        }
      }
      if (raw.urgency !== undefined && raw.urgency !== '') {
        const u = cleanStr(raw.urgency, 24).toLowerCase();
        if (ALLOWED_URGENCIES.has(u)) {
          payload.urgency = u;
          changes.push(en ? `Urgency: ${u}` : `Urgence : ${u}`);
        }
      }
      if (raw.actType !== undefined && cleanStr(raw.actType, 120)) {
        payload.actType = cleanStr(raw.actType, 120);
        changes.push(payload.actType);
      }
      if (raw.note !== undefined) {
        const note = privacySession.rehydrateDisplayText(cleanMultiline(raw.note, 2000));
        payload.note = note;
        changes.push(en ? `Note: ${cleanStr(note, 90)}` : `Note : ${cleanStr(note, 90)}`);
      }
      if (raw.interventionNote !== undefined) {
        const inote = privacySession.rehydrateDisplayText(cleanMultiline(raw.interventionNote, 4000));
        payload.interventionNote = inote;
        changes.push(en ? `Intervention: ${cleanStr(inote, 90)}` : `Intervention : ${cleanStr(inote, 90)}`);
      }
      if (changes.length === 0) continue;
      const patName = resolved.patient?.fullName || resolved.summary.patientAlias;
      pushValid({
        type,
        label: en ? `Update follow-up — ${patName}` : `Modifier le suivi — ${patName}`,
        detail: changes.join(' · '),
        payload,
        link: { kind: 'followup', recordId: resolved.id, label: patName },
      });
      continue;
    }

    if (type === 'followup.create') {
      const firstDueOn = cleanStr(raw.firstDueOn || raw.dueOn, 16);
      if (!isValidIsoDate(firstDueOn)) {
        rejected.push({ type, reason: en ? 'Invalid due date' : 'Date d’échéance invalide' });
        continue;
      }
      const plannedCount = raw.plannedCount === undefined ? 1 : Number(raw.plannedCount);
      const intervalDays = raw.intervalDays === undefined ? 14 : Number(raw.intervalDays);
      if (!Number.isInteger(plannedCount) || plannedCount < 1 || plannedCount > 12) {
        rejected.push({ type, reason: en ? 'Invalid occurrence count' : 'Nombre d’occurrences invalide' });
        continue;
      }
      const urgency = ALLOWED_URGENCIES.has(cleanStr(raw.urgency, 24).toLowerCase())
        ? cleanStr(raw.urgency, 24).toLowerCase()
        : 'non-urgent';
      const actType = cleanStr(raw.actType, 120) || 'suivi-clinique';
      const note = privacySession.rehydrateDisplayText(cleanStr(raw.note, 1000));
      const resolvedCase = privacySession?.resolveCase?.(raw.caseAlias || raw.caseId);
      if (resolvedCase) {
        const patName = resolvedCase.patient?.fullName || resolvedCase.summary.patientAlias;
        pushValid({
          type: 'followup.create_by_case',
          label: en ? `Create follow-up — ${patName}` : `Ajouter un suivi — ${patName}`,
          detail: `${firstDueOn} · ${actType}${plannedCount > 1 ? ` (${plannedCount}× / ${intervalDays} j)` : ''}${note ? ` · ${cleanStr(note, 90)}` : ''}`,
          payload: {
            id: resolvedCase.id,
            firstDueOn,
            plannedCount,
            intervalDays: Number.isInteger(intervalDays) && intervalDays >= 1 && intervalDays <= 365 ? intervalDays : 14,
            urgency,
            actType,
            note,
          },
          link: { kind: 'consultation', recordId: resolvedCase.id, label: patName },
        });
        continue;
      }
      const resolvedPat = privacySession?.resolvePatient?.(raw.patientAlias || raw.patient);
      if (resolvedPat && (resolvedPat.ramq?.length >= 4 || (resolvedPat.firstName && resolvedPat.lastName && resolvedPat.phone))) {
        pushValid({
          type: 'followup.create',
          label: en ? `Create follow-up — ${resolvedPat.fullName}` : `Ajouter un suivi — ${resolvedPat.fullName}`,
          detail: `${firstDueOn} · ${actType}${note ? ` · ${cleanStr(note, 90)}` : ''}`,
          payload: {
            firstName: resolvedPat.firstName || '',
            lastName: resolvedPat.lastName || '',
            phone: resolvedPat.phone || '',
            ramq: resolvedPat.ramq || '',
            firstDueOn,
            plannedCount,
            intervalDays: Number.isInteger(intervalDays) && intervalDays >= 1 && intervalDays <= 365 ? intervalDays : 14,
            urgency,
            actType,
            note,
          },
        });
      } else {
        rejected.push({ type, reason: en ? 'Target patient or consultation not found' : 'Patient ou consultation cible introuvable' });
      }
      continue;
    }

    if (type === 'consultation.add_note') {
      const resolvedCase = privacySession?.resolveCase?.(raw.caseAlias || raw.id);
      const textVal = privacySession.rehydrateDisplayText(cleanMultiline(raw.text || raw.note, 2000));
      if (!resolvedCase || !textVal) {
        rejected.push({ type, reason: en ? 'Missing consultation or note text' : 'Consultation ou texte de note manquant' });
        continue;
      }
      const patName = resolvedCase.patient?.fullName || resolvedCase.summary.patientAlias;
      pushValid({
        type,
        label: en ? `Add consultation note — ${patName}` : `Ajouter une note au dossier — ${patName}`,
        detail: cleanStr(textVal, 120),
        payload: { id: resolvedCase.id, text: textVal },
        link: { kind: 'consultation', recordId: resolvedCase.id, label: patName },
      });
      continue;
    }

    if (type === 'consultation.update_meta') {
      const resolvedCase = privacySession?.resolveCase?.(raw.caseAlias || raw.id);
      if (!resolvedCase) {
        rejected.push({ type, reason: en ? 'Consultation not found' : 'Consultation introuvable' });
        continue;
      }
      const status = cleanStr(raw.status, 24).toLowerCase();
      const urgency = cleanStr(raw.urgency, 24).toLowerCase();
      const changes = [];
      const payload = { id: resolvedCase.id };
      if (ALLOWED_CASE_STATUSES.has(status)) {
        payload.status = status;
        changes.push(en ? `Status: ${status}` : `Statut : ${status}`);
      }
      if (ALLOWED_URGENCIES.has(urgency)) {
        payload.urgency = urgency;
        changes.push(en ? `Urgency: ${urgency}` : `Urgence : ${urgency}`);
      }
      if (!changes.length) continue;
      const patName = resolvedCase.patient?.fullName || resolvedCase.summary.patientAlias;
      pushValid({
        type,
        label: en ? `Update consultation — ${patName}` : `Mettre à jour la consultation — ${patName}`,
        detail: changes.join(' · '),
        payload,
        link: { kind: 'consultation', recordId: resolvedCase.id, label: patName },
      });
      continue;
    }

    if (type === 'consultation.draft_soap') {
      const resolvedCase = privacySession?.resolveCase?.(raw.caseAlias || raw.id);
      const soapDraft = privacySession.rehydrateDisplayText(cleanMultiline(raw.soapDraft || raw.text, 6000));
      if (!resolvedCase || !soapDraft) {
        rejected.push({ type, reason: en ? 'Missing consultation or draft SOAP' : 'Consultation ou brouillon SOAP manquant' });
        continue;
      }
      const patName = resolvedCase.patient?.fullName || resolvedCase.summary.patientAlias;
      pushValid({
        type,
        label: en ? `Save draft SOAP — ${patName} (review required)` : `Enregistrer brouillon SOAP — ${patName} (à réviser)`,
        detail: cleanStr(soapDraft, 130),
        payload: { id: resolvedCase.id, soapDraft },
        link: { kind: 'consultation', recordId: resolvedCase.id, label: patName },
      });
      continue;
    }

    if (type === 'vaccination.update_status') {
      const resolvedVax = privacySession?.resolveVaccination?.(raw.vaxAlias || raw.id);
      const nextStatus = cleanStr(raw.status, 32).toLowerCase();
      if (!resolvedVax || !ALLOWED_VAX_STATUSES.has(nextStatus)) {
        rejected.push({ type, reason: en ? 'Invalid vaccination record or status' : 'Rendez-vous ou statut vaccination invalide' });
        continue;
      }
      const patName = resolvedVax.patient?.fullName || resolvedVax.summary.patientAlias;
      pushValid({
        type,
        label: en ? `Update vaccination — ${patName}` : `Mettre à jour vaccination — ${patName}`,
        detail: `${resolvedVax.summary.status} → ${nextStatus}${resolvedVax.summary.date ? ` (${resolvedVax.summary.date})` : ''}`,
        payload: { id: resolvedVax.id, appointment: { ...resolvedVax.raw, status: nextStatus } },
        link: { kind: 'vaccination', recordId: resolvedVax.id, label: patName },
      });
      continue;
    }

    if (type === 'agenda.add') {
      const dueDate = cleanStr(raw.dueDate, 16);
      const textVal = privacySession.rehydrateDisplayText(cleanStr(raw.text, 1000));
      if (!isValidIsoDate(dueDate) || !textVal) {
        rejected.push({ type, reason: en ? 'Invalid agenda date or note' : 'Date ou note d’agenda invalide' });
        continue;
      }
      const shiftSlot = ALLOWED_SHIFT_SLOTS.has(cleanStr(raw.shiftSlot, 16).toLowerCase())
        ? cleanStr(raw.shiftSlot, 16).toLowerCase()
        : '';
      const tab = privacySession?.resolveChatTab?.(raw.tabAlias);
      pushValid({
        type,
        label: en ? `Add team agenda note (${dueDate})` : `Ajouter une note à l’agenda (${dueDate})`,
        detail: `${shiftSlot ? `[${shiftSlot}] ` : ''}${raw.urgent ? 'Urgent · ' : ''}${cleanStr(textVal, 110)}`,
        payload: {
          tabId: tab?.id || 'lab-general',
          text: textVal,
          isTask: true,
          dueDate,
          shiftSlot,
          urgent: Boolean(raw.urgent),
        },
      });
      continue;
    }

    if (type === 'agenda.update') {
      const resolvedTask = privacySession?.resolveAgendaTask?.(raw.taskAlias || raw.id);
      if (!resolvedTask) {
        rejected.push({ type, reason: en ? 'Team agenda task not found' : 'Note d’agenda introuvable' });
        continue;
      }
      const payload = { id: resolvedTask.id };
      const changes = [];
      if (raw.dueDate !== undefined && raw.dueDate !== '') {
        const d = cleanStr(raw.dueDate, 16);
        if (!isValidIsoDate(d)) continue;
        payload.dueDate = d;
        changes.push(`${resolvedTask.summary.dueDate || '—'} → ${d}`);
      }
      if (raw.taskStatus && ['todo', 'doing', 'done'].includes(cleanStr(raw.taskStatus, 16).toLowerCase())) {
        payload.taskStatus = cleanStr(raw.taskStatus, 16).toLowerCase();
        changes.push(payload.taskStatus === 'done' ? (en ? 'Done ✓' : 'Fait ✓') : payload.taskStatus);
      }
      if (raw.text !== undefined && cleanStr(raw.text, 1000)) {
        payload.text = privacySession.rehydrateDisplayText(cleanStr(raw.text, 1000));
        changes.push(cleanStr(payload.text, 90));
      }
      if (!changes.length) continue;
      pushValid({
        type,
        label: en ? 'Update team agenda note' : 'Modifier la note d’agenda',
        detail: changes.join(' · '),
        payload,
      });
      continue;
    }

    if (type === 'chat.post') {
      const textVal = privacySession.rehydrateDisplayText(cleanMultiline(raw.text, 1500));
      if (!textVal) continue;
      const tab = privacySession?.resolveChatTab?.(raw.tabAlias);
      pushValid({
        type,
        label: en ? `Post in Team chat (${tab?.title || 'Laboratoire'})` : `Publier dans Clavardage (${tab?.title || 'Laboratoire'})`,
        detail: cleanStr(textVal, 110),
        payload: {
          tabId: tab?.id || 'lab-general',
          text: textVal,
          isTask: Boolean(raw.isTask),
          urgent: Boolean(raw.urgent),
        },
      });
      continue;
    }

    if (type === 'chat.sticky_add') {
      const textVal = privacySession.rehydrateDisplayText(cleanStr(raw.text, 240));
      if (!textVal) continue;
      const color = ALLOWED_STICKY_COLORS.has(cleanStr(raw.color, 16).toLowerCase())
        ? cleanStr(raw.color, 16).toLowerCase()
        : 'amber';
      pushValid({
        type,
        label: en ? 'Pin team sticky note' : 'Épingler un post-it d’équipe',
        detail: cleanStr(textVal, 110),
        payload: { text: textVal, color },
      });
      continue;
    }

    if (type === 'clinical_doc.draft_doctor') {
      const target = resolveClinicalDocTarget(privacySession, raw);
      if (target.error) {
        rejected.push({
          type,
          reason: target.error === 'followup-not-found'
            ? (en ? 'Follow-up reference not found' : 'Référence de suivi introuvable')
            : (target.error === 'case-not-found'
              ? (en ? 'Consultation not found' : 'Consultation introuvable')
              : (en ? 'Patient reference not found' : 'Référence patient introuvable')),
        });
        continue;
      }
      const noticeType = normalizeNoticeType(raw.noticeType);
      if (!noticeType) {
        rejected.push({ type, reason: en ? 'Invalid doctor notice type' : 'Type d’avis médecin invalide' });
        continue;
      }
      const subjectRaw = privacySession.rehydrateDisplayText(cleanStr(raw.subject, 160));
      const body = privacySession.rehydrateDisplayText(cleanMultiline(raw.body || raw.text || raw.message, 4000));
      if (!body) {
        rejected.push({ type, reason: en ? 'Missing doctor notice body' : 'Texte d’avis médecin manquant' });
        continue;
      }
      const nextDueRaw = cleanStr(raw.nextDueOn || raw.dueOn, 16);
      if (nextDueRaw && !isValidIsoDate(nextDueRaw)) {
        rejected.push({ type, reason: en ? 'Invalid follow-up date' : 'Date de suivi invalide' });
        continue;
      }
      const context = fillPatientFromAliasToken(
        privacySession,
        target.context,
        `${raw.subject || ''} ${raw.body || ''} ${raw.text || ''} ${raw.message || ''}`,
      );
      const noticeDef = DOCTOR_NOTICE_DEFS[noticeType];
      const subject = subjectRaw || (en ? noticeDef.headingEn : noticeDef.headingFr);
      const prescriberName = cleanStr(raw.prescriberName, 120);
      const prescriberFax = cleanStr(raw.prescriberFax, 40);
      const prescriberClinic = cleanStr(raw.prescriberClinic, 140);
      const rawFollowUp = privacySession.rehydrateDisplayText(cleanStr(raw.followUp, 300));
      const includeFollowUp = raw.includeFollowUp === undefined
        ? Boolean(rawFollowUp)
        : Boolean(raw.includeFollowUp);
      const followUp = rawFollowUp || (includeFollowUp
        ? (nextDueRaw
          ? (en ? `Planned pharmacy follow-up on ${nextDueRaw}.` : `Suivi prévu en pharmacie le ${nextDueRaw}.`)
          : (en ? 'Follow-up ensured at the pharmacy; please notify us of any change.' : 'Suivi assuré en pharmacie; merci de nous aviser de toute modification.'))
        : '');
      const includeReplyBox = raw.includeReplyBox !== undefined
        ? Boolean(raw.includeReplyBox)
        : ['opinion', 'reference', 'substitution'].includes(noticeType);
      const draftPayload = {
        noticeType,
        prescriberName,
        prescriberFax,
        prescriberClinic,
        subject,
        body,
        followUp,
        includeFollowUp: includeFollowUp || Boolean(followUp),
        nextDueOn: nextDueRaw,
        includeReplyBox,
        logToArt265: true,
      };
      const draftDoc = {
        kind: 'doctor',
        source: context.source,
        title: subject,
        summary: cleanStr(body, 500),
        patientName: context.patientName || '',
        patientRamq: context.patientRamq || '',
        patientDob: context.patientDob || '',
        payload: draftPayload,
      };
      const patLabel = context.patientName || (en ? 'Patient' : 'Patient');
      const typeLabel = en ? noticeDef.en : noticeDef.fr;
      pushValid({
        type,
        label: en
          ? `Prepare doctor notice — ${patLabel} (${typeLabel})`
          : `Préparer un avis médecin — ${patLabel} (${typeLabel})`,
        detail: cleanStr(`${subject}${body ? ` · ${body}` : ''}`, 140),
        payload: {
          targetKind: target.targetKind,
          targetId: target.targetId,
          caseId: context.caseId || '',
          followupId: context.followupId || '',
          source: context.source,
          doc: draftDoc,
          context,
        },
      });
      continue;
    }

    if (type === 'clinical_doc.draft_lab') {
      const target = resolveClinicalDocTarget(privacySession, raw);
      if (target.error) {
        rejected.push({
          type,
          reason: target.error === 'followup-not-found'
            ? (en ? 'Follow-up reference not found' : 'Référence de suivi introuvable')
            : (target.error === 'case-not-found'
              ? (en ? 'Consultation not found' : 'Consultation introuvable')
              : (en ? 'Patient reference not found' : 'Référence patient introuvable')),
        });
        continue;
      }
      const rawIds = Array.isArray(raw.testIds)
        ? raw.testIds
        : (Array.isArray(raw.tests) ? raw.tests : []);
      const testIds = [...new Set(
        rawIds
          .map((item) => cleanStr(item, 48).toUpperCase())
          .filter((id) => LAB_TEST_ID_SET.has(id)),
      )];
      const otherText = privacySession.rehydrateDisplayText(cleanStr(raw.otherText ?? raw.otherTests ?? raw.other, 220));
      if (testIds.length === 0 && !otherText) {
        rejected.push({
          type,
          reason: en
            ? 'No valid lab test selected (use only OPTiLAB catalog IDs or otherText)'
            : 'Aucune analyse valide sélectionnée (utiliser seulement les codes OPTiLAB ou Autres analyses)',
        });
        continue;
      }
      const context = fillPatientFromAliasToken(
        privacySession,
        target.context,
        `${raw.clinicalIndication || ''} ${raw.indication || ''} ${raw.otherText || ''} ${raw.otherTests || ''}`,
      );
      const urgency = cleanStr(raw.urgency || raw.urgent, 16).toLowerCase() === 'urgent' || raw.urgent === true
        ? 'urgent'
        : 'routine';
      const fasting = Boolean(raw.fasting);
      const trough = Boolean(raw.trough) || testIds.some((id) => Boolean(LAB_TEST_DEFS[id]?.trough));
      const clinicalIndication = privacySession.rehydrateDisplayText(
        cleanMultiline(raw.clinicalIndication || raw.indication, 300),
      );
      const copyPrescriber = Boolean(raw.copyPrescriber);
      const copyPrescriberFax = cleanStr(raw.copyPrescriberFax, 40);
      const labels = testIds.map((id) => (en ? LAB_TEST_DEFS[id].en : LAB_TEST_DEFS[id].fr));
      const title = labels.slice(0, 3).join(', ') || otherText || (en ? 'Lab requisition' : 'Requête labo');
      const flagBits = [
        fasting ? (en ? 'Fasting' : 'À jeun') : '',
        trough ? (en ? 'Trough' : 'Creux') : '',
        urgency === 'urgent' ? 'URGENT' : '',
      ].filter(Boolean).join(' · ');
      const summary = cleanStr(
        [clinicalIndication, flagBits, otherText].filter(Boolean).join(' · ') || title,
        500,
      );
      const draftPayload = {
        selectedIds: testIds,
        otherText,
        urgency,
        fasting,
        trough,
        clinicalIndication,
        copyPrescriber,
        copyPrescriberFax,
        date: cleanStr(context.nextDueOn || raw.targetDate || raw.date, 40),
        urgent: urgency === 'urgent',
      };
      const draftDoc = {
        kind: 'lab',
        source: context.source,
        title,
        summary,
        patientName: context.patientName || '',
        patientRamq: context.patientRamq || '',
        patientDob: context.patientDob || '',
        payload: draftPayload,
      };
      const patLabel = context.patientName || (en ? 'Patient' : 'Patient');
      const detailBits = [...labels];
      if (otherText) detailBits.push(otherText);
      if (flagBits) detailBits.push(flagBits);
      if (clinicalIndication) detailBits.push(clinicalIndication);
      pushValid({
        type,
        label: en
          ? `Prepare lab requisition — ${patLabel}`
          : `Préparer une requête labo — ${patLabel}`,
        detail: cleanStr(detailBits.join(' · '), 140),
        payload: {
          targetKind: target.targetKind,
          targetId: target.targetId,
          caseId: context.caseId || '',
          followupId: context.followupId || '',
          source: context.source,
          doc: draftDoc,
          context,
        },
      });
      continue;
    }
  }

  if (actions.length === 0) {
    return { displayMarkdown, plan: null, rejected };
  }

  return {
    displayMarkdown,
    plan: {
      summary: privacySession.rehydrateDisplayText(cleanStr(parsed?.summary, 240))
        || (en ? `${actions.length} proposed action(s)` : `${actions.length} action(s) proposée(s)`),
      actions,
      applied: false,
    },
    rejected,
  };
}

/**
 * Execute ONLY pharmacist-approved actions through the local encrypted PharmacyVault dispatch API,
 * stamping the active logged-in staff member on every mutation.
 */
export async function executeApprovedActions(actions, { api, activeActor = null } = {}) {
  const actorName = cleanStr(activeActor?.name, 120) || 'Pharmacien';
  const actorRole = cleanStr(activeActor?.role, 32) || 'pharmacist';
  const results = [];
  const touchedPanels = new Set();

  for (const act of actions) {
    if (!act || act.checked === false || act.status === 'done') continue;
    let reply = null;
    let openDocDraft = null;
    try {
      if (act.type === 'followup.update') {
        reply = await api('pharmacy-followup-update', act.payload);
        touchedPanels.add('schedule');
      } else if (act.type === 'followup.create_by_case') {
        reply = await api('pharmacy-followup-create-by-case', act.payload);
        touchedPanels.add('schedule');
      } else if (act.type === 'followup.create') {
        reply = await api('pharmacy-followup-create', act.payload);
        touchedPanels.add('schedule');
      } else if (act.type === 'consultation.add_note') {
        reply = await api('pharmacy-case-note', {
          id: act.payload.id,
          note: `[${actorName}] ${act.payload.text}`,
        });
        touchedPanels.add('cases');
      } else if (act.type === 'consultation.update_meta') {
        if (act.payload.status) {
          reply = await api('pharmacy-case-status', { id: act.payload.id, status: act.payload.status });
        }
        if (act.payload.urgency && (!reply || reply.ok)) {
          reply = await api('pharmacy-case-meta', { id: act.payload.id, urgency: act.payload.urgency });
        }
        touchedPanels.add('cases');
      } else if (act.type === 'consultation.draft_soap') {
        reply = await api('pharmacy-case-clinical', {
          id: act.payload.id,
          documentation: {
            soapDraft: act.payload.soapDraft,
            draftByAiAssistant: true,
            requiresPharmacistReview: true,
          },
        });
        touchedPanels.add('cases');
      } else if (act.type === 'vaccination.update_status') {
        reply = await api('pharmacy-vaccination-appointment-save', {
          appointment: act.payload.appointment,
        });
        touchedPanels.add('vaccination');
      } else if (act.type === 'agenda.add' || act.type === 'chat.post') {
        reply = await api('pharmacy-chat-message-add', {
          ...act.payload,
          senderName: actorName,
          senderRole: actorRole,
        });
        touchedPanels.add('chat');
      } else if (act.type === 'agenda.update') {
        reply = await api('pharmacy-chat-message-update', {
          ...act.payload,
          ...(act.payload.taskStatus === 'done' ? { completedBy: actorName } : {}),
        });
        touchedPanels.add('chat');
      } else if (act.type === 'chat.sticky_add') {
        reply = await api('pharmacy-chat-sticky-save', {
          ...act.payload,
          authorName: actorName,
          authorRole: actorRole,
        });
        touchedPanels.add('chat');
      } else if (act.type === 'clinical_doc.draft_doctor' || act.type === 'clinical_doc.draft_lab') {
        const p = act.payload || {};
        const draft = p.doc && typeof p.doc === 'object' ? p.doc : null;
        if (!draft) {
          reply = { ok: false, code: 'invalid-draft' };
        } else if (p.targetKind && p.targetId) {
          reply = await api('pharmacy-clinical-doc-attach', {
            targetKind: p.targetKind,
            targetId: p.targetId,
            ...(p.caseId ? { caseId: p.caseId } : {}),
            ...(p.followupId ? { followupId: p.followupId } : {}),
            kind: draft.kind,
            source: draft.source,
            title: draft.title,
            summary: draft.summary,
            patientName: draft.patientName,
            patientRamq: draft.patientRamq,
            patientDob: draft.patientDob,
            payload: draft.payload,
          });
          if (reply?.ok) {
            touchedPanels.add(p.targetKind === 'followup' ? 'schedule' : 'cases');
          }
        } else {
          reply = { ok: true };
        }
        if (reply?.ok) {
          openDocDraft = {
            tab: draft.kind === 'lab' ? 'lab' : 'doctor',
            context: p.context && typeof p.context === 'object' ? p.context : {},
            existingDoc: reply.doc && typeof reply.doc === 'object' ? reply.doc : draft,
          };
        }
      } else {
        reply = { ok: false, code: 'action-unsupported' };
      }
    } catch (err) {
      reply = { ok: false, code: err?.message || 'action-failed' };
    }

    results.push({
      id: act.id,
      ok: Boolean(reply?.ok),
      error: reply?.ok ? '' : (reply?.code || 'action-failed'),
      ...(openDocDraft ? { openClinicalDoc: openDocDraft } : {}),
    });
  }

  return {
    results,
    appliedCount: results.filter((r) => r.ok).length,
    failedCount: results.filter((r) => !r.ok).length,
    touchedPanels: [...touchedPanels],
  };
}

/**
 * Deterministic zero-network local fallback when neither CQL nor a local Ollama/LM Studio server
 * is currently reachable. Lets pharmacists still summarize follow-ups/consultations and stage
 * common cleanup actions even completely offline.
 */
export function buildOfflineAssistantReply(userText, privacySession, { language = 'fr', reason = '' } = {}) {
  const en = language === 'en';
  const low = String(userText || '').toLowerCase();
  const ctx = privacySession?.scrubbedContext ?? { today: '', cases: [], followUps: [], vaccinations: [], agendaTasks: [] };
  const overdue = ctx.followUps.filter((f) => f.overdue);
  const dueToday = ctx.followUps.filter((f) => f.dueToday);
  const openCases = ctx.cases.filter((c) => c.status !== 'done');
  const urgentCases = openCases.filter((c) => c.urgency === 'urgent');
  const openTasks = ctx.agendaTasks.filter((t) => t.taskStatus !== 'done');

  const lines = [];
  if (reason) {
    lines.push(en
      ? `> **Local deterministic mode** (${reason}). Connect CQL Canada or a local Ollama / LM Studio server in **Settings** for full clinical reasoning.`
      : `> **Mode local déterministe** (${reason}). Connectez CQL Canada ou un serveur local Ollama / LM Studio dans **Paramètres** pour le raisonnement clinique complet.`);
    lines.push('');
  }

  // Detect bulk reschedule request for overdue follow-ups
  if (/(?:report|d[eé]plac|reschedul|nettoy|clean)/i.test(low) && /(?:suivi|follow-?up|retard|overdue)/i.test(low)) {
    const tomorrow = addDaysToIso(ctx.today, 1);
    if (overdue.length === 0) {
      lines.push(en
        ? 'No overdue follow-ups were found in the local vault.'
        : 'Aucun suivi en retard n’a été trouvé dans le dossier local.');
      return { text: lines.join('\n'), offline: true };
    }
    lines.push(en
      ? `Found **${overdue.length} overdue follow-up(s)**. Review and approve the reschedule plan below to move them to **${tomorrow}**:`
      : `J’ai trouvé **${overdue.length} suivi(s) en retard**. Vérifiez et approuvez le plan ci-dessous pour les reporter au **${tomorrow}** :`);
    lines.push('');
    lines.push('```pharmasoins-actions');
    lines.push(JSON.stringify({
      summary: en ? `Reschedule ${overdue.length} overdue follow-up(s) to ${tomorrow}` : `Reporter ${overdue.length} suivi(s) en retard au ${tomorrow}`,
      actions: [{ type: 'followup.bulk_reschedule', filter: 'overdue', targetDate: tomorrow }],
    }, null, 2));
    lines.push('```');
    return { text: lines.join('\n'), offline: true };
  }

  // Offline starter drafts for doctor notice / lab requisition requests
  const foldedPrompt = String(userText || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const scrubbedPrompt = privacySession?.scrubPrompt
    ? privacySession.scrubPrompt(String(userText || '')).text
    : String(userText || '');
  const tokenPatient = scrubbedPrompt.match(/\[P-\d{2,3}\]/)?.[0] || '';
  const caseTok = scrubbedPrompt.match(/\bCASE-\d+\b/i)?.[0] || '';
  const fuTok = scrubbedPrompt.match(/\bFU-\d+\b/i)?.[0] || '';
  const targetFields = fuTok
    ? { followupAlias: fuTok }
    : (caseTok ? { caseAlias: caseTok } : (tokenPatient ? { patientAlias: tokenPatient } : {}));

  const asksDoctorNotice = /(?:avis|lettre|note|communication)\b[^\n]{0,40}\b(?:medecin|prescripteur|md)\b|\b(?:doctor|physician|md)\s+(?:notice|letter|fax)\b/i.test(foldedPrompt);
  if (asksDoctorNotice) {
    const noticeType = /\b(prolong|renouvel|extension)\b/.test(foldedPrompt)
      ? 'prolongation'
      : (/\b(substitut|rupture|remplac|penurie|shortage)\b/.test(foldedPrompt)
        ? 'substitution'
        : (/\b(ajust|titrat|dose|posologie)\b/.test(foldedPrompt)
          ? 'ajustement'
          : (/\b(initi|prescri|commencer)\b/.test(foldedPrompt)
            ? 'initiation'
            : (/\b(refer|orient|evaluation medicale)\b/.test(foldedPrompt) ? 'reference' : 'opinion'))));
    const patientRef = tokenPatient || (en ? 'the patient' : 'ce patient');
    const body = en
      ? `I would like to discuss ${patientRef}'s current pharmacotherapy with you and confirm the appropriate next step. Please let me know your decision below.`
      : `J’aimerais valider avec vous la pharmacothérapie actuelle de ${patientRef} et confirmer la conduite appropriée. Merci de nous indiquer votre décision ci-dessous.`;
    const action = {
      type: 'clinical_doc.draft_doctor',
      noticeType,
      subject: en ? 'Pharmaceutical opinion' : 'Opinion pharmaceutique',
      body,
      includeFollowUp: true,
      nextDueOn: addDaysToIso(ctx.today, 7),
      ...targetFields,
    };
    lines.push(en
      ? 'Here is a starter doctor notice draft. Review and approve it to open the form pre-filled:'
      : 'Voici une ébauche d’avis médecin. Vérifiez et approuvez-la pour ouvrir le formulaire pré-rempli :');
    lines.push('');
    lines.push('```pharmasoins-actions');
    lines.push(JSON.stringify({
      summary: en ? 'Prepare a doctor notice draft' : 'Préparer une ébauche d’avis médecin',
      actions: [action],
    }, null, 2));
    lines.push('```');
    return { text: lines.join('\n'), offline: true };
  }

  const asksLabRequisition = /\b(?:analyses?\s+(?:de\s+)?sang|requete\s+(?:de\s+)?labo(?:ratoire)?|requete\s+labo|bilan\s+sanguin|prise\s+de\s+sang|blood\s+work|lab\s+(?:req|requisition)|laboratory\s+requisition)\b/i.test(foldedPrompt);
  if (asksLabRequisition) {
    const keywordTests = [
      [/\b(creatinine|dfge|egfr|renal|rein)\b/, 'CREAT'],
      [/\b(electrolyte|electrolytes|sodium|potassium|iono|kaliemie|natremie)\b/, 'IONO'],
      [/\b(uree|bun|urea)\b/, 'UREE'],
      [/\b(calcium|calcemie|albumine)\b/, 'CA_ALB'],
      [/\b(magnesium|magnesiemie)\b/, 'MG'],
      [/\b(phosphore|phosphate)\b/, 'PO4'],
      [/\b(acide urique|uricemie|goutte)\b/, 'AU'],
      [/\b(glycemie a jeun|glucose|glycemie)\b/, 'GLUJ'],
      [/\b(hba1c|a1c|hemoglobine glyquee)\b/, 'HBA1C'],
      [/\b(lipid|lipides|cholesterol)\b/, 'LIPID'],
      [/\b(tsh|thyroide)\b/, 'TSH'],
      [/\b(t4 libre|t4l)\b/, 'T4L'],
      [/\b(alt|alanine)\b/, 'ALT'],
      [/\b(ast|aspartate)\b/, 'AST'],
      [/\b(alp|phosphatase alcaline)\b/, 'ALP'],
      [/\b(ggt)\b/, 'GGT'],
      [/\b(bilirubine|bilirubin)\b/, 'BILI'],
      [/\b(fsc|cbc|formule sanguine|hemogramme)\b/, 'FSC'],
      [/\b(ferritine|ferritin)\b/, 'FERR'],
      [/\b(b12|vitamine b12)\b/, 'B12'],
      [/\b(folates?|folate)\b/, 'FOL'],
      [/\b(inr|rni)\b/, 'INR'],
      [/\b(tca|ptt)\b/, 'TCA'],
      [/\b(lithium)\b/, 'LITH'],
      [/\b(digoxine|digoxin)\b/, 'DIGOX'],
      [/\b(valproate|valproique)\b/, 'VALP'],
      [/\b(carbamazepine)\b/, 'CARB'],
      [/\b(phenytoine)\b/, 'PHEN'],
      [/\b(tacrolimus|cyclosporine)\b/, 'TACRO'],
      [/\b(urine|urinaire|smu)\b/, 'SMU'],
      [/\b(culture d urine|culture urinaire|curi|itu|uti)\b/, 'CURI'],
      [/\b(rac|microalbuminurie)\b/, 'RAC'],
      [/\b(gorge|strep)\b/, 'GORGE'],
      [/\b(pylori)\b/, 'HPYLO'],
      [/\b(itss|chlamydia|gonorrhee)\b/, 'ITSS'],
      [/\b(mycose|ongles|champignon)\b/, 'CMYCO'],
    ];
    const picked = [];
    for (const [re, id] of keywordTests) {
      if (re.test(foldedPrompt) && !picked.includes(id)) picked.push(id);
    }
    const testIds = picked.length ? picked : ['CREAT', 'IONO'];
    const action = {
      type: 'clinical_doc.draft_lab',
      testIds,
      otherText: '',
      urgency: /\b(urgent|stat|immediat|rapide)\b/.test(foldedPrompt) ? 'urgent' : 'routine',
      fasting: /\b(a jeun|fasting)\b/.test(foldedPrompt),
      clinicalIndication: en
        ? 'Clinical follow-up requested by the pharmacist.'
        : 'Suivi clinique demandé par le pharmacien.',
      copyPrescriber: false,
      copyPrescriberFax: '',
      ...targetFields,
    };
    lines.push(en
      ? 'Here is a starter lab requisition draft. Review and approve it to open the form pre-filled:'
      : 'Voici une ébauche de requête d’analyses. Vérifiez et approuvez-la pour ouvrir le formulaire pré-rempli :');
    lines.push('');
    lines.push('```pharmasoins-actions');
    lines.push(JSON.stringify({
      summary: en ? 'Prepare a lab requisition draft' : 'Préparer une ébauche de requête labo',
      actions: [action],
    }, null, 2));
    lines.push('```');
    return { text: lines.join('\n'), offline: true };
  }

  // Follow-ups summary
  if (/(?:suivi|follow-?up|retard|overdue|aujourd|today)/i.test(low)) {
    lines.push(en ? `### Follow-ups Summary (${ctx.today})` : `### Résumé des suivis (${ctx.today})`);
    lines.push('');
    lines.push(en
      ? `- **Overdue:** ${overdue.length}`
      : `- **En retard :** ${overdue.length}`);
    for (const f of overdue.slice(0, 10)) {
      lines.push(`  - ${f.patientAlias} (${f.dueOn}) — ${f.actType}${f.note ? ` : ${f.note}` : ''}`);
    }
    lines.push(en
      ? `- **Due today:** ${dueToday.length}`
      : `- **Prévus aujourd’hui :** ${dueToday.length}`);
    for (const f of dueToday.slice(0, 10)) {
      lines.push(`  - ${f.patientAlias} — ${f.actType}${f.note ? ` : ${f.note}` : ''}`);
    }
    return { text: lines.join('\n'), offline: true };
  }

  // Default comprehensive workspace digest
  lines.push(en ? `### Workspace Overview (${ctx.today})` : `### Aperçu du tableau de bord (${ctx.today})`);
  lines.push('');
  lines.push(en
    ? `- **Consultations open:** ${openCases.length} (${urgentCases.length} urgent)`
    : `- **Consultations en cours :** ${openCases.length} (${urgentCases.length} urgente(s))`);
  lines.push(en
    ? `- **Follow-ups:** ${overdue.length} overdue · ${dueToday.length} due today · ${ctx.followUps.length} total`
    : `- **Suivis :** ${overdue.length} en retard · ${dueToday.length} aujourd’hui · ${ctx.followUps.length} au total`);
  lines.push(en
    ? `- **Vaccination appointments:** ${ctx.vaccinations.length}`
    : `- **Rendez-vous vaccination :** ${ctx.vaccinations.length}`);
  lines.push(en
    ? `- **Open team agenda / tasks:** ${openTasks.length}`
    : `- **Notes d’agenda / tâches ouvertes :** ${openTasks.length}`);
  lines.push('');
  lines.push(en
    ? '_Tip: ask me to summarize overdue follow-ups, reschedule overdue follow-ups to tomorrow, or connect CQL / Ollama for full clinical Q&A._'
    : '_Astuce : demandez-moi de résumer les suivis en retard, de les reporter à demain, ou connectez CQL / Ollama pour vos questions cliniques._');
  return { text: lines.join('\n'), offline: true };
}
