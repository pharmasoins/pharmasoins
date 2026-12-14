// Patient-facing resume page for a local zero-knowledge submission. The capaability lives in the
// URL fragment and never reaches the relay; only the one-way status hash is sent as a query value.
import { followupCopy, statusLabel } from '/consultation-followup-copy.js';

const $ = (id) => document.getElementById(id);
const STEPS = ['patient_form', 'tech_confirmed', 'pharmacist_eval', 'intervention', 'follow_up', 'completed'];
const TERMINAL = new Set(['done', 'cancelled', 'refused', 'unreachable']);
const LOCALES = new Set(['fr', 'en', 'vi', 'es', 'el', 'it', 'zh-Hans', 'zh-Hant']);
const HEX32 = /^[a-f0-9]{32}$/;
const HEX16_64 = /^[a-f0-9]{16,64}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const SUMMARY_ACT_LABELS = {
  fr: {
    consultation: 'Consultation',
    adaptation: 'Ajustement / modification',
    prolongation: 'Prolongation d’ordonnance',
    'minor-ailment': 'Condition mineure (PL 31 / Règle 30)',
    'otc-recommendation': 'Recommandation MVL',
    referral: 'Référence médicale',
    vaccination: 'Vaccination',
    other: 'Intervention',
  },
  en: {
    consultation: 'Consultation',
    adaptation: 'Therapy adjustment',
    prolongation: 'Prescription prolongation',
    'minor-ailment': 'Minor ailment assessment',
    'otc-recommendation': 'OTC recommendation',
    referral: 'Medical referral',
    vaccination: 'Vaccination',
    other: 'Intervention',
  },
};
const FOLLOWUP_ACT_LABELS = {
  fr: {
    'suivi-clinique': 'Suivi clinique',
    vaccination: 'Suivi vaccinal',
    labo: 'Suivi laboratoire',
    ajustement: 'Ajustement',
    autre: 'Suivi',
  },
  en: {
    'suivi-clinique': 'Clinical follow-up',
    vaccination: 'Vaccine follow-up',
    labo: 'Lab follow-up',
    ajustement: 'Adjustment follow-up',
    autre: 'Follow-up',
  },
};

const fragment = new URLSearchParams(location.hash.slice(1));
const mailboxId = fragment.get('mb') ?? '';
const submissionId = fragment.get('sid') ?? '';
const statusKey = fragment.get('k') ?? '';
const statusAuth = fragment.get('a') ?? '';
const caseCode = (fragment.get('cc') ?? '').slice(0, 16);
const pharmacyName = (fragment.get('pn') ?? '').slice(0, 160);
const locale = LOCALES.has(fragment.get('l') ?? '') ? fragment.get('l') : 'fr';
const copy = followupCopy(locale);
const DONE_SUMMARY_GRACE_POLLS = 6;

document.documentElement.lang = locale;
$('suivi-title').textContent = copy.patientOverviewTitle || 'Suivi de votre demande';
$('suivi-progress-title').textContent = copy.progressTitle || 'Progression de votre consultation';
$('suivi-new-request').textContent = locale === 'en' ? 'New request' : 'Nouvelle demande';
$('suivi-refresh').textContent = locale === 'en' ? 'Refresh' : 'Actualiser';
$('suivi-subtitle').textContent = pharmacyName
  ? pharmacyName
  : (locale === 'en' ? 'Live status of your request.' : 'État de votre demande.');

const valid = /^pub-[a-f0-9]{32}$/.test(mailboxId)
  && HEX16_64.test(submissionId)
  && HEX64.test(statusKey)
  && HEX64.test(statusAuth);

let timer = null;
let currentIntervalMs = 0;
let pollingActive = false;
let inFlight = false;
let cryptoModule = null;
let doneGracePolls = 0;
let expired = false;
let lastStatusSig = null;
let lastStatusChangedAt = Date.now();
let lastEtag = '';

function nextStatusPollDelayMs(unchangedMs) {
  if (unchangedMs >= 3_600_000) return 120_000;
  if (unchangedMs >= 900_000) return 60_000;
  if (unchangedMs >= 180_000) return 30_000;
  return 15_000;
}

function ensurePollTimer() {
  const hidden = typeof document !== 'undefined' && Boolean(document.hidden);
  if (!pollingActive || expired || hidden) {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    currentIntervalMs = 0;
    return;
  }
  const nextMs = nextStatusPollDelayMs(Math.max(0, Date.now() - lastStatusChangedAt));
  if (timer !== null && currentIntervalMs === nextMs) return;
  if (timer !== null) clearInterval(timer);
  currentIntervalMs = nextMs;
  timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    void poll();
  }, nextMs);
}

function showError(message) {
  const error = $('suivi-error');
  if (!error) return;
  error.textContent = message || '';
  error.hidden = !message;
}

function stepDone(workflowSteps, key) {
  if (!workflowSteps) return false;
  if (workflowSteps[key] === true) return true;
  return key === 'intervention' && workflowSteps.intervention !== true && workflowSteps.documentation === true;
}

function labels() {
  return [copy.stepForm, copy.stepTech, copy.stepEval, copy.stepIntervention, copy.stepFollowup, copy.stepDone];
}

function renderProgress(workflowSteps, refused) {
  const list = $('suivi-progress');
  const done = STEPS.map((key) => stepDone(workflowSteps, key));
  const current = done.findIndex((value) => !value);
  list.replaceChildren();
  const captions = labels();
  STEPS.forEach((key, index) => {
    const item = document.createElement('li');
    const nodeMark = document.createElement('span');
    nodeMark.className = 'step-node';
    const caption = document.createElement('span');
    caption.className = 'step-caption';
    caption.textContent = captions[index] || key;
    const sub = document.createElement('span');
    sub.className = 'step-status';
    const state = done[index]
      ? 'done'
      : index === current
        ? (refused ? 'refused' : 'current')
        : 'pending';
    item.dataset.state = state;
    sub.textContent = state === 'done'
      ? (copy.stepDoneSub ?? '')
      : state === 'refused'
        ? (copy.stepRefusedSub ?? '')
        : state === 'current'
          ? (copy.stepCurrentSub ?? '')
          : (copy.stepPendingSub ?? '');
    item.append(nodeMark, caption, sub);
    list.append(item);
  });
}

function renderStatus(data) {
  const card = $('suivi-card');
  if (card) card.hidden = false;
  const refused = data.state === 'refused';
  renderProgress(data.workflowSteps ?? { patient_form: true }, refused);
  $('suivi-status').textContent = statusLabel(copy, data.state || 'received');
  $('suivi-status').dataset.status = data.state || 'received';
  const activeCode = (typeof data.caseCode === 'string' && data.caseCode.trim() ? data.caseCode.trim() : caseCode).slice(0, 16);
  if (activeCode) {
    $('suivi-subtitle').textContent = pharmacyName
      ? `${pharmacyName} · ${activeCode}`
      : `${copy.caseCodeLabel ?? 'Demande'} · ${activeCode}`;
  }
  if (data.appointmentAt) {
    const appointment = new Date(Number(data.appointmentAt));
    if (Number.isFinite(appointment.getTime())) {
      $('suivi-appointment').hidden = false;
      $('suivi-appointment').textContent = `${copy.callback ?? 'Rendez-vous'} : ${appointment.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}`;
    }
  } else {
    $('suivi-appointment').hidden = true;
  }
  const summary = typeof data.interventionSummary?.text === 'string'
    ? data.interventionSummary.text.trim()
    : '';
  const summaryBlock = $('suivi-summary-block');
  const summaryTextEl = $('suivi-summary-text');
  const summaryActEl = $('suivi-summary-act');
  const lang = locale === 'en' ? 'en' : 'fr';
  if (summary) {
    $('suivi-summary').hidden = false;
    $('suivi-summary').textContent = summary;
    if (summaryBlock && summaryTextEl) {
      if ($('suivi-summary-title')) $('suivi-summary-title').textContent = lang === 'en' ? 'Pharmacist summary' : 'Résumé de votre pharmacien';
      if ($('suivi-summary-copy')) $('suivi-summary-copy').textContent = lang === 'en' ? 'Copy summary' : 'Copier le résumé';
      if ($('suivi-summary-print')) $('suivi-summary-print').textContent = lang === 'en' ? 'Print' : 'Imprimer';
      summaryTextEl.textContent = summary;
      const actType = data.interventionSummary?.actType || '';
      const actLabel = (SUMMARY_ACT_LABELS[lang] ?? SUMMARY_ACT_LABELS.fr)[actType] || '';
      if (summaryActEl) {
        summaryActEl.textContent = actLabel;
        summaryActEl.hidden = !actLabel;
      }
      summaryBlock.hidden = false;
    }
  } else {
    $('suivi-summary').hidden = true;
    $('suivi-summary').textContent = '';
    if (summaryBlock) summaryBlock.hidden = true;
    if (summaryTextEl) summaryTextEl.textContent = '';
    if ($('suivi-summary-status')) $('suivi-summary-status').textContent = '';
    if (summaryActEl) {
      summaryActEl.textContent = '';
      summaryActEl.hidden = true;
    }
  }
  const fuBlock = $('suivi-followups-block');
  const fuList = $('suivi-followups-list');
  if (fuBlock && fuList) {
    fuList.replaceChildren();
    if ($('suivi-followups-title')) $('suivi-followups-title').textContent = lang === 'en' ? 'Scheduled follow-ups' : 'Suivis prévus';
    const followUps = Array.isArray(data.followUps) ? data.followUps : [];
    for (const fu of followUps) {
      if (!fu || typeof fu !== 'object' || fu.status === 'cancelled') continue;
      const li = document.createElement('li');
      const fuLabel = (FOLLOWUP_ACT_LABELS[lang] ?? FOLLOWUP_ACT_LABELS.fr)[fu.actType] || (lang === 'en' ? 'Follow-up' : 'Suivi');
      const dateStr = fu.dueOn ? (lang === 'en' ? `Planned ${fu.dueOn}` : `Prévu le ${fu.dueOn}`) : '';
      const occStr = fu.plannedCount > 1 && fu.occurrenceIndex ? `(${fu.occurrenceIndex}/${fu.plannedCount})` : '';
      li.textContent = [fuLabel, occStr, dateStr].filter(Boolean).join(' · ');
      fuList.append(li);
    }
    fuBlock.hidden = fuList.children.length === 0;
  }
  const updated = data.updatedAt ? new Date(data.updatedAt) : null;
  $('suivi-updated').textContent = updated && Number.isFinite(updated.getTime())
    ? `${copy.notifyUpdated ?? ''} ${updated.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}`
    : '';
}

function stopPolling() {
  pollingActive = false;
  currentIntervalMs = 0;
  if (timer !== null) clearInterval(timer);
  timer = null;
}

function showExpired() {
  expired = true;
  stopPolling();
  showError(locale === 'en'
    ? 'This tracking link has expired or is no longer valid. Contact the pharmacy.'
    : 'Ce lien de suivi a expiré ou n’est plus valide. Contactez la pharmacie.');
  $('suivi-card').hidden = true;
}

async function loadCrypto() {
  if (cryptoModule) return cryptoModule;
  cryptoModule = await import('/relay/v1/vault-crypto.js');
  return cryptoModule;
}

async function poll() {
  if (!valid || expired || inFlight) return;
  inFlight = true;
  try {
    const url = `/api/remote-vault/public-inbox/status/${mailboxId}/${submissionId}?auth=${statusAuth}`;
    const response = await fetch(url, {
      cache: 'no-store',
      ...(lastEtag ? { headers: { 'if-none-match': lastEtag } } : {}),
    });
    if (response.status === 304) return;
    if (response.status === 404) {
      showExpired();
      return;
    }
    if (!response.ok) return;
    const etag = response.headers?.get?.('etag');
    if (etag) lastEtag = etag;
    const payload = await response.json().catch(() => null);
    if (!payload?.ok) return;
    if (payload.pending || !payload.envelope) {
      doneGracePolls = 0;
      const pendingSig = 'pending';
      if (lastStatusSig !== pendingSig) {
        lastStatusSig = pendingSig;
        lastStatusChangedAt = Date.now();
      }
      renderStatus({ state: 'received', workflowSteps: { patient_form: true } });
      return;
    }
    const crypto = await loadCrypto();
    if (typeof crypto?.openPublicStatus !== 'function') return;
    let opened;
    try {
      opened = await crypto.openPublicStatus(statusKey, submissionId, payload.envelope);
    } catch {
      showError(locale === 'en'
        ? 'This status could not be verified.'
        : 'Ce suivi n’a pas pu être vérifié.');
      return;
    }
    showError('');
    const nextSig = JSON.stringify([
      opened.state ?? null,
      opened.workflowSteps ?? null,
      opened.caseCode ?? null,
      opened.appointmentAt ?? null,
      opened.interventionSummary?.text ?? null,
      Array.isArray(opened.followUps) ? opened.followUps.length : 0,
    ]);
    if (lastStatusSig !== nextSig) {
      lastStatusSig = nextSig;
      lastStatusChangedAt = Date.now();
    }
    renderStatus(opened);
    const summaryReady = Boolean(typeof opened.interventionSummary?.text === 'string' && opened.interventionSummary.text.trim());
    if (TERMINAL.has(opened.state)) {
      if (opened.state !== 'done' || summaryReady) {
        stopPolling();
      } else {
        doneGracePolls += 1;
        if (doneGracePolls >= DONE_SUMMARY_GRACE_POLLS) stopPolling();
      }
    } else {
      doneGracePolls = 0;
    }
  } catch {
    // Keep the last rendered status; the next poll retries.
  } finally {
    inFlight = false;
    ensurePollTimer();
  }
}

$('suivi-refresh')?.addEventListener('click', () => {
  if (!expired) {
    lastStatusChangedAt = Date.now();
    void poll();
  }
});
$('suivi-summary-copy')?.addEventListener('click', async () => {
  const value = $('suivi-summary-text')?.textContent?.trim() ?? '';
  const status = $('suivi-summary-status');
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    if (status) status.textContent = locale === 'en' ? 'Summary copied.' : 'Résumé copié.';
  } catch {
    if (status) status.textContent = locale === 'en' ? 'Copy unavailable.' : 'Copie impossible.';
  }
});
$('suivi-summary-print')?.addEventListener('click', () => {
  globalThis.print?.();
});

if (!valid) {
  showError(locale === 'en'
    ? 'This tracking link is incomplete or invalid. Open the link from your receipt.'
    : 'Ce lien de suivi est incomplet ou invalide. Ouvrez le lien de votre reçu.');
  stopPolling();
} else {
  pollingActive = true;
  lastStatusChangedAt = Date.now();
  ensurePollTimer();
  void poll();
  document.addEventListener('visibilitychange', () => {
    if (typeof document !== 'undefined' && document.hidden) {
      ensurePollTimer();
    } else if (!expired && pollingActive) {
      ensurePollTimer();
      void poll();
    }
  });
}
