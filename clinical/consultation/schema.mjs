// Synthetic-only consultation questionnaire. Two layers: a private layer that never leaves the
// server except to the authenticated pharmacist, and the consultation layer that is the assistant's
// territory and appears in the case summary. Codes, never labels, are stored.
import { PATIENT_CONSENT_VERSION } from '../shared/privacy-governance.mjs';
export { PATIENT_CONSENT_VERSION };
export const LOCALES = ['fr', 'en', 'vi', 'zh-Hans', 'zh-Hant', 'es', 'el', 'it'];
export const AUTHORED_LOCALES = ['fr', 'en'];
export const SCHEMA_VERSION = 'consultation-v1';
export const STATUSES = ['draft', 'interviewing', 'submitted', 'booked', 'completed', 'cancelled'];
// The only red-flag values a provider turn may return. Codes are stored; the server renders the
// localized label, so no model-authored prose can reach the summary, the transcript or the print.
export const RED_FLAG_CODES = Object.freeze([
  'chest-pain', 'dyspnea', 'neuro-deficit', 'severe-bleeding', 'anaphylaxis',
  'suicidal-ideation', 'severe-abdominal-pain', 'infant-fever', 'suspected-overdose',
  'pregnancy-emergency', 'other-urgent',
]);
export function isRedFlagCode(value) {
  return typeof value === 'string' && RED_FLAG_CODES.includes(value);
}
export const STATUS_LABELS = {
  draft: 'draft', interviewing: 'interviewing', submitted: 'submitted',
  booked: 'booked', completed: 'completed', cancelled: 'cancelled',
};

const ENUM = (...values) => ({ kind: 'enum', values });
const TEXT = (max) => ({ kind: 'text', max });
const NUMBER = (min, max) => ({ kind: 'number', min, max });

// Private layer. Server-side only: never in a conversation, an assistant payload, a summary, a
// notification or a print/PDF export. The assistant receives presence booleans only.
export const PRIVATE_FIELDS = {
  fullName: TEXT(120),
  firstName: TEXT(60),
  lastName: TEXT(60),
  dateOfBirth: TEXT(10),
  ramq: TEXT(14),
  sex: ENUM('female', 'male', 'other', 'undisclosed'),
  address: TEXT(300),
  postalCode: TEXT(12),
  phone: TEXT(40),
  phoneAlt: TEXT(40),
  insurer: TEXT(120),
  weightKg: NUMBER(0, 400),
  heightCm: NUMBER(0, 300),
  allergies: TEXT(1000),
  intolerances: TEXT(1000),
  pregnant: ENUM('yes', 'no', 'not-applicable', 'undisclosed'),
  dueDate: TEXT(10),
  breastfeeding: ENUM('yes', 'no', 'not-applicable', 'undisclosed'),
  physician: TEXT(120),
  emergencyContact: TEXT(200),
  limitations: TEXT(1000),
  // Patient-authored answer captured before the questionnaire: an existing file is a claim, not
  // proof, and never authorizes the pharmacy to open or use a record automatically.
  priorFile: ENUM('yes', 'no', 'unsure'),
};
export const PRIVATE_REQUIRED = ['fullName'];

// Consultation layer, following the OPQ forms summarised in the plan.
export const CONSULTATION_QUESTIONS = [
  { id: 'reason', ...TEXT(1000), required: true },
  { id: 'forSelf', ...ENUM('self', 'other') },
  { id: 'alreadyConsulted', ...ENUM('yes', 'no', 'unknown') },
  { id: 'familyDoctorAware', ...ENUM('yes', 'no', 'unknown') },
  { id: 'product', ...TEXT(300) },
  { id: 'productRecommendedBy', ...TEXT(200) },
  { id: 'onset', ...TEXT(200) },
  { id: 'course', ...ENUM('sudden', 'progressive', 'unknown') },
  { id: 'location', ...TEXT(200) },
  { id: 'quality', ...TEXT(200) },
  { id: 'intensity', ...NUMBER(0, 10) },
  { id: 'onsetCircumstances', ...TEXT(300) },
  { id: 'aggravating', ...TEXT(300) },
  { id: 'relieving', ...TEXT(300) },
  { id: 'associated', ...TEXT(1000) },
  { id: 'labs', ...TEXT(500) },
  { id: 'tried', ...TEXT(1000) },
  { id: 'preferences', ...TEXT(300) },
  { id: 'clsc', ...TEXT(300) },
  { id: 'support', ...TEXT(300) },
  { id: 'smoking', ...ENUM('no', 'yes', 'former') },
  { id: 'smokingAmount', ...TEXT(100) },
  { id: 'alcohol', ...ENUM('no', 'yes') },
  { id: 'alcoholPerWeek', ...TEXT(100) },
  { id: 'otherPharmacy', ...ENUM('no', 'yes') },
  { id: 'otherPharmacyDetails', ...TEXT(500) },
  { id: 'medsChanged', ...ENUM('no', 'yes') },
  { id: 'medsChangedDetails', ...TEXT(500) },
  { id: 'otcNatural', ...ENUM('no', 'yes') },
  { id: 'otcNaturalDetails', ...TEXT(500) },
  { id: 'other', ...TEXT(1000) },
];
const QUESTION_IDS = CONSULTATION_QUESTIONS.map((question) => question.id);
const BY_ID = new Map(CONSULTATION_QUESTIONS.map((question) => [question.id, question]));

// Static question sequence used when no provider is configured, and as the retry fallback.
export const STATIC_QUESTION_ORDER = [
  'reason', 'forSelf', 'onset', 'course', 'alreadyConsulted', 'familyDoctorAware',
  'location', 'quality', 'intensity', 'onsetCircumstances', 'aggravating', 'relieving',
  'associated', 'product', 'productRecommendedBy', 'tried', 'labs', 'preferences',
  'clsc', 'support',
];

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFC').trim().toLowerCase();
  if (!normalized || normalized.length > 254 || !EMAIL.test(normalized) || CONTROL.test(normalized)) return null;
  return normalized;
}

export function normalizeText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!text) return '';
  if (text.length > max || CONTROL.test(text)) return null;
  return text;
}

/**
 * Validate the patient privacy / remote-care consent envelope. Absence stays valid for legacy
 * records unless the caller explicitly requires it; a present envelope must carry the exact
 * published version and an explicit acceptance.
 */
export function normalizePrivacyConsent(input, { requireAccepted = false } = {}) {
  if (input === undefined || input === null) {
    return requireAccepted
      ? { ok: false, code: 'privacy-consent-required' }
      : { ok: true, privacyConsent: null };
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'privacy-consent-invalid' };
  }
  if (input.accepted !== true) return { ok: false, code: 'privacy-consent-required' };
  const version = typeof input.version === 'string' ? input.version.trim() : '';
  if (version !== PATIENT_CONSENT_VERSION) return { ok: false, code: 'privacy-consent-invalid' };
  const rawAcceptedAt = typeof input.acceptedAt === 'string' ? input.acceptedAt.trim() : '';
  const acceptedAt = rawAcceptedAt && Number.isFinite(Date.parse(rawAcceptedAt))
    ? rawAcceptedAt
    : new Date().toISOString();
  return { ok: true, privacyConsent: { accepted: true, version, acceptedAt } };
}

// Québec postal code, with or without the usual space; the normalized form keeps one space.
export function normalizePostalCode(value) {
  const raw = String(value ?? '').normalize('NFC').toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(raw)) return null;
  return `${raw.slice(0, 3)} ${raw.slice(3)}`;
}

export function validIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validateField(definition, value) {
  if (definition.kind === 'enum') {
    return typeof value === 'string' && definition.values.includes(value) ? value : undefined;
  }
  if (definition.kind === 'number') {
    if (value === null || value === '') return undefined;
    const number = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(number) || number < definition.min || number > definition.max) return undefined;
    return number;
  }
  if (value === null || value === '') return undefined;
  return normalizeText(value, definition.max) ?? undefined;
}

function normalizeLayer(input, fields, { rejectUnknown }) {
  if (input === undefined || input === null) return { ok: true, answers: {} };
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, code: 'invalid-answers' };
  const answers = {};
  for (const [key, value] of Object.entries(input)) {
    const definition = fields[key];
    if (!definition) {
      if (rejectUnknown) return { ok: false, code: 'unknown-field' };
      continue;
    }
    const validated = validateField(definition, value);
    if (validated === undefined) {
      if (value === undefined || value === null || value === '') continue;
      return { ok: false, code: 'invalid-answer' };
    }
    answers[key] = validated;
  }
  return { ok: true, answers };
}

// Draft saves accept partial layers; submission requires the documented required fields.
export function normalizePrivateAnswers(input, { requireComplete = false } = {}) {
  const result = normalizeLayer(input, PRIVATE_FIELDS, { rejectUnknown: true });
  if (!result.ok) return result;
  if (requireComplete) {
    for (const key of PRIVATE_REQUIRED) {
      if (!result.answers[key]) return { ok: false, code: 'private-layer-incomplete' };
    }
  }
  return result;
}

export function normalizeConsultationAnswers(input, { requireComplete = false } = {}) {
  const result = normalizeLayer(input, Object.fromEntries(BY_ID), { rejectUnknown: true });
  if (!result.ok) return result;
  if (requireComplete) {
    for (const question of CONSULTATION_QUESTIONS) {
      if (question.required && !result.answers[question.id]) return { ok: false, code: 'consultation-incomplete' };
    }
  }
  return result;
}

// Presence flags are the only private-layer information the assistant ever receives.
export function presenceFlags(privateAnswers = {}) {
  const flags = {};
  for (const key of Object.keys(PRIVATE_FIELDS)) flags[`has${key[0].toUpperCase()}${key.slice(1)}`] = Boolean(privateAnswers[key]);
  return flags;
}

export function questionDefinition(id) {
  return BY_ID.get(id) ?? null;
}

export function missingQuestions(publicAnswers = {}) {
  return QUESTION_IDS.filter((id) => publicAnswers[id] === undefined || publicAnswers[id] === '');
}

function timeline(answers) {
  const parts = [];
  if (answers.onset) parts.push(answers.onset);
  if (answers.course) parts.push(answers.course);
  return parts.join(' — ');
}

// Server-assembled summary. Free text comes from the consultation layer only; the private layer is
// never read here.
export function buildSummary(publicAnswers = {}, { redFlags = [], locale = 'fr' } = {}) {
  // Codes only, so legacy free text (or a bug) can never land in the summary; labels are rendered
  // by the display surface.
  const flags = Array.isArray(redFlags) ? redFlags.filter(isRedFlagCode).slice(0, 20) : [];
  return {
    locale,
    reason: publicAnswers.reason ?? '',
    timeline: timeline(publicAnswers),
    redFlags: flags,
    relevantHistory: [publicAnswers.alreadyConsulted, publicAnswers.familyDoctorAware, publicAnswers.labs]
      .filter((value) => typeof value === 'string' && value),
    productsTried: [publicAnswers.product, publicAnswers.tried]
      .filter((value) => typeof value === 'string' && value),
    adherence: publicAnswers.tried ?? '',
    preferences: publicAnswers.preferences ?? '',
    socialContext: [publicAnswers.clsc, publicAnswers.support].filter((value) => typeof value === 'string' && value).join(' — '),
    missing: missingQuestions(publicAnswers),
    patientClosing: publicAnswers.other ?? '',
    unverified: true,
  };
}

export function isLocale(value) {
  return typeof value === 'string' && LOCALES.includes(value);
}

// ---- case kinds and versioned new-Rx questionnaire (new-rx-v1) ----
// `consultation-v1` keeps its exact semantics: adding a new form version must never reinterpret an
// answer stored by the older one. The new-Rx questions mirror the technician intake inventory, with
// explicit states and conditional details; no default is treated as an answer, and no RAMQ, weight
// or renal calculation is derived here.
export const CASE_KINDS = ['consultation', 'new-rx'];
export const CASE_KIND_LABELS = { consultation: 'consultation', 'new-rx': 'newRx' };
export const FORM_VERSIONS = { consultation: 'consultation-v1', 'new-rx': 'new-rx-v1' };
export const NEW_RX_FORM_VERSION = 'new-rx-v1';
export const NO_YES_UNKNOWN_REFUSED = ['yes', 'no', 'unknown', 'refused'];

export const NEW_RX_QUESTIONS = [
  { id: 'reason', ...TEXT(1000), required: true },
  { id: 'medication', ...TEXT(300), required: true },
  { id: 'newPatient', ...ENUM(...NO_YES_UNKNOWN_REFUSED), required: true },
  { id: 'pregnancy', ...ENUM('yes', 'no', 'not-applicable', 'unknown', 'refused'), required: true },
  { id: 'pregnancyDue', ...TEXT(10) },
  { id: 'breastfeeding', ...ENUM('yes', 'no', 'not-applicable', 'unknown', 'refused'), required: true },
  { id: 'smoking', ...ENUM('none', 'current', 'former', 'unknown', 'refused'), required: true },
  { id: 'smokingAmount', ...TEXT(100) },
  { id: 'allergies', ...ENUM(...NO_YES_UNKNOWN_REFUSED), required: true },
  { id: 'allergyDetails', ...TEXT(500) },
  { id: 'brandOnly', ...ENUM(...NO_YES_UNKNOWN_REFUSED), required: true },
  { id: 'insuranceChange', ...ENUM(...NO_YES_UNKNOWN_REFUSED), required: true },
  { id: 'otherPharmacy', ...ENUM(...NO_YES_UNKNOWN_REFUSED), required: true },
  { id: 'otherPharmacyDetails', ...TEXT(200) },
  { id: 'medsChanged', ...ENUM(...NO_YES_UNKNOWN_REFUSED), required: true },
  { id: 'medsChangedDetails', ...TEXT(500) },
  { id: 'symptoms', ...ENUM(...NO_YES_UNKNOWN_REFUSED), required: true },
  { id: 'symptomDetails', ...TEXT(500) },
  { id: 'otc', ...ENUM(...NO_YES_UNKNOWN_REFUSED), required: true },
  { id: 'otcDetails', ...TEXT(500) },
  { id: 'adherence', ...ENUM('regular', 'sometimes-missed', 'often-missed', 'unknown', 'refused'), required: true },
  { id: 'missedDetails', ...TEXT(200) },
  { id: 'weightKg', ...NUMBER(0, 400) },
  { id: 'heightCm', ...NUMBER(0, 300) },
  { id: 'context', ...TEXT(1000) },
  { id: 'other', ...TEXT(1000) },
];
const NEW_RX_BY_ID = new Map(NEW_RX_QUESTIONS.map((question) => [question.id, question]));
// Detail free text is required only when its parent answer says the condition applies. An explicit
// `no` never requires details, and an unanswered parent never silently becomes `no`.
export const NEW_RX_CONDITIONAL = [
  { detail: 'allergyDetails', parent: 'allergies', when: ['yes'] },
  { detail: 'otherPharmacyDetails', parent: 'otherPharmacy', when: ['yes'] },
  { detail: 'medsChangedDetails', parent: 'medsChanged', when: ['yes'] },
  { detail: 'symptomDetails', parent: 'symptoms', when: ['yes'] },
  { detail: 'otcDetails', parent: 'otc', when: ['yes'] },
  { detail: 'smokingAmount', parent: 'smoking', when: ['current'] },
  { detail: 'missedDetails', parent: 'adherence', when: ['sometimes-missed', 'often-missed'] },
  { detail: 'pregnancyDue', parent: 'pregnancy', when: ['yes'] },
];

export function questionsFor(formVersion) {
  return formVersion === NEW_RX_FORM_VERSION ? NEW_RX_QUESTIONS : CONSULTATION_QUESTIONS;
}

export function normalizeNewRxAnswers(input, { requireComplete = false } = {}) {
  const result = normalizeLayer(input, Object.fromEntries(NEW_RX_BY_ID), { rejectUnknown: true });
  if (!result.ok) return result;
  // A detail whose parent does not apply is not stored, so a stale detail cannot be read as current.
  for (const rule of NEW_RX_CONDITIONAL) {
    if (!rule.when.includes(result.answers[rule.parent])) delete result.answers[rule.detail];
  }
  if (requireComplete) {
    for (const question of NEW_RX_QUESTIONS) {
      if (question.required && !result.answers[question.id]) return { ok: false, code: 'consultation-incomplete' };
    }
    for (const rule of NEW_RX_CONDITIONAL) {
      if (rule.when.includes(result.answers[rule.parent]) && !result.answers[rule.detail]) {
        return { ok: false, code: 'consultation-incomplete' };
      }
    }
  }
  return result;
}

export function normalizeAnswersFor(formVersion, input, options) {
  return formVersion === NEW_RX_FORM_VERSION
    ? normalizeNewRxAnswers(input, options)
    : normalizeConsultationAnswers(input, options);
}

export function missingQuestionsFor(formVersion, publicAnswers = {}) {
  const questions = questionsFor(formVersion);
  const missing = questions
    .filter((question) => publicAnswers[question.id] === undefined || publicAnswers[question.id] === '')
    .map((question) => question.id);
  for (const rule of NEW_RX_CONDITIONAL) {
    const questionsById = new Map(questions.map((question) => [question.id, question]));
    if (questionsById.has(rule.detail) && rule.when.includes(publicAnswers[rule.parent])
      && !publicAnswers[rule.detail]) missing.push(rule.detail);
  }
  return missing;
}

export function buildNewRxSummary(publicAnswers = {}, { locale = 'fr' } = {}) {
  return {
    locale,
    kind: 'new-rx',
    reason: publicAnswers.reason ?? '',
    medication: publicAnswers.medication ?? '',
    relevantHistory: [publicAnswers.context, publicAnswers.otherPharmacyDetails,
      publicAnswers.medsChangedDetails, publicAnswers.allergyDetails]
      .filter((value) => typeof value === 'string' && value),
    productsTried: [publicAnswers.otc, publicAnswers.otcDetails, publicAnswers.other]
      .filter((value) => typeof value === 'string' && value),
    adherence: publicAnswers.adherence ?? '',
    preferences: publicAnswers.brandOnly ?? '',
    socialContext: '',
    redFlags: [],
    missing: missingQuestionsFor(NEW_RX_FORM_VERSION, publicAnswers),
    patientClosing: publicAnswers.other ?? '',
    unverified: true,
  };
}

// The patient's own closing words are a separate, unverified transcript comment. They never replace
// the structured `other` answer and never carry a private value: the caller redacts before storage.
export function normalizeFinalComment(value) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, code: 'invalid-answer' };
  const text = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!text) return { ok: true, value: null };
  if (text.length > 1000 || CONTROL.test(text)) return { ok: false, code: 'invalid-answer' };
  return { ok: true, value: text };
}

export const FOLLOW_UP_STATUSES = ['pending', 'completed', 'cancelled'];
// Manual priority, deliberately separate from due-date grouping: 1 urgent, 2 moderate, 3 low.
export const FOLLOW_UP_PRIORITIES = [1, 2, 3];
export const FOLLOW_UP_PRIORITY_LABELS = { 1: 'urgent', 2: 'moderate', 3: 'low' };
