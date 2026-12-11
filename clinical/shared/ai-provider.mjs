// Clinical AI adapter for Pharmasoins — Vertex AI Montréal only.
// Server-side, stateless, zero-PHI metadata, zero-training and no cross-region or
// cross-provider fallback. Runs identically in Node.js, Cloudflare Workers and
// Cloudflare Pages Functions (Web Crypto + fetch only, no npm dependencies).

import {
  VERTEX_REGION,
  VERTEX_HOST,
  VERTEX_DEFAULT_MODEL,
  ALLOWED_VERTEX_MONTREAL_MODELS,
  ALLOWED_THINKING_LEVELS,
  invokeVertexMontreal,
} from './vertex-montreal-provider.mjs';

export {
  VERTEX_REGION,
  VERTEX_HOST,
  VERTEX_DEFAULT_MODEL,
  ALLOWED_VERTEX_MONTREAL_MODELS,
  ALLOWED_THINKING_LEVELS,
};

export const AI_DEFAULT_PROVIDER = 'vertex-montreal';

const VERTEX_PROVIDER_LABEL = 'Google Cloud Vertex AI — Montréal';
const VERTEX_PRIVACY_SUMMARY_FR = 'Montréal, QC (Canada) · Sans état · Aucun entraînement';

const VERTEX_MODEL_LABELS = Object.freeze({
  'gemini-3.8-flash': 'Gemini 3.8 Flash (Vertex · Montréal)',
  'gemini-3.5-flash': 'Gemini 3.5 Flash (Vertex · Montréal)',
});

export const AI_PROVIDERS = Object.freeze({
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
const VERTEX_UNAVAILABLE = 'VERTEX_MONTREAL_UNAVAILABLE';

/** Kept for API compatibility: there is no provider pool to reset anymore. */
export function resetPoolState() {
  // Vertex Montréal is a single server-side provider; nothing pooled/cooled down.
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

function readVertexEnv(env) {
  const projectId = typeof env?.VERTEX_PROJECT_ID === 'string' ? env.VERTEX_PROJECT_ID.trim() : '';
  const clientEmail = typeof env?.GCP_CLIENT_EMAIL === 'string' ? env.GCP_CLIENT_EMAIL.trim() : '';
  const privateKey = typeof env?.GCP_PRIVATE_KEY === 'string' ? env.GCP_PRIVATE_KEY.trim() : '';
  const requestedRegion = typeof env?.VERTEX_REGION === 'string' ? env.VERTEX_REGION.trim() : '';
  const regionMismatch = Boolean(requestedRegion) && requestedRegion !== VERTEX_REGION;
  return {
    projectId,
    clientEmail,
    privateKey,
    requestedRegion,
    regionMismatch,
    configured: Boolean(projectId && clientEmail && privateKey) && !regionMismatch,
  };
}

function buildVertexAiMeta({ model, reasoningEffort, reasoningReasons, thinkingLevel }) {
  return {
    provider: AI_DEFAULT_PROVIDER,
    providerLabel: VERTEX_PROVIDER_LABEL,
    model,
    modelDisplay: modelDisplayLabel(AI_DEFAULT_PROVIDER, model),
    region: VERTEX_REGION,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    reasoningEffort,
    reasoningReasons: Array.isArray(reasoningReasons) ? reasoningReasons.slice(0, 6) : [],
    privacySummaryFr: VERTEX_PRIVACY_SUMMARY_FR,
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}

function lastFailureCodeFor(status, error) {
  if (error === 'VERTEX_REGION_MISMATCH') return 'region-mismatch';
  if (error === 'VERTEX_MODEL_INVALID') return 'model-invalid';
  if (error === 'VERTEX_THINKING_LEVEL_INVALID') return 'thinking-level-invalid';
  if (status === 429) return 'rate-limit';
  if (status === 401 || status === 403) return 'auth';
  if (status === 504) return 'timeout';
  if (status >= 500) return 'provider-error';
  return 'provider-error';
}

/**
 * Invoke the server-side Vertex AI Montréal clinical model.
 * Never throws and never returns an out-of-region or out-of-provider fallback:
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
  const effort = reasoningEffort === 'high' ? 'high' : 'low';
  const config = readVertexEnv(env);

  if (!config.configured || typeof fetchImpl !== 'function') {
    return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
  }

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

  let result = null;
  try {
    result = await invokeVertexMontreal({
      env,
      modelId: null,
      messages,
      temperature: resolvedThinkingLevel === 'LOW' ? 0.1 : 0.2,
      maxOutputTokens,
      responseMimeType: 'application/json',
      thinkingLevel: resolvedThinkingLevel,
      timeoutMs: budget,
      fetchImpl,
    });
  } catch {
    result = { configured: true, ok: false, status: 503, error: VERTEX_UNAVAILABLE, retryable: true };
  }

  if (!result?.configured) {
    return { data: null, source: LOCAL_SOURCE, model: LOCAL_MODEL, aiMeta: null };
  }

  if (!result.ok) {
    const status = Number(result.status) || 503;
    const error = typeof result.error === 'string' ? result.error : VERTEX_UNAVAILABLE;
    return {
      data: null,
      source: LOCAL_SOURCE,
      model: LOCAL_MODEL,
      vertexUnavailable: {
        error: VERTEX_UNAVAILABLE,
        region: VERTEX_REGION,
        retryable: result.retryable !== false,
        status,
      },
      aiMeta: {
        provider: AI_DEFAULT_PROVIDER,
        region: VERTEX_REGION,
        lastFailureCode: lastFailureCodeFor(status, error),
        vertexUnavailable: true,
      },
    };
  }

  const data = parseJsonObject(result.text);
  if (!data) {
    return {
      data: null,
      source: LOCAL_SOURCE,
      model: LOCAL_MODEL,
      aiMeta: {
        provider: AI_DEFAULT_PROVIDER,
        region: VERTEX_REGION,
        lastFailureCode: 'invalid-json',
        vertexUnavailable: false,
      },
    };
  }

  const model = String(result.model || VERTEX_DEFAULT_MODEL);
  return {
    data,
    source: 'vertex-montreal',
    model,
    region: VERTEX_REGION,
    tokenUsage: result.tokenUsage ?? null,
    aiMeta: buildVertexAiMeta({ model, reasoningEffort: effort, reasoningReasons, thinkingLevel: resolvedThinkingLevel }),
  };
}

/**
 * Connectivity probe for the dashboard Settings -> IA panel.
 * Sends a strict-JSON ping to Vertex Montréal; never leaks credentials.
 */
export async function testAiConnection({
  env = null,
  fetchImpl = fetch,
  timeoutMs = 12_000,
} = {}) {
  const config = readVertexEnv(env);
  if (config.regionMismatch) {
    return {
      ok: false,
      code: 'region-mismatch',
      provider: AI_DEFAULT_PROVIDER,
      region: VERTEX_REGION,
      message: `VERTEX_REGION doit être ${VERTEX_REGION} (aucun repli hors région n’est permis).`,
    };
  }
  if (!config.configured) {
    return {
      ok: false,
      code: 'not-configured',
      provider: AI_DEFAULT_PROVIDER,
      region: VERTEX_REGION,
      message: 'Vertex AI Montréal n’est pas configuré côté serveur (VERTEX_PROJECT_ID / GCP_CLIENT_EMAIL / GCP_PRIVATE_KEY).',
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
      provider: AI_DEFAULT_PROVIDER,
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
      provider: AI_DEFAULT_PROVIDER,
      model: result?.meta?.model || result?.model || VERTEX_DEFAULT_MODEL,
      region: VERTEX_REGION,
      status,
      message: status === 401 || status === 403
        ? 'Identifiants de service refusés par Google Cloud.'
        : `Vertex AI Montréal indisponible (${status || 'réseau'}).`,
    };
  }

  const model = String(result.model || VERTEX_DEFAULT_MODEL);
  return {
    ok: true,
    latencyMs,
    region: VERTEX_REGION,
    aiMeta: buildVertexAiMeta({ model, reasoningEffort: 'low', reasoningReasons: [] }),
  };
}

/**
 * Zero-secret status inventory for the dashboard Settings -> IA panel.
 */
export function getPublicAiStatus(env = null) {
  const config = readVertexEnv(env);
  const configuredModel = typeof env?.VERTEX_MODEL_ID === 'string' ? env.VERTEX_MODEL_ID.trim() : '';
  const defaultModel = configuredModel || VERTEX_DEFAULT_MODEL;
  const modelAllowed = ALLOWED_VERTEX_MONTREAL_MODELS.has(defaultModel);
  const dkgRagConfigured = Boolean(
    String(env?.PHARMASOINS_MCP_ORIGIN || env?.MCP_ORIGIN || env?.DKG_API_URL || '').trim(),
  );

  return {
    ok: true,
    defaultProvider: AI_DEFAULT_PROVIDER,
    defaultProviderLabel: VERTEX_PROVIDER_LABEL,
    defaultModel,
    defaultModelDisplay: modelDisplayLabel(AI_DEFAULT_PROVIDER, defaultModel),
    defaultConfigured: config.configured,
    region: VERTEX_REGION,
    host: VERTEX_HOST,
    regionPinned: true,
    modelAllowed,
    allowedModels: [...ALLOWED_VERTEX_MONTREAL_MODELS],
    dkgRagConfigured,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    privacySummaryFr: VERTEX_PRIVACY_SUMMARY_FR,
    providers: Object.values(AI_PROVIDERS).map((p) => ({
      id: p.id,
      label: p.label,
      defaultModel: p.defaultModel,
      serverSide: p.serverSide,
      stateless: p.stateless,
      noTraining: p.noTraining,
      zdrGuaranteed: p.zdrGuaranteed,
      privacySummaryFr: p.privacySummaryFr,
      curatedModels: p.curatedModels,
    })),
  };
}
