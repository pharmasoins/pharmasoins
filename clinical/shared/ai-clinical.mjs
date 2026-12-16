// Zero-PII Clinical AI Engine for Pharmasoins.
// Runs identically in Node.js, Cloudflare Workers, and Cloudflare Pages Functions.
// Strictly strips all identifying fields before any outbound AI request and verifies
// every clinical citation against protocols/references-catalog.json.

import {
  AI_DEFAULT_PROVIDER,
  AI_FALLBACK_PROVIDER,
  BEDROCK_REGION,
  BEDROCK_HOST,
  BEDROCK_DEFAULT_MODEL,
  ALLOWED_BEDROCK_CANADA_MODELS,
  VERTEX_REGION,
  VERTEX_HOST,
  VERTEX_DEFAULT_MODEL,
  ALLOWED_VERTEX_MONTREAL_MODELS,
  AI_PROVIDERS,
  modelDisplayLabel,
  computeClinicalReasoningEffort,
  invokeClinicalAi,
  testAiConnection,
  getPublicAiStatus as getBasePublicAiStatus,
  resetPoolState,
} from './ai-provider.mjs';
import {
  LOCAL_IDENTIFIER_FIELDS,
  ageToFiveYearBand,
  scrubOutboundText,
  stripIdentifiersForInference,
  rehydrateLocalNote,
} from './privacy-pipeline.mjs';
import { REFERENCES_CATALOG } from './references-catalog-data.mjs';
import { searchReferences } from './references-catalog.mjs';
import {
  AQPP_DISCLAIMER,
  buildCompactDecisionTreeGuidance,
  matchAqppClaimabilityRules,
} from './aqpp-claimability-data.mjs';
import { fetchClinicalKnowledgeContext, isSafePublicHttpsUrl } from './dkg-rag.mjs';
import {
  SUPPORTED_LOCALES,
  LOCALE_LANGUAGE_NAMES,
  YES_NO_UNKNOWN,
  AI_DISCLAIMERS,
  SEVEN_DIMENSION_IDS,
  getLocalizedCouProtocol,
  getLocalizedHypertensionProtocol,
  getLocalizedVoyageProtocol,
  getLocalizedGeneralProtocol,
  getLocalizedNewFileProtocol,
  getSevenDimensionQuestions,
} from './cou-questions-i18n.mjs';
export {
  assistConsultation,
  generateTechGuidance,
  generateEvaluationDraft,
  generateInterventionDraft,
  generateDocumentationDraft,
  generateFollowUpSuggestion,
  parseNaturalFollowUpText,
  translateClinicalSummary,
  ingestClinicalData,
  formatStructuredClinicalNote,
} from './ai-workflow-assist.mjs';
import {
  scrubMultilineText,
  sanitizeExtraContext,
  sanitizePreviousAnalysis,
  normalizeUnifiedAnalysisDrafts,
  isNewFileOrNewRxContext,
  stripInternalRagMentions,
} from './ai-workflow-assist.mjs';
export {
  AI_DEFAULT_PROVIDER,
  AI_FALLBACK_PROVIDER,
  BEDROCK_REGION,
  BEDROCK_HOST,
  BEDROCK_DEFAULT_MODEL,
  ALLOWED_BEDROCK_CANADA_MODELS,
  VERTEX_REGION,
  VERTEX_HOST,
  VERTEX_DEFAULT_MODEL,
  ALLOWED_VERTEX_MONTREAL_MODELS,
  AI_PROVIDERS,
  modelDisplayLabel,
  computeClinicalReasoningEffort,
  invokeClinicalAi,
  testAiConnection,
  resetPoolState,
  fetchClinicalKnowledgeContext,
  LOCAL_IDENTIFIER_FIELDS,
  ageToFiveYearBand,
  scrubOutboundText,
  stripIdentifiersForInference,
  rehydrateLocalNote,
};

/**
 * Public AI status plus the vision-specific safety flags. Server-side vision stays disabled unless
 * the deployment explicitly opts in; an allowed capture still requires a manual crop attestation.
 */
export function getPublicAiStatus(env = null) {
  const status = getBasePublicAiStatus(env);
  return {
    ...status,
    managedVisionEnabled: env?.ALLOW_MANAGED_VISION === 'true',
    privacySummaryFr: 'Traitement au Canada seulement : AWS Bedrock Canada (ca-central-1 Montréal / ca-west-1 Calgary, ZDR mode=none, BAA HIPAA) en principal avec repli automatique Google Cloud Vertex AI Montréal (northamerica-northeast1). Chaque appel est sans état et n’entraîne aucun entraînement sur vos données. Double minimisation locale avant l’envoi : bande d’âge de 5 ans (jamais l’âge exact ni la date de naissance) et pare-feu PII qui retire noms, NAM/RAMQ, téléphone, courriel, adresse et dates. L’analyse de captures d’écran côté serveur est désactivée par défaut.',
  };
}

export const AI_PRIVACY_NOTICE = 'Jamais envoyé à l’IA : nom, RAMQ, téléphone, courriel, adresse et photos.';

export function localAiMeta(effortRes = null, fallbackMeta = null) {
  return {
    provider: 'local',
    providerLabel: 'Protocoles locaux QC',
    model: 'protocol-qc-v1',
    modelDisplay: 'Protocoles locaux QC',
    tier: 'local',
    reasoningEffort: effortRes?.effort === 'high' ? 'high' : 'low',
    reasoningReasons: Array.isArray(effortRes?.reasons) ? effortRes.reasons : [],
    noTraining: true,
    zdrGuaranteed: true,
    zdrEnforced: true,
    privacySummaryFr: 'Traitement 100 % local sans appel réseau externe.',
    ...(fallbackMeta?.lastFailureCode ? { lastFailureCode: fallbackMeta.lastFailureCode } : {}),
    ...(fallbackMeta?.aiUnavailable ? { aiUnavailable: true } : {}),
    ...(fallbackMeta?.vertexUnavailable ? { vertexUnavailable: true } : {}),
  };
}

const CATEGORIES = new Set(['consultation', 'voyage', 'cou', 'vaccination', 'nouveau-dossier']);
const QUESTION_GROUPS = new Set(['red_flags', 'clinical', 'context', 'tried']);
const QUESTION_TYPES = new Set(['yesno', 'single', 'multi', 'text', 'scale']);
const TRIAGE_LEVELS = new Set(['pharmacy-treatable', 'further-assessment', 'medical-referral', 'emergency-911']);

function strictFiniteNum(val, { positive = false, min = -Infinity, max = Infinity } = {}) {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'string' && !val.trim()) return null;
  const n = Number(typeof val === 'string' ? val.replace(',', '.') : val);
  if (!Number.isFinite(n)) return null;
  if (positive && n <= 0) return null;
  if (n < min || n > max) return null;
  return n;
}

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function cleanStr(value, max = 500) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, max);
}

const FALLBACK_YES_NO_UNKNOWN = {
  fr: { yes: 'Oui', no: 'Non', unknown: 'Je ne sais pas' },
  en: { yes: 'Yes', no: 'No', unknown: 'Not sure' },
  vi: { yes: 'Có', no: 'Không', unknown: 'Không chắc' },
  es: { yes: 'Sí', no: 'No', unknown: 'No estoy seguro' },
  el: { yes: 'Ναι', no: 'Όχι', unknown: 'Δεν είμαι σίγουρος' },
  it: { yes: 'Sì', no: 'No', unknown: 'Non sono sicuro' },
  'zh-Hans': { yes: '是', no: '否', unknown: '不确定' },
  'zh-Hant': { yes: '是', no: '否', unknown: '不確定' },
};

function localizedYesNoUnknown(locale) {
  const fb = FALLBACK_YES_NO_UNKNOWN[locale] ?? FALLBACK_YES_NO_UNKNOWN.fr;
  let raw = null;
  try {
    if (typeof YES_NO_UNKNOWN === 'function') raw = YES_NO_UNKNOWN(locale);
    else if (isObj(YES_NO_UNKNOWN)) raw = YES_NO_UNKNOWN[locale] ?? null;
  } catch {
    raw = null;
  }
  const pick = (key, idx) => {
    if (Array.isArray(raw)) {
      const item = raw[idx];
      if (typeof item === 'string' && item.trim()) return item;
      if (isObj(item)) {
        const val = item[key] ?? item.label ?? item[locale] ?? '';
        if (typeof val === 'string' && val.trim()) return val;
      }
      return '';
    }
    if (isObj(raw)) {
      const val = raw[key] ?? raw[`${key}Label`] ?? raw[`${key}_label`] ?? '';
      if (typeof val === 'string' && val.trim()) return val;
    }
    return '';
  };
  return [
    { value: 'yes', label: pick('yes', 0) || fb.yes },
    { value: 'no', label: pick('no', 1) || fb.no },
    { value: 'unknown', label: pick('unknown', 2) || fb.unknown },
  ];
}

export function languageNameFor(locale) {
  let raw = '';
  try {
    if (typeof LOCALE_LANGUAGE_NAMES === 'function') raw = LOCALE_LANGUAGE_NAMES(locale);
    else if (isObj(LOCALE_LANGUAGE_NAMES)) raw = LOCALE_LANGUAGE_NAMES[locale] ?? '';
  } catch {
    raw = '';
  }
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (locale === 'ar') return 'Arabic';
  if (locale === 'en') return 'English';
  if (locale === 'fr' || !locale) return 'French';
  return String(locale);
}

export function buildPatientLanguageContextRule(scrubbed) {
  const srcLoc = String(scrubbed?.patientLocale || '').trim();
  const tgtLoc = scrubbed?.locale === 'en' ? 'en' : 'fr';
  if (!srcLoc || srcLoc === tgtLoc) return '';
  const srcName = scrubbed?.patientLanguage || languageNameFor(srcLoc);
  const tgtName = tgtLoc === 'en' ? 'clinical English' : 'French (Québec clinical style)';
  return ` Patient source language context: the patient originally submitted in ${srcName} (${srcLoc}). Patients frequently type without accents or diacritics (e.g. ASCII Vietnamese "Bi ho" = "bị ho" = cough, "dau hong" = "đau họng" = sore throat, "sot" = "sốt" = fever, "khong" = "không" = no, "3 ngay" = "3 ngày" = 3 days). Use ${srcName} context to interpret any untranslated or abbreviated patient wording accurately, AND write 100% of every clinical output field (including Subjective / S — Subjectif and patientSummary) strictly in ${tgtName} — NEVER leave foreign-language text verbatim.`;
}

function disclaimerForLocale(locale) {
  let raw = null;
  try {
    if (typeof AI_DISCLAIMERS === 'function') raw = AI_DISCLAIMERS(locale);
    else if (isObj(AI_DISCLAIMERS)) raw = AI_DISCLAIMERS[locale] ?? null;
  } catch {
    raw = null;
  }
  const text = typeof raw === 'string' ? raw : (isObj(raw) ? (raw.text ?? raw.disclaimer ?? '') : '');
  if (typeof text === 'string' && text.trim()) return text.trim();
  return locale === 'en'
    ? 'Questions are for pharmacist preparation only and do not establish a diagnosis.'
    : 'Ces questions préparent l’évaluation du pharmacien et ne remplacent pas un avis clinique.';
}

function computeAgeYearsFromDob(dob) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dob ?? '').trim());
  if (!m) return null;
  const now = new Date();
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1900 || year > now.getUTCFullYear() || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  let age = now.getUTCFullYear() - year;
  const curMonth = now.getUTCMonth() + 1;
  if (curMonth < month || (curMonth === month && now.getUTCDate() < day)) age -= 1;
  return age >= 0 && age <= 120 ? age : null;
}

/**
 * Parse a coarse age band ("0-4 ans", "5-9 ans", "75-79 ans", "85+ ans") into numeric bounds.
 * Also accepts a bare age number so unit tests can pass an exact age as a fallback.
 * Returns { lo, hi } (hi = Infinity for open-ended bands) or null when unknown.
 */
function parseAgeBandBounds(ageBand) {
  if (typeof ageBand === 'number') {
    return Number.isFinite(ageBand) && ageBand >= 0 && ageBand <= 120
      ? { lo: Math.trunc(ageBand), hi: Math.trunc(ageBand) }
      : null;
  }
  const text = String(ageBand ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!text) return null;
  const range = /^(\d{1,3})\s*(?:-|–|—|à|a|to)\s*(\d{1,3})\b/.exec(text);
  if (range) {
    const lo = Number(range[1]);
    const hi = Number(range[2]);
    if (Number.isFinite(lo) && Number.isFinite(hi) && hi >= lo) return { lo, hi };
    return null;
  }
  const openEnded = /^(\d{1,3})\s*\+/.exec(text);
  if (openEnded) {
    const lo = Number(openEnded[1]);
    if (Number.isFinite(lo)) return { lo, hi: Number.POSITIVE_INFINITY };
    return null;
  }
  const single = /^(\d{1,3})\s*(?:ans?|years?|yrs?)?$/.exec(text);
  if (single) {
    const lo = Number(single[1]);
    if (Number.isFinite(lo)) return { lo, hi: lo };
  }
  return null;
}

/**
 * Numeric age bounds for the coarse band actually sent to the model, falling back to a numeric
 * `ageYears` only when a caller (unit tests, local protocol code) passed one explicitly.
 */
function resolveAgeBounds(scrubbed) {
  return parseAgeBandBounds(scrubbed?.ageBand) ?? parseAgeBandBounds(scrubbed?.ageYears);
}

/**
 * Direct identifiers are stripped in one shared pass so every caller gets identical behaviour:
 * known names/identifiers first, then the hard RAMQ / email / phone / postal / date / address rules.
 * Clinical numbers (HTA 152/94, irbesartan 150 mg, DFGe 65) are left intact.
 *
 * Order matters: the hard patterns run first so an address, phone or e-mail is tokenized as a whole
 * (`[REDACTED_EMAIL]`) instead of being half-consumed by a known-name token such as "jean".
 */
export function scrubTextForAi(value, max = 1200, bannedTokens = []) {
  const cleaned = cleanStr(String(value ?? ''), max);
  if (!cleaned) return '';
  const patterned = scrubOutboundText(cleaned, []).scrubbedText;
  const tokens = Array.isArray(bannedTokens) ? bannedTokens.filter((t) => typeof t === 'string' && t.trim()) : [];
  if (!tokens.length) return patterned;
  return scrubOutboundText(patterned, tokens).scrubbedText;
}

function normalizeCategory(raw) {
  const val = String(raw ?? '').trim().toLowerCase();
  if (CATEGORIES.has(val)) return val;
  if (val === 'travel') return 'voyage';
  if (val === 'ecp' || val === 'contraception') return 'cou';
  if (val === 'vaccine' || val === 'prevention') return 'vaccination';
  return 'consultation';
}

function sanitizeDynamicQa(list, bannedTokens = []) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list.slice(0, 25)) {
    if (!isObj(item)) continue;
    const question = scrubTextForAi(item.question || item.label || '', 260, bannedTokens);
    const answer = scrubTextForAi(
      Array.isArray(item.answer) ? item.answer.join(', ') : String(item.answer ?? ''),
      500,
      bannedTokens,
    );
    if (!question && !answer) continue;
    out.push({
      id: cleanStr(String(item.id ?? `q${out.length + 1}`), 64) || `q${out.length + 1}`,
      group: QUESTION_GROUPS.has(item.group) ? item.group : 'clinical',
      question,
      answer: answer || '—',
      isRedFlag: Boolean(item.isRedFlag),
    });
  }
  return out;
}

function sanitizeVitals(vitals) {
  if (!Array.isArray(vitals)) return [];
  return vitals.slice(0, 12).filter(isObj).map((v) => ({
    kind: cleanStr(v.kind || '', 40),
    measuredOn: cleanStr(v.measuredOn || '', 20),
    sbp: strictFiniteNum(v.sbp, { positive: true, min: 40, max: 300 }),
    dbp: strictFiniteNum(v.dbp, { positive: true, min: 20, max: 200 }),
    glucose: strictFiniteNum(v.glucose, { positive: true, min: 0.5, max: 60 }),
    unit: cleanStr(v.unit || '', 16),
  }));
}

function sanitizeLabs(labs, bannedTokens = []) {
  if (!Array.isArray(labs)) return [];
  return labs.slice(0, 24).filter(isObj).map((l) => ({
    name: scrubTextForAi(l.name || l.analyte || '', 80, bannedTokens),
    value: l.value !== undefined && l.value !== null ? scrubTextForAi(String(l.value), 32, bannedTokens) : '',
    unit: cleanStr(l.unit || '', 24),
    date: cleanStr(l.date || '', 20),
  })).filter((l) => l.name && l.value);
}

const IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_IMAGE_CHARS = 950_000;

/**
 * Allowlist at most 4 safe, bounded image data URLs (png/jpeg/webp).
 * Invalid, oversized or non-data-URL entries are dropped instead of failing the call.
 */
export function sanitizeImages(images) {
  if (!Array.isArray(images)) return [];
  const out = [];
  for (const item of images) {
    if (typeof item !== 'string') continue;
    const value = item.trim();
    if (!value || value.length > MAX_IMAGE_CHARS) continue;
    if (!IMAGE_DATA_URL_RE.test(value)) continue;
    out.push(value);
    if (out.length >= 4) break;
  }
  return out;
}

function toNumber(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(String(raw).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function normalizeIsoDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? '').trim());
  return m ? m[0] : todayIsoDate();
}

const OFFLINE_LAB_DEFS = [
  { key: 'creatinine', name: 'Créatinine', unit: 'µmol/L', re: /\b(?:cr[ée]atinine|creatinine)\b\s*(?:[:=]\s*)?(\d{1,4}(?:[.,]\d+)?)\s*(µmol\/l|umol\/l|mg\/dl)?/i },
  { key: 'dfge', name: 'DFGe', unit: 'mL/min/1,73 m²', re: /\b(?:dfge|egfr|d[ée]bit de filtration glom[ée]rulaire|gfr)\b\s*(?:[:=]\s*)?(\d{1,3}(?:[.,]\d+)?)\s*(ml\/min(?:\/1[.,]?73\s*m[²2])?)?/i },
  { key: 'potassium', name: 'Potassium', unit: 'mmol/L', re: /\b(?:potassium|k\+)\b\s*(?:[:=]\s*)?(\d{1,2}(?:[.,]\d+)?)\s*(mmol\/l|meq\/l)?/i },
  { key: 'sodium', name: 'Sodium', unit: 'mmol/L', re: /\b(?:sodium|na\+)\b\s*(?:[:=]\s*)?(\d{2,3}(?:[.,]\d+)?)\s*(mmol\/l|meq\/l)?/i },
  { key: 'hba1c', name: 'HbA1c', unit: '%', re: /\b(?:hba1c|a1c)\b\s*(?:[:=]\s*)?(\d{1,2}(?:[.,]\d+)?)\s*(%)?/i },
  { key: 'glycemie-a-jeun', name: 'Glycémie à jeun', unit: 'mmol/L', re: /\bglyc[ée]mie\s+[àa]\s+jeun\b\s*(?:[:=]\s*)?(\d{1,2}(?:[.,]\d+)?)\s*(mmol\/l|g\/l)?/i },
  { key: 'ldl', name: 'LDL', unit: 'mmol/L', re: /\bldl(?:[-\s]?c)?\b\s*(?:[:=]\s*)?(\d{1,2}(?:[.,]\d+)?)\s*(mmol\/l|g\/l)?/i },
  { key: 'hdl', name: 'HDL', unit: 'mmol/L', re: /\bhdl(?:[-\s]?c)?\b\s*(?:[:=]\s*)?(\d{1,2}(?:[.,]\d+)?)\s*(mmol\/l|g\/l)?/i },
  { key: 'cholesterol-total', name: 'Cholestérol total', unit: 'mmol/L', re: /\bcholest[ée]rol\s+total\b\s*(?:[:=]\s*)?(\d{1,2}(?:[.,]\d+)?)\s*(mmol\/l|g\/l)?/i },
  { key: 'triglycerides', name: 'Triglycérides', unit: 'mmol/L', re: /\b(?:triglyc[ée]rides?|tg)\b\s*(?:[:=]\s*)?(\d{1,2}(?:[.,]\d+)?)\s*(mmol\/l|g\/l)?/i },
  { key: 'tsh', name: 'TSH', unit: 'mUI/L', re: /\btsh\b\s*(?:[:=]\s*)?(\d{1,2}(?:[.,]\d+)?)\s*(mui\/l|miu\/l|ui\/l|mu\/l)?/i },
  { key: 'inr', name: 'RIN / INR', unit: '', re: /\b(?:rin|inr)\b\s*(?:[:=]\s*)?(\d{1,2}(?:[.,]\d+)?)/i },
  { key: 'alt', name: 'ALT', unit: 'U/L', re: /\b(?:alt|alat)\b\s*(?:[:=]\s*)?(\d{1,3}(?:[.,]\d+)?)\s*(u\/l|ui\/l|iu\/l)?/i },
  { key: 'ast', name: 'AST', unit: 'U/L', re: /\b(?:ast|asat)\b\s*(?:[:=]\s*)?(\d{1,3}(?:[.,]\d+)?)\s*(u\/l|ui\/l|iu\/l)?/i },
  { key: 'hemoglobine', name: 'Hémoglobine', unit: 'g/L', re: /\b(?:h[ée]moglobine|hb)\b\s*(?:[:=]\s*)?(\d{2,3}(?:[.,]\d+)?)\s*(g\/l|g\/dl)?/i },
];

const OFFLINE_CONDITION_DEFS = [
  { re: /\b(?:hta|hypertension|tension art[ée]rielle [ée]lev[ée]e|high blood pressure)\b/i, label: 'Hypertension' },
  { re: /\b(?:diab[èe]te|diabetes)\b/i, label: 'Diabète' },
  { re: /\b(?:dyslipid[ée]mie|hypercholest[ée]rol[ée]mie)\b/i, label: 'Dyslipidémie' },
  { re: /\b(?:hypothyro[ïi]die)\b/i, label: 'Hypothyroïdie' },
  { re: /\b(?:asthme|asthma)\b/i, label: 'Asthme' },
  { re: /\b(?:migraine)\b/i, label: 'Migraine' },
  { re: /\b(?:mpoc|bpco|copd)\b/i, label: 'MPOC' },
  { re: /\b(?:insuffisance cardiaque|heart failure)\b/i, label: 'Insuffisance cardiaque' },
];

const OFFLINE_MED_DEFS = [
  { re: /\bamlodipine\b/i, label: 'Amlodipine' },
  { re: /\b(?:metformine|metformin)\b/i, label: 'Metformine' },
  { re: /\b(?:atorvastatine|atorvastatin)\b/i, label: 'Atorvastatine' },
  { re: /\b(?:rosuvastatine|rosuvastatin)\b/i, label: 'Rosuvastatine' },
  { re: /\bramipril\b/i, label: 'Ramipril' },
  { re: /\blosartan\b/i, label: 'Losartan' },
  { re: /\bvalsartan\b/i, label: 'Valsartan' },
  { re: /\b(?:hydrochlorothiazide|hctz)\b/i, label: 'Hydrochlorothiazide' },
  { re: /\bbisoprolol\b/i, label: 'Bisoprolol' },
  { re: /\bmetoprolol\b/i, label: 'Metoprolol' },
  { re: /\b(?:l[ée]vothyroxine|levothyroxine|synthroid)\b/i, label: 'Lévothyroxine' },
  { re: /\bgliclazide\b/i, label: 'Gliclazide' },
  { re: /\b(?:empagliflozine|empagliflozin)\b/i, label: 'Empagliflozine' },
  { re: /\b(?:dapagliflozine|dapagliflozin)\b/i, label: 'Dapagliflozine' },
  { re: /\b(?:sitagliptine|sitagliptin)\b/i, label: 'Sitagliptine' },
  { re: /\b(?:warfarine|warfarin|coumadin)\b/i, label: 'Warfarine' },
  { re: /\b(?:apixaban|eliquis)\b/i, label: 'Apixaban' },
  { re: /\b(?:rivaroxaban|xarelto)\b/i, label: 'Rivaroxaban' },
  { re: /\b(?:salbutamol|ventolin)\b/i, label: 'Salbutamol' },
  { re: /\bfluticasone\b/i, label: 'Fluticasone' },
  { re: /\bprednisone\b/i, label: 'Prednisone' },
  { re: /\b(?:omeprazole|om[ée]prazole)\b/i, label: 'Oméprazole' },
  { re: /\bpantoprazole\b/i, label: 'Pantoprazole' },
  { re: /\bsertraline\b/i, label: 'Sertraline' },
  { re: /\bcitalopram\b/i, label: 'Citalopram' },
];

/**
 * Deterministic Québec DSQ / vital parser. Works with zero API key and zero network.
 * Extracts BP, pulse, glycemia, temperature, weight/height, common DSQ labs,
 * chronic conditions and current medications from free text.
 */
export function parseClinicalTextOffline(text, measuredDate) {
  const raw = String(text ?? '');
  const date = normalizeIsoDate(measuredDate);
  const extractedVitals = [];

  let bp = /\b(?:ta|t\.a\.|tension(?:\s+art[ée]rielle)?|pression\s+art[ée]rielle|bp|blood\s+pressure)\b\s*(?:[:=]\s*)?(\d{2,3})\s*[\/\\]\s*(\d{2,3})/i.exec(raw);
  if (!bp) {
    const bare = /\b(\d{2,3})\s*[\/\\]\s*(\d{2,3})\b/.exec(raw);
    if (bare) {
      const s = toNumber(bare[1]);
      const d = toNumber(bare[2]);
      if (s !== null && d !== null && s >= 70 && s <= 260 && d >= 40 && d <= 160 && s > d) bp = bare;
    }
  }
  if (bp) {
    const sbp = toNumber(bp[1]);
    const dbp = toNumber(bp[2]);
    if (sbp !== null && dbp !== null) {
      extractedVitals.push({
        kind: 'blood-pressure',
        sbp,
        dbp,
        pulse: null,
        glucose: null,
        measuredOn: date,
        note: `TA ${sbp}/${dbp} mmHg`,
      });
    }
  }

  const hr = /\b(?:pouls|fc|fr[ée]quence\s+cardiaque|heart\s+rate|hr)\b\s*(?:[:=]\s*)?(\d{2,3})\b/i.exec(raw);
  if (hr) {
    const pulse = toNumber(hr[1]);
    if (pulse !== null && pulse >= 25 && pulse <= 240) {
      extractedVitals.push({
        kind: 'heart-rate',
        sbp: null,
        dbp: null,
        pulse,
        glucose: null,
        measuredOn: date,
        note: `Pouls ${pulse}/min`,
      });
    }
  }

  const gly = /\b(?:glyc[ée]mie(?:\s+[àa]\s+jeun)?|glucose|glycemia|blood\s+glucose)\b\s*(?:[:=]\s*)?(\d{1,2}(?:[.,]\d+)?)\s*(mmol\/l|g\/l)?/i.exec(raw);
  if (gly) {
    const glucose = toNumber(gly[1]);
    if (glucose !== null && glucose > 0 && glucose < 50) {
      extractedVitals.push({
        kind: 'glycemia',
        sbp: null,
        dbp: null,
        pulse: null,
        glucose,
        measuredOn: date,
        note: `Glycémie ${glucose} ${cleanStr(gly[2] || 'mmol/L', 16)}`,
      });
    }
  }

  const temp = /\b(?:temp[ée]rature|temp|t°|fi[èe]vre)\b\s*(?:[:=]\s*)?(3[4-9](?:[.,]\d)?|4[0-3](?:[.,]\d)?)\s*(?:°\s*c|°c|celsius)?/i.exec(raw);
  if (temp) {
    const temperature = toNumber(temp[1]);
    if (temperature !== null && temperature >= 34 && temperature <= 43) {
      extractedVitals.push({
        kind: 'temperature',
        sbp: null,
        dbp: null,
        pulse: null,
        glucose: null,
        measuredOn: date,
        note: `Température ${temperature} °C`,
      });
    }
  }

  let weightKg = null;
  // Metric weight always wins when kg is explicitly present.
  const weight = /\b(?:poids|weight)\b\s*(?:[:=]\s*)?(\d{2,3}(?:[.,]\d+)?)\s*kg/i.exec(raw)
    || /\b(\d{2,3}(?:[.,]\d+)?)\s*kg\b/i.exec(raw);
  if (weight) {
    const w = toNumber(weight[1]);
    if (w !== null && w >= 20 && w <= 350) weightKg = w;
  }
  // Imperial weight: pounds / livres (50 lbs, 160 lb, poids: 165 livres).
  if (weightKg === null) {
    const imperialWeight = /\b(?:poids|weight)\b\s*(?:[:=]\s*)?(\d{1,3}(?:[.,]\d+)?)\s*(?:lbs?|livres?)\b/i.exec(raw)
      || /\b(\d{1,3}(?:[.,]\d+)?)\s*(?:lbs?|livres?)\b/i.exec(raw);
    if (imperialWeight) {
      const pounds = toNumber(imperialWeight[1]);
      if (pounds !== null && pounds >= 5 && pounds <= 700) {
        weightKg = Math.round((pounds / 2.2046226218) * 10) / 10;
      }
    }
  }

  let heightCm = null;
  // Metric height always wins when cm is explicitly present (175cm or 175 cm).
  const height = /\b(?:taille|height|grandeur)\b\s*(?:[:=]\s*)?(\d{2,3}(?:[.,]\d+)?)\s*cm/i.exec(raw)
    || /\b(\d{2,3})\s*cm\b/i.exec(raw);
  if (height) {
    const h = toNumber(height[1]);
    if (h !== null && h >= 100 && h <= 250) heightCm = h;
  }
  // Imperial height: feet/inches (5'10", 5' 10", 5 pi 10 po) then inches (69 po / 69 in),
  // then meters (1.75 m — deliberately never matches mmHg / mmol / mL / min).
  if (heightCm === null) {
    const feetInches = /\b(\d{1,2})\s*(?:pi(?:eds?)?|ft|feet|['’])(?=\s|$|\d|["”])\s*(?:(\d{1,2})\s*(?:po(?:uces?)?|in(?:ches?)?|["”]))?/i.exec(raw);
    if (feetInches) {
      const feet = toNumber(feetInches[1]);
      const inches = feetInches[2] !== undefined ? toNumber(feetInches[2]) : 0;
      if (feet !== null && inches !== null && feet >= 3 && feet <= 8 && inches >= 0 && inches <= 11) {
        const totalInches = feet * 12 + inches;
        const cm = Math.round(totalInches * 2.54 * 10) / 10;
        if (cm >= 100 && cm <= 250) heightCm = cm;
      }
    }
  }
  if (heightCm === null) {
    const inchesOnly = /\b(\d{1,2}(?:[.,]\d+)?)\s*(?:po(?:uces?)?|in(?:ches?)?)\b/i.exec(raw)
      || /(\d{1,2}(?:[.,]\d+)?)\s*["”]/.exec(raw);
    if (inchesOnly) {
      const inches = toNumber(inchesOnly[1]);
      if (inches !== null && inches >= 20 && inches <= 100) {
        const cm = Math.round(inches * 2.54 * 10) / 10;
        if (cm >= 100 && cm <= 250) heightCm = cm;
      }
    }
  }
  if (heightCm === null) {
    const meters = /(?:^|\s)(\d[.,]\d{1,2})\s*m(?:\b|\s|[.,;]|$)/i.exec(raw);
    if (meters) {
      const m = toNumber(meters[1]);
      if (m !== null && m >= 1 && m <= 2.5) heightCm = Math.round(m * 100);
    }
  }

  const extractedLabs = [];
  for (const def of OFFLINE_LAB_DEFS) {
    if (extractedLabs.some((l) => l.key === def.key)) continue;
    const match = def.re.exec(raw);
    if (!match) continue;
    const value = toNumber(match[1]);
    if (value === null) continue;
    const unit = cleanStr(match[2] || def.unit || '', 24);
    extractedLabs.push({
      key: def.key,
      name: def.name,
      value: String(value),
      unit,
      date,
    });
  }

  const extractedConditions = [...new Set(
    OFFLINE_CONDITION_DEFS.filter((def) => def.re.test(raw)).map((def) => def.label),
  )];
  const extractedMeds = [...new Set(
    OFFLINE_MED_DEFS.filter((def) => def.re.test(raw)).map((def) => def.label),
  )];

  const summaryBits = [];
  const bpVital = extractedVitals.find((v) => v.kind === 'blood-pressure');
  if (bpVital) summaryBits.push(`TA ${bpVital.sbp}/${bpVital.dbp}`);
  const glyVital = extractedVitals.find((v) => v.kind === 'glycemia');
  if (glyVital) summaryBits.push(`glycémie ${glyVital.glucose} mmol/L`);
  const hrVital = extractedVitals.find((v) => v.kind === 'heart-rate');
  if (hrVital) summaryBits.push(`pouls ${hrVital.pulse}/min`);
  if (extractedLabs.length) summaryBits.push(`${extractedLabs.length} analyses (${extractedLabs.slice(0, 3).map((l) => l.name).join(', ')})`);
  if (weightKg !== null) summaryBits.push(`poids ${weightKg} kg`);
  if (heightCm !== null) summaryBits.push(`taille ${heightCm} cm`);
  if (extractedConditions.length) summaryBits.push(`conditions : ${extractedConditions.join(', ')}`);
  const imperialDetected = /\b(?:lbs?|livres?|pi(?:eds?)?|po(?:uces?)?|ft|pieds?|pouces?)\b/i.test(raw);
  const summaryNote = summaryBits.length
    ? `Ingestion : ${summaryBits.join(' ; ')}${imperialDetected ? ' (unités impériales converties en kg/cm)' : ''}.`
    : 'Aucune donnée clinique structurée détectée dans le texte fourni.';

  return {
    summaryNote: cleanStr(summaryNote, 400),
    extractedVitals,
    extractedLabs,
    extractedBiometrics: { weightKg, heightCm },
    extractedConditions,
    extractedMeds,
  };
}

const ADDRESS_STOP_WORDS = new Set([
  'rue', 'avenue', 'ave', 'boulevard', 'boul', 'chemin', 'rang', 'route', 'place',
  'allee', 'allée', 'cote', 'côte', 'montee', 'montée', 'street', 'road', 'drive',
  'apt', 'app', 'appartement', 'suite', 'bureau', 'montreal', 'montréal', 'quebec',
  'québec', 'laval', 'longueuil', 'gatineau', 'sherbrooke', 'canada', 'saint', 'sainte',
]);

export function extractBannedTokens(input = {}) {
  const src = isObj(input) ? input : {};
  const form = isObj(src.form) ? src.form : {};
  const identity = isObj(src.identity) ? src.identity : (isObj(form.identity) ? form.identity : {});
  const nameTokens = [identity.firstName, identity.lastName, identity.fullName, src.firstName, src.lastName]
    .flatMap((v) => {
      const s = String(v ?? '').trim();
      return s ? [s, ...s.split(/[\s'-]+/)] : [];
    })
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
  const directTokens = [
    identity.ramq,
    identity.phone,
    identity.email,
    identity.dateOfBirth,
    identity.address,
    identity.street,
    identity.postalCode,
  ]
    .map((v) => String(v ?? '').trim())
    .filter((s) => s.length >= 4);
  const addrWordTokens = [identity.address, identity.street]
    .flatMap((v) => String(v ?? '').split(/[\s,]+/))
    .map((s) => s.trim())
    .filter((s) => s.length >= 4 && !/^\d+$/.test(s) && !ADDRESS_STOP_WORDS.has(s.toLowerCase()));
  return [...new Set([...nameTokens, ...directTokens, ...addrWordTokens])];
}

/**
 * Strictly allowlist and scrub clinical fields for outbound AI processing.
 * Explicitly excludes names, RAMQ, DOB, phone, email, address, postal code, and photos.
 */
export function scrubClinicalPayloadForAi(input = {}) {
  const src = isObj(input) ? input : {};
  const form = isObj(src.form) ? src.form : {};
  const answers = isObj(src.answers) ? src.answers : (isObj(form.answers) ? form.answers : {});
  const identity = isObj(src.identity) ? src.identity : (isObj(form.identity) ? form.identity : {});
  const clinical = isObj(src.clinical) ? src.clinical : {};

  const rawLocale = src.locale ?? form.locale;
  const locale = SUPPORTED_LOCALES.includes(rawLocale) ? rawLocale : 'fr';
  const rawPatientLocale = src.patientLocale
    ?? src.sourceLocale
    ?? form.sourceLocale
    ?? form.patientLocale
    ?? answers.sourceLocale
    ?? (form.locale && form.locale !== locale ? form.locale : null);
  const patientLocaleClean = typeof rawPatientLocale === 'string' ? rawPatientLocale.trim() : '';
  const patientLocale = SUPPORTED_LOCALES.includes(patientLocaleClean)
    ? patientLocaleClean
    : (/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/i.test(patientLocaleClean) ? patientLocaleClean : '');
  const patientLanguage = patientLocale ? languageNameFor(patientLocale) : '';
  const category = normalizeCategory(src.category ?? answers.category ?? form.intent);
  const bannedTokens = extractBannedTokens(src);
  const motif = scrubTextForAi(
    src.motif ?? answers.reason ?? '',
    1000,
    bannedTokens,
  );
  const rawAge = strictFiniteNum(src.ageYears ?? src.age, { min: 0, max: 120 });
  const rawDob = identity.dateOfBirth || identity.dob || src.dateOfBirth || src.dob || '';
  const ageYears = rawAge !== null && Number.isInteger(rawAge) ? rawAge : computeAgeYearsFromDob(rawDob);
  const ageBand = ageToFiveYearBand(rawDob) || (ageYears !== null ? ageToFiveYearBand(ageYears) : '');

  const sexVal = String(src.sex ?? identity.sex ?? '').toLowerCase();
  const sex = ['female', 'male', 'other'].includes(sexVal) ? sexVal : '';

  const pickClean = (val, max = 300) => {
    const cleaned = scrubTextForAi(val ?? '', max, bannedTokens);
    return cleaned || '';
  };

  return {
    locale,
    ...(patientLocale ? { patientLocale, patientLanguage } : {}),
    category,
    motif,
    // Exact age and date of birth never leave the device: only the coarse 5-year band is shared.
    ageBand,
    sex,
    weightKg: strictFiniteNum(src.weightKg ?? identity.weightKg ?? clinical.weightKg, { positive: true, min: 1, max: 400 }),
    heightCm: strictFiniteNum(src.heightCm ?? identity.heightCm ?? clinical.heightCm, { positive: true, min: 30, max: 260 }),
    pregnant: pickClean(src.pregnant ?? identity.pregnant, 40),
    breastfeeding: pickClean(src.breastfeeding ?? identity.breastfeeding, 40),
    allergies: pickClean(src.allergies ?? identity.allergies ?? answers.allergies, 400),
    intolerances: pickClean(src.intolerances ?? identity.intolerances ?? answers.intolerances, 400),
    smoking: pickClean(src.smoking ?? answers.smoking, 80),
    alcohol: pickClean(src.alcohol ?? answers.alcohol, 80),
    otherPharmacy: pickClean(src.otherPharmacy ?? answers.otherPharmacyDetails ?? answers.otherPharmacy, 240),
    medsChanged: pickClean(src.medsChanged ?? answers.medsChangedDetails ?? answers.medsChanged, 300),
    otcNatural: pickClean(src.otcNatural ?? answers.otcNaturalDetails ?? answers.otcNatural, 300),
    onset: pickClean(answers.onset, 120),
    course: pickClean(answers.course, 80),
    intensity: strictFiniteNum(answers.intensity, { min: 0, max: 10 }),
    location: pickClean(answers.location, 120),
    tried: pickClean(answers.tried, 400),
    associated: pickClean(answers.associated, 400),
    dynamicQa: sanitizeDynamicQa(src.dynamicQa ?? answers.dynamicQa, bannedTokens),
    conditions: Array.isArray(clinical.conditions)
      ? clinical.conditions.slice(0, 12).map((c) => scrubTextForAi(String(c?.label ?? c ?? ''), 120, bannedTokens)).filter(Boolean)
      : [],
    vitals: sanitizeVitals(clinical.vitals ?? src.vitals),
    labs: sanitizeLabs(clinical.labs ?? src.labs, bannedTokens),
    pharmacistClarification: scrubTextForAi(
      src.pharmacistClarification ?? clinical.pharmacistClarification ?? '',
      1500,
      bannedTokens,
    ),
  };
}

function stripJsonFences(text) {
  const raw = String(text ?? '').trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
  return match ? match[1].trim() : raw;
}

function fold(str) {
  return String(str ?? '')
    .replace(/[đð]/gi, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function detectConsultationTopic(motif, category, locale = '') {
  if (category === 'voyage') return 'voyage';
  if (category === 'cou') return 'cou';
  if (category === 'vaccination') return 'vaccination';
  if (category === 'nouveau-dossier') return 'nouveau-dossier';
  const m = fold(motif);
  const loc = String(locale ?? '').trim().toLowerCase();
  if (/(hypertension|hipertension|ipertensione|υπερτασ|\bhta\b|tension art|pression art|blood pressure|high blood pressure|\bhbp\b|\bta elevee\b|presion arterial|huyet ap|αρτηριακη πιεση|pressione arteriosa|血压|血壓)/.test(m)) return 'hypertension';
  if (/\b(cou|plan\s*b|ella|ulipristal|levonorgestrel)\b|contraception.*urgence|pilule du lendemain|morning.?after/.test(m)) return 'cou';
  if (/(gorge|pharyng|angine|amygdal|avaler|mal de gorge|sore throat|throat|strep|\bdau\s+hong\b|\bviem\s+hong\b)/.test(m)) return 'pharyngitis';
  if (/(urinaire|urine|uriner|brulure.*urin|cystite|vessie|uti|bladder|dysuri|\btieu\s+buot\b|\btieu\s+rat\b|\bnhiem\s+trung\s+tieu\b)/.test(m)) return 'uti';
  if (/(oeil|yeux|paupiere|conjonctiv|vision|lentille|eye|pink eye|conjunctiv|\bdau\s+mat\b|\bdo\s+mat\b|\bnho\s+mat\b)/.test(m)) return 'eye';
  if (/(peau|bouton|eruption|rougeur|demangeaison|eczema|zona|urticaire|psoriasis|rash|skin|itch|shingles|\bngua\s+da\b|\bnoi\s+man\b|\bphat\s+ban\b)/.test(m)) return 'skin';
  if (
    /(toux|rhume|sinus|nasal|congestion|bronch|poumon|asthme|respir|cough|sinusit|flu|grippe|\bbi\s+ho\b|\bthuoc\s+ho\b|\bsiro\s+ho\b|\bcam\s+cum\b|\bnghet\s+mui\b|\bso\s+mui\b|\bkho\s+tho\b)/.test(m)
    || /\bho\s+(?:khan|co\s+dom|nhieu|keo\s+dai|tu)\b/.test(m)
    || (loc === 'vi' && /\bho\b/.test(m))
  ) {
    return 'respiratory';
  }
  if (/(ventre|estomac|nausee|vomis|diarrh|reflux|brulure.*estomac|constip|abdom|stomach|gi|\bdau\s+bung\b|\btieu\s+chay\b|\bbuon\s+non\b|\btrao\s+nguoc\b|\btao\s+bon\b)/.test(m)) return 'gi';
  if (/(tete|migraine|mal de dos|dos|entorse|douleur|articulation|headache|back pain|pain|\bdau\s+dau\b|\bdau\s+lung\b|\bnhuc\s+dau\b|\bsot\b)/.test(m)) return 'pain';
  return 'general';
}

function qItem(id, group, type, fr, en, extra = {}) {
  const isEn = extra.locale === 'en';
  const out = {
    id,
    group,
    type,
    label: isEn ? en : fr,
  };
  if (extra.options) out.options = extra.options.map((o) => ({ value: o.value, label: isEn ? o.en : o.fr }));
  if (extra.redFlagIf !== undefined) out.redFlagIf = extra.redFlagIf;
  if (extra.placeholder) out.placeholder = isEn ? (extra.placeholderEn || extra.placeholder) : extra.placeholder;
  return out;
}

function deterministicQuestions(topic, locale) {
  // Localized protocols shared with the multilingual intake questions bundle.
  if (topic === 'cou') return getLocalizedCouProtocol(locale);
  if (topic === 'hypertension') return getLocalizedHypertensionProtocol(locale);
  if (topic === 'voyage') return getLocalizedVoyageProtocol(locale);
  if (topic === 'nouveau-dossier') return getLocalizedNewFileProtocol(locale);
  if (topic === 'general' || topic === 'pain' || (locale !== 'fr' && locale !== 'en')) {
    return getLocalizedGeneralProtocol(locale);
  }

  const L = { locale };
  const yns = {
    ...L,
    options: [
      { value: 'yes', fr: 'Oui', en: 'Yes' },
      { value: 'no', fr: 'Non', en: 'No' },
      { value: 'unknown', fr: 'Je ne sais pas', en: 'Not sure' },
    ],
  };

  if (topic === 'vaccination') {
    return {
      topicLabel: locale === 'en' ? 'Vaccination' : 'Vaccination',
      questions: [
        qItem('vax_target', 'clinical', 'multi', 'Quel(s) vaccin(s) souhaitez-vous recevoir ou vérifier ?', 'Which vaccine(s) would you like to receive or review?', {
          ...L,
          options: [
            { value: 'influenza', fr: 'Grippe (influenza)', en: 'Influenza (flu)' },
            { value: 'covid', fr: 'COVID-19', en: 'COVID-19' },
            { value: 'shingles', fr: 'Zona (Shingrix)', en: 'Shingles (Shingrix)' },
            { value: 'rsv', fr: 'VRS (virus respiratoire syncytial)', en: 'RSV' },
            { value: 'pneumo', fr: 'Pneumocoque', en: 'Pneumococcal' },
            { value: 'tdap', fr: 'Tétanos / dCaT', en: 'Tetanus / Tdap' },
            { value: 'hpv', fr: 'VPH', en: 'HPV' },
            { value: 'hep', fr: 'Hépatite A / B', en: 'Hepatitis A / B' },
          ],
        }),
        qItem('vax_dose', 'context', 'single', 'S’agit-il d’une première dose ou d’un rappel ?', 'Is this a first dose or a booster / follow-up dose?', {
          ...L,
          options: [
            { value: 'first', fr: 'Première dose / nouvelle série', en: 'First dose / new series' },
            { value: 'booster', fr: 'Rappel / 2e dose', en: 'Booster / 2nd dose' },
            { value: 'unsure', fr: 'À vérifier au dossier', en: 'Need pharmacy to check' },
          ],
        }),
        qItem('vax_anaphylaxis', 'red_flags', 'yesno', 'Avez-vous déjà eu une réaction allergique grave (anaphylaxie) après un vaccin antérieur ?', 'Have you ever had a severe allergic reaction (anaphylaxis) after a prior vaccine?', { ...yns, redFlagIf: 'yes' }),
        qItem('vax_fever', 'red_flags', 'yesno', 'Avez-vous de la fièvre (> 38,0 °C) ou une infection aiguë modérée à grave aujourd’hui ?', 'Do you have a fever (> 38.0 °C) or an acute moderate-to-severe illness today?', { ...yns, redFlagIf: 'yes' }),
        qItem('vax_bleed_immune', 'clinical', 'yesno', 'Prenez-vous un anticoagulant ou un traitement affectant le système immunitaire ?', 'Do you take a blood thinner or medication affecting your immune system?', yns),
        qItem('vax_notes', 'tried', 'text', 'Autre précision (lieu de vaccination souhaité, carnet antérieur) :', 'Additional note (preferred arm/timing, prior vaccine record):', L),
      ],
    };
  }

  if (topic === 'pharyngitis') {
    const out = {
      topicLabel: locale === 'en' ? 'Sore throat' : 'Mal de gorge',
      questions: [
        qItem('throat_breath', 'red_flags', 'yesno', 'Avez-vous une difficulté importante à respirer ?', 'Do you have significant difficulty breathing?', { ...yns, redFlagIf: 'yes' }),
        qItem('throat_trismus', 'red_flags', 'yesno', 'Avez-vous de la difficulté à ouvrir complètement la bouche ?', 'Do you have difficulty opening your mouth fully?', { ...yns, redFlagIf: 'yes' }),
        qItem('throat_saliva', 'red_flags', 'yesno', 'Êtes-vous incapable d’avaler votre salive ou votre voix est-elle étouffée (« patate chaude ») ?', 'Are you unable to swallow saliva or is your voice muffled?', { ...yns, redFlagIf: 'yes' }),
        qItem('throat_neck', 'red_flags', 'yesno', 'Avez-vous de la difficulté à pencher la tête vers l’avant ou une raideur de la nuque ?', 'Do you have neck stiffness or difficulty bending your head forward?', { ...yns, redFlagIf: 'yes' }),
        qItem('throat_fever', 'clinical', 'yesno', 'Avez-vous fait de la fièvre (≥ 38,0 °C) ?', 'Have you had a fever (≥ 38.0 °C)?', yns),
        qItem('throat_cough', 'clinical', 'yesno', 'Avez-vous de la toux ?', 'Do you have a cough?', yns),
        qItem('throat_nodes', 'clinical', 'yesno', 'Avez-vous des ganglions sensibles ou gonflés dans le cou ?', 'Do you have tender or swollen lymph nodes in your neck?', yns),
        qItem('throat_exudate', 'clinical', 'yesno', 'Avez-vous observé des plaques blanches ou un dépôt sur les amygdales ?', 'Have you noticed white patches or exudates on your tonsils?', yns),
        qItem('throat_course', 'context', 'single', 'Comment vos symptômes évoluent-ils ?', 'How are your symptoms evolving?', {
          ...L,
          options: [
            { value: 'worsening', fr: 'En aggravation', en: 'Getting worse' },
            { value: 'stable', fr: 'Stables', en: 'Stable' },
            { value: 'improving', fr: 'En amélioration', en: 'Improving' },
          ],
        }),
        qItem('throat_tried', 'tried', 'text', 'Qu’avez-vous déjà essayé pour vous soulager (ex. pastilles, Tylenol, Advil, eau salée) ?', 'What have you already tried for relief (e.g., lozenges, Tylenol, Advil, salt water)?', L),
      ],
    };
    return { ...out, questions: ensureSevenDimensions(out.questions, locale) };
  }

  if (topic === 'uti') {
    const out = {
      topicLabel: locale === 'en' ? 'Urinary symptoms' : 'Symptômes urinaires',
      questions: [
        qItem('uti_flank', 'red_flags', 'yesno', 'Avez-vous une douleur dans le bas du dos / au flanc ou une fièvre / frissons ?', 'Do you have lower back / flank pain, fever, or chills?', { ...yns, redFlagIf: 'yes' }),
        qItem('uti_blood_nausea', 'red_flags', 'yesno', 'Avez-vous des nausées/vomissements ou du sang visible dans l’urine ?', 'Do you have nausea/vomiting or visible blood in your urine?', { ...yns, redFlagIf: 'yes' }),
        qItem('uti_burn_freq', 'clinical', 'yesno', 'Ressentez-vous une brûlure en urinant ou des envies fréquentes/urgentes d’uriner ?', 'Do you have burning on urination or frequent/urgent urination?', yns),
        qItem('uti_onset', 'context', 'text', 'Depuis quand ces symptômes sont-ils présents ?', 'When did these symptoms start?', { ...L, placeholder: 'ex. depuis 24 heures', placeholderEn: 'e.g. 24 hours ago' }),
        qItem('uti_recurrence', 'context', 'single', 'Avez-vous déjà eu une infection urinaire confirmée auparavant ?', 'Have you previously had a confirmed urinary tract infection?', {
          ...L,
          options: [
            { value: 'prior_yes', fr: 'Oui, il y a plus d’un mois', en: 'Yes, over a month ago' },
            { value: 'recent', fr: 'Oui, traitée récemment (< 30 jours)', en: 'Yes, treated recently (< 30 days)' },
            { value: 'never', fr: 'Non, jamais', en: 'No, never' },
          ],
        }),
        qItem('uti_tried', 'tried', 'text', 'Qu’avez-vous déjà pris pour soulager les symptômes ?', 'What have you already tried to relieve your symptoms?', L),
      ],
    };
    return { ...out, questions: ensureSevenDimensions(out.questions, locale) };
  }

  if (topic === 'eye') {
    const out = {
      topicLabel: locale === 'en' ? 'Eye / conjunctivitis' : 'Œil / conjonctivite',
      questions: [
        qItem('eye_vision_pain', 'red_flags', 'yesno', 'Avez-vous une baisse de la vision, une douleur oculaire modérée à intense ou une sensibilité marquée à la lumière ?', 'Do you have decreased vision, moderate-to-severe eye pain, or marked sensitivity to light?', { ...yns, redFlagIf: 'yes' }),
        qItem('eye_contacts', 'red_flags', 'yesno', 'Portez-vous des verres de contact ?', 'Do you wear contact lenses?', { ...yns, redFlagIf: 'yes' }),
        qItem('eye_discharge', 'clinical', 'single', 'Quel type d’écoulement observez-vous ?', 'What type of discharge do you notice?', {
          ...L,
          options: [
            { value: 'clear', fr: 'Clair / larmoiement + démangeaisons', en: 'Clear / watery + itching' },
            { value: 'purulent', fr: 'Épais / jaunâtre (paupières collées)', en: 'Thick / yellowish (crusting eyelids)' },
            { value: 'none', fr: 'Aucun écoulement', en: 'No discharge' },
          ],
        }),
        qItem('eye_laterality', 'context', 'single', 'Un seul œil ou les deux yeux sont-ils touchés ?', 'Is one eye or both eyes affected?', {
          ...L,
          options: [
            { value: 'one', fr: 'Un seul œil', en: 'One eye' },
            { value: 'both', fr: 'Les deux yeux', en: 'Both eyes' },
          ],
        }),
        qItem('eye_tried', 'tried', 'text', 'Gouttes ou compresses déjà utilisées :', 'Eye drops or compresses already used:', L),
      ],
    };
    return { ...out, questions: ensureSevenDimensions(out.questions, locale) };
  }

  if (topic === 'skin') {
    const out = {
      topicLabel: locale === 'en' ? 'Skin condition' : 'Peau / éruption',
      questions: [
        qItem('skin_urgent', 'red_flags', 'yesno', 'L’éruption s’accompagne-t-elle de fièvre, d’un gonflement des lèvres/visage ou de cloques proches des yeux ?', 'Is the rash accompanied by fever, facial/lip swelling, or blisters near your eyes?', { ...yns, redFlagIf: 'yes' }),
        qItem('skin_blisters', 'clinical', 'yesno', 'Observez-vous des vésicules / petites cloques groupées douloureuses d’un seul côté du corps ?', 'Are there painful grouped blisters/vesicles on one side of the body?', yns),
        qItem('skin_itch', 'clinical', 'yesno', 'Est-ce que cela démange ou brûle ?', 'Does it itch or burn?', yns),
        qItem('skin_location', 'context', 'text', 'Où se situent les lésions et depuis combien de temps ?', 'Where is the rash located and for how long?', L),
        qItem('skin_new', 'context', 'text', 'Nouveau médicament, savon, crème ou aliment introduit récemment ?', 'Any new medication, soap, cream, or food recently started?', L),
        qItem('skin_tried', 'tried', 'text', 'Crèmes ou antihistaminiques déjà essayés :', 'Creams or antihistamines already tried:', L),
      ],
    };
    return { ...out, questions: ensureSevenDimensions(out.questions, locale) };
  }

  if (topic === 'respiratory') {
    const out = {
      topicLabel: locale === 'en' ? 'Respiratory / cough' : 'Respiratoire / toux',
      questions: [
        qItem('resp_dyspnea', 'red_flags', 'yesno', 'Avez-vous un essoufflement au repos, une douleur thoracique ou des crachats avec du sang ?', 'Do you have shortness of breath at rest, chest pain, or blood when coughing?', { ...yns, redFlagIf: 'yes' }),
        qItem('resp_fever', 'clinical', 'yesno', 'Avez-vous de la fièvre depuis plus de 48 heures ?', 'Have you had a fever for more than 48 hours?', yns),
        qItem('resp_asthma', 'clinical', 'yesno', 'Avez-vous un diagnostic d’asthme, de MPOC ou utilisez-vous une pompe ?', 'Do you have asthma/COPD or use an inhaler?', yns),
        qItem('resp_duration', 'context', 'text', 'Depuis combien de jours avez-vous ces symptômes ?', 'How many days have you had these symptoms?', L),
        qItem('resp_tried', 'tried', 'text', 'Médicaments en vente libre déjà essayés (ex. décongestionnant, sirop) :', 'Over-the-counter remedies already tried:', L),
      ],
    };
    return { ...out, questions: ensureSevenDimensions(out.questions, locale) };
  }

  if (topic === 'gi') {
    const out = {
      topicLabel: locale === 'en' ? 'Digestive symptoms' : 'Symptômes digestifs',
      questions: [
        qItem('gi_redflag', 'red_flags', 'yesno', 'Avez-vous du sang dans les selles/vomissements, une douleur abdominale intense ou une incapacité à garder les liquides ?', 'Do you have blood in stool/vomit, severe abdominal pain, or inability to keep fluids down?', { ...yns, redFlagIf: 'yes' }),
        qItem('gi_onset', 'context', 'text', 'Depuis quand les symptômes ont-ils commencé et quelle est leur fréquence ?', 'When did symptoms start and how frequent are they?', L),
        qItem('gi_trigger', 'clinical', 'text', 'Lien avec un repas, un antibiotique récent ou un voyage ?', 'Link to a meal, recent antibiotic, or travel?', L),
        qItem('gi_tried', 'tried', 'text', 'Solutions déjà essayées (hydratation, antiacide, etc.) :', 'What have you already tried (hydration, antacid, etc.)?', L),
      ],
    };
    return { ...out, questions: ensureSevenDimensions(out.questions, locale) };
  }

  // General / pain fallback
  return getLocalizedGeneralProtocol(locale);
}

/**
 * Deterministically reject AI questions that duplicate later fixed intake steps.
 * The intake form already collects pregnancy/breastfeeding, allergies/intolerances,
 * height/weight/BMI, smoking, alcohol, other pharmacy, prescription changes and
 * general OTC / natural products. COU keeps two clinically justified exceptions:
 * a pregnancy test already done (positive) and the enzyme-inducer safety check.
 */
export function isDuplicateFixedFormQuestion(question, topic) {
  const q = fold(question);
  if (!q) return false;

  if (topic === 'cou') {
    const mentionsPregnancyTest = /(test de grossesse|pregnancy test|prueba de embarazo|test di gravidanza|τεστ εγκυμοσυν|thu que thai|thử que thai|验孕|驗孕)/.test(q);
    const mentionsPositive = /(positif|positive|positivo|positiva|θετικ|duong tinh|dương tính|阳性|陽性)/.test(q);
    if (mentionsPregnancyTest && mentionsPositive) return false;
    if (/(epilep|antiepilep|tubercul|tuberkul|hiv|vih|millepertuis|st\.? john|rifampic|rifampin|asthme severe|severe uncontrolled asthma|enzyme inducer|inducteur enzymatique)/.test(q)) return false;
  }

  if (/(pregnan|grossess|enceinte|embaraz|thai ky|thai con|εγκυ|εγκυμοσυν|gravida|gestation|怀孕|懷孕|妊娠)/.test(q)) return true;
  if (/(breastfeed|breast feeding|breast-fed|allait|lactation|amamant|θηλασ|θηλας|cho con bu|哺乳|母乳)/.test(q)) return true;

  const isAllergicReaction = /(anaphyl|reaction allerg|allergic reaction|reaccion alerg|reazione allerg|严重过敏|嚴重過敏)/.test(q);
  if (!isAllergicReaction && /(allergi|allergique|αλλεργ|di ung|dị ứng|过敏|過敏)/.test(q)) return true;
  if (/(intoleran|δυσανεξ|khong dung nap|không dung nạp|不耐受)/.test(q)) return true;

  if (/(\bheight\b|\btaille\b|\bestatura\b|\baltura\b|υψος|chieu cao|chiều cao|身高)/.test(q)) return true;
  if (/(\bweight\b|\bpoids\b|\bkg\b|\bbmi\b|\bimc\b|\bpeso\b|βαρος|cân nặng|can nang|体重|體重)/.test(q)) return true;
  if (/(\bsmok|\btabac|\bfum|\bcigarette|\btabaquismo|\bfumar|καπνισ|\bhut thuoc\b|\bhút thuốc\b|吸烟|吸菸|抽菸)/.test(q)) return true;
  if (/(\balcool|\balcohol|\bdrink|\bdrinks\b|\bboisson|αλκοολ|\bruou\b|\brượu\b|酒精|饮酒|飲酒)/.test(q)) return true;
  if (/(autre pharmac|other pharmac|different pharmac|otra farmacia|altra farmacia|αλλη φαρμακ|nha thuoc khac|nhà thuốc khác|其他药房|其他藥房)/.test(q)) return true;
  if (/(nouvelle ordonnance|nouvelles ordonnances|new prescription|prescription change|change.*prescription|changement.*ordonnance|medication change|cambio.*receta|nuova prescrizione|νεα συνταγη|don thuoc moi|đơn thuốc mới|新处方|新處方)/.test(q)) return true;
  if (/(\botc\b|over.?the.?counter|sans ordonnance|natural health|natural product|produit naturel|producto natural|prodott[oi] natural|φυσικο προϊον|thuoc khong ke don|thuốc không kê đơn|保健|非处方|非處方|自然疗法|自然療法)/.test(q)) return true;

  return false;
}

function sanitizeAiQuestions(rawQuestions, locale, topic) {
  if (!Array.isArray(rawQuestions)) return null;
  const out = [];
  for (const item of rawQuestions.slice(0, 14)) {
    if (!isObj(item)) continue;
    const label = cleanStr(item.label || item.question || '', 240);
    if (label.length < 5) continue;
    if (isDuplicateFixedFormQuestion(label, topic)) continue;
    const type = QUESTION_TYPES.has(item.type) ? item.type : 'yesno';
    const group = QUESTION_GROUPS.has(item.group) ? item.group : 'clinical';
    const entry = {
      id: cleanStr(String(item.id || `ai_q_${out.length + 1}`), 48).replace(/[^a-z0-9_-]/gi, '_') || `ai_q_${out.length + 1}`,
      group,
      type,
      label,
    };
    if (type === 'yesno') {
      entry.options = localizedYesNoUnknown(locale);
      if (group === 'red_flags' || item.redFlagIf === 'yes') entry.redFlagIf = 'yes';
    } else if ((type === 'single' || type === 'multi') && Array.isArray(item.options) && item.options.length >= 2) {
      entry.options = item.options.slice(0, 10).map((opt, idx) => {
        if (typeof opt === 'string') return { value: `opt_${idx + 1}`, label: cleanStr(opt, 100) };
        return {
          value: cleanStr(String(opt?.value || `opt_${idx + 1}`), 48),
          label: cleanStr(String(opt?.label || opt?.value || ''), 100),
        };
      }).filter((opt) => opt.label);
      if (entry.options.length < 2) entry.type = 'text';
    }
    if (item.placeholder) entry.placeholder = cleanStr(String(item.placeholder), 120);
    out.push(entry);
  }
  return out.length ? out : null;
}

/**
 * Ensure symptom consultations always ask the 7 clinical dimensions (OPQ consultation form),
 * preserving AI personalization whenever a dimension ID is already answered/tailored and inserting
 * localized defaults right before the "tried" step for any missing dimension.
 */
export function ensureSevenDimensions(questions, locale) {
  const list = Array.isArray(questions) ? [...questions] : [];
  const present = new Set(list.map((q) => String(q?.id ?? '').trim()));
  const missing = getSevenDimensionQuestions(locale).filter((q) => !present.has(q.id));
  if (!missing.length) return list;
  const triedIdx = list.findIndex((q) => q?.group === 'tried');
  if (triedIdx === -1) return [...list, ...missing];
  return [...list.slice(0, triedIdx), ...missing, ...list.slice(triedIdx)];
}

function topUpProtocolQuestions(aiQuestions, protocolQuestions, topic) {
  const out = [...aiQuestions];
  const seen = new Set(out.map((q) => fold(q.label)));
  for (const q of Array.isArray(protocolQuestions) ? protocolQuestions : []) {
    if (out.length >= 5) break;
    if (!isObj(q)) continue;
    const label = cleanStr(q.label ?? '', 240);
    if (label.length < 5) continue;
    const key = fold(label);
    if (seen.has(key) || isDuplicateFixedFormQuestion(label, topic)) continue;
    seen.add(key);
    out.push(q);
  }
  return out;
}

const FRENCH_INTERROGATIVE_RE = /\b(avez-vous|etes-vous|depuis quand|souhaitez-vous|prenez-vous|ressentez-vous|observez-vous|qu['’]avez-vous|evaluation clinique|symptomes|fievre|douleur|demangeaisons|essoufflement|ordonnance)\b/i;
const VI_DIACRITICS_RE = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;

function textMatchesLocale(text, locale) {
  const sample = String(text ?? '').trim();
  if (!sample) return false;
  const folded = fold(sample);
  if (locale === 'zh-Hans' || locale === 'zh-Hant') {
    const hanCount = (sample.match(/[\u4e00-\u9fff]/g) ?? []).length;
    if (hanCount === 0) return false;
    const latinCount = (sample.match(/[A-Za-z]/g) ?? []).length;
    const total = hanCount + latinCount;
    if (total > 0 && latinCount / total > 0.6) return false;
    return !FRENCH_INTERROGATIVE_RE.test(folded);
  }
  if (locale === 'el') {
    const greekCount = (sample.match(/[\u0370-\u03ff\u1f00-\u1fff]/g) ?? []).length;
    if (greekCount === 0) return false;
    return !FRENCH_INTERROGATIVE_RE.test(folded);
  }
  if (locale === 'vi') {
    if (FRENCH_INTERROGATIVE_RE.test(folded) && !VI_DIACRITICS_RE.test(sample)) return false;
    return true;
  }
  if (locale === 'en' || locale === 'es' || locale === 'it') {
    return !FRENCH_INTERROGATIVE_RE.test(folded);
  }
  return true;
}

/**
 * Verify that generated AI follow-up questions are actually written in the requested patient locale
 * rather than leaking French (or non-target scripts) into another language.
 */
export function questionsMatchLocale(questions, locale) {
  if (!Array.isArray(questions) || !questions.length) return false;
  const joined = questions.map((q) => String(q?.label ?? '')).filter(Boolean).join(' ');
  if (!textMatchesLocale(joined, locale)) return false;
  if (locale !== 'fr') {
    for (const q of questions) {
      if (FRENCH_INTERROGATIVE_RE.test(fold(String(q?.label ?? '')))) return false;
    }
  }
  return true;
}

/**
 * Generate tailored intake follow-up questions for a patient's category and motif.
 * Uses Vertex AI Montréal (Gemini 3.8 Flash) when the server is configured, falling back
 * deterministically to structured Quebec pharmacy protocols.
 */
export async function generateAdaptiveQuestions(
  input = {},
  { env = null, reasoningMode = 'auto', userAi = null, fetchImpl = fetch, timeoutMs = 15_000 } = {},
) {
  const scrubbed = scrubClinicalPayloadForAi(input);
  const { locale, category, motif } = scrubbed;
  const topic = detectConsultationTopic(motif, category, scrubbed.patientLocale || locale);
  const fallback = deterministicQuestions(topic, locale);
  const disclaimer = disclaimerForLocale(locale);

  // COU always works locally, even with a blank motif, and returns the 8 localized questions.
  if (topic === 'cou') {
    return {
      ok: true,
      source: 'protocol-local',
      model: 'protocol-qc-v1',
      aiMeta: localAiMeta(),
      category,
      topicLabel: fallback.topicLabel,
      questions: fallback.questions,
      disclaimer,
      privacyNotice: AI_PRIVACY_NOTICE,
    };
  }

  const languageName = languageNameFor(locale);
  const fixedFormRule = 'NEVER ask about topics already collected in the later fixed intake form: pregnancy, breastfeeding, allergies (including the allergy list), intolerances, height, weight/BMI, smoking, alcohol, other pharmacy, prescription changes, or general OTC / natural health products.';
  const couRule = topic === 'cou'
    ? ' For emergency contraception, you may ONLY ask whether a positive pregnancy test was already done; never ask general pregnancy screening.'
    : '';
  const sevenDimRule = (category === 'consultation' && topic !== 'cou' && topic !== 'hypertension')
    ? ` For clinical symptom consultations, ALWAYS include the 7 assessment dimensions using these exact IDs so the pharmacist gets a complete OPQ workup, personalizing each question's phrasing/placeholder to the patient's reason: ${SEVEN_DIMENSION_IDS.join(', ')} (gen_onset chronology, gen_location location, gen_quality quality/character, gen_intensity quantity with type "scale", gen_circumstances onset circumstances, gen_factors aggravating/relieving factors, gen_associated associated symptoms/red flags), plus 1 to 3 targeted red-flag or tried questions.`
    : '';
  const diacriticRule = ` Patients often type short keywords without accents or diacritics (e.g. ASCII Vietnamese "Bi ho" = "bị ho" = cough, "dau hong" = "đau họng" = sore throat). Infer the intended clinical symptom in ${languageName} first, then ask symptom-specific questions written in natural ${languageName} with proper diacritics.`;
  const systemPrompt = `You are a Quebec clinical pharmacist preparing targeted intake questions. Even if the patient's motif is short keywords or written in another language, write EVERY topicLabel, question label, placeholder, and option label ONLY in ${languageName} (locale: ${locale}). NEVER answer in French or English unless ${languageName} is that language.${diacriticRule} Output STRICT compact JSON only with keys: topicLabel (short string) and questions (5 to 12 short focused questions). Each question item: id, group ("red_flags"|"clinical"|"context"|"tried"), label (patient-friendly), type ("yesno"|"single"|"multi"|"text"|"scale"), redFlagIf ("yes" if group === "red_flags"), options (for single/multi: [{value, label}]). Red flags first, then clinical criteria, context, tried. ${fixedFormRule}${couRule}${sevenDimRule}`;

  const userPrompt = JSON.stringify({
    category,
    motif: motif || fallback.topicLabel,
    locale,
    languageName,
  });

  const effortRes = computeClinicalReasoningEffort({
    task: 'questions',
    scrubbed,
    userPreference: reasoningMode || userAi?.reasoningMode,
  });
  const aiRes = await invokeClinicalAi({
    env,
    task: 'questions',
    reasoningEffort: effortRes.effort,
    reasoningReasons: effortRes.reasons,
    thinkingLevel: 'LOW',
    fetchImpl,
    maxTokens: 4000,
    timeoutMs,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  });
  const aiReply = aiRes?.data ?? null;

  const aiQuestions = sanitizeAiQuestions(aiReply?.questions, locale, topic);
  if (aiQuestions && questionsMatchLocale(aiQuestions, locale)) {
    let questions = aiQuestions.length < 3
      ? topUpProtocolQuestions(aiQuestions, fallback.questions, topic)
      : aiQuestions;
    if (category === 'consultation' && topic !== 'cou' && topic !== 'hypertension') {
      questions = ensureSevenDimensions(questions, locale);
    }
    if (questions.length >= 3) {
      const rawTopicLabel = cleanStr(aiReply.topicLabel || '', 100);
      const safeTopicLabel = rawTopicLabel && textMatchesLocale(rawTopicLabel, locale)
        ? rawTopicLabel
        : fallback.topicLabel;
      return {
        ok: true,
        source: aiRes.source,
        model: aiRes.model,
        aiMeta: aiRes.aiMeta,
        category,
        topicLabel: safeTopicLabel,
        questions,
        disclaimer,
        privacyNotice: AI_PRIVACY_NOTICE,
      };
    }
  }

  return {
    ok: true,
    source: 'protocol-local',
    model: 'protocol-qc-v1',
    aiMeta: localAiMeta(effortRes, aiRes?.aiMeta),
    category,
    topicLabel: fallback.topicLabel,
    questions: fallback.questions,
    disclaimer,
    privacyNotice: AI_PRIVACY_NOTICE,
    ...(aiRes?.aiUnavailable ? { aiUnavailable: aiRes.aiUnavailable } : {}),
    ...(aiRes?.vertexUnavailable ? { vertexUnavailable: aiRes.vertexUnavailable } : {}),
  };
}

const GENERAL_REFERENCE_IDS = [
  'opq-ordre-des-pharmaciens-du-quebec',
  'inesss-repertoire-des-guides-d-usage-optimal-et-publications',
];

export function gatherCandidateCatalogReferences(scrubbed, topic) {
  const queriesByTopic = {
    pharyngitis: ['pharyngite', 'streptocoque', 'strep-test', 'gorge'],
    uti: ['infection urinaire', 'cystite', 'condition mineure'],
    eye: ['conjonctivite', 'oculaire'],
    skin: ['dermatite', 'zona', 'urticaire', 'peau'],
    respiratory: ['asthme', 'toux', 'MPOC', 'sinusite'],
    gi: ['diarrhee', 'reflux', 'gastro'],
    voyage: ['voyage', 'vaccin', 'paludisme', 'diarrhée du voyageur', 'altitude'],
    cou: ['contraception orale', 'contraception hormonale', 'contraception urgence', 'SOGC'],
    hypertension: ['hypertension', 'tension artérielle', 'pression artérielle', 'Hypertension Canada', 'SQHA', 'HTA'],
    diabetes: ['diabète', 'diabetes', 'Diabetes Canada', 'HbA1c', 'glycémie'],
    dyslipidemia: ['dyslipidémie', 'lipides', 'cholestérol', 'statines', 'CCS'],
    hypothyroidism: ['hypothyroïdie', 'TSH', 'HypoT4'],
    asthma: ['asthme', 'MPOC', 'pneumologie', 'thoracologie', 'CTS'],
    migraine: ['migraine', 'douleur', 'analgésie'],
    anticoag: ['anticoagulation', 'anticoagulants', 'thrombose', 'INR', 'AOD', 'warfarine'],
    'nouveau-dossier': ['OPQ', 'répertoire', 'bilan comparatif', 'RAMQ', 'DSQ'],
    vaccination: ['PIQ', 'immunisation', 'vaccin', 'vaccination'],
    pain: ['douleur', 'migraine', 'aines'],
    general: ['INESSS', 'OPQ', 'condition mineure', 'RXVigilance'],
  };
  const knownTopic = Object.prototype.hasOwnProperty.call(queriesByTopic, topic) && topic !== 'general';
  const terms = [
    ...(queriesByTopic[topic] ?? []),
    String(scrubbed?.motif ?? '').split(/\s+/).filter((w) => w.length >= 4).slice(0, 3),
  ].flat();

  const seen = new Set();
  const picked = [];
  const searchTopicTerm = (term) => {
    const matches = searchReferences(REFERENCES_CATALOG, { query: term });
    const f = fold(term);
    // Very short abbreviations (HTA, CCS, TSH…) must match whole words so that
    // e.g. "ophtalmologie" never matches "HTA" by substring.
    if (f.length > 4 || !f) return matches;
    const escaped = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const boundary = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`);
    return matches.filter((ref) => boundary.test(fold([
      ref.title, ref.authority, ref.category, ...(ref.tags || []),
    ].join(' '))));
  };
  for (const term of terms) {
    const matches = searchTopicTerm(term);
    for (const ref of matches) {
      if (seen.has(ref.id)) continue;
      seen.add(ref.id);
      picked.push(ref);
      if (picked.length >= 8) return picked;
    }
  }

  // A known clinical topic must not be padded with unrelated catalogue head entries
  // (e.g. pure HTA must never surface Warfarine / Hypolipéiants / Pédiculose).
  if (knownTopic) {
    if (picked.length < 2) {
      for (const id of GENERAL_REFERENCE_IDS) {
        const ref = (REFERENCES_CATALOG.references ?? []).find((r) => r.id === id);
        if (!ref || seen.has(ref.id)) continue;
        seen.add(ref.id);
        picked.push(ref);
        if (picked.length >= 2) break;
      }
    }
    return picked.slice(0, 8);
  }

  for (const ref of REFERENCES_CATALOG.references ?? []) {
    if (seen.has(ref.id)) continue;
    seen.add(ref.id);
    picked.push(ref);
    if (picked.length >= 6) break;
  }
  return picked;
}

function computeClinicalSignals(scrubbed, topic) {
  const redFlagsPresent = [];
  for (const qa of scrubbed.dynamicQa) {
    const ansFold = fold(qa.answer);
    if (qa.isRedFlag && (ansFold === 'oui' || ansFold === 'yes' || ansFold.startsWith('oui ') || ansFold.startsWith('yes '))) {
      redFlagsPresent.push(`${qa.question} (${qa.answer})`);
    }
  }

  const scores = [];
  if (topic === 'pharyngitis') {
    const ageBounds = resolveAgeBounds(scrubbed);
    const isPediatricUnder3 = ageBounds !== null && ageBounds.hi < 3;
    if (isPediatricUnder3) {
      redFlagsPresent.push(
        scrubbed.locale === 'en'
          ? 'Child under 3 years — excluded from pharmacy strep protocol (INESSS / PL 67); medical assessment required.'
          : 'Enfant de moins de 3 ans — exclu du protocole pharyngite en pharmacie (INESSS / PL 67) ; évaluation médicale requise.',
      );
    } else {
      let centor = 0;
      const qaMap = new Map(scrubbed.dynamicQa.map((q) => [q.id, fold(q.answer)]));
      const hasYes = (id) => ['oui', 'yes'].includes(qaMap.get(id) ?? '');
      if (hasYes('throat_fever')) centor += 1;
      if (qaMap.get('throat_cough') === 'non' || qaMap.get('throat_cough') === 'no') centor += 1;
      if (hasYes('throat_nodes')) centor += 1;
      if (hasYes('throat_exudate')) centor += 1;
      let ageAdj = 0;
      if (ageBounds !== null) {
        // Coarse 5-year bands: apply the McIsaac adjustment only when the whole band falls in it.
        if (ageBounds.lo >= 3 && ageBounds.hi <= 14) ageAdj = 1;
        else if (ageBounds.lo >= 45) ageAdj = -1;
      }
      const mcisaac = centor + ageAdj;
      const finalScore = ageBounds !== null ? mcisaac : centor;
      const scoreName = ageBounds !== null ? 'Score de McIsaac (Centor ajusté âge)' : 'Score de Centor (critères cliniques)';
      scores.push({
        id: 'centor_mcisaac',
        name: scoreName,
        label: scoreName,
        score: finalScore,
        max: ageBounds !== null ? 5 : 4,
        value: String(finalScore),
        interpretation: finalScore <= 2
          ? 'Risque faible (≤ 2) — test rapide (RADT) habituellement non indiqué sauf exposition symptomatique étroite à un cas SGA confirmé.'
          : 'Score modéré à élevé (≥ 3) — test rapide antigénique (RADT) indiqué avant toute antibiothérapie selon le protocole INESSS.',
      });
    }
  }

  const attentionPoints = [...redFlagsPresent];
  if (!scrubbed.allergies || /voir dossier|non pr|unknown/i.test(scrubbed.allergies)) {
    attentionPoints.push(scrubbed.locale === 'en' ? 'Verify allergies in pharmacy profile' : 'Allergies à valider au dossier pharmacie');
  } else if (!/(?:aucun|none|non|khong|οχι|sin\b|ningun|nessun|无|無)/i.test(fold(scrubbed.allergies))) {
    attentionPoints.push(`${scrubbed.locale === 'en' ? 'Reported allergy' : 'Allergie déclarée'} : ${scrubbed.allergies}`);
  }
  if (/oui|yes/i.test(scrubbed.pregnant)) {
    attentionPoints.push(scrubbed.locale === 'en' ? 'Pregnancy reported — check teratogenicity / PL 31 eligibility' : 'Grossesse déclarée — vérifier innocuité et encadrement');
  }
  if (/oui|yes/i.test(scrubbed.breastfeeding)) {
    attentionPoints.push(scrubbed.locale === 'en' ? 'Breastfeeding reported — check lactation compatibility' : 'Allaitement déclaré — vérifier compatibilité');
  }
  if (topic === 'cou') {
    const bmi = (Number(scrubbed.weightKg) > 0 && Number(scrubbed.heightCm) > 0)
      ? scrubbed.weightKg / ((scrubbed.heightCm / 100) ** 2)
      : null;
    if ((Number(scrubbed.weightKg) >= 75) || (bmi !== null && bmi >= 25)) {
      attentionPoints.push(
        scrubbed.locale === 'en'
          ? 'Weight ≥ 75 kg or BMI ≥ 25: reduced levonorgestrel efficacy — assess ulipristal (≤ 120 h) or copper IUD'
          : 'Poids ≥ 75 kg ou IMC ≥ 25 : efficacité réduite du lévonorgestrel — évaluer ulipristal (≤ 120 h) ou stérilet au cuivre',
      );
    }
  }
  if (scrubbed.pharmacistClarification) {
    attentionPoints.push(`Précision ajoutée : ${scrubbed.pharmacistClarification}`);
  }

  return { redFlagsPresent, scores, attentionPoints: [...new Set(attentionPoints)].slice(0, 6) };
}

function normalizeRefUrlKey(url) {
  return String(url ?? '').trim().replace(/\/+$/, '');
}

function verifyCatalogReferences(rawRefs, fallbackCandidates, motif, dkgCitations = []) {
  const byId = new Map((REFERENCES_CATALOG.references ?? []).map((r) => [r.id, r]));
  const byUrl = new Map((REFERENCES_CATALOG.references ?? []).map((r) => [r.url, r]));
  const verifiedDkg = [];
  const dkgById = new Map();
  const dkgByUrl = new Map();
  const seenDkgUrls = new Set();

  if (Array.isArray(dkgCitations)) {
    for (const cite of dkgCitations) {
      if (!isObj(cite)) continue;
      const cleanUrl = typeof cite.url === 'string' ? cite.url.trim() : '';
      if (!isSafePublicHttpsUrl(cleanUrl)) continue;
      const urlKey = normalizeRefUrlKey(cleanUrl);
      if (seenDkgUrls.has(urlKey)) continue;
      seenDkgUrls.add(urlKey);
      const id = cleanStr(String(cite.id || `dkg-${verifiedDkg.length + 1}`), 120) || `dkg-${verifiedDkg.length + 1}`;
      const authority = cleanStr(String(cite.authority || 'Référence clinique'), 80) || 'Référence clinique';
      const entry = {
        id,
        title: cleanStr(String(cite.title || authority || cleanUrl), 180) || cleanUrl,
        authority,
        url: cleanUrl,
        accessType: cleanStr(String(cite.accessType || 'open'), 32) || 'open',
        whyRelevant: cleanStr(String(cite.whyRelevant || ''), 240)
          || `Référence clinique (${authority}) pertinente pour : ${motif || 'consultation'}.`,
        source: 'dkg-pharmasoins',
      };
      verifiedDkg.push(entry);
      if (!dkgById.has(entry.id)) dkgById.set(entry.id, entry);
      if (!dkgByUrl.has(urlKey)) dkgByUrl.set(urlKey, entry);
    }
  }

  const verified = [];
  const seenIds = new Set();
  const seenUrls = new Set();
  let catalogCount = 0;

  const pushVerified = (item, isCatalog) => {
    if (verified.length >= 6) return false;
    const urlKey = normalizeRefUrlKey(item.url);
    if (!item.id || !urlKey) return false;
    if (seenIds.has(item.id) || seenUrls.has(urlKey)) return false;
    seenIds.add(item.id);
    seenUrls.add(urlKey);
    verified.push(item);
    if (isCatalog) catalogCount += 1;
    return true;
  };

  // Reserve room for verified DKG citations when present while keeping catalog-verified refs.
  const rawCatalogCap = verifiedDkg.length ? Math.max(4, 6 - Math.min(2, verifiedDkg.length)) : 6;
  if (Array.isArray(rawRefs)) {
    for (const entry of rawRefs.slice(0, 6)) {
      if (verified.length >= 6) break;
      const entryId = isObj(entry) ? entry.id : (typeof entry === 'string' ? entry : '');
      const entryUrl = isObj(entry) ? entry.url : (typeof entry === 'string' ? entry : '');
      const catObj = (entryId && byId.get(entryId)) || (entryUrl && byUrl.get(entryUrl));
      if (catObj) {
        if (catalogCount >= rawCatalogCap) continue;
        pushVerified({
          id: catObj.id,
          title: catObj.title,
          authority: catObj.authority,
          url: catObj.url,
          accessType: catObj.accessType,
          whyRelevant: cleanStr(isObj(entry) ? entry.whyRelevant || '' : '', 240)
            || `Référence officielle ${catObj.authority} pertinente pour : ${motif || catObj.category}.`,
        }, true);
        continue;
      }
      const dkgObj = (entryId && dkgById.get(entryId))
        || (entryUrl && dkgByUrl.get(normalizeRefUrlKey(entryUrl)));
      if (dkgObj) {
        const customWhy = cleanStr(isObj(entry) ? entry.whyRelevant || '' : '', 240);
        pushVerified(customWhy ? { ...dkgObj, whyRelevant: customWhy } : dkgObj, false);
      }
    }
  }

  const safeFallbacks = Array.isArray(fallbackCandidates) ? fallbackCandidates : [];
  const minCatalogTarget = verifiedDkg.length ? Math.min(2, safeFallbacks.length) : Math.min(4, safeFallbacks.length);
  for (const refObj of safeFallbacks) {
    if (catalogCount >= minCatalogTarget || verified.length >= 6) break;
    pushVerified({
      id: refObj.id,
      title: refObj.title,
      authority: refObj.authority,
      url: refObj.url,
      accessType: refObj.accessType,
      whyRelevant: `Référence officielle (${refObj.authority}) issue du catalogue Boîte à outils Pharmasoins.`,
    }, true);
  }

  for (const dkgObj of verifiedDkg) {
    if (verified.length >= 6) break;
    pushVerified(dkgObj, false);
  }

  for (const refObj of safeFallbacks) {
    if (verified.length >= 4) break;
    pushVerified({
      id: refObj.id,
      title: refObj.title,
      authority: refObj.authority,
      url: refObj.url,
      accessType: refObj.accessType,
      whyRelevant: `Référence officielle (${refObj.authority}) issue du catalogue Boîte à outils Pharmasoins.`,
    }, true);
  }

  return verified;
}

const TRIAGE_LABELS = {
  fr: {
    'pharmacy-treatable': 'Traitable en pharmacie',
    'further-assessment': 'Évaluation complémentaire requise',
    'medical-referral': 'Référence médicale recommandée',
    'emergency-911': 'Urgence / 911',
  },
  en: {
    'pharmacy-treatable': 'Manageable in pharmacy',
    'further-assessment': 'Further assessment needed',
    'medical-referral': 'Medical referral advised',
    'emergency-911': 'Emergency / 911',
  },
};

const GENERIC_NEW_FILE_MOTIF_RE = /^(?:nouveau(?:e)?\s+dossier(?:\s+(?:patient|pharmaceutique))?|ouverture\s+(?:de|d'un|d’un)\s+dossier(?:\s+pharmaceutique)?|transfert\s+(?:de|d'un|d’un)\s+(?:dossier|pharmacie)|new\s+(?:patient\s+)?file(?:\s+opening)?|file\s+transfer|pharmacy\s+transfer|transfer\s+of\s+(?:file|records?)|ho\s+so\s+benh\s+nhan\s+moi|expediente\s+de\s+paciente\s+nuevo|nuevo\s+expediente|νεος\s+φακελος\s+ασθενους|nuova\s+scheda\s+paziente|新患者档案|新患者檔案)$/;

const TECH_LOGISTICS_RE = /(?:livraison|delivery|ramassage|pickup|transfert|transfer|pilulier|blister|dosette)/i;

function isBlankOrNegativeAnswer(value) {
  const text = fold(cleanStr(value, 400)).replace(/[.!;,]+$/g, '').trim();
  if (!text) return true;
  return /^(?:non|no|none|nil|aucun[e]?|ras|r\.a\.s\.?|rien(?:\s+[àa]\s+signaler)?|aucun[e]?\s+probl[eè]me|pas\s+de\s+probl[eè]me|n\/a|na|-|—|pas de question|aucune question|no question|nothing(?: to report)?|not applicable|unknown|je ne sais pas|i don'?t know|no concerns?)$/.test(text);
}

function newFileAnswer(scrubbed, id, questionRe) {
  const list = Array.isArray(scrubbed?.dynamicQa) ? scrubbed.dynamicQa : [];
  const qa = list.find((entry) => entry.id === id)
    ?? list.find((entry) => questionRe && questionRe.test(fold(entry.question)));
  return qa ? String(qa.answer ?? '') : '';
}

/**
 * True only for a `nouveau-dossier` submission with no actual clinical complaint:
 * generic/empty motif, no priority question, no associated/tried/other content and
 * no red flag (including a recent hospital/ER answer). Any clinical detail keeps
 * the case on the normal clinical path.
 */
export function isRoutineNewFileWithoutClinicalMotif(scrubbed, signals = {}) {
  if (!isObj(scrubbed) || scrubbed.category !== 'nouveau-dossier') return false;
  if ((signals?.redFlagsPresent?.length ?? 0) > 0) return false;
  if (/^(?:oui|yes)\b/.test(fold(newFileAnswer(scrubbed, 'nd_recent_hospital')))) return false;

  const motif = fold(cleanStr(scrubbed.motif, 400)).replace(/[.!;,]+$/g, '').replace(/\s+/g, ' ').trim();
  if (motif && !GENERIC_NEW_FILE_MOTIF_RE.test(motif)) return false;

  const priority = newFileAnswer(
    scrubbed,
    'nd_priority_question',
    /questions?\s+pr[ée]cises|specific\s+questions|medicaments?\s+dont\s+vous\s+avez\s+besoin|medications?\s+you\s+need/,
  );
  if (!isBlankOrNegativeAnswer(priority)) return false;
  if (!isBlankOrNegativeAnswer(scrubbed.nd_priority_question)) return false;
  if (!isBlankOrNegativeAnswer(scrubbed.associated)) return false;
  if (!isBlankOrNegativeAnswer(scrubbed.tried)) return false;
  if (!isBlankOrNegativeAnswer(scrubbed.other)) return false;
  if (!isBlankOrNegativeAnswer(scrubbed.otcNatural)) return false;
  if (!isBlankOrNegativeAnswer(scrubbed.pharmacistClarification)) return false;
  return true;
}

function isTechLogisticsPlanItem(item) {
  if (!isObj(item)) return false;
  return TECH_LOGISTICS_RE.test(fold([item.category, item.label, item.detail].map((v) => String(v ?? '')).join(' ')));
}

const AI_CALCULATOR_IDS = ['bmi', 'clcr', 'egfr', 'frs'];
const AI_CALCULATOR_SET = new Set(AI_CALCULATOR_IDS);

function inferAiRelevantCalculators(scrubbed, topic, routineNewFile = false) {
  if (routineNewFile) return [];
  const relevant = new Set();
  const labs = Array.isArray(scrubbed?.labs) ? scrubbed.labs : [];
  const vitals = Array.isArray(scrubbed?.vitals) ? scrubbed.vitals : [];
  const qaText = Array.isArray(scrubbed?.dynamicQa)
    ? scrubbed.dynamicQa.map((q) => `${q.question ?? ''} ${q.answer ?? ''}`).join(' ')
    : '';
  const textBlob = fold([
    scrubbed?.motif,
    scrubbed?.tried,
    scrubbed?.associated,
    scrubbed?.pharmacistClarification,
    ...(Array.isArray(scrubbed?.conditions) ? scrubbed.conditions : []),
    qaText,
    labs.map((l) => l?.name || '').join(' '),
  ].filter(Boolean).join(' '));

  const hasBp = vitals.some((v) => v?.kind === 'blood-pressure');
  const hasCreat = labs.some((l) => /\b(creatinin|dfg|egfr)\b/.test(fold(l?.name)));
  const hasLipidsOrA1c = labs.some((l) => /\b(chol|hdl|ldl|hba1c)\b/.test(fold(l?.name)));

  if (topic === 'cou' || /\b(poids|obesit|surpoids|imc|bmi|contracept|levonorgestrel|ulipristal|glp1|semaglutide|ozempic|wegovy|pediatr|enfant)\b/.test(textBlob)) {
    relevant.add('bmi');
  }
  if (
    topic === 'uti' || topic === 'anticoag' || hasCreat
    || /\b(rein|renal|nephr|irc|ckd|dfg|dfge|clcr|creatinin|urinaire|cystite|pyelo|nitrofurantoin|macrobid|bactrim|cipro|levoflox|valacyclovir|valtrex|famciclovir|acyclovir|aod|doac|apixaban|rivaroxaban|dabigatran|edoxaban|metform|gabapentin|pregabalin|allopurinol|digoxin|lithium|ajustement|insuffisance renale)\b/.test(textBlob)
  ) {
    relevant.add('clcr');
    relevant.add('egfr');
  }
  if (
    topic === 'hypertension' || topic === 'diabetes' || topic === 'dyslipidemia' || hasBp || hasLipidsOrA1c
    || /\b(hta|hypertens|tension arterielle|pression arterielle|dyslipid|cholesterol|statine|atorvastatin|rosuvastatin|diabet|hba1c|cardiovasc|risque cv|framingham|frs|cessation tabag|angine|coronarien|insuffisance cardiaque)\b/.test(textBlob)
  ) {
    relevant.add('frs');
    relevant.add('bmi');
    relevant.add('egfr');
  }
  return AI_CALCULATOR_IDS.filter((id) => relevant.has(id));
}

export function deriveFallbackTechSignals(scrubbed, topic, extraText = '') {
  const textBlob = fold([
    scrubbed?.motif,
    scrubbed?.pharmacistClarification,
    scrubbed?.tried,
    extraText,
    ...(Array.isArray(scrubbed?.conditions) ? scrubbed.conditions : []),
    ...(Array.isArray(scrubbed?.meds) ? scrubbed.meds : []),
  ].filter(Boolean).join(' '));
  const suggestedVitals = [];
  const suggestedLabs = [];
  const hasCardioRisk = /(hta|tension|pression|hypertens|palpit|etourdis|vertig|cardiaq|dyslipid|cholesterol)/.test(textBlob);
  const hasDiabetes = /(diabet|glycem|insuline|metform|sglt2|glp1|hba1c)/.test(textBlob);

  if (hasCardioRisk) {
    suggestedVitals.push('Tension artérielle assise (2 mesures)', 'Pouls / FC', 'Poids', 'Tour de taille');
    suggestedLabs.push('Créatinine / DFGe', 'Électrolytes (Na, K)', 'Glycémie / HbA1c', 'Bilan lipidique');
  }
  if (hasDiabetes) {
    suggestedVitals.push('Glycémie capillaire', 'Poids', 'Tour de taille');
    suggestedLabs.push('HbA1c', 'Créatinine / DFGe', 'RAC urinaire', 'Bilan lipidique');
  }
  if (topic === 'pharyngitis' || /(fievre|infection|strep|angine|otite|sinus|urinaire|cystite)/.test(textBlob)) {
    suggestedVitals.push('Température (°C)');
    if (topic === 'uti' || /(renal|rein|warfarin|anticoag|antibi)/.test(textBlob)) {
      suggestedLabs.push('Créatinine / DFGe');
    }
  }
  const respDurationBlob = fold([
    scrubbed?.onset,
    ...(Array.isArray(scrubbed?.dynamicQa) ? scrubbed.dynamicQa.map((q) => q?.answer) : []),
  ].filter(Boolean).join(' '));
  const ageBounds = resolveAgeBounds(scrubbed);
  const isAcuteSignificantResp = topic === 'respiratory'
    && ((ageBounds !== null && ageBounds.lo >= 60)
      || (scrubbed?.intensity !== null && scrubbed?.intensity >= 6)
      || /\b(?:[3-9]|\d{2,})\s*(?:j|jours?|d|days?|sem|semaines?|weeks?|ngay)\b/i.test(respDurationBlob));
  if (/(asthme|mpoc|essouffl|bronch|dyspnee)/.test(textBlob) || isAcuteSignificantResp) {
    if (isAcuteSignificantResp && !suggestedVitals.includes('Température (°C)')) {
      suggestedVitals.push('Température (°C)');
    }
    suggestedVitals.push('Fréquence respiratoire / SpO2');
  }
  if (/(antibi|ajustement|prolong|renouvel|chronique|anticoag|doac|apixaban|rivaroxaban)/.test(textBlob) && !suggestedLabs.length) {
    suggestedLabs.push('Créatinine / DFGe');
  }

  return {
    suggestedVitals: [...new Set(suggestedVitals)].slice(0, 4),
    suggestedLabs: [...new Set(suggestedLabs)].slice(0, 4),
  };
}

function buildCompactTechGuidance(scrubbed, topic, routineNewFile = false) {
  const { suggestedVitals: uniqueVitals, suggestedLabs: uniqueLabs } = deriveFallbackTechSignals(scrubbed, topic);
  const needsCollection = uniqueVitals.length > 0 || uniqueLabs.length > 0;
  const isEn = scrubbed.locale === 'en';

  if ((scrubbed.category === 'nouveau-dossier' && !needsCollection) || routineNewFile) {
    return {
      ok: true,
      source: 'protocol-local',
      needsCollection: false,
      summary: isEn
        ? 'New patient file: Tech/ATP confirms file opening, allergies, prior pharmacy transfer and DSQ profile; no vitals or labs needed.'
        : 'Nouveau dossier : Tech/ATP valide ouverture, allergies, transfert de pharmacie et profil DSQ ; aucun signe vital ni bilan requis.',
      suggestedVitals: [],
      suggestedLabs: [],
      rationale: isEn
        ? 'No acute clinical concern or red flag: administrative and global-profile verification only.'
        : 'Aucun motif clinique aigu ni drapeau rouge : vérification administrative et du profil global seulement.',
    };
  }

  const summary = needsCollection
    ? (isEn
        ? `Targeted data collection recommended (${[...uniqueVitals, ...uniqueLabs].slice(0, 3).join('; ')}).`
        : `Collecte ciblée recommandée avant validation pharmacien (${[...uniqueVitals, ...uniqueLabs].slice(0, 3).join(' ; ')}).`)
    : (isEn
        ? 'No vital signs or lab panel needed upfront: confirm allergies, weight PRN and DSQ profile.'
        : 'Aucun signe vital ni bilan de laboratoire indispensable d’emblée : valider allergies, poids au besoin et DSQ avant transfert au pharmacien.');
  const rationale = needsCollection
    ? (isEn
        ? 'These parameters support triage, renal dosing safety and pharmacist assessment.'
        : 'Ces paramètres orientent rapidement le triage, l’ajustement sécuritaire selon la fonction rénale et l’évaluation du pharmacien.')
    : (isEn
        ? 'Routine or preventive presentation not requiring systematic technical measurements without red flags.'
        : 'Motif courant ou préventif ne requérant pas de mesure technique systématique sans drapeau rouge.');

  return {
    ok: true,
    source: 'protocol-local',
    needsCollection,
    summary,
    suggestedVitals: uniqueVitals,
    suggestedLabs: uniqueLabs,
    rationale,
  };
}

function defaultPlanBasis(item, topic = '', aqppCandidates = [], locale = 'fr') {
  const isEn = locale === 'en';
  const cat = fold(item?.category || '');
  const label = fold(item?.label || '');
  if (/triage|alarme|urgent|911|red flag/.test(`${cat} ${label}`)) {
    return isEn
      ? 'Local deterministic red-flag triage rule (911 / Urgent care)'
      : 'Règle locale déterministe — drapeau rouge (911 / urgence)';
  }
  if (/verif|dsq|allerg|profil/.test(`${cat} ${label}`)) {
    return isEn
      ? 'OPQ Standards — Medication profile (DSQ) & allergy verification'
      : 'Normes OPQ — Vérification du profil DSQ et allergies';
  }
  if (/radt|strep|pharyng/.test(`${cat} ${label}`) || topic === 'pharyngitis') {
    return isEn
      ? 'INESSS Quebec Protocol — Acute pharyngitis / RADT assessment'
      : 'Protocole INESSS — Pharyngite aiguë (test rapide RADT)';
  }
  if (topic === 'cou') {
    return isEn
      ? 'Quebec ECP protocol (Bill 31 / Bill 67) & SOGC criteria'
      : 'Protocole COU du Québec (PL 31 / PL 67 / SOGC)';
  }
  if (topic === 'vaccination') {
    return isEn
      ? 'Quebec Immunization Protocol (PIQ) & RAMQ Rule 42'
      : 'Protocole d’immunisation du Québec (PIQ) et Règle 42 RAMQ';
  }
  if (topic === 'voyage') {
    return isEn
      ? 'PHAC / CATMAT & PIQ pre-travel health guidelines'
      : 'Lignes directrices santé-voyage (CCMTMV / PIQ)';
  }
  if (/conseil|suivi|retour|811/.test(`${cat} ${label}`)) {
    return isEn
      ? 'OPQ Counseling Standard — Safety netting (Info-Santé 811 / 911)'
      : 'Normes OPQ — Conseils, signes d’alarme et filet de sécurité (811 / 911)';
  }
  const ref = aqppCandidates?.[0]?.sourceRef || '';
  if (ref) {
    return isEn
      ? `Quebec clinical scope (${ref} — pharmacist verification required)`
      : `Cadre clinique du Québec (${ref} — validation pharmacien requise)`;
  }
  return isEn
    ? 'Quebec clinical guidelines (INESSS / OPQ — pharmacist verification required)'
    : 'Repères cliniques du Québec (INESSS / OPQ — validation pharmacien requise)';
}

function deterministicAnalysis(scrubbed, topic, signals, candidateRefs, aqppCandidates = [], dkgCitations = [], extra = {}) {
  const isEn = scrubbed.locale === 'en';
  const hasRedFlag = signals.redFlagsPresent.length > 0;
  const routineNewFile = isRoutineNewFileWithoutClinicalMotif(scrubbed, signals);
  const relevantCalculators = inferAiRelevantCalculators(scrubbed, topic, routineNewFile);
  let triage = hasRedFlag ? 'medical-referral' : 'further-assessment';
  let triageBasis = '';
  let headline = isEn ? 'Pharmacist clinical verification recommended' : 'Validation clinique en pharmacie requise';
  let rationale = '';

  if (hasRedFlag) {
    const severeEmergency = /respirer|detresse|poitrine|thoracique|avaler.*salive|baver|confusion|anaphylax|breathing|chest pain|drooling|swallowing|syncope/i
      .test(fold(signals.redFlagsPresent.join(' ')));
    triage = severeEmergency ? 'emergency-911' : 'medical-referral';
    triageBasis = severeEmergency
      ? (isEn
        ? 'Local deterministic red-flag rule — emergency keyword or airway/chest/syncope red flag triggered immediate 911 orientation'
        : 'Règle locale déterministe — drapeau rouge d’urgence (voies respiratoires, thorax, syncope ou anaphylaxie)')
      : (isEn
        ? 'Local deterministic red-flag rule — warning signs reported by patient require prompt medical assessment'
        : 'Règle locale déterministe — signaux d’alarme déclarés exigeant une évaluation médicale rapide');
    headline = severeEmergency
      ? (isEn ? 'Emergency red flag — refer to urgent care / 911 immediately' : 'Drapeau rouge — orientation immédiate (911 / urgence)')
      : (isEn ? 'Warning signs reported — prompt medical assessment' : 'Signaux d’alarme présents — orientation médicale');
    rationale = isEn
      ? `Patient reported ${signals.redFlagsPresent.length} red-flag sign(s). Confirm severity immediately before management.`
      : `${signals.redFlagsPresent.length} signal(aux) d’alarme signalé(s). Confirmer la sévérité avant toute prise en charge.`;
  } else if (topic === 'pharyngitis') {
    const scoreVal = Number(signals.scores[0]?.value ?? 0);
    if (scoreVal <= 2) {
      triage = 'pharmacy-treatable';
      triageBasis = isEn
        ? `Local deterministic Centor/McIsaac rule — score ${scoreVal} (<= 2) with no emergency red flags`
        : `Règle locale déterministe de Centor/McIsaac — score ${scoreVal} (<= 2) sans signal d’alarme`;
      headline = isEn ? 'Likely viral pharyngitis (low Centor score)' : 'Pharyngite aiguë probablement virale';
      rationale = isEn
        ? 'Low Centor/McIsaac score and no red flags; symptomatic relief and safety netting after profile verification.'
        : 'Score de Centor faible sans signal d’alarme : mesures de confort et validation allergies/DSQ.';
    } else {
      triage = 'further-assessment';
      triageBasis = isEn
        ? `Local deterministic Centor/McIsaac rule — score ${scoreVal} (>= 3) supports on-site RADT assessment (INESSS)`
        : `Règle locale déterministe de Centor/McIsaac — score ${scoreVal} (>= 3) appuyant un test rapide (INESSS)`;
      headline = isEn ? 'Possible strep pharyngitis — rapid strep test indicated' : 'Pharyngite à évaluer — test streptococcique (RADT) indiqué';
      rationale = isEn
        ? 'Centor/McIsaac score supports an on-site rapid strep test under Quebec protocol before prescribing.'
        : 'Critères de Centor/McIsaac en faveur d’un test rapide antigénique (RADT) selon le protocole québécois.';
    }
  } else if (topic === 'cou') {
    triage = 'pharmacy-treatable';
    triageBasis = isEn
      ? 'Local deterministic ECP rule (Bill 31 / Bill 67) — timing, weight/BMI & interaction screening required'
      : 'Règle locale déterministe COU (PL 31 / PL 67) — délai, poids/IMC et interactions à valider';
    headline = isEn ? 'Emergency oral contraception (ECP) — rapid assessment' : 'Contraception orale d’urgence (COU) — évaluation rapide';
    rationale = isEn
      ? 'Confirm exact delay (≤ 72 h vs 72–120 h vs > 120 h), weight/BMI, CYP3A4 or recent progestin interactions, and regular contraception follow-up.'
      : 'Vérifier le délai exact (≤ 72 h vs 72–120 h vs > 120 h), poids/IMC, interactions (CYP3A4 / progestatif récent) et suivi contraceptif.';
  } else if (topic === 'voyage') {
    triage = 'pharmacy-treatable';
    triageBasis = isEn
      ? 'Local deterministic travel-health rule — pre-departure vaccine & prophylaxis eligibility verification'
      : 'Règle locale déterministe santé-voyage — vérification vaccins et prophylaxie pré-départ';
    headline = isEn ? 'Travel health pre-departure consultation' : 'Santé voyage — évaluation pré-départ';
    rationale = isEn
      ? 'Review destination risks, vaccine intervals and chemoprophylaxis eligibility against profile.'
      : 'Valider risques selon destination, carnet vaccinal et prophylaxie admissible au dossier.';
  } else if (topic === 'vaccination') {
    triage = 'pharmacy-treatable';
    triageBasis = isEn
      ? 'Local deterministic immunization rule (PIQ / RAMQ Rule 42) — registry & precaution screening'
      : 'Règle locale déterministe vaccination (PIQ / Règle 42 RAMQ) — registre et précautions';
    headline = isEn ? 'Vaccination eligibility & PIQ screening' : 'Admissibilité vaccinale et dépistage (PIQ)';
    rationale = isEn
      ? 'Verify Quebec immunization registry, dose intervals and clinical precautions (anticoagulants, allergies).'
      : 'Vérifier registre vaccinal (PIQ), intervalles entre doses et précautions cliniques.';
  } else {
    triage = 'further-assessment';
    triageBasis = isEn
      ? 'Local deterministic default rule — structured DSQ, allergy & Quebec Bill 31 / Bill 67 verification needed'
      : 'Règle locale déterministe par défaut — validation DSQ, allergies et encadrement PL 31 / PL 67 requise';
    headline = isEn
      ? `Targeted assessment: ${scrubbed.motif || topic}`
      : `Évaluation ciblée : ${scrubbed.motif || topic}`;
    rationale = isEn
      ? 'No immediate red flags. Complete DSQ profile review, verify allergies and confirm PL 31 / PL 67 scope.'
      : 'Aucun signal d’alarme immédiat. Valider DSQ, allergies et encadrement clinique (PL 31 / PL 67).';
  }

  if (routineNewFile) {
    triage = 'pharmacy-treatable';
    triageBasis = isEn
      ? 'Local deterministic intake rule — routine new file or renewal without acute red flags'
      : 'Règle locale déterministe d’accueil — ouverture de dossier de routine sans signal d’alarme aigu';
    headline = isEn
      ? 'New patient file — global counter review'
      : 'Nouveau dossier — validation globale au comptoir';
    rationale = isEn
      ? 'No acute clinical concern was submitted. The pharmacist can validate the global profile without clinical intervention.'
      : 'Aucun motif clinique aigu soumis. Le pharmacien peut valider le profil global sans intervention clinique requise.';
  }

  const factsUsed = [
    scrubbed.motif ? `Motif : ${scrubbed.motif}` : null,
    extra?.subjectiveSummary ? `Résumé patient : ${cleanStr(extra.subjectiveSummary, 220)}` : null,
    scrubbed.ageBand ? `Âge : ${scrubbed.ageBand}` : null,
    scrubbed.sex ? `Sexe : ${scrubbed.sex}` : null,
    scrubbed.allergies ? `Allergies : ${scrubbed.allergies}` : 'Allergies : non documentées',
    ...scrubbed.dynamicQa.slice(0, 6).map((q) => `${q.question} → ${q.answer}`),
    ...(Array.isArray(extra?.notes) ? extra.notes.slice(0, 3).map((n) => `Note tech : ${n}`) : []),
    scrubbed.pharmacistClarification ? `Note pharmacien : ${scrubbed.pharmacistClarification}` : null,
  ].filter(Boolean);

  const reasoningSteps = [
    `1. Triage sécurité : ${hasRedFlag ? 'Signal d’alarme détecté — orientation prioritaire.' : 'Aucun signal d’alarme majeur rapporté par le patient.'}`,
    signals.scores.length
      ? `2. Score clinique : ${signals.scores.map((s) => `${s.label} = ${s.value} (${s.interpretation})`).join(' ; ')}.`
      : `2. Contexte thérapeutique : profil clinique examiné pour ${scrubbed.category}.`,
    '3. Conduite clinique : croiser avec les allergies, le dossier médicament (DSQ) et les lignes directrices québécoises (INESSS / OPQ / PIQ).',
  ];

  const missingInfo = [];
  if (!scrubbed.allergies) missingInfo.push('Statut allergique confirmé au dossier pharmacie');
  if (!scrubbed.medsChanged && !scrubbed.otherPharmacy) missingInfo.push('Liste complète des médicaments actifs (DSQ)');
  if (!scrubbed.ageBand) missingInfo.push('Tranche d’âge (5 ans) pour préciser la posologie');
  if (!scrubbed.dynamicQa.length) missingInfo.push('Questions cliniques ciblées complémentaires');

  const planRapide = routineNewFile
    ? []
    : (hasRedFlag
      ? [
          {
            id: 'plan_1',
            category: 'Triage',
            label: 'Évaluer immédiatement les signaux d’alarme et orienter (911/urgence si confirmé)',
            detail: cleanStr(signals.redFlagsPresent[0] || '', 95),
            basis: isEn ? 'Local red-flag triage rule (911 / Urgent care)' : 'Règle locale de triage — drapeau rouge (911 / urgence)',
            selected: true,
          },
          {
            id: 'plan_2',
            category: 'Vérification',
            label: 'Confirmer allergies et médication active au DSQ avant tout conseil',
            detail: '',
            basis: isEn ? 'OPQ Standards — Medication profile (DSQ) & allergy verification' : 'Normes OPQ — Vérification du profil DSQ et allergies',
            selected: true,
          },
          {
            id: 'plan_3',
            category: 'Documentation',
            label: 'Consigner l’orientation et les consignes de retour remises',
            detail: '',
            basis: isEn ? 'OPQ Recordkeeping Standard — Referral & return precautions' : 'Normes OPQ — Tenue de dossier et consignes de retour',
            selected: true,
          },
        ]
      : [
          {
            id: 'plan_1',
            category: 'Évaluation',
            label: 'Valider profil DSQ complet, allergies et intolérances',
            detail: '',
            basis: isEn ? 'OPQ Standards — Medication profile (DSQ) & allergy verification' : 'Normes OPQ — Vérification du profil DSQ et allergies',
            selected: true,
          },
          {
            id: 'plan_2',
            category: 'Décision',
            label: topic === 'pharyngitis' && Number(signals.scores[0]?.value ?? 0) >= 3 ? 'Réaliser le test rapide streptococcique (RADT) selon protocole INESSS' : (topic === 'cou' ? 'Choisir l’option COU (lévonorgestrel, ulipristal ou stérilet) selon délai, poids/IMC et interactions' : 'Confirmer options non pharm. et pharm. (MVL ou PL 31 / PL 67)'),
            detail: '',
            basis: topic === 'pharyngitis' && Number(signals.scores[0]?.value ?? 0) >= 3
              ? (isEn ? 'INESSS Quebec Protocol — Acute pharyngitis (RADT)' : 'Protocole INESSS — Pharyngite aiguë (RADT)')
              : (topic === 'cou'
                ? (isEn ? 'Quebec ECP protocol (Bill 31 / Bill 67 / SOGC)' : 'Protocole COU du Québec (PL 31 / PL 67 / SOGC)')
                : (isEn ? 'Bill 31 / Bill 67 clinical scope — pharmacist verification' : 'Cadre PL 31 / PL 67 — évaluation pharmacien')),
            selected: true,
          },
          {
            id: 'plan_3',
            category: 'Conseils',
            label: 'Remettre consignes, signaux d’alarme (48-72 h) et suivi requis',
            detail: '',
            basis: isEn ? 'OPQ Counseling Standard — Safety netting (811 / 911)' : 'Normes OPQ — Conseils patient et filet de sécurité (811 / 911)',
            selected: true,
          },
        ]).filter((item) => !isTechLogisticsPlanItem(item));

  const patientSummaryLines = [
    scrubbed.motif ? `Motif : ${scrubbed.motif}` : null,
    scrubbed.dynamicQa.slice(0, 4).map((q) => `• ${q.question} : ${q.answer}`).join('\n') || null,
    scrubbed.tried ? `Déjà essayé : ${scrubbed.tried}` : null,
  ].filter(Boolean);

  const topAqpp = aqppCandidates[0] ?? {
    rule: 'Règle 41',
    title: 'Demande de consultation pharmacologique',
    defaultStatus: 'verify-criteria',
    conditionsToVerify: ['Vérifier l’admissibilité RGAM et l’inscription au dossier selon l’acte posé.'],
    exclusions: [],
    sourceRef: 'PL 67 / RAMQ',
  };
  const claimStatus = topAqpp.defaultStatus || 'verify-criteria';
  const CLAIM_LABELS = {
    'potentially-claimable': isEn ? 'Potentially claimable (Bill 67 / RAMQ)' : 'Potentiellement réclamable (PL 67 / RAMQ)',
    'verify-criteria': isEn ? 'Criteria to verify at counter' : 'Critères à vérifier au comptoir',
    'non-claimable': isEn ? 'Generally non-claimable RGAM' : 'Généralement non réclamable RGAM',
  };

  return {
    decisionRapide: {
      triage,
      triageLabel: (TRIAGE_LABELS[scrubbed.locale] ?? TRIAGE_LABELS.fr)[triage],
      triageSource: 'deterministic-rules',
      triageBasis: cleanStr(triageBasis, 220),
      headline: cleanStr(headline, 85),
      rationale: cleanStr(rationale, 160),
      attentionPoints: signals.attentionPoints.map((x) => cleanStr(x, 120)).slice(0, 3),
      scores: signals.scores,
    },
    claimability: routineNewFile ? null : {
      status: claimStatus,
      statusLabel: CLAIM_LABELS[claimStatus] || CLAIM_LABELS['verify-criteria'],
      rule: topAqpp.rule,
      title: topAqpp.title,
      rationale: cleanStr(topAqpp.matchReason || `${topAqpp.rule} — ${topAqpp.title}`, 220),
      ...(topAqpp.coverageRegime ? { coverageRegime: topAqpp.coverageRegime } : {}),
      ...(topAqpp.decisionTreeId ? { decisionTreeId: topAqpp.decisionTreeId } : {}),
      combinableHint: topAqpp.combinableHint || '',
      conditionsToVerify: (topAqpp.conditionsToVerify ?? []).slice(0, 4),
      exclusions: (topAqpp.exclusions ?? []).slice(0, 3),
      sourceRef: topAqpp.sourceRef || 'PL 67 / RAMQ',
      disclaimer: AQPP_DISCLAIMER,
    },
    patientSummary: patientSummaryLines.join('\n'),
    patientSummaryRequiresPharmacistReview: true,
    planRapide: planRapide.slice(0, 4).map((p) => ({
      ...p,
      label: cleanStr(p.label, 110),
      detail: cleanStr(p.detail, 100),
      basis: cleanStr(p.basis || defaultPlanBasis(p, topic, aqppCandidates, scrubbed.locale), 140),
    })),
    explainer: {
      factsUsed,
      reasoningSteps,
      missingInfo,
      disclaimer: isEn
        ? 'Clinical decision support for Quebec pharmacists only. Never replaces professional judgment.'
        : 'Outil d’aide à la décision — le pharmacien vérifie l’applicabilité clinique au dossier complet.',
    },
    references: routineNewFile ? [] : verifyCatalogReferences([], candidateRefs, scrubbed.motif, dkgCitations),
    relevantCalculators,
    techGuidance: buildCompactTechGuidance(scrubbed, topic, routineNewFile),
  };
}

function normalizeExtractedVitals(list) {
  if (!Array.isArray(list)) return [];
  const kinds = new Set(['blood-pressure', 'glycemia', 'heart-rate', 'temperature']);
  const out = [];
  for (const v of list.slice(0, 8)) {
    if (!isObj(v)) continue;
    const kind = kinds.has(String(v.kind ?? '').trim()) ? String(v.kind).trim() : '';
    if (!kind) continue;
    out.push({
      kind,
      sbp: strictFiniteNum(v.sbp, { positive: true, min: 40, max: 300 }),
      dbp: strictFiniteNum(v.dbp, { positive: true, min: 20, max: 200 }),
      pulse: strictFiniteNum(v.pulse, { positive: true, min: 20, max: 250 }),
      glucose: strictFiniteNum(v.glucose, { positive: true, min: 0.5, max: 60 }),
      measuredOn: normalizeIsoDate(v.measuredOn),
      note: cleanStr(v.note || '', 120),
    });
  }
  return out;
}

function normalizeExtractedLabs(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const l of list.slice(0, 24)) {
    if (!isObj(l)) continue;
    const name = cleanStr(l.name || '', 80);
    const value = l.value !== undefined && l.value !== null ? cleanStr(String(l.value), 32) : '';
    if (!name || !value) continue;
    out.push({
      key: cleanStr(l.key || fold(name).replace(/[^a-z0-9]+/g, '-'), 60),
      name,
      value,
      unit: cleanStr(l.unit || '', 24),
      date: normalizeIsoDate(l.date),
    });
  }
  return out;
}

function mergeClinicalExtraction(offline, aiReply) {
  const aiVitals = normalizeExtractedVitals(aiReply?.extractedVitals);
  const vitals = [...offline.extractedVitals];
  for (const v of aiVitals) {
    const duplicate = vitals.some((x) => x.kind === v.kind && x.measuredOn === v.measuredOn
      && x.sbp === v.sbp && x.dbp === v.dbp && x.pulse === v.pulse && x.glucose === v.glucose);
    if (!duplicate) vitals.push(v);
  }

  const aiLabs = normalizeExtractedLabs(aiReply?.extractedLabs);
  const labs = [...offline.extractedLabs];
  for (const l of aiLabs) {
    const duplicate = labs.some((x) => x.key === l.key && x.date === l.date);
    if (!duplicate) labs.push(l);
  }

  const aiWeight = strictFiniteNum(aiReply?.extractedBiometrics?.weightKg, { positive: true, min: 1, max: 400 });
  const aiHeight = strictFiniteNum(aiReply?.extractedBiometrics?.heightCm, { positive: true, min: 30, max: 260 });
  const weightKg = offline.extractedBiometrics.weightKg !== null
    ? offline.extractedBiometrics.weightKg
    : aiWeight;
  const heightCm = offline.extractedBiometrics.heightCm !== null
    ? offline.extractedBiometrics.heightCm
    : aiHeight;

  const aiConditions = Array.isArray(aiReply?.extractedConditions)
    ? aiReply.extractedConditions.map((c) => cleanStr(String(c), 120)).filter(Boolean)
    : [];
  const aiMeds = Array.isArray(aiReply?.extractedMeds)
    ? aiReply.extractedMeds.map((m) => cleanStr(String(m), 120)).filter(Boolean)
    : [];

  return {
    extractedVitals: vitals.slice(0, 12),
    extractedLabs: labs.slice(0, 24),
    extractedBiometrics: { weightKg, heightCm },
    extractedConditions: [...new Set([...offline.extractedConditions, ...aiConditions])].slice(0, 12),
    extractedMeds: [...new Set([...offline.extractedMeds, ...aiMeds])].slice(0, 24),
  };
}

/**
 * Generate Décision rapide, Plan rapide, Bill 67 / RAMQ claimability RAG, verified official references
 * and transparent explainer for a pharmacist dossier. Scrubs ALL PII locally before any AI call.
 */
export async function analyzeConsultation(
  input = {},
  { env = null, reasoningMode = 'auto', userAi = null, fetchImpl = fetch } = {},
) {
  const bannedTokens = extractBannedTokens(input);
  const scrubbed = scrubClinicalPayloadForAi(input);
  const rawImages = sanitizeImages(input?.images ?? input?.clinical?.images);
  const visionEnabled = env?.ALLOW_MANAGED_VISION === 'true';
  const visionConfirmed = input?.imagesDeidentifiedConfirmed === true;
  const visionAllowed = rawImages.length > 0 && visionEnabled && visionConfirmed;
  const images = visionAllowed ? rawImages : [];
  const visionBlockedFields = rawImages.length > 0 && !visionAllowed
    ? {
        visionBlocked: true,
        visionBlockedReason: !visionEnabled ? 'vision-disabled' : 'vision-crop-confirmation-required',
      }
    : {};
  const topic = detectConsultationTopic(scrubbed.motif, scrubbed.category, scrubbed.patientLocale || scrubbed.locale);
  const signals = computeClinicalSignals(scrubbed, topic);
  const routineNewFile = isRoutineNewFileWithoutClinicalMotif(scrubbed, signals);
  const candidateRefs = gatherCandidateCatalogReferences(scrubbed, topic);
  const aqppCandidates = matchAqppClaimabilityRules(scrubbed, topic);
  const pl67DecisionTrees = routineNewFile
    ? []
    : buildCompactDecisionTreeGuidance(aqppCandidates.map((r) => r.decisionTreeId || r.code || r.rule));
  const baseExtra = sanitizeExtraContext(input, scrubbed, bannedTokens);
  const extractionText = [
    scrubbed.pharmacistClarification,
    baseExtra.subjectiveSummary,
    ...baseExtra.notes,
    scrubbed.motif,
    scrubbed.tried,
    scrubbed.associated,
    ...scrubbed.labs.map((l) => `${l.name} ${l.value} ${l.unit}`.trim()),
    ...scrubbed.vitals.map((v) => [
      v.sbp ? `TA ${v.sbp}/${v.dbp ?? '?'}` : '',
      v.pulse ? `pouls ${v.pulse}` : '',
      v.glucose ? `glycémie ${v.glucose}` : '',
    ].filter(Boolean).join(' ')),
  ].filter(Boolean).join(' ');
  const offlineExtraction = parseClinicalTextOffline(extractionText, todayIsoDate());
  const existingSoapNote = scrubMultilineText(
    input?.existingSoapNote ?? input?.existingAssessment ?? '',
    4000,
    bannedTokens,
  ).trim();
  const existingPatientSummary = scrubTextForAi(input?.existingPatientSummary ?? '', 1600, bannedTokens).trim();
  const previousAnalysis = sanitizePreviousAnalysis(input?.previousAnalysis, bannedTokens);
  const medsText = baseExtra.medsText;
  const dkgConditionsText = [...new Set([baseExtra.conditionsText, ...offlineExtraction.extractedConditions].filter(Boolean))].join(', ');
  const dkgContext = await fetchClinicalKnowledgeContext({
    env,
    scrubbed: {
      ...scrubbed,
      extractedMeds: offlineExtraction.extractedMeds,
      extractedConditions: offlineExtraction.extractedConditions,
    },
    extra: {
      conditionsText: dkgConditionsText,
      medsText,
    },
    task: 'analyze',
    routineNewFile,
    cachedDkgContext: input?.cachedDkgContext ?? null,
    fetchImpl,
  });
  const fallback = deterministicAnalysis(
    scrubbed,
    topic,
    signals,
    candidateRefs,
    aqppCandidates,
    dkgContext?.citations ?? [],
    baseExtra,
  );

  const catalogOptions = candidateRefs.map((r) => ({
    id: r.id,
    title: r.title,
    authority: r.authority,
    url: r.url,
    category: r.category,
  }));

  const isEnLocale = scrubbed.locale === 'en';
  let systemPrompt = isEnLocale
    ? 'You serve solely as a documentation and checklist assistant to a Quebec community pharmacist (local deterministic rules lock triage; never diagnose, prescribe autonomously, or override local red flags). From de-identified clinical facts, optional images, closed `catalogCandidates` and `aqppCandidates`, output STRICT JSON ONLY: patientSummary (a pharmacist-reviewed counseling draft in plain language without Latin/ERP abbreviations: counseling points, what to review/take, when to follow up or call 811/911), decisionRapide ({ triage: "pharmacy-treatable"|"further-assessment"|"medical-referral"|"emergency-911", headline (<=85 chars), rationale (1-2 crisp sentences, <=160 chars), attentionPoints (max 3 short strings) }), claimability ({ status: "potentially-claimable"|"verify-criteria"|"non-claimable", rule, title, rationale (<=200 chars), conditionsToVerify (max 3 strings), combinableHint (optional short string) }), planRapide (3-4 short checklist items { id, category, label (<=105 chars), detail (<=95 chars), basis (REQUIRED <=120 chars Quebec protocol/OPQ/INESSS/RAMQ source citation) }), explainer ({ factsUsed, reasoningSteps, missingInfo }), relevantCalculators (array selecting ONLY warranted clinical calculators from ["bmi","clcr","egfr","frs"] — return [] for simple acute minor ailments like sore throat, cold, mild allergy, mild rash or routine new file with no chronic/renal/CV indication), extractedVitals ([{ kind: "blood-pressure"|"glycemia"|"heart-rate"|"temperature", sbp, dbp, pulse, glucose, measuredOn, note }]), extractedLabs ([{ key, name, value, unit, date }]), extractedBiometrics ({ weightKg, heightCm }), references ([{ id, whyRelevant }] choosing ONLY ids from catalogCandidates), actType ("consultation"|"adaptation"|"prolongation"|"minor-ailment"|"otc-recommendation"|"referral"|"vaccination"|"other"), soapDraft (editable clinical note in `requestedTemplate` — for `soap`, MUST use newline-separated headers "S — Subjectif :", "O — Objectif :", "A — Analyse :", "P — Plan d’intervention :"; for `soapier`, MUST use all 7 newline-separated headers "S — Subjectif :", "O — Objectif :", "A — Analyse :", "P — Plan d’intervention :", "I — Intervention :", "E — Évaluation :", "R — Révision / Suivi :", NEVER a single paragraph and NEVER any PII; when `subjectiveSummary` is provided, base "S — Subjectif :" concisely on it; integrate `notes` (Tech notes), vitals, labs and biometrics into "O — Objectif :" and your reasoning; give specific, clinically reasoned Assessment with differential/red-flag exclusion/DSQ checks/PL 67 scope and concrete Plan with pharmacologic/OTC/non-pharmacologic options, counseling, red flags and follow-up window), followUpSuggestion ({ recommended: boolean, actType: "suivi-clinique"|"vaccination"|"labo"|"autre", firstDueInDays: 1..180, intervalDays: 1..180, plannedCount: 1..6, note: string, rationale: string, items: [{ label, note, actType, firstDueInDays, intervalDays, plannedCount }] }). For claimability, give ONLY brief motif-specific criteria without unrelated drug examples or lists of irrelevant exceptions. Use `dkgKnowledgeContext` and `aqppCandidates` silently behind the scenes and NEVER emit "Pharmasoins MCP" or "DKG clinique" in any user-facing output (`soapDraft`, `patientSummary`, `decisionRapide`, `claimability`, `explainer`, `followUpSuggestion`). Mandatory clinical language: write ALL fields (decisionRapide, planRapide, soapDraft, patientSummary, explainer, followUpSuggestion) in clinical English. If any patient-submitted text is in another language (e.g. Spanish, French, Vietnamese, etc.), ALWAYS translate it accurately into English inside Subjective and all SOAP sections — never copy foreign-language sentences verbatim.'
    : 'Tu agis uniquement comme assistant documentaire et liste de vérification pour un pharmacien communautaire au Québec (INESSS / OPQ / PL 67 / RAMQ — le niveau de triage reste verrouillé par les règles déterministes locales ; ne pose jamais de diagnostic ni ne contourne un drapeau rouge). Tu reçois UNIQUEMENT des faits dépersonnalisés, des images optionnelles, `catalogCandidates` (Boîte à outils) et `aqppCandidates` (règles PL 67 / RAMQ). Sois TRÈS CONCIS dans Décision rapide. Réponds UNIQUEMENT en JSON valide : patientSummary (ébauche de conseils patient à réviser par le pharmacien, en langage simple sans abréviations latines/ERP : conduite/traitement à valider, quand reconsulter ou appeler le 811/911), decisionRapide ({ triage: "pharmacy-treatable"|"further-assessment"|"medical-referral"|"emergency-911", headline (max 85 car.), rationale (1-2 phrases courtes max 160 car.), attentionPoints (max 3 points brefs) }), claimability ({ status: "potentially-claimable"|"verify-criteria"|"non-claimable", rule (ex. "Règle 30"), title, rationale (max 200 car.), conditionsToVerify (max 3 conditions brèves), combinableHint (facultatif, court) }), planRapide (3 à 4 pistes de vérification { id, category, label (max 105 car.), detail (max 95 car.), basis (OBLIGATOIRE max 120 car. : citation courte du protocole INESSS/OPQ/PIQ/RAMQ ou règle locale) }), explainer ({ factsUsed, reasoningSteps, missingInfo }), relevantCalculators (liste contenant UNIQUEMENT les calculateurs cliniquement pertinents parmi ["bmi","clcr","egfr","frs"] — retourne [] pour une condition mineure aiguë simple comme mal de gorge, rhume, allergie bénigne ou nouveau dossier de routine sans contexte rénal/cardio/poids), extractedVitals ([{ kind: "blood-pressure"|"glycemia"|"heart-rate"|"temperature", sbp, dbp, pulse, glucose, measuredOn, note }]), extractedLabs ([{ key, name, value, unit, date }]), extractedBiometrics ({ weightKg, heightCm }), references ([{ id, whyRelevant }] en choisissant UNIQUEMENT des `id` de catalogCandidates), actType ("consultation"|"adaptation"|"prolongation"|"minor-ailment"|"otc-recommendation"|"referral"|"vaccination"|"other"), soapDraft (note clinique structurée selon `requestedTemplate` — pour `soap`, sépare OBLIGATOIREMENT les sections avec les en-têtes exacts « S — Subjectif : », « O — Objectif : », « A — Analyse : » et « P — Plan d’intervention : » ; pour `soapier`, sépare OBLIGATOIREMENT les 7 sections avec « S — Subjectif : », « O — Objectif : », « A — Analyse : », « P — Plan d’intervention : », « I — Intervention : », « E — Évaluation : » et « R — Révision / Suivi : », jamais un paragraphe unique et ZÉRO PII ; lorsque `subjectiveSummary` est fourni, appuie « S — Subjectif : » de façon concise sur celui-ci ; intègre `notes` (notes tech/ATP), signes vitaux, labos et biométrie dans « O — Objectif : » et ton raisonnement ; dans « A — Analyse », fournis un raisonnement clinique ciblé : diagnostic différentiel, exclusion des drapeaux rouges, vérifications DSQ/médicaments et cadre PL 67/RAMQ ; dans « P — Plan d’intervention », donne des options concrètes pharmaco/MVL/non pharm., posologie/conseils, drapeaux rouges et délai de suivi), followUpSuggestion ({ recommended: boolean, actType: "suivi-clinique"|"vaccination"|"labo"|"autre", firstDueInDays: 1..180, intervalDays: 1..180, plannedCount: 1..6, note: string, rationale: string, items: [{ label, note, actType, firstDueInDays, intervalDays, plannedCount }] }). Pour claimability, donne UNIQUEMENT les critères brefs propres au motif sans exemples sans rapport ni liste d’autres exceptions. Appuie-toi silencieusement sur `dkgKnowledgeContext` et `aqppCandidates` en arrière-plan sans JAMAIS écrire « Pharmasoins MCP » ni « DKG clinique » dans les champs visibles (`soapDraft`, `patientSummary`, `decisionRapide`, `claimability`, `explainer`, `followUpSuggestion`). Langue clinique obligatoire : rédige TOUS les champs (decisionRapide, planRapide, soapDraft, patientSummary, explainer, followUpSuggestion) en français clinique du Québec. Si le patient a saisi des textes dans une autre langue (ex. espagnol, anglais, vietnamien, arabe, chinois, etc.), traduis-les TOUJOURS fidèlement en français dans « S — Subjectif » et partout dans la note SOAP — ne recopie jamais de texte brut en langue étrangère.';
  systemPrompt += buildPatientLanguageContextRule(scrubbed);

  if (previousAnalysis || existingSoapNote) {
    systemPrompt += isEnLocale
      ? ' Incremental update (Option A): `previousAnalysis` and/or `existingSoapNote` are provided. Do NOT start from scratch: preserve still-valid elements from `previousAnalysis` and keep pharmacist-authored observations/edits in `existingSoapNote`, updating ONLY the sections affected by the new `pharmacistClarification`, newly added vitals/labs/medications, or clinical changes.'
      : ' Mise à jour incrémentielle (Option A) : `previousAnalysis` et/ou `existingSoapNote` sont fournis. Ne repars PAS de zéro : conserve les éléments toujours valides de `previousAnalysis` ainsi que les observations ou modifications déjà rédigées par le pharmacien dans `existingSoapNote`, en actualisant UNIQUEMENT les sections touchées par la nouvelle précision (`pharmacistClarification`) ou les nouveaux signes vitaux/labos/médicaments.';
  }

  const newFileOrNewRx = isNewFileOrNewRxContext(scrubbed, baseExtra);
  if (scrubbed.category === 'nouveau-dossier') {
    systemPrompt += isEnLocale
      ? ' For a new patient file, planRapide must contain ONLY pharmacist clinical actions. Never return administrative or logistics tasks (delivery, pickup, transfer, pill organizer/blister pack) for the pharmacist — the technician/ATP handles these. Do not invent a clinical intervention, claimability rule or reference without a real clinical complaint.'
      : ' Pour un nouveau dossier, planRapide ne doit contenir QUE des actions cliniques du pharmacien. Ne jamais retourner les tâches administratives ou logistiques (livraison, ramassage, transfert, pilulier, dosette) comme interventions pharmacien — le technicien/ATP s’en charge. Ne pas inventer d’intervention clinique, de règle de réclamation ni de référence sans motif clinique réel.';
    if (routineNewFile) {
      systemPrompt += isEnLocale
        ? ' No acute clinical concern was submitted: return planRapide: [], references: [], claimability: null, and a decisionRapide limited to global file verification. Still generate a complete, chart-ready soapDraft for opening the new patient file / new prescription (Subjective translated to English, Objective profile/allergies/DSQ, Assessment global file verification, Plan file setup/transfer and patient counseling including 811/911).'
        : ' Aucun motif clinique aigu n’a été soumis : retourner planRapide: [], references: [], claimability: null, et une decisionRapide limitée à la validation globale du dossier. Génère tout de même un soapDraft complet et prêt à classer au dossier patient pour l’ouverture du nouveau dossier / nouvelle ordonnance (S — Subjectif traduit en français, O — Objectif avec allergies/profil/DSQ, A — Analyse de validation globale du dossier et innocuité, P — Plan d’intervention avec création du dossier, transfert si requis et conseils patient 811/911).';
    }
  }
  if (!routineNewFile && newFileOrNewRx) {
    systemPrompt += isEnLocale
      ? ' New patient file and/or new prescription context: document file opening/update and new prescription safety verification clearly inside soapDraft (S/O/A/P), ready to file in the patient chart.'
      : ' Contexte d’ouverture de nouveau dossier et/ou nouvelle ordonnance : structure `soapDraft` (S/O/A/P) de façon complète et prête à classer au dossier patient pour l’ouverture/mise à jour du dossier et la vérification sécuritaire de la nouvelle ordonnance.';
  }

  if (dkgContext?.promptBlock) {
    systemPrompt += scrubbed.locale === 'en'
      ? ' When `dkgKnowledgeContext` is present, ground triage, red flags, therapeutic options, follow-up and citations silently in those Quebec clinical protocols without inventing external URLs and without ever mentioning "Pharmasoins MCP" or "DKG clinique" in user-facing output.'
      : ' Lorsque `dkgKnowledgeContext` est présent, appuie silencieusement le triage, les drapeaux rouges, les options thérapeutiques, le suivi et les citations sur ces protocoles cliniques du Québec sans inventer d’URL externe ni jamais nommer « Pharmasoins MCP » ou « DKG clinique » dans les champs visibles.';
  }

  if (dkgContext?.promptBlock?.billingActs?.length) {
    systemPrompt += scrubbed.locale === 'en'
      ? ' When `dkgKnowledgeContext.billingActs` is present, ground `claimability` in those fee-schedule acts (amount, LAM or RGAM instrument, billing and non-billing conditions) and state that the pharmacist must confirm the current RAMQ Manuel des pharmaciens; never assert automatic billing eligibility or submission.'
      : ' Lorsque `dkgKnowledgeContext.billingActs` est présent, appuie la `claimability` sur ces actes (montant, instrument LAM ou RGAM, conditions facturables et non facturables) et précise que le pharmacien doit confirmer au Manuel des pharmaciens de la RAMQ; ne jamais affirmer une admissibilité ou une soumission automatique.';
  }

  if (dkgContext?.promptBlock?.professionalActivities?.length) {
    systemPrompt += scrubbed.locale === 'en'
      ? ' When `dkgKnowledgeContext.professionalActivities` is present, use it as the scope framework: name the legal basis and required conditions before proposing the act, and never present an activity as authorized in this case unless its conditions are met.'
      : ' Lorsque `dkgKnowledgeContext.professionalActivities` est présent, utilise-le comme cadre de pratique : nomme la base légale et les conditions requises avant de proposer l’acte, et ne présente jamais une activité comme autorisée dans ce cas sans que ses conditions soient remplies.';
  }

  if (dkgContext?.promptBlock?.practiceQuestions?.length) {
    systemPrompt += scrubbed.locale === 'en'
      ? ' When `dkgKnowledgeContext.practiceQuestions` is present, apply the Order\'s practice guidance: follow the stated conditions and referral triggers, and never let a FAQ answer override the pharmacist\'s own clinical evaluation.'
      : ' Lorsque `dkgKnowledgeContext.practiceQuestions` est présent, applique les balises de pratique de l’Ordre : respecte les conditions et les critères d’orientation indiqués, sans jamais laisser une réponse de FAQ remplacer l’évaluation clinique du pharmacien.';
  }

  if (dkgContext?.promptBlock?.clinicalEvidence?.length) {
    systemPrompt += scrubbed.locale === 'en'
      ? ' When `dkgKnowledgeContext.clinicalEvidence` is present, incorporate its structured clinical takeaways, deprescribing/stewardship criteria, vaccination or pediatric thresholds, and cite verified sources without claiming automated clinical validation.'
      : ' Lorsque `dkgKnowledgeContext.clinicalEvidence` est présent, intègre ses points clés cliniques, critères de déprescription/usage optimal, balises vaccinales ou pédiatriques et cite les sources vérifiées sans prétendre à une validation clinique automatisée.';
  }

  if (dkgContext?.promptBlock?.drugReferences?.length) {
    systemPrompt += scrubbed.locale === 'en'
      ? ' When `dkgKnowledgeContext.drugReferences` is present, verify boxed warnings, renal/hepatic dosing adjustments, drug interactions, and pregnancy/lactation cautions against official Canadian monographs before recommending therapy.'
      : ' Lorsque `dkgKnowledgeContext.drugReferences` est présent, vérifie les mises en garde encadrées, ajustements rénaux/hépatiques, interactions clés et précautions en grossesse/allaitement avec les monographies canadiennes officielles.';
  }

  if (dkgContext?.promptBlock?.travelDestinations?.length) {
    systemPrompt += scrubbed.locale === 'en'
      ? ' When `dkgKnowledgeContext.travelDestinations` is present, account for country-specific malaria resistance/prophylaxis, Yellow Fever entry vs risk rules, altitude risks, and current GAC/PHAC/PIQ travel health notices.'
      : ' Lorsque `dkgKnowledgeContext.travelDestinations` est présent, tiens compte des risques pays (résistance/prophylaxie du paludisme, exigence vs recommandation de fièvre jaune, altitude) et vérifie les avis santé-voyage à jour (Gouvernement du Canada / PIQ).';
  }

  if (dkgContext?.promptBlock?.practiceNotes?.length) {
    systemPrompt += scrubbed.locale === 'en'
      ? ' When `dkgKnowledgeContext.practiceNotes` is present, treat them strictly as secondary, unverified anecdotal pharmacist field notes (useful for anticipating RAMQ billing nuances, order-of-operations pitfalls, or documentation tips). Never present them as official RAMQ adjudication or let them override official OPQ/INESSS/RAMQ rules, always surface when peer consensus is mixed/debated, and never mention "Pharmasoins MCP" or "DKG clinique".'
      : ' Lorsque `dkgKnowledgeContext.practiceNotes` est présent, traite ces éléments strictement comme des retours terrain anecdotiques et non vérifiés entre pharmaciens (utiles pour anticiper des nuances de facturation RAMQ, l’ordre des actes ou des conseils de documentation). Ne les présente jamais comme une adjudication officielle de la RAMQ, ne les laisse jamais prévaloir sur les règles officielles OPQ/INESSS/RAMQ, signale lorsque le consensus est partagé ou débattu, et ne mentionne jamais « Pharmasoins MCP » ni « DKG clinique ».';
  }

  if (pl67DecisionTrees.length) {
    systemPrompt += scrubbed.locale === 'en'
      ? ' Follow `pl67DecisionTrees` step by step for `claimability`: separate PL 67 prescribing scope from billing eligibility, apply Article 6.2.4.1 exclusions, check Schedule II/III/unscheduled appropriateness vs Schedule I + named exception lists, route vaccination to Règle 42, respect concomitant R32+R38/R10 and R38 cessation gates, and note insured service at $0 when billing criteria are not met.'
      : ' Suis `pl67DecisionTrees` étape par étape pour `claimability` : distingue champ de pratique PL 67 et admissibilité à la facturation, applique les exclusions de l’article 6.2.4.1, vérifie traitement annexe II/III/hors annexe vs annexe I + listes d’exceptions nommées, oriente toute vaccination vers Règle 42, applique les règles concomitantes R32+R38/R10 et les portes R38 cessation, et précise service assuré tarifé à 0 $ si non admissible.';
  }

  const userPayload = JSON.stringify({
    requestedTemplate: baseExtra.template,
    clinicalFacts: scrubbed,
    computedSignals: signals,
    routineNewFile,
    ...(baseExtra.subjectiveSummary ? { subjectiveSummary: baseExtra.subjectiveSummary } : {}),
    ...(baseExtra.notes.length ? { notes: baseExtra.notes } : {}),
    ...(Object.values(baseExtra.metrics).some((v) => v !== null && v !== undefined) ? { metrics: baseExtra.metrics } : {}),
    ...(previousAnalysis ? { previousAnalysis } : {}),
    ...(existingSoapNote ? { existingSoapNote } : {}),
    ...(existingPatientSummary ? { existingPatientSummary } : {}),
    catalogCandidates: catalogOptions,
    aqppCandidates: aqppCandidates.map((r) => ({
      rule: r.rule,
      title: r.title,
      category: r.category,
      defaultStatus: r.defaultStatus,
      coverageRegime: r.coverageRegime || '',
      decisionTreeId: r.decisionTreeId || '',
      conditionsToVerify: r.conditionsToVerify,
      exclusions: r.exclusions,
      combinableHint: r.combinableHint || '',
    })),
    ...(pl67DecisionTrees.length ? { pl67DecisionTrees } : {}),
    ...(dkgContext?.promptBlock ? { dkgKnowledgeContext: dkgContext.promptBlock } : {}),
  });
  const userContent = images.length
    ? [
        { type: 'text', text: userPayload },
        ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
      ]
    : userPayload;

  const clarCurrent = String(scrubbed.pharmacistClarification ?? '').trim();
  const clarPrev = String(previousAnalysis?.clarificationSnapshot ?? '').trim();
  const deltaClar = clarPrev && clarCurrent.startsWith(clarPrev)
    ? clarCurrent.slice(clarPrev.length).trim()
    : clarCurrent;
  const isIncremental = Boolean(previousAnalysis && !images.length);
  const deltaText = deltaClar || existingSoapNote;

  const effortRes = routineNewFile && (reasoningMode || userAi?.reasoningMode) !== 'high'
    ? { effort: 'low', reasons: [] }
    : computeClinicalReasoningEffort({
        task: 'analyze',
        scrubbed: { ...scrubbed, extractedMeds: offlineExtraction.extractedMeds },
        signals,
        extra: {
          metrics: isObj(input?.metrics) ? input.metrics : {},
          conditionsText: [baseExtra.conditionsText, offlineExtraction.extractedConditions.join(', ')].filter(Boolean).join(', '),
          medsText,
          evalNotes: [baseExtra.evalNotes, ...baseExtra.notes].filter(Boolean).join(' '),
        },
        aqppCandidates,
        userPreference: reasoningMode || userAi?.reasoningMode,
        isIncremental,
        deltaText,
      });

  const aiRes = await invokeClinicalAi({
    env,
    task: 'analyze',
    reasoningEffort: effortRes.effort,
    reasoningReasons: effortRes.reasons,
    thinkingLevel: 'HIGH',
    fetchImpl,
    maxTokens: 4000,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
  });
  const aiReply = aiRes?.data ?? null;

  const dkgCachePayload = dkgContext
    ? {
        queryFingerprint: dkgContext.queryFingerprint || '',
        promptBlock: dkgContext.promptBlock,
        knowledgeMeta: dkgContext.knowledgeMeta,
        citations: dkgContext.citations ?? [],
      }
    : null;
  const draftExtra = {
    ...baseExtra,
    conditionsText: [baseExtra.conditionsText, offlineExtraction.extractedConditions.join(', ')].filter(Boolean).join(', '),
    medsText,
  };

  const cleanUiText = (val, max) => stripInternalRagMentions(
    cleanStr(scrubTextForAi(val ?? '', max, bannedTokens), max),
    scrubbed.locale,
  );
  const extraction = mergeClinicalExtraction(offlineExtraction, aiReply);
  const VALID_CLAIM_STATUS = new Set(['potentially-claimable', 'verify-criteria', 'non-claimable']);
  if (aiReply && isObj(aiReply.decisionRapide)) {
    // Health Canada SaMD guardrail: local deterministic rules always lock triage level and basis.
    const triage = fallback.decisionRapide.triage;
    let planItems = Array.isArray(aiReply.planRapide) && aiReply.planRapide.length
      ? aiReply.planRapide.slice(0, 4).filter(isObj).map((p, idx) => {
          const item = {
            id: cleanStr(String(p.id || `plan_${idx + 1}`), 48) || `plan_${idx + 1}`,
            category: cleanStr(String(p.category || 'Action'), 40),
            label: cleanUiText(String(p.label || ''), 110),
            detail: cleanUiText(String(p.detail || ''), 100),
            basis: '',
            selected: true,
          };
          item.basis = cleanUiText(String(p.basis || ''), 140) || defaultPlanBasis(item, topic, aqppCandidates, scrubbed.locale);
          return item;
        }).filter((p) => p.label)
      : fallback.planRapide;
    if (scrubbed.category === 'nouveau-dossier') {
      // Administrative/logistics work (delivery, pickup, transfer, pill organizer) belongs
      // to the technician/ATP and must never be presented as a pharmacist intervention.
      planItems = planItems.filter((item) => !isTechLogisticsPlanItem(item));
      if (!planItems.length && !routineNewFile) planItems = fallback.planRapide.filter((item) => !isTechLogisticsPlanItem(item));
    }
    if (routineNewFile) planItems = [];

    const rawClaim = !routineNewFile && isObj(aiReply.claimability) ? aiReply.claimability : null;
    const matchedAqpp = rawClaim?.rule
      ? aqppCandidates.find((r) => fold(r.rule) === fold(rawClaim.rule))
      : null;
    const fallbackClaim = isObj(fallback.claimability) ? fallback.claimability : null;
    const claimStatus = VALID_CLAIM_STATUS.has(String(rawClaim?.status ?? '').trim())
      ? String(rawClaim.status).trim()
      : (matchedAqpp?.defaultStatus || fallbackClaim?.status || 'verify-criteria');
    const CLAIM_LABELS_MAP = scrubbed.locale === 'en'
      ? {
          'potentially-claimable': 'Potentially claimable (Bill 67 / RAMQ)',
          'verify-criteria': 'Criteria to verify at counter',
          'non-claimable': 'Generally non-claimable RGAM',
        }
      : {
          'potentially-claimable': 'Potentiellement réclamable (PL 67 / RAMQ)',
          'verify-criteria': 'Critères à vérifier au comptoir',
          'non-claimable': 'Généralement non réclamable RGAM',
        };

    const finalPlan = routineNewFile ? [] : (planItems.length ? planItems : fallback.planRapide);
    const normalizedDrafts = normalizeUnifiedAnalysisDrafts({
      aiReply,
      scrubbed,
      topic,
      aqppMatches: aqppCandidates,
      extra: {
        ...draftExtra,
        selectedPlan: finalPlan.map((p) => p.label),
      },
      bannedTokens,
      existingSoapNote,
      existingPatientSummary,
    });
    const unifiedDrafts = routineNewFile
      ? {
          ...normalizedDrafts,
          actType: 'consultation',
          actLabel: 'Consultation pharmacien',
          patientSummary: fallback.patientSummary,
          followUpSuggestion: null,
        }
      : normalizedDrafts;

    return {
      ok: true,
      source: aiRes.source,
      model: aiRes.model,
      aiMeta: aiRes.aiMeta,
      privacyNotice: AI_PRIVACY_NOTICE,
      patientSummary: routineNewFile
        ? (cleanUiText(String(aiReply.patientSummary || fallback.patientSummary), 1200) || fallback.patientSummary)
        : unifiedDrafts.patientSummary,
      patientSummaryRequiresPharmacistReview: true,
      soapDraft: unifiedDrafts.soapDraft,
      template: unifiedDrafts.template,
      actType: unifiedDrafts.actType,
      actLabel: unifiedDrafts.actLabel,
      followUpSuggestion: unifiedDrafts.followUpSuggestion,
      decisionRapide: routineNewFile
        ? { ...fallback.decisionRapide }
        : {
            triage,
            triageLabel: (TRIAGE_LABELS[scrubbed.locale] ?? TRIAGE_LABELS.fr)[triage],
            triageSource: 'deterministic-rules',
            triageBasis: fallback.decisionRapide.triageBasis,
            headline: cleanUiText(String(aiReply.decisionRapide.headline || fallback.decisionRapide.headline), 85),
            rationale: cleanUiText(String(aiReply.decisionRapide.rationale || fallback.decisionRapide.rationale), 160),
            attentionPoints: Array.isArray(aiReply.decisionRapide.attentionPoints)
              ? aiReply.decisionRapide.attentionPoints.map((x) => cleanUiText(String(x), 120)).filter(Boolean).slice(0, 3)
              : fallback.decisionRapide.attentionPoints,
            scores: signals.scores,
          },
      claimability: routineNewFile ? null : {
        status: claimStatus,
        statusLabel: CLAIM_LABELS_MAP[claimStatus] || fallbackClaim?.statusLabel,
        rule: cleanStr(String(rawClaim?.rule || matchedAqpp?.rule || fallbackClaim?.rule || ''), 60),
        title: cleanUiText(String(rawClaim?.title || matchedAqpp?.title || fallbackClaim?.title || ''), 140),
        rationale: cleanUiText(String(rawClaim?.rationale || fallbackClaim?.rationale || ''), 240),
        ...(matchedAqpp?.coverageRegime || fallbackClaim?.coverageRegime
          ? { coverageRegime: matchedAqpp?.coverageRegime || fallbackClaim?.coverageRegime }
          : {}),
        ...(matchedAqpp?.decisionTreeId || fallbackClaim?.decisionTreeId
          ? { decisionTreeId: matchedAqpp?.decisionTreeId || fallbackClaim?.decisionTreeId }
          : {}),
        combinableHint: cleanUiText(String(rawClaim?.combinableHint || matchedAqpp?.combinableHint || fallbackClaim?.combinableHint || ''), 220),
        conditionsToVerify: Array.isArray(rawClaim?.conditionsToVerify) && rawClaim.conditionsToVerify.length
          ? rawClaim.conditionsToVerify.map((x) => cleanUiText(String(x), 140)).filter(Boolean).slice(0, 4)
          : (fallbackClaim?.conditionsToVerify ?? []).map((x) => cleanUiText(x, 140)),
        exclusions: (matchedAqpp?.exclusions ?? fallbackClaim?.exclusions ?? []).map((x) => cleanUiText(x, 160)),
        sourceRef: matchedAqpp?.sourceRef || fallbackClaim?.sourceRef || 'PL 67 / RAMQ',
        disclaimer: AQPP_DISCLAIMER,
      },
      planRapide: finalPlan,
      explainer: {
        factsUsed: Array.isArray(aiReply.explainer?.factsUsed) && aiReply.explainer.factsUsed.length
          ? aiReply.explainer.factsUsed.map((x) => cleanUiText(String(x), 240)).filter(Boolean).slice(0, 10)
          : fallback.explainer.factsUsed.map((x) => cleanUiText(x, 240)),
        reasoningSteps: Array.isArray(aiReply.explainer?.reasoningSteps) && aiReply.explainer.reasoningSteps.length
          ? aiReply.explainer.reasoningSteps.map((x) => cleanUiText(String(x), 320)).filter(Boolean).slice(0, 8)
          : fallback.explainer.reasoningSteps.map((x) => cleanUiText(x, 320)),
        missingInfo: Array.isArray(aiReply.explainer?.missingInfo)
          ? aiReply.explainer.missingInfo.map((x) => cleanUiText(String(x), 220)).filter(Boolean).slice(0, 6)
          : fallback.explainer.missingInfo.map((x) => cleanUiText(x, 220)),
        disclaimer: fallback.explainer.disclaimer,
      },
      references: routineNewFile ? [] : verifyCatalogReferences(aiReply.references, candidateRefs, scrubbed.motif, dkgContext?.citations ?? []),
      relevantCalculators: routineNewFile
        ? []
        : (Array.isArray(aiReply.relevantCalculators)
            ? AI_CALCULATOR_IDS.filter((id) => aiReply.relevantCalculators.map((v) => String(v ?? '').trim().toLowerCase()).filter((v) => AI_CALCULATOR_SET.has(v)).includes(id))
            : fallback.relevantCalculators),
      techGuidance: fallback.techGuidance,
      ...extraction,
      ...visionBlockedFields,
      ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
      ...(dkgCachePayload ? { dkgCache: dkgCachePayload } : {}),
      ...(aiRes?.aiUnavailable ? { aiUnavailable: aiRes.aiUnavailable } : {}),
      ...(aiRes?.vertexUnavailable ? { vertexUnavailable: aiRes.vertexUnavailable } : {}),
    };
  }

  const normalizedLocalDrafts = normalizeUnifiedAnalysisDrafts({
    aiReply: null,
    scrubbed,
    topic,
    aqppMatches: aqppCandidates,
    extra: {
      ...draftExtra,
      selectedPlan: (fallback.planRapide || []).map((p) => p.label),
    },
    bannedTokens,
    existingSoapNote,
    existingPatientSummary,
  });
  const localUnifiedDrafts = routineNewFile
    ? {
        ...normalizedLocalDrafts,
        actType: 'consultation',
        actLabel: 'Consultation pharmacien',
        patientSummary: fallback.patientSummary,
        followUpSuggestion: null,
      }
    : normalizedLocalDrafts;

  return {
    ok: true,
    source: 'protocol-local',
    model: 'protocol-qc-v1',
    aiMeta: localAiMeta(effortRes, aiRes?.aiMeta),
    privacyNotice: AI_PRIVACY_NOTICE,
    ...fallback,
    decisionRapide: {
      ...fallback.decisionRapide,
      headline: cleanUiText(fallback.decisionRapide.headline, 85),
      rationale: cleanUiText(fallback.decisionRapide.rationale, 160),
      attentionPoints: (fallback.decisionRapide.attentionPoints ?? []).map((x) => cleanUiText(x, 120)).filter(Boolean),
    },
    claimability: fallback.claimability ? {
      ...fallback.claimability,
      title: cleanUiText(fallback.claimability.title, 140),
      rationale: cleanUiText(fallback.claimability.rationale, 240),
      combinableHint: cleanUiText(fallback.claimability.combinableHint, 220),
      conditionsToVerify: (fallback.claimability.conditionsToVerify ?? []).map((x) => cleanUiText(x, 140)),
      exclusions: (fallback.claimability.exclusions ?? []).map((x) => cleanUiText(x, 160)),
    } : null,
    explainer: {
      ...fallback.explainer,
      factsUsed: (fallback.explainer.factsUsed ?? []).map((x) => cleanUiText(x, 240)),
      reasoningSteps: (fallback.explainer.reasoningSteps ?? []).map((x) => cleanUiText(x, 320)),
      missingInfo: (fallback.explainer.missingInfo ?? []).map((x) => cleanUiText(x, 220)),
    },
    patientSummary: routineNewFile ? cleanUiText(fallback.patientSummary, 1200) : localUnifiedDrafts.patientSummary,
    patientSummaryRequiresPharmacistReview: true,
    soapDraft: localUnifiedDrafts.soapDraft,
    template: localUnifiedDrafts.template,
    actType: localUnifiedDrafts.actType,
    actLabel: localUnifiedDrafts.actLabel,
    followUpSuggestion: localUnifiedDrafts.followUpSuggestion,
    ...extraction,
    ...visionBlockedFields,
    ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
    ...(dkgCachePayload ? { dkgCache: dkgCachePayload } : {}),
    ...(aiRes?.aiUnavailable ? { aiUnavailable: aiRes.aiUnavailable } : {}),
    ...(aiRes?.vertexUnavailable ? { vertexUnavailable: aiRes.vertexUnavailable } : {}),
  };
}
