import { CATALOG } from './i18n.mjs';
import { INTAKE_COPY } from './intake-copy.mjs';
import { CONSULTATION_QUESTIONS, LOCALES, PRIVATE_FIELDS, normalizeEmail, normalizePostalCode, normalizePrivacyConsent, normalizeText, validIsoDate } from './schema.mjs';
import { deriveRamq, normalizeRamq } from '../shared/ramq.mjs';
import { PL67_INTENTS } from './pl67.mjs';

export { LOCALES };

const STANDALONE_EXCLUDED_QUESTIONS = new Set(['preferences', 'clsc', 'support']);
const BINARY_REPRO_VALUES = ['yes', 'no'];
const STANDALONE_SEX_VALUES = ['female', 'male', 'other'];

function identityFieldsFor({ retainLegacy = false } = {}) {
  return [
    ...['firstName', 'lastName', 'phone', 'ramq', 'sex', 'dateOfBirth', 'address', 'postalCode', 'allergies', 'intolerances', 'pregnant', 'dueDate', 'breastfeeding']
      .map((id) => {
        const base = PRIVATE_FIELDS[id];
        if (!retainLegacy && id === 'sex') return { id, kind: 'enum', values: STANDALONE_SEX_VALUES };
        if (!retainLegacy && (id === 'pregnant' || id === 'breastfeeding')) {
          return { id, kind: 'enum', values: BINARY_REPRO_VALUES };
        }
        return { id, ...base };
      }),
    // Optional anthropometrics live in the private layer and are accepted as decimals (see
    // normalizeLayer); they are never required and never reach the handoff copy.
    ...['heightCm', 'weightKg'].map((id) => ({ id, ...PRIVATE_FIELDS[id] })),
    { id: 'email', kind: 'text', max: 254 },
  ];
}

const IDENTITY = identityFieldsFor();
const IDENTITY_REQUIRED = new Set(['firstName', 'lastName', 'phone', 'ramq', 'sex']);

// The patient's own reason category, kept short: five clear options instead of the eight internal
// PL67 codes. Legacy cases may still carry any of `PL67_INTENTS`, so that list stays the validation
// authority while the visible options are the five below.
export const PATIENT_INTENTS = ['symptoms', 'renewal', 'chronic-followup', 'prevention', 'other'];
// A detail free text is kept only while its parent answer says the condition applies; a stale detail
// is deleted so it cannot be read as a current statement.
const STANDALONE_CONDITIONAL_RULES = [
  { parent: 'smoking', when: ['yes'], detail: 'smokingAmount' },
  { parent: 'alcohol', when: ['yes'], detail: 'alcoholPerWeek' },
  { parent: 'otherPharmacy', when: ['yes'], detail: 'otherPharmacyDetails' },
  { parent: 'medsChanged', when: ['yes'], detail: 'medsChangedDetails' },
  { parent: 'otcNatural', when: ['yes'], detail: 'otcNaturalDetails' },
];
const IDENTITY_HINTS = {};
const CATEGORY = {
  fr: 'Type de consultation', en: 'Consultation type',
  vi: 'Loại tư vấn', es: 'Tipo de consulta',
  el: 'Τύπος συμβουλευτικής', it: 'Tipo di consulenza',
  'zh-Hans': '咨询类型', 'zh-Hant': '諮詢類型',
};

export function standaloneDefinition(locale) {
  const copy = INTAKE_COPY[locale];
  const catalog = CATALOG[locale];
  const localize = (field, label, hint) => ({
    ...field, label, hint,
    values: field.values?.map((value) => ({
      value, label: catalog.enum?.[field.id]?.[value] ?? value,
    })),
  });
  return {
    copy,
    identityLabels: {
      sex: catalog.fields.sex, dateOfBirth: catalog.fields.dateOfBirth,
      sexFemale: catalog.enum?.sex?.female ?? 'Female', sexMale: catalog.enum?.sex?.male ?? 'Male',
    },
    fullNameLabel: catalog.fields.fullName ?? catalog.privateLabels?.fullName ?? 'Nom complet',
    identity: IDENTITY.map((field) => ({
      ...localize(field, field.id === 'email' ? catalog.auth.email : catalog.fields[field.id],
        IDENTITY_HINTS[locale]?.[field.id] ?? ''),
      required: IDENTITY_REQUIRED.has(field.id),
    })),
    questions: CONSULTATION_QUESTIONS
      .filter((field) => !STANDALONE_EXCLUDED_QUESTIONS.has(field.id))
      .map((field) => localize(field, catalog.questions[field.id].q, catalog.questions[field.id].hint)),
    intent: {
      label: CATEGORY[locale],
      values: PATIENT_INTENTS.map((value) => ({ value, label: copy.intent.values[value] ?? value })),
      // Every legacy code stays renderable for cases stored before the five-option list.
      allValues: PL67_INTENTS.map((value) => ({ value, label: copy.intent.values[value] ?? value })),
      blank: copy.intent.blank,
    },
    conditionalRules: STANDALONE_CONDITIONAL_RULES.map((rule) => ({ ...rule, when: [...rule.when] })),
  };
}

export function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeLayer(fields, answers, required) {
  if (!record(answers)) return null;
  const normalized = {};
  for (const [id, value] of Object.entries(answers)) {
    const field = fields.find((item) => item.id === id);
    if (!field) return null;
    if (field.kind === 'enum' && !field.values.includes(value)) return null;
    if (field.kind === 'number') {
      // Anthropometrics are decimal; the questionnaire's 0–10 intensity stays an integer.
      if (field.id === 'weightKg' || field.id === 'heightCm') {
        if (typeof value !== 'number' || !Number.isFinite(value)
          || value < field.min || value > field.max) return null;
        normalized[id] = Math.round(value * 10) / 10;
        continue;
      }
      if (!Number.isInteger(value) || value < field.min || value > field.max) return null;
      normalized[id] = value;
      continue;
    }
    if (field.kind === 'text') {
      const cleaned = id === 'email' ? normalizeEmail(value) : normalizeText(value, field.max);
      if (cleaned === null) return null;
      if (cleaned) normalized[id] = cleaned;
    } else {
      normalized[id] = value;
    }
  }
  if (!normalized[required]) return null;
  return Object.fromEntries(Object.entries(normalized).sort(([a], [b]) => a.localeCompare(b)));
}

const INTAKE_CATEGORIES = new Set(['consultation', 'voyage', 'cou', 'nouveau-dossier', 'vaccination']);
const QA_GROUPS = new Set(['red_flags', 'clinical', 'context', 'tried']);
const PHOTO_DATA_URL_RE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]{16,220000}$/;

function extractAdaptiveAnswers(rawAnswers) {
  if (!record(rawAnswers)) return null;
  const { category, dynamicQa, photoAttachment, dictationUsed, ...rest } = rawAnswers;
  const extra = {};
  if (category !== undefined && category !== null && category !== '') {
    const cleanCat = typeof category === 'string' ? category.trim().toLowerCase() : '';
    if (!INTAKE_CATEGORIES.has(cleanCat)) return null;
    extra.category = cleanCat;
  }
  if (dynamicQa !== undefined) {
    if (!Array.isArray(dynamicQa) || dynamicQa.length > 25) return null;
    const cleaned = [];
    for (const item of dynamicQa) {
      if (!record(item)) return null;
      const question = normalizeText(item.question ?? '', 260);
      const rawAns = Array.isArray(item.answer)
        ? item.answer.map((part) => String(part ?? '')).join(', ')
        : String(item.answer ?? '');
      const answer = normalizeText(rawAns, 500);
      if (question === null || answer === null) return null;
      if (!question && !answer) continue;
      const id = normalizeText(String(item.id ?? `q${cleaned.length + 1}`), 64) || `q${cleaned.length + 1}`;
      cleaned.push({
        id,
        group: QA_GROUPS.has(item.group) ? item.group : 'clinical',
        question,
        answer: answer || '—',
        isRedFlag: Boolean(item.isRedFlag),
      });
    }
    if (cleaned.length) extra.dynamicQa = cleaned;
  }
  if (photoAttachment !== undefined && photoAttachment !== null) {
    if (!record(photoAttachment) || typeof photoAttachment.dataUrl !== 'string'
      || !PHOTO_DATA_URL_RE.test(photoAttachment.dataUrl)) {
      return null;
    }
    const mimeMatch = /^data:(image\/(?:jpeg|png|webp));base64,/.exec(photoAttachment.dataUrl);
    extra.photoAttachment = {
      dataUrl: photoAttachment.dataUrl,
      mimeType: mimeMatch?.[1] ?? 'image/jpeg',
      ...(Number.isInteger(photoAttachment.width) && photoAttachment.width > 0 && photoAttachment.width <= 4096
        ? { width: photoAttachment.width } : {}),
      ...(Number.isInteger(photoAttachment.height) && photoAttachment.height > 0 && photoAttachment.height <= 4096
        ? { height: photoAttachment.height } : {}),
      ...(Number.isInteger(photoAttachment.bytes) && photoAttachment.bytes > 0 && photoAttachment.bytes <= 250_000
        ? { bytes: photoAttachment.bytes } : {}),
    };
  }
  if (dictationUsed !== undefined) {
    if (typeof dictationUsed !== 'boolean') return null;
    if (dictationUsed) extra.dictationUsed = true;
  }
  return { rest, extra };
}

export function normalizeHandoff(body, { retainLegacy = false } = {}) {
  const keys = ['locale', 'intent', 'storageConsent', 'privacyConsent', 'answers', 'identity', 'attempt'];
  // Retained cases created before S5A can still carry the removed shareConsent flag. Accept it only
  // while renewing that exact stored payload; new intake keeps the strict key list.
  if (!record(body) || !Object.keys(body).every((key) => keys.includes(key) || (retainLegacy && key === 'shareConsent'))
      || !LOCALES.includes(body.locale) || body.storageConsent !== true
      || (body.intent !== null && !PL67_INTENTS.includes(body.intent))) return null;
  const privacy = normalizePrivacyConsent(body.privacyConsent);
  if (!privacy.ok) return null;
  const questionFields = retainLegacy
    ? CONSULTATION_QUESTIONS
    : CONSULTATION_QUESTIONS.filter((field) => !STANDALONE_EXCLUDED_QUESTIONS.has(field.id));
  const splitAnswers = extractAdaptiveAnswers(body.answers);
  if (!splitAnswers) return null;
  if (splitAnswers.extra.category === 'cou' && !String(splitAnswers.rest.reason ?? '').trim()) {
    splitAnswers.rest = {
      ...splitAnswers.rest,
      reason: {
        fr: 'Contraception orale d’urgence (COU)',
        en: 'Emergency oral contraception (ECP)',
        vi: 'Thuốc tránh thai khẩn cấp đường uống (ECP)',
        es: 'Anticoncepción oral de emergencia (AOE)',
        el: 'Επείγουσα από του στόματος αντισύλληψη (ECP)',
        it: 'Contraccezione orale d’emergenza (COE)',
        'zh-Hans': '紧急口服避孕（ECP）',
        'zh-Hant': '緊急口服避孕（ECP）',
      }[body.locale] || 'Contraception orale d’urgence (COU)',
    };
  }
  if (splitAnswers.extra.category === 'nouveau-dossier' && !String(splitAnswers.rest.reason ?? '').trim()) {
    splitAnswers.rest = {
      ...splitAnswers.rest,
      reason: {
        fr: 'Nouveau dossier patient',
        en: 'New patient file',
        vi: 'Hồ sơ bệnh nhân mới',
        es: 'Expediente de paciente nuevo',
        el: 'Νέος φάκελος ασθενούς',
        it: 'Nuova scheda paziente',
        'zh-Hans': '新患者档案',
        'zh-Hant': '新患者檔案',
      }[body.locale] || 'Nouveau dossier patient',
    };
  }
  const baseAnswers = normalizeLayer(questionFields, splitAnswers.rest, 'reason');
  if (!baseAnswers) return null;
  const answers = Object.fromEntries(
    Object.entries({ ...baseAnswers, ...splitAnswers.extra }).sort(([a], [b]) => a.localeCompare(b)),
  );
  // A detail whose parent is not `yes` is not stored: a stale "which pharmacy?" text must never be
  // read as a current statement once the parent answer changed.
  for (const rule of STANDALONE_CONDITIONAL_RULES) {
    if (!rule.when.includes(answers[rule.parent])) delete answers[rule.detail];
  }
  if (!record(body.identity)) return null;
  // Legacy single-field names are split for older cases; the form now sends firstName/lastName.
  const raw = { ...body.identity };
  if (!raw.firstName && !raw.lastName && typeof raw.fullName === 'string') {
    const parts = (normalizeText(raw.fullName, 120) ?? '').split(/\s+/).filter(Boolean);
    raw.firstName = parts.shift() ?? '';
    raw.lastName = parts.join(' ');
  }
  const fields = identityFieldsFor({ retainLegacy });
  const allowed = new Set(fields.map((field) => field.id));
  const filtered = Object.fromEntries(Object.entries(raw).filter(([key]) => allowed.has(key)));
  const identity = normalizeLayer(fields, filtered, 'firstName');
  if (!answers || !identity || !identity.lastName || !identity.phone) return null;
  if (!retainLegacy && !identity.sex) return null;
  identity.fullName = normalizeText(`${identity.firstName} ${identity.lastName}`, 120);
  if (!identity.fullName) return null;
  if (!validIsoDate(identity.dateOfBirth)) return null;
  if (identity.pregnant === 'yes') {
    // New intake must give a due date. A retained legacy case may predate the field, so renewal keeps
    // the pregnancy answer without inventing a date; an invalid stored date is dropped, never kept.
    if (!validIsoDate(identity.dueDate)) {
      if (!retainLegacy) return null;
      delete identity.dueDate;
    }
  } else {
    delete identity.dueDate;
  }
  const ramq = identity.ramq ? normalizeRamq(identity.ramq) : null;
  if (identity.ramq && !ramq) return null;
  if (ramq) {
    const derived = deriveRamq(ramq);
    if (!derived.ok) return null;
    if (derived.dob && identity.dateOfBirth !== derived.dob) return null;
    if (derived.ambiguous && !derived.centuryCandidates.includes(identity.dateOfBirth)) return null;
    identity.ramq = ramq;
  }
  if (identity.postalCode !== undefined) {
    const postalCode = normalizePostalCode(identity.postalCode);
    if (!postalCode) return null;
    identity.postalCode = postalCode;
  }
  // Without a RAMQ card the birth date, street address and postal code are the identity minimum.
  if (!ramq && !(identity.address && identity.postalCode)) return null;
  return {
    locale: body.locale, intent: body.intent, storageConsent: true, answers, identity,
    ...(privacy.privacyConsent ? { privacyConsent: privacy.privacyConsent } : {}),
  };
}
