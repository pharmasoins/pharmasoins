import { CATALOG, LOCALES } from '/consultation/i18n.js';
import { DEFINITION } from '/consultation/definition.js';
import { renderPrintDom } from '/consultation/print-document.js';

const byId = (id) => document.getElementById(id);
const text = (id, value) => { const element = byId(id); if (element) element.textContent = value; };
const show = (id, visible) => byId(id)?.classList.toggle('hidden', !visible);
const setState = (id, value, kind = '') => {
  const element = byId(id);
  if (!element) return;
  element.textContent = value || '';
  element.classList.toggle('error', kind === 'error');
  element.classList.toggle('ok', kind === 'ok');
};

const LANG_KEY = 'consultation:lang';
const EDITABLE = ['draft', 'interviewing'];
const DELIVERED = ['submitted', 'booked', 'completed', 'cancelled'];
const LONG_FIELDS = ['reason', 'associated', 'tried', 'other', 'labs'];
const PATIENT_CONSENT_VERSION = DEFINITION.privacyGovernance?.consentVersion || '2026-12-loi25-rgam-v1';
const PRIVACY_OFFICER_EMAIL = DEFINITION.privacyGovernance?.officerEmail || 'confidentialite@pharmasoins.ca';
const PRIVACY_CONSENT_COPY = {
  fr: {
    title: 'Confidentialité et suivi à distance',
    summaryLine: 'Vos réponses servent uniquement à votre évaluation en pharmacie et sont envoyées de façon chiffrée. Urgence : 911 ou Info-Santé 811.',
    toggleOpen: 'Afficher les détails du consentement',
    toggleClose: 'Masquer les détails',
    purpose: 'Pourquoi : ces informations aident votre pharmacien à évaluer votre situation et à assurer votre suivi.',
    storage: 'Protection des données : votre dossier reste à votre pharmacie. L’envoi par code QR est chiffré et supprimé du serveur après au plus 24 h. Un outil informatique au Canada (ou localement à la pharmacie) peut aider à organiser la note sans vos renseignements personnels directs, toujours vérifiée par le pharmacien.',
    remote: 'Suivi à distance et urgence : vous acceptez un suivi à distance, tout en pouvant consulter en personne à la pharmacie. En cas d’urgence, appelez le 911 ou Info-Santé 811.',
    rightsPrefix: 'Vos droits : vous pouvez demander l’accès, la correction ou le retrait de votre consentement auprès du responsable de la confidentialité de votre pharmacie (ou ',
    rightsSuffix: ' pour le site).',
    label: 'J’ai lu et j’accepte les conditions de confidentialité et de suivi.',
    error: 'Veuillez lire et accepter les conditions de confidentialité et de suivi avant d’envoyer.',
  },
  en: {
    title: 'Privacy & Remote Follow-up',
    summaryLine: 'Your answers are used only for your pharmacy care and sent in encrypted form. Emergency: 911 or Info-Santé 811.',
    toggleOpen: 'Show consent details',
    toggleClose: 'Hide details',
    purpose: 'Why: this information helps your pharmacist assess your situation and provide follow-up care.',
    storage: 'Data protection: your file stays at your pharmacy. QR submission is encrypted and deleted from the server after at most 24 hours. A tool in Canada (or locally at the pharmacy) may help organize the note without your direct personal details, always reviewed by the pharmacist.',
    remote: 'Remote care & urgent help: you agree to remote follow-up, knowing an in-person pharmacy visit remains available. In an emergency, call 911 or Info-Santé 811.',
    rightsPrefix: 'Your rights: you can ask to view, correct, or withdraw your consent through your pharmacy’s privacy contact (or ',
    rightsSuffix: ' for the website).',
    label: 'I have read and accept the privacy and follow-up terms.',
    error: 'Please read and accept the privacy and follow-up terms before sending.',
  },
};
const privacyConsentCopy = () => PRIVACY_CONSENT_COPY[state.lang === 'en' ? 'en' : 'fr'];

function renderPrivacyConsent() {
  const copy = privacyConsentCopy();
  text('patient-privacy-consent-title', copy.title);
  text('patient-privacy-consent-summary', copy.summaryLine);
  const detailsOpen = Boolean(byId('patient-privacy-consent-details')?.open);
  text('patient-privacy-consent-toggle', detailsOpen ? copy.toggleClose : copy.toggleOpen);
  text('patient-privacy-consent-purpose', copy.purpose);
  text('patient-privacy-consent-storage', copy.storage);
  text('patient-privacy-consent-remote', copy.remote);
  text('patient-privacy-consent-label', copy.label);
  const rightsEl = byId('patient-privacy-consent-rights');
  if (rightsEl) {
    const link = document.createElement('a');
    link.href = `mailto:${PRIVACY_OFFICER_EMAIL}`;
    link.textContent = PRIVACY_OFFICER_EMAIL;
    rightsEl.replaceChildren(
      document.createTextNode(copy.rightsPrefix),
      link,
      document.createTextNode(copy.rightsSuffix),
    );
  }
  syncSubmitConsentGate();
}

function syncSubmitConsentGate() {
  const checked = Boolean(byId('patient-privacy-consent')?.checked);
  if (checked) {
    setState('patient-privacy-consent-error', '');
    show('patient-privacy-consent-error', false);
  }
}
const STAGE_GROUPS = [
  { key: 'groupSymptoms', ids: ['onset', 'course', 'location', 'quality', 'intensity', 'associated'] },
  { key: 'groupHistory', ids: ['alreadyConsulted', 'familyDoctorAware'] },
  { key: 'groupProducts', ids: ['product', 'productRecommendedBy', 'tried'] },
  {
    key: 'groupAdvanced',
    ids: ['onsetCircumstances', 'aggravating', 'relieving', 'labs', 'preferences', 'clsc', 'support'],
    details: true,
  },
];

const c = () => CATALOG[state.lang];
const randomId = () => `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
const editable = (consultation) => Boolean(consultation) && EDITABLE.includes(consultation.status);

const state = {
  lang: 'fr',
  explicitLang: false,
  storedPref: false,
  account: null,
  csrf: '',
  view: 'start',
  consultation: null,
  revision: 0,
  // The live draft: the only source the form renders from, so a relabel or an autosave can never
  // rebuild a control from stale server answers.
  answers: { publicAnswers: {}, privateAnswers: {} },
  stage: 1,
  guest: { publicAnswers: {} },
  guestStage: 1,
  list: [],
  hidden: [],
  messages: [],
  assistantConfigured: false,
  complete: false,
  phase: 'questioning',
  flags: [],
  human: false,
  busyTurn: false,
  submitting: false,
  submitId: null,
  dirty: false,
  saving: false,
  saveQueued: false,
  saveChain: Promise.resolve(),
  saveTimer: null,
  lastSaveOk: true,
  pharmacies: [],
  pharmacyId: '',
  slots: [],
  booking: null,
  heldBlockId: null,
  holdDeadline: 0,
  holdClock: null,
  unread: 0,
  lastNotificationId: 0,
  notificationsReady: false,
  notifyPref: 'on',
  poller: null,
};

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (state.csrf && method === 'POST') headers['x-consultation-csrf'] = state.csrf;
  try {
    const response = await fetch(`/consultation${path}`, {
      method, headers, credentials: 'same-origin', cache: 'no-store',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data;
    try { data = await response.json(); } catch { data = { ok: false, code: 'invalid-response' }; }
    return { status: response.status, ...data };
  } catch {
    return { status: 0, ok: false, code: 'network' };
  }
}

function authError(code) {
  const map = {
    'invalid-credentials': c().auth.wrong,
    'account-exists': c().auth.exists,
    'registration-refused': c().auth.exists,
    'weak-password': c().auth.weak,
    'invalid-email': c().auth.invalidEmail,
    'mail-unavailable': c().auth.noMail,
    'reset-invalid': c().auth.resetInvalid,
    'turn-in-progress': c().steps.pendingSave,
    network: c().draft.saveError,
  };
  return map[code] ?? c().draft.invalid;
}

// ---- language selection ----
// Valid ?lang= is the visit's explicit choice, then a stored preference, then the account locale,
// then French. The choice is written to the URL so a refresh cannot revert it.
function setupLanguages() {
  const select = byId('language');
  for (const code of LOCALES) {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = CATALOG[code].name;
    select.append(option);
  }
  const requested = new URLSearchParams(location.search).get('lang');
  if (LOCALES.includes(requested)) {
    state.lang = requested;
    state.explicitLang = true;
  } else {
    try {
      const stored = localStorage.getItem(LANG_KEY);
      if (LOCALES.includes(stored)) {
        state.lang = stored;
        state.storedPref = true;
      }
    } catch {
      // Blocked storage is not an error: the default locale is used and nothing is written.
    }
  }
  select.value = state.lang;
  select.addEventListener('change', () => {
    if (!LOCALES.includes(select.value)) return;
    state.lang = select.value;
    state.explicitLang = true;
    try { localStorage.setItem(LANG_KEY, state.lang); } catch { /* storage blocked */ }
    const url = new URL(location.href);
    url.searchParams.set('lang', state.lang);
    history.replaceState(null, '', url);
    const focused = document.activeElement?.id;
    applyLanguage();
    if (focused && byId(focused)) byId(focused).focus();
    // The visit preference is persisted with the answers before the next assistant turn.
    if (editable(state.consultation)) markDirty();
  });
}

function setLang(code) {
  if (!LOCALES.includes(code) || code === state.lang) return;
  state.lang = code;
  byId('language').value = code;
  applyLanguage();
}

function applyLanguage() {
  document.documentElement.lang = state.lang;
  document.title = c().draft.title;
  text('page-title', c().draft.title);
  text('banner', c().banner);
  text('translation-note', c().translationNote || '');
  text('language-label', c().language);
  text('skip-link', c().steps.skip);
  // public entry
  text('start-title', c().steps.guestTitle);
  text('start-note', c().steps.guestNote);
  text('guest-start', c().steps.guestStart);
  text('signin-open', c().auth.login);
  // account
  text('auth-title', c().auth.title);
  text('auth-note', c().auth.note);
  text('email-label', c().auth.email);
  text('password-label', c().auth.password);
  text('login-submit', c().auth.login);
  text('register-submit', c().auth.register);
  text('forgot-submit', c().auth.forgot);
  text('auth-cancel', c().steps.back);
  // app chrome
  text('nav-list', c().nav.consultations);
  text('nav-new', c().list.newConsultation);
  text('logout', c().auth.logout);
  text('list-title', c().list.title);
  text('list-empty', c().list.empty);
  text('draft-title', c().draft.title);
  text('save', c().draft.save);
  text('reload-server', c().draft.reload);
  // The draft's own Back/Next had no label assignment; the buttons rendered as empty pills next to
  // Save. The same localized strings the guest flow already uses are the fix.
  text('stage-next', c().steps.next);
  text('stage-back', c().steps.back);
  text('final-comment-label', c().finalComment.label);
  text('final-comment-note', c().finalComment.note);
  text('hidden-cases-title', c().lifecycle.hidden);
  text('hidden-empty', c().lifecycle.noneHidden);
  text('contact-title', c().contact.title);
  text('contact-note', c().contact.note);
  text('contact-email-label', c().contact.label);
  text('contact-save', c().contact.save);
  renderContact();
  syncNotifyUi();
  text('private-legend', c().draft.privateTitle);
  text('private-note', c().draft.privateNote);
  text('review-note', c().steps.reviewNote);
  text('manual-title', c().steps.manualTitle);
  text('manual-note', c().steps.manualNote);
  text('connected-title', c().steps.connectedTitle);
  text('connected-note', c().steps.connectedNote);
  text('pharmacy-label', c().draft.pharmacy);
  text('pharmacy-note', c().draft.pharmacyNote);
  text('submit-note', c().draft.submitNote);
  text('submit', c().draft.submit);
  renderPrivacyConsent();
  text('assistant-title', c().draft.assistantTitle);
  text('assistant-note', c().draft.assistantNote);
  text('assistant-message-label', c().draft.yourMessage);
  text('assistant-send', c().draft.send);
  // guest chrome
  text('guest-title', c().steps.guestTitle);
  text('guest-note', c().steps.guestNote);
  text('guest-review-note', c().steps.manualNote);
  text('guest-manual-title', c().steps.manualTitle);
  text('guest-manual-note', c().steps.manualNote);
  text('guest-print-action', c().steps.guestPrint);
  text('guest-restart', c().steps.guestRestart);
  text('guest-print-note', c().steps.guestPrintNote);
  text('guest-connected-title', c().steps.connectedTitle);
  text('guest-connected-note', `${c().steps.connectedNote} ${c().steps.signInRequired}`);
  text('guest-signin', c().auth.login);
  text('guest-next', c().steps.next);
  text('guest-back', c().steps.back);
  // submitted
  text('submitted-title', c().draft.submittedTitle);
  text('submitted-note', c().draft.submittedNote);
  text('print-link', c().draft.print);
  text('new-again', c().draft.another);
  text('calendar-title', c().calendar.title);
  const calendarNote = byId('calendar-note');
  if (calendarNote) {
    calendarNote.textContent = c().calendar.note || '';
    calendarNote.classList.toggle('hidden', !c().calendar.note);
  }
  text('calendar-refresh', c().calendar.refresh);
  text('booking-cancel', c().calendar.cancelBooking);
  text('notify-enable', c().calendar.notifyEnable);
  text('patient-badge-label', c().calendar.unread);
  setState('notify-state', notifyMessage());
  const select = byId('language');
  if (select) select.value = state.lang;
  if (state.view === 'draft' && state.consultation) {
    if (DELIVERED.includes(state.consultation.status)) renderSubmitted();
    else renderStage();
    renderTranscript();
    renderCalendar();
  }
  if (state.view === 'guest') {
    // A generated print preview belongs to the language it was built in; relabeling invalidates it.
    const printHost = byId('guest-print');
    if (printHost) {
      printHost.classList.add('hidden');
      printHost.replaceChildren();
    }
    renderGuest();
  }
  if (state.account) renderList();
}

// ---- views ----
function hideAll() {
  for (const id of ['start-panel', 'auth-panel', 'guest-panel', 'app']) show(id, false);
}

function showStart() {
  state.view = 'start';
  hideAll();
  show('start-panel', true);
  show('auth-panel', false);
}

function showAuth() {
  state.view = 'auth';
  hideAll();
  show('auth-panel', true);
  byId('email').focus();
}

function enterApp(session) {
  state.account = session.account;
  state.csrf = session.csrf;
  if (!state.explicitLang && !state.storedPref && LOCALES.includes(session.account?.locale)) {
    setLang(session.account.locale);
  }
  state.view = 'list';
  hideAll();
  show('app', true);
  show('list-panel', true);
  show('draft-panel', false);
  show('submitted-panel', false);
  applyLanguage();
  startPolling();
}

function leaveApp() {
  state.csrf = '';
  state.account = null;
  state.consultation = null;
  state.answers = { publicAnswers: {}, privateAnswers: {} };
  state.list = [];
  state.booking = null;
  state.slots = [];
  state.dirty = false;
  state.lastSaveOk = true;
  if (state.poller) clearInterval(state.poller);
  state.poller = null;
  if (state.holdClock) clearInterval(state.holdClock);
  state.holdClock = null;
  showStart();
}

function renderList() {
  const container = byId('consultation-list');
  if (!container) return;
  container.replaceChildren();
  for (const item of state.list) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    const kind = item.kind === 'new-rx' ? c().kind['new-rx'] : c().kind.consultation;
    label.textContent = `${item.id.slice(0, 8)} — ${kind} — ${c().list[item.status] ?? item.status}`;
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'secondary';
    open.textContent = c().list.open;
    open.addEventListener('click', () => { void openConsultation(item.id); });
    row.append(label, open);
    const hide = document.createElement('button');
    hide.type = 'button';
    hide.className = 'secondary';
    hide.textContent = c().lifecycle.hide;
    hide.addEventListener('click', () => { void caseAction(item.id, 'hide'); });
    row.append(hide);
    if (item.status === 'draft' || item.status === 'interviewing') {
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'secondary';
      cancel.textContent = c().lifecycle.cancelDraft;
      cancel.addEventListener('click', () => {
        if (window.confirm(c().lifecycle.cancelConfirm)) void caseAction(item.id, 'cancel-draft');
      });
      row.append(cancel);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'secondary';
      remove.textContent = c().lifecycle.delete;
      remove.addEventListener('click', () => {
        if (window.confirm(c().lifecycle.deleteConfirm)) void caseAction(item.id, 'delete');
      });
      row.append(remove);
    }
    container.append(row);
  }
  show('list-empty', state.list.length === 0);
}

// Hiding is a patient-side visibility preference; the pharmacy record is untouched. Restoring reads
// the same hidden list, so a hidden case cannot be lost by the patient.
function renderHiddenList(items = state.hidden) {
  const container = byId('hidden-list');
  if (!container) return;
  container.replaceChildren();
  for (const item of items) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${item.id.slice(0, 8)} — ${c().list[item.status] ?? item.status}`;
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'secondary';
    restore.textContent = c().lifecycle.restore;
    restore.addEventListener('click', () => { void caseAction(item.id, 'restore'); });
    row.append(label, restore);
    container.append(row);
  }
  show('hidden-empty', items.length === 0);
}

async function loadHidden() {
  const result = await api('/api/consultations/hidden');
  if (!result.ok) return;
  state.hidden = result.consultations ?? [];
  renderHiddenList();
}

async function caseAction(id, action) {
  const result = await api(`/api/consultations/${id}/${action}`, { method: 'POST', body: {} });
  if (!result.ok) return setState('app-message', authError(result.code), 'error');
  setState('app-message', '');
  await loadList();
  await loadHidden();
  await loadHidden();
}

async function loadList() {
  const result = await api('/api/consultations');
  if (!result.ok) {
    if (result.code === 'unauthenticated') return leaveApp();
    return setState('app-message', authError(result.code), 'error');
  }
  state.list = result.consultations ?? [];
  renderList();
}

// ---- progressive form ----
function ui(kind) {
  const guest = kind === 'guest';
  return {
    guest,
    stage: guest ? state.guestStage : state.stage,
    setStage: (value) => { if (guest) state.guestStage = value; else state.stage = value; },
    titleId: guest ? 'guest-stage-title' : 'stage-title',
    messageId: guest ? 'guest-message' : 'stage-message',
    prefix: guest ? 'g' : 'q',
  };
}

const stageOf = (id) => (['reason', 'forSelf'].includes(id) ? 1 : (id === 'other' ? 2 : 2));

function stageTitle(stage) {
  const name = [c().steps.reason, c().steps.details, c().steps.review][stage - 1];
  return `${c().steps.progress.replace('{n}', String(stage))} — ${name}`;
}

function renderProgress(id, stage) {
  const list = byId(id);
  if (!list) return;
  list.replaceChildren();
  [c().steps.reason, c().steps.details, c().steps.review].forEach((name, index) => {
    const item = document.createElement('li');
    item.textContent = `${index + 1}. ${name}`;
    if (index + 1 === stage) item.setAttribute('aria-current', 'step');
    list.append(item);
  });
}

function enumSelect(values, current, labels) {
  const select = document.createElement('select');
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = '—';
  select.append(empty);
  for (const value of values) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = labels?.[value] ?? value;
    select.append(option);
  }
  if (current !== undefined && current !== null) select.value = String(current);
  return select;
}

function buildControl({ prefix, id, definition, value }) {
  let control;
  if (definition.kind === 'enum') {
    control = enumSelect(definition.values, value, c().enum?.[id]);
  } else if (definition.kind === 'number') {
    control = document.createElement('input');
    control.type = 'number';
    control.inputMode = 'numeric';
    control.min = String(definition.min);
    control.max = String(definition.max);
    if (value !== undefined && value !== null) control.value = String(value);
  } else if (id === 'dateOfBirth') {
    control = document.createElement('input');
    control.type = 'date';
    if (value) control.value = String(value);
  } else if (LONG_FIELDS.includes(id) || id === 'allergies' || id === 'limitations') {
    control = document.createElement('textarea');
    control.maxLength = definition.max;
    if (value) control.value = String(value);
  } else {
    control = document.createElement('input');
    control.type = ['phone', 'phoneAlt'].includes(id) ? 'tel' : 'text';
    control.maxLength = definition.max;
    if (id === 'fullName') control.autocomplete = 'name';
    if (['phone', 'phoneAlt'].includes(id)) control.autocomplete = 'tel';
    if (value) control.value = String(value);
  }
  control.id = `${prefix}-${id}`;
  control.name = control.id;
  return control;
}

function fieldRow({ control, labelText, hint, hintId, errorId }) {
  const wrapper = document.createElement('div');
  wrapper.className = 'field';
  const label = document.createElement('label');
  label.htmlFor = control.id;
  label.textContent = labelText;
  const described = [hint ? hintId : null, errorId].filter(Boolean);
  if (described.length) control.setAttribute('aria-describedby', described.join(' '));
  wrapper.append(label, control);
  if (hint) {
    const note = document.createElement('p');
    note.className = 'hint';
    note.id = hintId;
    note.textContent = hint;
    wrapper.append(note);
  }
  if (errorId) {
    const error = document.createElement('p');
    error.className = 'status error hidden';
    error.id = errorId;
    wrapper.append(error);
  }
  return wrapper;
}

function bindAnswerControl(kind, control, layer, id, definition) {
  const store = () => {
    const target = kind === 'guest' ? state.guest : state.answers;
    const bucket = target[layer];
    const raw = control.value;
    if (raw === '') delete bucket[id];
    else if (definition.kind === 'number') {
      const value = Number(raw);
      if (Number.isFinite(value)) bucket[id] = value;
    } else bucket[id] = raw;
    if (kind !== 'guest') markDirty();
  };
  control.addEventListener('input', store);
  control.addEventListener('change', store);
}

function renderQuestion(host, kind, question, prefix, value) {
  const control = buildControl({ prefix, id: question.id, definition: question, value });
  bindAnswerControl(kind, control, 'publicAnswers', question.id, question);
  if (question.required) {
    control.setAttribute('aria-required', 'true');
    control.required = true;
  }
  const label = c().questions[question.id];
  const wrapper = fieldRow({
    control, labelText: label.q, hint: label.hint,
    hintId: `${control.id}-hint`, errorId: `${control.id}-error`,
  });
  if (question.required) wrapper.classList.add('required');
  host.append(wrapper);
}

function renderPrivateFields() {
  const host = byId('private-fields');
  host.replaceChildren();
  const entries = Object.entries(DEFINITION.privateFields);
  const [first, ...rest] = entries;
  const required = document.createElement('div');
  required.className = 'field required';
  const control = buildControl({
    prefix: 'private', id: first[0], definition: first[1], value: state.answers.privateAnswers[first[0]],
  });
  bindAnswerControl('draft', control, 'privateAnswers', first[0], first[1]);
  control.setAttribute('aria-required', 'true');
  control.required = true;
  required.append(fieldRow({
    control, labelText: c().fields[first[0]], hint: '',
    hintId: `${control.id}-hint`, errorId: `${control.id}-error`,
  }));
  host.append(required);
  const details = document.createElement('details');
  details.className = 'optional-details';
  const summary = document.createElement('summary');
  summary.textContent = c().steps.groupAdvanced;
  details.append(summary);
  for (const [id, definition] of rest) {
    const field = buildControl({
      prefix: 'private', id, definition, value: state.answers.privateAnswers[id],
    });
    bindAnswerControl('draft', field, 'privateAnswers', id, definition);
    details.append(fieldRow({
      control: field, labelText: c().fields[id], hint: '',
      hintId: `${field.id}-hint`, errorId: `${field.id}-error`,
    }));
  }
  host.append(details);
}

function renderStage() {
  if (!state.consultation) return;
  const stage = state.stage;
  const fields = byId('stage-fields');
  fields.replaceChildren();
  text('stage-title', stageTitle(stage));
  renderProgress('progress', stage);
  show('stage-review', stage === 3);
  show('stage-back', stage > 1);
  show('stage-next', stage < 3);
  setState('stage-message', '');
  if (stage === 1) {
    const host = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = c().steps.reason;
    host.append(legend);
    for (const id of ['reason', 'forSelf']) {
      const question = DEFINITION.questions.find((entry) => entry.id === id);
      renderQuestion(host, 'draft', question, 'q', state.answers.publicAnswers[id]);
    }
    fields.append(host);
  } else if (stage === 2) {
    for (const group of STAGE_GROUPS) {
      const section = document.createElement(group.details ? 'details' : 'fieldset');
      const heading = document.createElement(group.details ? 'summary' : 'legend');
      heading.textContent = c().steps[group.key];
      section.append(heading);
      for (const id of group.ids) {
        const question = DEFINITION.questions.find((entry) => entry.id === id);
        renderQuestion(section, 'draft', question, 'q', state.answers.publicAnswers[id]);
      }
      fields.append(section);
    }
    // The question's own label is the heading: no duplicate legend above it.
    const other = document.createElement('div');
    other.className = 'single-question';
    renderQuestion(other, 'draft', DEFINITION.questions.find((entry) => entry.id === 'other'), 'q', state.answers.publicAnswers.other);
    fields.append(other);
  } else {
    renderReview();
    renderPrivateFields();
    show('private-fieldset', true);
    byId('draft-print-link').href = `/consultation/impression/${state.consultation.id}?lang=${state.lang}`;
    renderPharmacies();
  }
}

function answerText(id, value) {
  if (value === undefined || value === null || value === '') return c().steps.notProvided;
  const options = c().enum?.[id];
  if (options && typeof value === 'string' && options[value]) return options[value];
  return String(value);
}

function renderReview() {
  const list = byId('review-list');
  list.replaceChildren();
  for (const question of DEFINITION.questions) {
    const dt = document.createElement('dt');
    dt.textContent = c().questions[question.id].q;
    const dd = document.createElement('dd');
    const value = state.answers.publicAnswers[question.id];
    dd.textContent = answerText(question.id, value);
    if (value === undefined) dd.classList.add('muted');
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'secondary small';
    edit.textContent = c().steps.edit;
    edit.addEventListener('click', () => {
      state.stage = stageOf(question.id);
      renderStage();
      byId('stage-title').focus();
    });
    dd.append(' ', edit);
    list.append(dt, dd);
  }
}

function renderPharmacies() {
  const select = byId('pharmacy');
  if (!select) return;
  const current = state.pharmacyId || select.value;
  select.replaceChildren();
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = c().draft.choosePharmacy;
  select.append(empty);
  for (const pharmacy of state.pharmacies) {
    const option = document.createElement('option');
    option.value = pharmacy.id;
    option.textContent = pharmacy.name;
    select.append(option);
  }
  if (current && state.pharmacies.some((pharmacy) => pharmacy.id === current)) select.value = current;
  else state.pharmacyId = '';
}

function setFieldError(control, message) {
  const error = byId(`${control.id}-error`);
  if (error) {
    error.textContent = message;
    error.classList.toggle('hidden', !message);
  }
  control.setAttribute('aria-invalid', message ? 'true' : 'false');
}

function stageNext(kind) {
  const ctx = ui(kind);
  if (ctx.stage === 1) {
    const reason = kind === 'guest' ? state.guest.publicAnswers.reason : state.answers.publicAnswers.reason;
    const control = byId(`${ctx.prefix}-reason`);
    if (!reason || !String(reason).trim()) {
      setFieldError(control, c().steps.reasonRequired);
      setState(ctx.messageId, c().steps.reasonRequired, 'error');
      control.focus();
      return;
    }
    setFieldError(control, '');
  }
  ctx.setStage(Math.min(3, ctx.stage + 1));
  setState(ctx.messageId, '');
  if (kind === 'guest') renderGuest();
  else renderStage();
  byId(ctx.titleId).focus();
}

function stageBack(kind) {
  const ctx = ui(kind);
  ctx.setStage(Math.max(1, ctx.stage - 1));
  setState(ctx.messageId, '');
  if (kind === 'guest') renderGuest();
  else renderStage();
  byId(ctx.titleId).focus();
}

// ---- guest preparation (memory only) ----
function openGuest() {
  state.view = 'guest';
  // Returning from the sign-in panel keeps the prepared answers and the stage they were on.
  if (Object.keys(state.guest.publicAnswers).length === 0) state.guestStage = 1;
  hideAll();
  show('guest-panel', true);
  applyLanguage();
  renderGuest();
  byId('guest-stage-title').focus();
}

function renderGuest() {
  if (state.view !== 'guest') return;
  const stage = state.guestStage;
  text('guest-stage-title', stageTitle(stage));
  renderProgress('guest-progress', stage);
  show('guest-stage-review', stage === 3);
  show('guest-back', stage > 1);
  show('guest-next', stage < 3);
  setState('guest-message', '');
  const fields = byId('guest-stage-fields');
  fields.replaceChildren();
  if (stage === 1) {
    const section = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = c().steps.reason;
    section.append(legend);
    for (const id of ['reason', 'forSelf']) {
      renderQuestion(section, 'guest', DEFINITION.questions.find((entry) => entry.id === id), 'g', state.guest.publicAnswers[id]);
    }
    fields.append(section);
  } else if (stage === 2) {
    for (const group of STAGE_GROUPS) {
      const section = document.createElement(group.details ? 'details' : 'fieldset');
      const heading = document.createElement(group.details ? 'summary' : 'legend');
      heading.textContent = c().steps[group.key];
      section.append(heading);
      for (const id of group.ids) {
        renderQuestion(section, 'guest', DEFINITION.questions.find((entry) => entry.id === id), 'g', state.guest.publicAnswers[id]);
      }
      fields.append(section);
    }
    const other = document.createElement('div');
    other.className = 'single-question';
    renderQuestion(other, 'guest', DEFINITION.questions.find((entry) => entry.id === 'other'), 'g', state.guest.publicAnswers.other);
    fields.append(other);
  } else {
    const list = byId('guest-review-list');
    list.replaceChildren();
    for (const question of DEFINITION.questions) {
      const dt = document.createElement('dt');
      dt.textContent = c().questions[question.id].q;
      const dd = document.createElement('dd');
      const value = state.guest.publicAnswers[question.id];
      dd.textContent = answerText(question.id, value);
      if (value === undefined) dd.classList.add('muted');
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'secondary small';
      edit.textContent = c().steps.edit;
      edit.addEventListener('click', () => {
        state.guestStage = stageOf(question.id);
        renderGuest();
        byId('guest-stage-title').focus();
      });
      dd.append(' ', edit);
      list.append(dt, dd);
    }
  }
}

// The local print view uses the same renderer as the server document, so escaping and the
// "patient-authored content only" rule exist once. Nothing is sent or stored.
function printGuest() {
  const host = byId('guest-print');
  if (!host) return;
  const nodes = renderPrintDom(document, {
    c: c(),
    questions: DEFINITION.questions,
    publicAnswers: state.guest.publicAnswers,
    summary: { redFlags: [], missing: [] },
    submittedAt: new Intl.DateTimeFormat(state.lang, { dateStyle: 'medium' }).format(new Date()),
    pharmacyName: c().steps.pharmacyPlaceholder,
    locale: state.lang,
  });
  host.replaceChildren(...nodes);
  host.classList.remove('hidden');
  document.body.classList.add('guest-printing');
  try { window.print(); } catch { setState('guest-message', c().steps.saveBlocked, 'error'); }
}

function endGuestPrint() {
  document.body.classList.remove('guest-printing');
  byId('guest-print').classList.add('hidden');
}

function restartGuest() {
  state.guest = { publicAnswers: {} };
  state.guestStage = 1;
  renderGuest();
  byId('guest-stage-title').focus();
}

// ---- saving ----
function markDirty() {
  if (!editable(state.consultation)) return;
  state.dirty = true;
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => { void requestSave(); }, 800);
}

function requestSave() {
  clearTimeout(state.saveTimer);
  if (state.saveQueued) return state.saveChain;
  state.saveQueued = true;
  state.saveChain = state.saveChain.then(async () => {
    state.saveQueued = false;
    await saveNow();
  });
  return state.saveChain;
}

// One save at a time; each attempt sends the exact captured payload with the same operation id, so a
// replay is idempotent and a later edit becomes the next operation after this one resolves.
async function saveNow() {
  const consultation = state.consultation;
  if (!editable(consultation) || !state.dirty) return { ok: true };
  // Once a revision conflict is surfaced, only the explicit reload may proceed: a queued autosave
  // must not replace the conflict message with "saving" and hide what the user has to decide.
  const reload = byId('reload-server');
  if (reload && !reload.classList.contains('hidden')) return { ok: false, code: 'revision-conflict' };
  const snapshot = {
    consultationId: consultation.id,
    revision: state.revision,
    operationId: randomId(),
    publicAnswers: { ...state.answers.publicAnswers },
    privateAnswers: { ...state.answers.privateAnswers },
    locale: state.lang,
    finalComment: byId('final-comment')?.value ?? '',
  };
  state.dirty = false;
  state.saving = true;
  setState('save-state', c().draft.saving);
  let result = { ok: false, code: 'network' };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (state.consultation?.id !== snapshot.consultationId) return result;
    result = await api(`/api/consultations/${snapshot.consultationId}/save`, {
      method: 'POST',
      body: {
        revision: snapshot.revision,
        operationId: snapshot.operationId,
        publicAnswers: snapshot.publicAnswers,
        privateAnswers: snapshot.privateAnswers,
        locale: snapshot.locale,
      },
    });
    if (result.ok || result.code !== 'network') break;
    await new Promise((resolve) => { setTimeout(resolve, 600 * (attempt + 1)); });
  }
  state.saving = false;
  // A response from another case (navigation, logout) never touches the current one.
  if (!state.consultation || state.consultation.id !== snapshot.consultationId) return result;
  if (result.ok) {
    state.revision = result.revision;
    state.lastSaveOk = true;
    setState('save-state', c().draft.saved, 'ok');
    show('reload-server', false);
    if (state.dirty) void requestSave();
    return result;
  }
  state.lastSaveOk = false;
  state.dirty = true;
  if (['revision-conflict', 'operation-conflict', 'operation-already-used'].includes(result.code)) {
    setState('save-state', c().draft.conflict, 'error');
    show('reload-server', true);
  } else if (result.code === 'turn-in-progress') {
    setState('save-state', c().steps.pendingSave, 'error');
    setTimeout(() => { if (state.dirty) void requestSave(); }, 1200);
  } else if (result.code === 'unauthenticated') {
    leaveApp();
    setState('auth-message', c().auth.needLogin, 'error');
  } else {
    setState('save-state', c().steps.saveBlocked, 'error');
  }
  return result;
}

async function flush() {
  clearTimeout(state.saveTimer);
  for (let index = 0; index < 6; index += 1) {
    if (!editable(state.consultation)) return true;
    if (!state.dirty && !state.saving && !state.saveQueued) break;
    await requestSave();
  }
  return !state.dirty && state.lastSaveOk;
}

async function reloadServer() {
  if (!state.consultation) return;
  if (state.dirty && !window.confirm(c().steps.conflictConfirm)) {
    setState('save-state', c().steps.pendingSave, 'error');
    return;
  }
  const result = await api(`/api/consultations/${state.consultation.id}`);
  if (!result.ok) return setState('save-state', authError(result.code), 'error');
  state.consultation = result.consultation;
  state.revision = result.consultation.revision;
  state.answers = {
    publicAnswers: { ...result.consultation.publicAnswers },
    privateAnswers: { ...result.consultation.privateAnswers },
  };
  state.dirty = false;
  state.lastSaveOk = true;
  if (LOCALES.includes(result.consultation.locale) && !state.explicitLang) setLang(result.consultation.locale);
  renderStage();
  show('reload-server', false);
  setState('save-state', '');
}

// ---- case ----
function resetCaseState() {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  state.dirty = false;
  state.saveQueued = false;
  state.busyTurn = false;
  state.submitting = false;
  state.submitId = null;
  state.slots = [];
  state.booking = null;
  state.pharmacyId = '';
  state.messages = [];
  state.complete = false;
  state.flags = [];
  state.human = false;
  state.stage = 1;
  if (state.holdClock) clearInterval(state.holdClock);
  state.holdClock = null;
  setState('assistant-alert', '');
  setState('assistant-state', '');
  setState('app-message', '');
  setState('submit-message', '');
  setState('calendar-message', '');
  const consentBox = byId('patient-privacy-consent');
  if (consentBox) consentBox.checked = false;
  setState('patient-privacy-consent-error', '');
  show('patient-privacy-consent-error', false);
  byId('assistant-message').value = '';
}

async function openConsultation(id, transfer = null) {
  const result = await api(`/api/consultations/${id}`);
  if (!result.ok) return setState('app-message', authError(result.code), 'error');
  resetCaseState();
  const consultation = result.consultation;
  state.consultation = consultation;
  state.revision = consultation.revision;
  state.answers = {
    publicAnswers: { ...(consultation.publicAnswers ?? {}) },
    privateAnswers: { ...(consultation.privateAnswers ?? {}) },
  };
  // Guest answers are transferred once into this owned draft, on the same revision-bound save, with
  // the guest's language; the private layer is still collected at review.
  if (transfer) {
    state.answers = { publicAnswers: { ...transfer }, privateAnswers: {} };
    state.dirty = true;
    state.stage = 3;
  }
  state.assistantConfigured = result.assistant?.assistant === 'configured';
  state.flags = Array.isArray(consultation.redFlags) ? consultation.redFlags : [];
  state.human = Boolean(consultation.requestedHuman);
  state.phase = ['questioning', 'closing-awaiting-answer', 'complete'].includes(consultation.phase)
    ? consultation.phase : (consultation.complete ? 'complete' : 'questioning');
  state.complete = state.phase === 'complete' || state.flags.length > 0;
  if (byId('final-comment')) byId('final-comment').value = consultation.finalComment ?? '';
  state.view = 'draft';
  hideAll();
  show('app', true);
  show('list-panel', false);
  show('submitted-panel', false);
  show('draft-panel', true);
  if (DELIVERED.includes(consultation.status)) {
    renderSubmitted();
    if (consultation.status === 'submitted' || consultation.status === 'booked') void loadCalendar();
    return;
  }
  // Opening an editable draft: with no explicit visit preference the saved locale is adopted; an
  // explicit one is persisted (same revision-bound write) before the next question is presented.
  if (!state.explicitLang && LOCALES.includes(consultation.locale)) setLang(consultation.locale);
  renderStage();
  byId('stage-title').focus();
  if (state.dirty) {
    const ok = await flush();
    if (!ok) {
      setState('save-state', c().steps.saveBlocked, 'error');
      return;
    }
  }
  await startAssistant();
  await loadPharmacies();
}

function renderSubmitted() {
  show('draft-panel', false);
  show('submitted-panel', true);
  show('list-panel', false);
  const link = byId('print-link');
  link.href = `/consultation/impression/${state.consultation.id}?lang=${state.lang}`;
  text('submitted-title', `${c().draft.submittedTitle} — ${c().list[state.consultation.status] ?? state.consultation.status}`);
  show('calendar-panel', state.consultation.status === 'submitted' || state.consultation.status === 'booked');
}

async function loadPharmacies() {
  const result = await api('/api/pharmacies');
  if (!result.ok) return;
  state.pharmacies = result.pharmacies ?? [];
  renderPharmacies();
}

// ---- assistant (secondary, static sequence) ----
// The pending static question is rebuilt from the same deterministic position the server used, in
// the selected language, without asking the assistant for a turn and without re-storing anything.
function pendingStaticText() {
  if (state.assistantConfigured || state.complete || state.phase !== 'questioning' || state.flags.length) return null;
  const order = DEFINITION.staticOrder ?? [];
  const assistantTurns = state.messages.filter((entry) => entry.role === 'assistant').length;
  const answeredCount = state.messages.filter((entry) => entry.role === 'patient').length;
  const last = state.messages.at(-1);
  const awaitingAnswer = Boolean(last) && last.role === 'assistant';
  // An unanswered stored question was generated at (assistantTurns - 1); a fresh one, after the
  // patient answered, is generated at assistantTurns.
  const index = awaitingAnswer
    ? Math.max(assistantTurns - 1, answeredCount)
    : Math.max(assistantTurns, answeredCount);
  const capped = awaitingAnswer ? assistantTurns >= DEFINITION.turnCap : assistantTurns + 1 >= DEFINITION.turnCap;
  if (capped || index >= order.length) return DEFINITION.closing?.[state.lang] ?? null;
  if (index === 0) return DEFINITION.opening?.[state.lang] ?? c().questions.reason.q;
  return c().questions[order[index]]?.q ?? null;
}

function renderTranscript() {
  const list = byId('transcript');
  list.replaceChildren();
  const pending = pendingStaticText();
  const lastIndex = state.messages.length - 1;
  state.messages.forEach((entry, index) => {
    const item = document.createElement('li');
    item.className = entry.role === 'assistant' ? 'assistant' : 'patient';
    const localize = entry.role === 'assistant' && Boolean(pending) && index === lastIndex;
    item.textContent = localize ? pending : entry.content;
    item.lang = LOCALES.includes(localize ? state.lang : entry.locale) ? (localize ? state.lang : entry.locale) : state.lang;
    if (!localize && entry.role === 'assistant' && entry.locale !== state.lang) item.title = c().steps.originalLanguage;
    list.append(item);
  });
  if (state.flags.length) {
    setState('assistant-alert', c().draft.redFlag, 'error');
    setState('assistant-state', '');
  } else {
    setState('assistant-alert', '');
    if (state.human) setState('assistant-state', c().draft.humanRequested, 'ok');
    else if (state.phase === 'complete') setState('assistant-state', c().closePhase.closed, 'ok');
    else if (state.phase === 'closing-awaiting-answer') setState('assistant-state', c().closePhase.finalPrompt);
    else setState('assistant-state', '');
  }
  // A closing interview accepts exactly one final answer; a closed one accepts none.
  const locked = state.complete || state.flags.length > 0;
  if (state.flags.length || state.phase !== 'questioning') byId('assistant-panel').open = true;
  byId('assistant-message').disabled = locked;
  byId('assistant-send').disabled = locked;
  text('assistant-send', state.phase === 'closing-awaiting-answer' ? c().closePhase.finalSend : c().draft.send);
}

async function startAssistant() {
  if (!editable(state.consultation)) return;
  state.assistantConfigured = state.assistantConfigured ?? false;
  const ok = await flush();
  if (!ok) return;
  const result = await api(`/api/consultations/${state.consultation.id}/assistant/start`, { method: 'POST', body: {} });
  if (!result.ok) return setState('assistant-state', authError(result.code), 'error');
  state.assistantConfigured = result.assistant?.assistant === 'configured';
  state.messages = result.messages ?? [];
  renderTranscript();
}

async function sendTurn(event) {
  event.preventDefault();
  if (!state.consultation || state.busyTurn || state.complete || state.flags.length) return;
  const message = byId('assistant-message').value.trim();
  if (!message) return setState('assistant-state', c().draft.sendDisabled, 'error');
  // The saved locale and private values must be current before a turn: redaction uses the saved
  // private layer and the provider is told the saved locale.
  const ok = await flush();
  if (!ok) return setState('assistant-state', c().steps.saveBlocked, 'error');
  state.busyTurn = true;
  byId('assistant-send').disabled = true;
  const result = await api(`/api/consultations/${state.consultation.id}/assistant/turn`, {
    method: 'POST', body: { message, operationId: randomId() },
  });
  state.busyTurn = false;
  if (!result.ok) {
    byId('assistant-send').disabled = false;
    return setState('assistant-state', authError(result.code), 'error');
  }
  byId('assistant-message').value = '';
  state.messages = result.messages ?? state.messages;
  state.flags = Array.isArray(result.redFlags) ? result.redFlags : [];
  state.human = Boolean(result.requestedHuman);
  state.phase = ['questioning', 'closing-awaiting-answer', 'complete'].includes(result.phase)
    ? result.phase : (result.complete ? 'complete' : 'questioning');
  state.complete = state.phase === 'complete' || state.flags.length > 0;
  if (LOCALES.includes(result.locale)) state.assistantConfigured = result.assistant?.assistant === 'configured';
  renderTranscript();
}

async function submit() {
  if (!state.consultation || state.submitting) return;
  const pharmacyId = byId('pharmacy').value;
  if (!pharmacyId) return setState('submit-message', c().draft.choosePharmacy, 'error');
  const nameControl = byId('private-fullName');
  if (!state.answers.privateAnswers.fullName) {
    setFieldError(nameControl, c().steps.nameRequired);
    nameControl.focus();
    return setState('submit-message', c().steps.nameRequired, 'error');
  }
  setFieldError(nameControl, '');
  const consentBox = byId('patient-privacy-consent');
  if (!consentBox?.checked) {
    const consentCopy = privacyConsentCopy();
    setState('patient-privacy-consent-error', consentCopy.error, 'error');
    show('patient-privacy-consent-error', true);
    consentBox?.focus();
    return setState('submit-message', consentCopy.error, 'error');
  }
  setState('patient-privacy-consent-error', '');
  show('patient-privacy-consent-error', false);
  // The guard is set before the first await, so a double tap cannot start a second submission.
  state.submitting = true;
  byId('submit').disabled = true;
  try {
    const ok = await flush();
    if (!ok) return setState('submit-message', c().steps.saveBlocked, 'error');
    state.submitId = state.submitId ?? randomId();
    setState('submit-message', c().draft.submitting);
    const result = await api(`/api/consultations/${state.consultation.id}/submit`, {
      method: 'POST',
      body: {
        revision: state.revision,
        pharmacyId,
        publicAnswers: { ...state.answers.publicAnswers },
        privateAnswers: { ...state.answers.privateAnswers },
        submissionId: state.submitId,
        finalComment: byId('final-comment')?.value ?? '',
        privacyConsent: {
          accepted: true,
          version: PATIENT_CONSENT_VERSION,
          acceptedAt: new Date().toISOString(),
        },
      },
    });
    if (!result.ok) {
      return setState('submit-message', result.code === 'network' ? c().draft.saveError : c().draft.invalid, 'error');
    }
    state.consultation.status = result.status;
    state.submitId = null;
    setState('submit-message', '');
    renderSubmitted();
    void loadCalendar();
  } finally {
    state.submitting = false;
    byId('submit').disabled = false;
  }
}

// ---- callback calendar ----
function windowLabel(block) {
  const zone = 'America/Toronto';
  const date = new Intl.DateTimeFormat(state.lang, { timeZone: zone, dateStyle: 'medium' }).format(new Date(block.startsAt));
  const time = (ms) => new Intl.DateTimeFormat(state.lang, { timeZone: zone, timeStyle: 'short' }).format(new Date(ms));
  return `${date} ${time(block.startsAt)}–${time(block.endsAt)}`;
}

function calendarError(code) {
  const map = {
    'slot-taken': c().calendar.slotTaken,
    'slot-exists': c().calendar.slotExists,
    'slot-invalid': c().calendar.slotInvalid,
    'slot-not-found': c().calendar.slotNotFound,
    'not-bookable': c().calendar.notBookable,
    'hold-expired': c().calendar.holdExpired,
    busy: c().calendar.busy,
  };
  return map[code] ?? c().calendar.loadError;
}

function notifySupported() {
  return typeof window !== 'undefined' && typeof window.Notification === 'function';
}

// The preference is honoured, but a granted permission needs no extra "enable" step. A default
// permission is asked only inside a real user gesture, and a refusal is respected without nagging.
function notifyActive() {
  return notifySupported() && Notification.permission === 'granted' && state.notifyPref !== 'off';
}

function notifyMessage() {
  if (!notifySupported()) return c().calendar.notifyUnsupported;
  if (Notification.permission === 'granted') {
    return state.notifyPref === 'off' ? c().calendar.notifyOff : c().calendar.notifyGranted;
  }
  if (Notification.permission === 'denied') return c().calendar.notifyDenied;
  return c().calendar.notifyInvite;
}

function syncNotifyUi() {
  const button = byId('notify-enable');
  if (!button) return;
  const permission = notifySupported() ? Notification.permission : 'unsupported';
  // Granted is active without a second confirmation. A denied or unsupported browser is never
  // nagged; only the default prompt, or an explicit "off" after granting, shows an action.
  const showButton = permission === 'default' || (permission === 'granted' && state.notifyPref === 'off');
  show('notify-enable', showButton);
  text('notify-enable', c().calendar.notifyEnable);
  setState('notify-state', notifyMessage(), notifyActive() ? 'ok' : '');
}

// Call synchronously from a click handler, before any await, so the browser still sees a gesture.
function requestNotifyInGesture() {
  if (!notifySupported() || Notification.permission !== 'default' || state.notifyPref === 'off') return;
  try {
    const pending = Notification.requestPermission();
    if (pending && typeof pending.then === 'function') pending.then(() => syncNotifyUi()).catch(() => {});
  } catch {
    // A refused prompt is treated as a denial; the in-app badge still works.
  }
}

function showNotificationEntry(entry) {
  if (!notifyActive()) return;
  const window_ = entry.payload?.to ?? entry.payload;
  const body = entry.kind === 'booking-moved' && entry.payload?.to
    ? `${c().calendar.moved} ${windowLabel(entry.payload.to)}`
    : (window_ && Number.isFinite(window_.startsAt)
      ? `${c().calendar.bookingWindow}: ${windowLabel(window_)}`
      : c().calendar.notifyNew);
  const options = { body, tag: `consultation-${entry.id}`, data: { event: entry.kind } };
  try {
    // Mobile Chromium can require ServiceWorkerRegistration.showNotification. No service worker is
    // registered (no push infrastructure), so this falls back to the constructor or the in-app badge.
    if (navigator.serviceWorker?.controller && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready
        .then((registration) => registration.showNotification(c().calendar.title, options))
        .catch(() => {});
      return;
    }
    new Notification(c().calendar.title, options);
  } catch {
    // Blocked notifications never break the badge.
  }
}

function maybeNotify(entry) {
  showNotificationEntry(entry);
}

async function loadNotifications() {
  const result = await api('/api/calendar/patient/notifications');
  if (!result.ok) return;
  state.unread = result.count;
  const badge = byId('patient-badge');
  badge.textContent = String(state.unread);
  show('patient-badge', state.unread > 0);
  const list = result.notifications ?? [];
  const fresh = list.filter((entry) => entry.id > state.lastNotificationId).reverse();
  if (list.length) state.lastNotificationId = Math.max(state.lastNotificationId, list[0].id);
  if (state.notificationsReady) for (const entry of fresh) maybeNotify(entry);
  state.notificationsReady = true;
}

function renderCalendar() {
  const list = byId('slot-list');
  if (!list) return;
  const consultation = state.consultation;
  const visible = Boolean(consultation) && (consultation.status === 'submitted' || consultation.status === 'booked');
  show('calendar-panel', visible);
  if (!consultation) return;
  text('booking-window', state.booking
    ? `${c().calendar.bookingWindow}: ${windowLabel(state.booking)}`
    : c().calendar.bookingNone);
  const openable = consultation.status === 'submitted' && !state.booking;
  list.replaceChildren();
  const offered = state.slots.filter((slot) => slot.state !== 'open' || openable);
  for (const slot of offered) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = `${windowLabel(slot)} — ${c().calendar[slot.state] ?? slot.state}`;
    button.setAttribute('aria-pressed', String(slot.mine === true && slot.state === 'held'));
    button.disabled = !openable || slot.state !== 'open';
    button.addEventListener('click', () => { void holdSlot(slot); });
    row.append(button);
    if (slot.mine === true && slot.state === 'held') {
      const countdown = document.createElement('span');
      countdown.className = 'muted small';
      countdown.id = 'hold-countdown';
      row.append(countdown);
      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.id = 'hold-confirm';
      confirm.textContent = c().calendar.confirmAction;
      confirm.addEventListener('click', () => { void confirmSlot(slot); });
      row.append(confirm);
    }
    list.append(row);
  }
  show('slot-empty', offered.length === 0);
  show('booking-cancel', Boolean(state.booking));
  startHoldClock();
  updateCountdown();
}

async function loadCalendar() {
  if (!state.consultation) return;
  const result = await api(`/api/calendar/patient/blocks?consultationId=${state.consultation.id}`);
  if (!result.ok) return setState('calendar-message', calendarError(result.code), 'error');
  state.slots = result.blocks ?? [];
  state.booking = result.booking ?? null;
  const held = state.slots.find((slot) => slot.mine === true && slot.state === 'held');
  state.heldBlockId = held ? held.id : null;
  state.holdDeadline = held?.holdExpiresAt ?? 0;
  renderCalendar();
  await loadNotifications();
}

function startHoldClock() {
  if (state.heldBlockId && !state.holdClock) {
    state.holdClock = setInterval(updateCountdown, 1000);
  } else if (!state.heldBlockId && state.holdClock) {
    clearInterval(state.holdClock);
    state.holdClock = null;
  }
}

function updateCountdown() {
  const element = byId('hold-countdown');
  if (!element || !state.heldBlockId) return;
  const left = Math.max(0, state.holdDeadline - Date.now());
  const minutes = Math.floor(left / 60000);
  const seconds = Math.floor((left % 60000) / 1000);
  element.textContent = `${c().calendar.countdown}: ${minutes}:${String(seconds).padStart(2, '0')}`;
  if (left === 0) {
    state.heldBlockId = null;
    void loadCalendar();
  }
}

async function holdSlot(slot) {
  if (!state.consultation || slot.state !== 'open') return;
  setState('calendar-message', '');
  const result = await api(`/api/calendar/patient/blocks/${slot.id}/hold`, {
    method: 'POST', body: { consultationId: state.consultation.id },
  });
  if (!result.ok) {
    setState('calendar-message', calendarError(result.code), 'error');
    void loadCalendar();
    return;
  }
  await loadCalendar();
  setState('calendar-message', c().calendar.holdNote, 'ok');
  byId('hold-confirm')?.focus();
}

async function confirmSlot(slot) {
  if (!state.consultation) return;
  // The contextual invitation is tied to this real confirmation gesture and requested before the
  // first await, so the browser still grants transient user activation.
  requestNotifyInGesture();
  const result = await api(`/api/calendar/patient/blocks/${slot.id}/confirm`, {
    method: 'POST', body: { consultationId: state.consultation.id },
  });
  if (!result.ok) {
    setState('calendar-message', calendarError(result.code), 'error');
    void loadCalendar();
    return;
  }
  state.consultation.status = result.status ?? 'booked';
  state.booking = result.booking ?? null;
  setState('calendar-message', c().calendar.confirmed, 'ok');
  renderSubmitted();
  await loadCalendar();
}

async function cancelBooking() {
  if (!state.consultation) return;
  const result = await api(`/api/calendar/patient/consultations/${state.consultation.id}/cancel`, {
    method: 'POST', body: {},
  });
  if (!result.ok) return setState('calendar-message', calendarError(result.code), 'error');
  state.consultation.status = result.status ?? 'submitted';
  state.booking = null;
  state.slots = [];
  setState('calendar-message', c().calendar.cancelledBooking, 'ok');
  renderSubmitted();
  await loadCalendar();
}

async function enableNotifications() {
  if (!notifySupported()) return syncNotifyUi();
  if (Notification.permission === 'granted') {
    state.notifyPref = state.notifyPref === 'off' ? 'on' : 'off';
    storage.set(NOTIFY_KEY, state.notifyPref);
    return syncNotifyUi();
  }
  requestNotifyInGesture();
  syncNotifyUi();
}

function renderContact() {
  const account = state.account;
  text('contact-current', !account
    ? ''
    : account.notifyEmail
      ? `${account.notifyEmail} · ${account.notifyEmailVerified ? c().contact.saved : c().contact.unverified}`
      : c().contact.unconfigured);
  if (byId('contact-email') && !byId('contact-email').value && account?.notifyEmail) {
    byId('contact-email').value = account.notifyEmail;
  }
  show('contact-panel', Boolean(account));
}

async function saveContactEmail() {
  const value = byId('contact-email').value.trim();
  const result = await api('/api/account/notify-email', { method: 'POST', body: { email: value } });
  if (!result.ok) {
    setState('contact-status', result.code === 'invalid-email' ? c().auth.invalidEmail ?? c().contact.note : c().contact.note, 'error');
    return;
  }
  state.account = { ...state.account, notifyEmail: result.notifyEmail, notifyEmailVerified: false };
  setState('contact-status', `${c().contact.saved} ${c().contact.unconfigured}`, 'ok');
  renderContact();
}

function startPolling() {
  if (state.poller) clearInterval(state.poller);
  state.poller = setInterval(() => {
    void loadNotifications();
    const status = state.consultation?.status;
    if (status === 'submitted' || status === 'booked') void loadCalendar();
  }, 20000);
}

async function transferGuest(prepared) {
  const answers = { ...prepared };
  state.guest = { publicAnswers: {} };
  state.explicitLang = true;
  const created = await api('/api/consultations', { method: 'POST', body: { locale: state.lang } });
  if (!created.ok) return setState('app-message', authError(created.code), 'error');
  await openConsultation(created.consultation.id, answers);
  await loadList();
}

function applyAuthResult(result) {
  if (!result.ok) return setState('auth-message', authError(result.code), 'error');
  state.csrf = result.csrf;
  setState('auth-message', '');
  clearSignInIntent();
  const prepared = state.guest.publicAnswers;
  const hasGuest = Object.keys(prepared).length > 0;
  enterApp({ account: result.account, csrf: result.csrf });
  if (hasGuest) {
    void transferGuest(prepared);
    return;
  }
  void loadList();
  void loadNotifications();
}

function wantsSignIn() {
  return new URLSearchParams(location.search).get('view') === 'signin';
}

// The only URL state this page adds is the display language and a non-sensitive sign-in intent;
// both are removed once they are consumed so a refresh shows the normal entry.
function clearSignInIntent() {
  const url = new URL(location.href);
  if (!url.searchParams.has('view')) return;
  url.searchParams.delete('view');
  history.replaceState(null, '', url);
}

const NOTIFY_KEY = 'consultation:patient-notify';

async function boot() {
  setupLanguages();
  try {
    state.notifyPref = localStorage.getItem(NOTIFY_KEY) === 'off' ? 'off' : 'on';
  } catch {
    // Blocked storage keeps the in-memory default; no preference is written.
  }
  applyLanguage();
  byId('guest-start').addEventListener('click', openGuest);
  byId('signin-open').addEventListener('click', showAuth);
  byId('guest-signin').addEventListener('click', showAuth);
  byId('auth-cancel').addEventListener('click', () => {
    clearSignInIntent();
    if (Object.keys(state.guest.publicAnswers).length > 0) openGuest();
    else showStart();
  });
  byId('guest-next').addEventListener('click', () => stageNext('guest'));
  byId('guest-back').addEventListener('click', () => stageBack('guest'));
  byId('guest-restart').addEventListener('click', restartGuest);
  byId('guest-print-action').addEventListener('click', printGuest);
  window.addEventListener('afterprint', endGuestPrint);
  byId('stage-next').addEventListener('click', () => stageNext('draft'));
  byId('stage-back').addEventListener('click', () => stageBack('draft'));
  byId('auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = byId('email').value;
    const password = byId('password').value;
    const result = await api('/api/accounts/login', { method: 'POST', body: { email, password } });
    applyAuthResult(result);
  });
  byId('register-submit').addEventListener('click', async () => {
    const email = byId('email').value;
    const password = byId('password').value;
    const result = await api('/api/accounts/register', { method: 'POST', body: { email, password, locale: state.lang } });
    applyAuthResult(result);
  });
  byId('forgot-submit').addEventListener('click', async () => {
    const result = await api('/api/accounts/forgot', { method: 'POST', body: { email: byId('email').value } });
    setState('auth-message', authError(result.code), result.ok ? 'ok' : 'error');
  });
  byId('logout').addEventListener('click', async () => {
    await flush();
    const result = await api('/api/accounts/logout', { method: 'POST', body: {} });
    if (result.ok || result.code === 'unauthenticated') leaveApp();
    else setState('app-message', authError(result.code), 'error');
  });
  byId('nav-list').addEventListener('click', async () => {
    const ok = await flush();
    if (!ok) return setState('app-message', c().steps.saveBlocked, 'error');
    state.consultation = null;
    state.answers = { publicAnswers: {}, privateAnswers: {} };
    show('draft-panel', false);
    show('submitted-panel', false);
    show('list-panel', true);
    await loadList();
    byId('list-title').focus();
  });
  byId('nav-new').addEventListener('click', async () => {
    const ok = await flush();
    if (!ok) return setState('app-message', c().steps.saveBlocked, 'error');
    const result = await api('/api/consultations', { method: 'POST', body: { locale: state.lang } });
    if (!result.ok) return setState('app-message', authError(result.code), 'error');
    await openConsultation(result.consultation.id);
    await loadList();
  });
  byId('save').addEventListener('click', () => { void requestSave(); });
  byId('reload-server').addEventListener('click', () => { void reloadServer(); });
  byId('submit').addEventListener('click', () => { void submit(); });
  byId('patient-privacy-consent')?.addEventListener('change', syncSubmitConsentGate);
  byId('patient-privacy-consent-details')?.addEventListener('toggle', renderPrivacyConsent);
  byId('pharmacy').addEventListener('change', () => { state.pharmacyId = byId('pharmacy').value; });
  byId('assistant-form').addEventListener('submit', sendTurn);
  byId('notify-enable').addEventListener('click', () => { void enableNotifications(); });
  byId('contact-save').addEventListener('click', () => { void saveContactEmail(); });
  byId('calendar-refresh').addEventListener('click', () => { void loadCalendar(); });
  byId('booking-cancel').addEventListener('click', () => { void cancelBooking(); });
  byId('patient-badge').addEventListener('click', async () => {
    const result = await api('/api/calendar/patient/notifications/read', { method: 'POST', body: {} });
    if (result.ok) await loadNotifications();
  });
  byId('new-again').addEventListener('click', async () => {
    const result = await api('/api/consultations', { method: 'POST', body: { locale: state.lang } });
    if (!result.ok) return;
    await openConsultation(result.consultation.id);
    await loadList();
  });

  const session = await api('/api/session');
  if (session.ok) {
    clearSignInIntent();
    enterApp(session);
    await loadList();
    await loadNotifications();
  } else if (wantsSignIn()) {
    showAuth();
  } else {
    showStart();
  }
}

boot();
