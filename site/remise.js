import { handoffCopy } from '/consultation-handoff-copy.js';
import { drawHandoff, handoffFetch } from '/consultation-handoff.js?v=20261225-ux15';
import { renderAddenda, renderAnswers } from '/consultation-display.js';
import { followupCopy, followupDate, followupUrl, preferredFollowupLocale, statusLabel } from '/consultation-followup-copy.js';
import { AI_CLIENT_TIMEOUT_MS, fetchAiWithTimeout, resolveAiApiUrl } from '/relay/v1/ai-endpoint.js';

const $ = (id) => document.getElementById(id);

function safeHref(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.startsWith('//')) return '';
  if (/^\/(?!\/)/.test(raw)) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch { /* invalid URL */ }
  return '';
}
// The pharmacy viewer's own FR / EN choice, not the patient's 8-language intake locale.
let viewLang = detectViewLang();
const locale = preferredFollowupLocale();
document.documentElement.lang = locale;
const copy = handoffCopy(locale);
document.title = copy.title + ' — Pharmasoins';
const followup = followupCopy(locale);
let ref;
let caseId;
let claimed = false;
let archivedSource = null;
let busy = false;
let navigation = 0;
let lastTrackSignature = null;
let lastTrackState = null;
let lastApptAt = null;
let lastHasSummary = false;
let pollTimer = null;

const messages = {
  'patient-access-required': copy.inaccessible,
  'handoff-disabled': copy.closed,
  expired: copy.expired,
  revoked: copy.revoked,
  'claimed-locked': followup.claimedLocked,
  'claimed-immutable': followup.claimedLocked,
};

const say = (code) => { $('message').textContent = messages[code] || copy.invalid; };
const buttons = ['replace', 'revoke', 'recover-request', 'delete-form', 'addendum-add', 'create-new-code'];
const PROGRESS_STEPS = ['patient_form', 'tech_confirmed', 'pharmacist_eval', 'intervention', 'follow_up', 'completed'];
const PROGRESS_COPY = ['stepForm', 'stepTech', 'stepEval', 'stepIntervention', 'stepFollowup', 'stepDone'];

function whenText(value) {
  if (value === undefined || value === null || value === '') return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: 'America/Toronto', dateStyle: 'full', timeStyle: 'short',
    }).format(date);
  } catch {
    return followupDate(value, locale);
  }
}

// The two public numbers are the only callable links; the wording after them comes from the
// patient-language catalog and never claims a response delay.
function paintEmergency(node) {
  if (!node) return;
  node.replaceChildren();
  node.append(followup.emergencyBannerLead ?? '');
  const urgent = document.createElement('a');
  urgent.href = 'tel:911';
  urgent.textContent = '911';
  node.append(urgent, followup.emergencyBannerMid ?? '');
  const info = document.createElement('a');
  info.href = 'tel:811';
  info.textContent = '811';
  node.append(info, followup.emergencyBannerTail ?? '');
}

function clearQr() {
  $('replacement').hidden = true;
  $('replacement-link').removeAttribute('href');
  $('replacement-link').textContent = '';
  if ($('replacement-link-label')) $('replacement-link-label').textContent = '';
  if ($('replacement-note')) $('replacement-note').textContent = '';
  $('show-code').textContent = '';
  $('copy-status').textContent = '';
  $('replacement-qr').width = 0;
}

function clearDetails() {
  $('patient-details').hidden = true;
  if ($('apercu-panel')) $('apercu-panel').hidden = true;
  if ($('apercu-pin-box')) $('apercu-pin-box').hidden = true;
  if ($('apercu-pin-input')) $('apercu-pin-input').value = '';
  if ($('apercu-pin-status')) $('apercu-pin-status').textContent = '';
  if ($('apercu-answers')) {
    $('apercu-answers').replaceChildren();
    $('apercu-answers').hidden = true;
  }
  if ($('apercu-banner')) $('apercu-banner').textContent = '';
  if ($('apercu-subtext')) $('apercu-subtext').textContent = '';
  if ($('apercu-translation-status')) {
    $('apercu-translation-status').hidden = true;
    $('apercu-translation-status').textContent = '';
  }
  if ($('apercu-translation-original')) {
    $('apercu-translation-original').hidden = true;
    $('apercu-translation-original').open = false;
    delete $('apercu-translation-original').dataset.translationKey;
    $('apercu-translation-original').querySelector('dl')?.replaceChildren();
  }
  resetApercuState();
  if ($('apercu-signup')) { $('apercu-signup').hidden = false; $('apercu-signup').href = '/inscription'; }
  if ($('apercu-signin')) { $('apercu-signin').hidden = false; $('apercu-signin').href = '/connexion'; }
  if ($('apercu-vault')) { $('apercu-vault').hidden = true; $('apercu-vault').href = '/tableau'; }
  $('patient-actions').hidden = true;
  $('replacement').hidden = true;
  $('new-code-block').hidden = true;
  if ($('patient-refused-alert')) $('patient-refused-alert').hidden = true;
  if ($('patient-refused-title')) $('patient-refused-title').textContent = '';
  if ($('patient-refused-body')) $('patient-refused-body').textContent = '';
  if ($('replacement-link-label')) $('replacement-link-label').textContent = '';
  if ($('apercu-refuse')) { $('apercu-refuse').hidden = true; $('apercu-refuse').disabled = false; }
  if ($('apercu-trust-note')) $('apercu-trust-note').textContent = '';
  $('addendum-block').hidden = true;
  $('addenda-block').hidden = true;
  $('patient-tracking-card').hidden = true;
  $('intervention-summary-block').hidden = true;
  $('patient-followups-block').hidden = true;
  $('email-receipt-box').hidden = true;
  if ($('email-receipt-input')) $('email-receipt-input').value = '';
  if ($('patient-notify-box')) $('patient-notify-box').hidden = true;
  if ($('patient-notify-btn')) $('patient-notify-btn').disabled = false;
  if ($('local-tracking-card')) $('local-tracking-card').hidden = true;
  if ($('local-notify-box')) $('local-notify-box').hidden = true;
  if ($('local-notify-btn')) $('local-notify-btn').disabled = false;
  if ($('local-email-box')) $('local-email-box').hidden = true;
  if ($('local-email-input')) $('local-email-input').value = '';
  if (pollTimer && typeof clearInterval === 'function') clearInterval(pollTimer);
  pollTimer = null;
  lastTrackSignature = null;
  lastTrackState = null;
  lastApptAt = null;
  lastHasSummary = false;
  archivedSource = null;
  claimed = false;
  $('new-code-storage').checked = false;
  $('new-code-consents').hidden = false;
  $('create-new-code').hidden = false;
  for (const name of ['answers', 'status-history', 'recovery-output', 'prepared-status', 'copy-status',
    'receiving-pharmacy', 'followup-expiry', 'qr-validity', 'code-notice', 'claimed-notice', 'addendum-status', 'addenda',
    'new-code-message', 'patient-emergency', 'patient-case-code', 'patient-appointment-banner', 'patient-wait-position',
    'patient-wait-note', 'patient-progress-list', 'patient-notify-btn', 'patient-notify-status', 'intervention-summary-title',
    'intervention-summary-meta', 'intervention-summary-text', 'patient-followups-title', 'patient-followups-list',
    'email-receipt-btn', 'email-receipt-status', 'local-progress-title', 'local-progress-list',
    'local-notify-btn', 'local-notify-status', 'local-email-btn', 'local-email-status'])
    $(name)?.replaceChildren();
  $('replacement-link').removeAttribute('href');
  $('replacement-link').textContent = '';
  $('replacement-qr').width = 0;
  if ($('local-receipt')) $('local-receipt').hidden = true;
  if ($('local-pin-box')) $('local-pin-box').hidden = true;
  if ($('local-copy-status')) $('local-copy-status').textContent = '';
  if ($('local-qr')) $('local-qr').width = 0;
  $('addendum-text').value = '';
}

const APERCU_INTENTS = {
  fr: {
    symptoms: 'Nouveaux symptômes ou malaise',
    renewal: 'Renouvellement / modification d’ordonnance',
    'chronic-followup': 'Suivi d’une condition chronique',
    prevention: 'Prévention ou vaccination',
    other: 'Autre demande',
  },
  en: {
    symptoms: 'New symptoms or discomfort',
    renewal: 'Prescription renewal / change',
    'chronic-followup': 'Chronic condition follow-up',
    prevention: 'Prevention or vaccination',
    other: 'Other request',
  },
};

const APERCU_COURSE = {
  fr: { sudden: 'Apparition soudaine', progressive: 'Apparition progressive', unknown: 'Inconnue' },
  en: { sudden: 'Sudden onset', progressive: 'Gradual onset', unknown: 'Unknown' },
};

const APERCU_BINARY = {
  fr: { yes: 'Oui', no: 'Non', 'not-applicable': 'Sans objet', undisclosed: 'Non précisé' },
  en: { yes: 'Yes', no: 'No', 'not-applicable': 'Not applicable', undisclosed: 'Not specified' },
};

// Labels for the pharmacy viewer's aperçu. Deliberately independent of the patient's intake
// language: the person reading the preview may work in the other official language.
const APERCU_LABELS = {
  fr: {
    translating: 'Traduction du texte clinique…',
    translatedFrom: 'Traduit de :',
    originalSummary: 'Voir le texte original',
    reference: 'Référence',
    clinicalCategory: 'Catégorie clinique',
    category: 'Catégorie',
    reason: 'Motif de consultation',
    onset: 'Début',
    course: 'Évolution',
    intensity: 'Intensité',
    location: 'Localisation',
    characteristics: 'Caractéristiques',
    associated: 'Symptômes associés',
    tried: 'Mesures essayées',
    product: 'Produit concerné',
    allergies: 'Allergies',
    intolerances: 'Intolérances',
    pregnancy: 'Grossesse',
    breastfeeding: 'Allaitement',
    redFlag: '[Drapeau rouge]',
    newFile: 'Nouveau dossier',
    consultation: 'Consultation',
    voyage: 'Santé voyage',
    vaccination: 'Vaccination',
    cou: 'Contraception orale d’urgence',
  },
  en: {
    translating: 'Translating clinical text…',
    translatedFrom: 'Translated from:',
    originalSummary: 'View original text',
    reference: 'Reference',
    clinicalCategory: 'Clinical category',
    category: 'Category',
    reason: 'Reason',
    onset: 'Onset',
    course: 'Course',
    intensity: 'Intensity',
    location: 'Location',
    characteristics: 'Characteristics',
    associated: 'Associated symptoms',
    tried: 'Tried so far',
    product: 'Product in question',
    allergies: 'Allergies',
    intolerances: 'Intolerances',
    pregnancy: 'Pregnancy',
    breastfeeding: 'Breastfeeding',
    redFlag: '[Attention]',
    newFile: 'New patient file',
    consultation: 'Consultation',
    voyage: 'Travel health',
    vaccination: 'Vaccination',
    cou: 'Emergency oral contraception',
  },
};

// Translation state. The original preview is always retained so the source text can be shown in a
// collapsible <details> and so switching the viewer language can re-request cleanly.
const apercu = {
  preview: null,
  pendingRef: null,
  hashKey: 'r',
  allowVault: false,
  translation: null,
  translatedSource: null,
  translationKey: null,
  loading: false,
  error: false,
  requestSeq: 0,
};

function resetApercuState() {
  apercu.preview = null;
  apercu.pendingRef = null;
  apercu.hashKey = 'r';
  apercu.allowVault = false;
  apercu.translation = null;
  apercu.translatedSource = null;
  apercu.translationKey = null;
  apercu.loading = false;
  apercu.error = false;
  apercu.requestSeq += 1;
}

function detectViewLang() {
  try {
    const site = globalThis.window?.pharmasoinsSiteLang?.get?.();
    if (site === 'en' || site === 'fr') return site;
  } catch { /* display only */ }
  try {
    const saved = localStorage.getItem('pharmasoins:lang');
    if (saved === 'en' || saved === 'fr') return saved;
  } catch { /* storage blocked */ }
  const html = String(document.documentElement.lang || '').toLowerCase();
  return html.startsWith('en') ? 'en' : 'fr';
}

const SUPPORTED_APERCU_LOCALES = ['fr', 'en', 'vi', 'es', 'el', 'it', 'zh-Hans', 'zh-Hant'];

function normalizeApercuLocale(value) {
  const raw = String(value ?? '').trim().replace(/_/g, '-');
  if (!raw) return 'fr';
  const exact = SUPPORTED_APERCU_LOCALES.find((code) => code.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;
  const lower = raw.toLowerCase();
  if (lower.startsWith('zh-hans') || lower === 'zh-cn' || lower === 'zh-sg') return 'zh-Hans';
  if (lower.startsWith('zh-hant') || lower === 'zh-tw' || lower === 'zh-hk') return 'zh-Hant';
  const base = lower.split('-')[0];
  if (['fr', 'en', 'vi', 'es', 'el', 'it'].includes(base)) return base;
  return 'fr';
}

function apercuSourceLocale() {
  return normalizeApercuLocale(apercu.preview?.locale);
}

const APERCU_SOURCE_LABELS = {
  fr: {
    fr: 'français',
    en: 'anglais',
    vi: 'vietnamien',
    es: 'espagnol',
    el: 'grec',
    it: 'italien',
    'zh-Hans': 'chinois simplifié',
    'zh-Hant': 'chinois traditionnel',
  },
  en: {
    fr: 'French',
    en: 'English',
    vi: 'Vietnamese',
    es: 'Spanish',
    el: 'Greek',
    it: 'Italian',
    'zh-Hans': 'Simplified Chinese',
    'zh-Hant': 'Traditional Chinese',
  },
};

function apercuSourceLabel(source, target) {
  const lang = target === 'en' ? 'en' : 'fr';
  const normalized = normalizeApercuLocale(source);
  return APERCU_SOURCE_LABELS[lang]?.[normalized] ?? normalized;
}

function ensureApercuTranslationNodes() {
  const panel = $('apercu-panel');
  if (!panel) return {};
  let status = $('apercu-translation-status');
  if (!status) {
    status = document.createElement('p');
    status.id = 'apercu-translation-status';
    status.className = 'note';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.hidden = true;
    panel.insertBefore(status, $('apercu-pin-box') || $('apercu-answers') || $('apercu-actions') || null);
  }
  let details = $('apercu-translation-original');
  if (!details) {
    details = document.createElement('details');
    details.id = 'apercu-translation-original';
    details.className = 'panel';
    details.hidden = true;
    const summary = document.createElement('summary');
    const body = document.createElement('dl');
    body.className = 'review';
    details.append(summary, body);
    panel.insertBefore(details, $('apercu-actions') || null);
  }
  return { status, details };
}

function paintApercuTranslation() {
  const { status, details } = ensureApercuTranslationNodes();
  if (!status || !details) return;
  const labels = APERCU_LABELS[viewLang] ?? APERCU_LABELS.fr;
  const source = apercu.translatedSource || apercuSourceLocale();
  if (apercu.loading) {
    status.hidden = false;
    status.textContent = labels.translating;
    details.hidden = true;
    return;
  }
  if (!apercu.translation) {
    status.hidden = true;
    status.textContent = '';
    details.hidden = true;
    return;
  }
  status.hidden = false;
  status.textContent = labels.translatedFrom + ' ' + apercuSourceLabel(source, viewLang);
  const summary = details.querySelector('summary');
  if (summary) summary.textContent = labels.originalSummary + ' (' + apercuSourceLabel(source, viewLang) + ')';
  const list = details.querySelector('dl');
  if (list) {
    list.replaceChildren();
    const original = apercu.preview ?? {};
    const originalAnswers = original.answers ?? {};
    const originalCtx = original.clinicalContext ?? {};
    const addOriginal = (label, value) => {
      if (value === undefined || value === null || value === '') return;
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = String(value);
      list.append(dt, dd);
    };
    addOriginal(labels.reason, typeof original.motif === 'string' ? original.motif : originalAnswers.reason);
    const originalQa = Array.isArray(original.dynamicQa) ? original.dynamicQa : originalAnswers.dynamicQa;
    if (Array.isArray(originalQa)) {
      for (const qa of originalQa) {
        if (!qa?.question || qa?.answer === undefined || qa?.answer === null || qa?.answer === '') continue;
        addOriginal(qa.question, qa.answer);
      }
    }
    addOriginal(labels.onset, originalAnswers.onset);
    addOriginal(labels.course, originalAnswers.course);
    addOriginal(labels.intensity, Number.isInteger(originalAnswers.intensity) ? `${originalAnswers.intensity} / 10` : originalAnswers.intensity);
    addOriginal(labels.location, originalAnswers.location);
    addOriginal(labels.characteristics, originalAnswers.quality);
    addOriginal(labels.associated, originalAnswers.associated);
    addOriginal(labels.tried, originalAnswers.tried);
    addOriginal(labels.product, originalAnswers.product);
    addOriginal(viewLang === 'en' ? 'Other' : 'Autres renseignements', originalAnswers.other);
    addOriginal(labels.allergies, originalCtx.allergies);
    addOriginal(labels.intolerances, originalCtx.intolerances);
  }
  details.hidden = false;
  if (details.dataset.translationKey !== (apercu.translationKey || '')) {
    details.open = true;
    details.dataset.translationKey = apercu.translationKey || '';
  }
}

function mergeApercuTranslation(preview, translation) {
  const answers = { ...(preview?.answers ?? {}) };
  const ctx = { ...(preview?.clinicalContext ?? {}) };
  const texts = translation?.clinicalTexts && typeof translation.clinicalTexts === 'object'
    && !Array.isArray(translation.clinicalTexts) ? translation.clinicalTexts : {};
  const text = (value) => (typeof value === 'string' && value.trim() ? value : '');
  const motif = text(translation?.motif) || text(texts.reason);
  if (motif) answers.reason = motif;
  for (const field of ['onset', 'location', 'quality', 'associated', 'tried', 'product']) {
    const value = text(texts[field]);
    if (value) answers[field] = value;
  }
  for (const field of ['allergies', 'intolerances']) {
    const value = text(texts[field]);
    if (value) ctx[field] = value;
  }
  if (Array.isArray(translation?.dynamicQa)) {
    const source = Array.isArray(answers.dynamicQa) ? answers.dynamicQa : [];
    const translated = translation.dynamicQa;
    const byId = new Map(translated.filter((qa) => qa?.id).map((qa) => [String(qa.id), qa]));
    const mergeQa = (base, qa) => {
      const answer = text(qa?.answer);
      return {
        ...base,
        id: base?.id ?? qa?.id ?? '',
        group: qa?.group ?? base?.group ?? 'clinical',
        question: text(qa?.question) || base?.question || '',
        answer: answer && answer !== '—' ? answer : (base?.answer || ''),
        isRedFlag: Boolean(qa?.isRedFlag ?? base?.isRedFlag),
      };
    };
    answers.dynamicQa = [
      ...source.map((base, index) => mergeQa(
        base,
        (base?.id && byId.get(String(base.id))) || translated[index] || {},
      )),
      ...translated.slice(source.length).map((qa) => mergeQa({}, qa)),
    ];
  }
  return { ...preview, answers, clinicalContext: ctx };
}

function buildApercuTranslationPayload(sourceLocale) {
  const preview = apercu.preview ?? {};
  const answers = preview.answers ?? {};
  const ctx = preview.clinicalContext ?? {};
  const explicit = preview.clinicalTexts && typeof preview.clinicalTexts === 'object'
    && !Array.isArray(preview.clinicalTexts) ? preview.clinicalTexts : {};
  const text = (...values) => {
    const found = values.find((value) => typeof value === 'string' && value.trim());
    return found ? found.trim().slice(0, 4000) : '';
  };
  const motif = text(preview.motif, answers.reason, explicit.reason);
  const qaSource = Array.isArray(preview.dynamicQa) ? preview.dynamicQa
    : (Array.isArray(answers.dynamicQa) ? answers.dynamicQa : []);
  const dynamicQa = qaSource.slice(0, 25).map((qa) => {
    const entry = {
      question: String(qa?.question ?? '').slice(0, 2000),
      answer: String(qa?.answer ?? '').slice(0, 4000),
    };
    if (qa?.id !== undefined && qa?.id !== null && String(qa.id)) entry.id = String(qa.id);
    if (qa?.group) entry.group = String(qa.group).slice(0, 32);
    if (qa?.isRedFlag) entry.isRedFlag = true;
    return entry;
  }).filter((qa) => qa.question || qa.answer);
  // Whitelist clinical free text only. Identity fields (name, RAMQ, DOB, phone, email, address)
  // are never read here, so they can never be sent even if the preview object grows new fields.
  const clinicalTexts = {};
  const setText = (key, value) => {
    const clean = text(value);
    if (clean) clinicalTexts[key] = clean;
  };
  setText('reason', motif);
  setText('onset', text(explicit.onset, answers.onset));
  setText('location', text(explicit.location, answers.location));
  setText('quality', text(explicit.quality, answers.quality));
  setText('associated', text(explicit.associated, answers.associated));
  setText('tried', text(explicit.tried, answers.tried));
  setText('product', text(explicit.product, answers.product));
  setText('allergies', text(explicit.allergies, ctx.allergies));
  setText('intolerances', text(explicit.intolerances, ctx.intolerances));
  return { sourceLocale, targetLocale: viewLang, motif, dynamicQa, clinicalTexts };
}

function hasTranslatableContent(payload) {
  return Boolean(payload?.motif || payload?.dynamicQa?.length || Object.keys(payload?.clinicalTexts ?? {}).length);
}

function needsAiTranslationUpgrade(payload, data) {
  if (data?.source && data.source !== 'protocol-local' && data.source !== 'noop') return false;
  const texts = payload?.clinicalTexts && typeof payload.clinicalTexts === 'object'
    ? payload.clinicalTexts : {};
  const hasFreeTexts = Object.entries(texts).some(
    ([key, value]) => key !== 'reason' && typeof value === 'string' && value.trim().length > 0,
  );
  if (hasFreeTexts) return true;
  if (payload?.motif && String(data?.motif ?? '').trim() === String(payload.motif).trim()) {
    return true;
  }
  return false;
}

async function requestApercuTranslation(payload) {
  const body = JSON.stringify(payload);
  let bestFallback = null;
  for (const endpoint of ['/relay/v1/handoff/ai-translate', '/api/ai/translate']) {
    try {
      const response = endpoint.startsWith('/api/ai/')
        ? await fetchAiWithTimeout(endpoint, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body,
          }, { timeoutMs: AI_CLIENT_TIMEOUT_MS })
        : await fetch(endpoint, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body,
          });
      if (!response.ok) continue;
      const data = await response.json().catch(() => null);
      if (data?.ok && data.translated) {
        if (!needsAiTranslationUpgrade(payload, data)) return data;
        if (!bestFallback || (data.source && data.source !== 'protocol-local')) bestFallback = data;
      }
    } catch { /* try the next endpoint */ }
  }
  return bestFallback;
}

function extractApercuTranslation(data) {
  const raw = data?.translated;
  let body = null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    body = raw.translated && typeof raw.translated === 'object' && !Array.isArray(raw.translated)
      ? raw.translated : raw;
  } else if (data?.translation && typeof data.translation === 'object' && !Array.isArray(data.translation)) {
    body = data.translation;
  } else if (data?.motif || data?.dynamicQa || data?.clinicalTexts) {
    body = data;
  }
  if (!body) return null;
  const clinicalTexts = body.clinicalTexts && typeof body.clinicalTexts === 'object'
    && !Array.isArray(body.clinicalTexts) ? body.clinicalTexts : {};
  const motif = typeof body.motif === 'string' ? body.motif : '';
  const dynamicQa = Array.isArray(body.dynamicQa) ? body.dynamicQa : null;
  if (!motif && !dynamicQa && !Object.keys(clinicalTexts).length) return null;
  return { motif, dynamicQa, clinicalTexts };
}

function repaintApercu() {
  if (!apercu.preview) return;
  renderApercuData(apercu.preview, apercu.pendingRef, apercu.hashKey, {
    allowVault: apercu.allowVault,
    preserveState: true,
  });
}

async function maybeTranslateApercu() {
  if (!apercu.preview) return;
  const sourceLocale = apercuSourceLocale();
  const key = sourceLocale + '>' + viewLang;
  if (sourceLocale === viewLang) {
    apercu.requestSeq += 1;
    const changed = Boolean(apercu.translation || apercu.loading || apercu.error);
    apercu.translation = null;
    apercu.translatedSource = null;
    apercu.translationKey = key;
    apercu.loading = false;
    apercu.error = false;
    if (changed) repaintApercu();
    else paintApercuTranslation();
    return;
  }
  if (apercu.translationKey === key && (apercu.translation || apercu.loading || apercu.error)) return;
  apercu.translationKey = key;
  apercu.translation = null;
  apercu.translatedSource = null;
  apercu.loading = true;
  apercu.error = false;
  const request = ++apercu.requestSeq;
  paintApercuTranslation();
  const payload = buildApercuTranslationPayload(sourceLocale);
  if (!hasTranslatableContent(payload)) {
    apercu.loading = false;
    paintApercuTranslation();
    return;
  }
  const data = await requestApercuTranslation(payload);
  if (request !== apercu.requestSeq || apercu.translationKey !== key) return;
  apercu.loading = false;
  const translated = extractApercuTranslation(data);
  if (translated) {
    apercu.translation = translated;
    apercu.translatedSource = sourceLocale;
    repaintApercu();
  } else {
    apercu.error = true;
    paintApercuTranslation();
  }
}

function updateViewLang(next) {
  const target = next === 'en' ? 'en' : 'fr';
  if (target === viewLang) return;
  viewLang = target;
  if (!apercu.preview) return;
  apercu.requestSeq += 1;
  apercu.translation = null;
  apercu.translatedSource = null;
  apercu.translationKey = null;
  apercu.loading = false;
  apercu.error = false;
  repaintApercu();
  void maybeTranslateApercu();
}

function bindApercuLinks(pendingRef, hashKey, { allowVault = false, signupVisible = true } = {}) {
  const hashSuffix = `#${hashKey}=${encodeURIComponent(pendingRef)}`;
  const wire = (node, base) => {
    if (!node) return;
    node.href = base + hashSuffix;
    node.onclick = () => {
      try { sessionStorage.setItem('ps_pending_claim_ref', pendingRef); } catch { /* storage blocked */ }
    };
  };
  if (allowVault) {
    if ($('apercu-signup')) $('apercu-signup').hidden = true;
    if ($('apercu-signin')) $('apercu-signin').hidden = true;
    if ($('apercu-vault')) {
      $('apercu-vault').hidden = false;
      $('apercu-vault').className = 'button primary';
      $('apercu-vault').textContent = viewLang === 'en' ? 'Open my shared local folder' : 'Ouvrir mon dossier local partagé';
    }
  } else {
    if ($('apercu-signup')) $('apercu-signup').hidden = !signupVisible;
    if ($('apercu-signin')) $('apercu-signin').hidden = false;
    if ($('apercu-vault')) {
      $('apercu-vault').hidden = true;
      $('apercu-vault').className = 'button secondary';
    }
  }
  wire($('apercu-signup'), '/inscription');
  wire($('apercu-signin'), '/connexion');
  wire($('apercu-vault'), '/tableau');
}

// Only a signed-in pharmacy may decline a request it is looking at through the #r= scan route. The
// check fails closed on 401 / network errors so the patient-facing preview never shows the button.
async function syncApercuRefuse(pendingRef, hashKey) {
  const btn = $('apercu-refuse');
  if (!btn) return;
  const refuseCopy = followupCopy(viewLang);
  btn.textContent = refuseCopy.apercuRefuse || 'Refuser la consultation';
  btn.hidden = true;
  btn.disabled = false;
  btn.onclick = null;
  if (hashKey !== 'r' || !pendingRef) return;
  let self = null;
  try { self = await handoffFetch('pharmacy-self'); } catch { self = null; }
  if (!self?.ok) return;
  if (apercu.pendingRef !== pendingRef || apercu.hashKey !== hashKey) return;
  btn.hidden = false;
  btn.onclick = async () => {
    const confirmFn = typeof globalThis.confirm === 'function' ? globalThis.confirm : () => true;
    if (!confirmFn(refuseCopy.apercuRefuseConfirm)) return;
    btn.disabled = true;
    for (const id of ['apercu-signup', 'apercu-signin']) {
      const node = $(id);
      if (!node) continue;
      node.hidden = true;
      node.setAttribute?.('aria-disabled', 'true');
    }
    let result = null;
    try { result = await handoffFetch('pharmacy-refuse-ref', { ref: pendingRef }); } catch { result = null; }
    if (result?.ok) {
      btn.hidden = true;
      if ($('apercu-subtext')) $('apercu-subtext').textContent = refuseCopy.apercuRefuseDone;
      if ($('message')) $('message').textContent = refuseCopy.apercuRefuseDone;
      return;
    }
    btn.disabled = false;
    for (const id of ['apercu-signup', 'apercu-signin']) {
      const node = $(id);
      if (node) node.hidden = false;
    }
  };
}

function renderApercuData(preview, pendingRef, hashKey = 'r', { allowVault = false, preserveState = false } = {}) {
  const panel = $('apercu-panel');
  if (!panel) return;
  if (!preserveState) {
    apercu.preview = preview;
    apercu.pendingRef = pendingRef;
    apercu.hashKey = hashKey;
    apercu.allowVault = allowVault;
    apercu.translation = null;
    apercu.translatedSource = null;
    apercu.translationKey = null;
    apercu.loading = false;
    apercu.error = false;
    apercu.requestSeq += 1;
  }
  const langKey = viewLang;
  const labels = APERCU_LABELS[langKey] ?? APERCU_LABELS.fr;
  const viewerFollowup = followupCopy(langKey);
  const intents = APERCU_INTENTS[langKey];
  const courses = APERCU_COURSE[langKey];
  const binaries = APERCU_BINARY[langKey];
  const view = apercu.translation ? mergeApercuTranslation(preview, apercu.translation) : preview;
  $('apercu-banner').textContent = viewerFollowup.previewBanner || 'Aperçu partiel. La demande n’a pas été acceptée.';
  $('apercu-subtext').textContent = viewerFollowup.previewSubtext || '';
  if ($('apercu-signup')) $('apercu-signup').textContent = viewerFollowup.claimCta || 'Créer un compte pharmacie et assurer le suivi';
  if ($('apercu-signin')) $('apercu-signin').textContent = viewerFollowup.claimSignin || 'J’ai déjà un compte — Se connecter';
  if ($('apercu-trust-note')) $('apercu-trust-note').textContent = viewerFollowup.apercuTrustNote || '';

  const list = $('apercu-answers');
  list.replaceChildren();
  const addRow = (label, val) => {
    if (val === undefined || val === null || val === '') return;
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = String(val);
    list.append(dt, dd);
  };
  const a = view?.answers ?? {};
  const ctx = view?.clinicalContext ?? {};
  const categoryLabels = {
    consultation: labels.consultation,
    voyage: labels.voyage,
    vaccination: labels.vaccination,
    cou: labels.cou,
    'nouveau-dossier': labels.newFile,
  };
  addRow(labels.reference, view?.caseCode);
  const category = a.category ?? view?.category;
  if (category && categoryLabels[category]) {
    addRow(labels.clinicalCategory, categoryLabels[category]);
  }
  addRow(labels.category, intents[view?.intent] || view?.intent);
  addRow(labels.reason, a.reason);
  if (Array.isArray(a.dynamicQa)) {
    for (const qa of a.dynamicQa) {
      if (!qa?.question || !qa?.answer) continue;
      const flag = qa.isRedFlag && /^(oui|yes|s[ií]|c[oó]|ναι|是)\b/i.test(String(qa.answer)) ? ` ${labels.redFlag}` : '';
      addRow(qa.question, `${qa.answer}${flag}`);
    }
  }
  addRow(labels.onset, a.onset);
  addRow(labels.course, courses[a.course] || a.course);
  addRow(labels.intensity, Number.isInteger(a.intensity) ? `${a.intensity} / 10` : null);
  addRow(labels.location, a.location);
  addRow(labels.characteristics, a.quality);
  addRow(labels.associated, a.associated);
  addRow(labels.tried, a.tried);
  addRow(labels.product, a.product);
  addRow(labels.allergies, ctx.allergies);
  addRow(labels.intolerances, ctx.intolerances);
  addRow(labels.pregnancy, binaries[ctx.pregnant] || null);
  addRow(labels.breastfeeding, binaries[ctx.breastfeeding] || null);
  list.hidden = !list.children.length;

  bindApercuLinks(pendingRef, hashKey, { allowVault, signupVisible: true });
  panel.hidden = false;
  paintApercuTranslation();
  if (!preserveState) void maybeTranslateApercu();
  $('apercu-banner').focus?.();
  void syncApercuRefuse(pendingRef, hashKey);
}

function showPinQrApercu(qrValue, nav, { allowVault = false } = {}) {
  $('apercu-banner').textContent = followup.previewBanner || 'Aperçu partiel. La demande n’a pas été acceptée.';
  $('apercu-subtext').textContent = followup.previewSubtext || '';
  if ($('apercu-pin-status')) $('apercu-pin-status').textContent = '';
  $('apercu-pin-box').hidden = false;
  $('apercu-answers').hidden = true;
  bindApercuLinks(qrValue, 'q', { allowVault, signupVisible: true });
  $('apercu-panel').hidden = false;
  $('apercu-pin-input')?.focus?.();
  if ($('apercu-pin-input')) {
    $('apercu-pin-input').onkeydown = (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault?.();
      $('apercu-pin-unlock')?.click?.();
    };
  }
  $('apercu-pin-unlock').onclick = async () => {
    const pin = ($('apercu-pin-input')?.value ?? '').trim();
    if (!pin) {
      $('apercu-pin-status').textContent = 'Entrez le code d’accès fourni par le patient.';
      return;
    }
    $('apercu-pin-unlock').disabled = true;
    try {
      const { decodePinQr } = await import('/relay/v1/vault-crypto.js');
      const decoded = await decodePinQr(qrValue, pin);
      if (nav !== navigation) return;
      const form = decoded?.form ?? {};
      $('apercu-pin-status').textContent = '';
      $('apercu-pin-box').hidden = true;
      renderApercuData({
        locale: normalizeApercuLocale(form.locale),
        intent: form.intent ?? null,
        answers: form.answers ?? {},
        clinicalContext: {
          allergies: form.identity?.allergies || form.answers?.allergies || null,
          intolerances: form.identity?.intolerances || form.answers?.intolerances || null,
          pregnant: form.identity?.pregnant ?? null,
          breastfeeding: form.identity?.breastfeeding ?? null,
        },
      }, qrValue, 'q', { allowVault });
    } catch (err) {
      $('apercu-pin-status').textContent = err?.message === 'pin-qr-expired'
        ? 'Ce code QR a expiré (validité 7 jours). Demandez au patient de préparer une nouvelle demande.'
        : 'Code d’accès invalide ou code QR illisible.';
    } finally {
      if ($('apercu-pin-unlock')) $('apercu-pin-unlock').disabled = false;
    }
  };
}

async function openQrScan(qrValue, qrKind) {
  const nav = navigation;
  const hashKey = qrKind === 'vault-qr' ? 'v' : 'q';
  const forwardTo = (basePath) => {
    try {
      sessionStorage.setItem('ps_pending_claim_ref', qrValue);
      location.replace(basePath);
    } catch {
      location.replace(`${basePath}#${hashKey}=${encodeURIComponent(qrValue)}`);
    }
  };
  const config = await handoffFetch('pharmacy-config');
  if (nav !== navigation) return;
  if (config.ok) {
    const account = await handoffFetch('pharmacy-self');
    if (nav !== navigation) return;
    if (account.ok) {
      forwardTo('/tableau');
      return;
    }
    if (qrKind === 'pin-qr' && $('apercu-panel')) {
      showPinQrApercu(qrValue, nav, { allowVault: false });
      return;
    }
    forwardTo('/connexion');
    return;
  }
  if (!String(location?.protocol ?? '').startsWith('http')) {
    $('message').textContent = copy.professionalClosed;
    $('message').focus?.();
    return;
  }
  try {
    const { detectVaultState, RemoteCloudAdapter, peekActiveVaultSession } = await import('/vault-adapters.js?v=20261225-oracle1');
    if (nav !== navigation) return;
    const activeSess = peekActiveVaultSession?.() ?? null;
    const [vaultState, remoteStatus] = await Promise.all([
      detectVaultState({ includeMeta: false }),
      RemoteCloudAdapter?.status?.().catch(() => null),
    ]);
    if (nav !== navigation) return;
    if ((remoteStatus?.configured && remoteStatus?.authenticated) || activeSess?.mode === 'remote') {
      forwardTo('/tableau');
      return;
    }
    if (qrKind === 'pin-qr' && !vaultState.lan?.available && !vaultState.hasMeta && $('apercu-panel')) {
      showPinQrApercu(qrValue, nav, { allowVault: true });
      return;
    }
    forwardTo('/tableau');
  } catch {
    $('message').textContent = copy.professionalClosed;
    $('message').focus?.();
  }
}

async function openLocalReceipt(localId) {
  const nav = navigation;
  if (!String(location?.protocol ?? '').startsWith('http')) {
    say('invalid');
    return;
  }
  try {
    const [{ deleteLocalHandoff, getLocalHandoff }, { qrMatrixAuto }, { downloadQrPng }] = await Promise.all([
      import('/consultation-local.js'),
      import('/relay/v1/qr.js'),
      import('/consultation-handoff.js?v=20261225-ux15'),
    ]);
    if (nav !== navigation) return;
    const entry = getLocalHandoff(localId);
    if (!entry) { say('invalid'); return; }
    $('local-receipt').hidden = false;
    $('local-heading').textContent = entry.kind === 'pin-qr'
      ? 'Présentez ce code QR et le code d’accès au comptoir'
      : 'Présentez ce code QR au comptoir';
    const stamp = whenText(entry.createdAt);
    $('local-meta').textContent = [entry.reason, stamp, entry.pharmacyName].filter(Boolean).join(' · ');
    const qrTarget = entry.url || entry.payload;
    const localQr = qrMatrixAuto(qrTarget);
    drawHandoff($('local-qr'), localQr.rows, { withLogo: false });
    $('local-qr').setAttribute('aria-label', copy.qrLabel);
    if (entry.kind === 'pin-qr' && entry.pin) {
      $('local-pin-box').hidden = false;
      const rawPin = String(entry.pin).trim();
      const tokens = rawPin
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .split(/[\s\u2010-\u2015-]+/)
        .filter(Boolean);
      const words = tokens.map((w) => w.toLowerCase());
      if (
        tokens.length === 3
        && /^[a-z]{3,12}$/i.test(tokens[0])
        && /^[a-z]{3,12}$/i.test(tokens[1])
        && /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/i.test(tokens[2])
      ) {
        $('local-pin-code').textContent = `${tokens[0].toLowerCase()}-${tokens[1].toLowerCase()}-${tokens[2].toUpperCase()}`;
      } else if (words.length >= 2 && words.length <= 8 && words.every((w) => /^[a-z]{3,12}$/.test(w))) {
        $('local-pin-code').textContent = words.join('-');
      } else {
        const compact = rawPin.replace(/[\s-]+/g, '').toUpperCase();
        $('local-pin-code').textContent = /^\d{6}$/.test(compact)
          ? `${compact.slice(0, 3)} ${compact.slice(3, 6)}`
          : (/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{12}$/.test(compact)
            ? `${compact.slice(0, 4)}-${compact.slice(4, 8)}-${compact.slice(8, 12)}`
            : rawPin);
      }
    } else {
      $('local-pin-box').hidden = true;
    }
    $('local-requests').href = followupUrl('/demandes', locale);
    $('local-new').href = followupUrl('/formulaire', locale);
    if ($('local-tracking-card')) {
      $('local-tracking-card').hidden = false;
      if ($('local-progress-title')) {
        $('local-progress-title').textContent = locale === 'en'
          ? 'Not yet sent — show this QR code at the counter'
          : 'Pas encore transmis — montrez ce code QR au comptoir';
      }
      if ($('local-progress-list')) {
        const li = document.createElement('li');
        li.className = 'progress-step is-pending';
        li.textContent = locale === 'en'
          ? 'This QR code is stored only on this device. No pharmacy has received it until it is scanned at the counter.'
          : 'Ce code QR est enregistré sur cet appareil seulement. Aucune pharmacie ne l’a reçu tant qu’il n’est pas scanné au comptoir.';
        $('local-progress-list').replaceChildren(li);
      }
    }
    syncNotifyControl($('local-notify-box'), $('local-notify-btn'), $('local-notify-status'), true);
    if ($('local-notify-btn')) {
      $('local-notify-btn').onclick = () => {
        if (typeof Notification !== 'function') {
          if ($('local-notify-status')) $('local-notify-status').textContent = followup.notifyUnsupported;
          return;
        }
        Notification.requestPermission().then(() => {
          syncNotifyControl($('local-notify-box'), $('local-notify-btn'), $('local-notify-status'), true);
        }).catch(() => {
          if ($('local-notify-status')) $('local-notify-status').textContent = followup.notifyUnsupported;
        });
      };
    }
    let resolvedEmailUrl = '';
    if (entry.url || qrTarget) {
      try {
        const parsedUrl = new URL(entry.url || qrTarget, location.origin);
        if (parsedUrl.pathname === '/remise' && /^#(?:case=[a-f0-9]{64}|r=[a-f0-9]{64})$/.test(parsedUrl.hash)) {
          resolvedEmailUrl = parsedUrl.href;
        }
      } catch { resolvedEmailUrl = ''; }
    }
    if ($('local-email-box')) {
      $('local-email-box').hidden = !resolvedEmailUrl;
      if (resolvedEmailUrl) {
        if ($('local-email-input')) {
          $('local-email-input').placeholder = followup.emailInputPlaceholder ?? '';
          $('local-email-input').value = '';
        }
        if ($('local-email-btn')) $('local-email-btn').textContent = followup.emailSend;
        if ($('local-email-status')) $('local-email-status').textContent = '';
        if ($('local-email-btn')) {
          $('local-email-btn').onclick = () => void submitEmailReceipt({
            inputEl: $('local-email-input'),
            btnEl: $('local-email-btn'),
            statusEl: $('local-email-status'),
            sendFn: async (email) => {
              try {
                const res = await fetch('/api/email-receipt', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ email, url: resolvedEmailUrl, locale, caseCode: 'QR' }),
                });
                return await res.json().catch(() => null);
              } catch {
                return null;
              }
            },
          });
        }
      }
    }
    $('local-download').onclick = () => {
      const fileName = entry.kind === 'vault-qr' ? 'pharmasoins-comptoir-qr.png' : 'pharmasoins-demande-qr.png';
      downloadQrPng($('local-qr'), fileName, {
        matrix: localQr.rows,
        withLogo: false,
        locale,
        hasPinSecret: entry.kind === 'pin-qr',
      });
    };
    $('local-copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(qrTarget);
        $('local-copy-status').textContent = copy.copied;
      } catch {
        $('local-copy-status').textContent = '';
      }
    };
    $('local-delete').onclick = () => {
      deleteLocalHandoff(entry.id);
      $('local-receipt').hidden = true;
      history.replaceState(null, '', location.pathname + location.search);
      $('message').textContent = followup.deleted;
      $('message').focus?.();
    };
    $('local-heading').focus?.();
  } catch {
    say('invalid');
  }
}

async function openScan(scanRef) {
  const nav = navigation;
  const config = await handoffFetch('pharmacy-config');
  if (nav !== navigation) return;
  if (!config.ok) {
    $('message').textContent = config.localFirst
      ? 'Mode local chiffré actif : demandez au patient son code QR chiffré ou utilisez le code QR affiché à la pharmacie.'
      : copy.professionalClosed;
    $('message').focus?.();
    return;
  }
  const account = await handoffFetch('pharmacy-self');
  if (nav !== navigation) return;
  if (account.ok) {
    try {
      sessionStorage.setItem('ps_pending_claim_ref', scanRef);
      location.replace('/tableau');
    } catch {
      location.replace('/tableau#r=' + scanRef);
    }
    return;
  }
  const preview = await handoffFetch('preview', { ref: scanRef });
  if (nav !== navigation) return;
  if (preview.ok && preview.preview && $('apercu-panel')) {
    renderApercuData(preview.preview, scanRef, 'r', { allowVault: false });
    return;
  }
  if (preview.code === 'already-claimed' && $('apercu-panel')) {
    $('message').textContent = 'Cette demande est déjà prise en charge. Connectez-vous si elle appartient à votre pharmacie.';
    $('apercu-answers').hidden = true;
    $('apercu-banner').textContent = followup.claimedLocked || '';
    $('apercu-subtext').textContent = '';
    bindApercuLinks(scanRef, 'r', { allowVault: false, signupVisible: false });
    $('apercu-panel').hidden = false;
    $('message').focus?.();
    return;
  }
  say(preview.code);
}

async function openCase(id) {
  const nav = navigation;
  const result = await handoffFetch('followup', { caseId: id });
  if (nav !== navigation) return;
  if (!result.ok) {
    say(result.code);
    if (['expired', 'revoked'].includes(result.code)) {
      await offerArchive(result.code === 'revoked' ? 'revokedNew' : 'expiredNew', { caseId: id });
    }
    return;
  }
  await openPatient(result, nav);
  if (nav === navigation && !claimed && (result.revoked || result.expired)) {
    await offerArchive(result.revoked ? 'revokedNew' : 'expiredNew', { caseId: id });
  }
}

function updateReference() {
  navigation += 1;
  busy = false;
  clearDetails();
  clearQr();
  const fragment = new URLSearchParams(location.hash.slice(1));
  const valid = (key) => /^[a-f0-9]{64}$/.test(fragment.get(key) ?? '') ? fragment.get(key) : null;
  ref = valid('r');
  caseId = ref ? null : valid('case');
  const qRaw = (fragment.get('q') ?? '').trim();
  const vRaw = (fragment.get('v') ?? '').trim();
  const qrValue = (!ref && !caseId)
    ? (qRaw.startsWith('PSQ1:') ? qRaw : (vRaw.startsWith('PSV1:') ? vRaw : null))
    : null;
  const qrKind = qrValue?.startsWith('PSV1:') ? 'vault-qr' : (qrValue ? 'pin-qr' : null);
  const localId = (!ref && !caseId && !qrValue) ? (fragment.get('local') ?? '').trim() || null : null;
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  for (const id of buttons) $(id).disabled = false;
  $('message').textContent = '';
  if (ref) { void openScan(ref); return; }
  if (caseId) { void openCase(caseId); return; }
  if (qrValue) { void openQrScan(qrValue, qrKind); return; }
  if (localId) { void openLocalReceipt(localId); return; }
  say('invalid');
}

async function offerArchive(messageKey, payload = ref ? { ref } : { caseId }) {
  const nav = navigation;
  const sourceRef = ref;
  const sourceCase = caseId;
  const result = await handoffFetch('archive', payload);
  const activeChanged = Boolean(ref || caseId) && (ref !== sourceRef || caseId !== sourceCase);
  if (nav !== navigation || activeChanged) return;
  if (!result.ok) {
    if (result.code === 'expired') {
      archivedSource = null;
      $('new-code-storage').checked = false;
      $('new-code-consents').hidden = true;
      $('new-code-message').textContent = followup.archivedUnavailable;
      $('create-new-code').hidden = true;
      $('new-code-block').hidden = false;
    } else {
      say(result.code);
    }
    return;
  }
  archivedSource = { nav, payload, activeRef: sourceRef, activeCase: sourceCase };
  $('new-code-consents').hidden = false;
  $('new-code-message').textContent = messageKey ? followup[messageKey] : '';
  $('create-new-code').textContent = followup.createNewCode;
  $('create-new-code').hidden = false;
  $('new-code-block').hidden = false;
  if (messageKey) $('new-code-message').focus?.();
}

async function action(name, done, payload = ref ? { ref } : { caseId }) {
  if (busy || (!ref && !caseId)) return;
  const before = navigation;
  busy = true;
  for (const id of buttons) $(id).disabled = true;
  $('message').textContent = '';
  const result = await handoffFetch(name, payload);
  try {
    if (before !== navigation) return;
    if (result.ok) await done(result, before);
    else if (result.code === 'intake-unavailable' && name === 'replace') $('message').textContent = copy.createFailed;
    else if (['expired', 'revoked'].includes(result.code)) {
      $('message').textContent = followup[result.code === 'revoked' ? 'revokedNew' : 'expiredNew'];
      await offerArchive(result.code === 'revoked' ? 'revokedNew' : 'expiredNew');
    } else say(result.code);
  } finally {
    if (before === navigation) {
      busy = false;
      for (const id of buttons) $(id).disabled = false;
      if ($('message').textContent) $('message').focus();
    }
  }
}

function trackingSignature(data) {
  const steps = PROGRESS_STEPS.map((key) => (progressStepDone(data?.workflowSteps, key) ? '1' : '0')).join('');
  const fus = Array.isArray(data?.followUps)
    ? data.followUps.map((f) => `${f.id ?? ''}:${f.status ?? ''}:${f.dueOn ?? ''}`).join(',')
    : '';
  return [
    data?.status?.state ?? '',
    data?.appointmentAt ?? '',
    data?.waitPosition?.position ?? '',
    steps,
    data?.interventionSummary?.text ? '1' : '0',
    fus,
  ].join('|');
}

function isCaseTerminal(data) {
  return Boolean(data?.expired || data?.revoked || ['done', 'cancelled', 'refused', 'unreachable'].includes(data?.status?.state));
}

// Legacy records saved the pharmacist's intervention under `documentation`. The unified six-step
// contract folds that work into `intervention`, so older dossiers still show the right progress.
function progressStepDone(workflowSteps, key) {
  if (!workflowSteps) return false;
  if (workflowSteps[key] === true) return true;
  return key === 'intervention' && workflowSteps.intervention !== true && workflowSteps.documentation === true;
}

const REMISE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function renderProgressList(listEl, workflowSteps, refused = false) {
  if (!listEl) return;
  listEl.replaceChildren();
  if (!workflowSteps) return;
  const done = PROGRESS_STEPS.map((key) => progressStepDone(workflowSteps, key));
  const current = done.findIndex((value) => !value);
  PROGRESS_STEPS.forEach((key, index) => {
    const item = document.createElement('li');
    const nodeMark = document.createElement('span');
    nodeMark.className = 'step-node';
    const caption = document.createElement('span');
    caption.className = 'step-caption';
    caption.textContent = followup[PROGRESS_COPY[index]];
    const sub = document.createElement('span');
    sub.className = 'step-status';
    const stepState = done[index]
      ? 'done'
      : index === current
        ? (refused ? 'refused' : 'current')
        : 'pending';
    item.dataset.state = stepState;
    sub.textContent = stepState === 'done'
      ? (followup.stepDoneSub ?? '')
      : stepState === 'refused'
        ? (followup.stepRefusedSub ?? '')
        : stepState === 'current'
          ? (followup.stepCurrentSub ?? '')
          : (followup.stepPendingSub ?? '');
    item.append(nodeMark, caption, sub);
    listEl.append(item);
  });
}

async function submitEmailReceipt({ inputEl, btnEl, statusEl, sendFn }) {
  if (!statusEl) return;
  let customEmail;
  if (inputEl) {
    customEmail = String(inputEl.value ?? '').trim();
    if (!REMISE_EMAIL_RE.test(customEmail)) {
      statusEl.textContent = followup.emailInvalid ?? followup.emailFailed;
      inputEl.focus?.();
      return;
    }
  }
  if (btnEl) btnEl.disabled = true;
  const result = await sendFn(customEmail);
  if (btnEl) btnEl.disabled = false;
  if (result?.ok) {
    statusEl.textContent = result.simulated === true ? followup.emailSimulated : followup.emailSent;
  } else if (result?.code === 'email-invalid') {
    statusEl.textContent = followup.emailInvalid ?? followup.emailFailed;
  } else if (result?.code === 'email-unavailable') {
    statusEl.textContent = followup.emailUnavailable ?? followup.emailFailed;
  } else {
    statusEl.textContent = followup.emailFailed;
  }
}

function syncNotifyControl(box, btn, status, available) {
  if (!box || !btn || !status) return;
  // Never surface "notifications blocked" clutter: hide the whole row when the browser has no
  // Notification API, permission is denied, or a claimed case is already terminal.
  if (typeof Notification === 'undefined' || !available || Notification.permission === 'denied') {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  if (Notification.permission === 'granted') {
    btn.textContent = followup.notifyActive;
    btn.disabled = true;
    status.textContent = followup.notifyHintOpenTab;
  } else {
    btn.textContent = followup.notifyEnable;
    btn.disabled = false;
    status.textContent = followup.notifyHintOpenTab;
  }
}

function syncNotifyUi(data) {
  syncNotifyControl(
    $('patient-notify-box'),
    $('patient-notify-btn'),
    $('patient-notify-status'),
    Boolean(caseId) && !(claimed && isCaseTerminal(data)),
  );
}

function emitTrackingNotification(prevAppt, prevSummary, nextData, prevState = lastTrackState) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const refusedNow = nextData?.status?.state === 'refused' && prevState !== 'refused';
  const body = refusedNow
    ? followup.refusedNotification
    : (!prevSummary && nextData?.interventionSummary?.text
      ? followup.notifySummaryReady
      : (!prevAppt && nextData?.appointmentAt
        ? followup.notifyApptConfirmed
        : `${followup.notifyUpdated} ${statusLabel(followup, nextData?.status?.state)}`));
  try {
    new Notification('Pharmasoins', {
      body,
      tag: 'pharmasoins-case-' + (nextData?.caseCode || 'update'),
    });
  } catch { /* notifications blocked or unsupported in this browser */ }
}

async function pollTrackingUpdate() {
  if (!caseId) return;
  const nav = navigation;
  const next = await handoffFetch('followup', { caseId }).catch(() => null);
  if (nav !== navigation || !next?.ok) return;
  if (isCaseTerminal(next)) {
    if (pollTimer && typeof clearInterval === 'function') clearInterval(pollTimer);
    pollTimer = null;
  }
  const nextSig = trackingSignature(next);
  if (lastTrackSignature !== null && nextSig !== lastTrackSignature) {
    const prevAppt = lastApptAt;
    const prevSummary = lastHasSummary;
    const prevState = lastTrackState;
    await openPatient(next, nav, { preserveFocus: true });
    if (nav === navigation) emitTrackingNotification(prevAppt, prevSummary, next, prevState);
  }
}

async function openPatient(data, before, { preserveFocus = false } = {}) {
  const { form, status, history: historyEntries, pharmacy, availableUntil, qrExpiresAt, addenda = [],
    caseCode = null, appointmentAt = null, waitPosition = null, workflowSteps = null,
    interventionSummary = null, followUps = [] } = data;
  const localized = await handoffFetch('config?lang=' + encodeURIComponent(locale));
  const recoveryEnabled = form.identity.email && (await handoffFetch('pharmacy-config')).ok;
  if (before !== navigation) return;
  if (!localized.ok) return say(localized.code);
  if (data.caseId) caseId = data.caseId;
  claimed = Boolean(pharmacy);
  const refused = status?.state === 'refused';
  $('message').textContent = '';
  $('handoff-title').textContent = followup.patientOverviewTitle;
  const statusLine = ({ state, updatedAt }) => statusLabel(followup, state) + ' · ' + followupDate(updatedAt, locale);
  $('prepared-status').textContent = statusLine(status);
  paintEmergency($('patient-emergency'));
  const receiving = $('receiving-pharmacy');
  receiving.hidden = !pharmacy;
  if (pharmacy) receiving.textContent = followup.pharmacy + ' · ' + pharmacy.name + ' · ' + pharmacy.address;
  const refusedAlert = $('patient-refused-alert');
  if (refusedAlert) {
    refusedAlert.hidden = !refused;
    if (refused) {
      $('patient-refused-title').textContent = followup.refusedTitle;
      $('patient-refused-body').textContent = followup.refusedBody;
    }
  }
  // Tracking: the case reference, a confirmed appointment or a ranked waitlist position, then the
  // seven workflow steps. The first unfinished step is the current one.
  const caseBadge = $('patient-case-code');
  caseBadge.hidden = !caseCode;
  caseBadge.textContent = caseCode ? followup.caseCodeLabel + ' · ' + caseCode : '';
  $('patient-progress-title').textContent = followup.progressTitle;
  const appointmentText = appointmentAt ? whenText(appointmentAt) : '';
  $('patient-appointment-banner').hidden = !appointmentText;
  $('patient-appointment-banner').textContent = appointmentText ? followup.confirmedAppt + ' · ' + appointmentText : '';
  const waiting = !appointmentAt && waitPosition?.position ? waitPosition : null;
  $('patient-wait-position').hidden = !waiting;
  $('patient-wait-note').hidden = !waiting;
  $('patient-wait-position').textContent = waiting
    ? followup.waitPosition.replace('{pos}', String(waiting.position)).replace('{total}', String(waiting.totalWaiting))
    : '';
  $('patient-wait-note').textContent = waiting ? followup.waitPriorityNote : '';
  renderProgressList($('patient-progress-list'), workflowSteps, refused);
  $('patient-tracking-card').hidden = !(caseCode || claimed || workflowSteps);
  const completed = status?.state === 'done' || progressStepDone(workflowSteps, 'completed');
  $('intervention-summary-title').textContent = followup.interventionTitle;
  $('print-patient-summary').textContent = followup.interventionPrint;
  if ($('copy-patient-summary')) $('copy-patient-summary').textContent = followup.copySummaryBtn;
  if ($('copy-patient-summary-status')) $('copy-patient-summary-status').textContent = '';
  $('intervention-summary-meta').textContent = [
    interventionSummary?.actType,
    interventionSummary?.recordedAt ? whenText(interventionSummary.recordedAt) : null,
  ].filter(Boolean).join(' · ');
  $('intervention-summary-text').textContent = interventionSummary?.text ?? '';
  $('intervention-summary-block').hidden = !interventionSummary?.text;
  if ($('completed-access-note')) {
    $('completed-access-note').hidden = !completed;
    $('completed-access-note').textContent = completed ? followup.completedAccessNote : '';
  }
  const followupsList = $('patient-followups-list');
  followupsList.replaceChildren();
  $('patient-followups-title').textContent = followup.followupsTitle;
  let followupCount = 0;
  for (const entry of Array.isArray(followUps) ? followUps : []) {
    const item = document.createElement('li');
    item.append([followupDate(entry.dueOn, locale), entry.appointmentAt ? whenText(entry.appointmentAt) : null,
      entry.actType, entry.occurrenceIndex && entry.plannedCount
        ? entry.occurrenceIndex + '/' + entry.plannedCount : null].filter(Boolean).join(' · '));
    const badge = document.createElement('span');
    badge.className = 'urgency-pill';
    badge.dataset.status = entry.status === 'completed' ? 'completed' : 'pending';
    badge.textContent = entry.status === 'completed' ? followup.followupCompleted : followup.followupPending;
    item.append(' ', badge);
    followupsList.append(item);
    followupCount += 1;
  }
  $('patient-followups-block').hidden = followupCount === 0;
  $('email-receipt-box').hidden = !caseId;
  if ($('email-receipt-input')) {
    $('email-receipt-input').placeholder = followup.emailInputPlaceholder ?? '';
    const savedEmail = String(form?.identity?.email ?? '').trim();
    if (!$('email-receipt-input').value && savedEmail) $('email-receipt-input').value = savedEmail;
  }
  $('email-receipt-btn').textContent = followup.emailSend;
  $('email-receipt-status').textContent = '';
  if ($('followup-expiry')) { $('followup-expiry').hidden = true; $('followup-expiry').textContent = ''; }
  // One concise availability line replaces the old duplicate QR/expiry notices.
  $('qr-validity').textContent = claimed
    ? followup.claimedTrackNote.replace('{pharmacy}', pharmacy.name)
    : (data.ref
      ? followup.qrValidTrackNote.replace('{date}', followupDate(qrExpiresAt, locale))
      : followup.qrValidTrackNote.replace('{date}', followupDate(availableUntil, locale)));
  if ($('code-notice')) $('code-notice').textContent = '';
  $('claimed-notice').hidden = !claimed;
  $('claimed-notice').textContent = claimed ? followup.claimedNotice : '';
  $('new-request').hidden = !(claimed || refused);
  $('new-request').textContent = followup.newRequest;
  $('new-request').href = '/formulaire?lang=' + encodeURIComponent(locale);
  $('patient-actions').hidden = claimed;
  $('edit-answers').hidden = claimed;
  $('delete-form').hidden = claimed;
  if (caseId) $('edit-answers').href = '/formulaire?lang=' + encodeURIComponent(locale) + '&modifier=' + caseId;
  const timeline = $('status-history');
  timeline.replaceChildren(...historyEntries.map((entry) => {
    const item = document.createElement('li');
    item.textContent = statusLine(entry);
    return item;
  }));
  timeline.hidden = !historyEntries.length;
  renderAnswers($('answers'), form, localized.definition, { maskRamq: true, maskIdentity: true, locale });
  renderAddenda($('addenda'), addenda, locale, followup.addendumPrefix);
  $('addenda-block').hidden = !addenda.length;
  $('addendum-block').hidden = !claimed;
  $('replace').hidden = claimed;
  $('revoke').hidden = claimed;
  $('recovery-output').replaceChildren();
  $('recover-request').hidden = !recoveryEnabled || claimed;
  $('qr-actions').hidden = claimed || !data.ref;
  $('patient-details').hidden = false;
  if (!preserveFocus) $('prepared-status').focus();
  lastTrackSignature = trackingSignature(data);
  lastTrackState = data?.status?.state ?? null;
  lastApptAt = data?.appointmentAt ?? null;
  lastHasSummary = Boolean(data?.interventionSummary?.text);
  syncNotifyUi(data);
  if (caseId && !isCaseTerminal(data) && !pollTimer && typeof setInterval === 'function') {
    pollTimer = setInterval(() => { void pollTrackingUpdate(); }, 15_000);
  } else if ((!caseId || isCaseTerminal(data)) && pollTimer) {
    if (typeof clearInterval === 'function') clearInterval(pollTimer);
    pollTimer = null;
  }
  if (data.ref && data.qr) {
    ref = data.ref;
    $('replacement').hidden = false;
    $('show-code').textContent = copy.show;
    if ($('replacement-link-label')) $('replacement-link-label').textContent = followup.linkLabel || 'Lien pour accéder à votre formulaire :';
    const safeQrUrl = safeHref(data.qr.url);
    if (safeQrUrl) $('replacement-link').href = safeQrUrl;
    else $('replacement-link').removeAttribute('href');
    $('replacement-link').textContent = safeQrUrl || String(data.qr.url ?? '');
    if ($('replacement-note')) $('replacement-note').textContent = '';
    $('replacement-qr').setAttribute('aria-label', copy.qrLabel);
    drawHandoff($('replacement-qr'), data.qr.matrix, { withLogo: true });
  }
}

$('handoff-title').textContent = copy.title;
$('new-request').textContent = followup.newRequest;
$('addendum-title').textContent = followup.addendumTitle;
$('addendum-help').textContent = followup.addendumHelp;
$('addendum-label').textContent = followup.addendumTitle;
$('addendum-add').textContent = followup.addendumAdd;
$('addenda-title').textContent = followup.addendaTitle;
$('delete-form').textContent = followup.deleteForm;
$('delete-form').title = followup.deleteConfirm;
$('edit-answers').textContent = followup.editAnswers;
$('new-code-storage-label').textContent = copy.storage;
$('addendum-text').placeholder = followup.addendumPlaceholder;
if ($('saved-link')) {
  $('saved-link').textContent = followup.saved;
  $('saved-link').href = followupUrl('/demandes', locale);
}
$('recover-request').textContent = followup.makeRecovery;
$('replace').textContent = copy.replaceCode;
$('revoke').textContent = copy.revokeCode;
$('patient-progress-title').textContent = followup.progressTitle;
$('patient-followups-title').textContent = followup.followupsTitle;
$('print-patient-summary').textContent = followup.interventionPrint;
$('email-receipt-btn').textContent = followup.emailSend;
$('print-patient-summary').addEventListener('click', () => {
  try { globalThis.print?.(); } catch { /* printing unavailable in this browser */ }
});
$('copy-patient-summary')?.addEventListener('click', async () => {
  const status = $('copy-patient-summary-status');
  const text = [
    $('intervention-summary-title')?.textContent,
    $('intervention-summary-meta')?.textContent,
    $('intervention-summary-text')?.textContent,
  ].filter(Boolean).join('\n\n');
  if (!text) return;
  try {
    if (!globalThis.navigator?.clipboard?.writeText) throw new Error('clipboard unavailable');
    await globalThis.navigator.clipboard.writeText(text);
    if (status) status.textContent = followup.copySummaryDone;
  } catch {
    if (status) status.textContent = '';
    $('intervention-summary-text')?.focus?.();
  }
});
$('email-receipt-btn').addEventListener('click', () => {
  if (!caseId) return;
  void submitEmailReceipt({
    inputEl: $('email-receipt-input'),
    btnEl: $('email-receipt-btn'),
    statusEl: $('email-receipt-status'),
    sendFn: (email) => handoffFetch('email-receipt', {
      caseId,
      origin: location.origin,
      ...(email ? { email } : {}),
    }),
  });
});
$('patient-notify-btn')?.addEventListener('click', () => {
  if (typeof Notification !== 'function') {
    if ($('patient-notify-status')) $('patient-notify-status').textContent = followup.notifyUnsupported;
    return;
  }
  Notification.requestPermission().then(() => {
    syncNotifyUi(lastTrackState ? { status: { state: lastTrackState } } : {});
  }).catch(() => {
    if ($('patient-notify-status')) $('patient-notify-status').textContent = followup.notifyUnsupported;
  });
});
document.addEventListener?.('visibilitychange', () => {
  if (document.visibilityState === 'visible' && caseId) void pollTrackingUpdate();
});
// theme.js dispatches this when the site FR / EN toggle changes on pages that expose it.
if (typeof window !== 'undefined') {
  window.addEventListener?.('pharmasoins:langchange', (event) => {
    updateViewLang(event?.detail?.lang);
  });
}
updateReference();
addEventListener('hashchange', updateReference);
$('recover-request').addEventListener('click', () => void action('recover', ({ proof }) => {
  const link = document.createElement('a');
  link.href = followupUrl('/demandes', locale, '#recuperer=' + proof);
  link.textContent = followup.openRecovery;
  $('recovery-output').replaceChildren(followup.simulated + ' · ', link);
  $('recovery-output').focus();
}));
$('delete-form').addEventListener('click', () => void action('delete', () => {
  history.replaceState(null, '', location.pathname + location.search);
  clearQr();
  updateReference();
  $('message').textContent = followup.deleted;
  $('message').focus();
}));
$('addendum-add').addEventListener('click', async () => {
  const text = $('addendum-text').value.trim();
  if (!text || busy) return;
  busy = true;
  $('addendum-add').disabled = true;
  const result = await handoffFetch('addendum', { ...(ref ? { ref } : { caseId }), text });
  busy = false;
  $('addendum-add').disabled = false;
  if (result.ok) {
    $('addendum-text').value = '';
    $('addendum-status').textContent = followup.addendumAdded;
    renderAddenda($('addenda'), result.addenda, locale, followup.addendumPrefix);
    $('addenda-block').hidden = !result.addenda.length;
  } else {
    $('addendum-status').textContent = followup.addendumFailed;
  }
});
$('create-new-code').addEventListener('click', async () => {
  const source = archivedSource;
  if (!source || source.nav !== navigation || busy) return;
  if (!$('new-code-storage').checked) {
    $('new-code-message').textContent = followup.renewConsentsRequired;
    $('new-code-storage').focus();
    return;
  }
  const nav = navigation;
  const sameRoute = () => {
    if (nav !== navigation || archivedSource !== source) return false;
    if (source.activeRef) return ref === source.activeRef;
    if (source.activeCase) return caseId === source.activeCase;
    return !ref && !caseId;
  };
  const refuseRenewal = (code) => {
    archivedSource = null;
    $('new-code-storage').checked = false;
    $('new-code-consents').hidden = true;
    $('create-new-code').hidden = true;
    $('new-code-block').hidden = false;
    $('new-code-message').textContent = code === 'claimed-immutable' || code === 'claimed-locked'
      ? followup.claimedLocked
      : code === 'patient-access-required' ? copy.inaccessible : followup.archivedUnavailable;
  };
  busy = true;
  $('create-new-code').disabled = true;
  try {
    const attempt = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, '0')).join('');
    const session = await handoffFetch('session', {});
    if (!sameRoute()) return;
    const result = session.ok ? await handoffFetch('renew', { ...source.payload, attempt }) : session;
    if (!sameRoute()) return;
    if (!result.ok) {
      if (['expired', 'claimed-immutable', 'claimed-locked', 'patient-access-required', 'request-closed'].includes(result.code)) {
        refuseRenewal(result.code);
      } else {
        $('new-code-message').textContent = copy.createFailed;
      }
      return;
    }
    const nextRef = result.ref;
    const view = await handoffFetch('patient', { ref: nextRef });
    if (!sameRoute()) return;
    if (!view.ok) {
      refuseRenewal(view.code);
      return;
    }
    // The renewal response already carries the receipt rebuilt for this page's origin; prefer it over
    // the patient projection so a proxy that has not been restarted cannot show the apex URL.
    if (result.url && result.matrix) view.qr = { url: result.url, matrix: result.matrix };
    ref = nextRef;
    caseId = view.caseId ?? caseId;
    $('new-code-block').hidden = true;
    $('new-code-storage').checked = false;
    $('new-code-message').textContent = '';
    await openPatient(view, navigation);
    if (nav !== navigation) return;
    // Update the route only once the renewed case is painted, so the URL never leads the screen.
    history.replaceState(null, '', location.pathname + location.search + '#case=' + (caseId ?? ''));
    archivedSource = null;
  } finally {
    if (nav === navigation) {
      busy = false;
      $('create-new-code').disabled = false;
    }
  }
});
$('revoke').addEventListener('click', () => {
  const revokedRef = ref;
  const revokedCase = caseId;
  void action('revoke', () => {
    history.replaceState(null, '', location.pathname + location.search);
    clearQr();
    updateReference();
    $('message').replaceChildren(followup.revokedRetained + ' ');
    const link = document.createElement('a');
    link.href = followupUrl('/demandes', locale);
    link.textContent = followup.saved;
    $('message').append(link);
    $('message').focus();
    void offerArchive(null, revokedRef ? { ref: revokedRef } : { caseId: revokedCase });
  });
});
$('replace').addEventListener('click', () => void action('replace', (result) => {
  ref = result.ref;
  // Keep the owner on the case route: #r= is now the pharmacist scan route, so a refresh from #r=
  // would send the patient into the scan-only redirect instead of their own request.
  history.replaceState(null, '', location.pathname + location.search
    + (caseId ? '#case=' + caseId : '#r=' + ref));
  $('replacement').hidden = false;
  $('show-code').textContent = copy.show;
  if ($('replacement-link-label')) $('replacement-link-label').textContent = followup.linkLabel || 'Lien pour accéder à votre formulaire :';
  const safeResultUrl = safeHref(result.url);
  if (safeResultUrl) $('replacement-link').href = safeResultUrl;
  else $('replacement-link').removeAttribute('href');
  $('replacement-link').textContent = safeResultUrl || String(result.url ?? '');
  if ($('replacement-note')) $('replacement-note').textContent = '';
  $('replacement-qr').setAttribute('aria-label', copy.qrLabel);
  drawHandoff($('replacement-qr'), result.matrix, { withLogo: true });
  $('show-code').focus();
}));
$('copy-replacement').textContent = copy.copyLink;
$('copy-replacement').addEventListener('click', async () => {
  const before = navigation;
  const link = $('replacement-link');
  try {
    await navigator.clipboard.writeText(link.href);
    if (before === navigation) $('copy-status').textContent = copy.copied;
  } catch {
    if (before === navigation) link.focus();
  }
});
