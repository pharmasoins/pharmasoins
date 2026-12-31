// Server-side zero-PHI clinical & operational chat handler for Pharmasoins AI Assistant tab.
// Routes through CQL Canada direct (direct.api.cql.ca/v1, ZDR, CA-BC hardware) with strict
// model/reasoning-effort allowlists, PII rejection, forbidden-tool blocking, and optional
// zero-PII Pharmasoins DKG/MCP Quebec clinical knowledge grounding.

import {
  ALLOWED_CQL_MODELS,
  ALLOWED_CQL_REASONING_EFFORTS,
  CQL_DEFAULT_COMPLEX_EFFORT,
  CQL_DEFAULT_COMPLEX_MODEL,
  CQL_REGION,
  invokeCqlChatCompletion,
  readCqlEnv,
  stripThinkingAndFences,
} from './cql-provider.mjs';
import { fetchClinicalKnowledgeContext, screenAllergiesLocally } from './dkg-rag.mjs';
import { buildGroundingTraceAllowlist, validateGroundedClinicalOutput } from './clinical-output-validator.mjs';
import { scrubTextForAi } from './ai-clinical.mjs';
import { scanPublicModePii } from './pii-guard.mjs';

const ALLOWED_ROLES = new Set(['system', 'user', 'assistant']);
const HARD_PII_KINDS = new Set(['ramq', 'sin', 'email', 'phone', 'postal']);
const MAX_MESSAGES = 24;
const MAX_SYSTEM_CHARS = 24_000;
const MAX_TURN_CHARS = 6_000;

function cleanStr(v, max = 500) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function isLikelyClinicalPrompt(text) {
  const s = String(text || '').toLowerCase();
  if (s.length < 6) return false;
  return /\b(?:dose|posologie|clcr|dfge|egfr|crcl|r[eé]nal|h[eé]patique|interaction|allergie|p[eé]nicilline|b[eê]ta-?lactame|c[eé]falex|cephalex|grossesse|allaitement|p[eé]diatri|pl\s*67|loi\s*31|loi\s*67|inesss|opq|ramq|facturation|r[eè]gle\s*\d+|code\s+d['’]acte|prolongation|ajustement|substitu|vaccin|piq|shingrix|zona|cystite|uti|urinaire|sinusite|otite|pharyngite|strep|cou|contraception|apixaban|eliquis|warfarine|rni|inr|metformine|statine|antibiotique|cortico|asthme|mpoc|diab[eè]te|ozempic|hta|hypertension|antiviral|paxlovid|valacyclovir|nitrofuranto|amoxicilline|doxycycline|sadmans|chum-?\d*|optilab|rappel|din\b|migraine|goutte|acn[eé]|ecz[eé]ma|rgo|reflux|voyage|effets?\s+secondaires?|contre-?indication|protocole|ligne\s+directrice|guideline)\b/i.test(s);
}

async function deriveChatCacheKey(model, messages, salt = '') {
  try {
    const subtle = globalThis?.crypto?.subtle;
    if (!subtle || typeof TextEncoder !== 'function') return null;
    const sys = (Array.isArray(messages) ? messages : [])
      .filter((m) => m && m.role === 'system' && typeof m.content === 'string')
      .map((m) => m.content.trim())
      .filter(Boolean)
      .join('\n');
    if (!sys) return null;
    const seed = `ps-chat-v1${salt ? `|${salt}` : ''}|${String(model || '')}|${sys.slice(0, 4096)}`;
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(seed));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  } catch {
    return null;
  }
}

/**
 * Multi-turn Zero-PHI chat completion for the pharmacist AI Assistant tab.
 */
export async function chatClinicalAssistant(body, { env = null, fetchImpl = fetch } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, code: 'body-invalid', message: 'Requête JSON invalide.' };
  }

  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  if (rawMessages.length === 0 || rawMessages.length > MAX_MESSAGES) {
    return { ok: false, code: 'messages-invalid', message: 'Liste de messages invalide (1 à 24 messages).' };
  }

  const sanitizedMessages = [];
  for (const m of rawMessages) {
    if (!m || typeof m !== 'object') {
      return { ok: false, code: 'messages-invalid', message: 'Format de message invalide.' };
    }
    const role = cleanStr(m.role, 16).toLowerCase();
    if (!ALLOWED_ROLES.has(role)) {
      return { ok: false, code: 'messages-invalid', message: 'Rôle de message non autorisé.' };
    }
    const maxLen = role === 'system' ? MAX_SYSTEM_CHARS : MAX_TURN_CHARS;
    const content = typeof m.content === 'string' ? m.content.trim().slice(0, maxLen) : '';
    if (!content) continue;
    sanitizedMessages.push({ role, content });
  }
  if (!sanitizedMessages.some((m) => m.role === 'user')) {
    return { ok: false, code: 'messages-invalid', message: 'Au moins un message utilisateur est requis.' };
  }

  // Defense-in-depth Loi 25 / LRSSS: refuse unambiguous direct patient identifiers on the wire.
  const piiScan = scanPublicModePii({ messages: sanitizedMessages });
  const hardPii = (piiScan?.categories ?? []).filter((c) => HARD_PII_KINDS.has(c));
  if (hardPii.length > 0) {
    return {
      ok: false,
      code: 'pii-detected',
      categories: hardPii,
      message: 'Requête refusée : retirez les identifiants directs (NAM/RAMQ, téléphone, courriel, code postal) avant d’utiliser le relais IA.',
    };
  }

  const cfg = readCqlEnv(env);
  const requestedModel = cleanStr(body.model, 80);
  const model = requestedModel && ALLOWED_CQL_MODELS.includes(requestedModel)
    ? requestedModel
    : (ALLOWED_CQL_MODELS.includes(cfg.complexModel) ? cfg.complexModel : CQL_DEFAULT_COMPLEX_MODEL);

  const requestedEffort = cleanStr(body.reasoningEffort, 16).toLowerCase();
  const reasoningEffort = ALLOWED_CQL_REASONING_EFFORTS.includes(requestedEffort)
    ? requestedEffort
    : (ALLOWED_CQL_REASONING_EFFORTS.includes(cfg.complexEffort) ? cfg.complexEffort : CQL_DEFAULT_COMPLEX_EFFORT);

  const temperature = Number.isFinite(Number(body.temperature))
    ? Math.max(0, Math.min(1, Number(body.temperature)))
    : 0.15;
  const language = cleanStr(body.language, 12).toLowerCase().startsWith('en') ? 'en' : 'fr';

  const latestUserText = [...sanitizedMessages].reverse().find((m) => m.role === 'user')?.content || '';
  const wantClinicalRag = body.includeClinicalRag !== false && isLikelyClinicalPrompt(latestUserText);

  let clinicalReferences = [];
  let allergyScreening = null;
  let ragContextBlock = '';
  let dkgResult = null;

  if (wantClinicalRag) {
    const allergies = Array.isArray(body.allergies) ? body.allergies.slice(0, 8) : [];
    const medications = Array.isArray(body.medications) ? body.medications.slice(0, 12) : [];
    if (allergies.length > 0) {
      allergyScreening = screenAllergiesLocally({
        allergies,
        medications,
        query: latestUserText,
        language,
      });
    }
    try {
      const dkg = await fetchClinicalKnowledgeContext({
        task: 'evaluation',
        scrubbed: {
          motif: scrubTextForAi(latestUserText, 320, []),
          allergies,
          medications,
          locale: language,
        },
        env,
        fetchImpl,
        timeoutMs: 4500,
      });
      dkgResult = dkg;
      if (dkg?.promptBlock) {
        const serialized = typeof dkg.promptBlock === 'string'
          ? dkg.promptBlock
          : JSON.stringify(dkg.promptBlock);
        ragContextBlock = serialized.slice(0, 5000);
      }
      if (Array.isArray(dkg?.citations) && dkg.citations.length > 0) {
        clinicalReferences = dkg.citations.slice(0, 8).map((c) => ({
          id: cleanStr(c.id, 80),
          title: cleanStr(c.title || c.label, 180),
          source: cleanStr(c.source || c.sourceDocument || c.organization, 140),
          date: cleanStr(c.date || c.publishedDate, 32),
          url: cleanStr(c.url, 300),
          verified: Boolean(c.humanVerified),
        }));
      }
    } catch {
      // Fail-open: clinical chat stays functional even if DKG/MCP is unreachable.
    }
  }

  // Defense-in-depth scrubbing on user turns + keep system prompt static for CQL KV prefix caching
  // by attaching per-turn RAG context to the latest user message instead of mutating the system prompt.
  const outboundMessages = sanitizedMessages.map((m) => ({
    role: m.role,
    content: m.role === 'user' ? (scrubTextForAi(m.content, MAX_TURN_CHARS, []) || m.content) : m.content,
  }));
  if (ragContextBlock || allergyScreening?.alerts?.length) {
    const extraBlocks = [];
    if (ragContextBlock) {
      extraBlocks.push(`RÉFÉRENCES CLINIQUES QUÉBEC (DKG / OPQ / INESSS / RAMQ — VÉRIFIER À LA SOURCE ; ne jamais fusionner practiceNotes anecdotiques avec les règles officielles) :\n${ragContextBlock}`);
    }
    if (allergyScreening?.alerts?.length) {
      extraBlocks.push(`ALERTES ALLERGIES LOCALES (INESSS 2025) :\n${allergyScreening.alerts.map((a) => `- ${a.message}`).join('\n')}`);
    }
    let lastUserIdx = -1;
    for (let i = outboundMessages.length - 1; i >= 0; i -= 1) {
      if (outboundMessages[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx >= 0) {
      outboundMessages[lastUserIdx] = {
        role: 'user',
        content: `${outboundMessages[lastUserIdx].content}\n\n${extraBlocks.join('\n\n')}`,
      };
    } else {
      outboundMessages.push({ role: 'user', content: extraBlocks.join('\n\n') });
    }
  }

  const promptCacheKey = await deriveChatCacheKey(model, outboundMessages, cfg.cacheScopeSalt);
  const res = await invokeCqlChatCompletion({
    env,
    messages: outboundMessages,
    model,
    reasoningEffort,
    temperature,
    maxTokens: Math.min(4096, cfg.maxTokensComplex || 4096),
    jsonMode: false,
    ...(promptCacheKey ? { promptCacheKey } : {}),
    timeoutMs: model === 'DeepSeek-V4.1-Flash-1214' || reasoningEffort === 'high' || reasoningEffort === 'xhigh'
      ? cfg.deepTimeoutMs
      : cfg.requestTimeoutMs,
    fetchImpl,
  });

  if (!res.configured) {
    return {
      ok: false,
      configured: false,
      code: 'cql-not-configured',
      message: 'CQL Canada n’est pas configuré sur ce serveur local. Configurez votre clé CQL ou un serveur local (Ollama / LM Studio) dans Paramètres.',
      clinicalReferences,
      allergyScreening,
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      configured: true,
      code: res.error || 'cql-failed',
      aiUnavailable: {
        status: res.status === 429 ? 429 : (res.status === 502 ? 502 : 503),
        region: CQL_REGION,
        retryable: res.retryable !== false,
      },
      clinicalReferences,
      allergyScreening,
    };
  }

  if (typeof env?.__recordUsage === 'function' && res.tokenUsage) {
    env.__recordUsage({
      model: res.model || model,
      provider: 'cql',
      ...res.tokenUsage,
    });
  }

  const rawCleanText = stripThinkingAndFences(res.text || '');
  let finalText = rawCleanText;
  let groundingValidation = null;
  if (wantClinicalRag && rawCleanText) {
    const allowlist = buildGroundingTraceAllowlist({
      mcpTrace: dkgResult?.mcpTrace ?? null,
      dkgPromptBlock: dkgResult?.promptBlock ?? null,
      scrubbed: { motif: latestUserText, locale: language },
    });
    const validated = validateGroundedClinicalOutput(rawCleanText, allowlist, { locale: language });
    finalText = validated.text;
    groundingValidation = {
      unverifiedCount: validated.unverifiedItems.length,
      unverifiedItems: validated.unverifiedItems,
      injectedSafetyNotices: validated.injectedSafetyNotices,
    };
  }

  return {
    ok: true,
    configured: true,
    provider: 'cql',
    region: CQL_REGION,
    model: res.model || model,
    reasoningEffort,
    text: finalText,
    clinicalReferences,
    allergyScreening,
    ...(groundingValidation ? { groundingValidation } : {}),
    tokenUsage: res.tokenUsage || null,
    latencyMs: res.latencyMs || 0,
  };
}
