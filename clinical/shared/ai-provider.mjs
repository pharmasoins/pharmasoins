// Multi-Provider Clinical AI Adapter & Adaptive Reasoning Engine for Pharmasoins.
// Zero-PII, stateless BYOK (API key + OpenRouter OAuth PKCE), managed OpenCode Go default
// (DeepSeek V4.1 Flash / DS4.1F), and load-balanced zero-training free fallback pool.
// Runs identically in Node.js, Cloudflare Workers, and Cloudflare Pages Functions.

export const OPENCODE_GO_DEFAULT_BASE_URL = 'https://opencode.ai/zen/go/v1';
export const OPENCODE_GO_DEFAULT_MODEL = 'deepseek-v4.1-flash';

export const GROQ_DEFAULT_BASE_URL = 'https://api.groq.com/openai/v1';
export const GROQ_DEFAULT_MODEL = 'llama-3.3-70b-versatile';

export const ZAI_DEFAULT_BASE_URL = 'https://api.z.ai/api/paas/v4';
export const ZAI_DEFAULT_MODEL = 'glm-4.5-flash';

export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_POOL_DEFAULT_MODEL = 'meta-llama/llama-3.3-70b-instruct:free';

const USER_REASONING_MODES = new Set(['auto', 'low', 'high']);
const FAST_TASKS = new Set(['questions', 'translate', 'tech-guidance', 'ingest-data', 'followup', 'documentation']);
const COMPLEX_TASKS = new Set(['analyze', 'evaluation', 'intervention']);
const UNSUPPORTED_PARAM_RE = /(?:reasoning_effort|reasoning|thinking|thinkingConfig|response_format|temperature|max_completion_tokens|unsupported\s+parameter|unknown\s+field|extra\s+inputs)/i;

export const AI_PROVIDERS = Object.freeze({
  'opencode-go': Object.freeze({
    id: 'opencode-go',
    label: 'OpenCode Go',
    baseUrl: OPENCODE_GO_DEFAULT_BASE_URL,
    defaultModel: OPENCODE_GO_DEFAULT_MODEL,
    noTraining: true,
    zdrSupported: false,
    zdrDefault: false,
    zdrGuaranteed: false,
    supportsVision: true,
    privacySummaryFr: 'Aucun entraînement sur vos données · Sans ZDR garanti (données dépersonnalisées uniquement)',
    curatedModels: Object.freeze([
      Object.freeze({ id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash (DS4.1F)' }),
      Object.freeze({ id: 'kimi-k2.5', label: 'Kimi K2.5' }),
      Object.freeze({ id: 'glm-5', label: 'GLM-5' }),
      Object.freeze({ id: 'minimax-m2.5', label: 'MiniMax M2.5' }),
    ]),
  }),
  openrouter: Object.freeze({
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: OPENROUTER_DEFAULT_BASE_URL,
    defaultModel: 'deepseek/deepseek-chat-v3-0324',
    noTraining: true,
    zdrSupported: true,
    zdrDefault: true,
    zdrGuaranteed: true,
    supportsVision: true,
    privacySummaryFr: 'Aucun entraînement · Routage ZDR strict activable (data_collection: deny)',
    curatedModels: Object.freeze([
      Object.freeze({ id: 'deepseek/deepseek-chat-v3-0324', label: 'DeepSeek V3 / Chat (recommandé)' }),
      Object.freeze({ id: 'deepseek/deepseek-r1', label: 'DeepSeek R1' }),
      Object.freeze({ id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4' }),
      Object.freeze({ id: 'openai/gpt-4.1-mini', label: 'GPT-4.1 mini' }),
      Object.freeze({ id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash' }),
      Object.freeze({ id: 'meta-llama/llama-3.3-70b-instruct', label: 'Llama 3.3 70B Instruct' }),
    ]),
  }),
  openai: Object.freeze({
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    noTraining: true,
    zdrSupported: false,
    zdrDefault: false,
    zdrGuaranteed: false,
    supportsVision: true,
    privacySummaryFr: 'Aucun entraînement via API · Rétention standard (ZDR selon entente OpenAI)',
    curatedModels: Object.freeze([
      Object.freeze({ id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' }),
      Object.freeze({ id: 'gpt-4.1', label: 'GPT-4.1' }),
      Object.freeze({ id: 'gpt-5-mini', label: 'GPT-5 mini' }),
      Object.freeze({ id: 'o4-mini', label: 'o4-mini' }),
    ]),
  }),
  gemini: Object.freeze({
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    noTraining: true,
    zdrSupported: false,
    zdrDefault: false,
    zdrGuaranteed: false,
    supportsVision: true,
    privacySummaryFr: 'Aucun entraînement avec clé API facturée (données dépersonnalisées uniquement)',
    curatedModels: Object.freeze([
      Object.freeze({ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' }),
      Object.freeze({ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' }),
      Object.freeze({ id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' }),
    ]),
  }),
  anthropic: Object.freeze({
    id: 'anthropic',
    label: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    noTraining: true,
    zdrSupported: false,
    zdrDefault: false,
    zdrGuaranteed: false,
    supportsVision: true,
    privacySummaryFr: 'Aucun entraînement via API · Rétention limitée Anthropic API',
    curatedModels: Object.freeze([
      Object.freeze({ id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' }),
      Object.freeze({ id: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku' }),
      Object.freeze({ id: 'claude-opus-4-20250514', label: 'Claude Opus 4' }),
    ]),
  }),
});

let poolCursor = 0;
const providerCooldowns = new Map();

export function resetPoolState() {
  poolCursor = 0;
  providerCooldowns.clear();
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

function hasControlChars(str) {
  return /[\x00-\x1f\x7f]/.test(str);
}

export function modelDisplayLabel(providerId, modelId) {
  const cleanId = String(modelId ?? '').trim();
  const provider = AI_PROVIDERS[providerId];
  const hit = provider?.curatedModels?.find((m) => m.id === cleanId);
  if (hit) return hit.label;
  if (cleanId === 'deepseek-v4.1-flash') return 'DeepSeek V4.1 Flash (DS4.1F)';
  if (cleanId) return cleanId;
  return provider?.label || 'Protocole local';
}

/**
 * Validate and normalize a user-supplied stateless AI configuration.
 * Explicitly rejects arbitrary baseUrl/endpoint overrides to prevent SSRF.
 */
export function sanitizeUserAiConfig(raw) {
  if (!isObj(raw)) return null;
  const provider = String(raw.provider ?? '').trim().toLowerCase();
  const meta = AI_PROVIDERS[provider];
  if (!meta) return null;

  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
  if (apiKey.length < 8 || apiKey.length > 512 || hasControlChars(apiKey)) return null;

  const rawModel = typeof raw.model === 'string' ? raw.model.trim() : '';
  const safeModel = rawModel && rawModel.length <= 140 && /^[A-Za-z0-9._:/-]+$/.test(rawModel)
    ? rawModel
    : meta.defaultModel;

  let zdr = meta.zdrDefault === true;
  if (typeof raw.zdr === 'boolean') zdr = provider === 'openrouter' ? raw.zdr : false;
  else if (typeof raw.zdr === 'string') {
    const z = raw.zdr.trim().toLowerCase();
    if (provider === 'openrouter') {
      if (z === 'false' || z === '0') zdr = false;
      else if (z === 'true' || z === '1') zdr = true;
    } else {
      zdr = false;
    }
  }

  const rawReasoning = String(raw.reasoningMode ?? raw.reasoning ?? 'auto').trim().toLowerCase();
  const reasoningMode = USER_REASONING_MODES.has(rawReasoning) ? rawReasoning : 'auto';
  const authMethod = raw.authMethod === 'oauth-pkce' && provider === 'openrouter' ? 'oauth-pkce' : 'api-key';

  return {
    provider,
    apiKey,
    model: safeModel,
    zdr,
    reasoningMode,
    authMethod,
  };
}

/**
 * Extract stateless user AI configuration from Fetch Headers or Node request headers.
 */
export function extractUserAiFromHeaders(headers) {
  if (!headers) return null;
  const read = (name) => {
    if (typeof headers.get === 'function') return headers.get(name);
    if (isObj(headers)) {
      const target = name.toLowerCase();
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === target) return Array.isArray(v) ? v[0] : v;
      }
    }
    return undefined;
  };
  const provider = read('x-ps-ai-provider');
  const apiKey = read('x-ps-ai-key');
  if (!provider || !apiKey) return null;
  return sanitizeUserAiConfig({
    provider,
    apiKey,
    model: read('x-ps-ai-model'),
    zdr: read('x-ps-ai-zdr'),
    reasoningMode: read('x-ps-ai-reasoning'),
    authMethod: read('x-ps-ai-auth'),
  });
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

  // 1. Vulnerable populations
  const rawAge = extra?.metrics?.ageYears ?? scrubbed?.ageYears;
  const age = rawAge !== null && rawAge !== undefined && rawAge !== '' && Number.isFinite(Number(rawAge))
    ? Number(rawAge)
    : null;
  if (age !== null && age < 12) pushReason('Âge pédiatrique (< 12 ans)');
  else if (age !== null && age >= 75) pushReason('Âge ≥ 75 ans');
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

/**
 * Determine how a given provider/model accepts reasoning parameters without causing HTTP 400 errors.
 */
export function modelReasoningKind(provider, model) {
  const p = String(provider ?? '').trim().toLowerCase();
  const m = String(model ?? '').trim();
  if (p === 'opencode-go') return 'reasoning_effort';
  if (p === 'openai') return /^(?:o[134]|gpt-5)/i.test(m) ? 'openai_reasoning' : 'none';
  if (p === 'openrouter') {
    return /(deepseek-(?:r1|v4|chat-v3\.1)|claude-(?:3\.7|sonnet-4|opus-4|4)|gemini-2\.5|gemini-3|o[134]|gpt-5|qwen3|qwq|grok-3|glm-4\.[5-9]|glm-5)/i.test(m)
      ? 'openrouter_reasoning'
      : 'none';
  }
  if (p === 'anthropic') {
    return /(claude-(?:3\.7|sonnet-4|opus-4|4))/i.test(m) ? 'anthropic_thinking' : 'none';
  }
  if (p === 'gemini') {
    return /gemini-(?:2\.5|3)/i.test(m) ? 'gemini_thinking' : 'none';
  }
  if (p === 'groq') {
    return /(qwen3|gpt-oss|deepseek-r1)/i.test(m) ? 'reasoning_effort' : 'none';
  }
  if (p === 'zai') {
    return /glm-(?:4\.[5-9]|5|z1)/i.test(m) ? 'zai_thinking' : 'none';
  }
  return 'none';
}

function makeSessionId() {
  return typeof globalThis.crypto?.randomUUID === 'function'
    ? `ses_${globalThis.crypto.randomUUID().replace(/-/g, '')}`
    : `ses_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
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

function flattenContentToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n');
}

function toTextOnlyMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map((m) => ({
    role: m?.role === 'assistant' ? 'assistant' : (m?.role === 'system' ? 'system' : 'user'),
    content: flattenContentToText(m?.content) || '—',
  }));
}

function parseImageDataUrl(url) {
  const m = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(String(url ?? '').trim());
  if (!m) return null;
  return { mimeType: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(), data: m[2] };
}

function toAnthropicPayload(messages) {
  const sysParts = [];
  const chat = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (m?.role === 'system') {
      const txt = flattenContentToText(m.content);
      if (txt) sysParts.push(txt);
      continue;
    }
    const role = m?.role === 'assistant' ? 'assistant' : 'user';
    if (typeof m?.content === 'string') {
      chat.push({ role, content: m.content });
    } else if (Array.isArray(m?.content)) {
      const blocks = [];
      for (const part of m.content) {
        if (part?.type === 'text' && typeof part.text === 'string') {
          blocks.push({ type: 'text', text: part.text });
        } else if (part?.type === 'image_url') {
          const parsedImg = parseImageDataUrl(part?.image_url?.url);
          if (parsedImg) {
            blocks.push({
              type: 'image',
              source: { type: 'base64', media_type: parsedImg.mimeType, data: parsedImg.data },
            });
          }
        }
      }
      if (blocks.length) chat.push({ role, content: blocks });
    }
  }
  return {
    system: sysParts.join('\n\n'),
    messages: chat.length ? chat : [{ role: 'user', content: '{}' }],
  };
}

function toGeminiPayload(messages) {
  const sysParts = [];
  const contents = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (m?.role === 'system') {
      const txt = flattenContentToText(m.content);
      if (txt) sysParts.push(txt);
      continue;
    }
    const role = m?.role === 'assistant' ? 'model' : 'user';
    const parts = [];
    if (typeof m?.content === 'string') {
      parts.push({ text: m.content });
    } else if (Array.isArray(m?.content)) {
      for (const part of m.content) {
        if (part?.type === 'text' && typeof part.text === 'string') {
          parts.push({ text: part.text });
        } else if (part?.type === 'image_url') {
          const parsedImg = parseImageDataUrl(part?.image_url?.url);
          if (parsedImg) {
            parts.push({ inlineData: { mimeType: parsedImg.mimeType, data: parsedImg.data } });
          }
        }
      }
    }
    if (parts.length) contents.push({ role, parts });
  }
  return {
    systemInstruction: sysParts.length ? { parts: [{ text: sysParts.join('\n\n') }] } : null,
    contents: contents.length ? contents : [{ role: 'user', parts: [{ text: '{}' }] }],
  };
}

function buildProviderRequest(candidate, { messages, effort, maxTokens, stripped = false, disableThinking = false }) {
  const { provider, baseUrl, apiKey, model } = candidate;
  const safeMsgs = candidate.supportsVision === false ? toTextOnlyMessages(messages) : messages;
  const rKind = modelReasoningKind(provider, model);

  if (provider === 'anthropic') {
    const { system, messages: anthropicMsgs } = toAnthropicPayload(safeMsgs);
    const body = { model, messages: anthropicMsgs, max_tokens: maxTokens };
    if (system) body.system = system;
    if (!stripped && !disableThinking && rKind === 'anthropic_thinking' && effort === 'high') {
      body.thinking = { type: 'enabled', budget_tokens: 2048 };
      body.max_tokens = Math.max(maxTokens, 4096);
    } else if (!stripped) {
      body.temperature = disableThinking ? 0.1 : 0.2;
    }
    return {
      url: `${baseUrl}/messages`,
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body,
    };
  }

  if (provider === 'gemini') {
    const { systemInstruction, contents } = toGeminiPayload(safeMsgs);
    const thinkBudget = disableThinking ? 0 : (effort === 'high' ? 2048 : 256);
    const generationConfig = {
      maxOutputTokens: disableThinking
        ? Math.max(maxTokens, 512)
        : (rKind === 'gemini_thinking' ? Math.max(maxTokens, thinkBudget + maxTokens) : maxTokens),
    };
    if (!stripped) {
      generationConfig.temperature = disableThinking ? 0.1 : 0.2;
      generationConfig.responseMimeType = 'application/json';
      if (rKind === 'gemini_thinking') {
        generationConfig.thinkingConfig = { thinkingBudget: thinkBudget };
      }
    }
    const body = { contents, generationConfig };
    if (systemInstruction) body.systemInstruction = systemInstruction;
    return {
      url: `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
      headers: {
        'x-goog-api-key': apiKey,
        'content-type': 'application/json',
      },
      body,
    };
  }

  // OpenAI-compatible family: opencode-go, openrouter, openai, groq, zai
  const headers = {
    authorization: `Bearer ${apiKey}`,
    'content-type': 'application/json',
  };
  if (provider === 'opencode-go') {
    headers['x-opencode-session'] = makeSessionId();
  } else if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://pharmasoins.ca';
    headers['X-Title'] = 'Pharmasoins';
  }

  const body = { model, messages: safeMsgs };
  if (provider === 'openrouter') {
    body.provider = {
      data_collection: 'deny',
      ...((candidate.zdrEnforced || candidate.zdr) ? { zdr: true } : {}),
    };
  }

  if (stripped) {
    if (rKind === 'openai_reasoning') body.max_completion_tokens = maxTokens;
    else body.max_tokens = maxTokens;
    return { url: `${baseUrl}/chat/completions`, headers, body };
  }

  body.response_format = { type: 'json_object' };

  if (provider === 'opencode-go') {
    body.reasoning_effort = disableThinking ? 'low' : effort;
    body.temperature = disableThinking ? 0.1 : 0.2;
    if (disableThinking || effort === 'low') {
      // DeepSeek V4.1 Flash ignores `reasoning_effort: "low"` unless `thinking.type` is explicitly disabled.
      body.thinking = { type: 'disabled' };
      body.max_tokens = maxTokens;
    } else {
      body.max_tokens = Math.max(maxTokens, 8192);
    }
  } else if (provider === 'openrouter') {
    body.temperature = disableThinking ? 0.1 : 0.2;
    body.max_tokens = maxTokens;
    if (!disableThinking && rKind === 'openrouter_reasoning') {
      body.reasoning = { effort, exclude: true };
    }
  } else if (provider === 'openai') {
    if (rKind === 'openai_reasoning') {
      if (!disableThinking) body.reasoning_effort = effort;
      body.max_completion_tokens = Math.max(
        maxTokens,
        disableThinking ? 512 : (effort === 'high' ? 5000 : Math.max(maxTokens, 1024)),
      );
    } else {
      body.temperature = disableThinking ? 0.1 : 0.2;
      body.max_tokens = maxTokens;
    }
  } else if (provider === 'groq') {
    body.temperature = disableThinking ? 0.1 : 0.2;
    body.max_tokens = maxTokens;
    if (rKind === 'reasoning_effort') body.reasoning_effort = effort;
  } else if (provider === 'zai') {
    body.temperature = disableThinking ? 0.1 : 0.2;
    body.max_tokens = maxTokens;
    if (rKind === 'zai_thinking') {
      body.thinking = { type: (!disableThinking && effort === 'high') ? 'enabled' : 'disabled' };
    }
  } else {
    body.temperature = disableThinking ? 0.1 : 0.2;
    body.max_tokens = maxTokens;
  }

  return { url: `${baseUrl}/chat/completions`, headers, body };
}

function extractParsedResponse(provider, payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (provider === 'anthropic') {
    const blocks = Array.isArray(payload.content) ? payload.content : [];
    const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
    return parseJsonObject(text);
  }
  if (provider === 'gemini') {
    const parts = Array.isArray(payload.candidates?.[0]?.content?.parts) ? payload.candidates[0].content.parts : [];
    const answerText = parts.filter((p) => typeof p?.text === 'string' && !p.thought).map((p) => p.text).join('\n')
      || parts.filter((p) => typeof p?.text === 'string').map((p) => p.text).join('\n');
    return parseJsonObject(answerText);
  }
  const content = payload.choices?.[0]?.message?.content;
  return parseJsonObject(content);
}

function managedDefaultCandidate(env) {
  const apiKey = typeof env?.OPENCODE_GO_API_KEY === 'string' ? env.OPENCODE_GO_API_KEY.trim() : '';
  if (apiKey.length < 8) return null;
  const baseUrl = String(env?.OPENCODE_GO_BASE_URL || OPENCODE_GO_DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  const model = String(env?.OPENCODE_GO_MODEL || OPENCODE_GO_DEFAULT_MODEL).trim() || OPENCODE_GO_DEFAULT_MODEL;
  const info = AI_PROVIDERS['opencode-go'];
  return {
    poolKey: 'managed:opencode-go',
    source: 'opencode-go',
    provider: 'opencode-go',
    label: info.label,
    model,
    modelDisplay: modelDisplayLabel('opencode-go', model),
    baseUrl,
    apiKey,
    tier: 'managed-default',
    noTraining: true,
    zdrGuaranteed: false,
    zdrEnforced: false,
    supportsVision: true,
    privacySummaryFr: info.privacySummaryFr,
  };
}

function configuredFallbackPool(env) {
  const pool = [];
  const groqKey = typeof env?.GROQ_API_KEY === 'string' ? env.GROQ_API_KEY.trim() : '';
  if (groqKey.length >= 8) {
    const zdrEnabled = String(env?.GROQ_ZDR_ENABLED ?? '').trim().toLowerCase() === 'true';
    const model = String(env?.GROQ_MODEL || GROQ_DEFAULT_MODEL).trim() || GROQ_DEFAULT_MODEL;
    pool.push({
      poolKey: 'pool:groq',
      source: 'pool:groq',
      provider: 'groq',
      label: 'Groq',
      model,
      modelDisplay: modelDisplayLabel('groq', model),
      baseUrl: String(env?.GROQ_BASE_URL || GROQ_DEFAULT_BASE_URL).trim().replace(/\/+$/, ''),
      apiKey: groqKey,
      tier: 'free-pool',
      noTraining: true,
      zdrGuaranteed: zdrEnabled,
      zdrEnforced: false,
      supportsVision: false,
      privacySummaryFr: zdrEnabled
        ? 'Aucun entraînement · ZDR activé (Groq)'
        : 'Aucun entraînement · Sans ZDR garanti (Groq)',
    });
  }

  const zaiKey = typeof env?.ZAI_API_KEY === 'string' ? env.ZAI_API_KEY.trim() : '';
  if (zaiKey.length >= 8) {
    const model = String(env?.ZAI_MODEL || ZAI_DEFAULT_MODEL).trim() || ZAI_DEFAULT_MODEL;
    pool.push({
      poolKey: 'pool:zai',
      source: 'pool:zai',
      provider: 'zai',
      label: 'Z.ai',
      model,
      modelDisplay: modelDisplayLabel('zai', model),
      baseUrl: String(env?.ZAI_BASE_URL || ZAI_DEFAULT_BASE_URL).trim().replace(/\/+$/, ''),
      apiKey: zaiKey,
      tier: 'free-pool',
      noTraining: true,
      zdrGuaranteed: false,
      zdrEnforced: false,
      supportsVision: false,
      privacySummaryFr: 'Aucun entraînement · Sans ZDR garanti (Z.ai)',
    });
  }

  const orKey = typeof env?.OPENROUTER_API_KEY === 'string' ? env.OPENROUTER_API_KEY.trim() : '';
  if (orKey.length >= 8) {
    const model = String(env?.OPENROUTER_MODEL || OPENROUTER_POOL_DEFAULT_MODEL).trim() || OPENROUTER_POOL_DEFAULT_MODEL;
    pool.push({
      poolKey: 'pool:openrouter',
      source: 'pool:openrouter',
      provider: 'openrouter',
      label: 'OpenRouter (ZDR)',
      model,
      modelDisplay: modelDisplayLabel('openrouter', model),
      baseUrl: OPENROUTER_DEFAULT_BASE_URL,
      apiKey: orKey,
      tier: 'free-pool',
      noTraining: true,
      zdrGuaranteed: true,
      zdrEnforced: true,
      zdr: true,
      supportsVision: true,
      privacySummaryFr: 'Aucun entraînement · ZDR strict imposé (OpenRouter)',
    });
  }
  return pool;
}

function byokCandidate(userAi) {
  const safe = sanitizeUserAiConfig(userAi);
  if (!safe) return null;
  const info = AI_PROVIDERS[safe.provider];
  const zdrActive = safe.provider === 'openrouter' ? safe.zdr : false;
  return {
    poolKey: `byok:${safe.provider}`,
    source: `byok:${safe.provider}`,
    provider: safe.provider,
    label: info.label,
    model: safe.model,
    modelDisplay: modelDisplayLabel(safe.provider, safe.model),
    baseUrl: info.baseUrl,
    apiKey: safe.apiKey,
    tier: 'byok',
    authMethod: safe.authMethod,
    noTraining: info.noTraining,
    zdr: zdrActive,
    zdrEnforced: safe.provider === 'openrouter' && zdrActive,
    zdrGuaranteed: safe.provider === 'openrouter' ? zdrActive : info.zdrGuaranteed,
    supportsVision: info.supportsVision,
    privacySummaryFr: safe.provider === 'openrouter'
      ? (zdrActive
          ? 'Votre compte OpenRouter · Aucun entraînement · ZDR strict activé'
          : 'Votre compte OpenRouter · Aucun entraînement imposé (data_collection: deny)')
      : `Votre clé ${info.label} · ${info.privacySummaryFr}`,
  };
}

function rotatePoolWithCooldown(pool, nowMs) {
  if (!pool.length) return [];
  const start = poolCursor % pool.length;
  poolCursor = (poolCursor + 1) % pool.length;
  const ordered = [...pool.slice(start), ...pool.slice(0, start)];
  const healthy = [];
  const cooled = [];
  for (const item of ordered) {
    const until = providerCooldowns.get(item.poolKey) ?? 0;
    if (until > nowMs) cooled.push(item);
    else healthy.push(item);
  }
  return [...healthy, ...cooled];
}

function buildCandidates({ env, userAi }) {
  const list = [];
  const byok = byokCandidate(userAi);
  if (byok) {
    list.push(byok);
    if (byok.zdrEnforced) return list;
  }

  const managed = managedDefaultCandidate(env);
  const pool = rotatePoolWithCooldown(configuredFallbackPool(env), Date.now());
  const healthyPool = pool.filter((p) => (providerCooldowns.get(p.poolKey) ?? 0) <= Date.now());
  const cooledPool = pool.filter((p) => (providerCooldowns.get(p.poolKey) ?? 0) > Date.now());
  const poolFirst = String(env?.AI_ROUTING_MODE ?? '').trim().toLowerCase() === 'pool-first';

  if (poolFirst && pool.length) {
    list.push(...healthyPool);
    if (managed) list.push(managed);
    list.push(...cooledPool);
  } else {
    if (managed) list.push(managed);
    list.push(...healthyPool, ...cooledPool);
  }
  return list;
}

function setProviderCooldown(poolKey, resHeaders = null) {
  let waitMs = 60_000;
  const retryRaw = typeof resHeaders?.get === 'function' ? resHeaders.get('retry-after') : '';
  if (retryRaw && /^\d+$/.test(String(retryRaw).trim())) {
    const sec = Math.max(5, Math.min(120, Number(retryRaw)));
    waitMs = sec * 1000;
  }
  providerCooldowns.set(poolKey, Date.now() + waitMs);
}

async function fetchResponseTextWithTimeout(fetchImpl, url, init, timeoutMs) {
  const boundedTimeout = Math.max(50, Number(timeoutMs) || 35_000);
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller
    ? globalThis.setTimeout(() => {
        try {
          controller.abort(new DOMException('Timeout', 'TimeoutError'));
        } catch {
          controller.abort();
        }
      }, boundedTimeout)
    : null;
  try {
    const res = await fetchImpl(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
    let text = '';
    if (res) {
      text = typeof res.text === 'function'
        ? await res.text()
        : (typeof res.json === 'function' ? JSON.stringify(await res.json()) : '');
    }
    return { res, text };
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
  }
}

async function sendCandidateRequest(candidate, {
  messages,
  effort,
  maxTokens,
  timeoutMs,
  disableThinking = false,
  deadline = null,
  fetchImpl,
}) {
  const sendOnce = async (stripped) => {
    const remaining = deadline ? (deadline - Date.now()) : timeoutMs;
    if (remaining < 20) {
      throw new DOMException('Timeout', 'TimeoutError');
    }
    const req = buildProviderRequest(candidate, { messages, effort, maxTokens, stripped, disableThinking });
    return fetchResponseTextWithTimeout(fetchImpl, req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
    }, Math.min(timeoutMs, remaining));
  };

  let { res, text } = await sendOnce(false);
  if (res && (res.status === 400 || res.status === 422)) {
    if (!text || UNSUPPORTED_PARAM_RE.test(text)) {
      const remRetry = deadline ? (deadline - Date.now()) : timeoutMs;
      if (remRetry >= 40) {
        ({ res, text } = await sendOnce(true));
      } else {
        throw new DOMException('Timeout', 'TimeoutError');
      }
    } else {
      return { ok: false, status: res.status, errorText: text.slice(0, 240), headers: res.headers };
    }
  }
  if (!res?.ok) {
    return {
      ok: false,
      status: Number(res?.status || 0),
      errorText: String(text || '').slice(0, 240),
      headers: res?.headers,
    };
  }
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  const finishReason = payload?.choices?.[0]?.finish_reason
    ?? payload?.candidates?.[0]?.finishReason
    ?? payload?.stop_reason
    ?? '';
  const parsed = extractParsedResponse(candidate.provider, payload);
  if (!parsed) {
    return {
      ok: false,
      status: 502,
      errorText: 'invalid-json-response',
      invalidJson: true,
      finishReason,
    };
  }
  return { ok: true, data: parsed };
}

/**
 * Invoke clinical AI across BYOK -> managed OpenCode Go default -> zero-training fallback pool.
 * Never throws and never leaks keys in responses. Returns null `data` if all remote providers fail.
 */
export async function invokeClinicalAi({
  env = null,
  userAi = null,
  task = 'analyze',
  messages = [],
  reasoningEffort = 'low',
  reasoningReasons = [],
  disableThinking = false,
  maxTokens = 4000,
  timeoutMs = null,
  fetchImpl = fetch,
} = {}) {
  const effort = reasoningEffort === 'high' ? 'high' : 'low';
  const candidates = buildCandidates({ env, userAi });
  if (!candidates.length || typeof fetchImpl !== 'function') {
    return { data: null, source: 'protocol-local', model: 'protocol-qc-v1', aiMeta: null };
  }

  const totalBudget = Math.max(50, Number(timeoutMs) || (effort === 'high' && !disableThinking ? 55_000 : 35_000));
  const deadline = Date.now() + totalBudget;
  let byokError = '';
  let lastFailureCode = '';
  const minRescueMs = totalBudget >= 20_000 ? 4_000 : 100;

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const remainingMs = deadline - Date.now();
    if (remainingMs < 20) {
      lastFailureCode ||= 'timeout';
      break;
    }

    const runAttempt = async (attemptEffort, attemptDisableThinking, attemptMaxTokens, attemptDeadline) => {
      const attemptRemaining = attemptDeadline - Date.now();
      if (attemptRemaining < 20) {
        throw new DOMException('Timeout', 'TimeoutError');
      }
      return sendCandidateRequest(candidate, {
        messages,
        effort: attemptEffort,
        maxTokens: attemptMaxTokens,
        timeoutMs: attemptRemaining,
        disableThinking: attemptDisableThinking,
        deadline: attemptDeadline,
        fetchImpl,
      });
    };

    try {
      const allowHighRescue = !disableThinking && effort === 'high';
      const reserveForRescue = allowHighRescue && remainingMs >= (minRescueMs * 2 + 100)
        ? Math.min(18_000, Math.floor(remainingMs / 3))
        : 0;
      const attempt1Deadline = reserveForRescue > 0 ? Math.min(deadline, deadline - reserveForRescue) : deadline;

      let usedEffort = effort;
      let reasoningDowngraded = false;
      let result = null;
      let attemptErr = null;
      try {
        result = await runAttempt(effort, disableThinking, maxTokens, attempt1Deadline);
      } catch (err) {
        attemptErr = err;
      }

      const attempt1TimedOut = Boolean(attemptErr)
        && (attemptErr?.name === 'TimeoutError' || attemptErr?.name === 'AbortError' || Date.now() >= attempt1Deadline);
      const nonRescueStatus = result && (result.status === 401 || result.status === 403 || result.status === 429);
      const shouldRescueHigh = allowHighRescue
        && !result?.ok
        && !nonRescueStatus
        && (Boolean(result?.invalidJson) || attempt1TimedOut)
        && (deadline - Date.now()) >= minRescueMs;

      if (shouldRescueHigh) {
        usedEffort = 'low';
        reasoningDowngraded = true;
        attemptErr = null;
        result = await runAttempt('low', true, Math.max(maxTokens, 4000), deadline);
      } else if (attemptErr) {
        throw attemptErr;
      }

      if (result.ok) {
        if (candidate.tier !== 'byok') providerCooldowns.delete(candidate.poolKey);
        return {
          data: result.data,
          source: candidate.source,
          model: candidate.model,
          aiMeta: {
            provider: candidate.provider,
            providerLabel: candidate.label,
            model: candidate.model,
            modelDisplay: candidate.modelDisplay,
            tier: candidate.tier,
            ...(candidate.authMethod ? { authMethod: candidate.authMethod } : {}),
            reasoningEffort: usedEffort,
            ...(reasoningDowngraded ? { reasoningDowngraded: true } : {}),
            reasoningReasons: Array.isArray(reasoningReasons) ? reasoningReasons.slice(0, 6) : [],
            noTraining: candidate.noTraining,
            zdrGuaranteed: candidate.zdrGuaranteed,
            zdrEnforced: Boolean(candidate.zdrEnforced),
            privacySummaryFr: candidate.privacySummaryFr,
            fallbackUsed: candidate.tier === 'free-pool' || Boolean(byokError),
            ...(byokError ? { byokError } : {}),
          },
        };
      }
      if (result.status === 429) lastFailureCode = 'rate-limit';
      else if (result.status === 401 || result.status === 403) lastFailureCode = 'auth';
      else lastFailureCode = 'provider-error';
      if (candidate.tier === 'byok') {
        byokError = result.status ? `HTTP ${result.status}` : 'erreur-connexion';
      } else if (
        !result.invalidJson
        && (result.status === 429 || result.status === 401 || result.status === 403
          || result.status === 404 || result.status >= 500 || result.status === 0)
      ) {
        setProviderCooldown(candidate.poolKey, result.headers);
      }
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError' || Date.now() >= deadline;
      lastFailureCode = timedOut ? 'timeout' : 'network';
      if (candidate.tier === 'byok') {
        byokError = timedOut ? 'delai-depasse' : 'erreur-reseau';
      } else {
        setProviderCooldown(candidate.poolKey);
      }
    }
  }

  return {
    data: null,
    source: 'protocol-local',
    model: 'protocol-qc-v1',
    aiMeta: byokError || lastFailureCode
      ? {
          ...(byokError ? { byokError, fallbackUsed: true } : {}),
          ...(lastFailureCode ? { lastFailureCode } : {}),
          ...(userAi && byokCandidate(userAi)?.zdrEnforced ? { zdrFallbackBlocked: true } : {}),
        }
      : null,
  };
}

/**
 * Test either the pharmacist's stateless BYOK config or the managed OpenCode Go default.
 * Never falls back silently when testing a supplied BYOK credential.
 */
export async function testAiConnection({
  env = null,
  userAi = null,
  fetchImpl = fetch,
  timeoutMs = 12_000,
} = {}) {
  const safeByok = userAi ? byokCandidate(userAi) : null;
  if (userAi && !safeByok) {
    return { ok: false, code: 'config-invalid', message: 'Clé API ou fournisseur invalide.' };
  }
  const candidate = safeByok || managedDefaultCandidate(env);
  if (!candidate) {
    return {
      ok: false,
      code: 'not-configured',
      message: 'Aucune clé OpenCode Go serveur ni clé personnelle configurée.',
    };
  }
  const started = Date.now();
  try {
    const result = await sendCandidateRequest(candidate, {
      messages: [
        { role: 'system', content: 'Return strict JSON only: {"ok":true}' },
        { role: 'user', content: '{"ping":true}' },
      ],
      effort: 'low',
      maxTokens: 512,
      disableThinking: true,
      timeoutMs,
      fetchImpl,
    });
    const latencyMs = Math.max(1, Date.now() - started);
    if (!result.ok) {
      return {
        ok: false,
        code: result.status === 401 || result.status === 403 ? 'auth-failed' : 'provider-error',
        provider: candidate.provider,
        model: candidate.model,
        status: result.status,
        message: result.status === 401 || result.status === 403
          ? 'Clé API refusée par le fournisseur.'
          : `Erreur du fournisseur (${result.status || 'réseau'}).`,
      };
    }
    return {
      ok: true,
      latencyMs,
      aiMeta: {
        provider: candidate.provider,
        providerLabel: candidate.label,
        model: candidate.model,
        modelDisplay: candidate.modelDisplay,
        tier: candidate.tier,
        noTraining: candidate.noTraining,
        zdrGuaranteed: candidate.zdrGuaranteed,
        zdrEnforced: Boolean(candidate.zdrEnforced),
        privacySummaryFr: candidate.privacySummaryFr,
      },
    };
  } catch (err) {
    return {
      ok: false,
      code: 'network-error',
      provider: candidate.provider,
      model: candidate.model,
      message: err?.name === 'TimeoutError' ? 'Délai d’attente dépassé.' : 'Connexion au fournisseur impossible.',
    };
  }
}

/**
 * Exchange an OpenRouter OAuth PKCE authorization code for a user-owned API key.
 */
export async function exchangeOpenRouterPkce({
  code,
  codeVerifier,
  fetchImpl = fetch,
  timeoutMs = 15_000,
} = {}) {
  const cleanCode = typeof code === 'string' ? code.trim() : '';
  const cleanVerifier = typeof codeVerifier === 'string' ? codeVerifier.trim() : '';
  if (!cleanCode || cleanCode.length > 512 || hasControlChars(cleanCode)) {
    return { ok: false, code: 'code-invalid' };
  }
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(cleanVerifier)) {
    return { ok: false, code: 'verifier-invalid' };
  }
  try {
    const { res, text } = await fetchResponseTextWithTimeout(fetchImpl, 'https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: cleanCode,
        code_verifier: cleanVerifier,
        code_challenge_method: 'S256',
      }),
    }, timeoutMs);
    if (!res?.ok) {
      return { ok: false, code: res?.status === 400 || res?.status === 401 ? 'exchange-rejected' : 'exchange-failed' };
    }
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    const key = typeof data?.key === 'string' ? data.key.trim() : '';
    if (key.length < 8 || hasControlChars(key)) {
      return { ok: false, code: 'exchange-invalid-key' };
    }
    return {
      ok: true,
      key,
      label: typeof data?.label === 'string' ? data.label.trim().slice(0, 80) : '',
    };
  } catch {
    return { ok: false, code: 'exchange-unavailable' };
  }
}

/**
 * Zero-secret status inventory for the dashboard Settings -> IA panel.
 */
export function getPublicAiStatus(env = null) {
  const managed = managedDefaultCandidate(env);
  const pool = configuredFallbackPool(env);
  const routingMode = String(env?.AI_ROUTING_MODE ?? '').trim().toLowerCase() === 'pool-first'
    ? 'pool-first'
    : 'opencode-first';
  const defaultModel = managed?.model || OPENCODE_GO_DEFAULT_MODEL;
  const dkgRagConfigured = Boolean(String(env?.PHARMASOINS_MCP_ORIGIN || env?.MCP_ORIGIN || env?.DKG_API_URL || '').trim());
  return {
    ok: true,
    defaultProvider: 'opencode-go',
    defaultProviderLabel: 'OpenCode Go',
    defaultModel,
    defaultModelDisplay: modelDisplayLabel('opencode-go', defaultModel),
    defaultConfigured: Boolean(managed),
    dkgRagConfigured,
    routingMode,
    fallbackPoolCount: pool.length,
    fallbackProviders: pool.map((p) => ({
      provider: p.provider,
      label: p.label,
      model: p.model,
      noTraining: p.noTraining,
      zdrGuaranteed: p.zdrGuaranteed,
    })),
    noTraining: true,
    zdrGuaranteed: false,
    privacySummaryFr: AI_PROVIDERS['opencode-go'].privacySummaryFr,
    providers: Object.values(AI_PROVIDERS).map((p) => ({
      id: p.id,
      label: p.label,
      defaultModel: p.defaultModel,
      noTraining: p.noTraining,
      zdrSupported: p.zdrSupported,
      zdrDefault: p.zdrDefault,
      zdrGuaranteed: p.zdrGuaranteed,
      privacySummaryFr: p.privacySummaryFr,
      curatedModels: p.curatedModels,
    })),
  };
}
