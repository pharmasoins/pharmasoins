// Clinical backend overhaul tests (schema v16): opening hours CRUD, direct slot booking +
// conflict refusal, standalone multi-interval Nouveau suivi + month calendar counts, 6-step workflow
// progress + urgency alongside v2 review attestation, and encrypted backup/restore round-trip.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { randomBytes, scryptSync } from 'node:crypto';
import { ConsultationStore } from '../clinical/consultation/store.mjs';
import { createConsultationService } from '../clinical/consultation/service.mjs';
import { createStaffAuth } from '../clinical/consultation/staff-auth.mjs';
import { mountConsultation } from '../clinical/consultation/http.mjs';
import {
  VAULT_ACTIVE_SESSION_KEY,
  VAULT_ACTIVE_SESSION_TTL_MS,
  isRecoveryKeyLike,
  setActiveVaultSession,
  peekActiveVaultSession,
  clearActiveVaultSession,
} from '../site/vault-adapters.js';

const ORIGIN = 'https://aipharmagent.com';
const PHARMACY = 'pharmacie-overhaul-fictive';
const AT = '2026-11-18T15:00:00.000Z';
const PASS = 'synthetic-patient-pass-1';
const STAFF_PASS = 'synthetic-staff-pass-1';

const PUBLIC = {
  reason: 'Symptômes fictifs pour test overhaul.',
  forSelf: 'self',
  onset: 'Depuis ce matin',
  course: 'progressive',
  associated: 'Aucun',
  tried: 'Aucun',
};
const PRIVATE = {
  firstName: 'Camille',
  lastName: 'Fictive',
  fullName: 'Camille Fictive',
  phone: '5145550199',
  sex: 'female',
  ramq: 'FICC90510100',
  priorFile: 'no',
};

function hash(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

async function call(base, route, { method = 'GET', body, cookie, csrf } = {}) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
      ...(csrf ? { 'x-consultation-csrf': csrf } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { response, data: text ? JSON.parse(text) : null };
}

test('opening hours, direct slot booking conflict, multi-interval follow-ups and month counts work across service and HTTP', async () => {
  const store = new ConsultationStore(':memory:');
  store.ensurePharmacy(PHARMACY, 'Pharmacie Overhaul');
  const service = createConsultationService({
    store,
    now: () => new Date(AT),
    staffRoleResolver: (uid) => (uid === 'pharm-overhaul' ? 'pharmacist' : 'technician'),
  });
  const staffPassHash = hash(STAFF_PASS);
  store.setStaffPassword({ pharmacyId: PHARMACY, username: 'pharm-overhaul', role: 'pharmacist', passwordHash: staffPassHash, at: AT });
  store.setStaffPassword({ pharmacyId: PHARMACY, username: 'tech-overhaul', role: 'technician', passwordHash: staffPassHash, at: AT });
  const staffAccounts = {
    'pharm-overhaul': { pharmacyId: PHARMACY, hash: staffPassHash, role: 'pharmacist' },
    'tech-overhaul': { pharmacyId: PHARMACY, hash: staffPassHash, role: 'technician' },
  };
  const staffAuth = createStaffAuth({ store, accounts: {} });
  const app = express();
  mountConsultation(app, {
    store, service, staffAccounts, staffAuth, sessionKey: randomBytes(32), origin: ORIGIN, secureCookies: false,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const pharmLogin = await call(base, '/consultation/api/staff/login', {
      method: 'POST', body: { username: 'pharm-overhaul', password: STAFF_PASS },
    });
    assert.equal(pharmLogin.response.status, 200);
    const cookie = pharmLogin.response.headers.get('set-cookie').split(';')[0];
    const csrf = pharmLogin.data.csrf;

    const techLogin = await call(base, '/consultation/api/staff/login', {
      method: 'POST', body: { username: 'tech-overhaul', password: STAFF_PASS },
    });
    const techCookie = techLogin.response.headers.get('set-cookie').split(';')[0];
    const techCsrf = techLogin.data.csrf;

    // 1. Opening hours CRUD via service + HTTP (pharmacist-only write).
    const initialHours = await call(base, '/consultation/api/staff/opening-hours', { cookie });
    assert.equal(initialHours.response.status, 200);
    assert.equal(initialHours.data.openingHours.slotMinutes, 30);

    const updatedHoursPayload = {
      slotMinutes: 45,
      days: {
        mon: { open: true, start: '08:30', end: '17:30' },
        tue: { open: true, start: '08:30', end: '17:30' },
        wed: { open: true, start: '09:00', end: '18:00' },
        thu: { open: true, start: '09:00', end: '20:00' },
        fri: { open: true, start: '09:00', end: '18:00' },
        sat: { open: true, start: '10:00', end: '16:00' },
        sun: { open: false, start: '10:00', end: '17:00' },
      },
    };
    const techSaveHours = await call(base, '/consultation/api/staff/opening-hours', {
      method: 'POST', cookie: techCookie, csrf: techCsrf, body: { openingHours: updatedHoursPayload },
    });
    assert.equal(techSaveHours.response.status, 403);

    const savedHours = await call(base, '/consultation/api/staff/opening-hours', {
      method: 'POST', cookie, csrf, body: { openingHours: updatedHoursPayload },
    });
    assert.equal(savedHours.response.status, 200);
    assert.equal(savedHours.data.openingHours.slotMinutes, 45);
    assert.equal(savedHours.data.openingHours.days.sun.open, false);
    assert.equal(service.staffGetOpeningHours({ pharmacyId: PHARMACY }).openingHours.days.mon.start, '08:30');

    // 2. Direct startsAt slot booking + conflict (HTTP 409 block-unavailable), honoring configured 45-min window.
    const slot1 = Date.parse('2026-11-20T15:00:00.000Z'); // 10:00 EST
    const slot2 = Date.parse('2026-11-22T15:30:00.000Z'); // 10:30 EST
    const firstCase = await call(base, '/consultation/api/staff/cases', {
      method: 'POST',
      cookie,
      csrf,
      body: {
        locale: 'fr',
        kind: 'consultation',
        channel: 'phone',
        urgency: 'urgent',
        publicAnswers: { reason: 'Suivi tension' },
        privateAnswers: { firstName: 'Lucie', lastName: 'Exemple', phone: '5145550101', sex: 'female' },
        startsAt: slot1,
      },
    });
    assert.equal(firstCase.response.status, 200, JSON.stringify(firstCase.data));
    assert.equal(firstCase.data.consultation.urgency, 'urgent');
    assert.equal(firstCase.data.booking.startsAt, slot1);
    assert.equal(firstCase.data.booking.endsAt, slot1 + 45 * 60_000);

    const conflictCase = await call(base, '/consultation/api/staff/cases', {
      method: 'POST',
      cookie,
      csrf,
      body: {
        locale: 'fr',
        kind: 'consultation',
        channel: 'counter',
        urgency: 'semi-urgent',
        publicAnswers: { reason: 'Autre motif' },
        privateAnswers: { firstName: 'Marc', lastName: 'Exemple', phone: '5145550102', sex: 'male' },
        startsAt: slot1,
      },
    });
    assert.equal(conflictCase.response.status, 409);
    assert.equal(conflictCase.data.code, 'block-unavailable');

    // 3. Standalone multi-interval Nouveau suivi + month calendar counts.
    const followUp = await call(base, '/consultation/api/staff/follow-ups', {
      method: 'POST',
      cookie,
      csrf,
      body: {
        locale: 'fr',
        firstName: 'Jean',
        lastName: 'Fictif',
        phone: '5145550111',
        ramq: 'FICJ80010100',
        rxNumber: 'RX-9001',
        rxRef: 'REF-42',
        actType: 'Suivi clinique',
        firstDueOn: '2026-11-22',
        intervalDays: 14,
        plannedCount: 3,
        urgency: 'semi-urgent',
        initials: 'PO',
        note: 'Vérifier tolérance au jour 14.',
        scheduledAt: slot2,
      },
    });
    assert.equal(followUp.response.status, 200, JSON.stringify(followUp.data));
    assert.equal(followUp.data.followUps.length, 3);
    assert.deepEqual(followUp.data.followUps.map((f) => f.dueOn), ['2026-11-22', '2026-12-06', '2026-12-20']);
    assert.equal(followUp.data.booking.startsAt, slot2);
    assert.equal(followUp.data.followUps[0].rxNumber, 'RX-9001');
    assert.equal(followUp.data.followUps[0].rxRef, 'REF-42');
    assert.equal(followUp.data.followUps[0].urgency, 'semi-urgent');
    assert.equal(followUp.data.followUps[0].initials, 'PO');

    const nov = service.staffMonthCalendar({ pharmacyId: PHARMACY, month: '2026-11' });
    assert.equal(nov.ok, true);
    const novByDay = Object.fromEntries(nov.days.map((d) => [d.day, d.count]));
    assert.equal(novByDay['2026-11-20'], 1);
    assert.ok(novByDay['2026-11-22'] >= 1);

    const dec = service.staffMonthCalendar({ pharmacyId: PHARMACY, month: '2026-12' });
    const decByDay = Object.fromEntries(dec.days.map((d) => [d.day, d.count]));
    assert.equal(decByDay['2026-12-06'], 1);
    assert.equal(decByDay['2026-12-20'], 1);

    // 4. Progress toggles & urgency updates over HTTP.
    const cid = firstCase.data.consultation.id;
    const stepRes = await call(base, `/consultation/api/staff/consultations/${cid}/progress`, {
      method: 'POST', cookie, csrf, body: { step: 'pharmacist_eval', done: true },
    });
    assert.equal(stepRes.response.status, 200);
    assert.equal(stepRes.data.progressSteps.find((s) => s.id === 'pharmacist_eval')?.done, true);

    const urgRes = await call(base, `/consultation/api/staff/consultations/${cid}/urgency`, {
      method: 'POST', cookie, csrf, body: { urgency: 'semi-urgent' },
    });
    assert.equal(urgRes.response.status, 200);
    assert.equal(urgRes.data.urgency, 'semi-urgent');
  } finally {
    server.close();
    store.close();
  }
});

test('workflow progress and urgency keep v2 review attestation intact and survive encrypted backup/restore', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-overhaul-backup-'));
  const backupKey = randomBytes(32);
  const store = new ConsultationStore(':memory:');
  store.ensurePharmacy(PHARMACY, 'Pharmacie Backup Overhaul');
  store.db.prepare('UPDATE pharmacies SET connected = 1 WHERE id = ?').run(PHARMACY);
  const service = createConsultationService({
    store,
    now: () => new Date(AT),
    backupKey,
    backupDir: dir,
    staffRoleResolver: () => 'pharmacist',
  });
  const targetStore = new ConsultationStore(':memory:');
  targetStore.ensurePharmacy(PHARMACY, 'Pharmacie Backup Overhaul');
  targetStore.db.prepare('UPDATE pharmacies SET connected = 1 WHERE id = ?').run(PHARMACY);
  const targetService = createConsultationService({
    store: targetStore,
    now: () => new Date(AT),
    backupKey,
    backupDir: dir,
    staffRoleResolver: () => 'pharmacist',
  });

  try {
    // Configure custom opening hours.
    const customHours = {
      slotMinutes: 15,
      days: {
        mon: { open: true, start: '08:00', end: '17:00' },
        tue: { open: true, start: '08:00', end: '17:00' },
        wed: { open: true, start: '08:00', end: '17:00' },
        thu: { open: true, start: '08:00', end: '20:00' },
        fri: { open: true, start: '08:00', end: '18:00' },
        sat: { open: false, start: '09:00', end: '17:00' },
        sun: { open: false, start: '10:00', end: '17:00' },
      },
    };
    assert.equal(service.staffSetOpeningHours({ pharmacyId: PHARMACY, hours: customHours }).ok, true);

    // Submit a full patient consultation so provenance + v2 review attestation apply.
    const reg = service.register({ email: 'overhaul-backup@example.invalid', password: PASS, locale: 'fr' });
    const session = service.sessionFromToken(reg.token);
    const created = service.createConsultation({ accountId: session.account.id, locale: 'fr' });
    const saved = service.saveConsultation({
      accountId: session.account.id,
      consultationId: created.consultation.id,
      revision: 0,
      operationId: 'op-overhaul-1',
      publicAnswers: PUBLIC,
      privateAnswers: PRIVATE,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const submitted = service.submitConsultation({
      accountId: session.account.id,
      consultationId: created.consultation.id,
      revision: saved.revision,
      pharmacyId: PHARMACY,
      publicAnswers: PUBLIC,
      privateAnswers: PRIVATE,
      submissionId: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000099',
    });
    assert.equal(submitted.ok, true, JSON.stringify(submitted));

    const attested = service.staffAttestReview({
      pharmacyId: PHARMACY,
      consultationId: created.consultation.id,
      staffUser: 'pharm-overhaul',
      role: 'pharmacist',
    });
    assert.equal(attested.ok, true, JSON.stringify(attested));
    assert.equal(attested.review.digestVersion, 2);

    // Mutate workflow progress steps and urgency AFTER v2 review attestation.
    assert.equal(service.staffSetUrgency({
      pharmacyId: PHARMACY, consultationId: created.consultation.id, urgency: 'urgent',
    }).ok, true);
    assert.equal(service.staffUpdateProgressStep({
      pharmacyId: PHARMACY, consultationId: created.consultation.id, step: 'documentation', done: true,
    }).ok, true);
    assert.equal(service.staffAttestReview({
      pharmacyId: PHARMACY,
      consultationId: created.consultation.id,
      staffUser: 'pharm-overhaul',
      role: 'pharmacist',
    }).idempotent, true);

    // Standalone multi-interval follow-up.
    const fu = service.staffCreateStandaloneFollowUp({
      pharmacyId: PHARMACY,
      staffUser: 'pharm-overhaul',
      firstName: 'Jean',
      lastName: 'Backup',
      phone: '5145550198',
      ramq: 'BACJ85020200',
      rxNumber: 'RX-777',
      rxRef: 'REF-777',
      actType: 'Labo',
      firstDueOn: '2026-11-25',
      intervalDays: 7,
      plannedCount: 2,
      urgency: 'urgent',
      initials: 'PO',
      note: 'Contrôle créatinine',
    });
    assert.equal(fu.ok, true, JSON.stringify(fu));

    // Export and restore into a clean store.
    const backup = service.createBackup({ pharmacyId: PHARMACY });
    assert.equal(backup.ok, true, JSON.stringify(backup));
    const restored = targetService.restoreBackup({
      pharmacyId: PHARMACY, envelope: backup.envelope, confirm: true,
    });
    assert.equal(restored.ok, true, JSON.stringify(restored));

    // Assert opening hours, urgency, progressSteps, standalone follow-ups, and v2 review survived!
    const restoredHours = targetService.staffGetOpeningHours({ pharmacyId: PHARMACY });
    assert.deepEqual(restoredHours.openingHours, customHours);

    const restoredCase = targetService.staffCase({
      pharmacyId: PHARMACY, consultationId: created.consultation.id,
    });
    assert.equal(restoredCase.ok, true, JSON.stringify(restoredCase));
    assert.equal(restoredCase.consultation.urgency, 'urgent');
    assert.equal(restoredCase.currentReview?.digestVersion, 2);
    assert.equal(restoredCase.currentReview?.reviewer, 'pharm-overhaul');
    assert.equal(restoredCase.currentReview?.role, 'pharmacist');
    assert.equal(
      restoredCase.progressSteps.find((s) => s.id === 'documentation')?.done,
      true,
    );

    const restoredFollowUpCase = targetService.staffCase({
      pharmacyId: PHARMACY, consultationId: fu.consultationId,
    });
    assert.equal(restoredFollowUpCase.ok, true);
    assert.equal(restoredFollowUpCase.followUps.length, 2);
    assert.equal(restoredFollowUpCase.followUps[0].rxNumber, 'RX-777');
    assert.equal(restoredFollowUpCase.followUps[0].rxRef, 'REF-777');
    assert.equal(restoredFollowUpCase.followUps[0].actType, 'Labo');
    assert.equal(restoredFollowUpCase.followUps[0].intervalDays, 7);
    assert.equal(restoredFollowUpCase.followUps[0].plannedCount, 2);
    assert.equal(restoredFollowUpCase.followUps[0].initials, 'PO');
    assert.equal(restoredFollowUpCase.followUps[0].urgency, 'urgent');
    assert.equal(restoredFollowUpCase.followUps[1].dueOn, '2026-12-02');
    assert.equal(restoredFollowUpCase.followUps[1].occurrenceIndex, 2);
  } finally {
    store.close();
    targetStore.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dashboard surface exposes the five-step workflow, tabbed collecte, merged pharmacist section, and retired-section removal', () => {
  const WORKFLOW_STEPS = ['patient_form', 'tech_confirmed', 'intervention', 'follow_up', 'completed'];
  const tableauHtml = fs.readFileSync(new URL('../site/tableau.html', import.meta.url), 'utf8');
  const tableauJs = fs.readFileSync(new URL('../site/tableau.js', import.meta.url), 'utf8');
  const tableauConstantsJs = fs.readFileSync(new URL('../site/tableau-constants.js', import.meta.url), 'utf8');
  const vaultJs = fs.readFileSync(new URL('../site/pharmacy-vault.js', import.meta.url), 'utf8');

  const progressSteps = (source) => {
    const start = source.indexOf('const PROGRESS_STEPS = [');
    assert.ok(start >= 0, 'PROGRESS_STEPS declaration');
    const end = source.indexOf('];', start);
    assert.ok(end > start, 'PROGRESS_STEPS close');
    return [...source.slice(start, end).matchAll(/id:\s*'([^']+)'/g)].map((match) => match[1]);
  };
  assert.deepEqual(progressSteps(tableauConstantsJs), WORKFLOW_STEPS);
  assert.deepEqual(progressSteps(vaultJs), WORKFLOW_STEPS);

  // Resolve an element's character range from the marker index so containment and ordering
  // can be asserted on the real markup (handles nested elements of the same tag).
  const rangeFromIndex = (markerIndex) => {
    if (markerIndex < 0) return null;
    const openStart = tableauHtml.lastIndexOf('<', markerIndex);
    const openEnd = tableauHtml.indexOf('>', markerIndex);
    const tag = /^<([a-zA-Z0-9-]+)/.exec(tableauHtml.slice(openStart))?.[1]?.toLowerCase();
    if (openStart < 0 || openEnd < 0 || !tag) return null;
    const tagRe = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
    tagRe.lastIndex = openStart;
    let depth = 0;
    let match;
    while ((match = tagRe.exec(tableauHtml))) {
      if (match[1] === '/') {
        depth -= 1;
        if (depth === 0) {
          return { start: openStart, innerStart: openEnd + 1, innerEnd: match.index, end: tagRe.lastIndex };
        }
      } else if (!/\/>$/.test(match[0])) {
        depth += 1;
      }
    }
    return { start: openStart, innerStart: openEnd + 1, innerEnd: tableauHtml.length, end: tableauHtml.length };
  };
  const byId = (id) => rangeFromIndex(tableauHtml.indexOf(`id="${id}"`));
  const byClass = (className) => rangeFromIndex(tableauHtml.indexOf(`class="${className}"`));
  const inside = (outer, inner, label) => {
    assert.ok(outer, `missing container for ${label}`);
    assert.ok(inner, `missing element for ${label}`);
    assert.ok(inner.start > outer.innerStart && inner.end < outer.innerEnd, label);
  };

  // Patients tab/panel and the core capture dialogs are present in the markup.
  assert.match(tableauHtml, /id="patients-panel"/);
  assert.match(tableauHtml, /data-panel="patients"[^>]*>\s*Patients/);
  assert.doesNotMatch(tableauHtml, /id="tech-capture-dropzone"/);
  assert.match(tableauHtml, /id="pharm-capture-dropzone"/);
  assert.match(tableauHtml, /id="pharm-capture-info-btn"/);
  assert.match(tableauHtml, /id="pharm-capture-info"/);
  assert.match(tableauHtml, /id="complete-confirm-dialog"/);

  // The claim workflow moved into its own modal, launched from the cases panel.
  const claimDialog = byId('claim-dialog');
  inside(claimDialog, byId('claim-panel'), '#claim-panel inside #claim-dialog');
  inside(claimDialog, byId('claim-close'), '#claim-close inside #claim-dialog');
  inside(byId('cases-panel'), byId('cases-claim-open'), '#cases-claim-open inside #cases-panel');

  // Settings panel keeps a clean 6-tab tablist (Horaire merged into Pharmacie), the posters card, QR opener and all six KPI stats inline …
  const settingsPanel = byId('settings-panel');
  const settingsTabs = byId('settings-tabs');
  inside(settingsPanel, settingsTabs, '#settings-tabs inside #settings-panel');
  for (const tabKey of ['pharmacy', 'accueil', 'ai', 'storage', 'import', 'stats']) {
    inside(settingsTabs, byId(`settings-tab-${tabKey}`), `#settings-tab-${tabKey} inside #settings-tabs`);
    inside(settingsPanel, byId(`settings-pane-${tabKey}`), `#settings-pane-${tabKey} inside #settings-panel`);
  }
  assert.equal(tableauHtml.includes('id="settings-tab-hours"'), false, 'Horaire tab merged into Pharmacie');
  inside(byId('settings-pane-pharmacy'), byId('opening-hours-section'), '#opening-hours-section inside #settings-pane-pharmacy');
  assert.doesNotMatch(tableauHtml, /schedule-import-suivis-btn/);
  assert.doesNotMatch(tableauHtml, /Indiquez au moins un numéro Rx #/);
  assert.doesNotMatch(tableauHtml, /id="direct-link-open"/);
  assert.match(tableauHtml, /id="qr-print-open"/);
  inside(settingsPanel, byId('settings-posters-card'), '#settings-posters-card inside #settings-panel');
  inside(settingsPanel, byId('settings-qr-open'), '#settings-qr-open inside #settings-panel');
  const statsSection = byId('settings-stats-section');
  inside(settingsPanel, statsSection, '#settings-stats-section inside #settings-panel');
  for (const statId of [
    'stat-cases-open', 'stat-cases-done', 'stat-cases-urgent',
    'stat-followups-count', 'stat-avg-duration', 'stat-categories-breakdown',
  ]) {
    inside(statsSection, byId(statId), `#${statId} inside #settings-stats-section`);
  }
  // … while the QR studio itself now lives inside its own dialog.
  const qrDialog = byId('settings-qr-dialog');
  const qrStudio = byId('settings-qr-studio');
  inside(qrDialog, qrStudio, '#settings-qr-studio inside #settings-qr-dialog');
  inside(qrDialog, byId('settings-qr-close'), '#settings-qr-close inside #settings-qr-dialog');
  assert.ok(qrStudio.start < settingsPanel.start || qrStudio.end > settingsPanel.end,
    '#settings-qr-studio must live outside #settings-panel');

  // The case header is a collapsible identity row (no close button) with urgency + timer actions.
  assert.ok(byId('case-detail-identity'), '#case-detail-identity exists');
  assert.equal(tableauHtml.includes('id="case-detail-close"'), false, '#case-detail-close is retired');
  const contextActions = byClass('case-detail-context-actions');
  inside(contextActions, byId('case-urgent-toggle'), '#case-urgent-toggle inside .case-detail-context-actions');
  inside(contextActions, byId('case-elapsed-timer'), '#case-elapsed-timer inside .case-detail-context-actions');

  // Right rail hosts the toolbox, patient-history, scroll-top and permanent delete controls; jump shortcuts are removed.
  const rail = byId('workflow-progress-panel');
  for (const railId of ['rail-toolbox-btn', 'rail-patient-link-btn', 'rail-scroll-top-btn', 'rail-delete-case-btn']) {
    inside(rail, byId(railId), `#${railId} inside #workflow-progress-panel`);
  }
  assert.ok(byId('patient-link-dialog'), '#patient-link-dialog exists');
  assert.ok(byId('delete-case-confirm-dialog'), '#delete-case-confirm-dialog exists');
  assert.match(tableauHtml, /<div class="table-wrap" id="lab-panel-body" hidden>/, '#lab-panel-body starts hidden');
  for (const sectionId of ['section-patient-form', 'section-tech-intake', 'section-pharmacist-eval', 'section-followups']) {
    assert.match(
      tableauHtml,
      new RegExp(`<button type="button" class="dossier-section-head stage-collapse-btn" data-collapse-section="${sectionId}"`),
      `full-width clickable header button for ${sectionId}`,
    );
  }
  assert.doesNotMatch(tableauHtml, /stage-collapse-btn[^>]*>Réduire</, 'standalone Réduire buttons replaced by full-header accordions');

  // Patient translation banner lives inside #section-patient-form.
  const patientSection = byId('section-patient-form');
  inside(patientSection, byId('case-translation-banner'), '#case-translation-banner inside #section-patient-form');

  // Tech Collecte de données holds tabs (Générales + inline Biométrie, Signes vitaux, Laboratoires)
  // above #tech-ingest-block, and Initiales + Confirmer Tech fit in one .tech-confirm-stack line.
  const techSection = byId('section-tech-intake');
  const complements = byId('tech-complements-details');
  const collecteTabs = byId('tech-collecte-tabs');
  const ingest = byId('tech-ingest-block');
  const bioInline = byId('tech-biometrics-inline');
  const confirmStack = byClass('tech-confirm-stack');
  inside(techSection, complements, '#tech-complements-details inside #section-tech-intake');
  inside(complements, collecteTabs, '#tech-collecte-tabs inside #tech-complements-details');
  for (const tabKey of ['general', 'vitals', 'labs']) {
    inside(collecteTabs, byId(`collecte-tab-${tabKey}`), `#collecte-tab-${tabKey} inside #tech-collecte-tabs`);
    inside(complements, byId(`tech-collecte-pane-${tabKey}`), `#tech-collecte-pane-${tabKey} inside #tech-complements-details`);
  }
  inside(byId('tech-collecte-pane-general'), bioInline, '#tech-biometrics-inline inside #tech-collecte-pane-general');
  assert.ok(byId('tech-initials').start > confirmStack.innerStart && byId('tech-initials').start < confirmStack.innerEnd, '#tech-initials inside .tech-confirm-stack');
  inside(confirmStack, byId('tech-confirm-btn'), '#tech-confirm-btn inside .tech-confirm-stack');
  assert.ok(complements.start < ingest.start, '#tech-complements-details above #tech-ingest-block');

  // Intervention pharmacien combines Décision rapide, side-by-side .pharm-note-split (Précisions on left leading into framed Note clinique on right
  // with clean template dropdown), side-by-side .pharm-plan-split (Plan d’action patient + compact Références on left, compact traffic-light Claimability + (+) modal on right),
  // single Requête labo / Avis médecin buttons (no duplicates in Suivi or header), streamlined Autres exports menu, and compact .ai-footer-bar.
  const pharmSection = byId('section-pharmacist-eval');
  const aiPanel = byId('ai-clinical-panel');
  const planGrid = byClass('pharm-plan-grid pharm-note-split');
  const clarCol = byClass('pharm-clar-col');
  const planMain = byClass('pharm-plan-main pharm-note-col');
  const planLeft = byClass('pharm-plan-left');
  const planSide = byClass('pharm-plan-side');
  const clarBox = byClass('field pharmacist-clarification-box');
  const refCard = byId('ai-references-card');
  const claimBox = byId('ai-claimability-box');
  const interBlock = byId('intervention-block');
  const aiFooter = byId('ai-engine-meta');
  inside(pharmSection, aiPanel, '#ai-clinical-panel inside #section-pharmacist-eval');
  inside(pharmSection, planGrid, '.pharm-plan-grid inside #section-pharmacist-eval');
  inside(planGrid, clarCol, '.pharm-clar-col inside .pharm-plan-grid');
  inside(planGrid, planMain, '.pharm-plan-main inside .pharm-plan-grid');
  inside(clarCol, clarBox, '.pharmacist-clarification-box inside .pharm-clar-col');
  inside(planMain, byId('eval-assessment'), '#eval-assessment inside .pharm-plan-main');
  const evalTplSelect = byId('eval-template-select');
  inside(planMain, evalTplSelect, '#eval-template-select inside .pharm-plan-main');
  assert.doesNotMatch(
    tableauHtml.slice(evalTplSelect.innerStart, evalTplSelect.innerEnd),
    /Modèle\s*:/,
    '#eval-template-select options must not repeat "Modèle :"',
  );
  inside(pharmSection, interBlock, '#intervention-block inside #section-pharmacist-eval');
  inside(interBlock, planLeft, '.pharm-plan-left inside #intervention-block');
  inside(planLeft, byId('intervention-patient-summary'), '#intervention-patient-summary inside .pharm-plan-left');
  inside(planLeft, byId('case-patient-plan-btn'), '#case-patient-plan-btn inside .pharm-plan-left');
  inside(interBlock, refCard, '#ai-references-card full-width inside #intervention-block below .pharm-plan-split');
  inside(interBlock, planSide, '.pharm-plan-side inside #intervention-block');
  inside(planSide, claimBox, '#ai-claimability-box inside .pharm-plan-side');
  inside(claimBox, byId('ai-claimability-law-pill'), '#ai-claimability-law-pill inside #ai-claimability-box');
  inside(claimBox, byId('ai-claimability-detail-btn'), '#ai-claimability-detail-btn inside #ai-claimability-box');
  inside(interBlock, byId('patient-summary-sync-badge'), '#patient-summary-sync-badge inside #intervention-block');
  inside(interBlock, byId('intervention-lab-req-btn'), '#intervention-lab-req-btn inside #intervention-block');
  inside(interBlock, byId('intervention-doctor-notice-btn'), '#intervention-doctor-notice-btn inside #intervention-block');
  inside(interBlock, byId('print-case-btn'), '#print-case-btn inside #intervention-block');
  inside(interBlock, byId('export-case-pdf-btn'), '#export-case-pdf-btn inside #intervention-block');
  inside(interBlock, byId('ai-preview-btn'), '#ai-preview-btn inside #intervention-block');
  assert.equal(tableauHtml.includes('id="local-print-header-details"'), false, '#local-print-header-details removed');
  assert.equal(tableauHtml.includes('id="ai-explainer-details"'), false, '#ai-explainer-details removed');
  assert.equal(tableauHtml.includes('id="ai-analyze-btn"'), false, 'duplicate #ai-analyze-btn removed');
  assert.equal(tableauHtml.includes('id="case-fu-doctor-btn"'), false, 'duplicate #case-fu-doctor-btn removed from Suivi');
  assert.equal(tableauHtml.includes('id="case-fu-lab-btn"'), false, 'duplicate #case-fu-lab-btn removed from Suivi');
  assert.equal(tableauHtml.includes('id="case-lab-req-btn"'), false, 'duplicate #case-lab-req-btn removed from header');
  assert.equal(tableauHtml.includes('id="case-doctor-notice-btn"'), false, 'duplicate #case-doctor-notice-btn removed from header');
  inside(pharmSection, aiFooter, '#ai-engine-meta inside #section-pharmacist-eval');
  inside(aiFooter, byId('pharm-ai-judgment-disclaimer'), '#pharm-ai-judgment-disclaimer inside #ai-engine-meta');
  inside(aiFooter, byId('ai-open-settings-btn'), '#ai-open-settings-btn inside #ai-engine-meta');
  const queueRail = byId('cases-queue-rail');
  inside(queueRail, byId('case-list-collapse-btn'), '#case-list-collapse-btn inside #cases-queue-rail');
  assert.ok(tableauHtml.slice(queueRail.innerStart, queueRail.innerEnd).includes('id="case-search"'), '#case-search inside #cases-queue-rail');
  inside(queueRail, byId('case-filter-toggle-btn'), '#case-filter-toggle-btn inside #cases-queue-rail');
  inside(queueRail, byId('case-filter-popover'), '#case-filter-popover inside #cases-queue-rail');
  inside(byId('case-filter-popover'), byId('case-group'), '#case-group inside #case-filter-popover');
  inside(byId('case-filter-popover'), byId('case-urgency-filter'), '#case-urgency-filter inside #case-filter-popover');
  inside(byId('case-filter-popover'), byId('case-sort'), '#case-sort inside #case-filter-popover');
  assert.match(tableauHtml, /data-case-group="open"[^>]*aria-pressed="true"/, 'unwrapped filter pills highlight default Ouvertes');
  assert.match(tableauHtml, /id="vacc-btnRangeToggle"/, 'vaccination range toggle present');
  assert.match(tableauHtml, /id="vacc-scheduleDateEnd"/, 'vaccination end date input present');
  assert.match(tableauHtml, /id="followup-edit-reopen"/, 'follow-up edit dialog includes Reopen button');
  inside(queueRail, byId('case-list'), '#case-list inside #cases-queue-rail');
  inside(byId('case-detail'), byId('case-list-toggle-btn'), '#case-list-toggle-btn inside #case-detail');
  assert.match(tableauHtml, /id="case-list-toggle-btn"[^>]*aria-controls="case-list"/, '#case-list-toggle-btn controls #case-list');
  assert.equal(tableauHtml.includes('class="cases-toolbar"'), false, 'full-width .cases-toolbar row removed in favor of compact left rail');
  assert.ok(byId('claimability-detail-dialog'), '#claimability-detail-dialog exists');

  // Depersonalized preview modal + printable case sheet live at root dialog/sheet level (no inline #ai-preview-details).
  const previewDialog = byId('ai-preview-dialog');
  inside(previewDialog, byId('ai-brief-preview'), '#ai-brief-preview inside #ai-preview-dialog');
  assert.ok(byId('case-print-sheet'), '#case-print-sheet exists');
  assert.equal(tableauHtml.includes('id="ai-preview-details"'), false, '#ai-preview-details is retired');

  // Paramètres -> IA exposes the default clinical note template selector with all 6 styles.
  const aiPane = byId('settings-pane-ai');
  const tplSelect = byId('ai-default-template-select');
  inside(aiPane, tplSelect, '#ai-default-template-select inside #settings-pane-ai');
  const tplSelectMarkup = tableauHtml.slice(tplSelect.innerStart, tplSelect.innerEnd);
  for (const tplVal of ['soap', 'soapier', 'dap', 'plan-de-soins', 'condition-mineure', 'ajustement']) {
    assert.match(tplSelectMarkup, new RegExp(`<option value="${tplVal}"`), `missing default template option ${tplVal}`);
  }

  // Follow-up stage consolidates AI rationale, inline edit toggle, 1-click Planifier suivi (IA), Aucun suivi, and collapsed manual details.
  const followUpSection = byId('section-followups');
  const followUpAiBox = byId('followup-ai-box');
  inside(followUpSection, followUpAiBox, '#followup-ai-box inside #section-followups');
  inside(followUpAiBox, byId('followup-ai-edit-btn'), '#followup-ai-edit-btn inside #followup-ai-box');
  inside(followUpAiBox, byId('followup-ai-edit-input'), '#followup-ai-edit-input inside #followup-ai-box');
  inside(followUpAiBox, byId('followup-ai-apply-btn'), '#followup-ai-apply-btn inside #followup-ai-box');
  inside(followUpAiBox, byId('no-followup-btn'), '#no-followup-btn inside #followup-ai-box');
  inside(followUpSection, byId('case-complete-bar'), '#case-complete-bar inside #section-followups');
  inside(byId('case-complete-bar'), byId('case-complete-btn'), '#case-complete-btn inside #case-complete-bar');
  assert.match(tableauHtml.slice(byId('followup-ai-apply-btn').innerStart, byId('followup-ai-apply-btn').innerEnd), /Planifier suivi \(IA\)/);
  inside(followUpSection, byId('case-fu-manual-details'), '#case-fu-manual-details inside #section-followups');
  assert.doesNotMatch(tableauHtml, /<details id="case-fu-manual-details"[^>]*\bopen\b/, '#case-fu-manual-details starts collapsed');

  // New-dossier validation and quick follow-up controls are wired in the markup.
  for (const id of [
    'new-dossier-validate-btn', 'case-fu-manual-details',
    'quick-patient-name', 'quick-urgent-toggle', 'quick-ai-note', 'quick-ai-fill-btn', 'quick-ai-items',
  ]) {
    assert.ok(byId(id), `#${id} exists`);
  }
  assert.match(tableauHtml, /class="quick-panel-head"[\s\S]*id="quick-title"[\s\S]*id="quick-urgent-toggle"/);
  assert.match(tableauHtml, /<input type="hidden" id="case-fu-act"/);
  assert.match(tableauHtml, /<input type="hidden" id="quick-act-type"/);

  // The dashboard script drives the modal/panel/rail controls and the six KPI stats.
  for (const id of [
    'claim-dialog', 'claim-panel', 'claim-close', 'cases-claim-open',
    'settings-qr-open', 'settings-qr-dialog', 'settings-qr-close', 'settings-qr-studio',
    'rail-toolbox-btn', 'rail-patient-link-btn', 'rail-scroll-top-btn', 'rail-delete-case-btn',
    'patient-link-dialog', 'delete-case-confirm-dialog', 'pharmacy-case-delete',
    'case-detail-identity', 'case-urgent-toggle', 'case-elapsed-timer', 'new-dossier-validate-btn',
    'ai-default-template-select', 'ai-preview-btn', 'ai-preview-dialog', 'ai-brief-preview',
    'export-case-pdf-btn', 'case-print-sheet',
    'followup-ai-box', 'followup-ai-edit-btn', 'followup-ai-edit-input', 'followup-ai-apply-btn', 'no-followup-btn', 'case-complete-bar', 'case-complete-btn',
    'quick-ai-note', 'quick-ai-fill-btn', 'quick-ai-items',
    'stat-cases-open', 'stat-cases-done', 'stat-cases-urgent', 'stat-followups-count',
    'stat-avg-duration', 'stat-categories-breakdown', 'tech-collecte-tabs', 'patient-summary-sync-badge',
  ]) {
    assert.match(tableauJs, new RegExp(`['"]${id}['"]`), id);
  }
  assert.match(tableauJs, /\badvanceToStage\b/, 'advanceToStage helper defined');

  // Retired sections/controls and old Plan rapide / Tech AI / DKG / NL follow-up panels are gone from the rendered dashboard.
  for (const id of [
    'section-documentation', 'section-closure', 'section-intervention', 'workflow-jump-ai',
    'rail-jump-tech-btn', 'rail-jump-eval-btn', 'rail-jump-followup-btn',
    'tech-complements-none-missing', 'tech-biometrics-details', 'tech-vitals-details', 'tech-labs-details',
    'tech-ai-guidance', 'ai-dkg-sources-box', 'ai-preview-details',
    'case-fu-nl-input', 'case-fu-ai-plan-btn', 'followup-ai-suggest-btn',
    'ai-plan-details', 'ai-plan-card', 'ai-plan-custom-input', 'ai-document-plan-btn',
    'calc-optional-details', 'calc-optional-grid',
    'open-slot-row', 'open-slot-chips', 'quick-first-name', 'quick-last-name',
    'quick-initials', 'quick-manual-details', 'quick-interval', 'quick-count',
  ]) {
    assert.equal(tableauHtml.includes(`id="${id}"`), false, `tableau.html must not contain #${id}`);
    assert.equal(tableauJs.includes(`'${id}'`), false, `tableau.js must not reference #${id}`);
  }
  const consultationDisplayJs = fs.readFileSync(new URL('../site/consultation-display.js', import.meta.url), 'utf8');
  const intakeCss = ['tokens.css', 'intake.css', 'tableau.css']
    .map((f) => fs.readFileSync(new URL(`../site/${f}`, import.meta.url), 'utf8'))
    .join('\n');
  for (const [name, src] of Object.entries({
    'tableau.html': tableauHtml,
    'tableau.js': tableauJs,
    'consultation-display.js': consultationDisplayJs,
  })) {
    assert.doesNotMatch(src, /Pharmasoins MCP|DKG clinique/i, `${name} must not expose internal MCP/DKG branding`);
    assert.doesNotMatch(src, /Analyse déterministe sans transmission externe/i, `${name} must not emit deterministic-fallback footer noise`);
  }
  assert.match(consultationDisplayJs, /summary-subjective-card/);
  assert.match(consultationDisplayJs, /summary-subjective-text/);
  assert.match(consultationDisplayJs, /summary-qa-details/);
  assert.match(consultationDisplayJs, /qaDetails\.open\s*=\s*false/);
  assert.match(intakeCss, /\.pharm-plan-grid\b/);
  assert.match(intakeCss, /\.ai-footer-bar\b/);
  assert.match(intakeCss, /\.case-print-sheet\b/);
  assert.doesNotMatch(tableauHtml, /Sans PII/);
  assert.doesNotMatch(tableauJs, /Sans PII/);
  assert.doesNotMatch(vaultJs, /Sans PII/);
  assert.doesNotMatch(tableauJs, /section-documentation|section-closure|section-intervention/);

  // Non-dismissible staff identification modal + self-hosted SaMD lock runtime checks.
  const staffDialog = byId('vault-staff-dialog');
  inside(staffDialog, byId('vault-staff-dialog-lock'), '#vault-staff-dialog-lock inside #vault-staff-dialog');
  inside(staffDialog, byId('vault-staff-dialog-close'), '#vault-staff-dialog-close inside #vault-staff-dialog');
  inside(staffDialog, byId('vault-staff-select-confirm'), '#vault-staff-select-confirm inside #vault-staff-dialog');
  assert.match(tableauJs, /\bisStaffSelectionMandatory\b/);
  assert.match(tableauJs, /vault-staff-dialog[\s\S]*addEventListener\('cancel'/);
  assert.match(tableauJs, /vault-staff-dialog[\s\S]*addEventListener\('close'/);

  const shStart = tableauJs.indexOf('function extractClientReportedRedFlags');
  const shEnd = tableauJs.indexOf('function takeAiFailureMessage');
  assert.ok(shStart > 0 && shEnd > shStart, 'extractClientReportedRedFlags and normalizeSelfHostedReply present in tableau.js');
  const shHelpers = new Function(
    'AI_MODE_SELF_HOSTED',
    'selfHostedAiMeta',
    `${tableauJs.slice(shStart, shEnd)}\nreturn { extractClientReportedRedFlags, normalizeSelfHostedReply };`,
  )('self-hosted', (m) => ({ provider: 'self-hosted', model: m }));

  const guarded = shHelpers.normalizeSelfHostedReply({
    model: 'qwen-local',
    data: {
      triage: 'rouge',
      triageLabel: 'Urgent 911',
      urgency: 'rouge',
      planRapide: [{ title: 'Prescrire amoxicilline 500 mg' }],
      recommendedPlan: ['Prescrire antibio'],
      soapDraft: 'S: Mal de gorge.\nA: Note documentaire à valider.',
      decisionRapide: {
        triage: 'jaune',
        reportedRedFlags: ['Faux signal LLM non déclaré'],
        scores: [{ name: 'Centor inventé', score: 9, max: 4 }],
        headline: 'Synthèse documentaire',
        rationale: 'Résumé factuel',
        attentionPoints: ['Allergie pénicilline à vérifier'],
      },
    },
  }, {
    id: 'case_rf_1',
    form: {
      answers: {
        dynamicQa: [
          { id: 'throat_breath', group: 'red_flags', redFlagIf: 'yes', question: 'Difficulté à respirer ?', answer: 'Oui' },
          { id: 'throat_fever', group: 'clinical', question: 'Fièvre ?', answer: 'Oui' },
        ],
      },
    },
  });
  assert.equal(guarded.documentationOnly, true);
  assert.equal(guarded.triage, null);
  assert.equal('triageLabel' in guarded, false);
  assert.equal('recommendedPlan' in guarded, false);
  assert.deepEqual(guarded.planRapide, []);
  assert.equal(guarded.decisionRapide.documentationOnly, true);
  assert.equal(guarded.decisionRapide.triage, null);
  assert.equal('scores' in guarded.decisionRapide, false);
  assert.deepEqual(guarded.decisionRapide.reportedRedFlags, ['Difficulté à respirer ? (Oui)']);
});

test('Wave 2B: vault session TTL, recovery key guard, and direct-mode secret stripping', () => {
  assert.equal(VAULT_ACTIVE_SESSION_TTL_MS, 0);
  assert.equal(isRecoveryKeyLike('PS-ABCD-EFGH-IJKL-MNOP'), true);
  assert.equal(isRecoveryKeyLike('PS-ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567'), true);
  assert.equal(isRecoveryKeyLike('PSABCDEFGH23456723'), true);
  assert.equal(isRecoveryKeyLike('phrase-secrete-longue-12'), false);

  const store = new Map();
  const hadOwn = Object.hasOwn(globalThis, 'sessionStorage');
  const prevStorage = globalThis.sessionStorage;
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
  });
  try {
    clearActiveVaultSession();
    setActiveVaultSession({ mode: 'folder', secret: 'PS-ABCD-EFGH-IJKL-MNOP', direct: false, pharmacyName: 'Test' });
    assert.equal(store.has(VAULT_ACTIVE_SESSION_KEY), false, 'recovery key must not be persisted');
    assert.equal(peekActiveVaultSession(), null);

    setActiveVaultSession({ mode: 'folder', secret: 'PS-ABCD-EFGH-IJKL-MNOP', direct: true, pharmacyName: 'Direct' });
    const directSession = peekActiveVaultSession();
    assert.equal(directSession?.direct, true);
    assert.equal(directSession?.secret, '', 'direct mode must strip secret');

    clearActiveVaultSession();
    setActiveVaultSession({ mode: 'folder', secret: 'mot-de-passe-equipe-123', direct: false, pharmacyName: 'Protected' });
    const pwSession = peekActiveVaultSession();
    assert.equal(pwSession?.direct, false);
    assert.equal(pwSession?.secret, 'mot-de-passe-equipe-123');
    clearActiveVaultSession();
  } finally {
    if (hadOwn) {
      Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, writable: true, value: prevStorage });
    } else {
      delete globalThis.sessionStorage;
    }
  }
});

test('Wave 2B: zero innerHTML in site JS, reset recovery link, dead DOM pruning, and dark-mode contrast', () => {
  const siteDir = new URL('../site/', import.meta.url);
  const jsFiles = fs.readdirSync(siteDir).filter((name) => name.endsWith('.js'));
  assert.ok(jsFiles.length >= 5, 'expected site JS files');
  for (const name of jsFiles) {
    const src = fs.readFileSync(new URL(name, siteDir), 'utf8');
    assert.equal(/\.innerHTML\b/.test(src), false, `${name} must not use .innerHTML`);
  }
  for (const legacyFile of ['../clinical/public/consultation/patient.js', '../clinical/public/consultation/staff.js']) {
    const legacySrc = fs.readFileSync(new URL(legacyFile, import.meta.url), 'utf8');
    assert.equal(/\.innerHTML\b/.test(legacySrc), false, `${legacyFile} must not use .innerHTML`);
    assert.equal(/\.document\.write\b/.test(legacySrc), false, `${legacyFile} must not use document.write`);
  }
  const codeqlYml = fs.readFileSync(new URL('../.github/workflows/codeql.yml', import.meta.url), 'utf8');
  const codeqlActions = [...codeqlYml.matchAll(/uses: ([^@\s]+)@([0-9a-f]+)/g)];
  assert.ok(codeqlActions.length >= 3, 'codeql workflow uses pinned actions');
  for (const [, actionName, sha] of codeqlActions) assert.match(sha, /^[0-9a-f]{40}$/, actionName);
  const dependabotYml = fs.readFileSync(new URL('../.github/dependabot.yml', import.meta.url), 'utf8');
  assert.match(dependabotYml, /package-ecosystem:\s*["']?npm["']?/);
  assert.match(dependabotYml, /package-ecosystem:\s*["']?github-actions["']?/);

  const tableauHtml = fs.readFileSync(new URL('../site/tableau.html', import.meta.url), 'utf8');
  const tableauJs = fs.readFileSync(new URL('../site/tableau.js', import.meta.url), 'utf8');
  const connexionHtml = fs.readFileSync(new URL('../site/connexion.html', import.meta.url), 'utf8');
  const connexionJs = fs.readFileSync(new URL('../site/connexion.js', import.meta.url), 'utf8');
  const siteLangJs = fs.readFileSync(new URL('../site/site-lang.js', import.meta.url), 'utf8');
  const intakeCss = ['tokens.css', 'intake.css', 'tableau.css']
    .map((f) => fs.readFileSync(new URL(`../site/${f}`, import.meta.url), 'utf8'))
    .join('\n');

  assert.match(tableauHtml, /<template id="vacc-workspace-template">/);
  assert.match(tableauHtml, /id="vault-create-law25-notice"/);
  assert.match(tableauHtml, /id="ai-mode-disabled"/);
  assert.match(tableauHtml, /<option value="900000">/);
  assert.doesNotMatch(siteLangJs, /\bfrHtmlCache\b|\bsetHtml\b/);
  assert.doesNotMatch(siteLangJs, /#schedule-panel \.eyebrow/);
  for (const tabKey of ['schedule', 'cases', 'vaccination', 'patients', 'history', 'tools', 'settings']) {
    assert.match(siteLangJs, new RegExp(`\\b${tabKey}:\\s*'`), `SITE_PAGE_EN.tableau.tabs missing ${tabKey}`);
  }

  const formEnd = connexionHtml.indexOf('</form>', connexionHtml.indexOf('id="reset-request-form"'));
  const panelEnd = connexionHtml.indexOf('</section>', connexionHtml.indexOf('id="reset-request-panel"'));
  const linkIdx = connexionHtml.indexOf('id="reset-vault-tableau-link"');
  const cancelIdx = connexionHtml.indexOf('id="reset-request-cancel"');
  assert.ok(formEnd > 0 && panelEnd > formEnd);
  assert.ok(linkIdx > formEnd && linkIdx < panelEnd, '#reset-vault-tableau-link outside form inside panel');
  assert.ok(cancelIdx > formEnd && cancelIdx < panelEnd, '#reset-request-cancel outside form inside panel');
  assert.match(connexionJs, /reset-vault-tableau-link/);
  assert.match(siteLangJs, /resetTableauLink/);

  // Law 25 AI settings: the dashboard now uses the two sanctioned providers (CQL Canada direct and
  // an operator-owned OpenAI-compatible server) through the shared /relay/v1 modules instead of BYOK.
  assert.match(tableauHtml, /id="ai-mode-cql"/);
  assert.equal(tableauHtml.includes('id="ai-mode-bedrock"'), false, 'tableau.html must not contain #ai-mode-bedrock');
  assert.equal(tableauHtml.includes('id="ai-mode-vertex"'), false, 'tableau.html must not contain #ai-mode-vertex');
  assert.equal(tableauHtml.includes('id="ai-fallback-card"'), false, 'tableau.html must not contain #ai-fallback-card');
  assert.match(tableauJs, /\/relay\/v1\/self-hosted-openai-provider\.js/);
  assert.match(tableauJs, /\/relay\/v1\/privacy-pipeline\.js/);
  assert.match(tableauJs, /function clearSensitiveDashboardDom\(\)/);
  const clearSensitiveBody = tableauJs.slice(
    tableauJs.indexOf('function clearSensitiveDashboardDom()'),
    tableauJs.indexOf('function clearSensitiveDashboardDom()') + 2400,
  );
  assert.match(clearSensitiveBody, /clearSelfHostedApiKey\(/);
  const signoutBody = tableauJs.slice(tableauJs.indexOf("onClick('signout'"));
  assert.match(signoutBody.slice(0, 1600), /clearSelfHostedApiKey\(/);
  assert.equal(/\.innerHTML\b/.test(tableauJs), false, 'tableau.js must not use .innerHTML');
  assert.doesNotMatch(tableauJs, /\bAI_BYOK_STORAGE_KEY\b|\bclearByokConfig\b/);
  assert.doesNotMatch(tableauJs, /\bopenrouter\b|\bOpenRouter\b|code_challenge|pkce/i);
  assert.doesNotMatch(tableauJs, /Clé de reprise externe : \$\{recoveryKey\}/);
  assert.match(tableauJs, /summary:\s*selectedCase\?\.clinical\?\.intervention\?\.summary\s*\?\?\s*''/);
  for (const deadId of [
    'doc-final-note', 'doc-save-btn', 'doc-ai-generate-btn', 'doc-copy-erp-btn',
    'eval-conditions', 'eval-meds', 'workflow-jump-ai', 'case-state',
    'case-appointment-at', 'case-appointment-slot', 'save-state', 'save-appointment',
    'clear-appointment', 'patient-link-select', 'patient-link-btn',
    'tech-complements-none-missing', 'intervention-inferred-badge', 'appointment-status',
  ]) {
    assert.equal(tableauJs.includes(`'${deadId}'`), false, `dead selector ${deadId} removed from tableau.js`);
  }

  // Task B (ui-fix-tableau): compact Horaire day view controls and inline note expander.
  const dayViewStart = tableauJs.indexOf('function renderDayCalendarView(');
  assert.ok(dayViewStart >= 0, 'renderDayCalendarView must exist');
  const dayViewBody = tableauJs.slice(dayViewStart, dayViewStart + 3200);
  assert.match(dayViewBody, /en \? 'Due today' : 'À faire aujourd’hui'/);
  assert.equal(dayViewBody.includes('sans heure précise'), false, 'Horaire day view untimed heading must stay concise');
  assert.equal(dayViewBody.includes('no set time'), false, 'Horaire day view untimed heading must stay concise in English');
  assert.match(dayViewBody, /addBtn\.textContent = '\+';/);
  assert.equal(dayViewBody.includes('+ Planifier'), false, 'Horaire day view slot button must be icon-only');
  assert.equal(dayViewBody.includes('+ Schedule'), false, 'Horaire day view slot button must be icon-only in English');
  assert.match(dayViewBody, /addBtn\.setAttribute\('aria-label', slotAriaLabel\)/);
  const noteStart = tableauJs.indexOf('const appendExpandableScheduleNote');
  assert.ok(noteStart >= 0, 'appendExpandableScheduleNote must exist');
  const noteBody = tableauJs.slice(noteStart, noteStart + 2400);
  assert.match(noteBody, /slot-note-expand-btn/);
  assert.equal(noteBody.includes('Voir plus'), false, 'schedule note expander must not render a Voir plus bar');
  assert.equal(noteBody.includes('Show more'), false, 'schedule note expander must not render a Show more bar');
  assert.match(noteBody, /Afficher la note complète/);
  assert.match(noteBody, /Réduire la note/);
  assert.match(noteBody, /Show full note/);
  assert.match(noteBody, /Collapse note/);

  assert.match(intakeCss, /\.collecte-btns button\[aria-pressed="true"\]\[data-val="yes"\]\s*\{[^}]*color:\s*var\(--accent-ink\)/);
  assert.match(intakeCss, /\.month-day\.selected \.day-count,\s*\.month-day\[aria-pressed="true"\] \.day-count\s*\{\s*background:\s*var\(--ps-surface\);\s*color:\s*var\(--ps-ink\);/);
  assert.match(intakeCss, /\.assisted-ai-btns button\[aria-pressed="true"\]\s*\{[^}]*color:\s*var\(--accent-ink\)/);
  assert.match(intakeCss, /\.assisted-category-grid \.category-card\[aria-checked="true"\] \.category-card-icon\s*\{[^}]*color:\s*var\(--accent-ink\)/);
});

test('Wave 3B hygiene: copy, print CSS, ARIA controls, language fallbacks and URL safety hold', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const docsHtml = readSite('documents.html');
  const faqHtml = readSite('faq.html');
  const conditionsHtml = readSite('conditions.html');
  const siteLangJs = readSite('site-lang.js');
  const tableauHtml = readSite('tableau.html');
  const tableauJs = readSite('tableau.js');
  const vaccJs = readSite('vaccination-view.js');
  const intakeCss = `${readSite('tokens.css')}\n${readSite('intake.css')}\n${readSite('tableau.css')}`;
  const formHtml = readSite('formulaire.html');
  const remiseHtml = readSite('remise.html');
  const remiseJs = readSite('remise.js');
  const themeJs = readSite('theme.js');
  const registerJs = readSite('register.js');
  const handoffJs = readSite('consultation-handoff.js');

  assert.doesNotMatch(docsHtml, /\bResend\b/);
  for (const [name, text] of Object.entries({
    'documents.html': docsHtml,
    'faq.html': faqHtml,
    'conditions.html': conditionsHtml,
    'site-lang.js': siteLangJs,
    'tableau.html': tableauHtml,
    'vaccination-view.js': vaccJs,
  })) {
    assert.doesNotMatch(text, /\bcoffre\b|encrypted vault/i, `${name} must not expose coffre/encrypted vault wording`);
  }
  assert.match(tableauJs, /--dir "<dossier-partage>"/);
  assert.doesNotMatch(tableauJs, /--dir "<dossier-du-coffre>"/);

  // Print CSS hygiene & screen hiding for QR print sheets.
  const normalizedCss = intakeCss.replace(/\r\n/g, '\n');
  for (const marker of [
    'print-color-adjust: exact;',
    'body.print-settings-qr[data-settings-qr-template="counter-stand"]',
    'body.print-settings-qr[data-settings-qr-template="bilingual-poster"]',
    'body.print-settings-qr[data-settings-qr-template="label"]',
    'body.print-settings-qr[data-settings-qr-template="receipt"]',
    '@media screen {\n  .patient-qr-print-sheet { display: none !important; }\n}',
    '@media screen {\n  .settings-qr-print-sheet { display: none !important; }\n}',
  ]) {
    assert.ok(normalizedCss.includes(marker), `Missing CSS rule: ${marker}`);
  }
  assert.doesNotMatch(intakeCss, /body\.print-poster\b/);

  // ARIA & keyboard fixes.
  assert.match(formHtml, /<input id="intake-photo-input" class="sr-only" type="file" accept="image\/\*">/);
  assert.doesNotMatch(formHtml, /id="intake-photo-input"[^>]*hidden/);
  assert.match(tableauHtml, /id="assisted-places-suggestions"[^>]*role="listbox"/);
  assert.doesNotMatch(tableauHtml, /<button\b[^>]*role="radio"[^>]*aria-pressed=/);
  assert.doesNotMatch(tableauHtml, /<button\b[^>]*aria-pressed=[^>]*role="radio"/);
  assert.match(tableauHtml, /<details id="patient-link-details"[^>]*\bopen\b/);
  for (const detailId of [
    'assisted-allergies-detail',
    'assisted-intolerances-detail',
    'assisted-due-date',
    'assisted-smoking-amount',
    'assisted-alcohol-per-week',
    'assisted-other-pharmacy-details',
    'assisted-meds-changed-details',
    'assisted-otc-natural-details',
  ]) {
    assert.match(tableauHtml, new RegExp(`id="${detailId}"[^>]*aria-label="[^"]+"`), detailId);
  }
  assert.match(remiseHtml, /<p id="apercu-banner"[^>]*tabindex="-1"/);
  const drawerStart = tableauJs.indexOf('function renderPatientDossierDrawer(entry)');
  const drawerEnd = tableauJs.indexOf('function renderPatientsPanel()', drawerStart);
  assert.ok(drawerStart > 0 && drawerEnd > drawerStart);
  assert.equal(tableauJs.slice(drawerStart, drawerEnd).includes('drawer.replaceChildren'), false);

  // theme.js (single translator, no conflicting applyDocumentsFallback), site-lang.js, register.js, and safeHref guards.
  assert.doesNotMatch(themeJs, /function applyDocumentsFallback/);
  assert.match(siteLangJs, /header nav a\[href="\/professionnel"\], header nav a\[href="\/professionnel\.html"\]/);
  assert.match(siteLangJs, /header nav a\[href="\/don"\], header nav a\[href="\/don\.html"\]/);
  assert.match(siteLangJs, /b2Title:\s*'Secure chat and team agenda'/);
  assert.match(registerJs, /if \(\$\('register-manual'\)\) \$\('register-manual'\)\.hidden = false;/);
  for (const [name, src] of [['register.js', registerJs], ['consultation-handoff.js', handoffJs], ['remise.js', remiseJs]]) {
    assert.match(src, /function safeHref\(/, `${name} defines safeHref`);
  }
  assert.match(registerJs, /safeHref\(result\?\.devConfirmUrl\)/);
  assert.match(handoffJs, /safeHref\(receipt\.url\)/);
  assert.match(remiseJs, /safeHref\(data\.qr\.url\)/);
  assert.match(remiseJs, /safeHref\(result\.url\)/);

  // Local-folder-first + no browser-only vault + default-off password & idle lock + remote access UI.
  assert.equal(tableauHtml.includes('id="vault-use-browser"'), false, 'browser-only gate button removed');
  assert.equal(tableauHtml.includes('id="vault-migrate-browser"'), false, 'browser-only migration button removed');
  assert.equal(tableauHtml.includes('<option value="browser"'), false, 'browser-only restore option removed');
  assert.doesNotMatch(tableauHtml, /id="vault-create-use-password"[^>]*\bchecked\b/);
  assert.match(tableauHtml, /<select id="vault-idle-timeout">[\s\S]*?<option value="0" selected>/);
  assert.match(tableauHtml, /<details id="vault-remote-details"/);
});

test('UX2: professional lightbox, vault test-mode guidance and remote-vault setup stay wired', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const professionnelHtml = readSite('professionnel.html');
  assert.match(professionnelHtml, /id="pro-shot-lightbox"/);
  assert.match(professionnelHtml, /class="pro-shot-trigger"/);
  assert.match(professionnelHtml, /id="pro-remote-signin-link"/);
  assert.match(professionnelHtml, /src="\/pro-lightbox\.js\?v=/);
  // The retired central /equipe page no longer appears in the professional page.
  assert.doesNotMatch(professionnelHtml, /href="\/equipe"/);

  const tableauHtml = readSite('tableau.html');
  const tableauJs = readSite('tableau.js');
  for (const id of [
    'vault-browser-guide', 'vault-copy-brave-flag', 'vault-test-mode-details',
    'vault-try-test-mode', 'vault-test-mode-banner',
  ]) {
    assert.match(tableauHtml, new RegExp(`id="${id}"`), `tableau.html missing #${id}`);
  }
  // The script wires every interactive control except the static <details> wrapper.
  for (const id of ['vault-browser-guide', 'vault-copy-brave-flag', 'vault-try-test-mode', 'vault-test-mode-banner']) {
    assert.match(tableauJs, new RegExp(`['"]${id}['"]`), `tableau.js missing #${id}`);
  }

  // The local-folder vocabulary keeps "coffre" out of the professional and dashboard copy.
  for (const [name, text] of Object.entries({
    'professionnel.html': professionnelHtml, 'tableau.html': tableauHtml, 'tableau.js': tableauJs,
  })) {
    assert.doesNotMatch(text, /\bcoffre\b|encrypted vault/i, `${name} must not expose coffre/encrypted vault wording`);
  }

  // The one-time Cloudflare remote-vault setup script stays documented and callable.
  const setupScript = fs.readFileSync(new URL('../scripts/setup-remote-vault-cloudflare.mjs', import.meta.url), 'utf8');
  assert.match(setupScript, /REMOTE_VAULT_DB/);
  assert.match(setupScript, /--generate-pepper/);
});

test('20261208 a11y refresh: patient workspace vocabulary, signup/pro trust banners and kiosk places status', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const patientHtml = readSite('patient.html');
  const inscriptionHtml = readSite('inscription.html');
  const professionnelHtml = readSite('professionnel.html');
  const intakeJs = readSite('intake.js');

  // The patient page speaks about a QR code and a workspace, never a local encrypted vault.
  assert.match(patientHtml, /espace de travail/i);
  assert.match(patientHtml, /code QR/i);
  assert.match(patientHtml, /id="a11y-text-toggle"/);
  assert.doesNotMatch(patientHtml, /espace chiffré local/i);

  // Signup keeps the pharmacy-space framing without the retired "coffre" wording.
  assert.match(inscriptionHtml, /Pourquoi créer votre espace pharmacie/);
  assert.doesNotMatch(inscriptionHtml, /\bcoffre\b/i);

  // The professional page exposes the hero trust strip and pharmacy-space framing without duplicating the retired trust banner.
  assert.match(professionnelHtml, /id="pharmacy-access-summary"[^>]*class="trust-strip pro-trust-strip"/);
  assert.doesNotMatch(professionnelHtml, /id="pro-trust-banner"/);
  assert.match(professionnelHtml, /Espace pharmacie/);

  // Patient intake uses native browser autocomplete rather than external Google Places lookups.
  assert.doesNotMatch(intakeJs, /places-autocomplete\.js/);
  assert.doesNotMatch(intakeJs, /\battachPlacesAutocomplete\(/);
  assert.doesNotMatch(intakeJs, /\bgetPlacesStatus\(/);
});

test('20261208 pre-public: Autres outils suite, Places autofill hints, and editable poster pharmacy name', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const tableauJs = readSite('tableau.js');
  const extraToolsJs = readSite('extra-tools-view.js');

  assert.match(tableauHtml, /data-panel="tools"[^>]*>\s*Autres outils/);
  assert.match(tableauHtml, /id="tools-panel"/);
  assert.match(tableauHtml, /id="tools-print-sheet"/);
  assert.match(tableauHtml, /id="vault-create-places-hint"/);
  assert.match(tableauHtml, /id="patient-qr-custom-name"/);
  assert.match(tableauHtml, /id="settings-qr-custom-name"/);
  assert.equal(tableauHtml.includes('id="poster-card"'), false, 'duplicate waiting-room poster card removed');
  assert.match(tableauHtml, /id="settings-qr-direct-link"/);
  assert.doesNotMatch(tableauHtml, /class="qr-sheet-brand"/);
  assert.doesNotMatch(tableauJs, /settings-qr-print-brand/);

  assert.equal(extraToolsJs.includes('innerHTML'), false, 'extra-tools-view.js must never use innerHTML');
  assert.doesNotMatch(extraToolsJs, /reclamacie|\bcoffre\b|encrypted vault/i);
  assert.doesNotMatch(extraToolsJs, /tools-tab-calculator/);
  for (const subTab of ['transfer', 'dispill', 'timesheet']) {
    assert.match(extraToolsJs, new RegExp(`tools-tab-${subTab}`), `missing ${subTab} sub-tab`);
  }
});

test('20261231 UI polish: BookOpen toolbox icon, decluttered Autres outils header, compact Agenda search and composer', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const tableauCss = readSite('tableau.css');
  const extraToolsJs = readSite('extra-tools-view.js');
  const siteLangJs = readSite('site-lang.js');
  const labChatJs = readSite('lab-chat-view.js');

  const toolboxBtn = tableauHtml.match(/<button id="toolbox-open"[\s\S]*?<\/button>/)?.[0] ?? '';
  assert.match(toolboxBtn, /class="topbar-icon-btn"/);
  assert.match(toolboxBtn, /aria-label="Boîte à outils"/);
  assert.match(toolboxBtn, /title="Boîte à outils"/);
  assert.match(toolboxBtn, /<svg width="16" height="16" viewBox="0 0 24 24"[^>]*aria-hidden="true">/);
  assert.match(toolboxBtn, /<path d="M12 7v14"\/>/);
  assert.match(toolboxBtn, /<path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"\/>/);
  assert.doesNotMatch(toolboxBtn, /M12 11v4|M10 13h4/, 'BriefcaseMedical icon is replaced by BookOpen');

  // Autres outils header: duplicate toolbox CTA and redundant subtitle stay removed.
  assert.equal(extraToolsJs.includes('tools-open-toolbox-btn'), false);
  assert.equal(extraToolsJs.includes('Boîte à outils & références'), false);
  assert.equal(extraToolsJs.includes('enregistrés localement dans le dossier de votre pharmacie'), false);
  assert.equal(extraToolsJs.includes('tools-header-actions'), false);
  assert.equal(siteLangJs.includes('tools-open-toolbox-btn'), false);
  assert.equal(siteLangJs.includes('blister-pack calendar, and schedule — stored locally'), false);
  assert.match(extraToolsJs, /const titleEl = node\('h2', '', 'Autres outils'\)/);

  // Agenda search capped beside Urgent filter, full-width on narrow mobile.
  assert.match(tableauCss, /\.chat-agenda-search-wrap\s*\{\s*flex:\s*0 1 360px;\s*max-width:\s*360px;\s*width:\s*100%;/);
  assert.match(tableauCss, /@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*?\.chat-agenda-search-wrap\s*\{[^}]*flex:\s*1 1 100%;[^}]*max-width:\s*none;/);

  // Agenda composer: one balanced flex row with proportional input and right-aligned Ajouter.
  assert.match(tableauCss, /\.chat-agenda-composer-main\s*\{\s*display:\s*flex;\s*flex-wrap:\s*wrap;\s*align-items:\s*center;/);
  assert.match(tableauCss, /\.chat-agenda-input\s*\{\s*flex:\s*1 1 260px;\s*min-width:\s*220px;\s*max-width:\s*460px;/);
  assert.match(tableauCss, /\.chat-agenda-composer-main #chat-agenda-submit\s*\{\s*margin-left:\s*auto;/);
  assert.match(labChatJs, /el\('form', 'chat-agenda-form chat-agenda-composer'\)/);
  for (const id of [
    'chat-agenda-search', 'chat-agenda-search-banner', 'chat-agenda-search-clear',
    'chat-agenda-composer-main', 'chat-agenda-input', 'chat-agenda-date', 'chat-agenda-shift',
    'chat-agenda-urgent', 'chat-agenda-attach', 'chat-agenda-submit',
  ]) {
    assert.ok(labChatJs.includes(id), `lab-chat-view.js keeps ${id}`);
  }
});

test('passwordless reminder banner offers persistent Don’t show again dismissal', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const tableauJs = readSite('tableau.js');

  for (const id of [
    'vault-passwordless-reminder',
    'vault-passwordless-reminder-never',
    'vault-passwordless-reminder-dismiss',
  ]) {
    assert.match(tableauHtml, new RegExp(`id="${id}"`), `tableau.html missing #${id}`);
  }
  assert.match(tableauJs, /vault-passwordless-reminder-never/);
  assert.match(tableauJs, /pharmasoins:passwordless-reminder-dismissed:v1:/);
  assert.match(tableauJs, /Ne plus afficher/);
  assert.match(tableauJs, /Don’t show again/);
});

test('backup reminder banner is compact and supports persistent Don’t show again', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const tableauJs = readSite('tableau.js');
  const siteLangJs = readSite('site-lang.js');
  const intakeCss = `${readSite('tokens.css')}\n${readSite('intake.css')}\n${readSite('tableau.css')}`;

  assert.match(tableauHtml, /id="vault-reminder-never"[^>]*>Ne plus afficher<\/button>/);
  assert.match(siteLangJs, /\['vault-reminder-never',\s*'Don’t show again'\]/);
  assert.match(tableauJs, /onClick\('vault-reminder-never'[\s\S]*?saveBackupPrefs\(\{\s*remindAfterDays:\s*0\s*\}\)/);
  assert.match(tableauJs, /!backupReminderDismissed\s*&&\s*remindDays\s*>\s*0/);
  assert.match(intakeCss, /\.vault-backup-reminder\[hidden\]/);
});

test('horaire stats bar replaces item count and Traiter note button omits ERP', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const tableauJs = readSite('tableau.js');
  const siteLangJs = readSite('site-lang.js');

  assert.match(tableauHtml, /id="followup-act-copy-erp"[^>]*>\s*Copier note\s*<\/button>/);
  assert.doesNotMatch(tableauHtml, /Copier note ERP/);
  assert.match(siteLangJs, /\['followup-act-copy-erp',\s*'Copy note'\]/);
  assert.match(tableauHtml, /class="schedule-stats-bar"\s+id="day-summary"/);
  assert.doesNotMatch(tableauJs, /élément\(s\)/);
  assert.doesNotMatch(tableauJs, /Note ERP copiée/);
});

test('horaire supports multi-day range selection via datepicker popover and month sidebar', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const dateInputJs = readSite('date-input.js');
  const tableauJs = readSite('tableau.js');

  assert.match(tableauHtml, /<input[^>]*data-custom-picker="1"[^>]*id="staff-date"/);
  assert.match(tableauHtml, /id="schedule-range-pill"/);
  assert.match(tableauHtml, /id="schedule-range-clear"/);
  assert.match(tableauHtml, /id="schedule-range-popover"/);
  assert.match(tableauHtml, /id="month-range-toggle"/);
  assert.match(dateInputJs, /pharmasoins:datepicker-open/);
  assert.match(tableauJs, /pharmasoins:datepicker-open/);
  assert.match(tableauJs, /function applyScheduleRange\(/);
  assert.match(tableauJs, /schedule-range-popover/);
  assert.match(tableauJs, /month-range-toggle/);
  assert.equal(/\.innerHTML\b/.test(tableauJs), false, 'tableau.js must never use .innerHTML');
  assert.equal(/\.innerHTML\b/.test(dateInputJs), false, 'date-input.js must never use .innerHTML');
});

test('remote login gate hides local folder prompts and keeps remote-only copy wired', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const tableauJs = readSite('tableau.js');
  const intakeCss = `${readSite('tokens.css')}\n${readSite('intake.css')}\n${readSite('tableau.css')}`;

  for (const id of [
    'vault-opening-card',
    'vault-mode-grid',
    'vault-remote-locked-actions',
    'vault-remote-reconnect-link',
    'vault-remote-gate-signout',
  ]) {
    assert.match(tableauHtml, new RegExp(`id="${id}"`), `tableau.html missing #${id}`);
    assert.match(tableauJs, new RegExp(`['"]${id}['"]`), `tableau.js missing #${id}`);
  }
  assert.match(intakeCss, /\.vault-gate\s+\.vault-mode-grid\[hidden\]/);
  assert.doesNotMatch(tableauHtml, /\bcoffre\b|encrypted vault/i);
  assert.doesNotMatch(tableauJs, /\bcoffre\b|encrypted vault/i);
});

test('Clavardage lab chat tab, unread badge, modular view, and compliance guardrails stay wired', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const tableauJs = readSite('tableau.js');
  const siteLangJs = readSite('site-lang.js');
  const chatJs = readSite('lab-chat-view.js');
  const vaccJs = readSite('vaccination-view.js');

  assert.match(
    tableauHtml,
    /class="title-row-actions"[\s\S]*data-panel="settings"[^>]*aria-label="Paramètres"[\s\S]*id="staff-account-menu"/,
    'Paramètres gear icon and #staff-account-menu live in .title-row-actions',
  );
  assert.match(
    tableauHtml,
    /class="topbar-utilities"[\s\S]*data-panel="chat"[^>]*aria-label="Clavardage"[\s\S]*id="chat-badge" class="tab-badge header-icon-badge" hidden>0<\/span>/,
    'Clavardage utility icon button with #chat-badge lives in .topbar-utilities',
  );
  assert.match(tableauHtml, /id="chat-panel"/);
  assert.match(siteLangJs, /\bchat:\s*'Chat'/);
  assert.match(tableauJs, /ensureLabChatMounted/);
  assert.match(tableauJs, /updateChatBadge/);
  assert.match(tableauJs, /openLinkedRecordFromChat/);
  assert.match(vaccJs, /openRecord\s*\(/);

  // Strict Trusted Types / CSP hygiene and restraint rules.
  assert.equal(/\.(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(chatJs), false, 'lab-chat-view.js must never use HTML injection sinks');
  assert.equal(/style\s*=/.test(chatJs), false, 'lab-chat-view.js must never emit inline styles');
  assert.equal(chatJs.includes('PharmaSoins'), false, 'always spell Pharmasoins with lowercase s');
  assert.doesNotMatch(chatJs, /\bcoffre\b|encrypted vault|end-to-end encrypted|\bE2EE\b|Loi 25 certifi|Law 25 certifi|RAMQ billing adjudication|Quebec-only/i);
});

test('expanded Horaire calendar views, Paramètres AI routing cards, and ZDR compliance docs stay aligned', () => {
  const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  const tableauHtml = read('site/tableau.html');
  const tableauJs = read('site/tableau.js');
  const intakeCss = `${read('site/tokens.css')}\n${read('site/intake.css')}\n${read('site/tableau.css')}`;
  const siteLangJs = read('site/site-lang.js');

  for (const id of [
    'schedule-view-switch', 'schedule-view-month', 'schedule-view-week',
    'schedule-view-day', 'schedule-view-list', 'schedule-calendar-view',
    'schedule-quick-toggle', 'schedule-print-btn', 'filter-professional',
    'filter-category', 'quick-panel-close', 'schedule-print-sheet',
    'settings-header-sub', 'ai-routing-grid', 'ai-deep-card',
    'ai-deep-model', 'ai-deep-details', 'ai-efvp-note-text',
  ]) {
    assert.match(tableauHtml, new RegExp(`id="${id}"`), `tableau.html missing #${id}`);
  }
  for (const marker of [
    'schedule-view-${mode}', 'schedule-calendar-view', 'schedule-quick-toggle', 'schedule-print-btn',
    'filter-professional', 'filter-category', 'quick-panel-close', 'schedule-print-sheet',
    'function renderMonthCalendarView(', 'function renderWeekCalendarView(',
    'function renderDayCalendarView(', 'function printScheduleSheet(',
  ]) {
    assert.ok(tableauJs.includes(marker), `tableau.js missing ${marker}`);
  }
  assert.match(tableauHtml, /data-schedule-view="list"/);
  assert.match(tableauHtml, /Digby-Dart-1/);
  assert.match(tableauHtml, /DeepSeek-V4\.1-Flash-1214/);
  assert.doesNotMatch(tableauHtml, /repli infonuagique|repli Canada/i);
  assert.doesNotMatch(tableauJs, /repli infonuagique|repli Canada|\bbedrock\b/i);
  assert.doesNotMatch(tableauJs, /\.innerHTML\b/);
  assert.doesNotMatch(tableauJs, /\.style\.cssText\b/);
  assert.match(intakeCss, /\.schedule-view-switch\b/);
  assert.match(intakeCss, /\.cal-month-grid\b/);
  assert.match(intakeCss, /\.cal-week-grid\b/);
  assert.match(intakeCss, /\.cal-day-timeline\b/);
  assert.match(siteLangJs, /schedule-view-month/);
  assert.match(siteLangJs, /ai-deep-card/);

  const complianceDocs = [
    'PRIVACY.md',
    'README.md',
    'docs/adoption-loi25-pharmacie.md',
    'docs/vendor-efvp-checklist.md',
    'docs/efvp-art106-art78-modele.md',
    'docs/incident-response.md',
    'docs/security-review-pack.md',
    'docs/patient-launch-checklist.md',
    'docs/registre-pst-art107-modele.md',
  ];
  const banned = /bedrock|ca\.amazon\.nova|BEDROCK_STRICT_MONTREAL|vertex|ca-west-1|FALLBACK_BASE_URL|AWS_ACCESS_KEY_ID/i;
  for (const rel of complianceDocs) {
    const content = read(rel);
    assert.doesNotMatch(content, banned, `${rel} must not contain retired cloud AI references`);
    assert.match(content, /direct\.api\.cql\.ca|ca-montreal-1/, `${rel} must reference CQL Canada direct / Montréal proxy`);
  }
  for (const rel of ['.env.example', 'cloudflare/wrangler.toml', 'cloudflare/wrangler.consultation.toml']) {
    assert.doesNotMatch(read(rel), banned, `${rel} must not contain retired cloud AI references`);
  }
});

test('remote switch-pharmacy controls, compact month pills, and scoped schedule counts stay wired', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const connexionHtml = readSite('connexion.html');
  const tableauJs = readSite('tableau.js');
  const intakeCss = `${readSite('tokens.css')}\n${readSite('intake.css')}\n${readSite('tableau.css')}`;

  for (const id of [
    'vault-remote-gate-switch',
    'vault-remote-locked-switch',
    'vault-remote-switch-pharmacy',
  ]) {
    assert.ok(tableauHtml.includes(`id="${id}"`), `tableau.html missing #${id}`);
    assert.ok(tableauJs.includes(id), `tableau.js missing ${id}`);
  }
  assert.equal(tableauHtml.includes('id="remote-switch-pharmacy"'), false, 'redundant topbar #remote-switch-pharmacy button stays removed');
  const titleRow = tableauHtml.match(/<div class="dashboard-title-row">[\s\S]*?<p id="closed"/)?.[0] ?? '';
  assert.match(titleRow, /id="vault-sync-refresh"[\s\S]*id="staff-account-menu"[\s\S]*id="signout"[^>]*\bhidden\b/, '#signout lives inside #staff-account-menu in .dashboard-title-row and starts hidden');
  assert.match(tableauJs, /\$\('signout'\)\)\s*\$\('signout'\)\.hidden\s*=\s*true;/, 'tableau.js hides #signout when the vault locks');
  assert.ok(connexionHtml.includes('id="connexion-forget-device-btn"'));
  assert.match(intakeCss, /button\.cal-event-pill\s*\{[^}]*min-height:\s*22px/);
  assert.match(tableauJs, /const pendingCount = allFollowUps\.filter\(\(fu\) => fu\.status === 'pending' && inActiveDateScope\(fuCountDay\(fu\)\)\)/);
  assert.match(tableauJs, /const completedCount = allFollowUps\.filter\(\(fu\) => fu\.status === 'completed' && inActiveDateScope\(fuCountDay\(fu\)\)\)/);
});

test('header refactor and toolbox filter baseline alignment invariants stay wired', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const tableauJs = readSite('tableau.js');
  const siteLangJs = readSite('site-lang.js');
  const tableauCss = readSite('tableau.css');

  assert.match(tableauHtml, /<div class="title-row-left">[\s\S]*id="workspace-mode-badge"[\s\S]*id="vault-sync-pill"[\s\S]*id="vault-sync-refresh"/);
  assert.match(tableauHtml, /<div class="title-row-actions">[\s\S]*data-panel="settings"[\s\S]*id="staff-menu-wrap"[\s\S]*id="staff-account-menu"[\s\S]*id="signout"[\s\S]*id="vault-lock"/);
  assert.match(tableauHtml, /data-panel="agenda"[^>]*>\s*Agenda\s*<span id="agenda-badge"/);
  assert.match(tableauHtml, /<div class="topbar-utilities">[\s\S]*data-panel="chat"[\s\S]*data-panel="assistant"[\s\S]*id="toolbox-open"/);
  assert.match(tableauJs, /function closeStaffAccountMenu\(/);
  assert.match(tableauJs, /btn\.classList\?\.add\('is-spinning'\)/);
  assert.match(siteLangJs, /assistantShort:\s*'AI'/);
  assert.match(tableauCss, /dialog\.toolbox-modal\s+\.toolbox-toolbar\s+\.field\s*\{[^}]*margin-bottom:\s*0/);
  assert.match(tableauCss, /@media\s*\(max-width:\s*1279px\)[\s\S]*\.header-lock-btn\s+\.lock-btn-label\s*\{\s*display:\s*none;\s*\}/);
});

test('Patients tab: inline accordion, copy/save/print toolbar, tucked Law 25 compliance menu, and expandable consultation/follow-up summaries', () => {
  const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const tableauHtml = readSite('tableau.html');
  const tableauJs = readSite('tableau.js');
  const tableauCss = readSite('tableau.css');
  const siteLangJs = readSite('site-lang.js');

  const panelStart = tableauHtml.indexOf('id="patients-panel"');
  const listStart = tableauHtml.indexOf('id="patients-list"');
  const detailStart = tableauHtml.indexOf('id="patient-dossier-detail"');
  const detailEnd = tableauHtml.indexOf('</section>', detailStart);
  assert.ok(panelStart > 0 && listStart > panelStart && detailStart > listStart && detailEnd > detailStart, 'patient dossier lives inside #patients-panel below #patients-list');
  const detailMarkup = tableauHtml.slice(detailStart, detailEnd);
  for (const id of [
    'patient-dossier-copy-btn', 'patient-dossier-save-btn', 'patient-dossier-print',
    'patient-dossier-export-json', 'patient-dossier-access-request', 'patient-dossier-close',
    'patient-dossier-cases', 'patient-dossier-history', 'patient-dossier-rights-status',
  ]) {
    assert.ok(detailMarkup.includes(`id="${id}"`), `#${id} inside #patient-dossier-detail`);
  }
  assert.doesNotMatch(tableauHtml, /id="patient-dossier-print-access"|id="patient-dossier-new-rights-req"/, 'legacy top-level legal buttons retired');
  const complianceMatch = detailMarkup.match(/<details[^>]*class="patient-compliance-menu"[^>]*>[\s\S]*?<\/details>/);
  assert.ok(complianceMatch, '<details class="patient-compliance-menu"> exists');
  assert.ok(complianceMatch[0].includes('id="patient-dossier-export-json"'));
  assert.ok(complianceMatch[0].includes('id="patient-dossier-access-request"'));
  assert.match(complianceMatch[0], /Conformité Loi 25/);
  assert.doesNotMatch(complianceMatch[0], /\bopen\b/, 'compliance menu starts collapsed');
  assert.match(detailMarkup, /id="patient-dossier-copy-btn"[^>]*title="[^"]*Assistant IA/);
  assert.match(detailMarkup, /id="patient-dossier-save-btn"[^>]*title="[^"]*\.txt/);
  assert.match(detailMarkup, /id="patient-dossier-print"[^>]*>\s*Imprimer</);

  // Inline accordion placement below the clicked patient card, with safe collapse and re-render handling.
  for (const hook of [
    'function placePatientDossierInline(', 'row.append(detail)', 'function collapsePatientDossierPlacement(',
    'collapsePatientDossierPlacement();', 'dataset.patientKey = entry.key', "row.classList?.add('is-expanded')",
    'function renderPatientDossierDrawer(', 'patient-dossier-detail',
  ]) {
    assert.ok(tableauJs.includes(hook), `tableau.js inline accordion hook: ${hook}`);
  }
  assert.match(tableauJs, /collapsePatientDossierPlacement\(\);\s*host\.replaceChildren\(\);\s*for \(const entry of entries\)/);
  assert.match(tableauJs, /if \(!patientDossierKey\)\s*\{\s*renderPatientDossierDrawer\(null\);/);

  // Expandable consultation and follow-up rows with structured summaries and tucked legal hold.
  for (const hook of [
    'function buildPatientDossierCaseSummary(', 'function buildPatientDossierFollowUpSummary(',
    'patient-dossier-case-summary', 'patient-dossier-case-head-btn', 'patient-dossier-toggle-btn',
    'patient-dossier-type-badge is-consultation', 'patient-dossier-type-badge is-followup',
    'patient-dossier-summary-block', 'patient-dossier-docs', 'patient-dossier-empty-note',
    "dataset.patientKind = 'consultation'", "dataset.patientKind = 'followup'",
    'function setPatientDossierExpansion(', 'function openPatientDossierFollowUp(',
    'Conservation légale (gel)', 'Empêche la suppression automatique de ce dossier (conservation légale)',
    'Aucune note clinique enregistrée.', 'clinical.documentation?.soapDraft', 'clinical.intervention?.summary',
    'interventionNote', 'patientSummary', 'attachedDocs',
  ]) {
    assert.ok(tableauJs.includes(hook), `tableau.js expandable summary hook: ${hook}`);
  }
  const legalHoldIndex = tableauJs.indexOf('legal-hold-btn');
  const caseSummaryIndex = tableauJs.indexOf('function buildPatientDossierCaseSummary(');
  const followUpSummaryIndex = tableauJs.indexOf('function buildPatientDossierFollowUpSummary(');
  assert.ok(legalHoldIndex > caseSummaryIndex && legalHoldIndex < followUpSummaryIndex, 'legal hold toggle lives only inside expanded consultation summary');

  // Copy/Save/Print actions and patient dossier plain-text builder.
  for (const hook of [
    'function buildPatientDossierPlainText(', 'function buildPatientDossierTextForEntry(',
    'function writePatientDossierClipboard(', 'patientDossierSlug(', 'dossier-patient-${',
    "onClick('patient-dossier-copy-btn'", "onClick('patient-dossier-save-btn'",
    "onClick('patient-dossier-print'", "onClick('patient-dossier-export-json'",
    "onClick('patient-dossier-access-request'", "'✓ Copié'", "'✓ Copied'",
  ]) {
    assert.ok(tableauJs.includes(hook), `tableau.js patient action hook: ${hook}`);
  }

  // Strict DOM safety for the new Patients tab block (no HTML sinks, eval, or inline style mutations).
  const patientsStart = tableauJs.indexOf('const INTERVENTION_ACT_LABELS_EN');
  const patientsEnd = tableauJs.indexOf('function renderPatientLinkResults');
  assert.ok(patientsStart > 0 && patientsEnd > patientsStart, 'Patients tab implementation block located');
  const patientsBlock = tableauJs.slice(patientsStart, patientsEnd);
  assert.equal(/\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML\b|\beval\s*\(|new\s+Function\s*\(/.test(patientsBlock), false);
  assert.equal(/\.style\b/.test(patientsBlock), false, 'Patients tab uses CSS classes only, never inline .style mutations');

  // Scoped CSS for inline accordion, action buttons, compliance menu, and dark/light tokens.
  assert.match(tableauCss, /\.patients-directory-list\s*>\s*li\.is-expanded\s*>\s*\.patient-dossier-detail/);
  assert.match(tableauCss, /#patient-dossier-detail button\.patient-dossier-action-btn/);
  assert.match(tableauCss, /#patient-dossier-detail #patient-dossier-copy-btn/);
  assert.match(tableauCss, /\.patient-compliance-menu\s*>\s*summary/);
  assert.match(tableauCss, /\.patient-dossier-case-summary/);
  assert.match(tableauCss, /\.patient-dossier-type-badge\.is-followup/);
  assert.match(tableauCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*patientDossierUnfold/);

  // Bilingual FR/EN coverage and cache-busters.
  assert.ok(siteLangJs.includes("['patient-dossier-copy-btn', 'Copy']"));
  assert.ok(siteLangJs.includes("['patient-dossier-save-btn', 'Save']"));
  assert.ok(siteLangJs.includes("['patient-dossier-print', 'Print']"));
  assert.ok(siteLangJs.includes("['patient-compliance-menu-summary', 'Law 25 compliance ▾']"));
  assert.ok(siteLangJs.includes("['patient-dossier-export-json', 'Export JSON (Law 25 portability)']"));
  assert.ok(siteLangJs.includes("['patient-dossier-access-request', 'Log access request (30-day tracking)']"));
  assert.ok(!siteLangJs.includes('#patient-dossier-print-access') && !siteLangJs.includes('patient-dossier-new-rights-req'));
  assert.match(tableauHtml, /\/tableau\.css\?v=2026\d{4}-[a-z0-9-]+/);
  assert.match(tableauHtml, /\/tableau\.js\?v=2026\d{4}-[a-z0-9-]+/);
  assert.match(tableauHtml, /\/site-lang\.js\?v=20261231-don1/);
});
