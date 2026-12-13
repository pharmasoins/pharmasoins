import { CATALOG, LOCALES } from '/consultation/staff-i18n.js?v=20261201-overhaul';
// C3/C4 labels live in their own module so the boot catalog keeps its 64 KiB bound.
import { STAFF_EXTRA } from '/consultation/staff-c34.js?v=20261201-overhaul';
import { STAFF_PL67 } from '/consultation/staff-pl67.js?v=20261126s3';
// The pharmacist workspace is authored in French and English only. Patient locales stay separate.
const STAFF_LOCALES = LOCALES.filter((code) => code === 'fr' || code === 'en');
import { DEFINITION } from '/consultation/definition.js';
import { deriveRamq, formatRamq } from '/consultation/ramq.js';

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

function wireRamqAssist({ ramqInput, dobInput, sexInput, hintNode, choicesHost, apply } = {}) {
  if (!ramqInput) return;
  const emit = (patch) => {
    if (typeof apply === 'function') apply(patch);
  };
  const clearChoices = () => {
    choicesHost?.replaceChildren();
    if (hintNode) hintNode.textContent = '';
  };
  const update = () => {
    const raw = ramqInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    clearChoices();
    if (!raw) {
      emit({ ramq: undefined });
      return;
    }
    const derived = deriveRamq(raw);
    if (!derived.ok) {
      emit({ ramq: raw });
      return;
    }
    ramqInput.value = derived.formatted || formatRamq(derived.normalized);
    if (derived.dob) {
      if (dobInput) dobInput.value = derived.dob;
      if (sexInput && !sexInput.value && derived.sex) sexInput.value = derived.sex;
      emit({ ramq: derived.normalized, dateOfBirth: derived.dob });
      return;
    }
    emit({ ramq: derived.normalized });
    if (hintNode) hintNode.textContent = c().staff?.ramqAmbiguous ?? 'Deux dates possibles :';
    if (choicesHost && Array.isArray(derived.centuryCandidates)) {
      for (const candidate of derived.centuryCandidates) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'secondary';
        btn.textContent = candidate;
        btn.addEventListener('click', () => {
          if (dobInput) dobInput.value = candidate;
          clearChoices();
          emit({ ramq: derived.normalized, dateOfBirth: candidate });
        });
        choicesHost.append(btn);
      }
    }
  };
  ramqInput.addEventListener('change', update);
}
// Registration, tracking and intake links belong to the central directory: on a pharmacy-local
// origin a relative `/inscription` is a 404. The server states the central origin.
const CENTRAL = DEFINITION.relay?.origin || location.origin;
// Counter labels stay outside the shared catalogs so the eight patient locales are untouched.
const QUICK_QR = { fr: 'Nouveau code QR (comptoir)', en: 'New counter QR code' };
const SHOW_PATIENT = { fr: 'Imprimer / Afficher pour le patient', en: 'Print / show to the patient' };

let lang = 'fr';
let csrf = '';
let session = null;
let queueStatus = 'all';
let current = null;
let blocks = [];
let scheduleItems = [];
let scheduleFollowUps = [];
let queueItems = [];
let waitingCount = 0;
let selectedDate = '';
let view = 'schedule';
let channelFilter = 'all';
let followUpFilter = 'all';
let allDates = false;
let monthCursor = '';
let patientContext = null;
let previewState = null;
let selectedSlotId = '';
let selectedSlotStartsAt = 0;
let openingHours = null;
let createMode = 'counter';
let lastCreatedUrl = '';
// Derived only from a complete RAMQ typed in the quick form; never guessed when the century is
// ambiguous (the two explicit buttons then choose it).
let quickDob = '';
let quickSex = '';
let lastBadge = 0;
let badgeReady = false;
let poller = null;
let caseToken = 0;
let sessionToken = 0;
let notifyEnabled = false;
let theme = 'light';
let backupReady = false;
let pendingBackup = null;
let syncKind = 'checking';
// Three workflows are a real routing state, not three labels over one list: the selected workflow
// decides the queue query (case kind or follow-up children) and which panels are meaningful.
let queueSearch = '';
let queueSearchTimer = null;
let counts = {};
let caseFollowUps = [];
let invitations = [];
let lastQr = null;
let sessionRole = null;
// Two local capabilities: a pharmacist may attest, close, cancel, administer accounts and use the
// encrypted backup; a technician keeps the preparatory workflow. The server enforces this and the UI
// only reflects it (disabled with a reason, never a hidden-but-working action).
const isPharmacist = () => sessionRole === 'pharmacist';
// The technician-assistance editor is an explicit mode, never an always-open second form.
let assistOpen = false;
let activeLabPanel = 'fsc';
let labSearchTerm = '';
// Unsaved technician edits per case: a poll or case refresh must not discard them.
const assistDrafts = new Map();

const c = () => CATALOG[lang];
const x = () => STAFF_EXTRA[lang] ?? STAFF_EXTRA.fr;
const p = () => STAFF_PL67[lang] ?? STAFF_PL67.fr;
// Follow-ups are a workflow, not a status tab: the queue filters stay case statuses only.
const FILTERS = [['submitted', 'submitted'], ['booked', 'booked'], ['completed', 'completed']];
// A blocked or full localStorage must not stop the workspace from loading; display preferences are
// conveniences, not state the pharmacy work depends on.
const storage = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* storage blocked */ } },
};
// Unsent staff text belongs to the case it was typed in: it must never follow the pharmacist into
// another patient's folder, and a case switch must not silently discard it.
const caseDrafts = new Map();

const TORONTO = 'America/Toronto';
const torontoDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: TORONTO, year: 'numeric', month: '2-digit', day: '2-digit',
});
const torontoOffset = new Intl.DateTimeFormat('en-US', {
  timeZone: TORONTO, timeZoneName: 'longOffset',
});

function dateValue(ms) {
  const parts = Object.fromEntries(torontoDay.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function todayValue() {
  return dateValue(Date.now());
}

// A `datetime-local` value has no timezone. The calendar is a Montreal calendar, so the entered wall
// time is converted as America/Toronto regardless of the device timezone.
function torontoOffsetMsAt(ms) {
  const name = torontoOffset.formatToParts(new Date(ms)).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT-05:00';
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  return match ? (match[1] === '-' ? -1 : 1) * ((Number(match[2]) * 60 + Number(match[3])) * 60_000) : -5 * 3_600_000;
}

function torontoEpoch(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(value || ''));
  if (!match) return NaN;
  const guess = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]));
  // Two passes settle the offset on either side of a DST change.
  const first = guess - torontoOffsetMsAt(guess);
  return guess - torontoOffsetMsAt(first);
}

// Day bounds are derived from the Toronto wall clock, not the device clock. The browser may sit in
// another timezone; the server still validates every window in America/Toronto.
function dayBounds(dateString) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateString || ''));
  if (!match) return null;
  const startUtc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0);
  const from = startUtc - torontoOffsetMsAt(startUtc + 12 * 3_600_000);
  return { from, to: from + 24 * 3_600_000 - 1 };
}

async function api(path, { method = 'GET', body } = {}) {
  // One same-origin local application: cookie session, CSRF header on mutations, no central transport.
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (csrf && method === 'POST') headers['x-consultation-csrf'] = csrf;
  // A bounded wait: a hung request must not leave a write's outcome unknown forever. An aborted or
  // failed request is never reported as done — the caller shows a retry message instead.
  const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(20_000) : undefined;
  try {
    const response = await fetch(`/consultation${path}`, {
      method, headers, credentials: 'same-origin', cache: 'no-store', signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data;
    try { data = await response.json(); } catch { data = { ok: false, code: 'invalid-response' }; }
    return { status: response.status, ...data };
  } catch (error) {
    return { status: 0, ok: false, code: error?.name === 'TimeoutError' ? 'timeout' : 'network', retryable: true };
  }
}

// A failed or timed-out write is "unknown", not "expired": say so instead of blaming the session.
function writeFailed(result, fallback) {
  if (result.status === 0) {
    return lang === 'fr'
      ? 'Connexion interrompue : rien n’est confirmé. Vérifiez puis réessayez.'
      : 'Connection interrupted: nothing is confirmed. Check, then try again.';
  }
  return fallback;
}

function applyLanguage() {  document.documentElement.lang = lang;
  document.title = c().staff.title;
  text('page-title', c().staff.title);
  text('brand-subtitle', c().staff.workspace);
  text('pharmacy-name', session?.pharmacyName || c().staff.title);
  text('sync-status', syncKind === 'online' ? c().staff.synced : syncKind === 'offline' ? c().staff.offline : c().staff.connecting);
  // The authenticated workspace is not a validation banner surface; the one pre-entry notice lives on
  // the accountless intake page. Keep this element empty instead of repeating a test label.
  const banner = byId('banner');
  if (banner) { banner.textContent = ''; banner.hidden = true; }
  text('translation-note', c().translationNote || '');
  text('public-intake-title', c().staff.publicIntake.title);
  text('public-intake-note', c().staff.publicIntake.note);
  text('public-intake-empty', c().staff.publicIntake.empty);
  text('settings-profile', c().staff.profile.title);
  text('settings-profile-note', c().staff.profile.note);
  text('profile-save', c().staff.profile.save);
  text('settings-reports', c().staff.reports.title);
  text('settings-reports-note', c().staff.reports.note);
  text('report-day-label', c().staff.reports.day);
  text('report-refresh', c().staff.reports.refresh);
  text('report-export', c().staff.reports.export);
  text('language-label', c().language);
  const homeLink = document.querySelector('.home-link');
  if (homeLink) { homeLink.textContent = lang === 'fr' ? 'Accueil' : 'Home'; homeLink.setAttribute('aria-label', lang === 'fr' ? 'Retour à l’accueil AI PharmAgent' : 'Back to the AI PharmAgent homepage'); }
  text('login-title', c().staff.login);
  text('login-note', c().staff.loginNote);
  text('username-label', c().staff.usernameLabel);
  text('password-label', c().auth.password);
  text('login-submit', c().auth.login);
  { const toggle = byId('password-toggle');
    if (toggle) toggle.textContent = byId('password')?.type === 'text'
      ? (lang === 'fr' ? 'Masquer' : 'Hide') : (lang === 'fr' ? 'Afficher' : 'Show'); }
  text('reset-toggle', c().staff.reset.toggle);
  text('reset-note', c().staff.reset.note);
  text('reset-token-label', c().staff.reset.token);
  text('reset-password-label', c().staff.reset.password);
  text('reset-submit', c().staff.reset.submit);
  text('reset-cancel', c().staff.reset.cancel);
  text('settings-open', c().settings.title);
  text('refresh', c().calendar.refresh);
  text('logout', c().staff.logout);
  text('nav-newrx-label', c().workflows.newRx);
  text('nav-consultations-label', c().workflows.consultation);
  text('nav-followup-label', c().workflows.followUp);
  text('nav-calendar', c().calendar.title);
  text('nav-case', c().staff.case);
  text('queue-search-label', c().queue.search);
  byId('queue-search')?.setAttribute('placeholder', c().queue.placeholder);
  text('calendar-eyebrow', c().calendar.eyebrow);
  text('calendar-title', c().calendar.title);
  text('block-empty', c().calendar.noWindows);
  text('waiting-label', c().staff.waitingList);
  text('date-prev', '‹');
  text('date-next', '›');
  byId('date-prev')?.setAttribute('aria-label', c().calendar.previousDay);
  byId('date-next')?.setAttribute('aria-label', c().calendar.nextDay);
  byId('staff-date')?.setAttribute('aria-label', c().calendar.dateLabel);
  text('date-today', c().calendar.today);
  text('open-form-title', c().calendar.createTitle);
  text('block-start-label', c().calendar.startLabel);
  text('block-count-label', c().calendar.countLabel);
  text('block-create', c().calendar.create);
  text('queue-eyebrow', c().staff.consultations);
  text('queue-title', c().staff.waitingList);
  text('queue-empty', c().staff.empty);
  text('queue-note', c().staff.waitingNote);
  text('back-to-queue', '×');
  // New-Rx / laboratory / review / follow-up / invitation sections
  text('assist-title', c().assist.title);
  text('assist-note', c().assist.note);
  text('assist-warn', c().assist.warn);
  text('assist-save', c().assist.save);
  text('assist-submit', c().assist.submitAssisted);
  text('assist-submit-note', c().assist.submitNote);
  text('assist-consent-label', c().assist.consentLabel);
  text('assist-original-title', c().assist.original);
  text('labs-title', c().labs.title);
  text('labs-note', c().labs.note);
  text('labs-staff-only', c().labs.staffOnly);
  text('labs-empty', c().labs.empty);
  text('lab-analyte-label', c().labs.analyte);
  text('lab-value-label', c().labs.value);
  text('lab-unit-label', c().labs.unit);
  text('lab-date-label', c().labs.collectedOn);
  text('lab-range-label', c().labs.referenceRange);
  text('lab-availability-label', c().labs.availability);
  text('lab-source-label', c().labs.source);
  text('lab-add', c().labs.add);
  byId('lab-availability')?.querySelectorAll('option').forEach((option) => {
    option.textContent = c().labs[option.value] ?? option.value;
  });
  byId('lab-source')?.querySelectorAll('option').forEach((option) => {
    option.textContent = c().labs[option.value] ?? option.value;
  });
  text('review-title', c().pharmacistReview.title);
  text('review-note', c().pharmacistReview.note);
  text('review-attest', c().pharmacistReview.attest);
  text('review-history-title', c().pharmacistReview.history);
  text('followup-title', c().followUp.title);
  text('followup-add', c().followUp.add);
  text('followup-due-label', c().followUp.due);
  text('followup-priority-label', c().followUp.priority);
  text('followup-note-label', c().followUp.note);
  text('case-followups-empty', c().followUp.none);
  text('followup-empty', c().followUp.none);
  byId('followup-priority')?.querySelectorAll('option').forEach((option) => {
    option.textContent = c().followUp[`p${option.value}`] ?? option.value;
  });
  text('invitation-title', c().invitation.title);
  text('invitation-note', c().invitation.note);
  text('invitation-create', c().invitation.generate);
  text('invitation-revoke', c().invitation.revoke);
  text('invitation-copy', c().invitation.copy);
  text('invitation-print', SHOW_PATIENT[lang] ?? SHOW_PATIENT.fr);
  byId('invitation-qr')?.setAttribute('alt', c().invitation.alt);
  // One click from any tab: the counter QR is the primary in-pharmacy action, not a hidden panel.
  text('nav-qr-new', QUICK_QR[lang] ?? QUICK_QR.fr);
  const register = byId('register-link');
  if (register) register.href = `${CENTRAL}/inscription`;
  text('queue-empty', c().queue.empty);
  renderSearchContract();
  text('case-new', c().workflows.newRx);
  renderCounts();
  renderCaseFollowUps();
  if (current) renderCaseExtras(current);
  renderTabs();
  text('case-eyebrow', c().staff.case);
  text('private-legend', c().staff.privateLayer);
  text('private-warn', c().staff.privateWarn);
  text('consult-legend', c().staff.consultLayer);
  text('summary-title', c().staff.summary);
  text('summary-warn', c().staff.summaryWarn);
  text('transcript-title', c().staff.transcript);
  text('notes-title', c().staff.notes);
  text('note-label', c().staff.noteLabel);
  text('add-note', c().staff.addNote);
  text('complete-title', c().staff.complete);
  text('complete-note-label', c().staff.noteLabel);
  text('complete-button', c().staff.complete);
  text('follow-up-label', c().staff.followUp);
  text('transcript-empty', c().staff.none);
  text('settings-eyebrow', c().settings.title);
  text('settings-title', c().settings.title);
  text('settings-language', c().settings.language ?? c().language);
  text('settings-display', c().settings.display);
  text('settings-theme-label', c().settings.theme);
  text('theme-system', c().settings.themeSystem);
  text('theme-light', c().settings.themeLight);
  text('theme-dark', c().settings.themeDark);
  text('settings-notify', c().settings.notifications);
  text('settings-notify-note', c().settings.notificationsNote);
  text('settings-backup', c().settings.backup);
  text('settings-backup-note', c().settings.backupNote);
  text('settings-backup-confirm', c().settings.backupConfirm);
  text('settings-account', c().settings.account);
  text('settings-password', c().settings.password);
  text('settings-accounts', c().staff.accounts.title);
  text('settings-accounts-note', c().staff.accounts.note);
  text('account-username-label', c().staff.accounts.username);
  text('account-role-label', c().staff.accounts.role);
  text('account-password-label', c().staff.accounts.password);
  text('account-create', c().staff.accounts.create);
  setSelectOptions('account-role', [
    ['technician', c().staff.accounts.technician], ['pharmacist', c().staff.accounts.pharmacist],
  ]);
  text('settings-audit', c().settings.audit);
  text('settings-audit-note', c().settings.auditNote);
  text('audit-refresh', c().settings.auditRefresh);
  text('settings-clinical-audit', x().auditTitle);
  text('settings-clinical-audit-note', x().auditNote);
  text('clinical-audit-refresh', x().auditRefresh);
  text('settings-retention', x().retentionTitle);
  text('retention-days-label', x().retentionDays);
  text('retention-save', x().retentionSave);
  text('retention-preview', x().retentionPreview);
  text('retention-run', x().retentionRun);
  text('settings-mfa', x().mfaTitle);
  text('settings-mfa-note', x().mfaNote);
  text('mfa-setup', x().mfaSetup);
  text('mfa-enable', x().mfaEnable);
  text('mfa-disable', x().mfaDisable);
  text('mfa-secret-label', x().mfaSecret);
  text('mfa-backup-label', x().mfaBackup);
  text('mfa-code-label', x().mfaCode);
  text('rights-title', x().rightsTitle);
  text('rights-note', x().rightsNote);
  text('hold-place', x().holdPlace);
  text('hold-reason-label', x().holdReason);
  text('holds-empty', x().holdNone);
  text('patient-export', x().exportPatient);
  text('correction-note-label', x().correctionLabel);
  text('correction-save', x().correctionSave);
  text('erase-confirm-label', x().eraseConfirm);
  text('patient-erase', x().erase);
  text('login-mfa-label', x().mfaNote);
  text('login-mfa-code-label', x().mfaCode);
  text('login-mfa-submit', x().mfaEnable);
  text('mfa-disable-password-label', x().mfaPassword);
  text('mfa-disable-code-label', x().mfaCode);
  text('login-enroll-note', x().mfaEnrollNote);
  text('login-enroll-code-label', x().mfaCode);
  text('login-enroll-enable', x().mfaEnable);
  text('password-current-label', c().settings.passwordCurrent);
  text('password-new-label', c().settings.passwordNew);
  text('password-change', c().settings.passwordChange);
  text('care-title', c().staff.care.title);
  text('assign-me', c().staff.care.assign);
  text('contact-reached', c().staff.care.reached);
  text('contact-no-answer', c().staff.care.noAnswer);
  text('contact-voicemail', c().staff.care.voicemail);
  text('complete-kind-label', c().staff.care.closureKind);
  setSelectOptions('complete-kind', [
    ['clinical', c().staff.care.closureClinical], ['administrative', c().staff.care.closureAdministrative],
  ]);
  text('backup-create', c().settings.backupCreate);
  text('backup-restore', c().settings.backupRestore);
  text('backup-apply', c().settings.backupApply);
  byId('theme-select').value = theme;
  if (byId('language')) byId('language').value = lang;
  setState('notify-state', notifyMessage());
  setState('settings-notify-state', notifyMessage());
  text('notify-enable', notifyEnabled && notificationsActive() ? c().calendar.notifyDisable : c().calendar.notifyEnable);
  renderTabs();
  renderQueue();
  renderBlocks();
  renderDaySummary();
  renderSettings();
  if (current) renderCase(current);
  // Dashboard labels are the final word: the historical callback labels above share element ids.
  applyDashboardLanguage();
}

function setupLanguages() {
  const select = byId('language');
  for (const code of STAFF_LOCALES) {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = CATALOG[code].name;
    select.append(option);
  }
  const stored = storage.get('consultation:staff-lang');
  lang = STAFF_LOCALES.includes(stored) ? stored : 'fr';
  select.value = lang;
  select.addEventListener('change', () => {
    lang = STAFF_LOCALES.includes(select.value) ? select.value : 'fr';
    storage.set('consultation:staff-lang', lang);
    applyLanguage();
  });
}

function applyTheme(value) {
  const isDarkTheme = (value) => {
    if (value === 'dark') return true;
    if (value === 'light') return false;
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
  };
  theme = ['light', 'dark', 'system'].includes(value) ? value : 'light';
  document.documentElement.dataset.theme = theme;
  if (byId('theme-select')) byId('theme-select').value = theme;
  const toggle = byId('theme-toggle');
  if (toggle) {
    const dark = isDarkTheme(theme);
    const label = dark ? (c()?.settings?.themeLight ?? 'Mode clair') : (c()?.settings?.themeDark ?? 'Mode sombre');
    toggle.setAttribute('aria-pressed', String(dark));
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('title', label);
  }
}

function setupTheme() {
  const stored = storage.get('consultation:staff-theme');
  applyTheme(['light', 'dark', 'system'].includes(stored) ? stored : 'light');
}

function renderTabs() {
  const container = byId('queue-tabs');
  if (!container) return;
  container.replaceChildren();
  for (const [status, labelKey] of FILTERS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = c().list[labelKey] ?? c().staff[labelKey] ?? status;
    button.setAttribute('aria-pressed', String(queueStatus === status));
    button.addEventListener('click', () => { queueStatus = status; void loadQueue(); });
    container.append(button);
  }
}

function submittedLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' }).format(date);
}

function setWorkspaceChrome(active) {
  show('sync-status', active);
  show('settings-open', active);
  show('logout', active);
}

function setSync(kind) {
  syncKind = kind;
  const element = byId('sync-status');
  if (!element) return;
  element.className = `sync-status ${kind}`;
  element.textContent = kind === 'online' ? c().staff.synced : kind === 'offline' ? c().staff.offline : c().staff.connecting;
}

// Many handlers refresh the queue at once (poll, mutation, view switch). Overlapping calls share one
// in-flight read and trigger a single trailing re-read, so the staff API budget is not spent on duplicates.
let queueInFlight = null;
let queueRerun = false;
function loadQueue() {
  if (queueInFlight) {
    queueRerun = true;
    return queueInFlight;
  }
  queueInFlight = (async () => {
    try {
      do {
        queueRerun = false;
        await loadQueueOnce();
      } while (queueRerun);
    } finally {
      queueInFlight = null;
    }
  })();
  return queueInFlight;
}

async function loadQueueOnce() {
  const params = new URLSearchParams();
  // The schedule, the waiting list and the history table share one bounded read: every case state the
  // pharmacy can display, filtered by the visible status/channel/search controls.
  params.set('status', queueStatus === 'all' ? 'submitted,booked,completed,cancelled' : queueStatus);
  if (channelFilter !== 'all') params.set('channel', channelFilter);
  if (queueSearch) params.set('q', queueSearch);
  const result = await api(`/api/staff/queue?${params.toString()}`);
  if (!result.ok) {
    if (result.code === 'unauthenticated') return leaveWorkspace();
    setSync('offline');
    return setState('queue-message', c().staff.sessionExpired, 'error');
  }
  setState('queue-message', '');
  scheduleItems = result.consultations ?? [];
  queueItems = scheduleItems.filter((item) => item.status === 'submitted');
  counts = result.counts ?? {};
  text('waiting-count', String(counts.waiting ?? 0));
  renderCounts();
  renderQueue();
  renderSchedule();
  renderHistory();
  const fuParams = new URLSearchParams({ followUp: '1' });
  if (queueSearch) fuParams.set('q', queueSearch);
  const children = await api(`/api/staff/queue?${fuParams.toString()}`);
  const allFollowUps = children.ok ? (children.followUps ?? []) : (result.followUps ?? []);
  scheduleFollowUps = allFollowUps;
  const visibleFollowUps = followUpFilter === 'urgent'
    ? allFollowUps.filter((item) => item.priority === 1 || item.urgency === 'urgent')
    : allFollowUps;
  renderFollowUps(visibleFollowUps);
  renderSchedule();
  show('followup-list', visibleFollowUps.length > 0 || followUpFilter !== 'all');
  show('followup-empty', followUpFilter !== 'all' && visibleFollowUps.length === 0);
  show('queue-empty', queueItems.length === 0);
}

function urgencyLabel(urgency, status) {
  const u = x().urgencies;
  if (status === 'completed') return u.completed;
  if (urgency === 'urgent') return u.urgent;
  if (urgency === 'semi-urgent') return u.semiUrgent;
  return u.nonUrgent;
}

function makeUrgencyPill(urgency, status) {
  const pill = document.createElement('span');
  pill.className = 'urgency-pill';
  if (status === 'completed') pill.dataset.status = 'completed';
  else pill.dataset.urgency = ['urgent', 'semi-urgent', 'non-urgent'].includes(urgency) ? urgency : 'non-urgent';
  pill.textContent = urgencyLabel(urgency, status);
  return pill;
}

// Rendering from the cached list keeps labels in step with a display-language change.
function renderQueue() {
  const list = byId('queue-list');
  if (!list) return;
  list.replaceChildren();
  for (const item of queueItems) {
    const row = document.createElement('li');
    row.dataset.caseId = item.id;
    row.dataset.urgency = item.urgency ?? 'non-urgent';
    // The authenticated staff worklist shows the patient's name and a short, bounded description of
    // the request (explicit product requirement), rendered as text nodes. Answers, notes, the
    // transcript and laboratories stay out of this payload; the public and patient views never see it.
    const identity = document.createElement('span');
    identity.className = 'queue-identity';
    const who = document.createElement('strong');
    who.textContent = item.patientName ?? (c().kind[item.kind] ?? c().kind.consultation);
    const what = document.createElement('span');
    what.className = 'queue-description';
    what.textContent = item.patientDescription ?? '';
    identity.append(who);
    if (item.patientDescription) identity.append(document.createTextNode(' — '), what);
    const label = document.createElement('span');
    label.className = 'queue-meta';
    label.append(makeUrgencyPill(item.urgency, item.status), document.createTextNode(' '));
    label.append(document.createTextNode([
      channelLabel(item.channel),
      c().list[item.status] ?? item.status,
      submittedLabel(item.submittedAt ?? item.updatedAt ?? item.createdAt),
    ].filter(Boolean).join(' · ')));
    if (item.overdue) {
      const late = document.createElement('span');
      late.className = 'state-badge late';
      late.textContent = c().staff.care.overdue;
      label.append(' ', late);
    }
    const actions = document.createElement('span');
    actions.className = 'row';
    const plan = document.createElement('button');
    plan.type = 'button';
    plan.className = 'secondary';
    plan.textContent = d().plan;
    plan.addEventListener('click', () => { closeWaiting(); void openCase(item.id); });
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'secondary';
    open.textContent = c().list.open;
    open.addEventListener('click', () => { closeWaiting(); void openCase(item.id); });
    actions.append(plan, open);
    row.append(identity, label, actions);
    list.append(row);
  }
  show('queue-empty', queueItems.length === 0);
}

async function loadWaiting() {
  const result = await api('/api/staff/queue?status=submitted');
  if (!result.ok) return;
  waitingCount = result.consultations.length;
  text('waiting-count', String(waitingCount));
}

async function loadBadge() {
  const result = await api('/api/staff/notifications/count');
  if (!result.ok) return;
  const badge = byId('badge');
  badge.textContent = String(result.count);
  show('badge', result.count > 0);
  if (badgeReady && result.count > lastBadge) maybeNotify(result.count);
  badgeReady = true;
  lastBadge = result.count;
}

async function refreshCase() {
  if (!current) return;
  const originCaseId = current.consultation.id;
  const originCaseToken = caseToken;
  const originSessionToken = sessionToken;
  const result = await api(`/api/staff/consultations/${originCaseId}`);
  // A poll or write-refresh response may land after switching cases or sessions.
  if (!isActiveCaseSession(originCaseId, originCaseToken, originSessionToken)) return;
  if (!result.ok) {
    if (result.code === 'unauthenticated' && originSessionToken === sessionToken) leaveWorkspace();
    return;
  }
  current = result;
  renderCase(result);
  // Every clinical write funnels through `refreshCase`, so the Aperçu is refreshed exactly here
  // instead of each caller remembering to ask again. `loadPreview` re-checks the open case after its
  // own await, so a slow response cannot paint another case's preview.
  await loadPreview();
}

// ---- callback calendar (availability grid) ----
function windowLabel(block) {
  const date = new Intl.DateTimeFormat(lang, { timeZone: TORONTO, dateStyle: 'medium' }).format(new Date(block.startsAt));
  const time = (ms) => new Intl.DateTimeFormat(lang, { timeZone: TORONTO, timeStyle: 'short' }).format(new Date(ms));
  return `${date} ${time(block.startsAt)}–${time(block.endsAt)}`;
}

function timeLabel(block) {
  const time = (ms) => new Intl.DateTimeFormat(lang, { timeZone: TORONTO, timeStyle: 'short' }).format(new Date(ms));
  return `${time(block.startsAt)}–${time(block.endsAt)}`;
}

function calendarError(code) {
  const map = {
    'slot-taken': c().calendar.slotTaken,
    'slot-exists': c().calendar.slotExists,
    'slot-invalid': c().calendar.slotInvalid,
    'slot-not-found': c().calendar.slotNotFound,
    'not-bookable': c().calendar.notBookable,
    'hold-expired': c().calendar.holdExpired,
    'busy': c().calendar.busy,
  };
  return map[code] ?? c().calendar.loadError;
}

function notifySupported() {
  return typeof window !== 'undefined' && typeof window.Notification === 'function';
}

function notificationsActive() {
  return notifyEnabled && notifySupported() && Notification.permission === 'granted';
}

// ---- workflow counts and views ----
// A pending conflict must not be overwritten by a queued autosave while the reload action is shown.
function conflictBlocked() {
  return Boolean(byId('reload-server') && !byId('reload-server').classList.contains('hidden'));
}

// One placeholder and one accessible name for the control that filters every list.
function renderSearchContract() {
  byId('queue-search')?.setAttribute('placeholder', c().queue.placeholder);
  text('queue-search-label', c().queue.search);
}

// One dashboard, three views. `Horaire` is the default; `Patients` and `Historique` are read models
// over the same tenant. The dossier replaces the view in place, never a second window.
function setView(next) {
  view = ['schedule', 'patients', 'history', 'dossier'].includes(next) ? next : 'schedule';
  document.body.classList.toggle('case-open', view === 'dossier');
  show('schedule-view', view === 'schedule');
  show('patients-view', view === 'patients');
  show('history-view', view === 'history');
  show('dossier-view', view === 'dossier');
  for (const [id, value] of [['nav-horaire', 'schedule'], ['nav-patients', 'patients'], ['nav-historique', 'history']]) {
    const button = byId(id);
    if (!button) continue;
    button.setAttribute('aria-pressed', String(view === value || (value === 'schedule' && view === 'dossier')));
    button.classList.toggle('active', view === value || (value === 'schedule' && view === 'dossier'));
  }
  if (view === 'patients') void loadPatients();
  if (view === 'history') renderHistory();
  if (view === 'schedule') void loadMonth();
}

function renderCounts() {
  // The rail carries the three workflow counts; the summary row carries the detailed breakdown.
  text('nav-newrx-count', String(counts.newRx ?? 0));
  text('nav-consultations-count', String(counts.consultation ?? 0));
  text('nav-followup-count', String(counts.followUps ?? 0));
  const host = byId('workflow-counts');
  if (!host) return;
  host.replaceChildren();
  const entries = [
    ['waiting', counts.waiting], ['booked', counts.booked], ['followUps', counts.followUps],
    ['overdue', counts.overdue], ['newRx', counts.newRx], ['consultation', counts.consultation],
  ];
  for (const [key, value] of entries) {
    const item = document.createElement('span');
    item.className = 'count';
    item.textContent = `${c().counts[key] ?? key}: ${Number(value ?? 0)}`;
    host.append(item);
  }
}

function renderFollowUps(items) {
  const list = byId('followup-list');
  if (!list) return;
  list.replaceChildren();
  const today = dateValue(Date.now());
  for (const item of items) {
    const row = document.createElement('li');
    row.dataset.urgency = item.urgency ?? 'non-urgent';
    if (item.status === 'completed') row.dataset.status = 'completed';
    const label = document.createElement('span');
    const due = item.dueOn ?? c().followUp.undated;
    const who = [item.patientFirstName, item.patientLastName].filter(Boolean).join(' ');
    const occ = item.plannedCount > 1 && item.occurrenceIndex ? ` (#${item.occurrenceIndex}/${item.plannedCount})` : '';
    const rxText = item.rxNumber ? `Rx ${item.rxNumber}` : '';
    const prio = c().followUp[`p${item.priority}`] ?? '';
    const actText = item.actType ? (x().followUpPanel.acts[item.actType] ?? item.actType) : '';
    const group = item.dueOn ? (item.dueOn < today ? c().followUp.overdue : item.dueOn === today ? c().followUp.today : c().followUp.later) : c().followUp.undated;
    label.append(makeUrgencyPill(item.urgency, item.status), document.createTextNode(' '));
    label.append(document.createTextNode([
      due,
      item.scheduledAt ? torontoTime(item.scheduledAt) : null,
      who || (c().kind[item.parentKind] ?? c().kind.consultation),
      actText,
      rxText,
      prio,
      occ ? `${x().followUpPanel.itemBadge}${occ}` : group,
    ].filter(Boolean).join(' · ')));
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'secondary';
    open.textContent = c().list.open;
    open.addEventListener('click', () => { void openCase(item.consultationId); });
    const book = document.createElement('button');
    book.type = 'button';
    book.className = 'secondary';
    book.textContent = item.booking ? `${c().followUp.booked} ${windowLabel(item.booking)}` : c().followUp.book;
    book.addEventListener('click', () => { void bookFollowUp(item); });
    const complete = document.createElement('button');
    complete.type = 'button';
    complete.className = 'secondary';
    complete.textContent = c().followUp.complete;
    complete.addEventListener('click', () => {
      const note = window.prompt(c().followUp.completeNote);
      if (note) void followUpAction(item.id, 'complete', { revision: item.revision, note });
    });
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'secondary';
    cancel.textContent = c().followUp.cancel;
    cancel.addEventListener('click', () => {
      if (window.confirm(c().followUp.cancel)) void followUpAction(item.id, 'cancel', { revision: item.revision });
    });
    row.append(label, open, book, complete, cancel);
    list.append(row);
  }
  show('followup-empty', items.length === 0);
}

async function bookFollowUp(item) {
  const day = item.dueOn || selectedDate || todayValue();
  const { slots } = generateAvailableSlots(day);
  const slot = slots[0];
  if (!slot) return setState('followup-message', x().openingHours.noSlotsNotice, 'error');
  const confirmation = window.confirm(`${c().followUp.book}: ${windowLabel(slot)}`);
  if (!confirmation) return;
  const booked = await api(`/api/staff/follow-ups/${item.id}/book`, { method: 'POST', body: { startsAt: slot.startsAt } });
  if (!booked.ok) return setState('followup-message', ['slot-taken', 'block-unavailable'].includes(booked.code) ? c().calendar.taken : writeFailed(booked, c().staff.sessionExpired), 'error');
  setState('followup-message', c().followUp.booked, 'ok');
  await Promise.all([loadQueue(), loadBlocks(), loadMonth()]);
  if (current) await refreshCase();
}

async function followUpAction(id, action, body) {
  const result = await api(`/api/staff/follow-ups/${id}/${action}`, { method: 'POST', body: body ?? {} });
  if (!result.ok) return setState('followup-message', result.code === 'revision-conflict' ? c().draft.conflict : writeFailed(result, c().staff.sessionExpired), 'error');
  setState('followup-message', '');
  await loadQueue();
  if (current) await refreshCase();
}

function assistDraft(payload) {
  const id = payload.consultation.id;
  const revision = payload.consultation.revision;
  let draft = assistDrafts.get(id);
  // Typed but unsaved work survives a poll. An untouched mirror follows the case: after a patient save
  // or another technician's correction it must not show superseded text as the values to re-save.
  if (!draft || (draft.dirty !== true && draft.baseRevision !== revision)) {
    draft = {
      baseRevision: revision,
      dirty: false,
      publicAnswers: { ...(payload.consultation.publicAnswers ?? {}) },
      privateAnswers: { ...(payload.consultation.privateAnswers ?? {}) },
    };
    assistDrafts.set(id, draft);
  }
  return draft;
}

// The technician edits the same versioned definition the patient sees, on the staff-authorised path.
// Values are kept per case until saved, so a poll cannot discard typed work or overwrite it silently.
function renderAssist(payload) {
  const consultation = payload.consultation;
  const editableStatus = ['draft', 'interviewing', 'submitted', 'booked'].includes(consultation.status);
  show('assist-panel', assistOpen && editableStatus);
  show('assist-submit-block', ['draft', 'interviewing'].includes(consultation.status));
  if (!editableStatus) return;
  const draft = assistDraft(payload);
  const host = byId('assist-fields');
  host.replaceChildren();
  const questions = caseQuestions(consultation);
  const grid = document.createElement('div');
  grid.className = 'two-columns';
  for (const question of questions) {
    const field = document.createElement('div');
    field.className = 'field';
    const label = document.createElement('label');
    label.htmlFor = `a-${question.id}`;
    label.textContent = questionText(question.id);
    field.append(label);
    if (question.kind === 'enum') {
      const select = document.createElement('select');
      select.id = `a-${question.id}`;
      const empty = document.createElement('option');
      empty.value = '';
      empty.textContent = '—';
      select.append(empty);
      for (const value of question.values) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = answerLabel(question.id, value);
        select.append(option);
      }
      select.value = draft.publicAnswers[question.id] ?? '';
      select.addEventListener('change', () => {
        draft.publicAnswers[question.id] = select.value;
        draft.dirty = true;
      });
      field.append(select);
    } else {
      const input = document.createElement('input');
      input.id = `a-${question.id}`;
      input.type = question.kind === 'number' ? 'number' : 'text';
      if (question.kind === 'number') { input.min = '0'; input.step = '0.1'; } else input.maxLength = question.max ?? 1000;
      input.value = draft.publicAnswers[question.id] ?? '';
      input.addEventListener('input', () => {
        draft.publicAnswers[question.id] = question.kind === 'number'
          ? (input.value === '' ? undefined : Number(input.value)) : input.value;
        draft.dirty = true;
      });
      field.append(input);
    }
    grid.append(field);
  }
  host.append(grid);
  const identity = document.createElement('div');
  identity.className = 'two-columns';
  // Identification, sex, weight and height are what the clinical calculators need; they are captured
  // by the technician in the same staff-attributed operation as the answers.
  for (const id of ['fullName', 'dateOfBirth', 'ramq', 'phone', 'phoneAlt', 'sex', 'weightKg', 'heightCm', 'allergies']) {
    const definition = DEFINITION.privateFields[id];
    if (!definition) continue;
    const field = document.createElement('div');
    field.className = 'field';
    const label = document.createElement('label');
    label.htmlFor = `a-p-${id}`;
    label.textContent = c().privateLabels[id] ?? c().fields?.[id] ?? id;
    let input;
    if (definition.kind === 'enum') {
      input = document.createElement('select');
      const empty = document.createElement('option');
      empty.value = '';
      empty.textContent = '—';
      input.append(empty);
      for (const value of definition.values) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = answerLabel(id, value);
        input.append(option);
      }
    } else {
      input = document.createElement('input');
      input.type = definition.kind === 'number' ? 'number' : 'text';
      if (definition.kind === 'number') { input.min = '0'; input.step = '0.1'; }
      input.maxLength = definition.max ?? 120;
    }
    input.id = `a-p-${id}`;
    input.value = draft.privateAnswers[id] ?? '';
    const capture = () => {
      if (input.value === '') delete draft.privateAnswers[id];
      else draft.privateAnswers[id] = definition.kind === 'number' ? Number(input.value) : input.value;
      draft.dirty = true;
    };
    input.addEventListener('input', capture);
    input.addEventListener('change', capture);
    field.append(label, input);
    identity.append(field);
  }
  host.append(identity);
  // RAMQ quick-fill: format in place, derive sex and date of birth only when the century is
  // unambiguous, and otherwise offer the two explicit dates. Nothing is guessed.
  wireRamqAssist({
    ramqInput: byId('a-p-ramq'),
    dobInput: byId('a-p-dateOfBirth'),
    sexInput: byId('a-p-sex'),
    hintNode: byId('assist-ramq-hint'),
    choicesHost: byId('assist-ramq-choices'),
    apply: (patch) => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined || value === '') delete draft.privateAnswers[key];
        else draft.privateAnswers[key] = value;
      }
      draft.dirty = true;
    },
  });
  // The patient's evidence stays visible beside the effective, assisted answers. Both the selected
  // original/baseline and the exact submitted payload are shown, public and private layers, with the
  // source named by the server and never inferred here.
  show('assist-original', Boolean(payload.originalAnswers));
  if (payload.originalAnswers) {
    const source = payload.originalAnswers.source;
    text('assist-original-title', payload.originalAnswers.empty
      ? c().assist.originalEmpty
      : source === 'pre-assist-baseline' ? c().assist.originalBaseline
        : source === 'patient-submission' ? c().assist.originalSubmitted
          : c().assist.originalUnknown);
    text('assist-warn', `${c().assist.warn} ${source === 'pre-assist-baseline' ? c().assist.submitSnapshot : ''}`.trim());
    renderProvenance(byId('assist-original-list'), payload.originalAnswers);
  }
  show('assist-submitted', Boolean(payload.submittedAnswers));
  if (payload.submittedAnswers) {
    // A staff-assisted submission is named as such: its exact copy is the staff entry with the
    // patient, never "the patient's submitted version".
    const staffAssisted = consultation.originalSource === 'staff-assisted-submission'
      || payload.originalAnswers?.source === 'staff-assisted-submission';
    text('assist-submitted-title', staffAssisted ? c().assist.staffSubmittedTitle : c().assist.submittedTitle);
    renderProvenance(byId('assist-submitted-list'), payload.submittedAnswers);
  }
}

// Values are inserted as text: a private snapshot is never interpreted as markup.
function renderProvenance(host, answers) {
  host.replaceChildren();
  for (const [key, value] of Object.entries(answers?.publicAnswers ?? {})) {
    if (value === undefined || value === '') continue;
    const dt = document.createElement('dt');
    dt.textContent = questionText(key);
    const dd = document.createElement('dd');
    dd.textContent = answerLabel(key, value);
    host.append(dt, dd);
  }
  for (const [id, value] of Object.entries(answers?.privateAnswers ?? {})) {
    if (value === undefined || value === '') continue;
    const dt = document.createElement('dt');
    dt.textContent = c().fields?.[id] ?? c().privateLabels?.[id] ?? id;
    const dd = document.createElement('dd');
    dd.textContent = String(value);
    host.append(dt, dd);
  }
}

// The patient cannot fill the QR form: the authenticated staff member submits on their behalf, with
// the patient's recorded consent. The label and stored provenance say "staff-assisted", never
// "patient submission", and the pharmacist still reviews and completes afterwards.
async function submitAssisted() {
  if (!current) return;
  if (byId('assist-consent').checked !== true) {
    return setState('assist-submit-message', c().assist.submitConsent, 'error');
  }
  const draft = assistDraft(current);
  const result = await api(`/api/staff/consultations/${current.consultation.id}/assisted-submit`, {
    method: 'POST',
    body: {
      revision: current.consultation.revision,
      operationId: crypto.randomUUID().replaceAll('-', '').slice(0, 40),
      publicAnswers: draft.publicAnswers,
      privateAnswers: draft.privateAnswers,
      consentDetails: { collection: true, recordRetention: true, deidentifiedAiHelp: false },
    },
  });
  if (!result.ok) {
    return setState('assist-submit-message', result.code === 'consent-required'
      ? c().assist.submitConsent : writeFailed(result, c().assist.submitFailed), 'error');
  }
  setState('assist-submit-message', c().assist.submittedOkay, 'ok');
  await refreshCase();
}

async function saveAssist() {
  if (!current) return;
  const draft = assistDraft(current);
  const result = await api(`/api/staff/consultations/${current.consultation.id}/assist`, {
    method: 'POST',
    body: {
      revision: current.consultation.revision,
      operationId: crypto.randomUUID().replaceAll('-', '').slice(0, 40),
      publicAnswers: draft.publicAnswers,
      privateAnswers: draft.privateAnswers,
    },
  });
  if (!result.ok) {
    setState('assist-message', result.code === 'revision-conflict' ? c().draft.conflict
      : result.code === 'already-submitted' ? c().draft.submittedTitle : writeFailed(result, c().staff.sessionExpired), 'error');
    return;
  }
  assistDrafts.delete(current.consultation.id);
  setState('assist-message', '');
  await refreshCase();
}

function renderCaseFollowUps() {
  const list = byId('case-followups');
  if (!list) return;
  list.replaceChildren();
  for (const item of caseFollowUps) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${c().followUp[item.status] ?? item.status} · ${item.dueOn ?? c().followUp.undated} · ${c().followUp[`p${item.priority}`] ?? item.priority}${item.booking ? ` · ${windowLabel(item.booking)}` : ''}`;
    row.append(label);
    if (item.status === 'pending') {
      const complete = document.createElement('button');
      complete.type = 'button';
      complete.className = 'secondary';
      complete.textContent = c().followUp.complete;
      complete.disabled = !isPharmacist();
      complete.addEventListener('click', () => {
        const note = window.prompt(c().followUp.completeNote);
        if (note) void followUpAction(item.id, 'complete', { revision: item.revision, note });
      });
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'secondary';
      cancel.textContent = c().followUp.cancel;
      cancel.disabled = !isPharmacist();
      cancel.addEventListener('click', () => {
        if (window.confirm(c().followUp.cancel)) void followUpAction(item.id, 'cancel', { revision: item.revision });
      });
      row.append(complete, cancel);
    }
    list.append(row);
  }
  show('case-followups-empty', caseFollowUps.length === 0);
}

// ---- selected case: responsibility, callback, missing information, next action (step 2) ----
function renderOverview(payload) {
  if (!byId('overview-list') || !byId('next-action')) return;
  const copy = p().overview;
  const workflow = payload.workflow;
  if (!workflow) return;
  text('overview-title', copy.title);
  text('overview-no-claim', copy.noClaim);
  text('next-action-label', copy.nextAction);
  text('next-action-hint', copy.nextActionHint);
  text('next-action-save', copy.nextActionSave);
  const list = byId('overview-list');
  list.replaceChildren();
  const add = (label, value) => {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    list.append(dt, dd);
  };
  const responsibility = workflow.responsibility?.code;
  const owner = workflow.responsibility?.owner ?? 'unknown';
  const ownerLabels = {
    pharmacist: copy.ownerPharmacist, technician: copy.ownerTechnician,
    unassigned: copy.ownerUnassigned, none: copy.ownerNone, unknown: copy.ownerUnknown,
  };
  add(copy.patientReason, workflow.reportedIntent
    ? (copy.intents?.[workflow.reportedIntent] ?? workflow.reportedIntent)
    : copy.patientReasonUnspecified);
  const codeLabels = {
    unassigned: copy.codeUnassigned,
    review: copy.codeReview,
    'follow-up': copy.codeFollowUp,
    monitor: copy.codeMonitor,
    closed: copy.codeClosed,
  };
  const codeLabel = codeLabels[responsibility] ?? responsibility ?? '';
  const responsibilityText = ['unassigned', 'none'].includes(owner)
    ? codeLabel : `${ownerLabels[owner] ?? copy.ownerUnknown} — ${codeLabel}`;
  add(copy.responsibility, responsibilityText);
  const callback = workflow.callback ?? {};
  const callbackLabels = {
    needed: copy.callbackNeeded, attempted: copy.callbackAttempted, reached: copy.callbackReached,
    'follow-up-planned': copy.callbackFollowUp,
    'not-planned': copy.callbackNotPlanned, none: copy.callbackNone,
  };
  add(copy.callback, `${callbackLabels[callback.state] ?? callback.state}`
    + `${callback.attempts ? ` · ${callback.attempts} ${copy.attempts}` : ''}`);
  if (workflow.booking) add(copy.consultationScheduled, windowLabel(workflow.booking));
  const missing = workflow.missingInformation ?? [];
  add(copy.missing, missing.length
    ? missing.map((id) => questionText(id) || copy.missingUnknown).join(' · ')
    : copy.missingNone);
  const input = byId('next-action');
  input.value = (payload.consultation.clinicalMeta?.nextAction ?? workflow.nextAction ?? '');
  const locked = !isPharmacist() || ['completed', 'cancelled'].includes(payload.consultation.status);
  input.disabled = locked;
  byId('next-action-save').disabled = locked;
  if (!isPharmacist()) setState('overview-message', copy.role);
  else if (['completed', 'cancelled'].includes(payload.consultation.status)) setState('overview-message', copy.codeClosed);
  else setState('overview-message', '');
}

async function saveNextAction() {
  if (!current) return;
  const value = byId('next-action').value.trim();
  if (!value) return setState('overview-message', p().overview.nextActionRequired, 'error');
  const result = await api(`/api/staff/consultations/${current.consultation.id}/next-action`, {
    method: 'POST', body: { nextAction: value },
  });
  if (!result.ok) {
    const message = result.code === 'role-unverified' ? p().overview.role : p().overview.nextActionFailed;
    return setState('overview-message', message, 'error');
  }
  setState('overview-message', p().overview.nextActionSaved, 'ok');
  await refreshCase();
}

// ---- Bill 67 decision and claims worksheet (step 3) ----
const WS_LISTS = {
  requiredConditions: ['service-date', 'activity-qualifies', 'product-and-indication', 'documentation'],
  exclusions: ['product-exclusion', 'indication-exclusion', 'qualifier-exclusion'],
  documentationPresent: ['assessment-note', 'activity-rationale', 'duration', 'follow-up-plan'],
};
const WS_ACTIVITIES = ['common-condition', 'prevention', 'chronic-followup', 'renewal', 'adverse-effect', 'administration', 'substitution', 'other'];
const WS_DIMENSIONS = ['clinicalJudgment', 'professionalAuthority', 'reimbursementEligibility', 'claimSubmissionPayment'];
const WS_STATES = ['unknown', 'needs-information', 'pharmacist-confirmed', 'not-applicable'];
const WS_ITEM_STATES = ['unverified', 'confirmed', 'missing', 'not-applicable'];
let worksheetState = null;
let worksheetDirty = false;
let worksheetCaseId = null;

function emptyWorksheet() {
  return {
    serviceDate: '', activityCategory: null, authorityBasis: '', coverageBasis: '',
    basisUnknownAcknowledged: false, activityRationale: '', citations: [],
    lists: Object.fromEntries(Object.entries(WS_LISTS).map(([id, items]) => [
      id, items.map((itemId) => ({ id: itemId, state: 'unverified', note: '' })),
    ])),
    unresolvedQuestions: [],
    dimensions: Object.fromEntries(WS_DIMENSIONS.map((id) => [id, { state: 'unknown', reason: '', missingItem: '' }])),
    confirmed: false,
  };
}

function worksheetLabel() { return p().worksheet; }

function markWorksheetDirty() { worksheetDirty = true; }

function resetWorksheetView() {
  worksheetState = null;
  worksheetDirty = false;
  worksheetCaseId = null;
  const question = byId('ws-question');
  if (question) question.value = '';
  setState('ws-message', '');
  assistDrafts.clear();
}

function isActiveCaseSession(originCaseId, originCaseToken, originSessionToken) {
  return Boolean(
    session
    && originSessionToken === sessionToken
    && originCaseToken === caseToken
    && current?.consultation?.id === originCaseId,
  );
}

function cloneWorksheet(value) {
  return structuredClone(value ?? emptyWorksheet());
}

function worksheetMissingOptions(state, copy) {
  const missingOptions = [];
  for (const [listId, entries] of Object.entries(WS_LISTS)) {
    for (const itemId of entries) {
      const item = (state?.lists?.[listId] ?? []).find((entry) => entry.id === itemId);
      if (item?.state === 'missing') missingOptions.push({ value: itemId, label: copy.items[itemId] ?? itemId });
    }
  }
  (state?.unresolvedQuestions ?? []).forEach((_question, index) => {
    missingOptions.push({ value: `question:${index}`, label: `${copy.question} ${index + 1}` });
  });
  return missingOptions;
}

function populateMissingSelect(select, missingOptions, selectedValue, copy) {
  select.replaceChildren();
  const none = document.createElement('option');
  none.value = '';
  none.textContent = copy.missingNone;
  select.append(none);
  for (const option of missingOptions) {
    const node = document.createElement('option');
    node.value = option.value;
    node.textContent = option.label;
    select.append(node);
  }
  select.value = missingOptions.some((option) => option.value === selectedValue) ? selectedValue : '';
}

function refreshWorksheetMissingSelects() {
  if (!worksheetState) return;
  const copy = worksheetLabel();
  const live = collectWorksheet({ keepEmptyCitations: true });
  worksheetState = { ...worksheetState, lists: live.lists, dimensions: live.dimensions };
  const missingOptions = worksheetMissingOptions(worksheetState, copy);
  for (const dimension of WS_DIMENSIONS) {
    const select = byId(`ws-dim-${dimension}-missing`);
    if (!select) continue;
    const currentValue = select.value || worksheetState.dimensions?.[dimension]?.missingItem || '';
    populateMissingSelect(select, missingOptions, currentValue, copy);
    if (worksheetState.dimensions?.[dimension]) {
      worksheetState.dimensions[dimension].missingItem = select.value;
    }
  }
}

function renderWorksheet(payload, { preserveLocal = false } = {}) {
  if (!byId('ws-service-date') || !byId('ws-activity')) return;
  const copy = worksheetLabel();
  const id = payload.consultation.id;
  const serverPl67 = payload.consultation.clinicalMeta?.pl67;
  if (worksheetCaseId !== id) {
    worksheetCaseId = id;
    worksheetState = cloneWorksheet(serverPl67);
    worksheetDirty = false;
    const question = byId('ws-question');
    if (question) question.value = '';
    setState('ws-message', '');
  } else if (!preserveLocal) {
    if (serverPl67?.confirmed === true) {
      worksheetState = cloneWorksheet(serverPl67);
      worksheetDirty = false;
      const question = byId('ws-question');
      if (question) question.value = '';
    } else {
      // A poll must not overwrite text the pharmacist is still entering.
      if (worksheetDirty) return;
      worksheetState = cloneWorksheet(serverPl67);
    }
  }
  text('worksheet-title', copy.title);
  text('worksheet-banner', copy.banner);
  text('worksheet-provisional', copy.provisional);
  text('worksheet-fee', copy.feeNotice);
  text('worksheet-role', copy.role);
  text('ws-service-date-label', copy.serviceDate);
  text('ws-service-date-hint', copy.serviceDateHint);
  text('ws-activity-label', copy.activity);
  text('ws-authority-label', copy.authorityBasis);
  text('ws-authority-hint', copy.authorityBasisHint);
  text('ws-coverage-label', copy.coverageBasis);
  text('ws-coverage-hint', copy.coverageBasisHint);
  text('ws-basis-unknown-label', copy.basisUnknown);
  text('ws-rationale-label', copy.rationale);
  text('ws-rationale-hint', copy.rationaleHint);
  text('ws-citations-title', copy.citations);
  text('ws-add-citation', copy.addCitation);
  text('ws-unresolved-title', copy.unresolved);
  text('ws-unresolved-hint', copy.unresolvedHint);
  text('ws-question-label', copy.question);
  text('ws-add-question', copy.addQuestion);
  text('ws-dimensions-title', copy.dimensions);
  text('ws-save', copy.save);
  text('ws-confirm', copy.confirm);
  text('ws-amount', copy.amount);
  text('ws-no-submission', copy.noSubmission);
  text('ws-billing', copy.billingDecision);
  text('ws-local', copy.localOnly);
  text('ws-export-label', copy.exportLabel);
  text('ws-clarification-label', copy.clarification);
  text('ws-clarification-save', copy.clarificationSave);

  const canEdit = isPharmacist() && worksheetState.confirmed !== true;
  byId('ws-service-date').value = worksheetState.serviceDate ?? '';
  byId('ws-service-date').disabled = !canEdit;
  byId('ws-authority').value = worksheetState.authorityBasis ?? '';
  byId('ws-authority').disabled = !canEdit;
  byId('ws-coverage').value = worksheetState.coverageBasis ?? '';
  byId('ws-coverage').disabled = !canEdit;
  byId('ws-basis-unknown').checked = worksheetState.basisUnknownAcknowledged === true;
  byId('ws-basis-unknown').disabled = !canEdit;
  byId('ws-rationale').value = worksheetState.activityRationale ?? '';
  byId('ws-rationale').disabled = !canEdit;
  byId('ws-clarification').value = worksheetState.clarification ?? '';
  byId('ws-clarification').disabled = worksheetState.confirmed === true;
  byId('ws-clarification-save').disabled = worksheetState.confirmed === true || isPharmacist();
  byId('ws-save').disabled = !canEdit;
  byId('ws-confirm').disabled = !canEdit;
  byId('ws-add-citation').disabled = !canEdit;
  byId('ws-question').disabled = !canEdit;
  byId('ws-add-question').disabled = !canEdit;

  const activity = byId('ws-activity');
  activity.replaceChildren();
  const unknown = document.createElement('option');
  unknown.value = '';
  unknown.textContent = copy.activityUnknown;
  activity.append(unknown);
  for (const code of WS_ACTIVITIES) {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = copy.activities[code] ?? code;
    activity.append(option);
  }
  activity.value = worksheetState.activityCategory ?? '';
  activity.disabled = !canEdit;

  const citations = byId('ws-citations');
  citations.replaceChildren();
  for (const [index, citation] of (worksheetState.citations ?? []).entries()) {
    const row = document.createElement('div');
    row.className = 'ws-item';
    const grid = document.createElement('div');
    grid.className = 'grid two';
    for (const [field, label, type] of [
      ['source', copy.citationSource, 'text'], ['edition', copy.citationEdition, 'text'],
      ['locator', copy.citationLocator, 'text'], ['consultedOn', copy.citationDate, 'date'],
    ]) {
      const wrap = document.createElement('div');
      wrap.className = 'field';
      const id = `ws-citation-${index}-${field}`;
      const labelNode = document.createElement('label');
      labelNode.htmlFor = id;
      labelNode.textContent = label;
      const input = document.createElement('input');
      input.id = id;
      input.type = type;
      input.value = citation[field] ?? '';
      input.disabled = !canEdit;
      input.addEventListener('input', () => { worksheetState.citations[index][field] = input.value; markWorksheetDirty(); });
      wrap.append(labelNode, input);
      grid.append(wrap);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary';
    remove.textContent = copy.removeCitation;
    remove.disabled = !canEdit;
    remove.addEventListener('click', () => {
      if (!current || !isPharmacist() || worksheetState?.confirmed === true) return;
      worksheetState = collectWorksheet({ keepEmptyCitations: true });
      worksheetState.citations.splice(index, 1);
      markWorksheetDirty();
      renderWorksheet(current, { preserveLocal: true });
    });
    row.append(grid, remove);
    citations.append(row);
  }

  const lists = byId('ws-lists');
  lists.replaceChildren();
  for (const [listId, itemIds] of Object.entries(WS_LISTS)) {
    const fieldset = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = copy[listId === 'documentationPresent' ? 'documentation' : listId] ?? listId;
    fieldset.append(legend);
    for (const itemId of itemIds) {
      const entry = (worksheetState.lists?.[listId] ?? []).find((item) => item.id === itemId)
        ?? { id: itemId, state: 'unverified', note: '' };
      const row = document.createElement('div');
      row.className = 'ws-item';
      const label = document.createElement('label');
      label.textContent = copy.items[itemId] ?? itemId;
      label.htmlFor = `ws-${listId}-${itemId}-state`;
      const state = document.createElement('select');
      state.id = `ws-${listId}-${itemId}-state`;
      for (const code of WS_ITEM_STATES) {
        const option = document.createElement('option');
        option.value = code;
        option.textContent = copy.itemStates[code] ?? code;
        state.append(option);
      }
      state.value = entry.state;
      state.disabled = !canEdit;
      state.addEventListener('change', () => {
        entry.state = state.value;
        markWorksheetDirty();
        refreshWorksheetMissingSelects();
      });
      const note = document.createElement('input');
      note.type = 'text';
      note.maxLength = 300;
      note.placeholder = '';
      note.value = entry.note ?? '';
      note.disabled = !canEdit;
      note.addEventListener('input', () => { entry.note = note.value; markWorksheetDirty(); });
      row.append(label, state, note);
      fieldset.append(row);
    }
    lists.append(fieldset);
  }

  const unresolved = byId('ws-unresolved');
  unresolved.replaceChildren();
  for (const question of worksheetState.unresolvedQuestions ?? []) {
    const row = document.createElement('div');
    row.className = 'ws-item';
    const body = document.createElement('span');
    body.textContent = question.text;
    const meta = document.createElement('span');
    meta.className = 'muted small';
    meta.textContent = ` · ${question.by ?? ''} ${question.at ?? ''}`.trim();
    row.append(body, meta);
    unresolved.append(row);
  }

  const dimensions = byId('ws-dimensions');
  dimensions.replaceChildren();
  const missingOptions = worksheetMissingOptions(worksheetState, copy);
  for (const dimension of WS_DIMENSIONS) {
    const entry = worksheetState.dimensions?.[dimension] ?? { state: 'unknown', reason: '' };
    const row = document.createElement('div');
    row.className = 'ws-dimension';
    const heading = document.createElement('strong');
    heading.textContent = copy.dimension[dimension] ?? dimension;
    const grid = document.createElement('div');
    grid.className = 'grid two';
    const stateWrap = document.createElement('div');
    stateWrap.className = 'field';
    const stateLabel = document.createElement('label');
    stateLabel.htmlFor = `ws-dim-${dimension}-state`;
    stateLabel.textContent = copy.dimensions;
    const state = document.createElement('select');
    state.id = `ws-dim-${dimension}-state`;
    for (const code of WS_STATES) {
      const option = document.createElement('option');
      option.value = code;
      option.textContent = copy.state[code] ?? code;
      state.append(option);
    }
    state.value = entry.state;
    state.disabled = !canEdit;
    state.addEventListener('change', () => { entry.state = state.value; markWorksheetDirty(); });
    stateWrap.append(stateLabel, state);
    const missingWrap = document.createElement('div');
    missingWrap.className = 'field';
    const missingLabel = document.createElement('label');
    missingLabel.htmlFor = `ws-dim-${dimension}-missing`;
    missingLabel.textContent = copy.linkedItem;
    const missing = document.createElement('select');
    missing.id = `ws-dim-${dimension}-missing`;
    populateMissingSelect(missing, missingOptions, entry.missingItem ?? '', copy);
    missing.disabled = !canEdit;
    missing.addEventListener('change', () => { entry.missingItem = missing.value; markWorksheetDirty(); });
    missingWrap.append(missingLabel, missing);
    const reasonWrap = document.createElement('div');
    reasonWrap.className = 'field';
    const reasonLabel = document.createElement('label');
    reasonLabel.htmlFor = `ws-dim-${dimension}-reason`;
    reasonLabel.textContent = copy.reason;
    const reason = document.createElement('input');
    reason.id = `ws-dim-${dimension}-reason`;
    reason.type = 'text';
    reason.maxLength = 500;
    reason.value = entry.reason ?? '';
    reason.disabled = !canEdit;
    reason.addEventListener('input', () => { entry.reason = reason.value; markWorksheetDirty(); });
    reasonWrap.append(reasonLabel, reason);
    grid.append(stateWrap, missingWrap, reasonWrap);
    row.append(heading, grid);
    dimensions.append(row);
  }
  if (worksheetState.confirmed) setState('ws-message', `${copy.confirmed} ${copy.noSubmission}`, 'ok');
}

function collectWorksheet({ keepEmptyCitations = false } = {}) {
  const value = {
    ...(worksheetState ?? emptyWorksheet()),
    serviceDate: byId('ws-service-date').value,
    activityCategory: byId('ws-activity').value || null,
    authorityBasis: byId('ws-authority').value,
    coverageBasis: byId('ws-coverage').value,
    basisUnknownAcknowledged: byId('ws-basis-unknown').checked,
    activityRationale: byId('ws-rationale').value,
    clarification: byId('ws-clarification').value,
  };
  value.citations = keepEmptyCitations
    ? (value.citations ?? []).map((entry) => ({ ...entry }))
    : (value.citations ?? []).filter((entry) => entry.source || entry.edition || entry.locator || entry.consultedOn);
  value.dimensions = {};
  for (const dimension of WS_DIMENSIONS) {
    value.dimensions[dimension] = {
      state: byId(`ws-dim-${dimension}-state`).value,
      reason: byId(`ws-dim-${dimension}-reason`).value,
      missingItem: byId(`ws-dim-${dimension}-missing`).value,
    };
  }
  value.lists = {};
  for (const [listId, itemIds] of Object.entries(WS_LISTS)) {
    value.lists[listId] = itemIds.map((itemId) => ({
      id: itemId,
      state: byId(`ws-${listId}-${itemId}-state`).value,
      note: (byId(`ws-${listId}-${itemId}-state`)?.closest('.ws-item')?.querySelector('input')?.value ?? ''),
    }));
  }
  return value;
}

async function saveWorksheet({ confirm = false } = {}) {
  if (!current || !isPharmacist()) return setState('ws-message', p().worksheet.role, 'error');
  const originCaseId = current.consultation.id;
  const originCaseToken = caseToken;
  const originSessionToken = sessionToken;
  const body = collectWorksheet();
  const result = await api(`/api/staff/consultations/${originCaseId}/worksheet${confirm ? '/confirm' : ''}`, {
    method: 'POST', body,
  });
  if (!isActiveCaseSession(originCaseId, originCaseToken, originSessionToken)) return;
  if (!result.ok) {
    if (result.code === 'worksheet-confirmed') {
      worksheetDirty = false;
      await refreshCase();
      return;
    }
    const messages = {
      'service-date-future': p().worksheet.serviceDateHint,
      'service-date-required': p().worksheet.serviceDate,
      'activity-required': p().worksheet.activity,
      'rationale-required': p().worksheet.rationale,
      'professionalAuthority-basis-required': p().worksheet.authorityBasis,
      'reimbursementEligibility-basis-required': p().worksheet.coverageBasis,
      'clinicalJudgment-required': `${p().worksheet.dimension.clinicalJudgment} — ${p().worksheet.state.unknown}`,
      'professionalAuthority-required': `${p().worksheet.dimension.professionalAuthority} — ${p().worksheet.state.unknown}`,
    };
    const focusTargets = {
      'rationale-required': 'ws-rationale',
      'service-date-required': 'ws-service-date',
      'service-date-future': 'ws-service-date',
      'activity-required': 'ws-activity',
      'professionalAuthority-basis-required': 'ws-authority',
      'reimbursementEligibility-basis-required': 'ws-coverage',
      'clinicalJudgment-required': 'ws-dim-clinicalJudgment-state',
      'professionalAuthority-required': 'ws-dim-professionalAuthority-state',
    };
    const field = focusTargets[result.code] ?? null;
    setState('ws-message', messages[result.code] ?? (confirm ? p().worksheet.confirmFailed : p().worksheet.saveFailed), 'error');
    if (field) byId(field)?.focus();
    return;
  }
  worksheetDirty = false;
  worksheetState = result.pl67 ?? worksheetState;
  setState('ws-message', confirm ? `${p().worksheet.confirmed} ${p().worksheet.noSubmission}` : p().worksheet.saved, 'ok');
  await refreshCase();
}

async function saveClarification() {
  if (!current) return;
  const originCaseId = current.consultation.id;
  const originCaseToken = caseToken;
  const originSessionToken = sessionToken;
  const result = await api(`/api/staff/consultations/${originCaseId}/worksheet`, {
    method: 'POST', body: { clarification: byId('ws-clarification').value },
  });
  if (!isActiveCaseSession(originCaseId, originCaseToken, originSessionToken)) return;
  if (!result.ok) {
    if (result.code === 'worksheet-confirmed') {
      worksheetDirty = false;
      await refreshCase();
      return;
    }
    return setState('ws-message', writeFailed(result, p().worksheet.saveFailed), 'error');
  }
  worksheetDirty = false;
  setState('ws-message', p().worksheet.saved, 'ok');
  await refreshCase();
}

function addCitation() {
  if (!current || !isPharmacist() || worksheetState?.confirmed === true) return;
  worksheetState = collectWorksheet({ keepEmptyCitations: true });
  worksheetState.citations = [...(worksheetState.citations ?? []), { source: '', edition: '', locator: '', consultedOn: '' }];
  markWorksheetDirty();
  renderWorksheet(current, { preserveLocal: true });
}

function addUnresolvedQuestion() {
  if (!current || !isPharmacist() || worksheetState?.confirmed === true) return;
  const input = byId('ws-question');
  const body = input.value.trim();
  if (!body) return setState('ws-message', p().worksheet.questionRequired, 'error');
  worksheetState = collectWorksheet({ keepEmptyCitations: true });
  worksheetState.unresolvedQuestions = [...(worksheetState.unresolvedQuestions ?? []),
    { id: crypto.randomUUID(), text: body, by: session?.username ?? '', at: new Date().toISOString() }];
  input.value = '';
  markWorksheetDirty();
  renderWorksheet(current, { preserveLocal: true });
}

function renderProgressSteps(payload) {
  const host = byId('workflow-progress-list');
  if (!host || !payload?.consultation) return;
  const steps = payload.progressSteps ?? [];
  const stepCopy = x().progress;
  host.replaceChildren();
  const firstPendingIdx = steps.findIndex((entry) => !entry.done);
  steps.forEach((step, idx) => {
    const item = document.createElement('li');
    item.className = 'workflow-step';
    item.dataset.stepId = step.id;
    const state = step.done ? 'done' : (idx === firstPendingIdx ? 'current' : 'pending');
    item.dataset.state = state;
    const dot = document.createElement('span');
    dot.className = 'workflow-step-dot';
    dot.textContent = step.done ? '✓' : String(idx + 1);
    const labelWrap = document.createElement('div');
    labelWrap.className = 'workflow-step-label';
    labelWrap.textContent = stepCopy.steps[step.id] ?? step.id;
    const sub = document.createElement('span');
    sub.className = 'workflow-step-sub';
    sub.textContent = step.done ? stepCopy.done : (state === 'current' ? stepCopy.current : stepCopy.pending);
    labelWrap.append(sub);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'secondary';
    toggle.textContent = step.done ? stepCopy.markPending : stepCopy.markDone;
    toggle.addEventListener('click', () => {
      void toggleProgressStep(payload.consultation.id, step.id, !step.done);
    });
    item.append(dot, labelWrap, toggle);
    host.append(item);
  });
}

async function toggleProgressStep(consultationId, step, done) {
  const result = await api(`/api/staff/consultations/${consultationId}/progress`, {
    method: 'POST', body: { step, done },
  });
  if (!result.ok) {
    return setState('progress-message', writeFailed(result, c().staff.sessionExpired), 'error');
  }
  setState('progress-message', '', '');
  if (current?.consultation?.id === consultationId) {
    current.progressSteps = result.progressSteps;
    renderProgressSteps(current);
  }
  void loadQueue();
}

function renderCaseExtras(payload) {
  renderProgressSteps(payload);
  renderOverview(payload);
  renderWorksheet(payload);
  show('worksheet-panel', true);
  caseFollowUps = payload.followUps ?? [];
  invitations = payload.invitations ?? [];
  renderCaseFollowUps();
  renderAssist(payload);
  // Labs
  const labs = byId('labs-list');
  labs.replaceChildren();
  for (const lab of payload.labs ?? []) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    const value = lab.availability === 'available'
      ? `${lab.value ?? ''} ${lab.unit ?? ''}`.trim()
      : c().labs[lab.availability] ?? lab.availability;
    label.textContent = `${lab.analyte}: ${value}${lab.collectedOn ? ` · ${lab.collectedOn}` : ''} · ${c().labs[lab.source] ?? lab.source}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary';
    remove.textContent = c().labs.remove;
    remove.addEventListener('click', () => {
      if (window.confirm(c().labs.confirm)) void removeLab(lab.id);
    });
    row.append(label, remove);
    labs.append(row);
  }
  show('labs-empty', (payload.labs ?? []).length === 0);
  renderLabPanel(payload);
  show('labs-panel', true);
  // Review
  show('review-panel', true);
  const review = payload.currentReview;
  text('review-current', review
    ? `${c().pharmacistReview.current}: ${review.reviewer} · ${review.createdAt}`
    : c().pharmacistReview.none);
  const history = byId('review-list');
  history.replaceChildren();
  for (const entry of payload.reviews ?? []) {
    const row = document.createElement('li');
    row.textContent = `${entry.createdAt} · ${entry.reviewer}${entry.supersededAt ? ` · ${c().pharmacistReview.invalidated}` : ''}`;
    history.append(row);
  }
  // Imported logins have no clinical role: a truthful unavailable state, not a button that can only fail.
  // A staff-created case with no patient submission has no verifiable evidence either (Wave 1 rule),
  // so the guidance says exactly that instead of offering an attestation that must be refused.
  const canAttest = sessionRole === 'pharmacist';
  const hasEvidence = Boolean(payload.submittedAnswers);
  byId('review-attest').disabled = !canAttest || !hasEvidence || Boolean(review);
  text('review-role-note', canAttest ? '' : c().pharmacistReview.role);
  text('review-guidance', hasEvidence ? '' : d().reviewGuidance);
  // The QR form is available for both case kinds while the case is still editable.
  show('invitation-panel', ['draft', 'interviewing'].includes(payload.consultation.status));
  show('case-qr', ['draft', 'interviewing'].includes(payload.consultation.status));
  const pending = (payload.invitations ?? []).find((entry) => !entry.redeemedAt && !entry.revokedAt);
  text('invitation-state', pending
    ? `${c().invitation.expires}: ${pending.expiresAt}`
    : (payload.invitations?.length ? c().invitation.redeemed : c().invitation.none));
  if (!pending) {
    show('invitation-output', false);
    lastQr = null;
  }
}

// Care responsibility: explicit assignment, recorded contact attempts and the closure kind. A button
// that the current role cannot use is disabled with the reason, and the server refuses it anyway.
function contactLabel(outcome) {
  const copy = c().staff.care;
  return ({ reached: copy.reached, 'no-answer': copy.noAnswer, voicemail: copy.voicemail, 'wrong-number': copy.wrongNumber })[outcome]
    ?? outcome;
}

function renderCare(payload) {
  const consultation = payload.consultation;
  const open = ['submitted', 'booked', 'completed'].includes(consultation.status);
  show('care-panel', open);
  if (!open) return;
  const assigned = consultation.assignedTo;
  text('care-assigned', assigned
    ? `${c().staff.care.assigned}: ${assigned}`
    : c().staff.care.unassigned);
  const mine = assigned && assigned === session?.username;
  const assign = byId('assign-me');
  if (assign) {
    assign.textContent = mine ? c().staff.care.assignedToMe : c().staff.care.assign;
    assign.disabled = Boolean(mine) || !['submitted', 'booked'].includes(consultation.status);
  }
  const attempts = consultation.contactAttempts ?? [];
  const last = attempts.length ? attempts[attempts.length - 1] : null;
  text('care-contact-count', `${c().staff.care.attempts}: ${attempts.length}${last ? ` · ${contactLabel(last.outcome)}` : ''}`);
  for (const button of document.querySelectorAll('[data-contact]')) {
    button.disabled = !isPharmacist() || !['submitted', 'booked', 'completed'].includes(consultation.status);
  }
  text('care-note', isPharmacist() ? '' : c().staff.care.role);
}

async function assignToMe() {
  if (!current || !isPharmacist()) return;
  const id = current.consultation.id;
  const result = await api(`/api/staff/consultations/${id}/assign`, { method: 'POST', body: {} });
  if (!current || current.consultation.id !== id) return;
  if (!result.ok) return setState('care-message', writeFailed(result, c().staff.care.role), 'error');
  setState('care-message', c().staff.care.assignedMessage, 'ok');
  await refreshCase();
}

async function recordContact(outcome) {
  if (!current || !isPharmacist()) return;
  const id = current.consultation.id;
  const result = await api(`/api/staff/consultations/${id}/contact-attempt`, {
    method: 'POST', body: { outcome },
  });
  if (!current || current.consultation.id !== id) return;
  if (!result.ok) return setState('care-message', writeFailed(result, c().staff.care.role), 'error');
  setState('care-message', c().staff.care.contactRecorded, 'ok');
  await refreshCase();
}

const normalizeAnalyte = (value) => String(value ?? '')
  .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

function panelLabRow(panelLab, labs) {
  const keys = [panelLab.id, panelLab.label?.fr, panelLab.label?.en].map(normalizeAnalyte);
  return (labs ?? []).find((row) => keys.includes(normalizeAnalyte(row.analyte))) ?? null;
}

// The eight pharmacy panels travel in the definition, so the workspace never keeps a second copy of
// the analyte inventory that could drift from the server's.
function renderLabPanel(payload) {
  const chips = byId('lab-panels');
  const body = byId('lab-panel-body');
  if (!chips || !body) return;
  const panels = DEFINITION.labPanels ?? [];
  chips.replaceChildren();
  for (const panel of panels) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = panel.label?.[lang] ?? panel.id;
    chip.setAttribute('aria-pressed', String(activeLabPanel === panel.id));
    chip.addEventListener('click', () => { activeLabPanel = panel.id; renderLabPanel(payload); });
    chips.append(chip);
  }
  const panel = panels.find((entry) => entry.id === activeLabPanel) ?? panels[0];
  body.replaceChildren();
  if (!panel) return;
  const needle = normalizeAnalyte(byId('lab-search')?.value ?? labSearchTerm);
  for (const panelLab of panel.labs) {
    const label = panelLab.label?.[lang] ?? panelLab.id;
    if (needle && !normalizeAnalyte(`${label} ${panelLab.id}`).includes(needle)) continue;
    const stored = panelLabRow(panelLab, payload?.labs);
    const row = document.createElement('tr');
    const cell = (content) => {
      const td = document.createElement('td');
      if (typeof content === 'string') td.textContent = content;
      else td.append(content);
      return td;
    };
    row.append(cell(label));
    row.append(cell(stored?.availability === 'available' ? String(stored.value ?? '') : d().labs.none));
    row.append(cell(stored?.unit ?? panelLab.unit ?? ''));
    row.append(cell(stored?.referenceRange ?? (panelLab.low !== null || panelLab.high !== null
      ? `${panelLab.low ?? ''}–${panelLab.high ?? ''}` : '')));
    row.append(cell(stored ? (c().labs[stored.availability] ?? stored.availability) : d().labs.notChecked));
    const actions = document.createElement('span');
    actions.className = 'row';
    if (stored) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'secondary small';
      remove.textContent = d().labs.remove;
      remove.addEventListener('click', () => { void removeLab(stored.id); });
      actions.append(remove);
    } else {
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'secondary small';
      add.textContent = d().labs.add;
      add.addEventListener('click', () => {
        byId('lab-analyte').value = panelLab.label?.fr ?? panelLab.id;
        byId('lab-unit').value = panelLab.unit ?? '';
        byId('lab-range').value = panelLab.low !== null || panelLab.high !== null
          ? `${panelLab.low ?? ''}–${panelLab.high ?? ''}` : '';
        byId('lab-date').value = selectedDate || todayValue();
        byId('lab-value').focus();
      });
      actions.append(add);
    }
    row.append(cell(actions));
    body.append(row);
  }
}

async function addLab() {  if (!current) return;
  const body = {
    analyte: byId('lab-analyte').value,
    value: byId('lab-value').value,
    unit: byId('lab-unit').value,
    collectedOn: byId('lab-date').value,
    referenceRange: byId('lab-range').value,
    availability: byId('lab-availability').value,
    source: byId('lab-source').value,
  };
  const result = await api(`/api/staff/consultations/${current.consultation.id}/labs`, { method: 'POST', body });
  if (!result.ok) return setState('lab-message', writeFailed(result, c().labs.empty), 'error');
  setState('lab-message', '');
  byId('lab-analyte').value = '';
  byId('lab-value').value = '';
  byId('lab-unit').value = '';
  byId('lab-date').value = '';
  byId('lab-range').value = '';
  await refreshCase();
}

async function removeLab(id) {
  if (!current) return;
  const result = await api(`/api/staff/consultations/${current.consultation.id}/labs/${id}/remove`, { method: 'POST', body: {} });
  if (!result.ok) return setState('lab-message', writeFailed(result, c().staff.sessionExpired), 'error');
  await refreshCase();
}

async function attestReview() {
  if (!current) return;
  const result = await api(`/api/staff/consultations/${current.consultation.id}/review`, { method: 'POST', body: {} });
  if (!result.ok) {
    const message = result.code === 'role-unverified' ? c().pharmacistReview.role
      : result.code === 'review-evidence-missing' ? c().pharmacistReview.evidence
        : writeFailed(result, c().staff.sessionExpired);
    return setState('review-message', message, 'error');
  }
  setState('review-message', '');
  await refreshCase();
}

async function createNewRxCase() {
  const result = await api('/api/staff/cases', { method: 'POST', body: { locale: lang } });
  if (!result.ok) return setState('queue-message', writeFailed(result, c().staff.sessionExpired), 'error');
  await loadQueue();
  await openCase(result.consultation.id);
}

function showInvitation(result) {
  lastQr = result;
  show('invitation-output', true);
  byId('invitation-qr').src = result.qrSvg;
  text('invitation-link', result.url);
  text('invitation-state', `${c().invitation.expires}: ${result.expiresAt}`);
}

// One click from any tab: create the counter case, issue its expiring case-bound QR and show it.
// Nobody should have to hunt through a dossier while a patient waits at the counter.
async function quickCounterQr() {
  setState('queue-message', '');
  const created = await api('/api/staff/cases', { method: 'POST', body: { locale: lang } });
  if (!created.ok) return setState('queue-message', writeFailed(created, c().staff.sessionExpired), 'error');
  const result = await api(`/api/staff/consultations/${created.consultation.id}/invitations`, { method: 'POST', body: {} });
  await loadQueue();
  await openCase(created.consultation.id);
  if (!result.ok) return setState('invitation-message', writeFailed(result, c().staff.sessionExpired), 'error');
  showInvitation(result);
  const output = byId('invitation-output');
  output?.scrollIntoView?.({ block: 'center' });
  output?.focus?.();
}

async function createInvitation() {
  if (!current) return;
  const result = await api(`/api/staff/consultations/${current.consultation.id}/invitations`, { method: 'POST', body: {} });
  if (!result.ok) return setState('invitation-message', writeFailed(result, c().staff.sessionExpired), 'error');
  setState('invitation-message', '');
  showInvitation(result);
}

async function revokeInvitation() {
  if (!current) return;
  const result = await api(`/api/staff/consultations/${current.consultation.id}/invitations/revoke`, { method: 'POST', body: {} });
  if (!result.ok) return setState('invitation-message', writeFailed(result, c().staff.sessionExpired), 'error');
  lastQr = null;
  show('invitation-output', false);
  await refreshCase();
}

// A clean patient-facing sheet: the QR, its readable link and the expiry. No dossier, no history,
// no other patient and no staff navigation.
function showPatientSheet() {
  if (!lastQr) return;
  const win = window.open('', '_blank');
  if (!win?.document) return;
  const doc = win.document;
  doc.documentElement.lang = String(lang || 'fr');
  const head = doc.head ?? doc.createElement('head');
  const metaCharset = doc.createElement('meta');
  metaCharset.setAttribute('charset', 'utf-8');
  const metaViewport = doc.createElement('meta');
  metaViewport.name = 'viewport';
  metaViewport.content = 'width=device-width, initial-scale=1';
  const titleEl = doc.createElement('title');
  titleEl.textContent = c().invitation.title;
  const linkEl = doc.createElement('link');
  linkEl.rel = 'stylesheet';
  linkEl.href = '/consultation/assets/consultation.css?v=20261117s1';
  head.replaceChildren(metaCharset, metaViewport, titleEl, linkEl);

  const body = doc.body ?? doc.createElement('body');
  body.className = 'print-page';
  const h1 = doc.createElement('h1');
  h1.textContent = session?.pharmacyName || c().staff.title;
  const scanP = doc.createElement('p');
  scanP.textContent = c().invitation.scan;
  const img = doc.createElement('img');
  if (typeof lastQr.qrSvg === 'string' && /^data:image\/svg\+xml[;,]/i.test(lastQr.qrSvg)) {
    img.src = lastQr.qrSvg;
  }
  img.alt = c().invitation.alt;
  img.width = 320;
  img.height = 320;
  const urlP = doc.createElement('p');
  urlP.className = 'fine';
  urlP.textContent = lastQr.url;
  const expP = doc.createElement('p');
  expP.className = 'fine';
  expP.textContent = `${c().invitation.expires}: ${lastQr.expiresAt}`;
  body.replaceChildren(h1, scanP, img, urlP, expP);
  win.focus();
  win.print?.();
}

function addFollowUp() {
  if (!current) return;
  const body = {
    dueOn: byId('followup-due').value || undefined,
    priority: Number(byId('followup-priority').value),
    note: byId('followup-note').value || undefined,
  };
  api(`/api/staff/consultations/${current.consultation.id}/follow-ups`, { method: 'POST', body })
    .then(async (result) => {
      if (!result.ok) return setState('followup-message', writeFailed(result, c().staff.sessionExpired), 'error');
      setState('followup-message', '');
      byId('followup-note').value = '';
      await refreshCase();
      await loadQueue();
    });
}

function notifyMessage() {
  if (!notifySupported()) return c().calendar.notifyUnsupported;
  if (!notifyEnabled) return c().calendar.notifyOff;
  if (Notification.permission === 'granted') return `${c().calendar.notifyGranted} ${c().calendar.notifyOpenOnly}`;
  if (Notification.permission === 'denied') return `${c().calendar.notifyDenied} ${c().calendar.notifyOpenOnly}`;
  return c().calendar.notifyOpenOnly;
}

function maybeNotify(count) {
  // The disabled preference is respected even when the browser permission is still granted.
  if (!notificationsActive()) return;
  try {
    new Notification(c().calendar.title, { body: `${c().calendar.notifyNew} (${count})`, tag: 'consultation-staff' });
  } catch {
    // The in-app badge stays the source of truth.
  }
}

async function toggleNotifications() {
  if (!notifySupported()) {
    notifyEnabled = false;
    storage.set('consultation:staff-notify', 'off');
    return applyLanguage();
  }
  if (notificationsActive()) {
    notifyEnabled = false;
    storage.set('consultation:staff-notify', 'off');
    return applyLanguage();
  }
  // Permission is requested only from this explicit gesture.
  try { await Notification.requestPermission(); } catch { /* treated as denied */ }
  notifyEnabled = Notification.permission === 'granted';
  storage.set('consultation:staff-notify', notifyEnabled ? 'on' : 'off');
  applyLanguage();
}

function setupNotifications() {
  notifyEnabled = storage.get('consultation:staff-notify') === 'on';
  if (notifyEnabled && notifySupported() && Notification.permission !== 'granted') {
    // A stored preference without a current permission is not an active channel.
    notifyEnabled = false;
    storage.set('consultation:staff-notify', 'off');
  }
}

function defaultBlockStart() {
  const next = Math.ceil((Date.now() + 3_600_000) / 1_800_000) * 1_800_000;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TORONTO, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(next)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function renderDaySummary() {
  const day = selectedDate || todayValue();
  const { open, slots } = generateAvailableSlots(day);
  const booked = blocks.filter((block) => block.state === 'booked').length;
  const msg = !open
    ? `${x().openingHours.closedDayNotice} · ${booked} ${c().calendar.booked}`
    : `${slots.length} ${c().calendar.windows} · ${booked} ${c().calendar.booked}`;
  text('day-summary', msg);
}

function renderBookingOptions() {
  const panel = byId('booking-panel');
  const list = byId('booking-blocks');
  if (!panel || !list) return;
  const consultation = current?.consultation;
  const day = selectedDate || todayValue();
  const { slots } = generateAvailableSlots(day);
  const canBookOrMove = Boolean(consultation) && ['submitted', 'booked'].includes(consultation.status) && slots.length > 0;
  show('booking-panel', canBookOrMove);
  list.replaceChildren();
  if (!canBookOrMove) return;
  text('booking-note', `${torontoLongDay(day)} · ${x().openingHours.note}`);
  for (const slot of slots) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.className = 'slot-window';
    label.textContent = timeLabel(slot);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = consultation.status === 'booked' ? c().calendar.moveHere : c().followUp.book;
    button.addEventListener('click', () => {
      void (consultation.status === 'booked' ? moveBooking(slot) : bookConsultation(slot));
    });
    const actions = document.createElement('span');
    actions.className = 'row';
    actions.append(button);
    row.append(label, actions);
    list.append(row);
  }
}

async function bookConsultation(slot) {
  if (!current) return;
  const result = await api(`/api/staff/consultations/${current.consultation.id}/book`, {
    method: 'POST', body: { startsAt: slot.startsAt },
  });
  if (!result.ok) {
    const err = ['slot-taken', 'block-unavailable'].includes(result.code) ? c().calendar.taken : c().calendar.loadError;
    return setState('booking-message', err, 'error');
  }
  setState('booking-message', c().calendar.created, 'ok');
  await Promise.all([loadBlocks(), loadQueue(), loadMonth(), refreshCase()]);
}

function renderBlocks() {
  const list = byId('block-list');
  if (list) list.replaceChildren();
  show('block-empty', false);
  renderDaySummary();
  renderBookingOptions();
}

async function loadBlocks() {
  const bounds = dayBounds(selectedDate);
  if (!bounds) return;
  const result = await api(`/api/calendar/staff/blocks?from=${bounds.from}&to=${bounds.to}`);
  if (!result.ok) {
    if (result.code === 'unauthenticated') return leaveWorkspace();
    setSync('offline');
    return setState('calendar-message', calendarError(result.code), 'error');
  }
  blocks = result.blocks ?? [];
  renderBlocks();
  renderSchedule();
  populateTimeSelect('quick-time', selectedDate || todayValue(), selectedSlotStartsAt);
}

async function createBlocks() {
  const value = byId('block-start').value;
  const count = Number(byId('block-count').value || 1);
  if (!value) return setState('calendar-message', c().calendar.slotInvalid, 'error');
  const result = await api('/api/calendar/staff/blocks', {
    method: 'POST', body: { startsAt: torontoEpoch(value), count },
  });
  if (!result.ok) return setState('calendar-message', calendarError(result.code), 'error');
  setState('calendar-message', c().calendar.created, 'ok');
  if (result.blocks?.length) {
    selectedDate = dateValue(result.blocks[0].startsAt);
    byId('staff-date').value = selectedDate;
  }
  await Promise.all([loadBlocks(), loadMonth()]);
}

async function cancelBlock(block) {
  const result = await api(`/api/calendar/staff/blocks/${block.id}/cancel`, { method: 'POST', body: {} });
  if (!result.ok) return setState('calendar-message', calendarError(result.code), 'error');
  setState('calendar-message', c().calendar.cancelledBlock, 'ok');
  await Promise.all([loadBlocks(), loadQueue(), loadWaiting(), loadBadge()]);
  await refreshCase();
}

async function moveBooking(slot) {
  if (!current) return;
  const result = await api(`/api/calendar/staff/consultations/${current.consultation.id}/move`, {
    method: 'POST', body: slot.startsAt ? { startsAt: slot.startsAt } : { blockId: slot.id },
  });
  if (!result.ok) {
    const err = calendarError(result.code);
    setState('booking-message', err, 'error');
    return setState('calendar-message', err, 'error');
  }
  setState('booking-message', c().calendar.moved, 'ok');
  setState('calendar-message', c().calendar.moved, 'ok');
  await Promise.all([loadBlocks(), loadQueue(), loadWaiting(), loadMonth(), refreshCase()]);
}

function showDay(offsetDays) {
  const base = selectedDate || todayValue();
  const [year, month, day] = base.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + offsetDays, 12));
  selectedDate = dateValue(next.getTime());
  byId('staff-date').value = selectedDate;
  void loadBlocks();
}

async function openCase(id) {
  const token = ++caseToken;
  clearPreviewState();
  const result = await api(`/api/staff/consultations/${id}`);
  // Two quick clicks must open the case the pharmacist chose last.
  if (token !== caseToken) return;
  if (!result.ok) {
    if (result.code === 'unauthenticated') return leaveWorkspace();
    return setState('queue-message', c().staff.consultNotFound, 'error');
  }
  current = result;
  document.body.classList.add('case-open');
  setView('dossier');
  show('assist-panel', false);
  renderCase(result);
  void loadPatientContext(result.consultation.id);
  void loadPreview();
  byId('case-title').focus();
  void markRead(id);
}

function answerLabel(id, value) {
  if (value === undefined || value === null || value === '') return '—';
  const options = c().enum?.[id] ?? c().newRxEnum;
  if (options && typeof value === 'string' && options[value]) return options[value];
  return String(value);
}

function caseQuestions(consultation) {
  return consultation.kind === 'new-rx' ? (DEFINITION.newRx?.questions ?? []) : DEFINITION.questions;
}

function questionText(id) {
  return c().questions?.[id]?.q ?? c().newRxQuestions?.[id] ?? id;
}

function bindCaseDrafts(consultationId, followUp) {
  const panel = byId('complete-panel');
  const previous = panel.dataset.id;
  // A poll, a language switch or a refresh of the SAME case keeps the unsent text. A different case
  // gets its own draft, so text typed for one patient can never be submitted to another.
  if (previous === consultationId) return;
  if (previous) {
    caseDrafts.set(previous, {
      note: byId('note-body').value, complete: byId('complete-note').value,
    });
  }
  const saved = caseDrafts.get(consultationId);
  byId('note-body').value = saved?.note ?? '';
  byId('complete-note').value = saved?.complete ?? '';
  byId('follow-up').checked = Boolean(followUp);
  setState('note-message', '');
  setState('complete-message', '');
  panel.dataset.id = consultationId;
}

function hasAnswer(value) {
  return value !== undefined && value !== null && value !== '';
}

// Free-text answers typed in another language are shown as typed. Nothing is machine-translated: the
// pharmacist sees a language badge and can copy the exact text into their own tool if needed.
function renderPatientLanguage(consultation) {
  const node = byId('patient-language');
  if (!node) return;
  if (!consultation.locale || consultation.locale === lang) {
    node.hidden = true;
    node.replaceChildren();
    return;
  }
  let languageName = consultation.locale;
  try {
    languageName = new Intl.DisplayNames([lang], { type: 'language' }).of(consultation.locale) ?? consultation.locale;
  } catch { /* keep the raw locale tag */ }
  const label = document.createElement('span');
  label.textContent = d().dossier.patientLanguage.replace('{lang}', `${languageName} (${consultation.locale})`);
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'secondary';
  copy.textContent = d().dossier.copyAnswers;
  copy.addEventListener('click', () => { void copyDisplayedAnswers(); });
  node.replaceChildren(label, copy);
  node.hidden = false;
}

function displayedAnswersText() {
  if (!current) return '';
  const lines = [];
  for (const id of Object.keys(DEFINITION.privateFields)) {
    const value = current.consultation.privateAnswers?.[id];
    if (!hasAnswer(value)) continue;
    lines.push(`${c().fields[id]}: ${answerLabel(id, value)}`);
  }
  for (const question of caseQuestions(current.consultation)) {
    const value = current.consultation.publicAnswers?.[question.id];
    if (!hasAnswer(value)) continue;
    lines.push(`${questionText(question.id)}: ${answerLabel(question.id, value)}`);
  }
  return lines.join('\n');
}

async function copyDisplayedAnswers() {
  if (!current) return;
  const originCaseId = current.consultation.id;
  const originCaseToken = caseToken;
  const originSessionToken = sessionToken;
  const value = displayedAnswersText();
  if (!value) return setState('case-message', d().dossier.noAnswer, 'error');
  try {
    await navigator.clipboard.writeText(value);
    if (!isActiveCaseSession(originCaseId, originCaseToken, originSessionToken)) return;
    setState('case-message', d().dossier.copyAnswersDone, 'ok');
  } catch {
    if (!isActiveCaseSession(originCaseId, originCaseToken, originSessionToken)) return;
    setState('case-message', d().dossier.copyAnswersFailed, 'error');
  }
}

function renderCase(payload) {
  const consultation = payload.consultation;
  if (previewState && (
    previewState.caseId !== consultation.id
    || previewState.caseToken !== caseToken
    || previewState.sessionToken !== sessionToken
  )) {
    clearPreviewState();
  }
  text('case-title', `${c().staff.case} ${consultation.id.slice(0, 8)} — ${statusLabel(consultation.status)}`);
  text('dossier-subtitle', [
    payload.consultation.privateAnswers?.fullName
      ?? [payload.consultation.privateAnswers?.firstName, payload.consultation.privateAnswers?.lastName].filter(Boolean).join(' '),
    payload.consultation.privateAnswers?.phone,
    channelLabel(consultation.channel),
    urgencyLabel(consultation.urgency, consultation.status),
    payload.booking ? torontoTimeRange(payload.booking.startsAt, payload.booking.endsAt) : '',
  ].filter(Boolean).join(' · '));
  if (byId('case-urgency')) byId('case-urgency').value = consultation.urgency ?? 'non-urgent';
  setState('case-message', '');
  renderSession(payload);
  renderDocuments(payload);
  renderVitals(payload);
  renderClinical(payload);
  renderPatientHistory();
  text('booking-title', c().calendar.bookingTitle);
  text('booking-note', c().calendar.bookingNone);
  text('case-booking', payload.booking
    ? `${c().calendar.bookingWindow}: ${windowLabel(payload.booking)}`
    : c().calendar.bookingNone);
  renderBlocks();
  const privateLayer = byId('private-layer');
  privateLayer.replaceChildren();
  // Only answered fields are listed. `0` and `false` are real answers and stay; an empty string, null
  // or undefined is a skipped question and must not read as if the patient had supplied it.
  for (const id of Object.keys(DEFINITION.privateFields)) {
    const value = consultation.privateAnswers?.[id];
    if (!hasAnswer(value)) continue;
    const dt = document.createElement('dt');
    dt.textContent = c().fields[id];
    const dd = document.createElement('dd');
    dd.textContent = answerLabel(id, value);
    privateLayer.append(dt, dd);
  }
  const layer = byId('consult-layer');
  layer.replaceChildren();
  for (const question of caseQuestions(consultation)) {
    const value = consultation.publicAnswers?.[question.id];
    if (!hasAnswer(value)) continue;
    const dt = document.createElement('dt');
    dt.textContent = questionText(question.id);
    const dd = document.createElement('dd');
    dd.textContent = answerLabel(question.id, value);
    layer.append(dt, dd);
  }
  renderPatientLanguage(consultation);
  const summary = byId('summary-body');
  summary.replaceChildren();
  if (consultation.summary) {
    if (consultation.summary.redFlags?.length) {
      const box = document.createElement('div');
      box.className = 'red-flags';
      const heading = document.createElement('h4');
      heading.textContent = c().staff.redFlags;
      const ul = document.createElement('ul');
      for (const flag of consultation.summary.redFlags) {
        const li = document.createElement('li');
        // Stored codes only; the label is rendered in the consultation locale.
        li.textContent = (CATALOG[consultation.locale] ?? CATALOG.fr).redFlagLabels[flag] ?? flag;
        ul.append(li);
      }
      box.append(heading, ul);
      summary.append(box);
    }
    const dl = document.createElement('dl');
    dl.className = 'summary-list';
    const add = (label, value) => {
      if (!value) return;
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = Array.isArray(value) ? value.join(' · ') : String(value);
      dl.append(dt, dd);
    };
    add(c().questions.reason.q, consultation.summary.reason);
    add(c().staff.case, consultation.summary.timeline);
    add(c().staff.consultLayer, consultation.summary.relevantHistory);
    add(c().questions.tried.q, consultation.summary.productsTried);
    add(c().questions.preferences.q, consultation.summary.preferences);
    add(c().questions.support.q, consultation.summary.socialContext);
    summary.append(dl);
    if (consultation.summary.missing?.length) {
      // Collapsed by default: the pharmacist sees the answered material first, and the list of what is
      // still to ask is one click away rather than a wall of empty-sounding items.
      const details = document.createElement('details');
      details.className = 'missing-details';
      const summaryLabel = document.createElement('summary');
      summaryLabel.textContent = `${c().staff.missing} (${consultation.summary.missing.length})`;
      const ul = document.createElement('ul');
      for (const id of consultation.summary.missing) {
        const li = document.createElement('li');
        li.textContent = c().questions[id]?.q ?? id;
        ul.append(li);
      }
      details.append(summaryLabel, ul);
      summary.append(details);
    }
  } else {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = c().staff.none;
    summary.append(p);
  }
  const transcript = byId('transcript');
  transcript.replaceChildren();
  for (const entry of payload.messages ?? []) {
    const item = document.createElement('li');
    item.className = entry.role === 'assistant' ? 'assistant' : 'patient';
    item.textContent = entry.content;
    transcript.append(item);
  }
  show('transcript-empty', !(payload.messages ?? []).length);
  renderNotes(payload.notes ?? []);
  bindCaseDrafts(consultation.id, consultation.followUp);
  show('complete-panel', consultation.status === 'submitted' || consultation.status === 'booked');
  // A technician may prepare the case but cannot close it; the button says why instead of failing.
  if (byId('complete-button')) byId('complete-button').disabled = !isPharmacist();
  if (!isPharmacist()) setState('complete-message', c().staff.care.role, 'error');
  renderCaseExtras(payload);
  renderCare(payload);
}

function renderNotes(notes) {
  const list = byId('notes');
  list.replaceChildren();
  for (const note of notes) {
    const row = document.createElement('li');
    const body = document.createElement('span');
    body.textContent = `${submittedLabel(note.createdAt)} — ${note.staffUser}: ${note.body}`;
    row.append(body);
    list.append(row);
  }
  show('notes-panel', true);
}

// ---- local staff accounts: reset issuance, disable/enable ----
let accountRows = [];

function renderAccounts() {
  const list = byId('accounts-list');
  if (!list) return;
  list.replaceChildren();
  if (sessionRole !== 'pharmacist') {
    show('staff-accounts-section', false);
    show('audit-section', false);
    show('clinical-audit-section', false);
    show('retention-section', false);
    return;
  }
  show('staff-accounts-section', true);
  show('audit-section', true);
  show('clinical-audit-section', true);
  show('retention-section', true);
  if (!accountRows.length) {
    const item = document.createElement('li');
    item.textContent = c().staff.accounts.none;
    list.append(item);
    return;
  }
  for (const account of accountRows) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${account.username}${account.disabled ? ` · ${c().staff.accounts.disabled}` : ''}`;
    item.append(label);
    // Role succession is an explicit pharmacist decision; the last enabled pharmacist cannot be
    // demoted (the server refuses it too).
    const role = document.createElement('select');
    role.setAttribute('aria-label', `${c().staff.accounts.role} ${account.username}`);
    for (const [value, name] of [['technician', c().staff.accounts.technician], ['pharmacist', c().staff.accounts.pharmacist]]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = name;
      role.append(option);
    }
    role.value = account.role === 'pharmacist' ? 'pharmacist' : 'technician';
    role.disabled = Boolean(account.disabled);
    role.addEventListener('change', () => { void changeRole(account.username, role.value); });
    item.append(' ', role);
    if (!account.disabled) {
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'secondary';
      reset.textContent = c().staff.accounts.reset;
      reset.addEventListener('click', () => { void issueReset(account.username); });
      item.append(' ', reset);
    }
    if (account.username !== session?.username) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'link';
      toggle.textContent = account.disabled ? c().staff.accounts.enable : c().staff.accounts.disable;
      toggle.addEventListener('click', () => { void toggleAccount(account.username, !account.disabled); });
      item.append(' ', toggle);
    }
    list.append(item);
  }
}

async function loadAccounts() {
  const result = await api('/api/staff/accounts');
  if (!result.ok) {
    // A roleless account cannot administer other accounts; keep the section out of its settings
    // even when the request is refused rather than returning an empty list.
    accountRows = [];
    renderAccounts();
    return;
  }
  accountRows = Array.isArray(result.accounts) ? result.accounts : [];
  renderAccounts();
}

async function issueReset(username) {
  setState('accounts-message', '');
  show('accounts-code', false);
  const result = await api('/api/staff/password-resets', { method: 'POST', body: { username } });
  if (!result.ok) return setState('accounts-message', c().staff.accounts.refused, 'error');
  // The code is displayed once, for the administrator to hand over locally. It is not emailed, not
  // stored in the browser and not present in any URL.
  byId('accounts-code').textContent = `${c().staff.accounts.resetIssued} ${username}: ${result.token} · ${result.expiresAt}`;
  show('accounts-code', true);
  setState('accounts-message', c().staff.accounts.resetIssued, 'ok');
}

async function toggleAccount(username, disabled) {
  const result = await api(`/api/staff/accounts/${encodeURIComponent(username)}`, {
    method: 'POST', body: { disabled },
  });
  if (!result.ok) {
    return setState('accounts-message', result.code === 'last-pharmacist-required'
      ? c().staff.accounts.lastPharmacist : c().staff.accounts.refused, 'error');
  }
  setState('accounts-message', '');
  await loadAccounts();
}

async function changeRole(username, role) {
  const result = await api(`/api/staff/accounts/${encodeURIComponent(username)}/role`, {
    method: 'POST', body: { role },
  });
  if (!result.ok) {
    setState('accounts-message', result.code === 'last-pharmacist-required'
      ? c().staff.accounts.lastPharmacist : c().staff.accounts.refused, 'error');
    return loadAccounts();
  }
  setState('accounts-message', c().staff.accounts.roleChanged, 'ok');
  await loadAccounts();
}

async function createAccount() {
  const username = byId('account-username').value.trim();
  const password = byId('account-password').value;
  const role = byId('account-role').value === 'pharmacist' ? 'pharmacist' : 'technician';
  setState('accounts-message', '');
  const result = await api('/api/staff/accounts', { method: 'POST', body: { username, role, password } });
  if (!result.ok) {
    const message = result.code === 'weak-password' ? c().staff.reset.weak
      : result.code === 'account-exists' ? c().staff.accounts.refused : c().staff.accounts.refused;
    return setState('accounts-message', message, 'error');
  }
  byId('account-username').value = '';
  byId('account-password').value = '';
  setState('accounts-message', c().staff.accounts.created, 'ok');
  await loadAccounts();
}

async function loadAudit() {
  if (!isPharmacist()) return;
  const list = byId('audit-list');
  if (!list) return;
  list.replaceChildren();
  const result = await api('/api/staff/audit');
  if (!result.ok) return setState('audit-message', c().staff.accounts.refused, 'error');
  setState('audit-message', '');
  const rows = result.audit ?? [];
  if (!rows.length) {
    const item = document.createElement('li');
    item.textContent = c().settings.auditEmpty;
    list.append(item);
    return;
  }
  // Facts only: action, account, actor and time. The server never returns a password, code or payload.
  for (const row of rows) {
    const item = document.createElement('li');
    item.textContent = [row.at, row.action, row.username, row.actor].filter(Boolean).join(' · ');
    list.append(item);
  }
}

// ---- clinical access log, second factor, holds, patient rights and retention ----
let pendingMfaChallenge = '';

function auditLine(row) {
  return [row.at, row.action, row.actor, row.objectId].filter(Boolean).join(' · ');
}

async function loadClinicalAudit() {
  if (!isPharmacist()) return;
  const list = byId('clinical-audit-list');
  if (!list) return;
  list.replaceChildren();
  const result = await api('/api/staff/clinical-audit?limit=50');
  if (!result.ok) return setState('clinical-audit-message', c().staff.accounts.refused, 'error');
  setState('clinical-audit-message', '');
  text('clinical-audit-state', `${result.chainValid ? x().auditValid : x().auditInvalid} · ${result.total}`);
  const rows = result.entries ?? [];
  if (!rows.length) {
    const item = document.createElement('li');
    item.textContent = x().auditEmpty;
    list.append(item);
    return;
  }
  for (const row of rows) {
    const item = document.createElement('li');
    item.textContent = auditLine(row);
    list.append(item);
  }
}

function renderMfaState() {
  const enabled = Boolean(session?.mfaEnabled);
  text('mfa-state', enabled ? x().mfaOn : x().mfaOff);
  show('mfa-setup', !enabled);
  show('mfa-disable-form', enabled);
  if (!enabled) show('mfa-enroll', false);
}

async function startMfaSetup() {
  const result = await api('/api/staff/mfa/setup', { method: 'POST', body: {} });
  if (!result.ok) return setState('mfa-message', x().mfaUnavailable, 'error');
  setState('mfa-message', '');
  show('mfa-enroll', true);
  text('mfa-secret-value', result.secret ?? '');
  const image = byId('mfa-qr');
  // The QR is a data-URL SVG from the same encoder the invitation codes use: no third-party request.
  if (image && result.qrSvg) {
    image.src = result.qrSvg;
    image.hidden = false;
  }
  const list = byId('mfa-backup-list');
  if (!list) return;
  list.replaceChildren();
  for (const code of result.backupCodes ?? []) {
    const item = document.createElement('li');
    item.textContent = code;
    list.append(item);
  }
}

async function enableMfa() {
  const code = byId('mfa-code')?.value.trim() ?? '';
  const result = await api('/api/staff/mfa/enable', { method: 'POST', body: { code } });
  if (!result.ok) return setState('mfa-message', x().mfaInvalid, 'error');
  if (session) session.mfaEnabled = true;
  show('mfa-enroll', false);
  setState('mfa-message', x().mfaOn, 'ok');
  renderMfaState();
}

async function disableMfa() {
  // Its own password and factor fields: the Change-password and enrollment inputs belong to other
  // actions and must not be borrowed here.
  const password = byId('mfa-disable-password')?.value ?? '';
  const code = byId('mfa-disable-code')?.value.trim() ?? '';
  const result = await api('/api/staff/mfa/disable', { method: 'POST', body: { password, code } });
  if (!result.ok) {
    const message = result.code === 'mfa-required' ? x().mfaRequiredPolicy : x().mfaInvalid;
    return setState('mfa-message', message, 'error');
  }
  byId('mfa-disable-password').value = '';
  byId('mfa-disable-code').value = '';
  if (session) session.mfaEnabled = false;
  setState('mfa-message', x().mfaOff, 'ok');
  renderMfaState();
}

// Pre-session enrollment: the password is already proven, the factor is not yet on. The secret and its
// one-time backup codes are shown once and enabling issues the staff session.
let pendingEnrollmentToken = '';

async function startLoginEnrollment(token) {
  pendingEnrollmentToken = token;
  setState('login-message', '');
  const result = await api('/api/staff/mfa/enroll', { method: 'POST', body: { enrollmentToken: token } });
  if (!result.ok) return setState('login-message', x().mfaEnrollFailed, 'error');
  show('login-enroll', true);
  text('login-enroll-secret', result.secret ?? '');
  const image = byId('login-enroll-qr');
  if (image && result.qrSvg) { image.src = result.qrSvg; image.hidden = false; }
  const list = byId('login-enroll-codes');
  if (list) {
    list.replaceChildren();
    for (const code of result.backupCodes ?? []) {
      const item = document.createElement('li');
      item.textContent = code;
      list.append(item);
    }
  }
  byId('login-enroll-code')?.focus();
  return undefined;
}

async function enableLoginEnrollment() {
  const result = await api('/api/staff/mfa/enroll/enable', {
    method: 'POST',
    body: { enrollmentToken: pendingEnrollmentToken, code: byId('login-enroll-code').value.trim() },
  });
  if (!result.ok) return setState('login-enroll-message', x().mfaInvalid, 'error');
  pendingEnrollmentToken = '';
  show('login-enroll', false);
  show('login-mfa-form', false);
  setState('login-enroll-message', '');
  await enterWorkspace(result);
}

async function submitLoginMfa() {
  const result = await api('/api/staff/mfa/verify', {
    method: 'POST',
    body: { challengeToken: pendingMfaChallenge, code: byId('login-mfa-code').value.trim() },
  });
  if (!result.ok) return setState('login-mfa-message', x().mfaInvalid, 'error');
  pendingMfaChallenge = '';
  show('login-mfa-form', false);
  setState('login-mfa-message', '');
  await enterWorkspace(result);
}

function activeHolds(holds) {
  return (holds ?? []).filter((hold) => !hold.releasedAt);
}

async function loadHolds() {
  const patientId = current?.consultation?.patientId;
  const list = byId('holds-list');
  if (!patientId || !list) return;
  list.replaceChildren();
  const result = await api(`/api/staff/holds?patientId=${encodeURIComponent(patientId)}`);
  const holds = activeHolds(result.holds);
  show('holds-empty', holds.length === 0);
  for (const hold of holds) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${hold.placedAt} · ${hold.reason}`;
    const release = document.createElement('button');
    release.type = 'button';
    release.className = 'secondary';
    release.textContent = x().holdRelease;
    release.addEventListener('click', () => { void releaseHold(hold.id); });
    item.append(label, release);
    list.append(item);
  }
}

async function placeHold() {
  if (!current) return;
  const reason = byId('hold-reason').value.trim();
  const result = await api(`/api/staff/consultations/${current.consultation.id}/hold`, {
    method: 'POST', body: { reason },
  });
  if (!result.ok) return setState('rights-message', c().staff.accounts.refused, 'error');
  byId('hold-reason').value = '';
  setState('rights-message', x().holdActive, 'ok');
  await loadHolds();
}

async function releaseHold(holdId) {
  const result = await api(`/api/staff/holds/${encodeURIComponent(holdId)}/release`, { method: 'POST', body: {} });
  if (!result.ok) return setState('rights-message', c().staff.accounts.refused, 'error');
  setState('rights-message', '');
  await loadHolds();
}

async function exportPatient() {
  const patientId = current?.consultation?.patientId;
  if (!patientId) return;
  const result = await api(`/api/staff/patients/${encodeURIComponent(patientId)}/export`);
  if (!result.ok) return setState('rights-message', c().staff.accounts.refused, 'error');
  const blob = new Blob([JSON.stringify(result.json, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `dossier-${patientId}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
  setState('rights-message', x().exportDone, 'ok');
}

async function saveCorrection() {
  if (!current) return;
  const note = byId('correction-note').value.trim();
  const result = await api(`/api/staff/consultations/${current.consultation.id}/correction`, {
    method: 'POST', body: { note },
  });
  if (!result.ok) return setState('rights-message', c().staff.accounts.refused, 'error');
  byId('correction-note').value = '';
  setState('rights-message', c().staff.noteSaved ?? '', 'ok');
}

async function erasePatient() {
  const patientId = current?.consultation?.patientId;
  if (!patientId) return;
  if (!byId('erase-confirm').checked) return setState('rights-message', x().eraseConfirm, 'error');
  const result = await api(`/api/staff/patients/${encodeURIComponent(patientId)}/erase`, {
    method: 'POST', body: { confirm: true },
  });
  if (!result.ok) {
    const message = result.code === 'legal-hold-active' ? x().eraseBlocked : c().staff.accounts.refused;
    return setState('rights-message', message, 'error');
  }
  byId('erase-confirm').checked = false;
  setState('rights-message', x().eraseDone, 'ok');
  await refreshCase();
}

async function loadRetention() {
  if (!isPharmacist()) return;
  const result = await api('/api/staff/retention/preview', { method: 'POST', body: {} });
  if (!result.ok) return;
  if (byId('retention-days')) byId('retention-days').value = String(result.policy?.clinicalRetentionDays ?? '');
  text('retention-state', `${x().retentionEligible} ${result.total ?? 0}`);
}

async function saveRetention() {
  const result = await api('/api/staff/retention/policy', {
    method: 'POST', body: { clinicalRetentionDays: Number(byId('retention-days').value) },
  });
  if (!result.ok) return setState('retention-message', c().staff.accounts.refused, 'error');
  setState('retention-message', x().retentionSaved, 'ok');
  await loadRetention();
}

async function runRetention() {
  const result = await api('/api/staff/retention/run', { method: 'POST', body: { confirm: true } });
  if (!result.ok) return setState('retention-message', c().staff.accounts.refused, 'error');
  setState('retention-message', `${x().retentionEligible} ${result.total ?? 0}`, 'ok');
  await loadRetention();
}

async function changeOwnPassword() {
  const currentPassword = byId('password-current').value;
  const newPassword = byId('password-new').value;
  setState('password-change-message', '');
  const result = await api('/api/staff/password-change', {
    method: 'POST', body: { currentPassword, newPassword },
  });
  if (!result.ok) {
    const message = result.code === 'weak-password' ? c().settings.passwordWeak
      : result.code === 'current-password-invalid' ? c().settings.passwordWrong
        : writeFailed(result, c().staff.accounts.refused);
    return setState('password-change-message', message, 'error');
  }
  // The route returns a refreshed CSRF token for the new session cookie it just set.
  csrf = result.csrf;
  byId('password-current').value = '';
  byId('password-new').value = '';
  setState('password-change-message', c().settings.passwordChanged, 'ok');
}

function setupReset() {
  byId('reset-toggle').addEventListener('click', () => {
    show('reset-panel', true);
    setState('reset-message', '');
    byId('reset-token').focus();
  });
  byId('reset-cancel').addEventListener('click', () => {
    show('reset-panel', false);
    setState('reset-message', '');
    byId('reset-form').reset();
  });
  byId('reset-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const result = await api('/api/staff/password-resets/redeem', {
      method: 'POST',
      body: { token: byId('reset-token').value.trim(), password: byId('reset-password').value },
    });
    if (!result.ok) {
      const message = result.code === 'weak-password' ? c().staff.reset.weak : c().staff.reset.invalid;
      return setState('reset-message', message, 'error');
    }
    byId('reset-form').reset();
    show('reset-panel', false);
    setState('login-message', c().staff.reset.done, 'ok');
  });
}

function renderSettings() {
  // Kept separate from applyLanguage so the account line never invents a pharmacy name.
  text('settings-account-line', session
    ? `${session.username ?? ''} · ${session.pharmacyName || session.pharmacyId || ''}`
    : c().staff.sessionExpired);
  text('settings-backup-key', backupReady ? c().settings.backupKeyNote : c().settings.backupUnavailableKey);
  byId('backup-create').disabled = !backupReady || !isPharmacist();
  byId('backup-restore').disabled = !backupReady || !isPharmacist();
  if (byId('report-export')) byId('report-export').disabled = !isPharmacist();
}

// ---- pharmacy profile (role-gated) and local reports ----
let profileData = null;
let profileEditable = false;
let profileDraft = false;
let reportData = null;

function fieldRow(label, input, key) {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const id = `profile-${key}`;
  const node = document.createElement('label');
  node.htmlFor = id;
  node.textContent = label;
  input.id = id;
  wrap.append(node, input);
  return wrap;
}

function textInput(value, type = 'text') {
  const input = document.createElement('input');
  input.type = type;
  input.value = value ?? '';
  return input;
}

function renderProfile() {
  const host = byId('profile-fields');
  if (!host) return;
  host.replaceChildren();
  profileDraft = false;
  if (!host.dataset.draftBound) {
    host.dataset.draftBound = '1';
    host.addEventListener('input', () => { profileDraft = true; });
  }
  const p = profileData;
  if (!p) {
    setState('profile-message', c().staff.profile.loadError, 'error');
    return;
  }
  const copy = c().staff.profile;
  host.append(
    fieldRow(copy.name, textInput(p.name), 'name'),
    fieldRow(copy.address, textInput(p.address), 'address'),
    fieldRow(copy.city, textInput(p.city), 'city'),
    fieldRow(copy.postal, textInput(p.postalCode), 'postalCode'),
    fieldRow(copy.phone, textInput(p.phone, 'tel'), 'phone'),
    fieldRow(copy.fax, textInput(p.fax, 'tel'), 'fax'),
    fieldRow(copy.timezone, textInput(p.timezone), 'timezone'),
  );
  const hoursTitle = document.createElement('p');
  hoursTitle.className = 'muted small';
  hoursTitle.textContent = copy.hours;
  host.append(hoursTitle);
  const dayFormat = new Intl.DateTimeFormat(lang, { weekday: 'long' });
  const monday = new Date(Date.UTC(2026, 0, 5));
  for (let day = 0; day < 7; day += 1) {
    const dayName = dayFormat.format(new Date(monday.getTime() + day * 24 * 60 * 60 * 1000));
    const row = document.createElement('div');
    row.className = 'row';
    const open = textInput(p.weeklyHours?.[day]?.open ?? '', 'time');
    open.setAttribute('aria-label', `${dayName} ${copy.hours}`);
    const close = textInput(p.weeklyHours?.[day]?.close ?? '', 'time');
    close.setAttribute('aria-label', `${dayName} ${copy.hours} (fin)`);
    open.dataset.day = String(day);
    open.dataset.bound = 'open';
    close.dataset.day = String(day);
    close.dataset.bound = 'close';
    row.append(open, close);
    host.append(row);
  }
  const closedTitle = document.createElement('p');
  closedTitle.className = 'muted small';
  closedTitle.textContent = copy.closed;
  host.append(closedTitle);
  const closedRow = document.createElement('div');
  closedRow.className = 'row';
  for (let day = 0; day < 7; day += 1) {
    const label = document.createElement('label');
    label.className = 'inline-check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.dataset.closedDay = String(day);
    box.checked = (p.closedDays ?? []).includes(day);
    const span = document.createElement('span');
    span.textContent = dayFormat.format(new Date(monday.getTime() + day * 24 * 60 * 60 * 1000));
    label.append(box, span);
    closedRow.append(label);
  }
  host.append(closedRow);
  const publishLabel = document.createElement('label');
  publishLabel.className = 'inline-check';
  const publish = document.createElement('input');
  publish.type = 'checkbox';
  publish.id = 'profile-publish';
  publish.checked = p.publish === true;
  const publishText = document.createElement('span');
  publishText.textContent = copy.publish;
  publishLabel.append(publish, publishText);
  host.append(publishLabel);
  const acceptingLabel = document.createElement('label');
  acceptingLabel.className = 'inline-check';
  const accepting = document.createElement('input');
  accepting.type = 'checkbox';
  accepting.id = 'profile-accepting';
  accepting.checked = p.acceptingIntake !== false;
  const acceptingText = document.createElement('span');
  acceptingText.textContent = copy.acceptingIntake;
  acceptingLabel.append(accepting, acceptingText);
  host.append(acceptingLabel);
  for (const input of host.querySelectorAll('input, select')) input.disabled = !profileEditable;
  byId('profile-save').disabled = !profileEditable;
}

async function loadProfile() {
  const result = await api('/api/staff/profile');
  if (!result.ok) {
    profileData = null;
    profileEditable = false;
    renderProfile();
    return;
  }
  profileData = result.profile;
  profileEditable = result.editable === true;
  // Do not overwrite a draft the pharmacist is typing if a slow load resolves after the form appeared.
  if (!profileDraft) renderProfile();
  if (!profileEditable) setState('profile-message', c().staff.profile.readonly, 'error');
  else setState('profile-message', '');
}

async function saveProfile() {
  if (!profileData || !profileEditable) return;
  const host = byId('profile-fields');
  const value = (label) => host.querySelector(`#profile-${label}`)?.value ?? '';
  const days = Array(7).fill(null);
  for (const input of host.querySelectorAll('input[data-day]')) {
    const day = Number(input.dataset.day);
    const bound = input.dataset.bound;
    days[day] ??= {};
    if (input.value) days[day][bound] = input.value;
    if (!days[day].open || !days[day].close) days[day] = null;
  }
  const closedDays = [...host.querySelectorAll('input[data-closed-day]')]
    .filter((input) => input.checked).map((input) => Number(input.dataset.closedDay));
  const payload = {
    name: value('name'), address: value('address'), city: value('city'),
    postalCode: value('postalCode'), phone: value('phone'), fax: value('fax'),
    timezone: value('timezone'), weeklyHours: days, closedDays,
    publish: byId('profile-publish')?.checked === true,
    acceptingIntake: byId('profile-accepting')?.checked === true,
  };
  const result = await api('/api/staff/profile', { method: 'POST', body: { profile: payload } });
  if (!result.ok) {
    const message = result.code === 'role-unverified' ? c().staff.profile.readonly
      : result.code === 'profile-identity-review-required'
        ? (c().staff.profile.identityReview ?? c().staff.profile.invalid)
        : c().staff.profile.invalid;
    setState('profile-message', message, 'error');
    return;
  }
  profileData = result.profile;
  profileDraft = false;
  renderProfile();
  setState('profile-message', c().staff.profile.saved, 'ok');
}

function reportValue(label, value) {
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  dd.textContent = String(value);
  return [dt, dd];
}

function renderReport() {
  const host = byId('report-body');
  if (!host) return;
  host.replaceChildren();
  if (!reportData?.ok) {
    setState('report-message', reportData?.code === 'analytics-unauthorized'
      ? c().staff.reports.unauthorized : c().staff.reports.notRecorded, 'error');
    return;
  }
  const copy = c().staff.reports;
  const m = reportData.measures ?? {};
  const rows = [
    [copy.submitted, m.consultationsSubmitted?.count],
    [copy.booked, m.callbacksBooked?.count],
    [copy.completed, m.consultationsCompleted?.count],
    [copy.followUps, m.followUpsCompleted?.count],
    [copy.cancellations, m.cancellations?.count],
    [copy.intake, m.measuredUsage?.intakeFormsSubmitted ?? 0],
    [copy.usage, `${m.measuredUsage?.intakeFormsSubmitted ?? 0}`],
    [copy.notRecorded, m.attended?.state === 'not-recorded' ? 'attended · billed · paid' : ''],
    [copy.estimated, m.estimatedTimeSaved?.state === 'not-calculated' ? copy.estimated : ''],
  ];
  for (const [label, value] of rows) {
    if (value === undefined || value === '' || value === null) continue;
    host.append(...reportValue(label, value));
  }
  setState('report-message', reportData.period ? `${reportData.period.from} → ${reportData.period.to}` : '');
}

async function loadReport() {
  const day = byId('report-day').value || todayValue();
  byId('report-day').value = day;
  const result = await api(`/api/staff/analytics?day=${encodeURIComponent(day)}`);
  reportData = result;
  renderReport();
}

async function exportReport() {
  const day = byId('report-day').value || todayValue();
  const batchId = `local-${day.replaceAll('-', '')}-${Date.now().toString(36)}`;
  const result = await api('/api/staff/analytics/export', {
    method: 'POST',
    body: { day, batchId, revision: 1 },
  });
  if (!result.ok) {
    setState('report-message', result.code === 'analytics-unauthorized'
      ? c().staff.reports.unauthorized : c().staff.reports.notRecorded, 'error');
    return;
  }
  const batch = result.batch ?? result;
  const blob = new Blob([JSON.stringify(batch, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `aggregate-${batch.batchId ?? 'export'}-r${batch.revision ?? 1}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  setState('report-message', c().staff.reports.exported, 'ok');
}

function leaveWorkspace() {
  csrf = '';
  session = null;
  current = null;
  blocks = [];
  queueItems = [];
  waitingCount = 0;
  lastBadge = 0;
  badgeReady = false;
  caseToken += 1;
  sessionToken += 1;
  clearPreviewState();
  caseDrafts.clear();
  resetWorksheetView();
  document.body.classList.remove('case-open');
  byId('complete-panel').dataset.id = '';
  byId('note-body').value = '';
  byId('complete-note').value = '';
  if (poller) clearInterval(poller);
  poller = null;
  show('workspace', false);
  show('login-panel', true);
  show('badge', false);
  show('nav-case', false);
  setWorkspaceChrome(false);
  renderQueue();
}

async function enterWorkspace(result) {
  sessionToken += 1;
  clearPreviewState();
  resetWorksheetView();
  csrf = result.csrf;
  session = {
    pharmacyId: result.pharmacyId,
    username: result.username ?? byId('username').value,
    pharmacyName: result.pharmacyName ?? '',
  };
  sessionRole = result.role ?? null;
  session.mfaEnabled = result.mfaEnabled === true;
  text('pharmacy-name', session.pharmacyName || c().staff.title);
  show('login-panel', false);
  show('workspace', true);
  fitSplitter();
  setWorkspaceChrome(true);
  setView('schedule');
  if (!selectedDate) {
    selectedDate = todayValue();
    byId('staff-date').value = selectedDate;
    if (byId('quick-date')) byId('quick-date').value = selectedDate;
  }
  if (poller) clearInterval(poller);
  // Badge, open case and (when no case is open) the lists poll while the page is open; that is the
  // whole delivery mechanism for a new request or a patient booking.
  poller = setInterval(() => {
    void loadBadge();
    if (current) void refreshCase();
    else void loadQueue();
  }, 20000);
  setSync('checking');
  await Promise.all([loadOpeningHours(), loadQueue(), loadBadge(), loadBlocks(), loadWaiting(), loadBackupStatus(), loadPublicIntake(), loadMonth({ syncToSelected: true })]);
  populateTimeSelect('quick-time', selectedDate || todayValue());
  setSync('online');
  renderSettings();
  renderSchedule();
  void loadAccounts();
  void loadClinicalAudit();
  void loadRetention();
  renderMfaState();
}

async function loadPublicIntake() {
  const list = byId('public-intake-list');
  if (!list) return;
  const result = await api('/api/staff/intake/cases');
  list.replaceChildren();
  const copy = c().staff.publicIntake;
  if (!result.ok) {
    text('public-intake-empty', copy.empty);
    return;
  }
  const cases = (result.cases ?? []).filter((entry) => entry.status === 'active' || entry.status === 'submitted');
  show('public-intake-empty', cases.length === 0);
  for (const entry of cases) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${entry.ref} · ${entry.status === 'active' ? copy.active : copy.submitted} · ${new Date(entry.expiresAt).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' })}`;
    row.append(label);
    if (entry.status === 'active') {
      const extend = document.createElement('button');
      extend.type = 'button';
      extend.className = 'secondary';
      extend.textContent = copy.extend;
      extend.addEventListener('click', async () => {
        const answer = await api(`/api/staff/intake/cases/${entry.ref}/extend`, { method: 'POST', body: { ttlMs: 15 * 60 * 1000 } });
        text('public-intake-message', answer.ok ? copy.extended : (answer.code ?? ''));
        loadPublicIntake();
      });
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'secondary';
      revoke.textContent = copy.revoke;
      revoke.addEventListener('click', async () => {
        if (!confirm(copy.confirmRevoke)) return;
        const answer = await api(`/api/staff/intake/cases/${entry.ref}/revoke`, { method: 'POST', body: {} });
        text('public-intake-message', answer.ok ? copy.revoked : (answer.code ?? ''));
        loadPublicIntake();
      });
      row.append(extend, revoke);
    } else {
      const tracking = document.createElement('button');
      tracking.type = 'button';
      tracking.className = 'secondary';
      tracking.textContent = copy.tracking;
      tracking.addEventListener('click', async () => {
        const answer = await api(`/api/staff/intake/cases/${entry.ref}/tracking`, { method: 'POST', body: {} });
        text('public-intake-message', answer.ok ? copy.reissued : (answer.code ?? ''));
        if (answer.ok && answer.tracking?.token && answer.keyId) {
          // Staff copy a fresh read-only link only after an explicit click; it is never in the queue
          // payload. The link carries the key this authenticated connector session proved, so a relay
          // that substitutes its own directory key cannot satisfy it.
          const url = `${CENTRAL}/formulaire#t=${session.pharmacyId}:${answer.keyId}:${answer.tracking.token}`;
          try { await navigator.clipboard.writeText(url); } catch { /* manual copy below */ }
        } else if (answer.ok) {
          // Older connector: never fall back to a link without the key binding.
          text('public-intake-message', 'tracking-link-unavailable');
        }
        loadPublicIntake();
      });
      row.append(tracking);
    }
    list.append(row);
  }
}

async function markRead(consultationId) {
  const result = await api('/api/staff/notifications/read', { method: 'POST', body: { consultationId } });
  // Reload instead of zeroing: other unread cases must keep their badge.
  if (result.ok) await loadBadge();
}

async function addNote() {
  if (!current) return;
  const id = current.consultation.id;
  const body = byId('note-body').value.trim();
  if (!body) return setState('note-message', c().staff.completeRequired, 'error');
  const result = await api(`/api/staff/consultations/${id}/notes`, { method: 'POST', body: { body } });
  // A response for a case the pharmacist has left must not paint another case's notes.
  if (!current || current.consultation.id !== id) return;
  if (!result.ok) return setState('note-message', writeFailed(result, c().staff.completeRequired), 'error');
  byId('note-body').value = '';
  setState('note-message', c().staff.noteSaved, 'ok');
  renderNotes(result.notes ?? []);
}

async function completeCase() {
  if (!current) return;
  const id = current.consultation.id;
  const note = byId('complete-note').value.trim();
  if (!note) return setState('complete-message', c().staff.completeRequired, 'error');
  const result = await api(`/api/staff/consultations/${id}/complete`, {
    method: 'POST',
    body: { note, followUp: byId('follow-up').checked, closureKind: byId('complete-kind')?.value || 'clinical' },
  });
  // The case may have been switched or the session may have ended while the write was in flight.
  if (!current || current.consultation.id !== id) {
    await Promise.all([loadQueue(), loadWaiting(), loadBadge()]);
    return;
  }
  if (!result.ok) {
    return setState('complete-message', result.code === 'note-required' ? c().staff.completeRequired : writeFailed(result, c().staff.none), 'error');
  }
  current.consultation.status = result.status;
  setState('complete-message', c().staff.completedMsg, 'ok');
  await Promise.all([loadQueue(), loadWaiting(), loadBadge()]);
  // Re-read the case so the heading, the recorded note and the hidden completion panel agree with
  // the server instead of a locally patched status.
  await refreshCase();
}

// ---- settings: encrypted local backup ----
function backupError(code) {
  const map = {
    'backup-unavailable': c().settings.backupUnavailable,
    'backup-invalid': c().settings.backupInvalid,
    'backup-foreign': c().settings.backupForeign,
    'restore-unconfirmed': c().settings.backupConfirmRequired,
    'busy': c().calendar.busy,
    'rate-limited': c().settings.backupRateLimited,
  };
  return map[code] ?? c().calendar.loadError;
}

async function loadBackupStatus() {
  const result = await api('/api/staff/backup/status');
  if (!result.ok) {
    backupReady = false;
    setState('backup-message', backupError(result.code), 'error');
    renderSettings();
    return;
  }
  backupReady = result.available === true;
  text('backup-snapshot', result.lastSnapshotAt
    ? `${c().settings.backupLastSnapshot}: ${submittedLabel(result.lastSnapshotAt)} · ${result.snapshotCount}`
    : c().settings.backupNoSnapshot);
  // Offsite copy is configured on the pharmacy server; this view reports it and never a credential.
  const sync = result.sync ?? { configured: false };
  text('backup-sync', sync.configured
    ? `${c().settings.backupSyncOn} ${sync.mode} · ${sync.target} · ${sync.intervalHours} h`
    : c().settings.backupSyncOff);
  if (!backupReady) setState('backup-message', c().settings.backupUnavailable, 'error');
  renderSettings();
}

async function createBackup() {
  if (!backupReady) return;
  setState('backup-message', c().settings.backupWorking);
  const result = await api('/api/staff/backup/export', { method: 'POST', body: {} });
  if (!result.ok) return setState('backup-message', backupError(result.code), 'error');
  const blob = new Blob([JSON.stringify(result.envelope)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = result.filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  setState('backup-message', c().settings.backupCreated, 'ok');
}

function previewCounts(counts) {
  return [
    `${counts.consultations} ${c().staff.case}`,
    `${counts.notes} ${c().staff.notes}`,
    `${counts.notifications} ${c().staff.notifications}`,
    `${counts.blocks} ${c().calendar.windows}`,
  ].join(' · ');
}

async function previewBackup(file) {
  if (!backupReady || !file) return;
  pendingBackup = null;
  show('backup-apply', false);
  setState('backup-message', c().settings.backupWorking);
  let envelope;
  try {
    envelope = JSON.parse(await file.text());
  } catch {
    return setState('backup-message', c().settings.backupInvalid, 'error');
  }
  const result = await api('/api/staff/backup/restore', {
    method: 'POST', body: { envelope, preview: true },
  });
  if (!result.ok) return setState('backup-message', backupError(result.code), 'error');
  pendingBackup = envelope;
  show('backup-apply', true);
  setState('backup-message', `${c().settings.preview}: ${previewCounts(result.preview)}`, 'ok');
}

async function applyBackup() {
  if (!backupReady || !pendingBackup) return;
  if (!byId('backup-confirm').checked) return setState('backup-message', c().settings.backupConfirmRequired, 'error');
  setState('backup-message', c().settings.backupWorking);
  const result = await api('/api/staff/backup/restore', {
    method: 'POST', body: { envelope: pendingBackup, confirm: true },
  });
  byId('backup-file').value = '';
  byId('backup-confirm').checked = false;
  pendingBackup = null;
  show('backup-apply', false);
  if (!result.ok) return setState('backup-message', backupError(result.code), 'error');
  setState('backup-message', `${c().settings.backupRestored} · ${c().settings.backupSnapshot}: ${result.snapshot}`, 'ok');
  current = null;
  setView('schedule');
  await Promise.all([loadQueue(), loadWaiting(), loadBlocks(), loadBadge(), loadBackupStatus()]);
}

function openSettings() {
  const dialog = byId('settings-dialog');
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  renderSettings();
  void loadOpeningHours();
  void loadBackupStatus();
  void loadProfile();
  void loadReport();
  void loadAudit();
}

function closeSettings() {
  const dialog = byId('settings-dialog');
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

// ============================================================================
// Wave 2 dashboard: Horaire (schedule), Patients, Historique and the dossier.
// ============================================================================
const d = () => c().staff.dashboard;

function setSelectOptions(id, entries) {
  const select = byId(id);
  if (!select) return;
  const current = select.value;
  select.replaceChildren();
  for (const [value, label] of entries) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    select.append(option);
  }
  if (entries.some(([value]) => value === current)) select.value = current;
}

// Every dashboard label lives in the two-language staff catalog: the eight patient locales are never
// bundled into this page.
function applyDashboardLanguage() {
  const copy = d();
  const fu = x().followUpPanel;
  const cm = x().consultationModal;
  const am = x().assistedModal;
  const urg = x().urgencies;
  const hoursCopy = x().openingHours;
  text('nav-horaire', copy.tabs.horaire);
  text('nav-patients', copy.tabs.patients);
  text('nav-historique', copy.tabs.historique);
  text('calendar-eyebrow', copy.schedule.eyebrow);
  text('calendar-title', copy.schedule.title);
  text('waiting-label', copy.schedule.waiting);
  text('counter-open', x().intakeButtons.counter);
  text('phone-open', x().intakeButtons.phone);
  text('assisted-open', x().intakeButtons.assisted);
  text('filter-status-label', copy.filters.status);
  text('filter-channel-label', x().approach);
  text('history-channel-col', x().approach);
  text('filter-followup-label', copy.filters.followUp);
  text('filter-all-dates-label', copy.filters.allDates);
  text('queue-search-label', c().queue?.search ?? copy.filters.search);
  text('legend-urgent', urg.urgent);
  text('legend-semi-urgent', urg.semiUrgent);
  text('legend-non-urgent', urg.nonUrgent);
  text('legend-completed', urg.completed);
  setSelectOptions('filter-status', [
    ['all', copy.filters.all], ['submitted', copy.statuses.submitted], ['booked', copy.statuses.booked],
    ['completed', copy.statuses.completed], ['cancelled', copy.statuses.cancelled],
  ]);
  setSelectOptions('filter-channel', [
    ['all', copy.filters.all], ['counter', x().approaches.counter], ['phone', x().approaches.phone], ['web', x().approaches.web],
  ]);
  setSelectOptions('filter-followup', [
    ['all', copy.filters.all], ['followup', copy.filters.followups], ['urgent', copy.filters.urgent],
  ]);
  text('schedule-empty', copy.schedule.empty);
  text('open-slot-label', copy.schedule.openSlotsLabel);
  text('quick-eyebrow', fu.eyebrow);
  text('quick-title', fu.title);
  text('quick-first-name-label', `${fu.firstName} *`);
  text('quick-last-name-label', `${fu.lastName} *`);
  text('quick-phone-label', `${fu.phone} *`);
  text('quick-ramq-label', fu.ramq);
  text('quick-rx-label', fu.rxNumber);
  text('quick-rx-ref-label', fu.rxRef);
  text('quick-act-label', fu.act);
  text('quick-urgency-label', fu.urgency);
  text('quick-date-label', fu.date);
  text('quick-time-label', fu.time);
  text('quick-interval-label', fu.intervalDays);
  text('quick-count-label', fu.plannedCount);
  text('quick-initials-label', fu.initials);
  text('quick-notes-label', fu.note);
  text('quick-save', fu.save);
  setSelectOptions('quick-act-type', [
    ['suivi-clinique', fu.acts['suivi-clinique']],
    ['vaccination', fu.acts.vaccination],
    ['labo', fu.acts.labo],
    ['autre', fu.acts.autre],
  ]);
  const urgencyOptions = [['non-urgent', urg.nonUrgent], ['semi-urgent', urg.semiUrgent], ['urgent', urg.urgent]];
  setSelectOptions('quick-urgency', urgencyOptions);
  setSelectOptions('case-urgency', urgencyOptions);
  setSelectOptions('create-urgency', urgencyOptions);
  setSelectOptions('assisted-urgency', urgencyOptions);
  text('progress-title', x().progress.title);
  text('case-urgency-label', urg.label);
  text('settings-opening-hours', hoursCopy.title);
  text('settings-opening-hours-note', hoursCopy.note);
  text('hours-slot-minutes-label', hoursCopy.slotDuration);
  text('hours-save', hoursCopy.save);
  text('create-first-name-label', `${cm.firstName} *`);
  text('create-last-name-label', `${cm.lastName} *`);
  text('create-phone-label', `${cm.phone} *`);
  text('create-ramq-label', cm.ramq);
  text('create-date-label', cm.date);
  text('create-time-label', cm.time);
  text('create-urgency-label', cm.urgency);
  text('create-reason-label', cm.reason);
  text('create-cancel', cm.cancel);
  text('create-link-title', cm.linkTitle);
  text('create-link-copy', cm.copyLink);
  text('create-title', createMode === 'phone' ? cm.phoneTitle : cm.counterTitle);
  text('create-submit', createMode === 'phone' ? cm.savePhone : cm.saveCounter);
  text('assisted-modal-title', am.title);
  text('assisted-data-title', am.dataTitle);
  text('assisted-none-all', am.noneAll);
  text('assisted-first-name-label', `${am.firstName} *`);
  text('assisted-last-name-label', `${am.lastName} *`);
  text('assisted-phone-label', `${am.phone} *`);
  text('assisted-ramq-label', am.ramq);
  text('assisted-sex-label', `${am.sex} *`);
  text('assisted-dob-label', `${am.dob} *`);
  text('assisted-weight-label', am.weight);
  text('assisted-height-label', am.height);
  text('assisted-date-label', am.date);
  text('assisted-time-label', am.time);
  text('assisted-urgency-label', am.urgency);
  text('assisted-reason-label', `${am.reason} *`);
  text('assisted-vitals-title', am.vitalsTitle);
  text('assisted-sbp-label', am.taSys);
  text('assisted-dbp-label', am.taDia);
  text('assisted-pulse-label', am.pulse);
  text('assisted-glycemia-label', am.glycemia);
  text('assisted-note-label', am.techNote);
  text('assisted-consent-label', am.consent);
  text('assisted-submit', am.save);
  text('assisted-cancel', am.cancel);
  renderOpeningHours();
  if (selectedDate || todayValue()) populateTimeSelect('quick-time', selectedDate || todayValue(), selectedSlotStartsAt);
  byId('month-prev')?.setAttribute('aria-label', copy.month.previous);
  byId('month-next')?.setAttribute('aria-label', copy.month.next);
  text('dossier-eyebrow', copy.dossier.eyebrow);
  text('dossier-back', copy.dossier.back);
  text('case-qr', copy.dossier.qr);
  text('assist-toggle', copy.dossier.assist);
  text('case-print', copy.dossier.print);
  text('identity-title', copy.dossier.identity);
  text('privacy-shield', copy.dossier.privacy);
  text('documents-title', copy.dossier.documents);
  text('documents-note', copy.dossier.documentsNote);
  text('document-file-label', copy.dossier.file);
  text('document-note-label', copy.dossier.contextNote);
  text('document-add', copy.dossier.upload);
  text('documents-empty', copy.dossier.noDocuments);
  text('patient-history-title', copy.dossier.historyTitle);
  text('patient-link-title', copy.dossier.linkTitle);
  text('patient-link-note', copy.dossier.linkNote);
  text('patient-link-label', copy.dossier.linkLabel);
  text('patient-link-save', copy.dossier.linkSave);
  text('patient-history-empty', copy.dossier.noHistory);
  text('session-title', copy.dossier.sessionTitle);
  text('session-consent-title', copy.dossier.consentTitle);
  text('consent-collection-label', copy.dossier.consentCollection);
  text('consent-retention-label', copy.dossier.consentRetention);
  text('consent-ai-label', copy.dossier.consentAi);
  text('consent-save', copy.dossier.consentSave);
  text('answers-title', copy.answers.title);
  text('answers-note', copy.answers.note);
  text('vitals-title', copy.vitals.title);
  text('vitals-note', copy.vitals.note);
  text('vital-kind-label', copy.vitals.kind);
  text('vital-date-label', copy.vitals.date);
  text('vital-sbp-label', copy.vitals.systolic);
  text('vital-dbp-label', copy.vitals.diastolic);
  text('vital-pulse-label', copy.vitals.pulse);
  text('vital-glycemia-label', copy.vitals.glycemia);
  text('vital-note-label', copy.vitals.note);
  text('vital-add', copy.vitals.add);
  text('vitals-empty', copy.vitals.empty);
  setSelectOptions('vital-kind', [['blood-pressure', copy.vitals.bp], ['glycemia', copy.vitals.glycemia]]);
  text('lab-search-label', copy.labs.search);
  text('lab-table-caption', copy.labs.panelCaption);
  text('clinical-title', copy.clinical.title);
  text('calc-age-label', copy.clinical.age);
  text('calc-sex-label', copy.clinical.sex);
  text('calc-dfge-label', copy.clinical.dfge);
  text('calc-clcr-label', copy.clinical.clcr);
  text('calc-frs-label', copy.clinical.frs);
  text('meta-conditions-label', copy.clinical.conditions);
  text('meta-meds-label', copy.clinical.meds);
  text('meta-interpretation-label', copy.clinical.interpretation);
  text('meta-smoker-label', copy.clinical.smoker);
  text('meta-hta-label', copy.clinical.hta);
  text('meta-tech-label', copy.clinical.tech);
  text('meta-pharm-label', copy.clinical.pharm);
  text('meta-tech-complete-label', copy.clinical.techDone);
  text('meta-pharm-complete-label', copy.clinical.pharmDone);
  text('meta-save', copy.clinical.save);
  setSelectOptions('meta-smoker', [['', copy.clinical.unknown], ['yes', copy.yes], ['no', copy.no]]);
  setSelectOptions('meta-hta', [['', copy.clinical.unknown], ['no', copy.no], ['yes', copy.yes]]);
  text('meta-frs-ack-label', copy.clinical.ackLabel);
  text('preview-title', copy.preview.title);
  text('preview-note', copy.preview.note);
  text('preview-copy', copy.preview.copyFull);
  text('preview-copy-ai', copy.preview.copyAi);
  text('dkg-preview-title', copy.preview.dkgTitle);
  text('dkg-note', copy.preview.dkgNote);
  text('patients-eyebrow', copy.patients.eyebrow);
  text('patients-title', copy.patients.title);
  text('patients-search-label', copy.patients.search);
  text('patients-empty', copy.patients.empty);
  text('history-eyebrow', copy.history.eyebrow);
  text('history-title', copy.history.title);
  text('history-search-label', copy.history.search);
  text('history-empty', copy.history.empty);
  text('history-caption', copy.history.caption);
  if (byId('preview-text') && !previewState) text('preview-text', copy.preview.unavailable);
  if (byId('dkg-text')) text('dkg-text', copy.preview.dkgDisabled);
  renderSchedule();
  renderHistory();
  renderPatients();
  if (current) {
    renderSession(current);
    renderVitals(current);
    renderClinical(current);
    if (assistOpen) renderAssist(current);
  }
}


function channelLabel(channel) {
  return d().channels[channel] ?? d().channels.counter;
}

function statusLabel(status) {
  return d().statuses[status] ?? c().list[status] ?? status;
}

const torontoTime = (ms) => new Intl.DateTimeFormat(lang, { timeZone: TORONTO, timeStyle: 'short' }).format(new Date(ms));
const torontoTimeRange = (start, end) => `${torontoTime(start)}–${torontoTime(end)}`;
const torontoLongDay = (dateString) => {
  const [year, month, day] = String(dateString).split('-').map(Number);
  return new Intl.DateTimeFormat(lang, { timeZone: TORONTO, dateStyle: 'full' }).format(new Date(Date.UTC(year, month - 1, day, 16)));
};

function appointmentDate(ms) {
  return dateValue(ms);
}

const DEFAULT_OPENING_HOURS = {
  slotMinutes: 30,
  days: {
    mon: { open: true, start: '09:00', end: '18:00' },
    tue: { open: true, start: '09:00', end: '18:00' },
    wed: { open: true, start: '09:00', end: '18:00' },
    thu: { open: true, start: '09:00', end: '18:00' },
    fri: { open: true, start: '09:00', end: '18:00' },
    sat: { open: true, start: '09:00', end: '17:00' },
    sun: { open: true, start: '10:00', end: '17:00' },
  },
};
const WEEK_DAYS_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

function torontoWeekdayKey(dateStr) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr ?? ''));
  if (!match) return 'mon';
  const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12)).getUTCDay();
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][day];
}

function timeToMinutes(hhmm) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(hhmm ?? ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
}

function generateAvailableSlots(dateStr, hours = openingHours || DEFAULT_OPENING_HOURS, occupied = blocks) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr ?? ''))) return { open: false, slots: [] };
  const key = torontoWeekdayKey(dateStr);
  const cfg = hours?.days?.[key];
  if (!cfg?.open) return { open: false, slots: [] };
  const step = Number(hours?.slotMinutes || 30);
  const startMin = timeToMinutes(cfg.start);
  const endMin = timeToMinutes(cfg.end);
  if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || step <= 0 || startMin >= endMin) {
    return { open: false, slots: [] };
  }
  const taken = new Set(
    (occupied ?? []).filter((b) => b.state === 'booked' || b.state === 'held').map((b) => Number(b.startsAt)),
  );
  const slots = [];
  for (let m = startMin; m < endMin; m += step) {
    const hh = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    const ts = torontoEpoch(`${dateStr}T${hh}:${mm}`);
    if (!Number.isSafeInteger(ts) || taken.has(ts)) continue;
    slots.push({ startsAt: ts, endsAt: ts + step * 60_000, label: `${hh}:${mm}` });
  }
  return { open: true, slots };
}

function populateTimeSelect(selectId, dateStr, preferredStartsAt = 0) {
  const select = byId(selectId);
  if (!select) return;
  const previous = select.value;
  const { open, slots } = generateAvailableSlots(dateStr);
  select.replaceChildren();
  const blank = document.createElement('option');
  blank.value = '';
  blank.textContent = !open ? x().openingHours.closedDayNotice : (slots.length ? '—' : x().openingHours.noSlotsNotice);
  select.append(blank);
  for (const slot of slots) {
    const option = document.createElement('option');
    option.value = String(slot.startsAt);
    option.textContent = torontoTime(slot.startsAt);
    select.append(option);
  }
  const target = preferredStartsAt ? String(preferredStartsAt) : previous;
  if (target && [...select.options].some((o) => o.value === target)) select.value = target;
  else select.value = '';
}

async function loadOpeningHours() {
  const result = await api('/api/staff/opening-hours');
  if (result.ok && result.openingHours) {
    openingHours = result.openingHours;
    renderOpeningHours();
    renderBlocks();
    renderSchedule();
    populateTimeSelect('quick-time', byId('quick-date')?.value || selectedDate || todayValue(), selectedSlotStartsAt);
  }
}

function renderOpeningHours() {
  const host = byId('opening-hours-grid');
  if (!host) return;
  const hours = openingHours || DEFAULT_OPENING_HOURS;
  if (byId('hours-slot-minutes')) byId('hours-slot-minutes').value = String(hours.slotMinutes ?? 30);
  const dayNames = x().openingHours.days;
  host.replaceChildren();
  for (const dayKey of WEEK_DAYS_ORDER) {
    const cfg = hours.days?.[dayKey] ?? DEFAULT_OPENING_HOURS.days[dayKey];
    const row = document.createElement('div');
    row.className = 'hours-row';
    const label = document.createElement('strong');
    label.textContent = dayNames[dayKey] ?? dayKey;
    const toggleWrap = document.createElement('label');
    toggleWrap.className = 'inline-check';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.dataset.hoursDay = dayKey;
    check.checked = Boolean(cfg.open);
    const span = document.createElement('span');
    span.textContent = cfg.open ? x().openingHours.open : x().openingHours.closed;
    check.addEventListener('change', () => {
      span.textContent = check.checked ? x().openingHours.open : x().openingHours.closed;
    });
    toggleWrap.append(check, span);
    const startInput = document.createElement('input');
    startInput.type = 'time';
    startInput.value = cfg.start ?? '09:00';
    startInput.dataset.hoursStart = dayKey;
    startInput.setAttribute('aria-label', `${dayNames[dayKey]} ${x().openingHours.open}`);
    const endInput = document.createElement('input');
    endInput.type = 'time';
    endInput.value = cfg.end ?? '18:00';
    endInput.dataset.hoursEnd = dayKey;
    endInput.setAttribute('aria-label', `${dayNames[dayKey]} ${x().openingHours.close}`);
    row.append(label, toggleWrap, startInput, endInput);
    host.append(row);
  }
}

async function saveOpeningHours() {
  const days = {};
  for (const dayKey of WEEK_DAYS_ORDER) {
    const open = Boolean(document.querySelector(`[data-hours-day="${dayKey}"]`)?.checked);
    const start = document.querySelector(`[data-hours-start="${dayKey}"]`)?.value || '09:00';
    const end = document.querySelector(`[data-hours-end="${dayKey}"]`)?.value || '18:00';
    days[dayKey] = { open, start, end };
  }
  const slotMinutes = Number(byId('hours-slot-minutes')?.value || 30);
  const result = await api('/api/staff/opening-hours', { method: 'POST', body: { openingHours: { slotMinutes, days } } });
  if (!result.ok) {
    return setState('hours-message', x().openingHours.failed, 'error');
  }
  openingHours = result.openingHours;
  setState('hours-message', x().openingHours.saved, 'ok');
  renderDaySummary();
  renderSchedule();
  populateTimeSelect('quick-time', byId('quick-date')?.value || selectedDate || todayValue(), selectedSlotStartsAt);
}

// ---- Horaire ----
function renderSchedule() {
  const list = byId('schedule-list');
  const chips = byId('open-slot-chips');
  if (!list || !chips) return;
  const day = selectedDate || todayValue();
  text('schedule-date-title', torontoLongDay(day));
  const consultEntries = scheduleItems
    .filter((item) => item.booking && (allDates || appointmentDate(item.booking.startsAt) === day))
    .map((item) => ({ kind: 'consultation', sortAt: item.booking.startsAt, item }));
  const fuEntries = (scheduleFollowUps ?? [])
    .filter((item) => item.status === 'pending' && (allDates
      || (item.booking && appointmentDate(item.booking.startsAt) === day)
      || item.dueOn === day))
    .map((item) => ({
      kind: 'follow-up',
      sortAt: item.booking?.startsAt ?? item.scheduledAt ?? torontoEpoch(`${item.dueOn || day}T09:00`),
      item,
    }));
  const combined = [...consultEntries, ...fuEntries].sort((a, b) => a.sortAt - b.sortAt);
  list.replaceChildren();
  const nowMs = Date.now();
  for (const entry of combined) {
    const row = document.createElement('li');
    if (entry.kind === 'follow-up') {
      const fu = entry.item;
      row.className = 'appointment follow-up-entry';
      row.dataset.urgency = fu.urgency ?? 'non-urgent';
      if (fu.status === 'completed') row.dataset.status = 'completed';
      const time = document.createElement('span');
      time.className = 'slot-time';
      time.textContent = fu.booking ? torontoTime(fu.booking.startsAt) : (fu.scheduledAt ? torontoTime(fu.scheduledAt) : (fu.dueOn ?? '—'));
      const body = document.createElement('span');
      body.className = 'slot-body';
      const name = document.createElement('span');
      name.className = 'slot-name';
      const who = [fu.patientFirstName, fu.patientLastName].filter(Boolean).join(' ');
      const occ = fu.plannedCount > 1 && fu.occurrenceIndex ? ` (#${fu.occurrenceIndex}/${fu.plannedCount})` : '';
      name.textContent = who || (c().kind[fu.parentKind] ?? x().followUpPanel.itemBadge);
      const meta = document.createElement('span');
      meta.className = 'slot-meta';
      const fuBadge = document.createElement('span');
      fuBadge.className = 'channel-badge phone';
      fuBadge.textContent = `${x().followUpPanel.itemBadge}${occ}`;
      meta.append(fuBadge, document.createTextNode(' '), makeUrgencyPill(fu.urgency, fu.status));
      const desc = [fu.actType ? (x().followUpPanel.acts[fu.actType] ?? fu.actType) : null, fu.rxNumber ? `Rx ${fu.rxNumber}` : null]
        .filter(Boolean).join(' · ');
      if (desc) meta.append(document.createTextNode(` · ${desc}`));
      body.append(name, meta);
      const actions = document.createElement('span');
      actions.className = 'row appointment-actions';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'secondary';
      open.textContent = d().openCase;
      open.addEventListener('click', () => { void openCase(fu.consultationId); });
      actions.append(open);
      row.append(time, body, actions);
      list.append(row);
      continue;
    }
    const item = entry.item;
    const late = item.booking.endsAt < nowMs && ['submitted', 'booked'].includes(item.status);
    row.className = `appointment${late ? ' late' : ''}${item.status === 'completed' ? ' done' : ''}`;
    row.dataset.urgency = item.urgency ?? 'non-urgent';
    if (item.status === 'completed') row.dataset.status = 'completed';
    const time = document.createElement('span');
    time.className = 'slot-time';
    time.textContent = torontoTime(item.booking.startsAt);
    const body = document.createElement('span');
    body.className = 'slot-body';
    const name = document.createElement('span');
    name.className = 'slot-name';
    name.textContent = item.patientName ?? c().kind[item.kind] ?? c().kind.consultation;
    const meta = document.createElement('span');
    meta.className = 'slot-meta';
    const badge = document.createElement('span');
    badge.className = `channel-badge ${item.channel ?? 'web'}`;
    badge.textContent = channelLabel(item.channel);
    const state = document.createElement('span');
    state.className = 'state-badge';
    state.textContent = statusLabel(item.status);
    meta.append(badge, document.createTextNode(' '), state, document.createTextNode(' '), makeUrgencyPill(item.urgency, item.status));
    if (item.overdue) {
      const lateBadge = document.createElement('span');
      lateBadge.className = 'state-badge late';
      lateBadge.textContent = c().staff.care.overdue;
      meta.append(document.createTextNode(' '), lateBadge);
    }
    if (item.patientDescription) meta.append(document.createTextNode(` · ${item.patientDescription}`));
    body.append(name, meta);
    const actions = document.createElement('span');
    actions.className = 'row appointment-actions';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'secondary';
    open.textContent = d().openCase;
    open.addEventListener('click', () => { void openCase(item.id); });
    actions.append(open);
    row.append(time, body, actions);
    list.append(row);
  }
  show('schedule-empty', combined.length === 0);

  // Open windows derived from pharmacy opening hours, clicking prefills Nouveau suivi time.
  chips.replaceChildren();
  const { slots } = generateAvailableSlots(day);
  for (const slot of slots) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = torontoTime(slot.startsAt);
    chip.setAttribute('aria-pressed', String(selectedSlotStartsAt === slot.startsAt));
    chip.addEventListener('click', () => {
      selectedSlotStartsAt = slot.startsAt;
      if (byId('quick-date')) byId('quick-date').value = day;
      populateTimeSelect('quick-time', day, slot.startsAt);
      renderSchedule();
    });
    chips.append(chip);
  }
  show('open-slot-row', slots.length > 0);

  const appointments = consultEntries.map((e) => e.item);
  const late = appointments.filter((item) => item.booking.endsAt < nowMs && ['submitted', 'booked'].includes(item.status)).length;
  const next = appointments.find((item) => item.booking.startsAt >= nowMs && ['submitted', 'booked'].includes(item.status));
  const channelCount = (channel) => appointments.filter((item) => item.channel === channel).length;
  text('schedule-summary', `${appointments.length} ${d().summary.consultations} · `
    + `${x().approaches.counter} ${channelCount('counter')} · ${x().approaches.phone} ${channelCount('phone')} · ${x().approaches.web} ${channelCount('web')}`);
  text('schedule-next', `${d().summary.late} (${late}) · ${next
    ? `${d().summary.next}: ${torontoTime(next.booking.startsAt)} ${next.patientName ?? ''}`.trim()
    : d().summary.none}`);
}

function renderHistory() {
  const body = byId('history-table');
  if (!body) return;
  body.replaceChildren();
  const sorted = [...scheduleItems].sort((left, right) => String(right.submittedAt ?? right.updatedAt ?? '').localeCompare(String(left.submittedAt ?? left.updatedAt ?? '')));
  for (const item of sorted) {
    const row = document.createElement('tr');
    row.dataset.urgency = item.urgency ?? 'non-urgent';
    if (item.status === 'completed') row.dataset.status = 'completed';
    const who = document.createElement('td');
    const name = document.createElement('strong');
    name.textContent = item.patientName ?? c().kind[item.kind] ?? c().kind.consultation;
    who.append(name, document.createTextNode(' '), makeUrgencyPill(item.urgency, item.status));
    if (item.patientDescription) who.append(document.createElement('span'), document.createTextNode(` ${item.patientDescription}`));
    const when = document.createElement('td');
    when.textContent = item.booking
      ? `${torontoLongDay(appointmentDate(item.booking.startsAt))} · ${torontoTimeRange(item.booking.startsAt, item.booking.endsAt)}`
      : submittedLabel(item.submittedAt ?? item.updatedAt ?? item.createdAt);
    const channel = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `channel-badge ${item.channel ?? 'web'}`;
    badge.textContent = channelLabel(item.channel);
    channel.append(badge);
    const status = document.createElement('td');
    status.textContent = statusLabel(item.status);
    const actions = document.createElement('td');
    actions.className = 'row';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'secondary';
    open.textContent = c().list.open;
    open.addEventListener('click', () => { void openCase(item.id); });
    // Suivi opens the same dossier at the follow-up form: one destination, a different intent.
    const follow = document.createElement('button');
    follow.type = 'button';
    follow.className = 'secondary';
    follow.textContent = c().workflows.followUp;
    follow.addEventListener('click', () => {
      void openCase(item.id).then(() => {
        byId('followup-due')?.scrollIntoView?.({ block: 'center' });
        byId('followup-due')?.focus?.();
      });
    });
    const print = document.createElement('button');
    print.type = 'button';
    print.className = 'secondary';
    print.textContent = d().history.print;
    print.addEventListener('click', () => {
      window.open(`/consultation/impression/${encodeURIComponent(item.id)}`, '_blank', 'noopener');
    });
    actions.append(open, follow, print);
    row.append(who, when, channel, status, actions);
    body.append(row);
  }
  show('history-empty', sorted.length === 0);
}

function openWaiting() {
  const dialog = byId('waiting-dialog');
  if (!dialog) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  void loadQueue();
  byId('waiting-title')?.focus?.();
}

function closeWaiting() {
  const dialog = byId('waiting-dialog');
  if (!dialog) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

// ---- Nouveau suivi (sidebar) & Modales d'ajout (Comptoir / Téléphone / Mode assisté) ----
function resetQuick() {
  for (const id of ['quick-first-name', 'quick-last-name', 'quick-phone', 'quick-ramq', 'quick-rx', 'quick-rx-ref', 'quick-initials', 'quick-notes']) {
    if (byId(id)) byId(id).value = '';
  }
  if (byId('quick-act-type')) byId('quick-act-type').value = 'suivi-clinique';
  if (byId('quick-urgency')) byId('quick-urgency').value = 'non-urgent';
  if (byId('quick-interval')) byId('quick-interval').value = '14';
  if (byId('quick-count')) byId('quick-count').value = '1';
  quickDob = '';
  quickSex = '';
  byId('quick-dob-choices')?.replaceChildren();
  if (byId('quick-dob-hint')) byId('quick-dob-hint').textContent = '';
  selectedSlotStartsAt = 0;
  const day = selectedDate || todayValue();
  if (byId('quick-date')) byId('quick-date').value = day;
  populateTimeSelect('quick-time', day);
}

async function quickFollowUpSave() {
  const firstName = byId('quick-first-name')?.value.trim() ?? '';
  const lastName = byId('quick-last-name')?.value.trim() ?? '';
  const phone = byId('quick-phone')?.value.trim() ?? '';
  if (!firstName || !lastName || !phone) {
    return setState('quick-message', x().followUpPanel.missingRequired, 'error');
  }
  const btn = byId('quick-save');
  if (btn) btn.disabled = true;
  try {
    setState('quick-message', '');
    const day = byId('quick-date')?.value || selectedDate || todayValue();
    const rawTime = byId('quick-time')?.value;
    const scheduledAt = rawTime ? Number(rawTime) : null;
    const plannedCount = Number(byId('quick-count')?.value || 1);
    const intervalDays = plannedCount > 1 ? Number(byId('quick-interval')?.value || 14) : Number(byId('quick-interval')?.value || 14);
    const body = {
      locale: lang,
      firstName,
      lastName,
      phone,
      ramq: byId('quick-ramq')?.value.trim() || null,
      rxNumber: byId('quick-rx')?.value.trim() || null,
      rxRef: byId('quick-rx-ref')?.value.trim() || null,
      actType: byId('quick-act-type')?.value || 'suivi-clinique',
      urgency: byId('quick-urgency')?.value || 'non-urgent',
      firstDueOn: day,
      intervalDays,
      plannedCount,
      initials: byId('quick-initials')?.value.trim() || null,
      note: byId('quick-notes')?.value.trim() || null,
      ...(scheduledAt ? { scheduledAt } : {}),
    };
    const result = await api('/api/staff/follow-ups', { method: 'POST', body });
    if (!result.ok) {
      return setState('quick-message', writeFailed(result, x().followUpPanel.failed), 'error');
    }
    resetQuick();
    selectedDate = day;
    if (byId('staff-date')) byId('staff-date').value = selectedDate;
    await Promise.all([loadQueue(), loadBlocks(), loadMonth({ syncToSelected: false }), loadBadge()]);
    setState('quick-message', x().followUpPanel.created, 'ok');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function showDialog(dialog, showFlag) {
  if (!dialog) return;
  if (showFlag) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  } else {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }
}

function openConsultationModal(mode) {
  createMode = mode === 'phone' ? 'phone' : 'counter';
  const cm = x().consultationModal;
  text('create-title', createMode === 'phone' ? cm.phoneTitle : cm.counterTitle);
  text('create-submit', createMode === 'phone' ? cm.savePhone : cm.saveCounter);
  for (const id of ['create-first-name', 'create-last-name', 'create-phone', 'create-ramq', 'create-reason']) {
    if (byId(id)) byId(id).value = '';
  }
  if (byId('create-urgency')) byId('create-urgency').value = 'non-urgent';
  const day = selectedDate || todayValue();
  if (byId('create-date')) byId('create-date').value = day;
  populateTimeSelect('create-time', day);
  lastCreatedUrl = '';
  show('create-link-box', false);
  setState('create-message', '');
  showDialog(byId('consultation-dialog'), true);
  byId('create-first-name')?.focus();
}

async function submitConsultationModal() {
  const cm = x().consultationModal;
  const firstName = byId('create-first-name')?.value.trim() ?? '';
  const lastName = byId('create-last-name')?.value.trim() ?? '';
  const phone = byId('create-phone')?.value.trim() ?? '';
  if (!firstName || !lastName || !phone) {
    return setState('create-message', cm.missingRequired, 'error');
  }
  const btn = byId('create-submit');
  if (btn) btn.disabled = true;
  try {
    const ramq = byId('create-ramq')?.value.trim() ?? '';
    const reason = byId('create-reason')?.value.trim() ?? '';
    const rawTime = byId('create-time')?.value;
    const startsAt = rawTime ? Number(rawTime) : null;
    const body = {
      locale: lang,
      kind: 'consultation',
      channel: createMode,
      urgency: byId('create-urgency')?.value || 'non-urgent',
      publicAnswers: reason ? { reason } : {},
      privateAnswers: {
        firstName, lastName, fullName: `${firstName} ${lastName}`, phone,
        ...(ramq ? { ramq: ramq.toUpperCase() } : {}),
      },
      ...(startsAt ? { startsAt } : {}),
    };
    const created = await api('/api/staff/cases', { method: 'POST', body });
    if (!created.ok) {
      return setState('create-message', writeFailed(created, d().quick.failed), 'error');
    }
    const invitation = await api(`/api/staff/consultations/${created.consultation.id}/invitations`, { method: 'POST', body: {} });
    selectedDate = byId('create-date')?.value || selectedDate || todayValue();
    if (byId('staff-date')) byId('staff-date').value = selectedDate;
    await Promise.all([loadQueue(), loadBlocks(), loadMonth({ syncToSelected: false }), loadBadge()]);
    if (createMode === 'phone' && invitation.ok) {
      lastCreatedUrl = invitation.url;
      text('create-link-value', invitation.url);
      show('create-link-box', true);
      setState('create-message', d().quick.created, 'ok');
      return;
    }
    showDialog(byId('consultation-dialog'), false);
    await openCase(created.consultation.id);
    if (invitation.ok) {
      showInvitation(invitation);
      byId('invitation-output')?.scrollIntoView?.({ block: 'center' });
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

function setAllTriage(val) {
  for (const item of document.querySelectorAll('#assisted-triage-grid .collecte-item')) {
    for (const btn of item.querySelectorAll('button[data-val]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.val === val));
    }
  }
}

function openAssistedModal() {
  for (const id of ['assisted-first-name', 'assisted-last-name', 'assisted-phone', 'assisted-ramq', 'assisted-dob', 'assisted-weight', 'assisted-height', 'assisted-reason', 'assisted-sbp', 'assisted-dbp', 'assisted-pulse', 'assisted-glycemia', 'assisted-note']) {
    if (byId(id)) byId(id).value = '';
  }
  if (byId('assisted-sex')) byId('assisted-sex').value = '';
  if (byId('assisted-urgency')) byId('assisted-urgency').value = 'non-urgent';
  if (byId('assisted-consent')) byId('assisted-consent').checked = false;
  for (const btn of document.querySelectorAll('#assisted-triage-grid button[data-val]')) {
    btn.setAttribute('aria-pressed', 'false');
  }
  const day = selectedDate || todayValue();
  if (byId('assisted-date')) byId('assisted-date').value = day;
  populateTimeSelect('assisted-time', day);
  setState('assisted-message', '');
  showDialog(byId('assisted-dialog'), true);
  byId('assisted-first-name')?.focus();
}

async function submitAssistedModal() {
  const firstName = byId('assisted-first-name')?.value.trim() ?? '';
  const lastName = byId('assisted-last-name')?.value.trim() ?? '';
  const phone = byId('assisted-phone')?.value.trim() ?? '';
  const sex = byId('assisted-sex')?.value ?? '';
  const dob = byId('assisted-dob')?.value ?? '';
  const reason = byId('assisted-reason')?.value.trim() ?? '';
  const consent = Boolean(byId('assisted-consent')?.checked);
  if (!firstName || !lastName || !phone || !sex || !dob || !reason) {
    return setState('assisted-message', d().quick.needName, 'error');
  }
  if (!consent) {
    return setState('assisted-message', c().assist.consentLabel, 'error');
  }
  const triageValue = (key) => {
    const pressed = document.querySelector(`#assisted-triage-grid [data-triage-key="${key}"] button[aria-pressed="true"]`);
    return pressed?.dataset?.val || null;
  };
  const btn = byId('assisted-submit');
  if (btn) btn.disabled = true;
  try {
    const ramq = byId('assisted-ramq')?.value.trim() ?? '';
    const weight = byId('assisted-weight')?.value ? Number(byId('assisted-weight').value) : undefined;
    const height = byId('assisted-height')?.value ? Number(byId('assisted-height').value) : undefined;
    const privateAnswers = {
      firstName, lastName, fullName: `${firstName} ${lastName}`, phone, sex, dateOfBirth: dob,
      ...(ramq ? { ramq: ramq.toUpperCase() } : {}),
      ...(Number.isFinite(weight) ? { weightKg: weight } : {}),
      ...(Number.isFinite(height) ? { heightCm: height } : {}),
      ...(triageValue('allergies') === 'no' ? { allergies: 'Aucune' } : {}),
      ...(triageValue('intolerances') === 'no' ? { intolerances: 'Aucune' } : {}),
      ...(triageValue('pregnant') ? { pregnant: triageValue('pregnant') } : {}),
      ...(triageValue('breastfeeding') ? { breastfeeding: triageValue('breastfeeding') } : {}),
    };
    const publicAnswers = {
      reason,
      ...(triageValue('alreadyConsulted') ? { alreadyConsulted: triageValue('alreadyConsulted') } : {}),
      ...(triageValue('familyDoctorAware') ? { familyDoctorAware: triageValue('familyDoctorAware') } : {}),
    };
    const rawTime = byId('assisted-time')?.value;
    const startsAt = rawTime ? Number(rawTime) : null;
    const created = await api('/api/staff/cases', {
      method: 'POST',
      body: {
        locale: lang,
        kind: 'consultation',
        channel: 'counter',
        urgency: byId('assisted-urgency')?.value || 'non-urgent',
        publicAnswers,
        privateAnswers,
        ...(startsAt ? { startsAt } : {}),
      },
    });
    if (!created.ok) {
      return setState('assisted-message', writeFailed(created, d().quick.failed), 'error');
    }
    const id = created.consultation.id;
    await api(`/api/staff/consultations/${id}/assisted-submit`, {
      method: 'POST',
      body: {
        revision: created.consultation.revision,
        publicAnswers,
        privateAnswers,
        operationId: crypto.randomUUID(),
        consentDetails: { collection: true, retention: true },
      },
    });
    const note = byId('assisted-note')?.value.trim();
    if (note) {
      await api(`/api/staff/consultations/${id}/notes`, { method: 'POST', body: { body: note } });
    }
    const sbp = Number(byId('assisted-sbp')?.value);
    const dbp = Number(byId('assisted-dbp')?.value);
    const pulse = Number(byId('assisted-pulse')?.value);
    const glycemia = Number(byId('assisted-glycemia')?.value);
    if (Number.isFinite(sbp) && sbp > 0 && Number.isFinite(dbp) && dbp > 0) {
      await api(`/api/staff/consultations/${id}/vitals`, {
        method: 'POST',
        body: { kind: 'blood-pressure', measuredOn: todayValue(), sbp, dbp, ...(Number.isFinite(pulse) && pulse > 0 ? { pulse } : {}) },
      });
    }
    if (Number.isFinite(glycemia) && glycemia > 0) {
      await api(`/api/staff/consultations/${id}/vitals`, {
        method: 'POST',
        body: { kind: 'glycemia', measuredOn: todayValue(), glycemia },
      });
    }
    selectedDate = byId('assisted-date')?.value || selectedDate || todayValue();
    if (byId('staff-date')) byId('staff-date').value = selectedDate;
    await Promise.all([loadQueue(), loadBlocks(), loadMonth({ syncToSelected: false }), loadBadge()]);
    showDialog(byId('assisted-dialog'), false);
    await openCase(id);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---- month calendar ----
function monthStart(day) {
  return `${day.slice(0, 7)}-01`;
}

async function loadMonth({ syncToSelected = false } = {}) {
  const day = selectedDate || todayValue();
  if (syncToSelected || !monthCursor) monthCursor = monthStart(day);
  const month = monthCursor;
  renderMonth(null);
  const result = await api(`/api/calendar/staff/month?month=${encodeURIComponent(month.slice(0, 7))}`);
  if (!result.ok) {
    setState('month-message', result.code === 'unauthenticated' ? '' : c().calendar.loadError, 'error');
    renderMonth(new Map());
    return;
  }
  setState('month-message', '');
  renderMonth(new Map((result.days ?? []).map((entry) => [entry.day, entry.count])));
}

function renderMonth(counts) {
  const grid = byId('month-grid');
  if (!grid) return;
  const day = selectedDate || todayValue();
  const cursor = monthCursor || monthStart(day);
  const [year, month] = cursor.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1, 16));
  const offset = (first.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  // 16:00 UTC is midday in Toronto: formatting the 1st at 00:00 UTC named the previous month.
  text('month-title', new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: TORONTO }).format(first));
  grid.replaceChildren();
  for (let index = 0; index < offset; index += 1) {
    const blank = document.createElement('span');
    blank.className = 'month-day blank';
    grid.append(blank);
  }
  for (let number = 1; number <= daysInMonth; number += 1) {
    const value = `${year}-${String(month).padStart(2, '0')}-${String(number).padStart(2, '0')}`;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'month-day';
    button.textContent = String(number);
    button.setAttribute('aria-pressed', String(value === day));
    button.setAttribute('aria-label', new Intl.DateTimeFormat(lang, { dateStyle: 'full', timeZone: TORONTO }).format(new Date(Date.UTC(year, month - 1, number, 16))));
    const count = counts?.get(value) ?? 0;
    if (count > 0) {
      const pill = document.createElement('span');
      pill.className = 'pill';
      pill.textContent = String(count);
      button.append(pill);
    }
    button.addEventListener('click', () => {
      selectedDate = value;
      if (byId('staff-date')) byId('staff-date').value = value;
      setView('schedule');
      void Promise.all([loadBlocks(), loadMonth()]);
    });
    grid.append(button);
  }
}

function shiftMonth(delta) {
  const cursor = monthCursor || monthStart(selectedDate || todayValue());
  const [year, month] = cursor.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1 + delta, 1));
  monthCursor = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`;
  void loadMonth({ syncToSelected: false });
}

// ---- patients view ----
let patientRows = [];

async function loadPatients() {
  const result = await api('/api/staff/patients');
  if (!result.ok) {
    setState('patients-message', result.code === 'unauthenticated' ? '' : d().patients.failed, 'error');
    return;
  }
  setState('patients-message', '');
  patientRows = result.patients ?? [];
  renderPatients();
}

function renderPatients() {
  const list = byId('patients-list');
  if (!list) return;
  const needle = (byId('patients-search')?.value ?? '').trim().toLowerCase();
  list.replaceChildren();
  const rows = patientRows.filter((row) => !needle
    || [row.fullName, row.dateOfBirth, row.phone].join(' ').toLowerCase().includes(needle));
  for (const row of rows) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    const name = document.createElement('span');
    name.className = 'patient-name';
    name.textContent = row.fullName || d().patients.unnamed;
    const meta = document.createElement('span');
    meta.className = 'patient-meta';
    const latest = row.cases?.[0];
    meta.textContent = [
      row.dateOfBirth, row.phone, `${row.caseCount} ${d().patients.cases}`,
      latest ? `${statusLabel(latest.status)} · ${channelLabel(latest.channel)}` : '',
    ].filter(Boolean).join(' · ');
    label.append(name, meta);
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'secondary';
    open.textContent = c().list.open;
    open.addEventListener('click', () => {
      if (latest) void openCase(latest.id);
    });
    item.append(label, open);
    list.append(item);
  }
  show('patients-empty', rows.length === 0);
}

// ---- dossier: patient context, rail, vitals, clinical, preview, documents ----
async function loadPatientContext(consultationId) {
  const result = await api('/api/staff/patients');
  patientContext = result.ok ? (result.patients ?? []).find((row) => (row.cases ?? []).some((entry) => entry.id === consultationId)) ?? null : null;
  renderPatientHistory();
  renderPatientOptions(result.ok ? (result.patients ?? []) : [], patientContext?.patientId ?? current?.consultation.patientId ?? '');
  // Splitting only makes sense for a case that carries a RAMQ association (the one automatic link).
  // The keyed tag is the non-sensitive equivalent of the normalized value on an encrypted database.
  const splittable = Boolean(current?.consultation?.ramqLinked ?? current?.consultation?.ramqNormalized);
  show('patient-link-split', splittable);
  show('patient-link-split-note', splittable);
  const split = byId('patient-link-split');
  if (split) { split.textContent = d().dossier.split; split.disabled = false; }
  // Patient-rights actions are pharmacist-only; the server refuses them for a technician as well.
  show('rights-section', isPharmacist());
  if (isPharmacist()) void loadHolds();
}

// The dossier association is an explicit staff decision. Matching identity fields are only shown as
// candidates; nothing is merged automatically and no RAMQ is ever used as the identifier.
function renderPatientOptions(patients, currentPatientId) {
  const select = byId('patient-link-select');
  if (!select) return;
  select.replaceChildren();
  const blank = document.createElement('option');
  blank.value = '';
  blank.textContent = d().dossier.linkChoose;
  select.append(blank);
  for (const row of patients) {
    if (row.patientId === currentPatientId) continue;
    const option = document.createElement('option');
    option.value = row.patientId;
    option.textContent = [
      row.fullName || d().patients.unnamed,
      row.dateOfBirth,
      `${row.caseCount} ${d().patients.cases}`,
    ].filter(Boolean).join(' · ');
    select.append(option);
  }
}

async function associatePatient() {
  if (!current) return;
  const patientId = byId('patient-link-select').value;
  if (!patientId) return setState('patient-link-message', d().dossier.linkChoose, 'error');
  const result = await api(`/api/staff/consultations/${current.consultation.id}/patient`, {
    method: 'POST', body: { patientId },
  });
  if (!result.ok) {
    return setState('patient-link-message', result.code === 'patient-not-found'
      ? d().dossier.linkMissing : writeFailed(result, d().dossier.linkFailed), 'error');
  }
  setState('patient-link-message', d().dossier.linkSaved, 'ok');
  await refreshCase();
  await loadPatientContext(current.consultation.id);
}

async function splitPatient() {
  if (!current) return;
  if (!window.confirm(d().dossier.splitConfirm)) return;
  const button = byId('patient-link-split');
  if (button) button.disabled = true;
  try {
    const result = await api(`/api/staff/consultations/${current.consultation.id}/patient/split`, {
      method: 'POST', body: {},
    });
    if (!result.ok) return setState('patient-link-message', writeFailed(result, d().dossier.splitFailed), 'error');
    setState('patient-link-message', d().dossier.splitDone, 'ok');
    await refreshCase();
    await loadPatientContext(current.consultation.id);
  } finally {
    if (button) button.disabled = false;
  }
}

function renderPatientHistory() {
  const list = byId('patient-history');
  if (!list) return;
  list.replaceChildren();
  const cases = patientContext?.cases ?? [];
  text('patient-history-count', patientContext
    ? `${d().dossier.historyCount} (${patientContext.caseCount})`
    : d().dossier.historyCount);
  for (const entry of cases) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = `${entry.at ? submittedLabel(entry.at) : ''} · ${statusLabel(entry.status)} · ${channelLabel(entry.channel)}`
      + (current && entry.id === current.consultation.id ? ` · ${d().dossier.current}` : '');
    button.addEventListener('click', () => { void openCase(entry.id); });
    item.append(button);
    list.append(item);
  }
  show('patient-history-empty', cases.length === 0);
}

function renderSession(payload) {
  const consultation = payload.consultation;
  const meta = consultation.clinicalMeta ?? {};
  const host = byId('session-summary');
  host.replaceChildren();
  const add = (label, value) => {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value || '—';
    host.append(dt, dd);
  };
  add(d().dossier.channel, channelLabel(consultation.channel));
  add(d().dossier.date, consultation.submittedAt ? submittedLabel(consultation.submittedAt) : submittedLabel(consultation.updatedAt));
  add(d().dossier.tech, meta.techInitials ?? '');
  add(d().dossier.pharm, meta.pharmInitials ?? '');
  add(d().dossier.techDone, meta.techComplete ? d().yes : d().no);
  add(d().dossier.pharmDone, meta.pharmComplete ? d().yes : d().no);
  // Staff-assisted submission is named as such: the answers were entered by this staff member with
  // the patient, and the record says so instead of implying patient-entered text.
  if (consultation.assistedBy) {
    add(d().dossier.assistedBy, `${consultation.assistedBy}${consultation.assistedAt ? ` · ${submittedLabel(consultation.assistedAt)}` : ''}`);
  }
  // Consent is an explicit, stored statement about the pharmacy record: it is never implied by
  // opening the dossier and the wording never promises deletion.
  const consent = consultation.consent;
  text('consent-box', consent
    ? `${d().dossier.consentRecorded} ${consent.consentedAt ?? ''}`
    : d().dossier.consentNote);
  const collection = byId('consent-collection');
  const retention = byId('consent-retention');
  const ai = byId('consent-ai');
  if (collection) collection.checked = consent?.collection === true;
  if (retention) retention.checked = consent?.recordRetention === true;
  if (ai) ai.checked = consent?.deidentifiedAiHelp === true;
}

function renderDocuments(payload) {
  const list = byId('documents-list');
  if (!list) return;
  list.replaceChildren();
  // `entry`, never `document`: naming the loop variable `document` shadows the DOM global and made
  // every document list crash in a real browser while the server-side tests stayed green.
  for (const entry of payload.documents ?? []) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${entry.filename} · ${Math.ceil(entry.sizeBytes / 1024)} ${d().dossier.kb}`
      + `${entry.contextNote ? ` · ${entry.contextNote}` : ''}`;
    const actions = document.createElement('span');
    actions.className = 'row';
    const download = document.createElement('a');
    download.className = 'button secondary';
    download.href = `/consultation/api/staff/consultations/${payload.consultation.id}/documents/${entry.id}`;
    download.textContent = d().dossier.download;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary';
    remove.textContent = d().dossier.remove;
    remove.addEventListener('click', () => { void removeDocument(entry.id); });
    actions.append(download, remove);
    item.append(label, actions);
    list.append(item);
  }
  show('documents-empty', (payload.documents ?? []).length === 0);
}

function renderVitals(payload) {
  const list = byId('vitals-list');
  if (!list) return;
  list.replaceChildren();
  for (const vital of payload.vitals ?? []) {
    const item = document.createElement('li');
    const value = document.createElement('span');
    value.className = 'vital-value';
    value.textContent = vital.kind === 'blood-pressure'
      ? `TA ${vital.sbp}${vital.dbp ? `/${vital.dbp}` : ''} mmHg${vital.pulse ? ` · ${vital.pulse}/min` : ''}`
      : `${vital.glycemia} mmol/L`;
    const meta = document.createElement('span');
    meta.className = 'muted small';
    meta.textContent = [vital.measuredOn, vital.note, vital.actor].filter(Boolean).join(' · ');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary small';
    remove.textContent = d().vitals.remove;
    remove.addEventListener('click', () => { void removeVital(vital.id); });
    item.append(value, meta, remove);
    list.append(item);
  }
  show('vitals-empty', (payload.vitals ?? []).length === 0);
}

function renderClinical(payload) {
  const calculations = payload.calculations ?? {};
  const meta = payload.consultation.clinicalMeta ?? {};
  text('calc-age', calculations.age ?? '—');
  text('calc-age-hint', calculations.age === null || calculations.age === undefined ? d().clinical.ageRequired : '');
  text('calc-sex', calculations.sex ? (c().enum?.sex?.[calculations.sex] ?? calculations.sex) : '—');
  text('calc-dfge', calculations.dfge?.value ? `${calculations.dfge.value} ${calculations.dfge.unit ?? ''}`.trim() : '—');
  text('calc-clcr', calculations.clcr?.value ? `${calculations.clcr.value} ${calculations.clcr.unit}` : '—');
  text('calc-clcr-hint', calculations.clcr?.value
    ? d().clinical.clcrLimits
    : d().clinical.clcrMissing);
  text('calc-frs', calculations.frs?.score !== null && calculations.frs?.score !== undefined
    ? `${calculations.frs.score} % · ${d().clinical.categories[calculations.frs.category] ?? calculations.frs.category}`
    : '—');
  text('calc-frs-hint', calculations.frs?.score === null || calculations.frs?.score === undefined
    ? ((calculations.frs?.missing ?? []).includes('model-not-acknowledged')
      ? d().clinical.frsAckRequired : d().clinical.frsMissing)
    : d().clinical.frsModelNote);
  if (byId('meta-conditions')) byId('meta-conditions').value = (meta.conditions ?? []).join(', ');
  if (byId('meta-meds')) byId('meta-meds').value = meta.meds ?? '';
  if (byId('meta-interpretation')) byId('meta-interpretation').value = meta.interpretation ?? '';
  if (byId('meta-tech')) byId('meta-tech').value = meta.techInitials ?? '';
  if (byId('meta-pharm')) byId('meta-pharm').value = meta.pharmInitials ?? '';
  if (byId('meta-tech-complete')) byId('meta-tech-complete').checked = meta.techComplete === true;
  if (byId('meta-pharm-complete')) byId('meta-pharm-complete').checked = meta.pharmComplete === true;
  if (byId('meta-hta')) byId('meta-hta').value = ['yes', 'no'].includes(meta.bpTreatmentStatus) ? meta.bpTreatmentStatus : '';
  if (byId('meta-frs-ack')) byId('meta-frs-ack').checked = meta.frsModelAcknowledged === true;
  if (byId('meta-smoker')) {
    byId('meta-smoker').value = typeof meta.smoker === 'boolean' ? (meta.smoker ? 'yes' : 'no') : '';
  }
}

function clearPreviewState() {
  previewState = null;
  if (byId('preview-text')) text('preview-text', d().preview.unavailable);
  setState('preview-message', '');
}

async function loadPreview() {
  if (!current) return;
  const originCaseId = current.consultation.id;
  const originCaseToken = caseToken;
  const originSessionToken = sessionToken;
  const result = await api(`/api/staff/consultations/${originCaseId}/preview`);
  if (!isActiveCaseSession(originCaseId, originCaseToken, originSessionToken)) return;
  if (!result.ok) {
    clearPreviewState();
    return;
  }
  previewState = {
    caseId: originCaseId,
    caseToken: originCaseToken,
    sessionToken: originSessionToken,
    preview: result.preview,
    deidentifiedPreview: result.deidentifiedPreview,
  };
  text('preview-text', result.preview);
  text('dkg-text', d().preview.dkgDisabled);
  setState('preview-message', '');
}

async function copyPreview(deidentified) {
  if (!previewState || !isActiveCaseSession(
    previewState.caseId, previewState.caseToken, previewState.sessionToken,
  )) {
    clearPreviewState();
    return;
  }
  const {
    caseId: originCaseId,
    caseToken: originCaseToken,
    sessionToken: originSessionToken,
    preview,
    deidentifiedPreview,
  } = previewState;
  const value = deidentified ? deidentifiedPreview : preview;
  try {
    await navigator.clipboard.writeText(value);
    if (!isActiveCaseSession(originCaseId, originCaseToken, originSessionToken)) return;
    setState('preview-message', d().preview.copied, 'ok');
  } catch {
    if (!isActiveCaseSession(originCaseId, originCaseToken, originSessionToken)) return;
    setState('preview-message', d().preview.copyFailed, 'error');
  }
}

async function saveClinicalMeta() {
  if (!current) return;
  const meta = {
    conditions: byId('meta-conditions').value.split(',').map((value) => value.trim()).filter(Boolean),
    meds: byId('meta-meds').value.trim(),
    interpretation: byId('meta-interpretation').value.trim(),
    techInitials: byId('meta-tech').value.trim().toUpperCase(),
    pharmInitials: byId('meta-pharm').value.trim().toUpperCase(),
    techComplete: byId('meta-tech-complete').checked,
    pharmComplete: byId('meta-pharm-complete').checked,
    frsModelAcknowledged: byId('meta-frs-ack').checked === true,
  };
  // An unanswered treatment status is stored as unanswered: treating blank as "untreated" would pick
  // the Framingham column for the pharmacist.
  const hta = byId('meta-hta').value;
  if (hta === 'yes' || hta === 'no') meta.bpTreatmentStatus = hta;
  const smoker = byId('meta-smoker').value;
  if (smoker) meta.smoker = smoker === 'yes';
  const result = await api(`/api/staff/consultations/${current.consultation.id}/clinical-meta`, {
    method: 'POST', body: { clinicalMeta: meta },
  });
  if (!result.ok) return setState('meta-message', writeFailed(result, d().clinical.failed), 'error');
  setState('meta-message', d().clinical.saved, 'ok');
  await refreshCase();
}

async function addVital() {
  if (!current) return;
  const kind = byId('vital-kind').value;
  const body = {
    kind,
    measuredOn: byId('vital-date').value || (selectedDate || todayValue()),
    note: byId('vital-note').value.trim() || undefined,
  };
  if (kind === 'blood-pressure') {
    body.sbp = Number(byId('vital-sbp').value);
    if (byId('vital-dbp').value) body.dbp = Number(byId('vital-dbp').value);
    if (byId('vital-pulse').value) body.pulse = Number(byId('vital-pulse').value);
  } else {
    body.glycemia = Number(byId('vital-glycemia').value);
  }
  const result = await api(`/api/staff/consultations/${current.consultation.id}/vitals`, { method: 'POST', body });
  if (!result.ok) return setState('vital-message', writeFailed(result, d().vitals.invalid), 'error');
  setState('vital-message', '');
  for (const id of ['vital-sbp', 'vital-dbp', 'vital-pulse', 'vital-glycemia', 'vital-note']) byId(id).value = '';
  await refreshCase();
}

async function removeVital(vitalId) {
  if (!current) return;
  if (!window.confirm(d().vitals.confirm)) return;
  const result = await api(`/api/staff/consultations/${current.consultation.id}/vitals/${vitalId}/remove`, { method: 'POST', body: {} });
  if (!result.ok) return setState('vital-message', writeFailed(result, d().vitals.invalid), 'error');
  await refreshCase();
}

async function saveConsent() {
  if (!current) return;
  const consent = {
    collection: byId('consent-collection').checked,
    recordRetention: byId('consent-retention').checked,
    deidentifiedAiHelp: byId('consent-ai').checked,
  };
  const result = await api(`/api/staff/consultations/${current.consultation.id}/clinical-meta`, {
    method: 'POST', body: { consent },
  });
  if (!result.ok) return setState('consent-message', writeFailed(result, d().dossier.consentFailed), 'error');
  setState('consent-message', d().dossier.consentSaved, 'ok');
  await refreshCase();
}

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result ?? '');
      resolve(value.includes(',') ? value.slice(value.indexOf(',') + 1) : value);
    };
    reader.onerror = () => reject(new Error('read-failed'));
    reader.readAsDataURL(file);
  });
}

async function uploadDocument() {
  if (!current) return;
  const file = byId('document-file').files?.[0];
  if (!file) return setState('document-message', d().dossier.chooseFile, 'error');
  if (file.size > 2 * 1024 * 1024) return setState('document-message', d().dossier.fileTooBig, 'error');
  const allowed = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/plain'];
  if (!allowed.includes(file.type)) return setState('document-message', d().dossier.badType, 'error');
  let dataBase64;
  try {
    dataBase64 = await readFileBase64(file);
  } catch {
    return setState('document-message', d().dossier.uploadFailed, 'error');
  }
  const result = await api(`/api/staff/consultations/${current.consultation.id}/documents`, {
    method: 'POST',
    body: { filename: file.name, mimeType: file.type, dataBase64, contextNote: byId('document-note').value.trim() || undefined },
  });
  byId('document-file').value = '';
  byId('document-note').value = '';
  if (!result.ok) {
    const message = result.code === 'document-type-refused' ? d().dossier.badType
      : result.code === 'document-too-large' ? d().dossier.fileTooBig
        : result.code === 'document-content-refused' ? d().dossier.badContent
          : result.code === 'document-limit' ? d().dossier.documentLimit
            : result.code === 'document-storage-full' ? d().dossier.documentFull
              : writeFailed(result, d().dossier.uploadFailed);
    return setState('document-message', message, 'error');
  }
  setState('document-message', d().dossier.uploaded, 'ok');
  await refreshCase();
}

async function removeDocument(documentId) {
  if (!current) return;
  if (!window.confirm(d().dossier.removeConfirm)) return;
  const result = await api(`/api/staff/consultations/${current.consultation.id}/documents/${documentId}/remove`, { method: 'POST', body: {} });
  if (!result.ok) return setState('document-message', writeFailed(result, d().dossier.uploadFailed), 'error');
  await refreshCase();
}

let applySplitterHeight = null;

function setupSplitter() {
  const splitter = byId('splitter');
  const panel = byId('quick-panel');
  const calendar = byId('month-calendar');
  const sidebar = splitter?.closest('.right-sidebar') ?? panel?.parentElement ?? null;
  if (!splitter || !panel) return;
  const bounds = () => {
    // The month panel keeps its own minimum; the quick panel may grow into the remaining space.
    const available = sidebar?.clientHeight ? sidebar.clientHeight - 220 : 720;
    return { min: 160, max: Math.max(240, Math.min(900, available)) };
  };
  // The splitter owns the quick-panel height; the month calendar takes the rest of the sidebar in the
  // same gesture. Both are real flex children, so resizing one resizes the other.
  const apply = (height) => {
    // Below 1180px the sidebar stacks under the schedule; there is no splitter to feed.
    if (window.matchMedia('(max-width: 1180px)').matches) {
      panel.style.flex = '';
      panel.style.maxHeight = '';
      if (calendar) calendar.style.flex = '';
      return;
    }
    const { min, max } = bounds();
    const bounded = Math.max(min, Math.min(max, Math.round(height)));
    panel.style.flex = `0 0 ${bounded}px`;
    panel.style.maxHeight = `${bounded}px`;
    if (calendar) calendar.style.flex = '1 1 auto';
    storage.set('consultation:staff-quick-height', String(bounded));
  };
  applySplitterHeight = apply;
  // The sidebar only has a real height once the workspace is visible; re-clamp then and on rotation.
  window.addEventListener('resize', () => { if (!byId('workspace')?.classList.contains('hidden')) fitSplitter(); });
  splitter.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = panel.getBoundingClientRect().height;
    const move = (moveEvent) => apply(startHeight + (moveEvent.clientY - startY));
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  });
  splitter.addEventListener('keydown', (event) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const { min, max } = bounds();
    const current = panel.getBoundingClientRect().height;
    if (event.key === 'Home') apply(min);
    else if (event.key === 'End') apply(max);
    else apply(current + (event.key === 'ArrowDown' ? 40 : -40));
  });
}

function fitSplitter() {
  if (!applySplitterHeight) return;
  const stored = Number(storage.get('consultation:staff-quick-height'));
  applySplitterHeight(Number.isFinite(stored) && stored > 0 ? stored : Number.MAX_SAFE_INTEGER);
}

async function boot() {
  setupLanguages();
  setupTheme();
  setupNotifications();
  setupSplitter();
  applyLanguage();
  setupReset();
  byId('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const result = await api('/api/staff/login', {
      method: 'POST',
      body: { username: byId('username').value, password: byId('password').value },
    });
    if (!result.ok) {
      const message = result.code === 'rate-limited' ? (c().staff.rateLimited ?? c().staff.wrong)
        : result.code === 'mfa-enrollment-required' ? x().mfaEnrollmentRequired
          : c().staff.wrong;
      return setState('login-message', message, 'error');
    }
    setState('login-message', '');
    // A password that yields only a challenge is not a session: the second factor is still required.
    if (result.mfaEnrollmentRequired) {
      await startLoginEnrollment(result.enrollmentToken);
      return undefined;
    }
    if (result.mfaRequired) {
      pendingMfaChallenge = result.challengeToken;
      show('login-mfa-form', true);
      byId('login-mfa-code')?.focus();
      return undefined;
    }
    await enterWorkspace(result);
  });
  byId('logout').addEventListener('click', async () => {
    const result = await api('/api/staff/logout', { method: 'POST', body: {} });
    if (result.ok || result.code === 'unauthenticated') leaveWorkspace();
  });
  byId('add-note')?.addEventListener('click', addNote);
  byId('complete-button')?.addEventListener('click', completeCase);
  byId('block-create')?.addEventListener('click', () => { void createBlocks(); });
  byId('notify-enable')?.addEventListener('click', () => { void toggleNotifications(); });
  byId('dossier-back')?.addEventListener('click', () => { caseToken += 1; current = null; clearPreviewState(); setView('schedule'); void loadQueue(); });
  // Entering a view re-reads its data, so a booking or a new request appears without a reload.
  byId('nav-horaire')?.addEventListener('click', () => { setView('schedule'); void loadQueue(); });
  byId('nav-patients')?.addEventListener('click', () => { setView('patients'); void loadPatients(); });
  byId('nav-historique')?.addEventListener('click', () => { setView('history'); void loadQueue(); });
  byId('queue-search')?.addEventListener('input', () => {
    queueSearch = byId('queue-search').value;
    if (queueSearchTimer) clearTimeout(queueSearchTimer);
    queueSearchTimer = setTimeout(() => { void loadQueue(); }, 250);
  });
  byId('history-search')?.addEventListener('input', () => {
    queueSearch = byId('history-search').value;
    if (queueSearchTimer) clearTimeout(queueSearchTimer);
    queueSearchTimer = setTimeout(() => { void loadQueue(); }, 250);
  });
  byId('patients-search')?.addEventListener('input', renderPatients);
  byId('filter-status')?.addEventListener('change', () => {
    queueStatus = byId('filter-status').value;
    void loadQueue();
  });
  byId('filter-channel')?.addEventListener('change', () => {
    channelFilter = byId('filter-channel').value;
    void loadQueue();
  });
  byId('filter-followup')?.addEventListener('change', () => {
    followUpFilter = byId('filter-followup').value;
    void loadQueue();
  });
  byId('filter-all-dates')?.addEventListener('change', () => {
    allDates = byId('filter-all-dates').checked;
    renderSchedule();
  });
  byId('counter-open')?.addEventListener('click', () => { openConsultationModal('counter'); });
  byId('phone-open')?.addEventListener('click', () => { openConsultationModal('phone'); });
  byId('assisted-open')?.addEventListener('click', () => { openAssistedModal(); });
  byId('create-close')?.addEventListener('click', () => showDialog(byId('consultation-dialog'), false));
  byId('create-cancel')?.addEventListener('click', () => showDialog(byId('consultation-dialog'), false));
  byId('create-date')?.addEventListener('change', () => {
    populateTimeSelect('create-time', byId('create-date').value || selectedDate || todayValue());
  });
  byId('create-submit')?.addEventListener('click', () => { void submitConsultationModal(); });
  byId('create-link-copy')?.addEventListener('click', async () => {
    if (!lastCreatedUrl) return;
    try {
      await navigator.clipboard.writeText(lastCreatedUrl);
      setState('create-message', x().consultationModal.linkCopied, 'ok');
    } catch {
      setState('create-message', lastCreatedUrl, 'ok');
    }
  });
  byId('assisted-close')?.addEventListener('click', () => showDialog(byId('assisted-dialog'), false));
  byId('assisted-cancel')?.addEventListener('click', () => showDialog(byId('assisted-dialog'), false));
  byId('assisted-date')?.addEventListener('change', () => {
    populateTimeSelect('assisted-time', byId('assisted-date').value || selectedDate || todayValue());
  });
  byId('assisted-none-all')?.addEventListener('click', () => { setAllTriage('no'); });
  for (const btn of document.querySelectorAll('#assisted-triage-grid button[data-val]')) {
    btn.addEventListener('click', () => {
      const parent = btn.closest('.collecte-btns');
      for (const sibling of parent?.querySelectorAll('button[data-val]') ?? []) {
        sibling.setAttribute('aria-pressed', String(sibling === btn));
      }
    });
  }
  byId('assisted-submit')?.addEventListener('click', () => { void submitAssistedModal(); });
  byId('quick-save')?.addEventListener('click', () => { void quickFollowUpSave(); });
  byId('quick-date')?.addEventListener('change', () => {
    const day = byId('quick-date').value || todayValue();
    selectedSlotStartsAt = 0;
    populateTimeSelect('quick-time', day);
  });
  byId('month-prev')?.addEventListener('click', () => shiftMonth(-1));
  byId('month-next')?.addEventListener('click', () => shiftMonth(1));
  byId('waiting-close')?.addEventListener('click', closeWaiting);
  byId('waiting-open')?.addEventListener('click', openWaiting);
  byId('blocks-open')?.addEventListener('click', () => {
    const form = byId('open-form');
    if (!form) return;
    form.open = !form.open;
    byId('blocks-open')?.setAttribute('aria-expanded', String(form.open));
    if (form.open) byId('block-start')?.focus();
  });
  byId('case-urgency')?.addEventListener('change', async () => {
    if (!current) return;
    const urgency = byId('case-urgency').value;
    const res = await api(`/api/staff/consultations/${current.consultation.id}/urgency`, {
      method: 'POST', body: { urgency },
    });
    if (res.ok) {
      current.consultation.urgency = res.urgency;
      renderCase(current);
      void loadQueue();
    }
  });
  byId('hours-save')?.addEventListener('click', () => { void saveOpeningHours(); });
  byId('theme-toggle')?.addEventListener('click', () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    storage.set('consultation:staff-theme', theme);
  });
  byId('case-qr').addEventListener('click', () => { void createInvitation(); });
  byId('case-print').addEventListener('click', () => {
    if (!current) return;
    window.open(`/consultation/impression/${encodeURIComponent(current.consultation.id)}`, '_blank', 'noopener');
  });
  byId('assist-toggle').addEventListener('click', () => {
    assistOpen = !assistOpen;
    byId('assist-toggle').setAttribute('aria-expanded', String(assistOpen));
    if (current) renderAssist(current);
    if (assistOpen) byId('assist-panel')?.scrollIntoView?.({ block: 'start' });
  });
  byId('lab-search')?.addEventListener('input', () => {
    labSearchTerm = byId('lab-search').value;
    if (current) renderLabPanel(current);
  });
  byId('vital-kind')?.addEventListener('change', () => {
    const bp = byId('vital-kind').value === 'blood-pressure';
    show('vital-bp-fields', bp);
    show('vital-glycemia-field', !bp);
  });
  byId('vital-add').addEventListener('click', () => { void addVital(); });
  byId('meta-save').addEventListener('click', () => { void saveClinicalMeta(); });
  byId('preview-copy').addEventListener('click', () => { void copyPreview(false); });
  byId('preview-copy-ai').addEventListener('click', () => { void copyPreview(true); });
  byId('consent-save').addEventListener('click', () => { void saveConsent(); });
  byId('patient-link-save').addEventListener('click', () => { void associatePatient(); });
  byId('patient-link-split').addEventListener('click', () => { void splitPatient(); });
  wireRamqAssist({
    ramqInput: byId('quick-ramq'),
    hintNode: byId('quick-dob-hint'),
    choicesHost: byId('quick-dob-choices'),
    apply: (patch) => {
      if (patch.dateOfBirth) quickDob = patch.dateOfBirth;
      if (patch.sex) quickSex = patch.sex;
      if ('ramq' in patch && !patch.ramq) { quickDob = ''; quickSex = ''; }
    },
  });
  byId('document-add').addEventListener('click', () => { void uploadDocument(); });
  byId('lab-add').addEventListener('click', () => { void addLab(); });
  byId('assist-save').addEventListener('click', () => { void saveAssist(); });
  byId('assist-submit').addEventListener('click', () => { void submitAssisted(); });
  byId('review-attest').addEventListener('click', () => { void attestReview(); });
  byId('next-action-save')?.addEventListener('click', () => { void saveNextAction(); });
  byId('ws-save')?.addEventListener('click', () => { void saveWorksheet(); });
  byId('ws-confirm')?.addEventListener('click', () => { void saveWorksheet({ confirm: true }); });
  byId('ws-add-citation')?.addEventListener('click', addCitation);
  byId('ws-add-question')?.addEventListener('click', addUnresolvedQuestion);
  byId('ws-clarification-save')?.addEventListener('click', () => { void saveClarification(); });
  for (const node of byId('worksheet-form')?.querySelectorAll('input, textarea, select') ?? []) {
    node.addEventListener('input', markWorksheetDirty);
    node.addEventListener('change', markWorksheetDirty);
  }
  byId('followup-add').addEventListener('click', addFollowUp);
  byId('invitation-create').addEventListener('click', () => { void createInvitation(); });
  byId('invitation-revoke').addEventListener('click', () => { void revokeInvitation(); });
  byId('invitation-copy').addEventListener('click', async () => {
    if (!lastQr) return;
    try {
      await navigator.clipboard.writeText(lastQr.url);
      setState('invitation-message', c().invitation.copied, 'ok');
    } catch {
      setState('invitation-message', lastQr.url);
    }
  });
  byId('invitation-print').addEventListener('click', showPatientSheet);
  // A plain show/hide toggle: it must not change what is submitted or log the value anywhere.
  byId('password-toggle').addEventListener('click', () => {
    const input = byId('password');
    const shown = input.type === 'password';
    input.type = shown ? 'text' : 'password';
    const button = byId('password-toggle');
    button.setAttribute('aria-pressed', String(shown));
    button.textContent = shown
      ? (lang === 'fr' ? 'Masquer' : 'Hide')
      : (lang === 'fr' ? 'Afficher' : 'Show');
    input.focus();
  });
  byId('badge').addEventListener('click', openWaiting);
  byId('date-prev').addEventListener('click', () => showDay(-1));
  byId('date-next').addEventListener('click', () => showDay(1));
  byId('date-today')?.addEventListener('click', () => {
    selectedDate = todayValue();
    byId('staff-date').value = selectedDate;
    if (byId('quick-date')) byId('quick-date').value = selectedDate;
    void Promise.all([loadBlocks(), loadMonth({ syncToSelected: true })]);
  });
  byId('staff-date')?.addEventListener('change', () => {
    selectedDate = byId('staff-date').value || todayValue();
    if (byId('quick-date')) byId('quick-date').value = selectedDate;
    void Promise.all([loadBlocks(), loadMonth({ syncToSelected: true })]);
  });
  byId('settings-open').addEventListener('click', openSettings);
  byId('profile-save').addEventListener('click', () => { void saveProfile(); });
  byId('report-refresh').addEventListener('click', () => { void loadReport(); });
  byId('report-export').addEventListener('click', () => { void exportReport(); });
  byId('settings-close').addEventListener('click', closeSettings);
  byId('theme-select').addEventListener('change', () => {
    applyTheme(byId('theme-select').value);
    storage.set('consultation:staff-theme', theme);
  });
  byId('backup-create').addEventListener('click', () => { void createBackup(); });
  byId('backup-restore').addEventListener('click', () => byId('backup-file').click());
  byId('backup-file').addEventListener('change', () => { void previewBackup(byId('backup-file').files?.[0]); });
  byId('backup-apply').addEventListener('click', () => { void applyBackup(); });
  byId('assign-me')?.addEventListener('click', () => { void assignToMe(); });
  for (const button of document.querySelectorAll('[data-contact]')) {
    button.addEventListener('click', () => { void recordContact(button.dataset.contact); });
  }
  byId('account-create')?.addEventListener('click', () => { void createAccount(); });
  byId('audit-refresh')?.addEventListener('click', () => { void loadAudit(); });
  byId('clinical-audit-refresh')?.addEventListener('click', () => { void loadClinicalAudit(); });
  byId('mfa-setup')?.addEventListener('click', () => { void startMfaSetup(); });
  byId('mfa-enable')?.addEventListener('click', () => { void enableMfa(); });
  byId('mfa-disable')?.addEventListener('click', () => { void disableMfa(); });
  byId('login-mfa-form')?.addEventListener('submit', (event) => { event.preventDefault(); void submitLoginMfa(); });
  byId('login-enroll-enable')?.addEventListener('click', () => { void enableLoginEnrollment(); });
  byId('hold-place')?.addEventListener('click', () => { void placeHold(); });
  byId('patient-export')?.addEventListener('click', () => { void exportPatient(); });
  byId('correction-save')?.addEventListener('click', () => { void saveCorrection(); });
  byId('patient-erase')?.addEventListener('click', () => { void erasePatient(); });
  byId('retention-save')?.addEventListener('click', () => { void saveRetention(); });
  byId('retention-preview')?.addEventListener('click', () => { void loadRetention(); });
  byId('retention-run')?.addEventListener('click', () => { void runRetention(); });
  byId('password-change')?.addEventListener('click', () => { void changeOwnPassword(); });

  const sessionInfo = await api('/api/staff/session');
  if (sessionInfo.ok) {
    await enterWorkspace(sessionInfo);
  } else {
    show('login-panel', true);
    setWorkspaceChrome(false);
  }
}

boot();
