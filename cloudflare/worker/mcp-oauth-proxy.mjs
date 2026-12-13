// Shared Cloudflare Pages Function proxy helper for Pharmasoins MCP OAuth 2.1 routes
// (`/.well-known/oauth-*` and `/oauth/*`). Preserves 302 redirects, Set-Cookie, WWW-Authenticate,
// and strict security headers while failing closed (503) if MCP_ORIGIN is unconfigured.
import { API_SECURITY_HEADERS, readBoundedBytes } from './pages-guard.mjs';

const OAUTH_HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https: http://127.0.0.1:* http://localhost:* cursor: vscode:";
const ALLOWED_OAUTH_PATHS = new Set(['register', 'authorize', 'token', 'revoke', 'access', 'redeem']);
const MAX_OAUTH_BODY_BYTES = 32 * 1024;
const FORWARD_REQ_HEADERS = ['authorization', 'content-type', 'accept', 'cookie'];

function unavailableJson() {
  return new Response(JSON.stringify({ ok: false, code: 'mcp-unavailable' }), {
    status: 503,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...API_SECURITY_HEADERS,
    },
  });
}

function buildProxyHeaders(request, env) {
  const headers = new Headers();
  for (const name of FORWARD_REQ_HEADERS) {
    const val = request.headers.get(name);
    if (val) headers.set(name, val);
  }
  const url = new URL(request.url);
  headers.set('x-pharmasoins-forwarded-origin', url.origin);
  const proxySecret = String(env?.MCP_PROXY_SECRET || '').trim();
  if (proxySecret) headers.set('x-pharmasoins-proxy-secret', proxySecret);
  const clientIp = request.headers.get('cf-connecting-ip');
  if (clientIp && /^[0-9a-fA-F:.]{2,64}$/.test(clientIp.trim())) {
    headers.set('x-pharmasoins-client-ip', clientIp.trim());
  }
  return headers;
}

function resolveOrigin(env) {
  return String(env?.MCP_ORIGIN || env?.PHARMASOINS_MCP_ORIGIN || '').replace(/\/+$/, '');
}

function safeHtmlCsp(upstreamCsp) {
  const s = String(upstreamCsp || '').trim();
  if (s.startsWith("default-src 'none';") && !/script-src|unsafe-eval/i.test(s) && s.length < 400) {
    return s;
  }
  return OAUTH_HTML_CSP;
}

function buildUpstreamResponseHeaders(upstream, isHtml) {
  const headers = new Headers();
  const baseSecurity = isHtml
    ? {
      'content-security-policy': safeHtmlCsp(upstream.headers.get('content-security-policy')),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'strict-transport-security': 'max-age=31536000',
      'x-robots-tag': 'noindex, nofollow',
    }
    : API_SECURITY_HEADERS;

  for (const [k, v] of Object.entries(baseSecurity)) headers.set(k, v);
  headers.set('content-type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');

  for (const name of [
    'location',
    'www-authenticate',
    'access-control-allow-origin',
    'access-control-allow-methods',
    'access-control-allow-headers',
    'retry-after',
  ]) {
    const val = upstream.headers.get(name);
    if (val) headers.set(name, val);
  }
  const setCookies = typeof upstream.headers.getSetCookie === 'function'
    ? upstream.headers.getSetCookie()
    : (upstream.headers.get('set-cookie') ? [upstream.headers.get('set-cookie')] : []);
  for (const cookie of setCookies) {
    if (cookie) headers.append('set-cookie', cookie);
  }
  return headers;
}

export async function proxyWellKnown(context, pathSuffix) {
  const { request, env } = context ?? {};
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...API_SECURITY_HEADERS,
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version',
      },
    });
  }
  if (request.method !== 'GET') {
    return new Response(JSON.stringify({ ok: false, code: 'method-not-allowed' }), {
      status: 405,
      headers: { 'content-type': 'application/json; charset=utf-8', allow: 'GET, OPTIONS', ...API_SECURITY_HEADERS },
    });
  }
  const origin = resolveOrigin(env);
  if (!origin) return unavailableJson();
  let upstream;
  try {
    upstream = await fetch(`${origin}${pathSuffix}`, {
      method: 'GET',
      headers: buildProxyHeaders(request, env),
      redirect: 'manual',
    });
  } catch {
    return unavailableJson();
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: buildUpstreamResponseHeaders(upstream, false),
  });
}

export async function proxyOAuthRoute(context) {
  const { request, env, params } = context ?? {};
  const url = new URL(request.url);
  const rawSub = Array.isArray(params?.path)
    ? params.path.join('/')
    : (typeof params?.path === 'string' ? params.path : url.pathname.replace(/^\/oauth\/?/, ''));
  const subpath = String(rawSub || '').replace(/^\/+|\/+$/g, '');
  if (!ALLOWED_OAUTH_PATHS.has(subpath)) {
    return new Response(JSON.stringify({ ok: false, code: 'not-found' }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8', ...API_SECURITY_HEADERS },
    });
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...API_SECURITY_HEADERS,
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version',
      },
    });
  }
  if (request.method !== 'GET' && request.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, code: 'method-not-allowed' }), {
      status: 405,
      headers: { 'content-type': 'application/json; charset=utf-8', allow: 'GET, POST, OPTIONS', ...API_SECURITY_HEADERS },
    });
  }
  const origin = resolveOrigin(env);
  if (!origin) return unavailableJson();

  let forwardBody;
  if (request.method === 'POST' && request.body) {
    try {
      forwardBody = await readBoundedBytes(request, MAX_OAUTH_BODY_BYTES);
    } catch (err) {
      const status = err?.message === 'body-too-large' ? 413 : 400;
      return new Response(JSON.stringify({ ok: false, code: err?.message || 'body-invalid' }), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8', ...API_SECURITY_HEADERS },
      });
    }
  }

  let upstream;
  try {
    upstream = await fetch(`${origin}/oauth/${subpath}${url.search}`, {
      method: request.method,
      headers: buildProxyHeaders(request, env),
      body: forwardBody,
      redirect: 'manual',
    });
  } catch {
    return unavailableJson();
  }
  const ct = String(upstream.headers.get('content-type') || '').toLowerCase();
  const isHtml = ct.includes('text/html');
  return new Response(upstream.body, {
    status: upstream.status,
    headers: buildUpstreamResponseHeaders(upstream, isHtml),
  });
}
