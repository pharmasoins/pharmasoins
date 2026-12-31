// Clinical AI adapter for Pharmasoins — CQL sovereign Canadian ZDR endpoint
// (https://direct.api.cql.ca/v1, non-Cloudflare) via Oracle VPS proxy in Montréal, QC (ca-montreal-1).
// Zero disk payload retention, zero external web tools, and offline local protocol continuity.

import {
  CQL_DEFAULT_BASE_URL,
  CQL_REQUIRED_HOST,
  CQL_REGION,
  CQL_PROXY_REGION,
  CQL_DEFAULT_COMPLEX_MODEL,
  CQL_DEFAULT_DEEP_MODEL,
  CQL_DEFAULT_LIGHT_MODEL,
  CQL_DEFAULT_COMPLEX_EFFORT,
  CQL_DEFAULT_XHIGH_EFFORT,
  CQL_DEFAULT_LIGHT_EFFORT,
  CQL_DEFAULT_TIMEOUT_MS,
  CQL_DEFAULT_DEEP_TIMEOUT_MS,
  CQL_DEFAULT_MAX_TOKENS_COMPLEX,
  CQL_DEFAULT_MAX_TOKENS_LIGHT,
  ALLOWED_CQL_MODELS,
  ALLOWED_CQL_REASONING_EFFORTS,
  CONFIGURABLE_CQL_TASKS,
  FORBIDDEN_TOOL_NAMES,
  MODEL_PRICING_CAD_PER_1M,
  buildCqlReasoningPayload,
  readCqlEnv,
  validateCqlStartupConfig,
  assertValidCqlConfig,
  assertNoForbiddenTools,
  computeEstimatedCostCad,
  stripThinkingAndFences,
  extractCqlResponse,
  invokeCqlChatCompletion,
} from './cql-provider.mjs';

export {
  CQL_DEFAULT_BASE_URL,
  CQL_REQUIRED_HOST,
  CQL_REGION,
  CQL_PROXY_REGION,
  CQL_DEFAULT_COMPLEX_MODEL,
  CQL_DEFAULT_DEEP_MODEL,
  CQL_DEFAULT_LIGHT_MODEL,
  CQL_DEFAULT_COMPLEX_EFFORT,
  CQL_DEFAULT_XHIGH_EFFORT,
  CQL_DEFAULT_LIGHT_EFFORT,
  CQL_DEFAULT_TIMEOUT_MS,
  CQL_DEFAULT_DEEP_TIMEOUT_MS,
  CQL_DEFAULT_MAX_TOKENS_COMPLEX,
  CQL_DEFAULT_MAX_TOKENS_LIGHT,
  ALLOWED_CQL_MODELS,
  ALLOWED_CQL_REASONING_EFFORTS,
  CONFIGURABLE_CQL_TASKS,
  FORBIDDEN_TOOL_NAMES,
  MODEL_PRICING_CAD_PER_1M,
  buildCqlReasoningPayload,
  readCqlEnv,
  validateCqlStartupConfig,
  assertValidCqlConfig,
  assertNoForbiddenTools,
  computeEstimatedCostCad,
  stripThinkingAndFences,
  extractCqlResponse,
};

export const AI_DEFAULT_PROVIDER = 'cql';
export const AI_FALLBACK_PROVIDER = 'none';

const CQL_PROVIDER_LABEL = 'CQL Canada direct (Colombie-Britannique) via proxy Montréal (ca-montreal-1)';
const CQL_PRIVACY_SUMMARY_FR = 'Proxy Québec (Montréal, ca-montreal-1, DNS-Only) → CQL direct non-Cloudflare (direct.api.cql.ca, Colombie-Britannique) · ZDR · Aucun entraînement · Aucune journalisation des contenus';

const MODEL_LABELS = Object.freeze({
  'Digby-Dart-1': 'Digby-Dart-1 (CQL Canada · ZDR)',
  'DeepSeek-V4.1-Flash-1214': 'DeepSeek-V4.1-Flash-1214 (CQL Canada · ZDR)',
});

export const AI_PROVIDERS = Object.freeze({
  cql: Object.freeze({
    id: 'cql',
    label: CQL_PROVIDER_LABEL,
    defaultModel: CQL_DEFAULT_COMPLEX_MODEL,
    region: CQL_REGION,
    proxyRegion: CQL_PROXY_REGION,
    host: CQL_REQUIRED_HOST,
    serverSide: true,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    supportsVision: false,
    privacySummaryFr: CQL_PRIVACY_SUMMARY_FR,
    curatedModels: Object.freeze(
      ALLOWED_CQL_MODELS.map((id) => Object.freeze({
        id,
        label: MODEL_LABELS[id] || id,
      })),
    ),
  }),
  'self-hosted-openai': Object.freeze({
    id: 'self-hosted-openai',
    label: 'Serveur auto-hébergé (compatible OpenAI)',
    defaultModel: 'gpt-oss-20b',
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
export const LIGHT_TASKS = new Set(['questions', 'translate', 'tech-guidance', 'ingest-data', 'followup', 'documentation', 'summary', 'summaries']);
const ZERO_TEMP_TASKS = new Set(['ingest-data', 'translate', 'followup', 'summary', 'summaries']);
export const COMPLEX_TASKS = new Set(['analyze', 'evaluation', 'intervention', 'followup-soap']);

const LOCAL_SOURCE = 'protocol-local';
const LOCAL_MODEL = 'protocol-qc-v1';
const AI_CANADA_UNAVAILABLE = 'AI_CANADA_UNAVAILABLE';
const CQL_EFFORT_SET = new Set(ALLOWED_CQL_REASONING_EFFORTS);

/** Kept for API compatibility: no mutable third-party provider pool exists. */
export function resetPoolState() {
  // Stateless deterministic CQL routing.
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
  if (MODEL_LABELS[cleanId]) return MODEL_LABELS[cleanId];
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
 * Adaptive reasoning effort: defaults to `'low'` for routine cases and `'off'` for light tasks;
 * escalates to `'high'` only when clinical complexity or pharmacist preference warrants deeper reasoning.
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

  if (LIGHT_TASKS.has(safeTask) || !COMPLEX_TASKS.has(safeTask)) {
    return { effort: 'low', cqlEffort: 'off', reasons: [] };
  }
  if (pref === 'low') {
    return { effort: 'low', cqlEffort: 'off', reasons: ['Préférence pharmacien : rapide'] };
  }
  if (pref === 'high') {
    return { effort: 'high', cqlEffort: 'high', reasons: ['Préférence pharmacien : approfondi'] };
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

  const severeRiskTriggers = reasons.filter((r) => (
    /Polymédication|marge thérapeutique étroite|Grossesse|Allaitement|Fonction rénale|DFGe|Créatinine|Dyskalémie|RIN|Transaminases|Atteinte d’organe|Multiples cadres cliniques|Signaux d’alarme/i.test(r)
  ));
  const multiFactorSevere = severeRiskTriggers.length >= 2;
  return {
    effort: reasons.length > 0 ? 'high' : 'low',
    cqlEffort: multiFactorSevere ? 'xhigh' : (reasons.length > 0 ? 'low' : 'off'),
    multiFactorSevere,
    reasons,
  };
}

/**
 * Strip <think>...</think> reasoning tags and Markdown code fences, then parse a strict JSON object.
 */
export function parseJsonObject(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const cleaned = stripThinkingAndFences(text);
  if (!cleaned) return null;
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

function buildProviderAiMeta({
  provider = 'cql',
  model,
  region = CQL_REGION,
  proxyRegion = CQL_PROXY_REGION,
  primaryProvider = AI_DEFAULT_PROVIDER,
  fallbackUsed = false,
  fallbackReason = null,
  reasoningEffort,
  cqlReasoningEffort,
  reasoningReasons,
  latencyMs = null,
  task = null,
  tokenUsage = null,
}) {
  const promptTok = Number(tokenUsage?.promptTokens) || 0;
  const cachedTok = Number(tokenUsage?.cachedTokens) || 0;
  const cacheHitRate = promptTok > 0 ? Number((cachedTok / promptTok).toFixed(4)) : 0;
  return {
    provider,
    providerLabel: CQL_PROVIDER_LABEL,
    model,
    modelDisplay: modelDisplayLabel(provider, model),
    region,
    proxyRegion,
    upstream: CQL_REQUIRED_HOST,
    providerUsed: provider,
    modelUsed: model,
    regionUsed: region,
    ...(primaryProvider ? { primaryProvider } : {}),
    fallbackUsed: Boolean(fallbackUsed),
    fallbackReason: fallbackReason || null,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    reasoningEffort,
    ...(cqlReasoningEffort ? { cqlReasoningEffort } : {}),
    reasoningReasons: Array.isArray(reasoningReasons) ? reasoningReasons.slice(0, 6) : [],
    privacySummaryFr: CQL_PRIVACY_SUMMARY_FR,
    ...(latencyMs !== null ? { latencyMs } : {}),
    ...(task ? { task } : {}),
    ...(tokenUsage ? {
      tokenCounts: {
        promptTokens: promptTok,
        cachedTokens: cachedTok,
        completionTokens: Number(tokenUsage.completionTokens) || 0,
        cacheHitRate,
      },
    } : {}),
  };
}

function lastFailureCodeFor(status, error) {
  if (error === 'CQL_CONFIG_INVALID') return 'config-invalid';
  if (error === 'CQL_FORBIDDEN_TOOL') return 'forbidden-tool';
  if (error === 'invalid-json') return 'invalid-json';
  if (status === 429 || error === 'CQL_RATE_LIMITED') return 'rate-limit';
  if (status === 401 || status === 403 || error === 'CQL_AUTH_ERROR') return 'auth';
  if (status === 504 || error === 'CQL_TIMEOUT') return 'timeout';
  if (status >= 500 || error === 'CQL_UPSTREAM_ERROR') return 'provider-error';
  return 'provider-error';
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
      fallbackAttempted: false,
      fallbackReason: null,
    },
  };
}

function outageFailureOutcome({
  provider,
  region,
  status,
  error,
}) {
  const normalizedStatus = Number(status) === 429 ? 429 : (Number(status) === 502 ? 502 : 503);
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
      fallbackAttempted: false,
      fallbackReason: null,
    },
    aiMeta: {
      provider,
      region,
      lastFailureCode: lastFailureCodeFor(normalizedStatus, error),
      aiUnavailable: true,
      fallbackAttempted: false,
      fallbackReason: null,
    },
  };
}

function resolveTaskRouting(safeTask, cfg, { effort, maxTokens, cqlReasoningEffort, userPreference = 'auto', multiFactorSevere = false }) {
  const isComplex = COMPLEX_TASKS.has(safeTask) || !LIGHT_TASKS.has(safeTask);
  const requested = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Math.round(Number(maxTokens)) : 0;
  const pref = USER_REASONING_MODES.has(String(userPreference ?? '').trim().toLowerCase())
    ? String(userPreference).trim().toLowerCase()
    : 'auto';
  const taskModelOverride = cfg.taskModels?.[safeTask] || '';
  const taskEffortOverride = cfg.taskEfforts?.[safeTask] || '';

  if (!isComplex) {
    return {
      isComplex: false,
      model: taskModelOverride || cfg.lightModel,
      maxTokens: Math.min(2048, Math.max(cfg.maxTokensLight, requested || cfg.maxTokensLight)),
      reasoningEffort: cqlReasoningEffort && CQL_EFFORT_SET.has(String(cqlReasoningEffort).trim().toLowerCase())
        ? String(cqlReasoningEffort).trim().toLowerCase()
        : (taskEffortOverride || cfg.lightEffort),
      temperature: ZERO_TEMP_TASKS.has(safeTask) ? 0.0 : 0.1,
    };
  }

  // Smart 4-tier routing for complex tasks:
  // - Routine/incremental/drafting (effort !== 'high'): Digby-Dart-1 with reasoning_effort='off'.
  // - Single complexity trigger (effort === 'high'): Digby-Dart-1 with cfg.complexEffort ('low' default).
  // - Multi-factor severe clinical complexity (>=2 risk triggers): Digby-Dart-1 with cfg.xhighEffort ('xhigh').
  // - Explicit pharmacist "Approfondi" (userPreference === 'high'): escalate to deepModel (DeepSeek-V4.1-Flash-1214).
  const isExplicitDeep = effort === 'high' && pref === 'high';
  const model = isExplicitDeep
    ? (cfg.deepModel || taskModelOverride || cfg.complexModel)
    : (taskModelOverride || cfg.complexModel);
  let resolvedEffort;
  if (cqlReasoningEffort && CQL_EFFORT_SET.has(String(cqlReasoningEffort).trim().toLowerCase())) {
    resolvedEffort = String(cqlReasoningEffort).trim().toLowerCase();
  } else if (taskEffortOverride && !isExplicitDeep) {
    resolvedEffort = taskEffortOverride;
  } else if (effort === 'high') {
    if (isExplicitDeep) {
      resolvedEffort = cfg.complexEffort === 'high' ? 'high' : cfg.complexEffort;
    } else if (multiFactorSevere) {
      resolvedEffort = cfg.xhighEffort || CQL_DEFAULT_XHIGH_EFFORT;
    } else {
      resolvedEffort = cfg.complexEffort;
    }
  } else {
    resolvedEffort = 'off';
  }
  const resolvedMaxTokens = resolvedEffort === 'off'
    ? Math.min(4096, Math.max(requested || 4096, 3072))
    : Math.max(requested || 0, cfg.maxTokensComplex);

  return {
    isComplex: true,
    model,
    maxTokens: resolvedMaxTokens,
    reasoningEffort: resolvedEffort,
    temperature: 0.1,
  };
}

async function deriveZeroPhiPromptCacheKey(task, model, messages, cacheScopeSalt = '') {
  try {
    const subtle = globalThis?.crypto?.subtle;
    if (!subtle || typeof TextEncoder !== 'function') return null;
    const systemText = (Array.isArray(messages) ? messages : [])
      .filter((m) => m && m.role === 'system' && typeof m.content === 'string')
      .map((m) => m.content.trim())
      .filter(Boolean)
      .join('\n');
    if (!systemText) return null;
    const scopePrefix = cacheScopeSalt ? `|${cacheScopeSalt}` : '';
    const seed = `ps-v1${scopePrefix}|${String(task || 'analyze')}|${String(model || '')}|${systemText.slice(0, 4096)}`;
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(seed));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  } catch {
    return null;
  }
}

function appendStrictJsonRetryInstruction(messages) {
  const copy = Array.isArray(messages) ? messages.map((m) => ({ ...m })) : [];
  copy.push({
    role: 'user',
    content: 'Your previous response was truncated or not valid JSON. Return ONLY a complete, valid strict JSON object matching the required schema with no markdown fences and no extra commentary.',
  });
  return copy;
}

/**
 * Invoke the sovereign Canadian CQL clinical AI endpoint (direct.api.cql.ca/v1).
 * Never logs clinical content, never invokes web tools, retries malformed/truncated JSON once,
 * and leaves offline local protocols usable when unconfigured or unavailable.
 */
export async function invokeClinicalAi({
  env = null,
  task = 'analyze',
  messages = [],
  reasoningEffort = 'low',
  cqlReasoningEffort = null,
  userPreference = 'auto',
  reasoningReasons = [],
  thinkingLevel = null,
  disableThinking = false,
  maxTokens = null,
  jsonMode = true,
  tools = null,
  timeoutMs = null,
  fetchImpl = fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
  }

  try {
    assertNoForbiddenTools(tools);
  } catch (err) {
    return nonRetryableFailureOutcome({
      provider: 'cql',
      region: CQL_REGION,
      status: 400,
      error: err?.code || 'CQL_FORBIDDEN_TOOL',
    });
  }

  const check = validateCqlStartupConfig(env, { requireApiKey: false });
  const cfg = check.config;

  if (!check.ok) {
    return nonRetryableFailureOutcome({
      provider: 'cql',
      region: CQL_REGION,
      status: 400,
      error: 'CQL_CONFIG_INVALID',
    });
  }
  if (!cfg.configured) {
    // Fail closed with zero network calls when CQL_API_KEY is absent.
    return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
  }

  const safeTask = String(task ?? 'analyze').trim().toLowerCase();
  const effortObj = isObj(reasoningEffort) ? reasoningEffort : null;
  const effort = (effortObj ? effortObj.effort : reasoningEffort) === 'high' ? 'high' : 'low';
  const multiFactorSevere = Boolean(effortObj?.multiFactorSevere);
  // Map legacy thinkingLevel hints cleanly when caller did not pass explicit cqlReasoningEffort.
  // Note: legacy thinkingLevel='HIGH' no longer forces routine tasks off 'off' — smart routing handles effort.
  let mappedEffort = cqlReasoningEffort;
  if (!mappedEffort && disableThinking === true) {
    mappedEffort = 'off';
  } else if (!mappedEffort && typeof thinkingLevel === 'string' && thinkingLevel.trim()) {
    const upper = thinkingLevel.trim().toUpperCase();
    if (upper === 'OFF' || upper === 'NONE') mappedEffort = 'off';
    else if (upper === 'LOW') mappedEffort = LIGHT_TASKS.has(safeTask) ? cfg.lightEffort : 'low';
  }

  const routing = resolveTaskRouting(safeTask, cfg, {
    effort,
    maxTokens,
    cqlReasoningEffort: mappedEffort,
    userPreference,
    multiFactorSevere,
  });
  const isDeepModelCall = routing.model === CQL_DEFAULT_DEEP_MODEL && routing.model !== cfg.complexModel;
  const defaultBudgetMs = isDeepModelCall ? (cfg.deepTimeoutMs || CQL_DEFAULT_DEEP_TIMEOUT_MS) : cfg.requestTimeoutMs;
  const budgetMs = Math.max(50, Number(timeoutMs) || defaultBudgetMs);
  const promptCacheKey = await deriveZeroPhiPromptCacheKey(safeTask, routing.model, messages, cfg.cacheScopeSalt);

  const callAttempt = async ({ msgs, maxTok, overrideModel = null, overrideEffort = null, overrideCacheKey = null, overrideTimeoutMs = null }) => {
    try {
      return await invokeCqlChatCompletion({
        env,
        messages: msgs,
        model: overrideModel || routing.model,
        reasoningEffort: overrideEffort || routing.reasoningEffort,
        temperature: routing.temperature,
        maxTokens: maxTok,
        jsonMode,
        tools,
        ...((overrideCacheKey ?? promptCacheKey) ? { promptCacheKey: overrideCacheKey ?? promptCacheKey } : {}),
        timeoutMs: overrideTimeoutMs || budgetMs,
        fetchImpl,
      });
    } catch {
      return {
        configured: true,
        ok: false,
        status: 503,
        provider: 'cql',
        error: 'CQL_NETWORK_ERROR',
        retryable: true,
      };
    }
  };

  let res = await callAttempt({ msgs: messages, maxTok: routing.maxTokens });
  let effectiveModel = routing.model;
  let effectiveEffort = routing.reasoningEffort;
  let internalFallbackUsed = false;
  let internalFallbackReason = null;

  // Clean CQL-internal timeout recovery: if DeepSeek-V4.1-Flash-1214 times out (504/CQL_TIMEOUT),
  // fall back within direct.api.cql.ca to Digby-Dart-1 at xhigh (zero external provider egress).
  if (!res?.ok && isDeepModelCall && (res?.status === 504 || res?.error === 'CQL_TIMEOUT')) {
    const fbModel = cfg.complexModel || CQL_DEFAULT_COMPLEX_MODEL;
    const fbEffort = cfg.xhighEffort || CQL_DEFAULT_XHIGH_EFFORT;
    const fbCacheKey = await deriveZeroPhiPromptCacheKey(safeTask, fbModel, messages, cfg.cacheScopeSalt);
    const fbRes = await callAttempt({
      msgs: messages,
      maxTok: routing.maxTokens,
      overrideModel: fbModel,
      overrideEffort: fbEffort,
      overrideCacheKey: fbCacheKey,
      overrideTimeoutMs: cfg.requestTimeoutMs,
    });
    if (fbRes?.ok) {
      res = fbRes;
      effectiveModel = fbModel;
      effectiveEffort = fbEffort;
      internalFallbackUsed = true;
      internalFallbackReason = 'deep-model-timeout-to-digby-xhigh';
    }
  }

  if (res?.ok) {
    let data = jsonMode ? parseJsonObject(res.text) : { text: stripThinkingAndFences(res.text) };
    let tokenUsage = res.tokenUsage ?? null;
    let totalLatencyMs = res.latencyMs ?? null;

    if (jsonMode && (!data || res.finishReason === 'length')) {
      const retryMaxTokens = Math.min(8192, Math.max(routing.maxTokens + 512, routing.maxTokens * 2));
      const retryCacheKey = effectiveModel === routing.model
        ? promptCacheKey
        : await deriveZeroPhiPromptCacheKey(safeTask, effectiveModel, messages, cfg.cacheScopeSalt);
      const retryRes = await callAttempt({
        msgs: appendStrictJsonRetryInstruction(messages),
        maxTok: retryMaxTokens,
        overrideModel: effectiveModel,
        overrideEffort: effectiveEffort,
        overrideCacheKey: retryCacheKey,
        overrideTimeoutMs: effectiveModel === routing.model ? budgetMs : cfg.requestTimeoutMs,
      });
      if (retryRes?.ok) {
        totalLatencyMs = (totalLatencyMs || 0) + (retryRes.latencyMs || 0);
        if (tokenUsage && retryRes.tokenUsage) {
          tokenUsage = {
            promptTokens: tokenUsage.promptTokens + retryRes.tokenUsage.promptTokens,
            cachedTokens: tokenUsage.cachedTokens + retryRes.tokenUsage.cachedTokens,
            uncachedTokens: tokenUsage.uncachedTokens + retryRes.tokenUsage.uncachedTokens,
            completionTokens: tokenUsage.completionTokens + retryRes.tokenUsage.completionTokens,
            totalTokens: tokenUsage.totalTokens + retryRes.tokenUsage.totalTokens,
            estimatedCostCad: Number((tokenUsage.estimatedCostCad + retryRes.tokenUsage.estimatedCostCad).toFixed(8)),
          };
        } else {
          tokenUsage = retryRes.tokenUsage ?? tokenUsage;
        }
        const parsedRetry = parseJsonObject(retryRes.text);
        if (parsedRetry) {
          data = parsedRetry;
          res = retryRes;
        }
      }
    }

    if (!data) {
      return outageFailureOutcome({
        provider: 'cql',
        region: CQL_REGION,
        status: 502,
        error: 'invalid-json',
      });
    }

    const activeProvider = 'cql';
    const activeModel = String(res.model || effectiveModel);
    const activeRegion = CQL_REGION;

    if (typeof env?.__recordUsage === 'function' && tokenUsage) {
      try {
        env.__recordUsage({
          provider: activeProvider,
          model: activeModel,
          task: safeTask,
          latencyMs: totalLatencyMs,
          ...tokenUsage,
        });
      } catch { /* never break clinical response */ }
    }

    return {
      data,
      source: activeProvider,
      model: activeModel,
      region: activeRegion,
      tokenUsage,
      latencyMs: totalLatencyMs,
      aiMeta: buildProviderAiMeta({
        provider: activeProvider,
        model: activeModel,
        region: activeRegion,
        proxyRegion: CQL_PROXY_REGION,
        primaryProvider: AI_DEFAULT_PROVIDER,
        fallbackUsed: internalFallbackUsed,
        fallbackReason: internalFallbackReason,
        reasoningEffort: effort,
        cqlReasoningEffort: effectiveEffort,
        reasoningReasons,
        latencyMs: totalLatencyMs,
        task: safeTask,
        tokenUsage,
      }),
    };
  }

  if (!res?.retryable && res?.status >= 400 && res?.status < 500 && res?.status !== 429) {
    return nonRetryableFailureOutcome({
      provider: 'cql',
      region: CQL_REGION,
      status: Number(res?.status) || 400,
      error: typeof res?.error === 'string' ? res.error : 'CQL_REQUEST_REJECTED',
    });
  }

  return outageFailureOutcome({
    provider: 'cql',
    region: CQL_REGION,
    status: Number(res?.status) || 503,
    error: typeof res?.error === 'string' ? res.error : 'CQL_UPSTREAM_ERROR',
  });
}

/**
 * Connectivity probe for Settings -> IA panel (zero secrets, zero clinical text).
 */
export async function testAiConnection({
  env = null,
  fetchImpl = fetch,
  timeoutMs = 15_000,
} = {}) {
  const check = validateCqlStartupConfig(env, { requireApiKey: false });
  const cfg = check.config;

  if (!check.ok) {
    return {
      ok: false,
      code: 'config-invalid',
      provider: 'cql',
      region: CQL_REGION,
      message: `Configuration CQL invalide : ${check.errors.join(' ; ')}`,
    };
  }
  if (!cfg.configured) {
    return {
      ok: false,
      code: 'not-configured',
      provider: 'cql',
      region: CQL_REGION,
      message: 'CQL Canada n’est pas configuré côté serveur (CQL_API_KEY).',
    };
  }

  const started = Date.now();
  const res = await invokeCqlChatCompletion({
    env,
    model: cfg.lightModel,
    reasoningEffort: 'off',
    messages: [
      { role: 'system', content: 'Return strict JSON only: {"ok":true}' },
      { role: 'user', content: '{"ping":true}' },
    ],
    temperature: 0.1,
    maxTokens: 128,
    jsonMode: true,
    timeoutMs,
    fetchImpl,
  });

  const latencyMs = Math.max(1, Date.now() - started);
  if (!res?.ok) {
    const status = Number(res?.status) || 0;
    return {
      ok: false,
      code: lastFailureCodeFor(status, res?.error),
      provider: 'cql',
      model: res?.model || cfg.lightModel,
      region: CQL_REGION,
      status,
      message: status === 401 || status === 403
        ? 'Clé API CQL refusée.'
        : status === 400
          ? 'Paramètre ou modèle CQL invalide.'
          : `CQL Canada indisponible (${status || 'réseau'}).`,
    };
  }

  const model = String(res.model || cfg.lightModel);
  if (typeof env?.__recordUsage === 'function' && res.tokenUsage) {
    try {
      env.__recordUsage({
        provider: 'cql',
        model,
        task: 'probe',
        latencyMs,
        ...res.tokenUsage,
      });
    } catch { /* ignore */ }
  }
  return {
    ok: true,
    latencyMs,
    provider: 'cql',
    region: CQL_REGION,
    proxyRegion: CQL_PROXY_REGION,
    tokenUsage: res.tokenUsage ?? null,
    aiMeta: buildProviderAiMeta({
      provider: 'cql',
      model,
      region: CQL_REGION,
      proxyRegion: CQL_PROXY_REGION,
      primaryProvider: AI_DEFAULT_PROVIDER,
      reasoningEffort: 'low',
      cqlReasoningEffort: 'off',
      reasoningReasons: [],
      latencyMs,
    }),
  };
}

/**
 * Zero-secret status inventory for GET /api/ai/status and Settings -> IA.
 */
export function getPublicAiStatus(env = null) {
  const check = validateCqlStartupConfig(env, { requireApiKey: false });
  const cfg = check.config;
  const primaryModel = cfg.complexModel;
  const primaryModelDisplay = modelDisplayLabel('cql', primaryModel);
  const dkgRagConfigured = Boolean(
    String(env?.PHARMASOINS_MCP_ORIGIN || env?.MCP_ORIGIN || env?.DKG_API_URL || '').trim(),
  );

  return {
    ok: true,
    defaultProvider: AI_DEFAULT_PROVIDER,
    defaultProviderLabel: CQL_PROVIDER_LABEL,
    defaultModel: primaryModel,
    defaultModelDisplay: primaryModelDisplay,
    defaultConfigured: check.ok && cfg.configured,
    configValid: check.ok,
    region: CQL_REGION,
    proxyRegion: CQL_PROXY_REGION,
    host: check.host || CQL_REQUIRED_HOST,
    upstream: check.host || CQL_REQUIRED_HOST,
    regionPinned: true,
    residency: 'canada-qc-proxy-bc-zdr',
    complexModel: cfg.complexModel,
    lightModel: cfg.lightModel,
    deepModel: cfg.deepModel,
    complexReasoningEffort: cfg.complexEffort,
    lightReasoningEffort: cfg.lightEffort,
    allowedModels: [...ALLOWED_CQL_MODELS],
    primaryProvider: AI_DEFAULT_PROVIDER,
    primaryProviderLabel: CQL_PROVIDER_LABEL,
    primaryModel,
    primaryModelDisplay,
    primaryRegion: CQL_REGION,
    primaryConfigured: check.ok && cfg.configured,
    fallbackProvider: AI_FALLBACK_PROVIDER,
    fallbackProviderLabel: null,
    fallbackModel: null,
    fallbackModelDisplay: null,
    fallbackRegion: null,
    fallbackConfigured: false,
    fallbackEnabled: false,
    activeProvider: AI_DEFAULT_PROVIDER,
    activeProviderLabel: CQL_PROVIDER_LABEL,
    activeModel: primaryModel,
    activeModelDisplay: primaryModelDisplay,
    activeRegion: CQL_REGION,
    dkgRagConfigured,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    privacySummaryFr: CQL_PRIVACY_SUMMARY_FR,
    providers: Object.values(AI_PROVIDERS).map((p) => ({
      id: p.id,
      label: p.label,
      defaultModel: p.defaultModel,
      region: p.region ?? null,
      proxyRegion: p.proxyRegion ?? null,
      serverSide: p.serverSide,
      stateless: p.stateless,
      noTraining: p.noTraining,
      zdrGuaranteed: p.zdrGuaranteed,
      privacySummaryFr: p.privacySummaryFr,
      curatedModels: p.curatedModels,
    })),
  };
}
