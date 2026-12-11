// Cloudflare Pages Function: forward /relay/v1/* to the relay Worker through a service binding.
// The public pages stay static on Pages; the API keeps the same origin, which preserves the browser
// API and avoids a second public proxy hop. No IONOS origin and no arbitrary upstream fallback exist
// in this target.
//
// A forbidden cross-origin write is refused here as well as in the Worker. The function never sets or
// rewrites Origin: a proxy that stamped the canonical origin would launder a malicious caller into a
// trusted write.
import { currentTerms, TERMS_VERSION } from '../../../cloudflare/worker/terms.mjs';
import { API_CSP, API_SECURITY_HEADERS } from '../../../cloudflare/worker/pages-guard.mjs';

const DEFAULT_PUBLIC_ORIGIN = 'https://pharmasoins.ca';
const COMMON_HEADERS = ['content-type', 'origin', 'cf-connecting-ip'];
const AI_HANDOFF_PATHS = new Set([
  '/relay/v1/handoff/pharmacy-ai-analyze',
  '/relay/v1/handoff/pharmacy-ai-assist',
  '/relay/v1/handoff/ai-questions',
  '/relay/v1/handoff/ai-translate',
]);
const AI_HANDOFF_HEADERS = [
  // Non-secret hints only. Provider credentials never ride through this proxy: the browser talks
  // to its own self-hosted endpoint, or the deployment's key stays server-side.
  'x-ps-ai-reasoning',
  'x-ps-images-cropped',
];
const closedHeaders = API_SECURITY_HEADERS;

function allowedHeadersFor(path, method) {
  const headers = [...COMMON_HEADERS];
  if (path === '/relay/v1/demo/session') {
    if (method === 'POST') headers.push('authorization');
    else if (method === 'DELETE') headers.push('cookie');
    return headers;
  }
  if (path === '/relay/v1/directory' || path.startsWith('/relay/v1/directory/')) {
    headers.push('cookie');
    return headers;
  }
  if (path === '/relay/v1/requests') {
    headers.push('cookie');
    return headers;
  }
  if (path.startsWith('/relay/v1/responses/')) {
    headers.push('cookie', 'x-relay-poll');
    return headers;
  }
  if (path === '/relay/v1/public-inbox/socket') {
    headers.push(
      'upgrade', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol',
    );
    return headers;
  }
  if (path === '/relay/v1/connector/socket') {
    headers.push(
      'authorization', 'upgrade', 'sec-websocket-key',
      'sec-websocket-version', 'sec-websocket-protocol',
    );
    return headers;
  }
  if (path.startsWith('/relay/v1/connector/') || path.startsWith('/relay/v1/admin/') || path === '/relay/v1/registration-requests') {
    headers.push('authorization');
  }
  return headers;
}

export const onRequest = async ({ request, env }) => {
  const publicOrigin = String(env?.PUBLIC_ORIGIN || DEFAULT_PUBLIC_ORIGIN).replace(/\/+$/, '');
  const origin = request.headers.get('origin');
  const write = request.method !== 'GET' && request.method !== 'HEAD';
  if (write && origin && origin !== publicOrigin) {
    return Response.json({ ok: false, code: 'origin-refused' }, { status: 403, headers: closedHeaders });
  }
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (path === '/relay/v1/public-inbox/notify') {
    return Response.json({ ok: false, code: 'not-found' }, { status: 404, headers: closedHeaders });
  }
  if (path === '/relay/v1/public-inbox/socket' && origin && origin !== publicOrigin) {
    return Response.json({ ok: false, code: 'origin-refused' }, { status: 403, headers: closedHeaders });
  }
  const directory = path === '/relay/v1/handoff/directory'
    || (path === '/relay/v1/directory' && url.searchParams.get('purpose') === 'consultation-callback');
  const consultation = directory || path.startsWith('/relay/v1/handoff/');
  if (consultation && (url.origin !== DEFAULT_PUBLIC_ORIGIN || !env?.CONSULTATION || env?.CONSULTATION_CLOUD_ENABLED !== 'true')) {
    return Response.json({ ok: false, code: 'handoff-disabled', localFirst: true }, {
      status: 404, headers: closedHeaders,
    });
  }
  const relay = consultation ? env.CONSULTATION : env?.RELAY;
  if (!relay || typeof relay.fetch !== 'function') {
    return Response.json({ ok: false, code: 'relay-binding-missing' }, {
      status: 503, headers: closedHeaders,
    });
  }
  const headers = new Headers();
  const permitted = consultation
    ? [
        'content-type', 'origin', 'sec-fetch-site', 'cookie', 'cf-connecting-ip', 'x-ps-turnstile-token',
        ...(AI_HANDOFF_PATHS.has(path) ? AI_HANDOFF_HEADERS : []),
      ]
    : allowedHeadersFor(path, request.method);
  for (const name of permitted) {
    const value = request.headers.get(name);
    if (!value) continue;
    if (name === 'cookie') {
      // Keep the two services' cookies separate and preserve duplicates for upstream rejection.
      const cookies = consultation
        ? ['__Host-ps_consultation_owner=', '__Host-ps_consultation_staff=']
        : ['ps_demo='];
      const scoped = value.split(';').map((part) => part.trim()).filter((part) => cookies.some((prefix) => part.startsWith(prefix)));
      if (scoped.length) headers.set('cookie', scoped.join('; '));
      continue;
    }
    headers.set(name, value);
  }
  let upstream;
  try {
    if (directory) {
      url.pathname = '/relay/v1/directory';
      url.search = '?purpose=consultation-callback';
      upstream = await relay.fetch(new Request(url, { method: request.method, headers }));
    } else {
      upstream = await relay.fetch(new Request(request, { headers }));
    }
  } catch {
    return Response.json({ ok: false, code: 'relay-unavailable' }, {
      status: 502, headers: closedHeaders,
    });
  }
  // Pass the upstream body through, including a WebSocket upgrade response when the platform supports
  // it on the service binding. No upstream header is trusted for cacheability.
  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.set('content-security-policy', API_CSP);
  responseHeaders.set('cache-control', 'no-store');
  responseHeaders.set('x-content-type-options', 'nosniff');
  responseHeaders.set('x-frame-options', 'DENY');
  responseHeaders.set('referrer-policy', 'no-referrer');
  responseHeaders.set('strict-transport-security', 'max-age=31536000');
  if (upstream.ok && request.method === 'GET' && (path === '/relay/v1/terms' || path === '/relay/v1/client-config')) {
    const rawText = await upstream.text();
    let payload = null;
    try { payload = JSON.parse(rawText); } catch { payload = null; }
    if (payload && typeof payload === 'object') {
      let mutated = false;
      if (payload.terms?.version && payload.terms.version !== TERMS_VERSION) {
        payload.terms = await currentTerms();
        mutated = true;
      }
      if (typeof payload.termsVersion === 'string' && payload.termsVersion !== TERMS_VERSION) {
        payload.termsVersion = TERMS_VERSION;
        mutated = true;
      }
      if (path === '/relay/v1/client-config' && env?.CONSULTATION_CLOUD_ENABLED !== 'true') {
        if (payload.pharmacyIntake === true) payload.pharmacyIntake = false;
        payload.localFirst = true;
        mutated = true;
      }
      if (mutated) {
        responseHeaders.set('content-type', 'application/json; charset=utf-8');
        responseHeaders.delete('content-length');
        return new Response(JSON.stringify(payload), {
          status: upstream.status,
          headers: responseHeaders,
        });
      }
    }
    return new Response(rawText, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }
  if (upstream.status === 101 && upstream.webSocket) {
    return upstream;
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
    webSocket: upstream.webSocket,
  });
};
