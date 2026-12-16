// AWS Bedrock — Canada (ca-central-1 Montréal + ca-west-1 Calgary via ca.* profiles).
// Strict Canadian data residency: zero global/US/EU routing, zero cross-provider fallback inside
// this module, and zero npm dependencies (native Web Crypto SigV4 + fetch only).
// Account-level Zero Data Retention (mode = none), logging OFF, HIPAA BAA.
// Never logs clinical text, prompts, responses, or AWS credentials.

export const BEDROCK_REGION = 'ca-central-1';
export const BEDROCK_HOST = 'https://bedrock-runtime.ca-central-1.amazonaws.com';
export const BEDROCK_DEFAULT_MODEL = 'ca.amazon.nova-lite-v1:0';
export const BEDROCK_NOVA_LITE_MAX_TOKENS = 5000;

// Only verified AWS Canada geographic inference profiles (ca-central-1 Montréal / ca-west-1 Calgary).
export const ALLOWED_BEDROCK_CANADA_MODELS = new Set([
  'ca.amazon.nova-lite-v1:0',
  'ca.anthropic.claude-haiku-5-5',
  'ca.anthropic.claude-sonnet-5-5',
]);

// Single-region Montréal-only (ca-central-1) direct model IDs for strict Quebec-only inference
// when BEDROCK_STRICT_MONTREAL=true (blocks ca.* Calgary cross-region routing).
export const BEDROCK_MONTREAL_DEFAULT_MODEL = 'anthropic.claude-haiku-5-5';
export const ALLOWED_BEDROCK_MONTREAL_MODELS = new Set([
  'amazon.nova-lite-v1:0',
  'anthropic.claude-haiku-5-5',
  'anthropic.claude-haiku-5-5-v1:0',
  'anthropic.claude-sonnet-5-5',
  'anthropic.claude-sonnet-5-5-v1:0',
]);

export function isBedrockStrictMontreal(env = null) {
  return String(env?.BEDROCK_STRICT_MONTREAL ?? '').trim().toLowerCase() === 'true';
}

export const ALLOWED_THINKING_LEVELS = new Set(['LOW', 'MEDIUM', 'HIGH']);

const IMAGE_DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,([A-Za-z0-9+/=]+)$/i;
const UTF8_ENCODER = new TextEncoder();

function isObj(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function awsUriEncode(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

async function sha256Hex(data) {
  const bytes = typeof data === 'string' ? UTF8_ENCODER.encode(data) : data;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return toHex(new Uint8Array(digest));
}

async function hmacSha256(keyBytesOrStr, messageStr) {
  const rawKey = typeof keyBytesOrStr === 'string' ? UTF8_ENCODER.encode(keyBytesOrStr) : keyBytesOrStr;
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, UTF8_ENCODER.encode(messageStr));
  return new Uint8Array(sig);
}

function parseImageDataUrl(url) {
  const match = IMAGE_DATA_URL_RE.exec(String(url ?? '').trim());
  if (!match) return null;
  const rawMime = match[1].toLowerCase();
  const format = rawMime === 'image/jpg' ? 'jpeg' : rawMime.slice('image/'.length);
  return { format, bytes: match[2] };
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
  if (typeof uuid === 'function') return `brk_${uuid.call(globalThis.crypto).replace(/-/g, '')}`;
  return `brk_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Normalize and validate a reasoning effort / thinking level.
 * Defaults to MEDIUM when unset; fails closed on invalid values.
 */
export function resolveBedrockThinkingLevel(value) {
  if (value === undefined || value === null || value === '') return 'MEDIUM';
  const norm = String(value).trim().toUpperCase();
  if (!ALLOWED_THINKING_LEVELS.has(norm)) {
    throw new Error(`Bedrock Canada: thinkingLevel "${value}" is not allowed (use LOW, MEDIUM, or HIGH).`);
  }
  return norm;
}

/**
 * Build the regional Bedrock Converse API URL. Fails closed on empty, unlisted,
 * or non-Canadian geographic inference profile IDs (e.g., us.*, eu.*, global.*).
 * When strictMontreal is true, only direct ca-central-1 single-region model IDs are accepted
 * (blocking ca.* cross-region Calgary failover).
 */
export function buildBedrockConverseUrl(modelId, { strictMontreal = false } = {}) {
  const cleanModel = typeof modelId === 'string' ? modelId.trim() : '';
  const allowed = strictMontreal
    ? Boolean(cleanModel) && !cleanModel.startsWith('ca.') && ALLOWED_BEDROCK_MONTREAL_MODELS.has(cleanModel)
    : Boolean(cleanModel) && cleanModel.startsWith('ca.') && ALLOWED_BEDROCK_CANADA_MODELS.has(cleanModel);
  if (!allowed) {
    throw new Error(
      `Bedrock Canada URL: model "${cleanModel}" is not allowed in ${BEDROCK_REGION}${strictMontreal ? ' (strict Montreal mode)' : ''}.`,
    );
  }
  return `${BEDROCK_HOST}/model/${encodeURIComponent(cleanModel)}/converse`;
}

/**
 * Compute AWS Signature Version 4 (SigV4) authorization headers using native Web Crypto.
 * Applies SigV4 double URI-encoding on canonical URI path segments so colons in model IDs
 * (e.g., ca.amazon.nova-lite-v1:0 -> %3A in HTTP URL -> %253A in canonical URI) sign cleanly.
 */
export async function signAwsRequest({
  method = 'POST',
  url,
  region = BEDROCK_REGION,
  service = 'bedrock',
  accessKeyId,
  secretAccessKey,
  body = '',
  date = new Date(),
} = {}) {
  const cleanRegion = String(region ?? '').trim();
  if (cleanRegion !== BEDROCK_REGION) {
    throw new Error(`Bedrock SigV4: region "${cleanRegion}" is not allowed (must be ${BEDROCK_REGION}).`);
  }
  const cleanService = String(service ?? '').trim();
  if (!cleanService) {
    throw new Error('Bedrock SigV4: missing service name.');
  }
  const cleanKeyId = String(accessKeyId ?? '').trim();
  const cleanSecret = String(secretAccessKey ?? '').trim();
  if (!cleanKeyId || !cleanSecret) {
    throw new Error('Bedrock SigV4: missing AWS credentials.');
  }
  if (typeof url !== 'string' || !url.trim()) {
    throw new Error('Bedrock SigV4: missing request URL.');
  }

  const parsedUrl = new URL(url.trim());
  const dt = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(dt.getTime())) {
    throw new Error('Bedrock SigV4: invalid date.');
  }
  const amzDate = dt.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);

  const rawSegments = (parsedUrl.pathname || '/').split('/');
  const canonicalSegments = rawSegments.map((seg) => {
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      decoded = seg;
    }
    return awsUriEncode(awsUriEncode(decoded));
  });
  let canonicalUri = canonicalSegments.join('/');
  if (!canonicalUri.startsWith('/')) canonicalUri = `/${canonicalUri}`;

  const queryPairs = [];
  for (const [k, v] of parsedUrl.searchParams.entries()) {
    queryPairs.push([awsUriEncode(k), awsUriEncode(v)]);
  }
  queryPairs.sort((a, b) => (
    a[0] === b[0]
      ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)
      : (a[0] < b[0] ? -1 : 1)
  ));
  const canonicalQueryString = queryPairs.map(([k, v]) => `${k}=${v}`).join('&');

  const bodyText = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  const payloadHash = await sha256Hex(bodyText);
  const hostHeader = parsedUrl.host.toLowerCase();

  const canonicalHeaders = `host:${hostHeader}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    String(method || 'POST').toUpperCase(),
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${cleanRegion}/${cleanService}/aws4_request`;
  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join('\n');

  const kDate = await hmacSha256(`AWS4${cleanSecret}`, dateStamp);
  const kRegion = await hmacSha256(kDate, cleanRegion);
  const kService = await hmacSha256(kRegion, cleanService);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  const authorization = `AWS4-HMAC-SHA256 Credential=${cleanKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    headers: {
      host: hostHeader,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      authorization,
    },
    signedHeaders,
    canonicalUri,
    amzDate,
    credentialScope,
    payloadHash,
  };
}

/**
 * Convert normalized chat messages or promptText into an AWS Bedrock Converse payload.
 * Never sends cachePoint, guardrailConfig, toolConfig, or performanceConfig.
 */
export function buildBedrockConversePayload(req = {}) {
  const source = isObj(req) ? req : {};
  const modelId = String(source.modelId ?? BEDROCK_DEFAULT_MODEL).trim();
  const systemParts = [];
  const converseMessages = [];

  if (typeof source.systemInstruction === 'string' && source.systemInstruction.trim()) {
    systemParts.push(source.systemInstruction.trim());
  }

  const pushTurn = (role, contentBlocks) => {
    if (!contentBlocks.length) return;
    const last = converseMessages[converseMessages.length - 1];
    if (last && last.role === role) {
      last.content.push(...contentBlocks);
      return;
    }
    converseMessages.push({ role, content: contentBlocks });
  };

  const hasPromptText = typeof source.promptText === 'string' && source.promptText.length > 0;
  const rawMessages = !hasPromptText && Array.isArray(source.messages) ? source.messages : [];

  if (hasPromptText) {
    pushTurn('user', [{ text: source.promptText }]);
  } else {
    for (const message of rawMessages) {
      if (message?.role === 'system') {
        const sysText = flattenContentToText(message?.content);
        if (sysText.trim()) systemParts.push(sysText.trim());
        continue;
      }
      const role = message?.role === 'assistant' ? 'assistant' : 'user';
      const contentBlocks = [];
      if (typeof message?.content === 'string') {
        if (message.content) contentBlocks.push({ text: message.content });
      } else if (Array.isArray(message?.content)) {
        for (const part of message.content) {
          if (part?.type === 'text' && typeof part.text === 'string' && part.text) {
            contentBlocks.push({ text: part.text });
          } else if (part?.type === 'image_url') {
            const image = parseImageDataUrl(part?.image_url?.url);
            if (image) {
              contentBlocks.push({
                image: {
                  format: image.format,
                  source: { bytes: image.bytes },
                },
              });
            }
          }
        }
      }
      pushTurn(role, contentBlocks);
    }
  }

  if (converseMessages.length === 0) {
    converseMessages.push({ role: 'user', content: [{ text: '{}' }] });
  } else if (converseMessages[0].role !== 'user') {
    converseMessages.unshift({ role: 'user', content: [{ text: '{}' }] });
  }

  const rawTemperature = source.temperature;
  const temperature = rawTemperature === undefined || rawTemperature === null || rawTemperature === '' || !Number.isFinite(Number(rawTemperature))
    ? 0.2
    : Number(rawTemperature);
  const rawMaxTokens = source.maxOutputTokens;
  let maxTokens = rawMaxTokens === undefined || rawMaxTokens === null || rawMaxTokens === '' || !Number.isFinite(Number(rawMaxTokens)) || Number(rawMaxTokens) <= 0
    ? 2048
    : Math.floor(Number(rawMaxTokens));

  // Amazon Nova Lite rejects maxTokens > 5120 with HTTP 400 ValidationException; clamp on HIGH tasks.
  if (modelId.includes('amazon.nova-lite')) {
    maxTokens = Math.min(maxTokens, BEDROCK_NOVA_LITE_MAX_TOKENS);
  }

  const resolvedThinkingLevel = resolveBedrockThinkingLevel(source.thinkingLevel);

  const payload = {
    messages: converseMessages,
    inferenceConfig: {
      temperature,
      maxTokens,
    },
  };

  if (systemParts.length > 0) {
    payload.system = [{ text: systemParts.join('\n\n') }];
  }

  if (modelId.includes('anthropic.claude-')) {
    payload.additionalModelRequestFields = {
      output_config: {
        effort: resolvedThinkingLevel.toLowerCase(),
      },
    };
  }

  return payload;
}

/**
 * Extract only visible text blocks from a Bedrock Converse response.
 * Any reasoningContent blocks are stripped so chain-of-thought never leaks to callers.
 */
export function extractBedrockText(payload) {
  const blocks = Array.isArray(payload?.output?.message?.content)
    ? payload.output.message.content
    : [];
  const textParts = blocks
    .filter((block) => block && !block.reasoningContent && typeof block.text === 'string')
    .map((block) => block.text);
  const usage = isObj(payload?.usage) ? payload.usage : {};
  return {
    text: textParts.join(''),
    promptTokenCount: Number.isFinite(Number(usage.inputTokens)) ? Number(usage.inputTokens) : null,
    candidatesTokenCount: Number.isFinite(Number(usage.outputTokens)) ? Number(usage.outputTokens) : null,
  };
}

/**
 * Extract strictly sanitized, non-PHI error metadata from a Bedrock HTTP error response.
 * Raw upstream messages and request contents are never echoed.
 */
export function extractSafeBedrockErrorMeta(status, rawText, errorTypeHeader = '') {
  let body = null;
  try {
    body = rawText ? JSON.parse(String(rawText)) : null;
  } catch {
    body = null;
  }
  const headerToken = typeof errorTypeHeader === 'string'
    ? errorTypeHeader.split(':')[0].trim()
    : '';
  const bodyType = typeof body?.__type === 'string'
    ? body.__type.split('#').pop().split(':')[0].trim()
    : typeof body?.code === 'string'
      ? body.code.trim()
      : typeof body?.error?.code === 'string'
        ? body.error.code.trim()
        : '';
  const candidateType = headerToken || bodyType;
  const awsErrorType = /^[A-Za-z0-9_.:-]{1,80}$/.test(candidateType) ? candidateType : null;

  const msg = typeof body?.message === 'string' ? body.message : '';
  const combined = `${awsErrorType || ''} ${msg}`;
  let schemaHint = null;
  if (/AccessDeniedException/i.test(combined)) schemaHint = 'access_denied';
  else if (/ThrottlingException/i.test(combined)) schemaHint = 'throttling';
  else if (/ValidationException/i.test(combined)) schemaHint = 'validation_error';
  else if (/InvalidSignatureException/i.test(combined)) schemaHint = 'invalid_signature';
  else if (/ModelTimeoutException/i.test(combined)) schemaHint = 'model_timeout';
  else if (/ServiceUnavailableException/i.test(combined)) schemaHint = 'service_unavailable';
  else if (/ResourceNotFoundException/i.test(combined)) schemaHint = 'resource_not_found';

  return {
    awsErrorType,
    schemaHint,
    status: Number.isFinite(Number(status)) && Number(status) > 0 ? Number(status) : null,
  };
}

function bedrockUnavailable(meta, status, retryable = true, error = 'BEDROCK_CANADA_UNAVAILABLE') {
  return {
    configured: true,
    ok: false,
    status,
    error,
    region: BEDROCK_REGION,
    retryable,
    meta,
  };
}

/**
 * Invoke AWS Bedrock Converse in Canada (ca-central-1).
 * Fails closed on any non-Canadian region or non-allowlisted model with zero network calls.
 * Never logs prompts, clinical data, responses, or AWS credentials.
 */
export async function invokeBedrockCanada({
  env = null,
  modelId = null,
  strictMontreal = null,
  messages = [],
  systemInstruction = '',
  promptText = '',
  temperature = 0.2,
  maxOutputTokens = 2048,
  thinkingLevel = 'MEDIUM',
  timeoutMs = 35000,
  fetchImpl = fetch,
} = {}) {
  const requestedRegion = typeof env?.BEDROCK_REGION === 'string' ? env.BEDROCK_REGION.trim() : '';
  if (requestedRegion && requestedRegion !== BEDROCK_REGION) {
    return {
      configured: false,
      ok: false,
      status: 400,
      error: 'BEDROCK_REGION_MISMATCH',
      region: BEDROCK_REGION,
      retryable: false,
    };
  }

  const accessKeyId = typeof env?.AWS_ACCESS_KEY_ID === 'string' ? env.AWS_ACCESS_KEY_ID.trim() : '';
  const secretAccessKey = typeof env?.AWS_SECRET_ACCESS_KEY === 'string' ? env.AWS_SECRET_ACCESS_KEY.trim() : '';
  if (!accessKeyId || !secretAccessKey) {
    return { configured: false, ok: false, region: BEDROCK_REGION };
  }

  const strictMtl = strictMontreal === null ? isBedrockStrictMontreal(env) : Boolean(strictMontreal);
  const envModel = typeof env?.BEDROCK_MODEL_ID === 'string' ? env.BEDROCK_MODEL_ID.trim() : '';
  const defaultModel = strictMtl ? BEDROCK_MONTREAL_DEFAULT_MODEL : BEDROCK_DEFAULT_MODEL;
  const model = String(modelId || envModel || defaultModel).trim();
  const requestId = makeRequestId();
  const startedAt = Date.now();

  let url;
  try {
    url = buildBedrockConverseUrl(model, { strictMontreal: strictMtl });
  } catch {
    return {
      configured: true,
      ok: false,
      status: 400,
      error: 'BEDROCK_MODEL_INVALID',
      region: BEDROCK_REGION,
      retryable: false,
      meta: { requestId, provider: 'bedrock-canada', region: BEDROCK_REGION, model, status: 400, latencyMs: 0, tokenUsage: null },
    };
  }

  let effectiveThinkingLevel;
  try {
    effectiveThinkingLevel = resolveBedrockThinkingLevel(thinkingLevel);
  } catch {
    return {
      configured: true,
      ok: false,
      status: 400,
      error: 'BEDROCK_THINKING_LEVEL_INVALID',
      region: BEDROCK_REGION,
      retryable: false,
      meta: { requestId, provider: 'bedrock-canada', region: BEDROCK_REGION, model, status: 400, latencyMs: 0, tokenUsage: null },
    };
  }

  const payload = buildBedrockConversePayload({
    modelId: model,
    systemInstruction,
    promptText,
    messages,
    temperature,
    maxOutputTokens,
    thinkingLevel: effectiveThinkingLevel,
  });
  const bodyJson = JSON.stringify(payload);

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
  let stage = 'sigv4';
  try {
    const signed = await signAwsRequest({
      method: 'POST',
      url,
      region: BEDROCK_REGION,
      service: 'bedrock',
      accessKeyId,
      secretAccessKey,
      body: bodyJson,
    });
    stage = 'bedrock_fetch';
    const networkRes = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-amz-date': signed.headers['x-amz-date'],
        'x-amz-content-sha256': signed.headers['x-amz-content-sha256'],
        authorization: signed.headers.authorization,
      },
      body: bodyJson,
      ...(controller ? { signal: controller.signal } : {}),
    });
    res = networkRes;
    text = typeof networkRes?.text === 'function' ? await networkRes.text() : '';
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    if (fetchImpl === fetch) {
      console.warn(JSON.stringify({
        event: 'bedrock_canada_failure',
        stage,
        requestId,
        provider: 'bedrock-canada',
        region: BEDROCK_REGION,
        model,
        status: timedOut ? 504 : 502,
        latencyMs,
        reason: timedOut ? 'timeout' : String(err?.name || 'FetchError').slice(0, 40),
      }));
    }
    const statusOut = timedOut ? 504 : 502;
    return bedrockUnavailable(
      { requestId, provider: 'bedrock-canada', region: BEDROCK_REGION, model, status: statusOut, latencyMs, tokenUsage: null },
      statusOut,
      true,
    );
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
  }

  const latencyMs = Math.max(1, Date.now() - startedAt);
  const status = Number(res?.status) || 0;

  if (!res?.ok) {
    const errTypeHeader = typeof res?.headers?.get === 'function'
      ? (res.headers.get('x-amzn-errortype') || '')
      : '';
    if (fetchImpl === fetch) {
      const errMeta = extractSafeBedrockErrorMeta(status, text, errTypeHeader);
      console.warn(JSON.stringify({
        event: 'bedrock_canada_failure',
        stage: 'bedrock_http',
        requestId,
        provider: 'bedrock-canada',
        region: BEDROCK_REGION,
        model,
        status,
        latencyMs,
        ...errMeta,
      }));
    }
    const meta = { requestId, provider: 'bedrock-canada', region: BEDROCK_REGION, model, status: status || 503, latencyMs, tokenUsage: null };
    if (status === 400) return bedrockUnavailable(meta, 400, false, 'BEDROCK_VALIDATION_ERROR');
    if (status === 403) return bedrockUnavailable(meta, 403, true, 'BEDROCK_ACCESS_DENIED');
    if (status === 429) return bedrockUnavailable(meta, 429, true);
    if (status >= 500 || status === 0) return bedrockUnavailable(meta, status || 503, true);
    return bedrockUnavailable(meta, status, false, 'BEDROCK_REQUEST_REJECTED');
  }

  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!isObj(parsed)) {
    const meta = { requestId, provider: 'bedrock-canada', region: BEDROCK_REGION, model, status: 502, latencyMs, tokenUsage: null };
    return bedrockUnavailable(meta, 502, true, 'BEDROCK_BAD_RESPONSE');
  }

  const extracted = extractBedrockText(parsed);
  const tokenUsage = {
    promptTokenCount: extracted.promptTokenCount,
    candidatesTokenCount: extracted.candidatesTokenCount,
  };
  const meta = { requestId, provider: 'bedrock-canada', region: BEDROCK_REGION, model, status: 200, latencyMs, tokenUsage };

  return {
    configured: true,
    ok: true,
    status: 200,
    text: extracted.text,
    model,
    region: BEDROCK_REGION,
    requestId,
    latencyMs,
    tokenUsage,
    meta,
  };
}
