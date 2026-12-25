// Cloudflare Pages Function: public readiness summary, proxied from the private MCP host.
// Browsers navigating to `/status` (Accept: text/html) get a clean themed bilingual HTML status
// page with sanitized public metrics; machine probes (Accept: application/json or `/status.json`
// or `?format=json`) receive the JSON readiness payload.
import { API_SECURITY_HEADERS, describeRateLimitBackend } from '../cloudflare/worker/pages-guard.mjs';
import { CSP } from '../scripts/build-pages.mjs';

const SECURITY_HEADERS = API_SECURITY_HEADERS;
const RATE_LIMIT_BACKEND_HEADER = 'x-ps-rate-limit-backend';

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const unavailable = (backend) => new Response(JSON.stringify({
  ok: false,
  code: 'mcp-unavailable',
  rateLimitBackend: backend,
}), {
  status: 503,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    ...SECURITY_HEADERS,
    [RATE_LIMIT_BACKEND_HEADER]: backend,
  },
});

function wantsHtml(request) {
  if (!request || typeof request.headers?.get !== 'function') return false;
  try {
    const url = new URL(request.url);
    if (url.pathname.endsWith('.json')) return false;
    if (url.searchParams.get('format') === 'json') return false;
  } catch { /* ignore */ }
  const accept = String(request.headers.get('accept') || '').toLowerCase();
  if (!accept || !accept.includes('text/html')) return false;
  // Prefer JSON if caller explicitly asks for JSON before HTML.
  const htmlIdx = accept.indexOf('text/html');
  const jsonIdx = accept.indexOf('application/json');
  return jsonIdx === -1 || htmlIdx < jsonIdx;
}

function renderStatusHtml({ ok, parsed, lang = 'fr' }) {
  const en = lang === 'en';
  const refStatus = ok
    ? (en ? 'Operational (read-only)' : 'Opérationnel (lecture seule)')
    : (en ? 'Temporarily unavailable' : 'Temporairement indisponible');
  const docsCount = typeof parsed?.officialDocuments === 'number' ? String(parsed.officialDocuments) : '—';
  const checkedAt = typeof parsed?.checkedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(parsed.checkedAt)
    ? parsed.checkedAt.slice(0, 16).replace('T', ' ') + ' UTC'
    : (en ? 'Unavailable' : 'Indisponible');

  const html = `<!doctype html>
<html lang="${en ? 'en-CA' : 'fr-CA'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="/favicon.svg?v=20261204-logo" type="image/svg+xml">
  <meta name="theme-color" content="#f6f9fc" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#0B141B" media="(prefers-color-scheme: dark)">
  <meta name="robots" content="noindex">
  <title>${en ? 'Service status | Pharmasoins' : 'État du service | Pharmasoins'}</title>
  <link rel="stylesheet" href="/styles.css?v=20261224-ux11">
  <script src="/theme.js?v=20261207-audit"></script>
  <script type="module" src="/site-lang.js?v=20261224-ux11"></script>
</head>
<body class="home comment status-page">
  <a class="skip" href="#main">${en ? 'Skip to content' : 'Aller au contenu'}</a>
  <header class="bar">
    <a class="mark" href="/"><span class="home-cross" aria-hidden="true">+</span><span>Pharmasoins<small>${en ? 'Pharmacy · Quebec' : 'Pharmacie · Québec'}</small></span></a>
    <nav aria-label="${en ? 'Main navigation' : 'Navigation principale'}"><a href="/patient">Patient</a><a href="/professionnel">${en ? 'Pharmacist' : 'Pharmacien'}</a><a href="/documents">Documents</a><a href="/faq">FAQ</a><a href="/don">${en ? 'Donate' : 'Don'}</a></nav>
    <div class="bar-utils"><button type="button" id="site-lang-toggle" class="site-lang-toggle" aria-label="${en ? 'Passer en français' : 'Switch to English'}" title="${en ? 'Passer en français' : 'Switch to English'}" aria-pressed="${en ? 'true' : 'false'}"><span data-lang-opt="fr"${en ? '' : ' class="is-active"'}>FR</span><span class="site-lang-sep" aria-hidden="true">/</span><span data-lang-opt="en"${en ? ' class="is-active"' : ''}>EN</span></button><button type="button" id="theme-toggle" class="theme-toggle" aria-label="${en ? 'Switch to dark mode' : 'Passer au mode sombre'}" title="${en ? 'Switch to dark mode' : 'Passer au mode sombre'}" aria-pressed="false" data-label-dark="${en ? 'Switch to dark mode' : 'Passer au mode sombre'}" data-label-light="${en ? 'Switch to light mode' : 'Passer au mode clair'}"><svg class="icon-moon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg><svg class="icon-sun" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg></button></div>
  </header>
  <main id="main" class="home-main comment-main" tabindex="-1">
    <section class="comment-intro" aria-labelledby="title">
      <p class="eyebrow">${en ? 'Public status' : 'État public'}</p>
      <h1 id="title">${en ? 'Pharmasoins service status' : 'État du service Pharmasoins'}</h1>
      <p class="home-lede">${en
        ? 'Static web pages, offline patient forms, and local pharmacy workspaces operate directly in your browser without any central patient database.'
        : 'Les pages publiques, le formulaire patient hors ligne et le tableau de bord pharmacie fonctionnent directement dans votre navigateur, sans aucune base centrale de dossiers patients.'}</p>
    </section>
    <section class="page-body" aria-label="${en ? 'Components' : 'Composantes'}">
      <div class="status-grid">
        <article class="status-card">
          <span class="badge">${en ? 'Operational' : 'Opérationnel'}</span>
          <h2>${en ? 'Public website & offline patient form' : 'Site public et formulaire patient hors ligne'}</h2>
          <p>${en ? 'Available with zero central patient records.' : 'Disponible sans aucun dossier patient hébergé sur nos serveurs.'}</p>
        </article>
        <article class="status-card">
          <span class="badge">${en ? 'Local-first' : 'Local par défaut'}</span>
          <h2>${en ? 'Pharmacy workspace (/tableau)' : 'Tableau de bord pharmacie (/tableau)'}</h2>
          <p>${en ? 'Patient records remain encrypted in each pharmacy’s own local folder.' : 'Les dossiers patients restent chiffrés dans le dossier local propre à chaque pharmacie.'}</p>
        </article>
        <article class="status-card">
          <span class="badge${ok ? '' : ' pending'}">${esc(refStatus)}</span>
          <h2>${en ? 'Public clinical references (read-only)' : 'Références cliniques publiques (lecture seule)'}</h2>
          <p>${en ? `Indexed public references: ${esc(docsCount)} · Last check: ${esc(checkedAt)}` : `Documents publics indexés : ${esc(docsCount)} · Dernière vérification : ${esc(checkedAt)}`}</p>
          <p class="fine">${en ? 'Automatically curated public references; not human verified unless explicitly labeled. Always verify against official sources (OPQ, INESSS, RAMQ, Health Canada).' : 'Repères compilés automatiquement; non vérifiés par un humain, sauf mention explicite. Vérifiez toujours les sources officielles (OPQ, INESSS, RAMQ, Santé Canada).'}</p>
        </article>
      </div>
      <p class="safety" role="note">${en ? 'Medical emergency: call 911. Non-urgent health advice: Info-Santé 811.' : 'Urgence médicale : 911. Avis infirmier non urgent : Info-Santé 811.'}</p>
      <p class="fine"><a href="/status.json">${en ? 'Machine-readable JSON readiness endpoint (/status.json)' : 'Point d’accès JSON pour vérifications automatisées (/status.json)'}</a></p>
    </section>
    <footer class="footer"><span class="footer-brand">Pharmasoins <span>· Québec</span></span><a href="/">${en ? 'Home' : 'Accueil'}</a><a href="/documents">Documents</a><a href="/faq">FAQ</a><a href="/conditions">${en ? 'Terms' : 'Conditions'}</a><a href="/commentaires">${en ? 'Feedback' : 'Commentaires'}</a></footer>
  </main>
</body>
</html>`;

  return new Response(html, {
    status: ok ? 200 : 503,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': CSP,
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'strict-transport-security': 'max-age=31536000',
      'cache-control': 'no-store',
      [RATE_LIMIT_BACKEND_HEADER]: parsed?.rateLimitBackend || 'memory',
    },
  });
}

export async function handleStatusRequest({ request, env, forceJson = false }) {
  const backend = describeRateLimitBackend(env);
  const origin = String(env?.MCP_ORIGIN || env?.PHARMASOINS_MCP_ORIGIN || '').replace(/\/+$/, '');
  const htmlRequested = !forceJson && wantsHtml(request);
  let lang = 'fr';
  if (htmlRequested) {
    try {
      const qLang = new URL(request.url).searchParams.get('lang');
      if (qLang === 'en') lang = 'en';
    } catch { /* ignore */ }
  }

  if (!origin) {
    return htmlRequested
      ? renderStatusHtml({ ok: false, parsed: { rateLimitBackend: backend }, lang })
      : unavailable(backend);
  }

  let upstream;
  try {
    upstream = await fetch(`${origin}/status`, { headers: { accept: 'application/json' } });
  } catch {
    return htmlRequested
      ? renderStatusHtml({ ok: false, parsed: { rateLimitBackend: backend }, lang })
      : unavailable(backend);
  }
  const bodyText = await upstream.text();
  let parsed = null;
  if (upstream.status === 200) {
    try {
      const candidate = JSON.parse(bodyText);
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = { ...candidate, rateLimitBackend: backend };
      }
    } catch { /* keep null */ }
  }

  if (htmlRequested) {
    return renderStatusHtml({
      ok: upstream.status === 200 && Boolean(parsed),
      parsed: parsed || { rateLimitBackend: backend },
      lang,
    });
  }

  const headers = {
    'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
    ...SECURITY_HEADERS,
    [RATE_LIMIT_BACKEND_HEADER]: backend,
  };
  if (parsed) {
    return new Response(JSON.stringify(parsed), {
      status: upstream.status,
      headers,
    });
  }
  return new Response(bodyText, {
    status: upstream.status,
    headers,
  });
}

export const onRequest = async ({ request, env }) => handleStatusRequest({ request, env, forceJson: false });
