// Vertex AI — Montréal (Canada) provider adapter for Pharmasoins.
// Data residency is pinned to northamerica-northeast1. There is no global, US or EU
// fallback and no cross-provider fallback anywhere in this module.
// Edge/Worker compatible: Web Crypto + fetch only, zero npm dependencies.
// Never logs clinical text, prompts, responses or credentials.

import { getVertexAccessToken } from './vertex-auth.mjs';

export const VERTEX_REGION = 'northamerica-northeast1';
export const VERTEX_HOST = 'https://northamerica-northeast1-aiplatform.googleapis.com';
export const VERTEX_DEFAULT_MODEL = 'gemini-3.8-flash';

// Only models with a verified Montréal (northamerica-northeast1) regional endpoint.
export const ALLOWED_VERTEX_MONTREAL_MODELS = new Set([
  'gemini-3.8-flash',
  'gemini-3.5-flash',
]);

export const ALLOWED_THINKING_LEVELS = new Set(['LOW', 'MEDIUM', 'HIGH']);

/**
 * Normalize and validate a Vertex thinking level. `MINIMAL` is intentionally rejected:
 * gemini-3.8-flash returns HTTP 400 for it. Defaults to MEDIUM when unset.
 */
export function resolveThinkingLevel(value) {
  if (value === undefined || value === null || value === '') return 'MEDIUM';
  const norm = String(value).trim().toUpperCase();
  if (!ALLOWED_THINKING_LEVELS.has(norm)) {
    throw new Error(`Vertex Montreal: thinkingLevel "${value}" is not allowed (use LOW, MEDIUM, or HIGH).`);
  }
  return norm;
}

const IMAGE_DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i;

function isObj(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseImageDataUrl(url) {
  const match = IMAGE_DATA_URL_RE.exec(String(url ?? '').trim());
  if (!match) return null;
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  return { mimeType, data: match[2] };
}

function flattenContentToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n');
}

function makeRequestId() {
  const uuid = globalThis.crypto?.randomUUID;
  if (typeof uuid === 'function') return `vtx_${uuid.call(globalThis.crypto).replace(/-/g, '')}`;
  return `vtx_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Build the regional Vertex AI generateContent URL. Throws on an empty projectId or a
 * model outside ALLOWED_VERTEX_MONTREAL_MODELS — the region is never overridable.
 */
export function buildVertexMontrealUrl(projectId, modelId, stream = false) {
  const cleanProject = typeof projectId === 'string' ? projectId.trim() : '';
  if (!cleanProject) throw new Error('Vertex Montreal URL: missing projectId.');
  const cleanModel = typeof modelId === 'string' ? modelId.trim() : '';
  if (!ALLOWED_VERTEX_MONTREAL_MODELS.has(cleanModel)) {
    throw new Error(`Vertex Montreal URL: model "${cleanModel}" is not allowed in ${VERTEX_REGION}.`);
  }
  const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  return `${VERTEX_HOST}/v1/projects/${encodeURIComponent(cleanProject)}/locations/${VERTEX_REGION}/publishers/google/models/${encodeURIComponent(cleanModel)}:${method}`;
}

/**
 * Convert request input into a Vertex generateContent payload.
 * Supports a plain promptText or OpenAI-style messages (text + base64 image parts).
 * Deliberately omits tools/grounding/caching/storage fields.
 */
export function buildVertexPayload(req = {}) {
  const source = isObj(req) ? req : {};
  const systemParts = [];
  const contents = [];

  if (typeof source.systemInstruction === 'string' && source.systemInstruction.trim()) {
    systemParts.push(source.systemInstruction.trim());
  }

  const pushTurn = (role, parts) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts.push(...parts);
      return;
    }
    contents.push({ role, parts });
  };

  const hasPromptText = typeof source.promptText === 'string' && source.promptText.length > 0;
  const rawMessages = !hasPromptText && Array.isArray(source.messages) ? source.messages : [];

  if (hasPromptText) {
    pushTurn('user', [{ text: source.promptText }]);
  } else {
    for (const message of rawMessages) {
      if (message?.role === 'system') {
        const sysText = flattenContentToText(message?.content);
        if (sysText) systemParts.push(sysText);
        continue;
      }
      const role = message?.role === 'assistant' ? 'model' : 'user';
      const parts = [];
      if (typeof message?.content === 'string') {
        if (message.content) parts.push({ text: message.content });
      } else if (Array.isArray(message?.content)) {
        for (const part of message.content) {
          if (part?.type === 'text' && typeof part.text === 'string' && part.text) {
            parts.push({ text: part.text });
          } else if (part?.type === 'image_url') {
            const image = parseImageDataUrl(part?.image_url?.url);
            if (image) parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
          }
        }
      }
      pushTurn(role, parts);
    }
  }

  const safeContents = contents.length ? contents : [{ role: 'user', parts: [{ text: '{}' }] }];

  const rawTemperature = source.temperature;
  const temperature = rawTemperature === undefined || rawTemperature === null || rawTemperature === '' || !Number.isFinite(Number(rawTemperature))
    ? 0.2
    : Number(rawTemperature);
  const rawMaxTokens = source.maxOutputTokens;
  const maxOutputTokens = rawMaxTokens === undefined || rawMaxTokens === null || rawMaxTokens === '' || !Number.isFinite(Number(rawMaxTokens))
    ? 2048
    : Number(rawMaxTokens);

  const generationConfig = { temperature, maxOutputTokens };
  if (typeof source.responseMimeType === 'string' && source.responseMimeType) {
    generationConfig.responseMimeType = source.responseMimeType;
  }
  // thinkingLevel only — sending thinkingBudget alongside it triggers HTTP 400 on gemini-3.8-flash.
  const resolvedThinkingLevel = resolveThinkingLevel(source.thinkingLevel);
  generationConfig.thinkingConfig = {
    thinkingLevel: resolvedThinkingLevel,
    includeThoughts: false,
  };

  const payload = { contents: safeContents, generationConfig };
  if (systemParts.length) {
    payload.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };
  }
  return payload;
}

/**
 * Join the text parts of the first candidate, strictly excluding thought parts.
 * Thought-only responses yield '' so internal reasoning never leaks to callers.
 */
export function extractVertexText(payload) {
  const parts = Array.isArray(payload?.candidates?.[0]?.content?.parts)
    ? payload.candidates[0].content.parts
    : [];
  const answerParts = parts
    .filter((p) => typeof p?.text === 'string' && p.thought !== true)
    .map((p) => p.text);
  const usage = isObj(payload?.usageMetadata) ? payload.usageMetadata : {};
  return {
    text: answerParts.join(''),
    promptTokenCount: Number.isFinite(Number(usage.promptTokenCount)) ? Number(usage.promptTokenCount) : null,
    candidatesTokenCount: Number.isFinite(Number(usage.candidatesTokenCount)) ? Number(usage.candidatesTokenCount) : null,
  };
}

/**
 * Consume a Vertex SSE response body. Emits each text delta through `onDelta` and
 * resolves with the accumulated text. EOF is a clean finish (no need for `data: [DONE]`).
 */
export async function parseVertexSseStream(stream, onDelta) {
  if (!stream || typeof stream.getReader !== 'function') return '';
  const emit = typeof onDelta === 'function' ? onDelta : () => {};
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let sawDone = false;

  const consumeLine = (rawLine) => {
    const line = String(rawLine ?? '').replace(/\r$/, '');
    if (!line || line.startsWith(':')) return false;
    if (!line.startsWith('data:')) return false;
    const data = line.slice(5).trim();
    if (!data) return false;
    if (data === '[DONE]') return true;

    let chunk = null;
    try {
      chunk = JSON.parse(data);
    } catch {
      return false;
    }
    const parts = Array.isArray(chunk?.candidates?.[0]?.content?.parts)
      ? chunk.candidates[0].content.parts
      : [];
    const text = parts
      .filter((p) => typeof p?.text === 'string' && p.thought !== true)
      .map((p) => p.text)
      .join('');
    if (!text) return false;
    accumulated += text;
    try {
      emit(text);
    } catch {
      /* consumer errors never break the stream */
    }
    return false;
  };

  try {
    readLoop:
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (consumeLine(line)) {
          sawDone = true;
          break readLoop;
        }
      }
    }
    if (!sawDone) {
      buffer += decoder.decode();
      if (buffer) consumeLine(buffer);
    }
  } finally {
    if (sawDone) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
    }
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return accumulated;
}

export function extractSafeVertexErrorMeta(status, rawText) {
  let body = null;
  try {
    body = rawText ? JSON.parse(String(rawText)) : null;
  } catch {
    body = null;
  }
  const first = Array.isArray(body) ? body[0] : body;
  const err = isObj(first?.error) ? first.error : isObj(first) ? first : null;

  const rawCode = Number(err?.code);
  const googleCode = err && err.code !== undefined && err.code !== null && err.code !== '' && Number.isFinite(rawCode)
    ? rawCode
    : null;

  const rawStatus = typeof err?.status === 'string' ? err.status.trim() : '';
  const googleStatus = /^[A-Z0-9_]{1,40}$/.test(rawStatus) ? rawStatus : null;

  const details = Array.isArray(err?.details) ? err.details : [];
  const googleReasons = [];
  const fieldViolations = [];
  for (const detail of details) {
    if (!isObj(detail)) continue;
    const reason = typeof detail.reason === 'string' ? detail.reason.trim() : '';
    if (googleReasons.length < 3 && /^[A-Z0-9_.-]{1,64}$/.test(reason)) {
      googleReasons.push(reason);
    }
    if (Array.isArray(detail.fieldViolations)) {
      for (const fv of detail.fieldViolations) {
        const field = typeof fv?.field === 'string' ? fv.field.trim() : '';
        if (fieldViolations.length < 5 && /^[A-Za-z0-9_.\[\]-]{1,80}$/.test(field)) {
          fieldViolations.push(field);
        }
      }
    }
  }

  const msg = typeof err?.message === 'string' ? err.message : '';
  let schemaHint = null;
  const unknownMatch = /Unknown name "([A-Za-z0-9_]{1,40})"/.exec(msg);
  const invalidMatch = /Invalid value at '([A-Za-z0-9_.\[\]-]{1,60})'/.exec(msg);
  const permMatch = /Permission '([A-Za-z0-9_.-]{1,80})' denied/.exec(msg);
  if (unknownMatch) schemaHint = `unknown_field:${unknownMatch[1]}`;
  else if (invalidMatch) schemaHint = `invalid_field:${invalidMatch[1]}`;
  else if (permMatch) schemaHint = `denied_permission:${permMatch[1]}`;
  else if (/was not found/i.test(msg)) schemaHint = 'model_or_resource_not_found';
  else if (/API has not been used|is disabled/i.test(msg)) schemaHint = 'api_disabled';
  else if (/billing/i.test(msg)) schemaHint = 'billing_issue';
  else if (/thinking/i.test(msg)) schemaHint = 'thinking_config_rejected';

  return {
    googleCode: googleCode ?? (Number.isFinite(Number(status)) && Number(status) > 0 ? null : null),
    googleStatus,
    googleReasons,
    fieldViolations,
    schemaHint,
  };
}

function unavailable(meta, status, retryable = true, error = 'VERTEX_MONTREAL_UNAVAILABLE') {
  return {
    configured: true,
    ok: false,
    status,
    error,
    region: VERTEX_REGION,
    retryable,
    meta,
  };
}

/**
 * Invoke Vertex AI in Montréal. Server-side only (service-account OAuth2).
 * Returns safe, non-PHI metadata only; clinical content never reaches a log line.
 */
export async function invokeVertexMontreal({
  env = null,
  modelId = null,
  messages = [],
  systemInstruction = '',
  promptText = '',
  temperature = 0.2,
  maxOutputTokens = 2048,
  responseMimeType = 'application/json',
  thinkingLevel = 'MEDIUM',
  timeoutMs = 35000,
  fetchImpl = fetch,
} = {}) {
  const requestedRegion = typeof env?.VERTEX_REGION === 'string' ? env.VERTEX_REGION.trim() : '';
  if (requestedRegion && requestedRegion !== VERTEX_REGION) {
    // Fail closed: never route outside the Montréal region.
    return {
      configured: false,
      ok: false,
      error: 'VERTEX_REGION_MISMATCH',
      region: VERTEX_REGION,
      retryable: false,
    };
  }

  const projectId = typeof env?.VERTEX_PROJECT_ID === 'string' ? env.VERTEX_PROJECT_ID.trim() : '';
  const clientEmail = typeof env?.GCP_CLIENT_EMAIL === 'string' ? env.GCP_CLIENT_EMAIL.trim() : '';
  const privateKey = typeof env?.GCP_PRIVATE_KEY === 'string' ? env.GCP_PRIVATE_KEY.trim() : '';
  const envModel = typeof env?.VERTEX_MODEL_ID === 'string' ? env.VERTEX_MODEL_ID.trim() : '';

  if (!projectId || !clientEmail || !privateKey) {
    return { configured: false, ok: false };
  }

  const model = String(modelId || envModel || VERTEX_DEFAULT_MODEL).trim();
  const requestId = makeRequestId();
  const startedAt = Date.now();

  let url;
  try {
    url = buildVertexMontrealUrl(projectId, model, false);
  } catch {
    return {
      configured: true,
      ok: false,
      status: 400,
      error: 'VERTEX_MODEL_INVALID',
      region: VERTEX_REGION,
      retryable: false,
      meta: { requestId, provider: 'vertex-montreal', region: VERTEX_REGION, model, status: 400, latencyMs: 0, tokenUsage: null },
    };
  }

  const effectiveThinkingLevel = (() => {
    try {
      return resolveThinkingLevel(thinkingLevel);
    } catch {
      return null;
    }
  })();

  if (effectiveThinkingLevel === null) {
    // Fail closed before any network call, without touching credentials.
    return {
      configured: true,
      ok: false,
      status: 400,
      error: 'VERTEX_THINKING_LEVEL_INVALID',
      region: VERTEX_REGION,
      retryable: false,
      meta: {
        requestId,
        provider: 'vertex-montreal',
        region: VERTEX_REGION,
        model,
        status: 400,
        latencyMs: 0,
        tokenUsage: null,
      },
    };
  }

  const payload = buildVertexPayload({
    systemInstruction,
    promptText,
    messages,
    temperature,
    maxOutputTokens,
    responseMimeType,
    thinkingLevel: effectiveThinkingLevel,
  });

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

  let res = null;
  let text = '';
  let stage = 'oauth';
  try {
    const accessToken = await getVertexAccessToken(
      { projectId, clientEmail, privateKey },
      { fetchImpl },
    );
    stage = 'vertex_fetch';
    const networkRes = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      ...(controller ? { signal: controller.signal } : {}),
    });
    res = networkRes;
    text = typeof networkRes?.text === 'function' ? await networkRes.text() : '';
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    if (fetchImpl === fetch) {
      const msg = typeof err?.message === 'string' ? err.message : '';
      const oauthMatch = stage === 'oauth' ? /^Vertex (?:auth|OAuth)[^.\r\n]{0,80}/.exec(msg) : null;
      const reason = timedOut
        ? 'timeout'
        : stage === 'oauth'
          ? (oauthMatch ? oauthMatch[0] : 'oauth_error')
          : String(err?.name || 'FetchError').slice(0, 40);
      console.warn(JSON.stringify({
        event: 'vertex_montreal_failure',
        stage,
        requestId,
        provider: 'vertex-montreal',
        region: VERTEX_REGION,
        model,
        status: timedOut ? 504 : 502,
        latencyMs,
        reason,
      }));
    }
    return unavailable(
      { requestId, provider: 'vertex-montreal', region: VERTEX_REGION, model, status: timedOut ? 504 : 502, latencyMs, tokenUsage: null },
      timedOut ? 504 : 502,
      true,
    );
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
  }

  const latencyMs = Math.max(1, Date.now() - startedAt);
  const status = Number(res?.status) || 0;

  if (!res?.ok) {
    if (fetchImpl === fetch) {
      const errMeta = extractSafeVertexErrorMeta(status, text);
      console.warn(JSON.stringify({
        event: 'vertex_montreal_failure',
        stage: 'vertex_http',
        requestId,
        provider: 'vertex-montreal',
        region: VERTEX_REGION,
        model,
        status,
        latencyMs,
        ...errMeta,
      }));
    }
    const meta = { requestId, provider: 'vertex-montreal', region: VERTEX_REGION, model, status: status || 503, latencyMs, tokenUsage: null };
    if (status === 429) return unavailable(meta, 429, true);
    if (status >= 500 || status === 0) return unavailable(meta, 503, true);
    return unavailable(meta, status || 400, false, 'VERTEX_MONTREAL_REQUEST_REJECTED');
  }

  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!isObj(parsed)) {
    const meta = { requestId, provider: 'vertex-montreal', region: VERTEX_REGION, model, status: 502, latencyMs, tokenUsage: null };
    return unavailable(meta, 502, true, 'VERTEX_MONTREAL_BAD_RESPONSE');
  }

  const extracted = extractVertexText(parsed);
  const tokenUsage = {
    promptTokenCount: extracted.promptTokenCount,
    candidatesTokenCount: extracted.candidatesTokenCount,
  };
  const meta = { requestId, provider: 'vertex-montreal', region: VERTEX_REGION, model, status: 200, latencyMs, tokenUsage };

  return {
    configured: true,
    ok: true,
    status: 200,
    text: extracted.text,
    model,
    region: VERTEX_REGION,
    requestId,
    latencyMs,
    tokenUsage,
    meta,
  };
}
