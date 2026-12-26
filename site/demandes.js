import { handoffFetch } from '/consultation-handoff.js?v=20261225-fr1';
import { clearDraft, deleteLocalHandoff, readContact, readDraft, readLocalHandoffs } from '/consultation-local.js';
import { followupCopy, followupDate, followupUrl, preferredFollowupLocale, statusLabel } from '/consultation-followup-copy.js';

const $ = (id) => document.getElementById(id);
// Remove the obsolete saved-contact value a previous version may have left in this browser.
readContact();
const locale = preferredFollowupLocale();
const copy = followupCopy(locale);
document.documentElement.lang = locale;
document.title = copy.saved + ' — Pharmasoins';
$('saved-title').textContent = copy.saved;
$('prepare').textContent = copy.prepare;
$('prepare').href = followupUrl('/formulaire', locale);
$('recover').textContent = copy.recover;
$('drafts-title').textContent = copy.draftsTitle;
$('drafts-note').textContent = copy.draftsNote;
$('sent-title').textContent = copy.sentTitle;
$('sent-note').textContent = copy.sentNote;
$('empty-message').textContent = copy.emptyTwo;
$('fill-form').textContent = copy.fillForm;
$('fill-form').href = followupUrl('/formulaire', locale);

const proof = new URLSearchParams(location.hash.slice(1)).get('recuperer');
if (location.hash) history.replaceState(null, '', location.pathname + location.search);

// Compact YYYY-MM-DD HHhMM in Quebec time: no seconds, and stable between browsers.
function compactStamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  try {
    const day = new Intl.DateTimeFormat('fr-CA', {
      timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(date);
    const time = new Intl.DateTimeFormat('fr-CA', {
      timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(date).replace(/\s+/g, '').replace(':', 'h');
    return day + ' ' + time;
  } catch {
    return followupDate(value, locale);
  }
}

function renderDraft() {
  const draft = readDraft();
  $('drafts-section').hidden = !draft;
  $('drafts-list').replaceChildren();
  if (!draft) return false;
  const item = document.createElement('li');
  const badge = document.createElement('strong');
  badge.textContent = copy.nonSent;
  const when = document.createElement('small');
  when.textContent = ' · ' + copy.lastModified + ' ' + followupDate(draft.savedAt, locale);
  const link = document.createElement('a');
  link.href = followupUrl('/formulaire', locale, '&reprendre=1');
  link.textContent = copy.continueDraft;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'link';
  remove.textContent = copy.deleteDraft;
  remove.addEventListener('click', async () => {
    clearDraft();
    await render();
    $('message').textContent = copy.draftDeleted;
  });
  item.append(badge, when, ' · ', link, ' · ', remove);
  $('drafts-list').append(item);
  return true;
}

function renderContact() {}

let cloudSavedAvailablePromise = null;
async function isCloudSavedAvailable() {
  if (!cloudSavedAvailablePromise) {
    cloudSavedAvailablePromise = (async () => {
      try {
        const cc = await fetch('/relay/v1/client-config', { cache: 'no-store' });
        if (cc.ok) {
          const json = await cc.json().catch(() => null);
          if (json?.localFirst === true && json?.pharmacyIntake !== true) return false;
        }
      } catch { /* keep fallback */ }
      return true;
    })();
  }
  return cloudSavedAvailablePromise;
}

async function renderSent() {
  const reply = (await isCloudSavedAvailable())
    ? await handoffFetch('saved', {})
    : { ok: false, localFirst: true, requests: [] };
  $('requests').replaceChildren();
  const entries = reply.ok ? reply.requests : [];
  const locals = readLocalHandoffs();
  for (const local of locals) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'request-followup';
    link.href = followupUrl('/remise', locale, '#local=' + encodeURIComponent(local.id));
    const pinText = local.pin ? ' · Code d’accès ' + String(local.pin).replace(/^(\d{3})(\d{3})$/, '$1 $2') : '';
    const reasonText = local.reason ? ' · ' + local.reason : '';
    const pharmText = local.pharmacyName ? ' · ' + local.pharmacyName : '';
    link.textContent = `${copy.request}${reasonText} · ${compactStamp(local.createdAt)}${pinText}${pharmText}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'link';
    remove.textContent = 'Supprimer';
    remove.addEventListener('click', async () => {
      deleteLocalHandoff(local.id);
      await render();
    });
    item.append(link, ' · ', remove);
    $('requests').append(item);
  }
  for (const entry of entries) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'request-followup';
    link.href = followupUrl('/remise', locale, '#case=' + entry.caseId);
    const reference = entry.caseCode || entry.caseId.slice(0, 10).toUpperCase();
    link.textContent = copy.request + ' ' + reference + ' · ' + compactStamp(entry.createdAt) + ' · '
      + statusLabel(copy, entry.state)
      + (entry.appointmentAt ? ' · ' + copy.confirmedAppt + ' · ' + compactStamp(entry.appointmentAt) : '')
      + (entry.pharmacy ? ' · ' + entry.pharmacy.name : '');
    item.append(link);
    const available = entry.availableUntil ? new Date(entry.availableUntil) : null;
    if (available && Number.isFinite(available.getTime())) {
      const deadline = document.createElement('small');
      deadline.textContent = copy.availableUntil + ' ' + followupDate(entry.availableUntil, locale);
      item.append(' · ', deadline);
    }
    if (entry.pharmacy) {
      const pharmacyBadge = document.createElement('span');
      pharmacyBadge.className = 'urgency-pill';
      pharmacyBadge.dataset.status = entry.state === 'refused'
        ? 'refused'
        : (entry.hasInterventionSummary || entry.state === 'done' ? 'completed' : 'pending');
      pharmacyBadge.textContent = copy.pharmacyDossier;
      item.append(' ', pharmacyBadge);
    }
    if (entry.state === 'refused') {
      const refusedBadge = document.createElement('span');
      refusedBadge.className = 'urgency-pill';
      refusedBadge.dataset.status = 'refused';
      refusedBadge.textContent = copy.statusRefused;
      item.append(' ', refusedBadge);
    }
    if (entry.hasInterventionSummary) {
      const badge = document.createElement('span');
      badge.className = 'urgency-pill';
      badge.dataset.status = 'completed';
      badge.textContent = copy.interventionBadge;
      item.append(' ', badge);
    }
    $('requests').append(item);
  }
  return entries.length + locals.length;
}

async function render() {
  const hasDraft = renderDraft();
  const sent = await renderSent();
  $('empty-state').hidden = hasDraft || sent > 0;
  // The empty state already explains the absence of requests; keep the status line for actions only.
  $('message').textContent = '';
}

if (/^[a-f0-9]{64}$/.test(proof ?? '')) {
  const button = $('recover');
  button.hidden = false;
  button.addEventListener('click', async () => {
    button.disabled = true;
    const reply = navigator.locks ? await navigator.locks.request('pharmasoins-consultation-owner', async () => {
      const initialized = await handoffFetch('session', {});
      return initialized.ok ? handoffFetch('redeem', { proof }) : initialized;
    }).catch(() => ({ ok: false })) : { ok: false };
    if (reply.ok) {
      button.hidden = true;
      await render();
    } else {
      $('message').textContent = copy.recoveryUnavailable;
      button.disabled = false;
    }
  });
}

void render();
