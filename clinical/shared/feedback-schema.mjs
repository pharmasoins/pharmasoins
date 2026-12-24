// Pure ESM feedback schema, PII blocker, keyword extractor, and agent-ready email composer.
// Zero Node built-ins so the exact same validation and PII gate can be tested and shared cleanly.
import { scrubOutboundText } from './privacy-pipeline.mjs';

export const FEEDBACK_ROLES = Object.freeze(['patient', 'pharmacist', 'other']);
export const FEEDBACK_CATEGORIES = Object.freeze([
  'bug',
  'enhancement',
  'clinical-workflow',
  'ux-copy',
  'question',
  'other',
]);
export const FEEDBACK_AREAS = Object.freeze([
  'formulaire',
  'tableau',
  'vaccination',
  'outils',
  'site-public',
  'autre',
]);
export const FEEDBACK_LOCALES = Object.freeze(['fr', 'en']);
export const ALLOWED_FEEDBACK_KEYS = Object.freeze([
  'role',
  'category',
  'area',
  'title',
  'message',
  'locale',
  'sourcePath',
  'replyEmail',
  'privacyConfirmed',
  'companyUrl',
]);

export const FEEDBACK_LIMITS = Object.freeze({
  titleMin: 3,
  titleMax: 140,
  messageMin: 10,
  messageMax: 3000,
  replyEmailMax: 254,
  sourcePathMax: 80,
  maxKeywords: 12,
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SOURCE_PATH_RE = /^\/[a-z0-9/_-]{0,80}$/i;

const BLOCKED_PII_MARKERS = Object.freeze([
  ['[REDACTED_NAM]', 'ramq'],
  ['[REDACTED_PHONE]', 'phone'],
  ['[REDACTED_EMAIL]', 'email'],
  ['[REDACTED_POSTAL]', 'postal'],
  ['[REDACTED_ADDRESS]', 'address'],
]);

const DOMAIN_KEYWORD_RULES = Object.freeze([
  ['qr', /\b(?:qr|code[-\s]?barres?|barcode|scanner|scan|psq1|psv1|remise)\b/],
  ['coffre-vault', /\b(?:coffre|vault|dossier\s+local|mot\s+de\s+passe|password|deverrouill\w*|unlock)\b/],
  ['synchronisation', /\b(?:sync|synchronis\w*|websocket|actualiser|refresh|multi[-\s]?poste)\b/],
  ['loi-67', /\b(?:loi\s*67|pl\s*67|bill\s*67|loi\s*31|pl\s*31|loi\s*41|pl\s*41|opq|inesss)\b/],
  ['loi-25', /\b(?:loi\s*25|law\s*25|lrsss|rprp|efvp|confidentialit\w*|privacy)\b/],
  ['ramq', /\b(?:ramq|facturation|billing|couverture|coverage|code\s+facturation)\b/],
  ['vaccination', /\b(?:vaccin\w*|immunis\w*|lot|registre|injection)\b/],
  ['piq', /\b(?:piq|protocole\s+d['’]immunisation)\b/],
  ['voyage', /\b(?:voyage\w*|travel|destination\w*|paludisme|malaria|fievre\s+jaune)\b/],
  ['soap', /\b(?:soap|note\s+clinique|clinical\s+note|subjective|objectif)\b/],
  ['ia-ai', /\b(?:ia|ai|intelligence\s+artificielle|cql|digby|ollama|self[-\s]?hosted|transcription)\b/],
  ['dsq', /\b(?:dsq|capture|dossier\s+sante\s+quebec|importer\s+image)\b/],
  ['sms', /\b(?:sms|texto|message\s+texte|telnyx)\b/],
  ['courriel', /\b(?:courriel\w*|email\w*|mail|resend)\b/],
  ['impression-pdf', /\b(?:imprim\w*|print\w*|pdf|affiche|poster)\b/],
  ['horaire', /\b(?:horaire|calendrier|rendez[-\s]?vous|appointment|schedule)\b/],
  ['suivi', /\b(?:suivi\w*|followup|follow[-\s]?up|rappel|callback)\b/],
  ['formulaire', /\b(?:formulaire|intake|symptome\w*|questionnaire|triage)\b/],
  ['mobile', /\b(?:mobile|telephone|cellulaire|iphone|android|320px|390px|responsive|ecran)\b/],
  ['accessibilite', /\b(?:accessibil\w*|contraste|contrast|lecteur\s+d['’]ecran|screen\s+reader|clavier|keyboard|police|font\s+size)\b/],
  ['mode-sombre', /\b(?:mode\s+sombre|dark\s+mode|theme|mode\s+clair|light\s+mode)\b/],
  ['langue-traduction', /\b(?:langue\w*|traduction\w*|translation\w*|francais|anglais|bilingue|bilingual|vietnam\w*|espagnol|grec|italien|chinois)\b/],
  ['sauvegarde', /\b(?:sauvegarde\w*|backup\w*|restaur\w*|export\w*|import\w*|psbackup)\b/],
  ['outils-references', /\b(?:outil\w*|tool\w*|reference\w*|boite\s+a\s+outils|toolbox|sacsleaf|favori\w*)\b/],
  ['performance', /\b(?:lent\w*|slow|latence|latency|lenteur|gel\w*|freeze|crash\w*|rapide|performance)\b/],
  ['securite', /\b(?:securit\w*|security|chiffrement|encrypt\w*|token|jeton|otp)\b/],
  ['don', /\b(?:don\w*|donat\w*|stripe|soutien|support)\b/],
]);

const STOPWORDS = new Set([
  'dans', 'avec', 'pour', 'sans', 'sous', 'vers', 'chez', 'entre', 'comme', 'mais', 'donc', 'alors',
  'ainsi', 'apres', 'avant', 'aussi', 'autre', 'autres', 'avoir', 'cette', 'ceci', 'cela', 'celui',
  'celle', 'celles', 'ceux', 'comment', 'depuis', 'deux', 'elle', 'elles', 'encore', 'etre', 'etait',
  'etaient', 'faire', 'fait', 'faut', 'fois', 'hors', 'ici', 'il', 'ils', 'jamais', 'jour', 'jours',
  'juste', 'leur', 'leurs', 'lors', 'mais', 'meme', 'merci', 'moins', 'mon', 'notre', 'nous', 'nouveau',
  'nouvelle', 'page', 'pages', 'parce', 'parmi', 'partir', 'pas', 'peut', 'peuvent', 'plus', 'plusieurs',
  'pourquoi', 'pouvoir', 'quand', 'quel', 'quelle', 'quelles', 'quels', 'quelque', 'quelques', 'qui',
  'quoi', 'rien', 'sera', 'serait', 'sont', 'souvent', 'suis', 'sur', 'tous', 'tout', 'toute', 'toutes',
  'tres', 'trop', 'une', 'unes', 'utiliser', 'utilise', 'votre', 'vous', 'vraiment', 'pharmasoins',
  'about', 'after', 'again', 'also', 'always', 'another', 'around', 'because', 'before', 'being',
  'between', 'both', 'button', 'cannot', 'could', 'does', 'doing', 'done', 'each', 'either', 'even',
  'every', 'first', 'from', 'good', 'great', 'have', 'having', 'here', 'into', 'just', 'like', 'made',
  'make', 'many', 'more', 'most', 'much', 'must', 'need', 'needs', 'never', 'next', 'none', 'only',
  'other', 'over', 'page', 'pages', 'please', 'really', 'same', 'should', 'since', 'some', 'something',
  'still', 'such', 'than', 'that', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'time', 'today', 'under', 'until', 'used', 'using', 'very', 'want', 'were', 'what', 'when',
  'where', 'which', 'while', 'will', 'with', 'without', 'would', 'your',
]);

function foldText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function stripControlChars(value, { singleLine = false } = {}) {
  const cleaned = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (!singleLine) {
    return cleaned.replace(/\r\n?/g, '\n').trim();
  }
  return cleaned.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

function sanitizeTagValue(value) {
  const clean = foldText(value).replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return clean || 'unknown';
}

function generateFeedbackId(nowDate = new Date()) {
  const y = nowDate.getUTCFullYear();
  const m = String(nowDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(nowDate.getUTCDate()).padStart(2, '0');
  let suffix = '';
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    suffix = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  } else if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(4);
    globalThis.crypto.getRandomValues(bytes);
    suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    suffix = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  }
  return `fb-${y}${m}${d}-${suffix}`;
}

/**
 * Checks free text for personal identifiers using the shared privacy pipeline.
 * Deliberately ignores [REDACTED_DATE] so users can mention release dates cleanly.
 */
export function detectFeedbackPii(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { hasPii: false, types: [] };
  }
  const { scrubbedText } = scrubOutboundText(text, []);
  const types = [];
  for (const [marker, label] of BLOCKED_PII_MARKERS) {
    if (scrubbedText.includes(marker)) {
      types.push(label);
    }
  }
  return { hasPii: types.length > 0, types };
}

/**
 * Extracts normalized domain & free-text keywords for automated agent triage.
 */
export function extractFeedbackKeywords({ title = '', message = '', role = '', category = '', area = '' } = {}) {
  const folded = foldText(`${title} ${message}`);
  const keywords = [];
  const seen = new Set();

  const addKeyword = (kw) => {
    if (!kw || seen.has(kw) || keywords.length >= FEEDBACK_LIMITS.maxKeywords) return;
    seen.add(kw);
    keywords.push(kw);
  };

  for (const [keyword, pattern] of DOMAIN_KEYWORD_RULES) {
    if (pattern.test(folded)) {
      addKeyword(keyword);
    }
  }

  // Add role/category/area base hints if room remains
  if (area && area !== 'autre') addKeyword(area);
  if (category && category !== 'other') addKeyword(category);

  // Extract up to 5 additional meaningful tokens from the folded message/title
  const tokens = folded.match(/[a-z][a-z0-9-]{3,32}/g) || [];
  let extraCount = 0;
  for (const rawToken of tokens) {
    if (extraCount >= 5 || keywords.length >= FEEDBACK_LIMITS.maxKeywords) break;
    const token = rawToken.replace(/^-+|-+$/g, '');
    if (token.length < 4 || STOPWORDS.has(token) || seen.has(token)) continue;
    if (token === role || token === category || token === area) continue;
    addKeyword(token);
    extraCount += 1;
  }

  return keywords;
}

export function buildFeedbackTags({ role, category, area, locale }) {
  return [
    'source:web-feedback',
    'triage:new',
    `role:${role}`,
    `category:${category}`,
    `area:${area}`,
    `locale:${locale}`,
  ];
}

export function sanitizeSourcePath(raw) {
  if (typeof raw !== 'string') return '/commentaires';
  const beforeQuery = raw.split(/[?#]/)[0].trim();
  if (!beforeQuery || beforeQuery.length > FEEDBACK_LIMITS.sourcePathMax) return '/commentaires';
  return SOURCE_PATH_RE.test(beforeQuery) ? beforeQuery : '/commentaires';
}

/**
 * Summarizes a User-Agent into a coarse Browser / OS pair without retaining raw UA strings.
 */
export function summarizeUserAgent(ua) {
  const s = String(ua ?? '');
  if (!s) return 'Unknown';
  let browser = 'Other';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/Firefox\//i.test(s)) browser = 'Firefox';
  else if (/OPR\/|Opera/i.test(s)) browser = 'Opera';
  else if (/Brave/i.test(s)) browser = 'Brave';
  else if (/Chrome\/|CriOS\//i.test(s)) browser = 'Chrome';
  else if (/Safari\//i.test(s)) browser = 'Safari';

  let os = 'Other';
  if (/Android/i.test(s)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(s)) os = 'iOS';
  else if (/Windows/i.test(s)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(s)) os = 'macOS';
  else if (/Linux/i.test(s)) os = 'Linux';

  if (browser === 'Other' && os === 'Other') return 'Unknown';
  return `${browser} / ${os}`;
}

export function validateFeedbackInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, code: 'invalid-request' };
  }
  const keys = Object.keys(body);
  if (!keys.every((k) => ALLOWED_FEEDBACK_KEYS.includes(k))) {
    return { ok: false, code: 'invalid-request' };
  }

  // Honeypot trap: bots filling the hidden field receive a benign 200 without upstream dispatch.
  if (typeof body.companyUrl === 'string' && body.companyUrl.trim().length > 0) {
    return { ok: true, honeypot: true };
  }

  if (body.privacyConfirmed !== true) {
    return { ok: false, code: 'privacy-confirmation-required' };
  }

  const role = FEEDBACK_ROLES.includes(body.role) ? body.role : null;
  if (!role) return { ok: false, code: 'invalid-role' };

  const category = FEEDBACK_CATEGORIES.includes(body.category) ? body.category : null;
  if (!category) return { ok: false, code: 'invalid-category' };

  const area = FEEDBACK_AREAS.includes(body.area) ? body.area : null;
  if (!area) return { ok: false, code: 'invalid-area' };

  const locale = FEEDBACK_LOCALES.includes(body.locale) ? body.locale : 'fr';

  if (typeof body.title !== 'string') return { ok: false, code: 'invalid-title' };
  const title = stripControlChars(body.title, { singleLine: true });
  if (title.length < FEEDBACK_LIMITS.titleMin || title.length > FEEDBACK_LIMITS.titleMax) {
    return { ok: false, code: 'invalid-title' };
  }

  if (typeof body.message !== 'string') return { ok: false, code: 'invalid-message' };
  const message = stripControlChars(body.message, { singleLine: false });
  if (message.length < FEEDBACK_LIMITS.messageMin || message.length > FEEDBACK_LIMITS.messageMax) {
    return { ok: false, code: 'invalid-message' };
  }

  let replyEmail = null;
  if (body.replyEmail !== undefined && body.replyEmail !== null && body.replyEmail !== '') {
    if (typeof body.replyEmail !== 'string') return { ok: false, code: 'invalid-reply-email' };
    const trimmedEmail = body.replyEmail.trim();
    if (trimmedEmail.length > FEEDBACK_LIMITS.replyEmailMax || !EMAIL_RE.test(trimmedEmail)) {
      return { ok: false, code: 'invalid-reply-email' };
    }
    replyEmail = trimmedEmail;
  }

  const piiTitle = detectFeedbackPii(title);
  const piiMsg = detectFeedbackPii(message);
  if (piiTitle.hasPii || piiMsg.hasPii) {
    const types = [...new Set([...piiTitle.types, ...piiMsg.types])];
    return { ok: false, code: 'pii-detected', piiTypes: types };
  }

  const sourcePath = sanitizeSourcePath(body.sourcePath);

  return {
    ok: true,
    honeypot: false,
    value: {
      role,
      category,
      area,
      locale,
      title,
      message,
      replyEmail,
      sourcePath,
      privacyConfirmed: true,
    },
  };
}

/**
 * Composes the structured subject, text, html, custom headers, and tags for Resend.
 */
export function composeFeedbackEmail({
  role,
  category,
  area,
  locale,
  title,
  message,
  replyEmail = null,
  sourcePath = '/commentaires',
  userAgent = '',
  now = new Date(),
}) {
  const submittedAt = (now instanceof Date ? now : new Date(now)).toISOString();
  const feedbackId = generateFeedbackId(now instanceof Date ? now : new Date(now));
  const cleanTitle = stripControlChars(title, { singleLine: true }).slice(0, FEEDBACK_LIMITS.titleMax);
  const cleanMessage = stripControlChars(message, { singleLine: false }).slice(0, FEEDBACK_LIMITS.messageMax);
  const tags = buildFeedbackTags({ role, category, area, locale });
  const keywords = extractFeedbackKeywords({
    title: cleanTitle,
    message: cleanMessage,
    role,
    category,
    area,
  });
  const userAgentSummary = summarizeUserAgent(userAgent);

  const payload = {
    schema: 'pharmasoins.feedback.v1',
    feedbackId,
    submittedAt,
    source: 'web-feedback',
    triageStatus: 'new',
    role,
    category,
    area,
    locale,
    sourcePath: sanitizeSourcePath(sourcePath),
    tags,
    keywords,
    title: cleanTitle,
    message: cleanMessage,
    replyEmail: replyEmail || null,
    privacyConfirmed: true,
    piiBlocked: false,
    userAgentSummary,
  };

  const subjectPrefix = `[PHARMASOINS-FEEDBACK] [role:${role}] [cat:${category}] [area:${area}] [lang:${locale}] `;
  const maxTitleInSubject = Math.max(20, 180 - subjectPrefix.length);
  const subject = `${subjectPrefix}${cleanTitle.slice(0, maxTitleInSubject)}`;
  const jsonPretty = JSON.stringify(payload, null, 2);

  const text = [
    `Nouveau commentaire / feedback Pharmasoins (${feedbackId})`,
    '',
    `Role      : ${role}`,
    `Category  : ${category}`,
    `Area      : ${area}`,
    `Locale    : ${locale}`,
    `Source    : ${payload.sourcePath}`,
    `Reply-To  : ${replyEmail || 'none'}`,
    `Keywords  : ${keywords.join(', ') || 'none'}`,
    `Tags      : ${tags.join(', ')}`,
    `Submitted : ${submittedAt}`,
    '',
    `Title: ${cleanTitle}`,
    '',
    'Message:',
    cleanMessage,
    '',
    '--- BEGIN PHARMASOINS_FEEDBACK_JSON ---',
    jsonPretty,
    '--- END PHARMASOINS_FEEDBACK_JSON ---',
  ].join('\n');

  const html = `<!doctype html>
<html lang="${locale === 'en' ? 'en' : 'fr-CA'}">
<body style="margin:0;padding:24px;background:#f3f6f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#182c46;">
  <div style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #d5e2ea;border-radius:14px;overflow:hidden;">
    <div style="background:#086b65;color:#ffffff;padding:18px 22px;">
      <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.9;">Pharmasoins · Feedback (${escapeHtml(feedbackId)})</div>
      <h1 style="margin:6px 0 0;font-size:19px;line-height:1.3;">${escapeHtml(cleanTitle)}</h1>
    </div>
    <div style="padding:20px 22px;">
      <p style="margin:0 0 12px;font-size:13px;color:#526176;">
        <strong>Role:</strong> ${escapeHtml(role)} ·
        <strong>Category:</strong> ${escapeHtml(category)} ·
        <strong>Area:</strong> ${escapeHtml(area)} ·
        <strong>Locale:</strong> ${escapeHtml(locale)} ·
        <strong>Source:</strong> ${escapeHtml(payload.sourcePath)}
      </p>
      <p style="margin:0 0 12px;font-size:13px;color:#526176;">
        <strong>Reply-To:</strong> ${escapeHtml(replyEmail || 'none')} ·
        <strong>Client:</strong> ${escapeHtml(userAgentSummary)}
      </p>
      <p style="margin:0 0 16px;font-size:13px;color:#526176;">
        <strong>Keywords:</strong> ${escapeHtml(keywords.join(', ') || 'none')}
      </p>
      <div style="padding:14px 16px;background:#f7f9fc;border:1px solid #d5e2ea;border-radius:10px;white-space:pre-wrap;font-size:15px;line-height:1.6;margin-bottom:18px;">${escapeHtml(cleanMessage)}</div>
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#526176;text-transform:uppercase;">Agent Ingestion Payload (pharmasoins.feedback.v1)</p>
      <pre style="margin:0;padding:12px;background:#0b141b;color:#e6eef6;border-radius:8px;font-size:12px;line-height:1.5;overflow:auto;">--- BEGIN PHARMASOINS_FEEDBACK_JSON ---
${escapeHtml(jsonPretty)}
--- END PHARMASOINS_FEEDBACK_JSON ---</pre>
    </div>
  </div>
</body>
</html>`;

  const headers = {
    'X-Pharmasoins-Schema': 'pharmasoins.feedback.v1',
    'X-Pharmasoins-Feedback-Id': feedbackId,
    'X-Pharmasoins-Role': role,
    'X-Pharmasoins-Category': category,
    'X-Pharmasoins-Area': area,
    'X-Pharmasoins-Locale': locale,
    'X-Pharmasoins-Keywords': keywords.join(', ').slice(0, 240) || 'none',
  };

  const resendTags = [
    { name: 'source', value: 'web_feedback' },
    { name: 'role', value: sanitizeTagValue(role) },
    { name: 'category', value: sanitizeTagValue(category) },
    { name: 'area', value: sanitizeTagValue(area) },
    { name: 'locale', value: sanitizeTagValue(locale) },
  ];

  return {
    feedbackId,
    payload,
    subject,
    text,
    html,
    headers,
    resendTags,
    tags,
    keywords,
  };
}
