// Cloudflare Pages Function: proxies /mcp to the private MCP host when the owner configures
// MCP_ORIGIN. Without it (or while that host is offline) the endpoint answers 503 instead of
// looking like a working source service.
import { API_SECURITY_HEADERS, readBoundedBytes } from '../cloudflare/worker/pages-guard.mjs';

const FORWARDED = ['authorization', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version'];
// Matches Pages `_headers` and the relay Worker's SECURITY_HEADERS.
const SECURITY_HEADERS = API_SECURITY_HEADERS;
const MAX_JSON_BODY_BYTES = 64 * 1024;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'DELETE']);
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

const jsonError = (status, code, message, extraHeaders = {}) => new Response(
  JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }),
  {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  },
);

const unavailable = () => new Response(JSON.stringify({ ok: false, code: 'mcp-unavailable' }), {
  status: 503,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    ...SECURITY_HEADERS,
  },
});

export const onRequest = async ({ request, env }) => {
  if (!ALLOWED_METHODS.has(request.method)) {
    return jsonError(405, -32601, 'Method not allowed', { allow: 'GET, POST, DELETE' });
  }
  const origin = String(env?.MCP_ORIGIN || env?.PHARMASOINS_MCP_ORIGIN || '').replace(/\/+$/, '');
  if (!origin) return unavailable();
  const headers = new Headers();
  for (const name of FORWARDED) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('x-pharmasoins-forwarded-origin', new URL(request.url).origin);
  const proxySecret = String(env?.MCP_PROXY_SECRET || '').trim();
  if (proxySecret) headers.set('x-pharmasoins-proxy-secret', proxySecret);
  const clientIp = request.headers.get('cf-connecting-ip');
  if (clientIp && /^[0-9a-fA-F:.]{2,64}$/.test(clientIp.trim())) {
    headers.set('x-pharmasoins-client-ip', clientIp.trim());
  }
  const hasBody = request.method === 'POST';
  const contentType = (request.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
  let forwardBody;
  if (hasBody) {
    if (contentType === 'application/json') {
      let rawBytes;
      try {
        rawBytes = await readBoundedBytes(request, MAX_JSON_BODY_BYTES);
        JSON.parse(utf8Decoder.decode(rawBytes));
      } catch (err) {
        if (err?.message === 'body-too-large') return jsonError(413, -32700, 'Payload too large');
        return jsonError(400, -32700, 'Invalid JSON');
      }
      forwardBody = rawBytes;
    } else if (!request.body) {
      forwardBody = new Uint8Array(0);
    } else {
      try {
        forwardBody = await readBoundedBytes(request, MAX_JSON_BODY_BYTES);
      } catch (err) {
        if (err?.message === 'body-too-large') return jsonError(413, -32700, 'Payload too large');
        return jsonError(400, -32700, 'Invalid request');
      }
    }
  }
  let upstream;
  try {
    upstream = await fetch(`${origin}/mcp`, {
      method: request.method,
      headers,
      body: forwardBody,
    });
  } catch {
    return unavailable();
  }
  const upstreamType = (upstream.headers.get('content-type') || '').toLowerCase();
  if (upstream.status >= 400 && upstreamType.includes('text/html')) {
    try { await upstream.body?.cancel?.(); } catch { /* ignore */ }
    const rpcCode = upstream.status === 400 || upstream.status === 413 ? -32700 : -32603;
    const message = upstream.status === 400
      ? 'Invalid JSON'
      : (upstream.status === 413 ? 'Payload too large' : 'MCP upstream error');
    return jsonError(upstream.status, rpcCode, message);
  }
  // Streamed through: an MCP Streamable HTTP response can be server-sent events that stay open.
  // The session and negotiated protocol version live in response headers, so a client cannot keep a
  // session without them.
  const responseHeaders = {
    'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
    ...SECURITY_HEADERS,
  };
  for (const name of ['mcp-session-id', 'mcp-protocol-version', 'www-authenticate']) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders[name] = value;
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
};
