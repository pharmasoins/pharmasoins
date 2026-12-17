// Clinical AI adapter for Pharmasoins — AWS Bedrock Canada (ca-central-1 / ca-west-1) primary
// with Google Cloud Vertex AI Montréal (northamerica-northeast1) automatic Canadian fallback.
// Server-side, stateless, zero-PHI metadata, zero-training, and zero out-of-Canada fallback.
// Runs identically in Node.js, Cloudflare Workers, and Cloudflare Pages Functions
// (Web Crypto + fetch only, no npm dependencies).

import {
  BEDROCK_REGION,
  BEDROCK_HOST,
  BEDROCK_DEFAULT_MODEL,
  BEDROCK_MONTREAL_DEFAULT_MODEL,
  BEDROCK_NOVA_LITE_MAX_TOKENS,
  ALLOWED_BEDROCK_CANADA_MODELS,
  ALLOWED_BEDROCK_MONTREAL_MODELS,
  isBedrockStrictMontreal,
  invokeBedrockCanada,
} from './bedrock-canada-provider.mjs';
import {
  VERTEX_REGION,
  VERTEX_HOST,
  VERTEX_DEFAULT_MODEL,
  ALLOWED_VERTEX_MONTREAL_MODELS,
  ALLOWED_THINKING_LEVELS,
  invokeVertexMontreal,
} from './vertex-montreal-provider.mjs';

export {
  BEDROCK_REGION,
  BEDROCK_HOST,
  BEDROCK_DEFAULT_MODEL,
  BEDROCK_MONTREAL_DEFAULT_MODEL,
  BEDROCK_NOVA_LITE_MAX_TOKENS,
  ALLOWED_BEDROCK_CANADA_MODELS,
  ALLOWED_BEDROCK_MONTREAL_MODELS,
  isBedrockStrictMontreal,
  VERTEX_REGION,
  VERTEX_HOST,
  VERTEX_DEFAULT_MODEL,
  ALLOWED_VERTEX_MONTREAL_MODELS,
  ALLOWED_THINKING_LEVELS,
};

export const AI_DEFAULT_PROVIDER = 'bedrock-canada';
export const AI_FALLBACK_PROVIDER = 'vertex-montreal';

const BEDROCK_PROVIDER_LABEL = 'AWS Bedrock — Canada (Montréal / Calgary)';
const BEDROCK_PRIVACY_SUMMARY_FR = 'Canada (ca-central-1 Montréal / ca-west-1 Calgary) · ZDR (mode=none) · BAA HIPAA · Aucun entraînement';
const BEDROCK_MONTREAL_PROVIDER_LABEL = 'AWS Bedrock — Montréal uniquement (ca-central-1)';
const BEDROCK_MONTREAL_PRIVACY_SUMMARY_FR = 'Montréal, QC uniquement (ca-central-1, sans routage Calgary) · ZDR (mode=none) · BAA HIPAA · Aucun entraînement';

const VERTEX_PROVIDER_LABEL = 'Google Cloud Vertex AI — Montréal';
const VERTEX_PRIVACY_SUMMARY_FR = 'Montréal, QC (Canada) · Sans état · Aucun entraînement';

const BEDROCK_MODEL_LABELS = Object.freeze({
  'ca.amazon.nova-lite-v1:0': 'Amazon Nova Lite (Bedrock · Canada)',
  'ca.anthropic.claude-haiku-5-5': 'Claude Haiku 5.5 (Bedrock · Canada)',
  'ca.anthropic.claude-sonnet-5-5': 'Claude Sonnet 5.5 (Bedrock · Canada)',
  'amazon.nova-lite-v1:0': 'Amazon Nova Lite (Bedrock · Montréal ca-central-1)',
  'anthropic.claude-haiku-5-5': 'Claude Haiku 5.5 (Bedrock · Montréal ca-central-1)',
  'anthropic.claude-haiku-5-5-v1:0': 'Claude Haiku 5.5 (Bedrock · Montréal ca-central-1)',
  'anthropic.claude-sonnet-5-5': 'Claude Sonnet 5.5 (Bedrock · Montréal ca-central-1)',
  'anthropic.claude-sonnet-5-5-v1:0': 'Claude Sonnet 5.5 (Bedrock · Montréal ca-central-1)',
});

const VERTEX_MODEL_LABELS = Object.freeze({
  'gemini-3.8-flash': 'Gemini 3.8 Flash (Vertex · Montréal)',
  'gemini-3.5-flash': 'Gemini 3.5 Flash (Vertex · Montréal)',
});

export const AI_PROVIDERS = Object.freeze({
  'bedrock-canada': Object.freeze({
    id: 'bedrock-canada',
    label: BEDROCK_PROVIDER_LABEL,
    defaultModel: BEDROCK_DEFAULT_MODEL,
    region: BEDROCK_REGION,
    host: BEDROCK_HOST,
    serverSide: true,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    supportsVision: true,
    privacySummaryFr: BEDROCK_PRIVACY_SUMMARY_FR,
    curatedModels: Object.freeze(
      [...ALLOWED_BEDROCK_CANADA_MODELS].map((id) => Object.freeze({
        id,
        label: BEDROCK_MODEL_LABELS[id] || id,
      })),
    ),
  }),
  'vertex-montreal': Object.freeze({
    id: 'vertex-montreal',
    label: VERTEX_PROVIDER_LABEL,
    defaultModel: VERTEX_DEFAULT_MODEL,
    region: VERTEX_REGION,
    host: VERTEX_HOST,
    serverSide: true,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    supportsVision: true,
    privacySummaryFr: VERTEX_PRIVACY_SUMMARY_FR,
    curatedModels: Object.freeze(
      [...ALLOWED_VERTEX_MONTREAL_MODELS].map((id) => Object.freeze({
        id,
        label: VERTEX_MODEL_LABELS[id] || id,
      })),
    ),
  }),
  'self-hosted-openai': Object.freeze({
    id: 'self-hosted-openai',
    label: 'Serveur auto-hébergé (compatible OpenAI)',
    defaultModel: 'gpt-oss-20b',
    // Self-hosted inference runs strictly browser-direct: the browser calls the pharmacy's own
    // endpoint, so the deployment server never holds or forwards those credentials.
    serverSide: false,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    supportsVision: false,
    privacySummaryFr: 'Infrastructure de l’opérateur · Aucun envoi à un tiers',
    curatedModels: Object.freeze([
      Object.freeze({ id: 'gpt-oss-20b', label: 'GPT-OSS 20B (auto-hébergé)' }),
      Object.freeze({ id: 'gpt-oss-120b', label: 'GPT-OSS 120B (auto-hébergé)' }),
    ]),
  }),
});

const USER_REASONING_MODES = new Set(['auto', 'low', 'high']);
const FAST_TASKS = new Set(['questions', 'translate', 'tech-guidance', 'ingest-data', 'followup', 'documentation']);
const COMPLEX_TASKS = new Set(['analyze', 'evaluation', 'intervention']);

const LOCAL_SOURCE = 'protocol-local';
const LOCAL_MODEL = 'protocol-qc-v1';
const AI_CANADA_UNAVAILABLE = 'AI_CANADA_UNAVAILABLE';
const VERTEX_UNAVAILABLE = 'VERTEX_MONTREAL_UNAVAILABLE';
const BEDROCK_UNAVAILABLE = 'BEDROCK_CANADA_UNAVAILABLE';

/** Kept for API compatibility: no legacy third-party provider pool exists. */
export function resetPoolState() {
  // Canadian cloud routing uses deterministic primary + fallback without mutable pools.
}

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function fold(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function modelDisplayLabel(providerId, modelId) {
  const cleanId = String(modelId ?? '').trim();
  const provider = AI_PROVIDERS[providerId];
  const hit = provider?.curatedModels?.find((m) => m.id === cleanId);
  if (hit) return hit.label;
  if (BEDROCK_MODEL_LABELS[cleanId]) return BEDROCK_MODEL_LABELS[cleanId];
  if (VERTEX_MODEL_LABELS[cleanId]) return VERTEX_MODEL_LABELS[cleanId];
  if (cleanId) return cleanId;
  return provider?.label || 'Protocole local';
}

function splitMedItems(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item?.name ?? item?.label ?? item ?? '').trim()).filter(Boolean);
  }
  return String(raw ?? '')
    .split(/[,;\n•]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && !/^(aucun[e]?|none|non|n\/a|ras|rien)$/i.test(s));
}

function numericLabValue(val) {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(String(val).replace(',', '.').trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse a coarse age band such as "0-4 ans", "5-9 ans", "75-79 ans", "80-84 ans", "85+ ans".
 * Returns { lo, hi } bounds (hi = Infinity for open-ended bands) or null.
 */
function parseAgeBand(raw) {
  const text = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!text) return null;
  const range = /^(\d{1,3})\s*(?:-|–|—|à|a|to)\s*(\d{1,3})\b/.exec(text);
  if (range) {
    const lo = Number(range[1]);
    const hi = Number(range[2]);
    if (Number.isFinite(lo) && Number.isFinite(hi)) return { lo, hi };
  }
  const openEnded = /^(\d{1,3})\s*\+/.exec(text);
  if (openEnded) {
    const lo = Number(openEnded[1]);
    if (Number.isFinite(lo)) return { lo, hi: Number.POSITIVE_INFINITY };
  }
  const single = /^(\d{1,3})\s*(?:ans?|years?|yrs?)?$/.exec(text);
  if (single) {
    const lo = Number(single[1]);
    if (Number.isFinite(lo)) return { lo, hi: lo };
  }
  return null;
}

/**
 * Adaptive reasoning effort: defaults to `'low'` for fast intake forms, single lookups,
 * tech triage, translation, and routine cases; escalates to `'high'` only when clinical
 * complexity or pharmacist preference warrants deeper reasoning.
 */
export function computeClinicalReasoningEffort({
  task = 'analyze',
  scrubbed = {},
  signals = {},
  extra = {},
  aqppCandidates = [],
  userPreference = 'auto',
  isIncremental = false,
  deltaText = '',
} = {}) {
  const safeTask = String(task ?? 'analyze').trim().toLowerCase();
  const pref = USER_REASONING_MODES.has(String(userPreference ?? '').trim().toLowerCase())
    ? String(userPreference).trim().toLowerCase()
    : 'auto';

  if (FAST_TASKS.has(safeTask)) {
    return { effort: 'low', reasons: [] };
  }
  if (!COMPLEX_TASKS.has(safeTask)) {
    return { effort: 'low', reasons: [] };
  }
  if (pref === 'low') {
    return { effort: 'low', reasons: ['Préférence pharmacien : rapide'] };
  }
  if (pref === 'high') {
    return { effort: 'high', reasons: ['Préférence pharmacien : approfondi'] };
  }

  const reasons = [];
  const pushReason = (label) => {
    if (label && !reasons.includes(label)) reasons.push(label);
  };

  const detectDeltaComplexity = (rawDelta) => {
    const deltaFold = fold(rawDelta);
    if (!deltaFold) return;
    if (/\b(insuffisance renale|\birc\b|\bckd\b|dialyse|cirrhose|insuffisance hepatique|insuffisance cardiaque|nephropathie|renal impairment|kidney disease|heart failure|hepatic impairment)\b/.test(deltaFold)) {
      pushReason('Atteinte d’organe documentée (rénale, hépatique ou cardiaque)');
    }
    const gfrMatch = /\b(?:dfge|egfr|clcr|crcl)\b[^0-9]{0,12}(\d+(?:[.,]\d+)?)/i.exec(deltaFold);
    if (gfrMatch) {
      const gfrNum = Number(gfrMatch[1].replace(',', '.'));
      if (Number.isFinite(gfrNum) && gfrNum > 0 && gfrNum < 60) {
        pushReason('DFGe/ClCr diminué (< 60)');
      }
    }
    const inrMatch = /\b(?:inr|rin)\b[^0-9]{0,10}(\d+(?:[.,]\d+)?)/i.exec(deltaFold);
    if (inrMatch) {
      const inrNum = Number(inrMatch[1].replace(',', '.'));
      if (Number.isFinite(inrNum) && inrNum > 3.5) {
        pushReason('RIN / INR élevé (> 3,5)');
      }
    }
    if (/\b(warfarine|warfarin|coumadin|apixaban|eliquis|rivaroxaban|xarelto|dabigatran|pradaxa|edoxaban|lixiana|lithium|digoxine|digoxin|methotrexate|amiodarone|insuline|insulin|tacrolimus|cyclosporine|carbamazepine|phenytoine|phenytoin)\b/.test(deltaFold)) {
      pushReason('Médicament à marge thérapeutique étroite / haut risque');
    }
    if (/\b(grossesse|enceinte|pregnant|allaitement|breastfeeding)\b/.test(deltaFold)) {
      pushReason('Grossesse ou allaitement');
    }
    const allergyBlob = fold([scrubbed?.allergies, scrubbed?.intolerances].filter(Boolean).join(' '));
    if (
      /\b(penicilline|penicillin|amoxicill|cephalospor|sulfamid|sulfa|\bains\b|nsaid)\b/.test(allergyBlob)
      && /\b(fievre|infection|antibio|strep|pharyng|cystit|urinaire|otite|sinus|impetigo|douleur)\b/.test(deltaFold)
    ) {
      pushReason('Allergie médicamenteuse majeure en contexte infectieux/analgésique');
    }
  };

  if (safeTask === 'intervention' && extra?.hasExistingDraft) {
    detectDeltaComplexity(deltaText);
    if ((signals?.newRedFlagsCount ?? 0) > 0) pushReason('Nouveaux signaux d’alarme présents');
    if (reasons.length > 0) return { effort: 'high', reasons };
    return { effort: 'low', reasons: ['Rédaction/affinage sur base clinique existante'] };
  }

  if (isIncremental) {
    detectDeltaComplexity(deltaText);
    if ((signals?.newRedFlagsCount ?? signals?.redFlagsPresent?.length ?? 0) > 0 && fold(deltaText).length > 0) {
      if (/\b(dyspnee|essoufflement|douleur thoracique|syncope|confusion|fievre|oedeme|anaphylaxie|saignement|hematurie|vision)\b/.test(fold(deltaText))) {
        pushReason('Signaux d’alarme présents');
      }
    }
    if (reasons.length > 0) return { effort: 'high', reasons };
    return { effort: 'low', reasons: ['Mise à jour ciblée avec contexte existant'] };
  }

  // 1. Vulnerable populations (numeric ageYears and 5-year age bands)
  const rawAge = extra?.metrics?.ageYears ?? scrubbed?.ageYears;
  const age = rawAge !== null && rawAge !== undefined && rawAge !== '' && Number.isFinite(Number(rawAge))
    ? Number(rawAge)
    : null;
  if (age !== null && age < 12) pushReason('Âge pédiatrique (< 12 ans)');
  else if (age !== null && age >= 75) pushReason('Âge ≥ 75 ans');
  else if (age === null) {
    const ageBand = parseAgeBand(scrubbed?.ageBand ?? extra?.metrics?.ageBand)
      || parseAgeBand(scrubbed?.ageGroup ?? extra?.metrics?.ageGroup);
    if (ageBand && ageBand.hi < 12) pushReason('Âge pédiatrique (< 12 ans)');
    else if (ageBand && ageBand.lo >= 75) pushReason('Âge ≥ 75 ans');
  }
  if (fold(scrubbed?.pregnant) === 'yes' || fold(scrubbed?.pregnant) === 'oui') pushReason('Grossesse');
  if (fold(scrubbed?.breastfeeding) === 'yes' || fold(scrubbed?.breastfeeding) === 'oui') pushReason('Allaitement');

  // 2. Organ impairment (metrics, labs, or documented clinical conditions)
  const metrics = isObj(extra?.metrics) ? extra.metrics : {};
  const egfrVal = metrics.egfr ?? metrics.egfrCkdEpi?.value ?? metrics.dfge?.value ?? null;
  const crclVal = metrics.crcl ?? metrics.clcr?.value ?? metrics.clcrAdjusted?.value ?? null;
  if ((egfrVal !== null && Number(egfrVal) > 0 && Number(egfrVal) < 60)
    || (crclVal !== null && Number(crclVal) > 0 && Number(crclVal) < 60)) {
    pushReason('Fonction rénale diminuée (DFGe/ClCr < 60)');
  }

  const labs = Array.isArray(scrubbed?.labs) ? scrubbed.labs : [];
  for (const lab of labs) {
    const name = fold(lab?.name || lab?.analyte || lab?.key || '');
    const val = numericLabValue(lab?.value);
    if (!name || val === null) continue;
    if (/creatinin/.test(name) && val > 130) pushReason('Créatinine élevée (> 130 µmol/L)');
    if (/(?:dfge|egfr|\bgfr\b)/.test(name) && val > 0 && val < 60) pushReason('DFGe diminué (< 60)');
    if (/(?:potassium|\bk\+)/.test(name) && (val < 3.5 || val > 5.2)) pushReason('Dyskalémie (K+ hors cible)');
    if (/(?:\binr\b|\brin\b)/.test(name) && val > 3.5) pushReason('RIN / INR élevé (> 3,5)');
    if (/(?:\balt\b|\bast\b|alat|asat)/.test(name) && val > 120) pushReason('Transaminases élevées (ALT/AST)');
  }

  const condList = [
    ...(Array.isArray(scrubbed?.conditions) ? scrubbed.conditions : []),
    ...splitMedItems(extra?.conditionsText),
  ];
  const textBlob = fold([
    scrubbed?.motif,
    scrubbed?.pharmacistClarification,
    extra?.conditionsText,
    extra?.evalNotes,
    extra?.interventionNotes,
    extra?.medsText,
    scrubbed?.tried,
    scrubbed?.medsChanged,
    ...condList,
  ].filter(Boolean).join(' '));

  if (/\b(insuffisance renale|\birc\b|\bckd\b|dialyse|cirrhose|insuffisance hepatique|insuffisance cardiaque|nephropathie|renal impairment|kidney disease|heart failure|hepatic impairment)\b/.test(textBlob)) {
    pushReason('Atteinte d’organe documentée (rénale, hépatique ou cardiaque)');
  }

  // 3. Polypharmacy & high-risk therapies
  const medItems = [...new Set([
    ...splitMedItems(extra?.medsText),
    ...splitMedItems(scrubbed?.extractedMeds),
    ...splitMedItems(scrubbed?.medications),
  ].map((s) => s.toLowerCase()))];
  if (medItems.length >= 5) pushReason('Polymédication (≥ 5 médicaments)');

  const uniqueConds = [...new Set(condList.map((c) => fold(c)).filter((c) => c.length >= 2))];
  if (uniqueConds.length >= 3) pushReason('Multimorbidité (≥ 3 conditions chroniques)');

  if (/\b(warfarine|warfarin|coumadin|apixaban|eliquis|rivaroxaban|xarelto|dabigatran|pradaxa|edoxaban|lixiana|lithium|digoxine|digoxin|methotrexate|amiodarone|insuline|insulin|tacrolimus|cyclosporine|carbamazepine|phenytoine|phenytoin)\b/.test(textBlob)) {
    pushReason('Médicament à marge thérapeutique étroite / haut risque');
  }

  // 4. Red flags, severe infection/allergy conflict, or genuinely overlapping clinical guidelines
  if ((signals?.redFlagsPresent?.length ?? 0) > 0) {
    pushReason('Signaux d’alarme présents');
  }

  const NON_SPECIFIC_AQPP_RE = /^(?:10|41|regle\s*(?:10|41)|opinion|consultation)$/i;
  const actionableCats = new Set(
    (Array.isArray(aqppCandidates) ? aqppCandidates : [])
      .filter((r) => r?.defaultStatus === 'potentially-claimable')
      .filter((r) => {
        const codeOrRule = fold(r?.code || r?.rule || '');
        const cat = fold(r?.category || '');
        return !NON_SPECIFIC_AQPP_RE.test(codeOrRule) && !NON_SPECIFIC_AQPP_RE.test(cat);
      })
      .map((r) => r?.category || r?.rule)
      .filter(Boolean),
  );
  if (actionableCats.size >= 2) {
    pushReason('Multiples cadres cliniques à concilier');
  }

  const allergyBlob = fold([scrubbed?.allergies, scrubbed?.intolerances].filter(Boolean).join(' '));
  if (
    /\b(penicilline|penicillin|amoxicill|cephalospor|sulfamid|sulfa|\bains\b|nsaid)\b/.test(allergyBlob)
    && /\b(fievre|infection|antibio|strep|pharyng|cystit|urinaire|otite|sinus|impetigo|douleur)\b/.test(textBlob)
  ) {
    pushReason('Allergie médicamenteuse majeure en contexte infectieux/analgésique');
  }

  return {
    effort: reasons.length > 0 ? 'high' : 'low',
    reasons,
  };
}

function stripJsonFences(text) {
  const raw = String(text ?? '').trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
  return match ? match[1].trim() : raw;
}

function parseJsonObject(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const cleaned = stripJsonFences(text);
  try {
    const parsed = JSON.parse(cleaned);
    return isObj(parsed) ? parsed : null;
  } catch {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        const sliced = JSON.parse(cleaned.slice(first, last + 1));
        return isObj(sliced) ? sliced : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function readBedrockEnv(env) {
  const accessKeyId = typeof env?.AWS_ACCESS_KEY_ID === 'string' ? env.AWS_ACCESS_KEY_ID.trim() : '';
  const secretAccessKey = typeof env?.AWS_SECRET_ACCESS_KEY === 'string' ? env.AWS_SECRET_ACCESS_KEY.trim() : '';
  const requestedRegion = typeof env?.BEDROCK_REGION === 'string' ? env.BEDROCK_REGION.trim() : '';
  const configuredModel = typeof env?.BEDROCK_MODEL_ID === 'string' ? env.BEDROCK_MODEL_ID.trim() : '';
  const strictMontreal = isBedrockStrictMontreal(env);
  const model = configuredModel || (strictMontreal ? BEDROCK_MONTREAL_DEFAULT_MODEL : BEDROCK_DEFAULT_MODEL);
  const regionMismatch = Boolean(requestedRegion) && requestedRegion !== BEDROCK_REGION;
  const modelAllowed = strictMontreal
    ? ALLOWED_BEDROCK_MONTREAL_MODELS.has(model)
    : ALLOWED_BEDROCK_CANADA_MODELS.has(model);
  return {
    accessKeyId,
    secretAccessKey,
    requestedRegion,
    strictMontreal,
    model,
    modelAllowed,
    regionMismatch,
    configured: Boolean(accessKeyId && secretAccessKey) && !regionMismatch,
  };
}

function readVertexEnv(env) {
  const projectId = typeof env?.VERTEX_PROJECT_ID === 'string' ? env.VERTEX_PROJECT_ID.trim() : '';
  const clientEmail = typeof env?.GCP_CLIENT_EMAIL === 'string' ? env.GCP_CLIENT_EMAIL.trim() : '';
  const privateKey = typeof env?.GCP_PRIVATE_KEY === 'string' ? env.GCP_PRIVATE_KEY.trim() : '';
  const requestedRegion = typeof env?.VERTEX_REGION === 'string' ? env.VERTEX_REGION.trim() : '';
  const configuredModel = typeof env?.VERTEX_MODEL_ID === 'string' ? env.VERTEX_MODEL_ID.trim() : '';
  const model = configuredModel || VERTEX_DEFAULT_MODEL;
  const regionMismatch = Boolean(requestedRegion) && requestedRegion !== VERTEX_REGION;
  return {
    projectId,
    clientEmail,
    privateKey,
    requestedRegion,
    model,
    modelAllowed: ALLOWED_VERTEX_MONTREAL_MODELS.has(model),
    regionMismatch,
    configured: Boolean(projectId && clientEmail && privateKey) && !regionMismatch,
  };
}

function resolveRoutingEnv(env) {
  const rawPrimary = typeof env?.AI_DEFAULT_PROVIDER === 'string' ? env.AI_DEFAULT_PROVIDER.trim() : '';
  const primaryProvider = rawPrimary === 'vertex-montreal' ? 'vertex-montreal' : AI_DEFAULT_PROVIDER;
  const rawFallback = typeof env?.AI_FALLBACK_PROVIDER === 'string' ? env.AI_FALLBACK_PROVIDER.trim().toLowerCase() : '';
  let fallbackProvider;
  if (rawFallback === 'none') fallbackProvider = 'none';
  else if (rawFallback === 'vertex-montreal') fallbackProvider = 'vertex-montreal';
  else if (rawFallback === 'bedrock-canada') fallbackProvider = 'bedrock-canada';
  else fallbackProvider = primaryProvider === 'bedrock-canada' ? AI_FALLBACK_PROVIDER : 'none';
  return { primaryProvider, fallbackProvider };
}

function buildProviderAiMeta({
  provider,
  model,
  region,
  primaryProvider,
  strictMontreal = false,
  fallbackUsed = false,
  fallbackReason = null,
  reasoningEffort,
  reasoningReasons,
  thinkingLevel,
}) {
  const isBedrock = provider === 'bedrock-canada';
  const bedrockLabel = strictMontreal ? BEDROCK_MONTREAL_PROVIDER_LABEL : BEDROCK_PROVIDER_LABEL;
  const bedrockPrivacy = strictMontreal ? BEDROCK_MONTREAL_PRIVACY_SUMMARY_FR : BEDROCK_PRIVACY_SUMMARY_FR;
  return {
    provider,
    providerLabel: isBedrock ? bedrockLabel : VERTEX_PROVIDER_LABEL,
    model,
    modelDisplay: modelDisplayLabel(provider, model),
    region,
    providerUsed: provider,
    modelUsed: model,
    regionUsed: region,
    ...(isBedrock ? { strictMontreal: Boolean(strictMontreal) } : {}),
    ...(primaryProvider ? { primaryProvider } : {}),
    fallbackUsed,
    fallbackReason: fallbackReason ?? null,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    reasoningEffort,
    reasoningReasons: Array.isArray(reasoningReasons) ? reasoningReasons.slice(0, 6) : [],
    privacySummaryFr: isBedrock ? bedrockPrivacy : VERTEX_PRIVACY_SUMMARY_FR,
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}

function lastFailureCodeFor(status, error) {
  if (error === 'BEDROCK_REGION_MISMATCH' || error === 'VERTEX_REGION_MISMATCH') return 'region-mismatch';
  if (error === 'BEDROCK_MODEL_INVALID' || error === 'VERTEX_MODEL_INVALID') return 'model-invalid';
  if (error === 'BEDROCK_THINKING_LEVEL_INVALID' || error === 'VERTEX_THINKING_LEVEL_INVALID') return 'thinking-level-invalid';
  if (error === 'BEDROCK_VALIDATION_ERROR') return 'validation-error';
  if (status === 429) return 'rate-limit';
  if (status === 401 || status === 403 || error === 'BEDROCK_ACCESS_DENIED') return 'auth';
  if (status === 504) return 'timeout';
  if (status >= 500) return 'provider-error';
  return 'provider-error';
}

function isBedrockFallbackEligible(result) {
  if (!result) return true;
  if (
    result.error === 'BEDROCK_REGION_MISMATCH'
    || result.error === 'BEDROCK_MODEL_INVALID'
    || result.error === 'BEDROCK_THINKING_LEVEL_INVALID'
    || result.error === 'BEDROCK_VALIDATION_ERROR'
    || result.error === 'BEDROCK_REQUEST_REJECTED'
    || Number(result.status) === 400
  ) {
    return false;
  }
  const status = Number(result.status);
  return status === 403
    || status === 429
    || status >= 500
    || status === 0
    || !result.configured;
}

function isVertexFallbackEligible(result) {
  if (!result) return true;
  if (
    result.error === 'VERTEX_REGION_MISMATCH'
    || result.error === 'VERTEX_MODEL_INVALID'
    || result.error === 'VERTEX_THINKING_LEVEL_INVALID'
    || Number(result.status) === 400
  ) {
    return false;
  }
  const status = Number(result.status);
  return status === 403
    || status === 429
    || status >= 500
    || status === 0
    || !result.configured;
}

function fallbackReasonFromBedrockResult(result, configured) {
  if (!configured) return 'missing-aws-credentials';
  if (!result) return 'bedrock-unavailable';
  const status = Number(result.status) || 0;
  if (status === 403 || result.error === 'BEDROCK_ACCESS_DENIED') return 'bedrock-403';
  if (status === 429) return 'bedrock-429';
  if (status === 504) return 'bedrock-timeout';
  if (result.error === 'BEDROCK_BAD_RESPONSE') return 'bedrock-bad-response';
  if (status === 502) return 'bedrock-network-error';
  if (status >= 500) return `bedrock-${status}`;
  return 'bedrock-unavailable';
}

function fallbackReasonFromVertexResult(result, configured) {
  if (!configured) return 'missing-gcp-credentials';
  if (!result) return 'vertex-unavailable';
  const status = Number(result.status) || 0;
  if (status === 403) return 'vertex-403';
  if (status === 429) return 'vertex-429';
  if (status === 504) return 'vertex-timeout';
  if (result.error === 'VERTEX_MONTREAL_BAD_RESPONSE') return 'vertex-bad-response';
  if (status === 502) return 'vertex-network-error';
  if (status >= 500) return `vertex-${status}`;
  return 'vertex-unavailable';
}

function nonRetryableFailureOutcome({ provider, region, status, error }) {
  return {
    data: null,
    source: LOCAL_SOURCE,
    model: LOCAL_MODEL,
    aiMeta: {
      provider,
      region,
      lastFailureCode: lastFailureCodeFor(status, error),
      aiUnavailable: false,
      ...(provider === 'vertex-montreal' ? { vertexUnavailable: false } : {}),
    },
  };
}

function outageFailureOutcome({
  provider,
  region,
  status,
  error,
  fallbackAttempted,
  fallbackReason,
  vertexFailed = false,
}) {
  const normalizedStatus = Number(status) === 429 ? 429 : 503;
  return {
    data: null,
    source: LOCAL_SOURCE,
    model: LOCAL_MODEL,
    aiUnavailable: {
      error: AI_CANADA_UNAVAILABLE,
      provider,
      region,
      retryable: true,
      status: normalizedStatus,
      fallbackAttempted: Boolean(fallbackAttempted),
      fallbackReason: fallbackReason ?? null,
    },
    ...(vertexFailed
      ? {
          vertexUnavailable: {
            error: VERTEX_UNAVAILABLE,
            region: VERTEX_REGION,
            retryable: true,
            status: normalizedStatus,
          },
        }
      : {}),
    aiMeta: {
      provider,
      region,
      lastFailureCode: lastFailureCodeFor(Number(status) || 503, error),
      aiUnavailable: true,
      ...(vertexFailed ? { vertexUnavailable: true } : {}),
      fallbackAttempted: Boolean(fallbackAttempted),
      fallbackReason: fallbackReason ?? null,
    },
  };
}

/**
 * Invoke the server-side Canadian clinical AI gateway:
 * AWS Bedrock Canada (ca-central-1) primary, with automatic fallback to
 * Google Cloud Vertex AI Montréal (northamerica-northeast1) on outage/403/429/timeout.
 * Never throws and never returns an out-of-Canada fallback:
 * when unconfigured or failing, `data` is null and callers use local protocols.
 */
export async function invokeClinicalAi({
  env = null,
  task = 'analyze',
  messages = [],
  reasoningEffort = 'low',
  reasoningReasons = [],
  thinkingLevel = null,
  disableThinking = false,
  maxTokens = 4000,
  timeoutMs = null,
  fetchImpl = fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
  }

  const effort = reasoningEffort === 'high' ? 'high' : 'low';
  const safeTask = String(task ?? 'analyze').trim().toLowerCase();
  const explicitThinkingLevel = thinkingLevel !== null
    && thinkingLevel !== undefined
    && String(thinkingLevel).trim() !== '';

  let resolvedThinkingLevel;
  if (explicitThinkingLevel) {
    // Preserve the caller value verbatim (uppercased): invalid levels fail closed downstream.
    resolvedThinkingLevel = String(thinkingLevel).trim().toUpperCase();
  } else if (disableThinking === true || FAST_TASKS.has(safeTask)) {
    resolvedThinkingLevel = 'LOW';
  } else if (
    safeTask === 'analyze'
    || safeTask === 'evaluation'
    || safeTask === 'intervention'
    || safeTask === 'documentation'
    || effort === 'high'
  ) {
    resolvedThinkingLevel = 'HIGH';
  } else {
    resolvedThinkingLevel = 'MEDIUM';
  }

  const budget = Math.max(
    50,
    Number(timeoutMs) || (resolvedThinkingLevel === 'HIGH' ? 55_000 : 35_000),
  );
  const requestedMaxTokens = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Number(maxTokens) : 4000;
  let maxOutputTokens;
  if (resolvedThinkingLevel === 'HIGH') maxOutputTokens = Math.max(requestedMaxTokens, 8192);
  else if (resolvedThinkingLevel === 'MEDIUM') maxOutputTokens = Math.max(requestedMaxTokens, 4096);
  else maxOutputTokens = Math.max(requestedMaxTokens, 512);

  const temperature = resolvedThinkingLevel === 'LOW' ? 0.1 : 0.2;
  const { primaryProvider, fallbackProvider } = resolveRoutingEnv(env);
  const bedrockCfg = readBedrockEnv(env);
  const vertexCfg = readVertexEnv(env);

  const runBedrock = async () => {
    try {
      return await invokeBedrockCanada({
        env,
        modelId: null,
        messages,
        temperature,
        maxOutputTokens,
        thinkingLevel: resolvedThinkingLevel,
        timeoutMs: budget,
        fetchImpl,
      });
    } catch {
      return { configured: true, ok: false, status: 503, error: BEDROCK_UNAVAILABLE, retryable: true };
    }
  };

  const runVertex = async () => {
    try {
      return await invokeVertexMontreal({
        env,
        modelId: null,
        messages,
        temperature,
        maxOutputTokens,
        responseMimeType: 'application/json',
        thinkingLevel: resolvedThinkingLevel,
        timeoutMs: budget,
        fetchImpl,
      });
    } catch {
      return { configured: true, ok: false, status: 503, error: VERTEX_UNAVAILABLE, retryable: true };
    }
  };

  if (primaryProvider === 'vertex-montreal') {
    if (vertexCfg.regionMismatch) {
      return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
    }

    let vertexResult = null;
    let fallbackReason = null;

    if (vertexCfg.configured) {
      vertexResult = await runVertex();
      if (vertexResult?.ok) {
        const data = parseJsonObject(vertexResult.text);
        if (!data) {
          return nonRetryableFailureOutcome({
            provider: 'vertex-montreal',
            region: VERTEX_REGION,
            status: 200,
            error: 'invalid-json',
          });
        }
        const model = String(vertexResult.model || VERTEX_DEFAULT_MODEL);
        return {
          data,
          source: 'vertex-montreal',
          model,
          region: VERTEX_REGION,
          tokenUsage: vertexResult.tokenUsage ?? null,
          aiMeta: buildProviderAiMeta({
            provider: 'vertex-montreal',
            model,
            region: VERTEX_REGION,
            primaryProvider,
            fallbackUsed: false,
            fallbackReason: null,
            reasoningEffort: effort,
            reasoningReasons,
            thinkingLevel: resolvedThinkingLevel,
          }),
        };
      }
      if (vertexResult?.error === 'VERTEX_REGION_MISMATCH') {
        return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
      }
      if (!isVertexFallbackEligible(vertexResult)) {
        return nonRetryableFailureOutcome({
          provider: 'vertex-montreal',
          region: VERTEX_REGION,
          status: Number(vertexResult?.status) || 400,
          error: typeof vertexResult?.error === 'string' ? vertexResult.error : VERTEX_UNAVAILABLE,
        });
      }
      fallbackReason = fallbackReasonFromVertexResult(vertexResult, true);
    } else {
      fallbackReason = 'missing-gcp-credentials';
    }

    if (fallbackProvider === 'bedrock-canada' && bedrockCfg.configured) {
      const bedrockResult = await runBedrock();
      if (bedrockResult?.ok) {
        const data = parseJsonObject(bedrockResult.text);
        if (!data) {
          return nonRetryableFailureOutcome({
            provider: 'bedrock-canada',
            region: BEDROCK_REGION,
            status: 200,
            error: 'invalid-json',
          });
        }
        const model = String(bedrockResult.model || BEDROCK_DEFAULT_MODEL);
        return {
          data,
          source: 'bedrock-canada',
          model,
          region: BEDROCK_REGION,
          tokenUsage: bedrockResult.tokenUsage ?? null,
          aiMeta: buildProviderAiMeta({
            provider: 'bedrock-canada',
            model,
            region: BEDROCK_REGION,
            primaryProvider,
            strictMontreal: bedrockCfg.strictMontreal,
            fallbackUsed: true,
            fallbackReason,
            reasoningEffort: effort,
            reasoningReasons,
            thinkingLevel: resolvedThinkingLevel,
          }),
        };
      }
      if (!isBedrockFallbackEligible(bedrockResult)) {
        return nonRetryableFailureOutcome({
          provider: 'bedrock-canada',
          region: BEDROCK_REGION,
          status: Number(bedrockResult?.status) || 400,
          error: typeof bedrockResult?.error === 'string' ? bedrockResult.error : BEDROCK_UNAVAILABLE,
        });
      }
      return outageFailureOutcome({
        provider: 'bedrock-canada',
        region: BEDROCK_REGION,
        status: Number(bedrockResult?.status) || 503,
        error: typeof bedrockResult?.error === 'string' ? bedrockResult.error : BEDROCK_UNAVAILABLE,
        fallbackAttempted: vertexCfg.configured,
        fallbackReason,
        vertexFailed: vertexCfg.configured,
      });
    }

    if (vertexCfg.configured && vertexResult && !vertexResult.ok) {
      return outageFailureOutcome({
        provider: 'vertex-montreal',
        region: VERTEX_REGION,
        status: Number(vertexResult.status) || 503,
        error: typeof vertexResult.error === 'string' ? vertexResult.error : VERTEX_UNAVAILABLE,
        fallbackAttempted: false,
        fallbackReason,
        vertexFailed: true,
      });
    }

    return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
  }

  // Primary: AWS Bedrock Canada (ca-central-1)
  if (bedrockCfg.regionMismatch) {
    // Fail closed immediately on any region override with zero fallback and zero network calls.
    return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
  }

  let bedrockResult = null;
  let fallbackReason = null;

  if (bedrockCfg.configured) {
    bedrockResult = await runBedrock();
    if (bedrockResult?.ok) {
      const data = parseJsonObject(bedrockResult.text);
      if (!data) {
        return nonRetryableFailureOutcome({
          provider: 'bedrock-canada',
          region: BEDROCK_REGION,
          status: 200,
          error: 'invalid-json',
        });
      }
      const model = String(bedrockResult.model || BEDROCK_DEFAULT_MODEL);
      return {
        data,
        source: 'bedrock-canada',
        model,
        region: BEDROCK_REGION,
        tokenUsage: bedrockResult.tokenUsage ?? null,
        aiMeta: buildProviderAiMeta({
          provider: 'bedrock-canada',
          model,
          region: BEDROCK_REGION,
          primaryProvider,
          strictMontreal: bedrockCfg.strictMontreal,
          fallbackUsed: false,
          fallbackReason: null,
          reasoningEffort: effort,
          reasoningReasons,
          thinkingLevel: resolvedThinkingLevel,
        }),
      };
    }

    if (bedrockResult?.error === 'BEDROCK_REGION_MISMATCH') {
      return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
    }

    if (!isBedrockFallbackEligible(bedrockResult)) {
      return nonRetryableFailureOutcome({
        provider: 'bedrock-canada',
        region: BEDROCK_REGION,
        status: Number(bedrockResult?.status) || 400,
        error: typeof bedrockResult?.error === 'string' ? bedrockResult.error : BEDROCK_UNAVAILABLE,
      });
    }

    fallbackReason = fallbackReasonFromBedrockResult(bedrockResult, true);
  } else {
    fallbackReason = 'missing-aws-credentials';
  }

  // Automatic fallback: Google Cloud Vertex AI Montréal (northamerica-northeast1)
  if (fallbackProvider === 'vertex-montreal' && vertexCfg.configured) {
    const vertexResult = await runVertex();
    if (vertexResult?.ok) {
      const data = parseJsonObject(vertexResult.text);
      if (!data) {
        return nonRetryableFailureOutcome({
          provider: 'vertex-montreal',
          region: VERTEX_REGION,
          status: 200,
          error: 'invalid-json',
        });
      }
      const model = String(vertexResult.model || VERTEX_DEFAULT_MODEL);
      return {
        data,
        source: 'vertex-montreal',
        model,
        region: VERTEX_REGION,
        tokenUsage: vertexResult.tokenUsage ?? null,
        aiMeta: buildProviderAiMeta({
          provider: 'vertex-montreal',
          model,
          region: VERTEX_REGION,
          primaryProvider,
          fallbackUsed: true,
          fallbackReason,
          reasoningEffort: effort,
          reasoningReasons,
          thinkingLevel: resolvedThinkingLevel,
        }),
      };
    }

    if (!vertexResult?.configured || vertexResult?.error === 'VERTEX_REGION_MISMATCH') {
      if (bedrockCfg.configured && bedrockResult && !bedrockResult.ok) {
        return outageFailureOutcome({
          provider: 'bedrock-canada',
          region: BEDROCK_REGION,
          status: Number(bedrockResult.status) || 503,
          error: typeof bedrockResult.error === 'string' ? bedrockResult.error : BEDROCK_UNAVAILABLE,
          fallbackAttempted: false,
          fallbackReason,
          vertexFailed: false,
        });
      }
      return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
    }

    if (!isVertexFallbackEligible(vertexResult)) {
      return nonRetryableFailureOutcome({
        provider: 'vertex-montreal',
        region: VERTEX_REGION,
        status: Number(vertexResult.status) || 400,
        error: typeof vertexResult.error === 'string' ? vertexResult.error : VERTEX_UNAVAILABLE,
      });
    }

    return outageFailureOutcome({
      provider: 'vertex-montreal',
      region: VERTEX_REGION,
      status: Number(vertexResult.status) || 503,
      error: typeof vertexResult.error === 'string' ? vertexResult.error : VERTEX_UNAVAILABLE,
      fallbackAttempted: bedrockCfg.configured,
      fallbackReason,
      vertexFailed: true,
    });
  }

  if (bedrockCfg.configured && bedrockResult && !bedrockResult.ok) {
    return outageFailureOutcome({
      provider: 'bedrock-canada',
      region: BEDROCK_REGION,
      status: Number(bedrockResult.status) || 503,
      error: typeof bedrockResult.error === 'string' ? bedrockResult.error : BEDROCK_UNAVAILABLE,
      fallbackAttempted: false,
      fallbackReason,
      vertexFailed: false,
    });
  }

  return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
}

/**
 * Connectivity probe for the dashboard Settings -> IA panel.
 * Probes AWS Bedrock Canada first and falls back to Vertex AI Montréal when eligible;
 * never leaks credentials or clinical data.
 */
export async function testAiConnection({
  env = null,
  fetchImpl = fetch,
  timeoutMs = 12_000,
} = {}) {
  const { primaryProvider, fallbackProvider } = resolveRoutingEnv(env);
  const bedrockCfg = readBedrockEnv(env);
  const vertexCfg = readVertexEnv(env);

  const probeBedrock = async (fallbackUsed = false, fallbackReason = null) => {
    if (bedrockCfg.regionMismatch) {
      return {
        ok: false,
        code: 'region-mismatch',
        provider: 'bedrock-canada',
        region: BEDROCK_REGION,
        message: `BEDROCK_REGION doit être ${BEDROCK_REGION} (aucun repli hors Canada n’est permis).`,
      };
    }
    const started = Date.now();
    let result = null;
    try {
      result = await invokeBedrockCanada({
        env,
        messages: [
          { role: 'system', content: 'Return strict JSON only: {"ok":true}' },
          { role: 'user', content: '{"ping":true}' },
        ],
        temperature: 0.1,
        maxOutputTokens: 512,
        thinkingLevel: 'LOW',
        timeoutMs,
        fetchImpl,
      });
    } catch {
      return {
        ok: false,
        code: 'network-error',
        provider: 'bedrock-canada',
        region: BEDROCK_REGION,
        message: 'Connexion à AWS Bedrock Canada impossible.',
      };
    }
    const latencyMs = Math.max(1, Date.now() - started);
    if (!result?.ok) {
      const status = Number(result?.status) || 0;
      const error = typeof result?.error === 'string' ? result.error : BEDROCK_UNAVAILABLE;
      return {
        ok: false,
        code: lastFailureCodeFor(status, error),
        provider: 'bedrock-canada',
        model: result?.meta?.model || bedrockCfg.model || BEDROCK_DEFAULT_MODEL,
        region: BEDROCK_REGION,
        status,
        fallbackEligible: isBedrockFallbackEligible(result),
        rawResult: result,
        message: status === 401 || status === 403
          ? 'Identifiants AWS Bedrock refusés.'
          : status === 400
            ? 'Paramètre ou modèle AWS Bedrock invalide.'
            : `AWS Bedrock Canada indisponible (${status || 'réseau'}).`,
      };
    }
    const model = String(result.model || BEDROCK_DEFAULT_MODEL);
    return {
      ok: true,
      latencyMs,
      provider: 'bedrock-canada',
      region: BEDROCK_REGION,
      aiMeta: buildProviderAiMeta({
        provider: 'bedrock-canada',
        model,
        region: BEDROCK_REGION,
        primaryProvider,
        strictMontreal: bedrockCfg.strictMontreal,
        fallbackUsed,
        fallbackReason,
        reasoningEffort: 'low',
        reasoningReasons: [],
      }),
    };
  };

  const probeVertex = async (fallbackUsed = false, fallbackReason = null) => {
    if (vertexCfg.regionMismatch) {
      return {
        ok: false,
        code: 'region-mismatch',
        provider: 'vertex-montreal',
        region: VERTEX_REGION,
        message: `VERTEX_REGION doit être ${VERTEX_REGION} (aucun repli hors région n’est permis).`,
      };
    }
    const started = Date.now();
    let result = null;
    try {
      result = await invokeVertexMontreal({
        env,
        messages: [
          { role: 'system', content: 'Return strict JSON only: {"ok":true}' },
          { role: 'user', content: '{"ping":true}' },
        ],
        temperature: 0.1,
        maxOutputTokens: 512,
        responseMimeType: 'application/json',
        thinkingLevel: 'LOW',
        timeoutMs,
        fetchImpl,
      });
    } catch {
      return {
        ok: false,
        code: 'network-error',
        provider: 'vertex-montreal',
        region: VERTEX_REGION,
        message: 'Connexion à Vertex AI Montréal impossible.',
      };
    }
    const latencyMs = Math.max(1, Date.now() - started);
    if (!result?.ok) {
      const status = Number(result?.status) || 0;
      const error = typeof result?.error === 'string' ? result.error : VERTEX_UNAVAILABLE;
      return {
        ok: false,
        code: lastFailureCodeFor(status, error),
        provider: 'vertex-montreal',
        model: result?.meta?.model || result?.model || VERTEX_DEFAULT_MODEL,
        region: VERTEX_REGION,
        status,
        fallbackEligible: isVertexFallbackEligible(result),
        rawResult: result,
        message: status === 401 || status === 403
          ? 'Identifiants de service refusés par Google Cloud.'
          : `Vertex AI Montréal indisponible (${status || 'réseau'}).`,
      };
    }
    const model = String(result.model || VERTEX_DEFAULT_MODEL);
    return {
      ok: true,
      latencyMs,
      provider: 'vertex-montreal',
      region: VERTEX_REGION,
      aiMeta: buildProviderAiMeta({
        provider: 'vertex-montreal',
        model,
        region: VERTEX_REGION,
        primaryProvider,
        fallbackUsed,
        fallbackReason,
        reasoningEffort: 'low',
        reasoningReasons: [],
      }),
    };
  };

  const stripInternal = (res) => {
    if (!res || typeof res !== 'object') return res;
    const { fallbackEligible: _fe, rawResult: _rr, ...pub } = res;
    return pub;
  };

  if (primaryProvider === 'vertex-montreal') {
    if (vertexCfg.regionMismatch) return stripInternal(await probeVertex(false, null));
    if (vertexCfg.configured) {
      const first = await probeVertex(false, null);
      if (first.ok || !first.fallbackEligible) return stripInternal(first);
      if (fallbackProvider === 'bedrock-canada' && bedrockCfg.configured) {
        const fb = await probeBedrock(true, fallbackReasonFromVertexResult(first.rawResult, true));
        return stripInternal(fb);
      }
      return stripInternal(first);
    }
    if (fallbackProvider === 'bedrock-canada' && bedrockCfg.configured) {
      return stripInternal(await probeBedrock(true, 'missing-gcp-credentials'));
    }
    return {
      ok: false,
      code: 'not-configured',
      provider: 'vertex-montreal',
      region: VERTEX_REGION,
      message: 'Vertex AI Montréal n’est pas configuré côté serveur (VERTEX_PROJECT_ID / GCP_CLIENT_EMAIL / GCP_PRIVATE_KEY).',
    };
  }

  // Primary: bedrock-canada
  if (bedrockCfg.regionMismatch) {
    return {
      ok: false,
      code: 'region-mismatch',
      provider: 'bedrock-canada',
      region: BEDROCK_REGION,
      message: `BEDROCK_REGION doit être ${BEDROCK_REGION} (aucun repli hors Canada n’est permis).`,
    };
  }

  if (bedrockCfg.configured) {
    const first = await probeBedrock(false, null);
    if (first.ok || !first.fallbackEligible) return stripInternal(first);
    if (fallbackProvider === 'vertex-montreal') {
      if (vertexCfg.regionMismatch) return stripInternal(await probeVertex(false, null));
      if (vertexCfg.configured) {
        const fb = await probeVertex(true, fallbackReasonFromBedrockResult(first.rawResult, true));
        return stripInternal(fb);
      }
    }
    return stripInternal(first);
  }

  if (fallbackProvider === 'vertex-montreal') {
    if (vertexCfg.regionMismatch) {
      return {
        ok: false,
        code: 'region-mismatch',
        provider: 'vertex-montreal',
        region: VERTEX_REGION,
        message: `VERTEX_REGION doit être ${VERTEX_REGION} (aucun repli hors région n’est permis).`,
      };
    }
    if (vertexCfg.configured) {
      return stripInternal(await probeVertex(true, 'missing-aws-credentials'));
    }
  }

  return {
    ok: false,
    code: 'not-configured',
    provider: AI_DEFAULT_PROVIDER,
    region: BEDROCK_REGION,
    message: 'AWS Bedrock Canada et Vertex AI Montréal ne sont pas configurés côté serveur.',
  };
}

/**
 * Zero-secret status inventory for the dashboard Settings -> IA panel.
 */
export function getPublicAiStatus(env = null) {
  const { primaryProvider, fallbackProvider } = resolveRoutingEnv(env);
  const bedrockCfg = readBedrockEnv(env);
  const vertexCfg = readVertexEnv(env);
  const bedrockLabel = bedrockCfg.strictMontreal ? BEDROCK_MONTREAL_PROVIDER_LABEL : BEDROCK_PROVIDER_LABEL;
  const bedrockPrivacy = bedrockCfg.strictMontreal ? BEDROCK_MONTREAL_PRIVACY_SUMMARY_FR : BEDROCK_PRIVACY_SUMMARY_FR;

  const primaryIsVertex = primaryProvider === 'vertex-montreal';
  const primaryProviderLabel = primaryIsVertex ? VERTEX_PROVIDER_LABEL : bedrockLabel;
  const primaryModel = primaryIsVertex ? vertexCfg.model : bedrockCfg.model;
  const primaryRegion = primaryIsVertex ? VERTEX_REGION : BEDROCK_REGION;
  const primaryHost = primaryIsVertex ? VERTEX_HOST : BEDROCK_HOST;
  const primaryConfigured = primaryIsVertex ? vertexCfg.configured : bedrockCfg.configured;
  const primaryModelAllowed = primaryIsVertex ? vertexCfg.modelAllowed : bedrockCfg.modelAllowed;
  const primaryAllowedModels = primaryIsVertex
    ? [...ALLOWED_VERTEX_MONTREAL_MODELS]
    : [...(bedrockCfg.strictMontreal ? ALLOWED_BEDROCK_MONTREAL_MODELS : ALLOWED_BEDROCK_CANADA_MODELS)];

  const fallbackEnabled = fallbackProvider !== 'none';
  const fallbackIsBedrock = fallbackProvider === 'bedrock-canada';
  const fallbackProviderLabel = !fallbackEnabled
    ? null
    : (fallbackIsBedrock ? bedrockLabel : VERTEX_PROVIDER_LABEL);
  const fallbackModel = !fallbackEnabled
    ? null
    : (fallbackIsBedrock ? bedrockCfg.model : vertexCfg.model);
  const fallbackRegion = !fallbackEnabled
    ? null
    : (fallbackIsBedrock ? BEDROCK_REGION : VERTEX_REGION);
  const fallbackConfigured = !fallbackEnabled
    ? false
    : (fallbackIsBedrock ? bedrockCfg.configured : vertexCfg.configured);

  const useFallbackAsActive = !primaryConfigured && fallbackConfigured;
  const activeProvider = useFallbackAsActive ? fallbackProvider : primaryProvider;
  const activeProviderLabel = useFallbackAsActive ? fallbackProviderLabel : primaryProviderLabel;
  const activeModel = useFallbackAsActive ? fallbackModel : primaryModel;
  const activeModelDisplay = modelDisplayLabel(activeProvider, activeModel);
  const activeRegion = useFallbackAsActive ? fallbackRegion : primaryRegion;
  const activeIsMontrealOnly = activeProvider === 'vertex-montreal'
    || (activeProvider === 'bedrock-canada' && bedrockCfg.strictMontreal);
  const residency = activeIsMontrealOnly ? 'quebec-montreal' : 'canada-montreal-calgary';

  const dkgRagConfigured = Boolean(
    String(env?.PHARMASOINS_MCP_ORIGIN || env?.MCP_ORIGIN || env?.DKG_API_URL || '').trim(),
  );

  return {
    ok: true,
    defaultProvider: primaryProvider,
    defaultProviderLabel: primaryProviderLabel,
    defaultModel: primaryModel,
    defaultModelDisplay: modelDisplayLabel(primaryProvider, primaryModel),
    defaultConfigured: primaryConfigured || fallbackConfigured,
    region: primaryRegion,
    host: primaryHost,
    regionPinned: true,
    strictMontreal: bedrockCfg.strictMontreal,
    residency,
    modelAllowed: primaryModelAllowed,
    allowedModels: primaryAllowedModels,
    primaryProvider,
    primaryProviderLabel,
    primaryModel,
    primaryModelDisplay: modelDisplayLabel(primaryProvider, primaryModel),
    primaryRegion,
    primaryConfigured,
    fallbackProvider: fallbackEnabled ? fallbackProvider : 'none',
    fallbackProviderLabel,
    fallbackModel,
    fallbackModelDisplay: fallbackModel ? modelDisplayLabel(fallbackProvider, fallbackModel) : null,
    fallbackRegion,
    fallbackConfigured,
    fallbackEnabled,
    activeProvider,
    activeProviderLabel,
    activeModel,
    activeModelDisplay,
    activeRegion,
    dkgRagConfigured,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    privacySummaryFr: primaryIsVertex ? VERTEX_PRIVACY_SUMMARY_FR : bedrockPrivacy,
    providers: Object.values(AI_PROVIDERS).map((p) => ({
      id: p.id,
      label: p.label,
      defaultModel: p.defaultModel,
      region: p.region ?? null,
      serverSide: p.serverSide,
      stateless: p.stateless,
      noTraining: p.noTraining,
      zdrGuaranteed: p.zdrGuaranteed,
      privacySummaryFr: p.privacySummaryFr,
      curatedModels: p.curatedModels,
    })),
  };
}
