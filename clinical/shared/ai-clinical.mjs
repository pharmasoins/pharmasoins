// Zero-PII Clinical AI Engine for Pharmasoins.
// Runs identically in Node.js, Cloudflare Workers, and Cloudflare Pages Functions.
// Strictly strips all identifying fields before any outbound AI request and verifies
// every clinical citation against protocols/references-catalog.json.

import {
  AI_DEFAULT_PROVIDER,
  AI_FALLBACK_PROVIDER,
  CQL_DEFAULT_BASE_URL,
  CQL_REQUIRED_HOST,
  CQL_REGION,
  CQL_PROXY_REGION,
  CQL_DEFAULT_COMPLEX_MODEL,
  CQL_DEFAULT_LIGHT_MODEL,
  ALLOWED_CQL_MODELS,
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
import { PRACTICE_NOTES_DATA } from './practice-notes-data.mjs';
import { matchPracticeNoteIntakeHints } from './practice-notes.mjs';
import { searchReferences } from './references-catalog.mjs';
import {
  AQPP_DISCLAIMER,
  buildCompactDecisionTreeGuidance,
  matchAqppClaimabilityRules,
} from './aqpp-claimability-data.mjs';
import { fetchClinicalKnowledgeContext, isSafePublicHttpsUrl } from './dkg-rag.mjs';
import { buildGroundingTraceAllowlist, validateGroundedClinicalOutput } from './clinical-output-validator.mjs';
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
  fetchClinicalKnowledgeBundle,
  formatNaturalPatientRef,
  replaceBracketedPatientTokens,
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
  formatNaturalPatientRef,
} from './ai-workflow-assist.mjs';
export {
  AI_DEFAULT_PROVIDER,
  AI_FALLBACK_PROVIDER,
  CQL_DEFAULT_BASE_URL,
  CQL_REQUIRED_HOST,
  CQL_REGION,
  CQL_PROXY_REGION,
  CQL_DEFAULT_COMPLEX_MODEL,
  CQL_DEFAULT_LIGHT_MODEL,
  ALLOWED_CQL_MODELS,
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
  const regionPart = 'Proxy québécois direct à Montréal (ca-montreal-1, DNS-Only sans proxy Cloudflare) vers CQL direct non-Cloudflare (direct.api.cql.ca, Colombie-Britannique, ZDR, sans entraînement ni journalisation des contenus)';
  return {
    ...status,
    managedVisionEnabled: env?.ALLOW_MANAGED_VISION === 'true',
    privacySummaryFr: `${regionPart}, ZDR (zéro rétention), aucun outil web externe ni entraînement sur vos données (protocoles locaux utilisables hors ligne). Chaque appel est sans état. Double minimisation locale avant l’envoi : bande d’âge de 5 ans (jamais l’âge exact ni la date de naissance) et pare-feu PII qui retire noms, NAM/RAMQ, téléphone, courriel, adresse et dates. L’analyse de captures d’écran côté serveur est désactivée par défaut.`,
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
  };
}

const CATEGORIES = new Set(['consultation', 'voyage', 'cou', 'vaccination', 'nouveau-dossier']);
const QUESTION_GROUPS = new Set(['red_flags', 'clinical', 'context', 'tried']);
const QUESTION_TYPES = new Set(['yesno', 'single', 'multi', 'text', 'scale']);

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
 * Uses CQL Canada direct (https://direct.api.cql.ca/v1) when the server is configured, falling back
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
  const practiceNoteHints = matchPracticeNoteIntakeHints(PRACTICE_NOTES_DATA, {
    motif,
    topic,
    category,
    locale,
    maxNotes: 2,
    maxItems: 6,
  });
  // Patient-facing safety guard: never surface billing/RAMQ/rule language in intake checks.
  const requiredClinicalChecks = practiceNoteHints.intakeQuestionsToEnsure
    .filter((text) => !/\b(?:ramq|regle\s*\d+|rule\s*\d+|factur\w*|billing|claimab\w*|adjudic\w*|honoraire|loi\s*67|bill\s*67|annexe\s*i\b)\b/i.test(
      fold(text),
    ))
    .slice(0, 6);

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
  // Static byte-identical system prompt for CQL KV prefix caching (all per-case context rides in user JSON).
  const systemPrompt = `You are a Quebec clinical pharmacist preparing targeted intake questions. Read locale, languageName, category, topic, includeSevenDimensions, and fixedFormContext from the user JSON payload. Even if the patient's motif is short keywords or written in another language, write EVERY topicLabel, question label, placeholder, and option label ONLY in the target languageName specified in the user JSON (never answer in French or English unless languageName is that language). Patients often type short keywords without accents or diacritics (e.g. ASCII Vietnamese "Bi ho" = "bị ho" = cough, "dau hong" = "đau họng" = sore throat). Infer the intended clinical symptom in that language first, then ask symptom-specific questions written in natural phrasing with proper diacritics. Output STRICT compact JSON only with keys: topicLabel (short string) and questions (5 to 12 short focused questions). Each question item: id, group ("red_flags"|"clinical"|"context"|"tried"), label (patient-friendly), type ("yesno"|"single"|"multi"|"text"|"scale"), redFlagIf ("yes" if group === "red_flags"), options (for single/multi: [{value, label}]). Red flags first, then clinical criteria, context, tried. When fixedFormRules are supplied in the user JSON, never repeat those already-collected items. When topic is "cou" (emergency oral contraception), focus strictly on unprotected intercourse timing, last menstrual period, vomiting, BMI/weight, interacting enzyme inducers, and pregnancy/breastfeeding safety. When includeSevenDimensions is true in the user JSON, ALWAYS include the 7 assessment dimensions using these exact IDs so the pharmacist gets a complete OPQ workup, personalizing each question's phrasing/placeholder to the patient's reason: ${SEVEN_DIMENSION_IDS.join(', ')} (gen_onset chronology, gen_location location, gen_quality quality/character, gen_intensity quantity with type "scale", gen_circumstances onset circumstances, gen_factors aggravating/relieving factors, gen_associated associated symptoms/red flags), plus 1 to 3 targeted red-flag or tried questions. When requiredClinicalChecks is supplied in the user JSON, ensure the generated patient questions cover those clinical screening items in natural patient-friendly wording in languageName, without repeating fixedFormRules or mentioning billing, RAMQ, insurance, rule numbers, or internal note names to the patient.`;

  const userPrompt = JSON.stringify({
    category,
    topic,
    motif: motif || fallback.topicLabel,
    locale,
    languageName,
    fixedFormRules: fixedFormRule || null,
    includeSevenDimensions: category === 'consultation' && topic !== 'cou' && topic !== 'hypertension',
    isCou: topic === 'cou',
    ...(requiredClinicalChecks.length ? { requiredClinicalChecks } : {}),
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
      let historySubtotal = 0;
      const qaMap = new Map(scrubbed.dynamicQa.map((q) => [q.id, fold(q.answer)]));
      const hasYes = (id) => ['oui', 'yes'].includes(qaMap.get(id) ?? '');
      const hasNo = (id) => ['non', 'no'].includes(qaMap.get(id) ?? '');
      if (hasYes('throat_fever')) historySubtotal += 1;
      if (hasNo('throat_cough')) historySubtotal += 1;
      let ageAdj = 0;
      if (ageBounds !== null) {
        // Coarse 5-year bands: apply the McIsaac adjustment only when the whole band falls in it.
        if (ageBounds.lo >= 3 && ageBounds.hi <= 14) ageAdj = 1;
        else if (ageBounds.lo >= 45) ageAdj = -1;
      }
      historySubtotal += ageAdj;

      const nodesExamined = hasYes('throat_nodes') || hasNo('throat_nodes');
      const exudateExamined = hasYes('throat_exudate') || hasNo('throat_exudate');
      const examIncomplete = !nodesExamined || !exudateExamined;
      const examPts = (hasYes('throat_nodes') ? 1 : 0) + (hasYes('throat_exudate') ? 1 : 0);
      const scoreName = ageBounds !== null ? 'Score de McIsaac (Centor ajusté âge)' : 'Score de Centor (critères cliniques)';

      if (examIncomplete) {
        const minPossible = historySubtotal + examPts;
        const maxPossible = historySubtotal + (nodesExamined ? (hasYes('throat_nodes') ? 1 : 0) : 1) + (exudateExamined ? (hasYes('throat_exudate') ? 1 : 0) : 1);
        const needsPhysicalExam = maxPossible >= 3;
        scores.push({
          id: 'centor_mcisaac',
          name: scoreName,
          label: scoreName,
          score: minPossible,
          minPossible,
          maxPossible,
          max: ageBounds !== null ? 5 : 4,
          physicalExamRequired: needsPhysicalExam,
          value: needsPhysicalExam ? `${minPossible}–${maxPossible}` : `≤ ${maxPossible}`,
          interpretation: needsPhysicalExam
            ? 'Examen physique en personne requis (amygdales, ganglions cervicaux antérieurs, signes de scarlatine) avant d’écarter un score ≥ 3 — ne pas mettre à 0 les critères non examinés (INESSS PMN #888054).'
            : 'Sous-total anamnestique ≤ 0 (score maximal possible ≤ 2) — faible probabilité SGA en l’absence de scarlatine, contact SGA ou grossesse (INESSS PMN #888054).',
        });
        if (needsPhysicalExam) {
          redFlagsPresent.push(
            scrubbed.locale === 'en'
              ? 'In-person physical exam required (tonsillar inspection, anterior cervical node palpation, scarlet fever check) before ruling out Modified Centor ≥ 3 (INESSS PMN #888054).'
              : 'Examen physique en personne requis (amygdales, ganglions cervicaux antérieurs, scarlatine) avant d’écarter un score de Centor modifié ≥ 3 (INESSS PMN #888054).',
          );
        }
      } else {
        const finalScore = historySubtotal + examPts;
        scores.push({
          id: 'centor_mcisaac',
          name: scoreName,
          label: scoreName,
          score: finalScore,
          max: ageBounds !== null ? 5 : 4,
          physicalExamRequired: false,
          value: String(finalScore),
          interpretation: finalScore <= 2
            ? 'Risque faible (≤ 2) — test rapide (RADT) habituellement non indiqué sauf exposition symptomatique étroite à un cas SGA confirmé, scarlatine ou grossesse (consultation médicale requise si grossesse, PMN #888054).'
            : 'Score modéré à élevé (≥ 3) — test rapide antigénique (RADT) indiqué avant toute antibiothérapie selon le protocole INESSS PMN #888054.',
        });
      }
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

const GENERIC_NEW_FILE_MOTIF_RE = /^(?:nouveau(?:e)?\s+dossier(?:\s+(?:patient|pharmaceutique))?|ouverture\s+(?:de|d'un|d’un)\s+dossier(?:\s+pharmaceutique)?|transfert\s+(?:de|d'un|d’un)\s+(?:dossier|pharmacie)|new\s+(?:patient\s+)?file(?:\s+opening)?|file\s+transfer|pharmacy\s+transfer|transfer\s+of\s+(?:file|records?)|ho\s+so\s+benh\s+nhan\s+moi|expediente\s+de\s+paciente\s+nuevo|nuevo\s+expediente|νεος\s+φακελος\s+ασθενους|nuova\s+scheda\s+paziente|新患者档案|新患者檔案)$/;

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
        ? 'These parameters support initial data collection, safety verification and pharmacist documentation.'
        : 'Ces paramètres facilitent la collecte initiale, les vérifications de sécurité et la documentation du pharmacien.')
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

function deterministicAnalysis(scrubbed, topic, signals, candidateRefs, aqppCandidates = [], dkgCitations = [], extra = {}) {
  const isEn = scrubbed.locale === 'en';
  const hasRedFlag = signals.redFlagsPresent.length > 0;
  const routineNewFile = isRoutineNewFileWithoutClinicalMotif(scrubbed, signals);
  const relevantCalculators = inferAiRelevantCalculators(scrubbed, topic, routineNewFile);
  const reportedRedFlags = signals.redFlagsPresent.map((x) => cleanStr(x, 180)).filter(Boolean);
  const redFlagSet = new Set(signals.redFlagsPresent);
  const attentionPoints = signals.attentionPoints
    .filter((x) => !redFlagSet.has(x))
    .map((x) => cleanStr(x, 120))
    .filter(Boolean)
    .slice(0, 3);

  let headline = '';
  let rationale = '';
  if (routineNewFile) {
    headline = isEn ? 'New patient file — administrative documentation summary' : 'Nouveau dossier — résumé documentaire';
    rationale = isEn
      ? 'No acute clinical concern submitted. Pharmacist reviews global profile, allergies and DSQ.'
      : 'Aucun motif clinique aigu soumis. Vérification du profil global, allergies et DSQ par le pharmacien.';
  } else if (hasRedFlag) {
    headline = isEn
      ? 'Patient-reported warning signs — pharmacist verification'
      : 'Signaux d’alarme déclarés par le patient — vérification requise';
    rationale = isEn
      ? `${signals.redFlagsPresent.length} warning sign(s) reported by patient. No automated triage; in an emergency call 911 or Info-Santé 811.`
      : `${signals.redFlagsPresent.length} signal(aux) d’alarme déclaré(s) par le patient. Aucun triage automatisé ; urgence : 911 · Info-Santé : 811.`;
  } else {
    headline = isEn
      ? `Documentation summary: ${scrubbed.motif || topic}`
      : `Synthèse documentaire : ${scrubbed.motif || topic}`;
    rationale = isEn
      ? 'Structured summary of intake answers for pharmacist review (DSQ, allergies and Quebec clinical framework).'
      : 'Synthèse structurée des réponses pour révision par le pharmacien (DSQ, allergies et cadre clinique du Québec).';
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
    `1. Signaux d’alarme déclarés : ${hasRedFlag ? `${signals.redFlagsPresent.length} élément(s) rapporté(s) par le patient (urgence : 911 · Info-Santé : 811).` : 'Aucun signal d’alarme majeur rapporté par le patient au formulaire.'}`,
    signals.scores.length
      ? `2. Score descriptif : ${signals.scores.map((s) => `${s.label} = ${s.value}`).join(' ; ')}.`
      : `2. Contexte documenté : réponses structurées pour ${scrubbed.category}.`,
    '3. Vérification pharmacien : valider allergies, profil DSQ et références officielles (INESSS / OPQ / PIQ).',
  ];

  const missingInfo = [];
  if (!scrubbed.allergies) missingInfo.push('Statut allergique confirmé au dossier pharmacie');
  if (!scrubbed.medsChanged && !scrubbed.otherPharmacy) missingInfo.push('Liste complète des médicaments actifs (DSQ)');
  if (!scrubbed.ageBand) missingInfo.push('Tranche d’âge (5 ans) à valider au dossier');
  if (!scrubbed.dynamicQa.length) missingInfo.push('Questions cliniques ciblées complémentaires');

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
    documentationOnly: true,
    decisionRapide: {
      documentationOnly: true,
      triage: null,
      triageLabel: '',
      reportedRedFlags,
      headline: cleanStr(headline, 85),
      rationale: cleanStr(rationale, 160),
      attentionPoints,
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
    planRapide: [],
    explainer: {
      factsUsed,
      reasoningSteps,
      missingInfo,
      disclaimer: isEn
        ? 'Documentation aid only (no automated triage or treatment plan). Pharmacist clinical judgment is required.'
        : 'Outil d’aide documentaire uniquement (sans triage ni plan de traitement automatisé) — l’évaluation clinique relève entièrement du pharmacien.',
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
 * Generate structured documentation summary, Bill 67 / RAMQ claimability RAG, verified official references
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
  const newFileOrNewRx = isNewFileOrNewRxContext(scrubbed, baseExtra);
  const patientRef = formatNaturalPatientRef({
    sex: scrubbed.sex,
    ageBand: scrubbed.ageBand,
    locale: scrubbed.locale,
    includeAge: true,
  });
  // Static byte-identical system prompt per locale for CQL KV prefix caching (all per-case context and RAG chunks sit at the end of the user message).
  const systemPrompt = isEnLocale
    ? 'You serve strictly as a documentation assistant to a Quebec community pharmacist (no automated clinical triage, never diagnose, never prescribe autonomously; all proposals are editable drafts for pharmacist validation). Be concise, clinical, and actionable (zero filler prose, zero repetition). From de-identified clinical facts, optional images, closed `catalogCandidates` and `aqppCandidates`, output STRICT JSON ONLY: patientSummary (plain-language draft to review by the pharmacist before sharing: 3-4 short sentences max, <=450 chars, covering key points, what to monitor, and 811/911), decisionRapide ({ headline (<=70 chars, crisp 1-line clinical synthesis), rationale (1 short sentence, <=120 chars), attentionPoints (max 3 ultra-short items <=85 chars each, format "Keyword: brief check") }), claimability ({ status: "potentially-claimable"|"verify-criteria"|"non-claimable", rule, title, rationale (1 short sentence <=130 chars), conditionsToVerify (max 3 crisp bullets <=75 chars each), combinableHint (optional short string <=80 chars) }), explainer ({ factsUsed (max 6 short items), reasoningSteps (max 4 short telegraphic points), missingInfo (max 4 short items) }), relevantCalculators (array selecting ONLY warranted reference indicators from ["bmi","clcr","egfr","frs"] — return [] for simple acute minor ailments like sore throat, cold, mild allergy, mild rash or routine new file with no chronic/renal/CV indication), extractedVitals (return [] when no new vitals appear in free-text notes; otherwise [{ kind: "blood-pressure"|"glycemia"|"heart-rate"|"temperature", sbp, dbp, pulse, glucose, measuredOn, note }]), extractedLabs (return [] when no new labs appear in free-text notes; otherwise [{ key, name, value, unit, date }]), extractedBiometrics (return {} when no new measurements appear in free-text notes; otherwise { weightKg, heightCm }), references ([{ id, whyRelevant }] choosing ONLY ids from catalogCandidates), actType ("consultation"|"adaptation"|"prolongation"|"minor-ailment"|"otc-recommendation"|"referral"|"vaccination"|"other"), soapDraft (plain STRING — NEVER a nested JSON object; telegraphic bulleted clinical note draft in `requestedTemplate`, 1-4 bullets per section — for `soap`, MUST use newline-separated headers "S — Subjectif :", "O — Objectif :", "A — Analyse :", "P — Plan d’intervention :"; for `soapier`, MUST use all 7 newline-separated headers "S — Subjectif :", "O — Objectif :", "A — Analyse :", "P — Plan d’intervention :", "I — Intervention :", "E — Évaluation :", "R — Révision / Suivi :", NEVER a single paragraph and NEVER any PII; refer to the patient naturally using `patientRef` e.g. "Female patient (55–59 yrs)" or "Patient", NEVER bracketed "[Patient]"; when `subjectiveSummary` is provided, base "S — Subjectif :" concisely on it; integrate `notes` (Tech notes), vitals, labs and biometrics into "O — Objectif :"; in "A — Analyse :" and "P — Plan d’intervention :", when `dkgKnowledgeContext` is provided, synthesize a CONCRETE, PRECISE Quebec-grounded draft assessment and treatment/titration/monitoring plan with exact 1st/2nd-line drug options, doses, renal/hepatic adjustments, targets, lab/follow-up intervals, and red flags for pharmacist validation without inventing absent measurements), followUpSuggestion ({ recommended: boolean, actType: "suivi-clinique"|"vaccination"|"labo"|"autre", firstDueInDays: 1..180, intervalDays: 1..180, plannedCount: 1..6, note: string, rationale: string, items: [{ label, note, actType, firstDueInDays, intervalDays, plannedCount }] }). For claimability, give ONLY brief motif-specific criteria without unrelated drug examples or lists of irrelevant exceptions. Use `dkgKnowledgeContext` and `aqppCandidates` silently behind the scenes and NEVER emit "Pharmasoins MCP" or "DKG clinique" in any user-facing output. Mandatory clinical language: write ALL fields in clinical English. When `patientSourceLanguage` is provided in the user JSON and differs from English, interpret unaccented/abbreviated wording (e.g. ASCII Vietnamese "Bi ho" = cough) accurately and ALWAYS translate faithfully into English — never copy foreign-language text verbatim. When `previousAnalysis` or `existingSoapNote` is present, do NOT start from scratch: preserve valid elements and update ONLY affected sections. When `clinicalFacts.category` is "nouveau-dossier" or `newFileOrNewRx` is true, distinguish administrative opening vs pharmacist safety verification; if `routineNewFile` is true, return references: [], claimability: null, and still generate a complete chart-ready soapDraft including 811/911. When `dkgKnowledgeContext` is present, ground red-flag notes, billingActs (confirm current RAMQ Manuel des pharmaciens; never assert automatic eligibility), professionalActivities (legal basis & conditions), practiceQuestions, clinicalEvidence, drugReferences (boxed warnings, renal/hepatic dosing brackets, interactions, pregnancy/lactation), labRequisitions (cite exact OPTiLAB form/test codes when ordering labs), safetyAlerts (cite active recall DINs when matched), travelDestinations, and anecdotal practiceNotes (explicitly isolated as unverified peer notes — never guaranteed RAMQ claimability) silently without inventing URLs. When `pl67DecisionTrees` is present, follow steps for `claimability` (PL 67 scope vs billing, Art. 6.2.4.1 exclusions, Schedule II/III/unscheduled vs I + exception lists, Règle 42 vaccines, concomitant R32+R38/R10, R38 cessation gates, $0 insured service if non-claimable). When localAnecdotalPracticeNotes is present, treat it as strictly quarantined unverified peer notes (anecdotal-peer-discussion): use its documentationChecklist and intakeQuestionsToEnsure as documentation/interview reminders only, never as official RAMQ/OPQ/INESSS authority or guaranteed claimability.'
    : 'Tu agis strictement comme assistant documentaire pour un pharmacien communautaire au Québec (INESSS / OPQ / PL 67 / RAMQ — aucun triage automatisé, aucun diagnostic ni prescription autonome ; chaque proposition est une ébauche modifiable à valider par le pharmacien). Tu reçois UNIQUEMENT des faits dépersonnalisés, des images optionnelles, `catalogCandidates` (Boîte à outils) et `aqppCandidates` (règles PL 67 / RAMQ). Adopte un STYLE TÉLÉGRAPHIQUE CONCRET ET PRÉCIS (zéro remplissage, zéro répétition). Réponds UNIQUEMENT en JSON valide : patientSummary (ébauche en langage clair à réviser par le pharmacien avant remise : 3 à 4 phrases courtes max, <=450 car., couvrant points clés, suivi et rappels 811/911), decisionRapide ({ headline (max 70 car., synthèse clinique directe en 1 ligne), rationale (1 phrase courte max 120 car.), attentionPoints (max 3 puces très brèves <=85 car. chacune, format « Mot-clé : vérification brève ») }), claimability ({ status: "potentially-claimable"|"verify-criteria"|"non-claimable", rule (ex. "Règle 30"), title, rationale (1 phrase courte max 130 car.), conditionsToVerify (max 3 puces brèves <=75 car. chacune), combinableHint (facultatif, <=80 car.) }), explainer ({ factsUsed (max 6 puces courtes), reasoningSteps (max 4 points télégraphiques), missingInfo (max 4 points brefs) }), relevantCalculators (liste contenant UNIQUEMENT les indicateurs pertinents parmi ["bmi","clcr","egfr","frs"] — retourne [] pour une condition mineure aiguë simple ou nouveau dossier de routine sans contexte rénal/cardio/poids), extractedVitals (retourne [] si aucun nouveau signe vital dans le texte libre; sinon [{ kind: "blood-pressure"|"glycemia"|"heart-rate"|"temperature", sbp, dbp, pulse, glucose, measuredOn, note }]), extractedLabs (retourne [] si aucun nouveau labo dans le texte libre; sinon [{ key, name, value, unit, date }]), extractedBiometrics (retourne {} si aucune nouvelle mesure dans le texte libre; sinon { weightKg, heightCm }), references ([{ id, whyRelevant }] en choisissant UNIQUEMENT des `id` de catalogCandidates), actType ("consultation"|"adaptation"|"prolongation"|"minor-ailment"|"otc-recommendation"|"referral"|"vaccination"|"other"), soapDraft (CHAÎNE de texte simple — JAMAIS un objet JSON imbriqué ; ébauche télégraphique à puces selon `requestedTemplate`, 1 à 4 puces par section — pour `soap`, sépare OBLIGATOIREMENT les sections avec « S — Subjectif : », « O — Objectif : », « A — Analyse : » et « P — Plan d’intervention : » ; pour `soapier`, ajoute « I — Intervention : », « E — Évaluation : » et « R — Révision / Suivi : », jamais un paragraphe unique et ZÉRO PII ; utilise la référence naturelle `patientRef` ex. « Patiente (55–59 ans) » ou « Patient », JAMAIS « [Patient] » entre crochets ; intègre `subjectiveSummary`, `notes`, signes vitaux, labos et biométrie ; dans « A — Analyse : » et « P — Plan d’intervention : », lorsque `dkgKnowledgeContext` est fourni, élabore une proposition CONCRÈTE ET PRÉCISE d’analyse et de plan thérapeutique/surveillance appuyée sur les protocoles cliniques fournis — molécules de 1re/2e intention, posologies et ajustements rénaux/hépatiques, cibles, labos/délais de suivi et drapeaux rouges — à valider par le pharmacien sans inventer de mesures absentes), followUpSuggestion ({ recommended: boolean, actType: "suivi-clinique"|"vaccination"|"labo"|"autre", firstDueInDays: 1..180, intervalDays: 1..180, plannedCount: 1..6, note: string, rationale: string, items: [{ label, note, actType, firstDueInDays, intervalDays, plannedCount }] }). Pour claimability, donne UNIQUEMENT les critères brefs propres au motif sans exemples sans rapport. Appuie-toi silencieusement sur `dkgKnowledgeContext` et `aqppCandidates` sans JAMAIS écrire « Pharmasoins MCP » ni « DKG clinique » dans les champs visibles. Langue clinique obligatoire : rédige TOUS les champs en français clinique du Québec. Lorsque `patientSourceLanguage` est présent et diffère du français, interprète fidèlement toute saisie sans accents/abrégée (ex. vietnamien ASCII « Bi ho » = toux) et traduis TOUJOURS en français — ne recopie jamais de texte brut en langue étrangère. Lorsque `previousAnalysis` ou `existingSoapNote` est fourni, ne repars PAS de zéro : conserve les éléments valides et mets à jour UNIQUEMENT les sections touchées. Lorsque `clinicalFacts.category` vaut "nouveau-dossier" ou `newFileOrNewRx` vaut true, distingue ouverture administrative et vérifications pharmacien ; si `routineNewFile` vaut true, retourne references: [], claimability: null, avec un soapDraft complet incluant 811/911. Lorsque `dkgKnowledgeContext` est présent, appuie silencieusement drapeaux rouges, `billingActs` (confirmer au Manuel des pharmaciens RAMQ, aucune admissibilité automatique), `professionalActivities` (base légale/conditions), `practiceQuestions`, `clinicalEvidence`, `drugReferences` (mises en garde, paliers rénaux/hépatiques, interactions, grossesse/allaitement), `labRequisitions` (citer le code exact de formulaire OPTiLAB si bilan requis), `safetyAlerts` (citer le DIN exact en cas de rappel actif), `travelDestinations` et `practiceNotes` anecdotiques (isolées comme notes de pairs non vérifiées, jamais une admissibilité RAMQ garantie) sans inventer d’URL. Lorsque `pl67DecisionTrees` est présent, suis ses étapes pour `claimability` (champ PL 67 vs facturation, exclusions art. 6.2.4.1, annexe II/III/hors annexe vs I + exceptions, Règle 42 vaccins, R32+R38/R10 concomitants, portes R38 cessation, service assuré à 0 $ si non admissible). Lorsque localAnecdotalPracticeNotes est présent, traite-le comme des notes de pairs non vérifiées strictement isolées (anecdotal-peer-discussion) : utilise son documentationChecklist et ses intakeQuestionsToEnsure comme rappels de documentation/entrevue uniquement, jamais comme autorité officielle RAMQ/OPQ/INESSS ni comme admissibilité garantie.';

  const onlinePracticeNotes = Array.isArray(dkgContext?.promptBlock?.practiceNotes)
    ? dkgContext.promptBlock.practiceNotes
    : [];
  let localPracticeNoteHints = null;
  if (!onlinePracticeNotes.length) {
    const matchedHints = matchPracticeNoteIntakeHints(PRACTICE_NOTES_DATA, {
      motif: scrubbed.motif,
      topic,
      category: scrubbed.category,
      locale: scrubbed.locale,
    });
    if (matchedHints.matchedNoteIds.length) {
      localPracticeNoteHints = {
        quarantine: 'ANECDOTAL PEER NOTES ONLY — NOT official RAMQ/OPQ/INESSS rules; keep strictly isolated from official scope and billing guidance.',
        evidenceTier: 'anecdotal-peer-discussion',
        verificationStatus: 'unverified-anecdote',
        matchedNoteIds: matchedHints.matchedNoteIds,
        ...(matchedHints.intakeQuestionsToEnsure.length
          ? { intakeQuestionsToEnsure: matchedHints.intakeQuestionsToEnsure.slice(0, 4) }
          : {}),
        ...(matchedHints.documentationChecklist.length
          ? { documentationChecklist: matchedHints.documentationChecklist.slice(0, 4) }
          : {}),
      };
    }
  }

  const userPayload = JSON.stringify({
    requestedTemplate: baseExtra.template,
    patientRef,
    newFileOrNewRx,
    ...(scrubbed.patientLocale ? { patientSourceLanguage: `${scrubbed.patientLanguage || scrubbed.patientLocale} (${scrubbed.patientLocale})` } : {}),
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
    ...(localPracticeNoteHints ? { localAnecdotalPracticeNotes: localPracticeNoteHints } : {}),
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
    reasoningEffort: effortRes,
    userPreference: reasoningMode || userAi?.reasoningMode,
    reasoningReasons: effortRes.reasons,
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
    // Health Canada SaMD guardrail: pure documentation-only output — strip any LLM-emitted triage or planRapide.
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

    const reportedSet = new Set(fallback.decisionRapide.reportedRedFlags.map((x) => fold(x)));
    const aiAttention = Array.isArray(aiReply.decisionRapide.attentionPoints)
      ? aiReply.decisionRapide.attentionPoints
          .map((x) => cleanUiText(String(x), 120))
          .filter((x) => x && !reportedSet.has(fold(x)))
          .slice(0, 3)
      : fallback.decisionRapide.attentionPoints;

    const normalizedDrafts = normalizeUnifiedAnalysisDrafts({
      aiReply,
      scrubbed,
      topic,
      aqppMatches: aqppCandidates,
      extra: {
        ...draftExtra,
        selectedPlan: [],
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

    const analyzeAllowlist = buildGroundingTraceAllowlist({
      mcpTrace: dkgContext?.mcpTrace ?? null,
      dkgPromptBlock: dkgContext?.promptBlock ?? null,
      catalogCandidates: candidateRefs,
      aqppCandidates,
      scrubbed,
      extra: draftExtra,
    });
    const validatedSoap = validateGroundedClinicalOutput(unifiedDrafts.soapDraft, analyzeAllowlist, {
      locale: scrubbed.locale,
      enforceEmergencyNotice: !routineNewFile,
    });

    return {
      ok: true,
      documentationOnly: true,
      source: aiRes.source,
      model: aiRes.model,
      aiMeta: aiRes.aiMeta,
      privacyNotice: AI_PRIVACY_NOTICE,
      patientSummary: routineNewFile
        ? (cleanUiText(String(aiReply.patientSummary || fallback.patientSummary), 1200) || fallback.patientSummary)
        : unifiedDrafts.patientSummary,
      patientSummaryRequiresPharmacistReview: true,
      soapDraft: validatedSoap.text,
      groundingValidation: {
        unverifiedCount: validatedSoap.unverifiedItems.length,
        unverifiedItems: validatedSoap.unverifiedItems,
        injectedSafetyNotices: validatedSoap.injectedSafetyNotices,
      },
      template: unifiedDrafts.template,
      actType: unifiedDrafts.actType,
      actLabel: unifiedDrafts.actLabel,
      followUpSuggestion: unifiedDrafts.followUpSuggestion,
      decisionRapide: routineNewFile
        ? { ...fallback.decisionRapide }
        : {
            documentationOnly: true,
            triage: null,
            triageLabel: '',
            reportedRedFlags: fallback.decisionRapide.reportedRedFlags,
            headline: cleanUiText(String(aiReply.decisionRapide.headline || fallback.decisionRapide.headline), 85),
            rationale: cleanUiText(String(aiReply.decisionRapide.rationale || fallback.decisionRapide.rationale), 160),
            attentionPoints: aiAttention,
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
      planRapide: [],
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
    };
  }

  const normalizedLocalDrafts = normalizeUnifiedAnalysisDrafts({
    aiReply: null,
    scrubbed,
    topic,
    aqppMatches: aqppCandidates,
    extra: {
      ...draftExtra,
      selectedPlan: [],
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
    documentationOnly: true,
    source: 'protocol-local',
    model: 'protocol-qc-v1',
    aiMeta: localAiMeta(effortRes, aiRes?.aiMeta),
    privacyNotice: AI_PRIVACY_NOTICE,
    ...fallback,
    decisionRapide: {
      ...fallback.decisionRapide,
      reportedRedFlags: (fallback.decisionRapide.reportedRedFlags ?? []).map((x) => cleanUiText(x, 180)).filter(Boolean),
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
  };
}
