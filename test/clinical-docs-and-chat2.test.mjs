import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import * as clinicalMetrics from '../clinical/shared/clinical-metrics.mjs';
import { standaloneDefinition } from '../clinical/consultation/handoff-definition.mjs';
import { createSharedMemoryStore, MemoryVaultAdapter } from '../site/vault-adapters.js';
import {
  LAB_DEPARTMENTS,
  LAB_TESTS,
  LAB_TEST_MAP,
  LAB_QUICK_PANELS,
  DOCTOR_NOTICE_TYPES,
  suggestLabRequisitionFromContext,
  parseAiLabSuggestion,
  inferDoctorNoticeType,
  extractDoctorClinicalFacts,
  buildDoctorCommunicationDraft,
  formatDoctorPlainText,
  buildPatientActionPlanDraft,
  formatPatientActionPlainText,
  buildClinicalDocAiInstruction,
} from '../clinical/shared/clinical-docs.mjs';
import {
  PharmacyVault,
  computeChatUnreadSummary,
} from '../site/pharmacy-vault.js';
import {
  buildMonthCalendarCells,
  buildWeekDays,
  filterAgendaItems,
  formatAgendaDateHeading,
  matchesAgendaQuery,
  shiftIsoDate,
  startOfWeekIso,
  summarizeAgendaByDate,
} from '../site/lab-chat-agenda-utils.js';
import {
  assistConsultation,
  formatNaturalPatientRef,
  replaceBracketedPatientTokens,
} from '../clinical/shared/ai-workflow-assist.mjs';

test('clinical-docs catalog integrity (departments, 38 tests, 13 quick panels, 6 notice types)', () => {
  assert.equal(LAB_DEPARTMENTS.length, 6);
  assert.ok(LAB_TESTS.length >= 35);
  assert.equal(LAB_QUICK_PANELS.length, 13);
  assert.equal(DOCTOR_NOTICE_TYPES.length, 6);
  const deptIds = new Set(LAB_DEPARTMENTS.map((d) => d.id));
  for (const t of LAB_TESTS) {
    assert.ok(deptIds.has(t.dept), `Unknown dept ${t.dept} for ${t.id}`);
    assert.ok(t.code && t.labelFr && t.labelEn);
    assert.equal(LAB_TEST_MAP.get(t.id), t);
  }
  for (const p of LAB_QUICK_PANELS) {
    assert.ok(p.tests.length > 0);
    for (const tid of p.tests) {
      assert.ok(LAB_TEST_MAP.has(tid), `Panel ${p.id} references unknown test ${tid}`);
    }
  }
});

test('suggestLabRequisitionFromContext deterministically populates expected clinical follow-ups', () => {
  const cases = [
    { ctx: { note: 'Début périndopril 4 mg die pour HTA', medications: 'périndopril' }, mustInclude: ['CREAT', 'IONO'], mustExclude: ['MG'] },
    { ctx: { note: 'Suivi diabète type 2 sous metformine long terme', medications: 'metformine 500 mg bid' }, mustInclude: ['HBA1C', 'CREAT', 'RAC', 'B12'], mustExclude: ['MG'] },
    { ctx: { note: 'Bilan lipidique post rosuvastatine 20 mg' }, mustInclude: ['LIPID', 'ALT'] },
    { ctx: { note: 'Ajustement warfarine cible 2-3', medications: 'Coumadin' }, mustInclude: ['INR'] },
    { ctx: { note: 'Suivi apixaban 5 mg bid', medications: 'Eliquis' }, mustInclude: ['CREAT', 'FSC'] },
    { ctx: { note: 'Lithium 900 mg hs — contrôle taux sérique' }, mustInclude: ['LITH', 'CREAT', 'TSH'], expectTrough: true },
    { ctx: { note: 'Valproate suivi annuel + bilan hépatique' }, mustInclude: ['VALP', 'FSC', 'ALT'], expectTrough: true },
    { ctx: { note: 'Ajustement Synthroid 75 mcg', medications: 'lévothyroxine' }, mustInclude: ['TSH'] },
    { ctx: { note: 'Anémie ferriprive sous sulfate ferreux' }, mustInclude: ['FSC', 'FERR'] },
    { ctx: { note: 'Cystite récidivante, brûlure mictionnelle' }, mustInclude: ['SMU'] },
    { ctx: { note: 'Mal de gorge pharyngite fièvre' }, mustInclude: ['GORGE'] },
    { ctx: { note: 'Crise de goutte sous allopurinol' }, mustInclude: ['AU', 'CREAT'] },
    { ctx: { note: 'Suivi méthotrexate 15 mg/sem' }, mustInclude: ['FSC', 'CREAT', 'ALT'] },
  ];

  for (const tc of cases) {
    const res = suggestLabRequisitionFromContext(tc.ctx, 'fr');
    for (const id of tc.mustInclude) {
      assert.ok(res.testIds.includes(id), `Expected ${id} for "${tc.ctx.note}", got ${JSON.stringify(res.testIds)}`);
    }
    for (const id of tc.mustExclude || []) {
      assert.equal(res.testIds.includes(id), false, `Must NOT falsely match ${id} for "${tc.ctx.note}", got ${JSON.stringify(res.testIds)}`);
    }
    if (tc.expectTrough) assert.equal(res.trough, true, `Expected trough=true for "${tc.ctx.note}"`);
    assert.ok(res.indication.length > 0);
  }
});

test('parseAiLabSuggestion strictly whitelists known catalog IDs and rejects hallucinations', () => {
  const raw = '```json\n{"testIds":["creat","fake_hallucinated_test","HBA1C","CREAT"],"fasting":true,"trough":false,"urgent":true,"indication":"Suivi rénal","otherTests":"Vitamine D"}\n```';
  const parsed = parseAiLabSuggestion(raw);
  assert.deepEqual(parsed.testIds, ['CREAT', 'HBA1C']);
  assert.equal(parsed.fasting, true);
  assert.equal(parsed.trough, false);
  assert.equal(parsed.urgent, true);
  assert.equal(parsed.indication, 'Suivi rénal');
  assert.equal(parsed.otherTests, 'Vitamine D');
  assert.equal(parseAiLabSuggestion('not json at all'), null);
});

test('buildDoctorCommunicationDraft auto-detects all 6 notice types, strips SOAP & comfort measures, and writes direct doctor prose', () => {
  const soapWithFluff = [
    'S — Subjectif : Patiente connue HTA. TA maison 152/94.',
    'O — Objectif : Créatinine 78 µmol/L, K+ 4.1.',
    'A — Analyse : HTA non contrôlée sous périndopril 4 mg die.',
    'P — Plan : Hausse périndopril 4 mg -> 8 mg die.',
    'Mesures non pharmacologiques : Hydratation, repos recommandé, réduire le sel, mesures de confort.',
    'Conseils au patient : Appeler 811 ou 911 si les symptômes s’aggravent.',
  ].join('\n');

  const facts = extractDoctorClinicalFacts(soapWithFluff);
  assert.match(facts, /152\/94/);
  assert.match(facts, /périndopril 4 mg -> 8 mg/i);
  assert.doesNotMatch(facts, /\bSubjectif\b|\bObjectif\b|\bAnalyse\b|\bPlan\b/i);
  assert.doesNotMatch(facts, /mesures non pharmacologiques|mesures de confort|hydratation|repos|811|911/i);

  const draftFr = buildDoctorCommunicationDraft({
    source: 'consultation',
    assessment: soapWithFluff,
    nextDueOn: '2026-12-30',
  }, 'fr');
  assert.equal(draftFr.noticeType, 'ajustement');
  assert.doesNotMatch(draftFr.body, /\n/); // single direct prose paragraph!
  assert.doesNotMatch(draftFr.body, /mesures de confort|non pharmacologiques|Subjectif|811|911/i);
  assert.match(draftFr.body, /ajustement thérapeutique/i);

  // Verify distinct auto-detection & tailored text across all 6 notice types
  assert.equal(inferDoctorNoticeType({ note: 'Prolongation amlodipine 5 mg 30 jours en attente de rendez-vous' }), 'prolongation');
  assert.equal(inferDoctorNoticeType({ note: 'Initiation nitrofurantoïne 100 mg bid x 5j pour cystite non compliquée' }), 'initiation');
  assert.equal(inferDoctorNoticeType({ note: 'Rupture d’approvisionnement ramipril 5 mg, substitution par périndopril' }), 'substitution');
  assert.equal(inferDoctorNoticeType({ outcome: 'referred', note: 'Drapeau rouge : dyspnée aiguë, référence pour évaluation médicale' }), 'reference');
  assert.equal(inferDoctorNoticeType({ note: 'Interaction majeure clarithromycine + simvastatine' }), 'opinion');

  const bodies = new Set(DOCTOR_NOTICE_TYPES.map((t) => buildDoctorCommunicationDraft({ note: 'Périndopril 4 mg die.' }, 'fr', { overrideNoticeType: t.id }).body));
  assert.equal(bodies.size, 6, 'Each of the 6 doctor notice types must generate distinct tailored prose');

  const txtFr = formatDoctorPlainText(draftFr, {
    pharmacyName: 'Pharmacie Exemple',
    pharmacistName: 'Dr Test, Pharm.D.',
    pharmacistLicense: '123456',
    patientName: 'Patiente Démo',
    date: '2026-12-26',
  }, 'fr');
  assert.match(txtFr, /AJUSTEMENT DE THÉRAPIE/);
  assert.match(txtFr, /Pharmacie Exemple/);
  assert.match(txtFr, /123456/);

  const draftEn = buildDoctorCommunicationDraft({
    source: 'consultation',
    act: 'prolongation',
    assessment: 'Extended amlodipine 5 mg for 30 days pending physician visit.',
  }, 'en');
  assert.equal(draftEn.noticeType, 'prolongation');
  const txtEn = formatDoctorPlainText(draftEn, { date: '2026-12-26' }, 'en');
  assert.match(txtEn, /PRESCRIPTION EXTENSION/);
});

test('buildPatientActionPlanDraft & formatPatientActionPlainText work for both Consultation and Suivi and preserve 911/811', () => {
  const fromConsult = buildPatientActionPlanDraft({
    source: 'consultation',
    patientSummary: 'Prenez votre comprimé le matin avec un verre d’eau.',
    nextDueOn: '2027-01-10',
  }, 'fr');
  const consultTxt = formatPatientActionPlainText(fromConsult, {
    pharmacyName: 'Pharmacie Exemple',
    date: '2026-12-26',
  }, 'fr');
  assert.match(consultTxt, /911/);
  assert.match(consultTxt, /811/);
  assert.match(consultTxt, /2027-01-10/);

  const fromSuivi = buildPatientActionPlanDraft({
    source: 'followup',
    note: 'Continuer le traitement actuel et mesurer la pression 2 fois/semaine.',
    nextDueOn: '2027-01-15',
  }, 'en');
  const suiviTxt = formatPatientActionPlainText(fromSuivi, {
    pharmacyName: 'Example Pharmacy',
    date: '2026-12-26',
  }, 'en');
  assert.match(suiviTxt, /911/);
  assert.match(suiviTxt, /811/);
  assert.match(suiviTxt, /2027-01-15/);

  assert.match(buildClinicalDocAiInstruction('lab', 'fr'), /JSON/);
  assert.match(buildClinicalDocAiInstruction('doctor', 'fr'), /JSON/);
  assert.match(buildClinicalDocAiInstruction('patient', 'fr'), /JSON/);
});

test('PharmacyVault Clavardage 2.0: tasks, urgent unread counts, shift stickies & encrypted persistence', async () => {
  const store = createSharedMemoryStore();
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
  };
  const adapter = new MemoryVaultAdapter(store, 'Poste Principal');
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Test' },
    passphrase: 'TestPass1234!Vault',
    iterations: 310_000,
    modules,
    deviceId: 'ws-chat2-a',
    idleTimeoutMs: 0,
  });
  const tabId = vault.chat.tabs[0].id;

  // Add an urgent task from remote pharmacist session
  const addRes = await vault.dispatch('pharmacy-chat-message-add', {
    tabId,
    senderName: 'Danny (Distance)',
    senderRole: 'Pharmacien',
    senderSessionId: 'remote-session-1',
    text: 'Prendre TA patient au comptoir svp',
    urgent: true,
    isTask: true,
    assigneeRole: 'comptoir',
  });
  assert.equal(addRes.ok, true);
  const msg = addRes.message;
  assert.equal(msg.urgent, true);
  assert.equal(msg.isTask, true);
  assert.equal(msg.taskStatus, 'todo');
  assert.equal(msg.assigneeRole, 'comptoir');

  // Another workstation session sees 1 unread, 1 urgentUnread, 1 openTask
  const summaryBefore = computeChatUnreadSummary(vault.chat, {
    sessionId: 'counter-session-2',
    readCursors: {},
  });
  assert.equal(summaryBefore.total, 1);
  assert.equal(summaryBefore.urgentUnread, 1);
  assert.equal(summaryBefore.openTasks, 1);

  // Counter tech marks task in-progress then done
  const doingRes = await vault.dispatch('pharmacy-chat-message-update', {
    id: msg.id,
    taskStatus: 'doing',
  });
  assert.equal(doingRes.ok, true);
  assert.equal(doingRes.message.taskStatus, 'doing');

  // Abandon / un-claim: in-progress task returns cleanly to À faire (todo)
  const abandonRes = await vault.dispatch('pharmacy-chat-message-update', {
    id: msg.id,
    taskStatus: 'todo',
  });
  assert.equal(abandonRes.ok, true);
  assert.equal(abandonRes.message.taskStatus, 'todo');
  assert.equal(abandonRes.message.taskCompletedBy, '');
  assert.equal(abandonRes.message.taskCompletedAt, 0);
  const reDoringRes = await vault.dispatch('pharmacy-chat-message-update', {
    id: msg.id,
    taskStatus: 'doing',
  });
  assert.equal(reDoringRes.ok, true);
  assert.equal(reDoringRes.message.taskStatus, 'doing');

  const doneRes = await vault.dispatch('pharmacy-chat-message-update', {
    id: msg.id,
    taskStatus: 'done',
    completedBy: 'Julie (ATP)',
  });
  assert.equal(doneRes.ok, true);
  assert.equal(doneRes.message.taskStatus, 'done');
  assert.equal(doneRes.message.taskCompletedBy, 'Julie (ATP)');
  assert.ok(doneRes.message.taskCompletedAt > 0);

  const summaryAfterDone = computeChatUnreadSummary(vault.chat, {
    sessionId: 'counter-session-2',
    readCursors: {},
  });
  assert.equal(summaryAfterDone.openTasks, 0);

  // Shift sticky notes CRUD
  const stickyRes = await vault.dispatch('pharmacy-chat-sticky-save', {
    text: 'Livraison frigo attendue à 14h',
    color: 'teal',
    authorName: 'Julie',
    authorRole: 'ATP',
  });
  assert.equal(stickyRes.ok, true);
  const sticky = stickyRes.sticky;
  assert.equal(sticky.color, 'teal');
  assert.equal(vault.chat.stickies.length, 1);

  const summaryWithSticky = computeChatUnreadSummary(vault.chat, {
    sessionId: 'counter-session-2',
    readCursors: {},
  });
  assert.equal(summaryWithSticky.stickyCount, 1);
  assert.deepEqual(summaryWithSticky.stickyColors, ['teal']);

  // Reload vault from encrypted storage to verify full persistence
  const adapter2 = new MemoryVaultAdapter(store, 'Poste Comptoir');
  const vault2 = await PharmacyVault.unlock({
    adapter: adapter2,
    secret: 'TestPass1234!Vault',
    modules,
    deviceId: 'ws-chat2-b',
    idleTimeoutMs: 0,
  });
  assert.equal(vault2.chat.stickies.length, 1);
  assert.equal(vault2.chat.stickies[0].text, 'Livraison frigo attendue à 14h');
  const reloadedMsg = vault2.chat.messages.find((m) => m.id === msg.id);
  assert.equal(reloadedMsg.taskStatus, 'done');
  assert.equal(reloadedMsg.urgent, true);
  assert.equal(reloadedMsg.assigneeRole, 'comptoir');

  // Delete sticky
  const delRes = await vault2.dispatch('pharmacy-chat-sticky-delete', { id: sticky.id });
  assert.equal(delRes.ok, true);
  assert.equal(vault2.chat.stickies.length, 0);
});

test('CSP & Trusted-Types static safety on new/updated UI modules', async () => {
  const files = [
    path.resolve('site/clinical-docs-view.js'),
    path.resolve('site/lab-chat-view.js'),
    path.resolve('site/lab-chat-agenda-utils.js'),
    path.resolve('clinical/shared/clinical-docs.mjs'),
  ];
  for (const fp of files) {
    const src = await fs.readFile(fp, 'utf8');
    assert.equal(/\.\s*innerHTML\b/.test(src), false, `innerHTML found in ${fp}`);
    assert.equal(/\.\s*outerHTML\b/.test(src), false, `outerHTML found in ${fp}`);
    assert.equal(/insertAdjacentHTML\b/.test(src), false, `insertAdjacentHTML found in ${fp}`);
    assert.equal(/\.style\.cssText\b/.test(src), false, `style.cssText found in ${fp}`);
    assert.equal(/\beval\s*\(/.test(src), false, `eval found in ${fp}`);
  }
});

test('assistConsultation mode clinical-doc refines doctor, lab, and patient tabs via zero-PII CQL proxy', async () => {
  const seenPrompts = [];
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    seenPrompts.push(body);
    const sys = body.messages?.[0]?.content || '';
    const json = sys.includes('testIds')
      ? { testIds: ['CREAT', 'IONO'], fasting: false, trough: false, urgent: false, indication: 'Suivi périndopril', otherTests: '' }
      : (sys.includes('noticeType')
        ? { subject: 'Prolongation — Périndopril 4 mg', body: 'Prolongation de 30 jours effectuée en attente du rendez-vous médical.', followUp: 'Contrôle TA dans 14 j.' }
        : { summary: 'Votre pharmacien a renouvelé votre médicament.', howToTake: '• 1 comprimé le matin', whatToExpect: 'Surveillez votre pression.', redFlags: 'Étourdissements graves : 911 ou Info-Santé 811.' });
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        model: 'Digby-Dart-1',
        choices: [{ message: { content: JSON.stringify(json) } }],
        usage: { prompt_tokens: 50, completion_tokens: 40 },
      }),
    };
  };
  const env = { CQL_API_KEY: 'cql-test-key' };

  for (const tab of ['patient', 'doctor', 'lab']) {
    const res = await assistConsultation({
      mode: 'clinical-doc',
      tab,
      locale: 'fr',
      context: {
        reason: 'Toux sèche / suivi HTA — contacter Jean Tremblay 514-555-0199 NAM TREJ80010112',
        note: 'Périndopril 4 mg die',
        noticeType: 'prolongation',
      },
    }, { env, fetchImpl: fakeFetch });
    assert.equal(res.ok, true, `clinical-doc failed for tab=${tab}`);
    assert.equal(res.tab, tab);
    assert.ok(res.data && typeof res.data === 'object');
    assert.ok(typeof res.rawText === 'string' && res.rawText.startsWith('{'));
  }
  // Verify PII was scrubbed from outbound user prompt before sending to CQL.
  const combinedOutbound = seenPrompts.map((p) => JSON.stringify(p.messages)).join('\n');
  assert.doesNotMatch(combinedOutbound, /514-555-0199|TREJ80010112/);

  // FR-CA USB HID barcode wedge recovery on PSV1 and PSQ1 QR payloads.
  const sampleToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_';
  assert.equal(
    vaultCrypto.extractQrPayload(`https:éépharmasoins.caéremise/v=PSV1É${sampleToken}`),
    `PSV1:${sampleToken}`,
  );
  assert.equal(
    vaultCrypto.extractQrPayload(`https:éépharmasoins.caéremise/q=PSQ1É${sampleToken}`),
    `PSQ1:${sampleToken}`,
  );
});

test('Clavardage Team Agenda: dated tasks, shift slots, overdue carry-over, reschedule, delete & encrypted reload', async () => {
  const store = createSharedMemoryStore();
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
  };
  const adapter = new MemoryVaultAdapter(store, 'Poste Agenda');
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Agenda' },
    passphrase: 'TestPass1234!Agenda',
    iterations: 310_000,
    modules,
    deviceId: 'ws-agenda-a',
    idleTimeoutMs: 0,
  });
  const tabId = vault.chat.tabs[0].id;

  // Reject invalid dueDate on update
  const addToday = await vault.dispatch('pharmacy-chat-message-add', {
    tabId,
    senderName: 'Marie',
    senderRole: 'pharmacist',
    senderSessionId: 'sess-a',
    text: 'Vérifier fax INR Mme Tremblay',
    isTask: true,
    assigneeRole: 'pharmacist',
    dueDate: '2026-12-28',
    shiftSlot: 'am',
    urgent: true,
  });
  assert.equal(addToday.ok, true);
  assert.equal(addToday.message.dueDate, '2026-12-28');
  assert.equal(addToday.message.shiftSlot, 'am');

  const addOverdue = await vault.dispatch('pharmacy-chat-message-add', {
    tabId,
    senderName: 'Julie',
    senderRole: 'atp',
    senderSessionId: 'sess-b',
    text: 'Relancer clinique renouvellement',
    isTask: true,
    assigneeRole: 'atp',
    dueDate: '2026-12-26',
    shiftSlot: 'pm',
  });
  assert.equal(addOverdue.ok, true);

  const addFuture = await vault.dispatch('pharmacy-chat-message-add', {
    tabId,
    senderName: 'Alex',
    senderRole: 'atp',
    senderSessionId: 'sess-a',
    text: 'Commander vaccin Shingrix',
    assigneeRole: 'comptoir',
    dueDate: '2026-12-30',
    shiftSlot: 'evening',
  });
  assert.equal(addFuture.ok, true);
  assert.equal(addFuture.message.isTask, true);

  const unread = computeChatUnreadSummary(vault.chat, {
    sessionId: 'sess-a',
    readCursors: {},
    todayIso: '2026-12-28',
  });
  assert.equal(unread.agendaTodayOpen, 1);
  assert.equal(unread.agendaOverdue, 1);
  assert.equal(unread.agendaUpcoming, 1);

  const badDate = await vault.dispatch('pharmacy-chat-message-update', {
    id: addOverdue.message.id,
    dueDate: '2026-02-30',
  });
  assert.equal(badDate.ok, false);
  assert.equal(badDate.code, 'chat-due-date-invalid');

  // Reschedule overdue item to today + verify summary & filter/sort helpers
  const moved = await vault.dispatch('pharmacy-chat-message-update', {
    id: addOverdue.message.id,
    dueDate: '2026-12-28',
    shiftSlot: 'pm',
  });
  assert.equal(moved.ok, true);
  assert.equal(moved.message.dueDate, '2026-12-28');

  const agSummary = summarizeAgendaByDate(vault.chat.messages, { todayIso: '2026-12-28' });
  assert.equal(agSummary.overdueCount, 0);
  assert.equal(agSummary.todayOpen, 2);

  const todayItems = filterAgendaItems(vault.chat.messages, {
    dateIso: '2026-12-28',
    roleFilter: 'all',
    statusFilter: 'open',
  });
  assert.equal(todayItems.length, 2);
  assert.equal(todayItems[0].id, addToday.message.id); // urgent AM first
  assert.equal(todayItems[1].id, addOverdue.message.id); // PM second

  // Complete an item, then edit its shiftSlot without clobbering taskCompletedBy
  const doneRes = await vault.dispatch('pharmacy-chat-message-update', {
    id: addToday.message.id,
    taskStatus: 'done',
    completedBy: 'Marie',
  });
  assert.equal(doneRes.ok, true);
  const shiftAfterDone = await vault.dispatch('pharmacy-chat-message-update', {
    id: addToday.message.id,
    shiftSlot: 'pm',
  });
  assert.equal(shiftAfterDone.ok, true);
  assert.equal(shiftAfterDone.message.taskStatus, 'done');
  assert.equal(shiftAfterDone.message.taskCompletedBy, 'Marie');

  // Delete future item and verify encrypted reload
  const delRes = await vault.dispatch('pharmacy-chat-message-delete', { id: addFuture.message.id });
  assert.equal(delRes.ok, true);

  const adapter2 = new MemoryVaultAdapter(store, 'Poste Agenda 2');
  const vault2 = await PharmacyVault.unlock({
    adapter: adapter2,
    secret: 'TestPass1234!Agenda',
    modules,
    deviceId: 'ws-agenda-b',
    idleTimeoutMs: 0,
  });
  assert.equal(vault2.chat.messages.some((m) => m.id === addFuture.message.id), false);
  const reloadedToday = vault2.chat.messages.find((m) => m.id === addToday.message.id);
  assert.equal(reloadedToday.dueDate, '2026-12-28');
  assert.equal(reloadedToday.shiftSlot, 'pm');
  assert.equal(reloadedToday.taskCompletedBy, 'Marie');

  // Pure calendar utilities sanity (Monday-first matching Horaire #month-calendar)
  const cells = buildMonthCalendarCells(2026, 11);
  assert.ok(cells.length === 35 || cells.length === 42);
  assert.equal(cells[0].weekday, 1, 'Month calendar grid must start on Monday');
  assert.equal(startOfWeekIso('2026-12-30'), '2026-12-28'); // Wed -> Mon
  assert.equal(buildWeekDays('2026-12-28').length, 7);
  assert.equal(shiftIsoDate('2026-12-28', 1), '2026-12-29');
  assert.equal(formatAgendaDateHeading('2026-12-28', { todayIso: '2026-12-28', en: false }).relative, 'Aujourd’hui');
  assert.equal(formatAgendaDateHeading('2026-12-29', { todayIso: '2026-12-28', en: true }).relative, 'Tomorrow');

  // Instant search, urgent color filter, chronological list, and per-date role counts
  const sampleItems = [
    { id: 'n1', tabId: 'lab-general', dueDate: '2026-12-29', shiftSlot: 'pm', assigneeRole: 'atp', isTask: true, taskStatus: 'todo', senderName: 'Julie', text: 'Appeler clinique pour renouvellement', createdAt: 2 },
    { id: 'n2', tabId: 'lab-general', dueDate: '2026-12-28', shiftSlot: 'am', assigneeRole: 'pharmacist', isTask: true, taskStatus: 'todo', urgent: true, senderName: 'Éric', text: 'Vérifier fax INR Mme Tremblay', createdAt: 1 },
    { id: 'n3', tabId: 'lab-general', dueDate: '2026-12-28', shiftSlot: 'pm', assigneeRole: 'comptoir', isTask: true, taskStatus: 'done', senderName: 'Alex', text: 'Remettre pilulier prêt', createdAt: 3 },
  ];
  const richSummary = summarizeAgendaByDate(sampleItems, { todayIso: '2026-12-28' });
  assert.equal(richSummary.byDate.get('2026-12-28')?.roles.pharmacist, 1);
  assert.equal(richSummary.byDate.get('2026-12-28')?.urgent, 1);
  assert.equal(richSummary.byDate.get('2026-12-28')?.done, 1);
  assert.equal(matchesAgendaQuery(sampleItems[1], 'tremblay eric'), true);
  assert.equal(matchesAgendaQuery(sampleItems[0], 'tremblay'), false);
  const queried = filterAgendaItems(sampleItems, { query: 'renouvellement', statusFilter: 'open' });
  assert.deepEqual(queried.map((x) => x.id), ['n1']);
  const urgentOnly = filterAgendaItems(sampleItems, { roleFilter: 'urgent', statusFilter: 'open' });
  assert.deepEqual(urgentOnly.map((x) => x.id), ['n2']);
  const chronoAll = filterAgendaItems(sampleItems, { statusFilter: 'all', chronological: true });
  assert.deepEqual(chronoAll.map((x) => x.id), ['n2', 'n3', 'n1']);
});

test('Settings SMS card appears before Courriel card matching the overview status strip', async () => {
  const html = await fs.readFile(path.resolve('site/tableau.html'), 'utf8');
  const overviewSms = html.indexOf('id="settings-overview-sms"');
  const overviewEmail = html.indexOf('id="settings-overview-email"');
  const cardSms = html.indexOf('id="byok-sms-card"');
  const cardEmail = html.indexOf('id="byok-email-card"');
  const wizSms = html.indexOf('id="prod-opt-sms-title"');
  const wizEmail = html.indexOf('id="prod-opt-email-title"');
  assert.ok(overviewSms > 0 && overviewEmail > overviewSms, 'Overview strip must list SMS before Courriel');
  assert.ok(cardSms > 0 && cardEmail > cardSms, 'Settings sharing section must place #byok-sms-card before #byok-email-card');
  assert.ok(wizSms > 0 && wizEmail > wizSms, 'Production wizard Step 3 must place SMS before Courriel');
});

test('Law 25 art. 23: deleting or purging a case strips linked patient names/motifs from Clavardage & Agenda', async () => {
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Poste Purge');
  const modules = { crypto: vaultCrypto, qr: { encodeQrPayload: () => '' } };
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Purge' },
    passphrase: 'TestPass1234!Purge',
    iterations: 310_000,
    modules,
    deviceId: 'ws-purge-a',
    idleTimeoutMs: 0,
  });

  const oldTs = Date.now() - 800 * 86_400_000;
  const caseId = 'case-purge-001';
  const fuId = 'fu-purge-001';
  await vault.appendEvent('case.upsert', caseId, {
    case: {
      id: caseId,
      caseCode: 'PS-PURG-0001',
      status: 'done',
      approach: 'counter',
      urgency: 'non-urgent',
      form: { identity: { firstName: 'Camille', lastName: 'Bouchard' }, answers: { reason: 'Sinusite aiguë' } },
      clinical: {},
      notes: [],
      createdAt: oldTs,
      updatedAt: oldTs,
    },
  });
  await vault.appendEvent('followup.upsert', caseId, {
    followUps: [{
      id: fuId,
      caseId,
      status: 'completed',
      dueOn: '2024-06-01',
      actType: 'suivi-clinique',
      note: 'Contrôle sinusite Camille Bouchard',
      updatedAt: oldTs,
    }],
  });

  // Pin the case on a chat tab AND attach both case + follow-up links to an agenda message
  const tabRes = await vault.dispatch('pharmacy-chat-tab-save', {
    title: 'Dossier Camille',
    pinnedLink: { kind: 'consultation', recordId: caseId, label: 'Camille Bouchard', meta: 'Sinusite aiguë' },
  });
  assert.equal(tabRes.ok, true);
  const msgRes = await vault.dispatch('pharmacy-chat-message-add', {
    tabId: tabRes.tab.id,
    senderName: 'Marie',
    text: 'Vérifier suivi sinusite',
    isTask: true,
    dueDate: '2026-12-28',
    links: [
      { kind: 'consultation', recordId: caseId, label: 'Camille Bouchard', meta: 'Sinusite aiguë' },
      { kind: 'followup', recordId: fuId, label: 'Camille Bouchard', meta: 'Suivi 2024-06-01' },
      { kind: 'vaccination', recordId: 'vax-keep-1', label: 'Autre patient', meta: 'Grippe' },
    ],
  });
  assert.equal(msgRes.ok, true);

  // Take a backup BEFORE retention purge so we can also test merge-restore tombstone scrubbing
  const backupBeforePurge = await vault.exportBackup('TestPass1234!Purge', 310_000);

  // Execute Law 25 retention purge
  const purgeRes = await vault.executeRetentionPurge({ retentionDays: 730, confirm: true });
  assert.equal(purgeRes.purgedCount, 1);
  assert.ok(purgeRes.certificate);

  const tabAfter = vault.chat.tabs.find((t) => t.id === tabRes.tab.id);
  const msgAfter = vault.chat.messages.find((m) => m.id === msgRes.message.id);
  assert.equal(tabAfter.pinnedLink, null, 'pinnedLink for purged case must be cleared');
  assert.equal(msgAfter.links.length, 1, 'links to purged case and its follow-up must be removed');
  assert.equal(msgAfter.links[0].recordId, 'vax-keep-1', 'unrelated links remain intact');
  assert.equal(JSON.stringify(vault.chat).includes('Camille Bouchard'), false, 'deleted patient name must not remain in chat/agenda links');

  // Merging an older pre-purge backup must NOT resurrect the deleted chat/agenda links
  await vault.restoreBackup(backupBeforePurge, 'TestPass1234!Purge', { mode: 'merge' });
  assert.equal(JSON.stringify(vault.chat).includes('Camille Bouchard'), false, 'merge restore must respect deletedCaseIds for chat links');
});

test('Reception preferences footer starts hidden (no flash on vault reopen), Agenda has dedicated tab + overflow arrows, and formulaire Step 0 shows upfront AI notice', async () => {
  const tableauHtml = await fs.readFile(path.resolve('site/tableau.html'), 'utf8');
  const formHtml = await fs.readFile(path.resolve('site/formulaire.html'), 'utf8');
  assert.match(tableauHtml, /<footer id="settings-save-footer" class="settings-footer-card" hidden>/);
  assert.match(tableauHtml, /data-panel="agenda"/);
  assert.match(tableauHtml, /id="agenda-badge"/);
  assert.match(tableauHtml, /id="view-tabs-prev"/);
  assert.match(tableauHtml, /id="view-tabs-next"/);
  assert.match(formHtml, /id="intake-step0-privacy-note"/);
  assert.match(formHtml, /id="intake-step0-privacy-link"[^>]*href="\/documents#confidentialite"/);
});

test('Session-locked authorship: logged-in Pharmasoins user is authoritatively stamped on chat, agenda, completion, and stickies', async () => {
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Poste Traçabilité');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Traçabilité' },
    passphrase: 'TestPass1234!Trace',
    iterations: 310_000,
    modules,
    deviceId: 'ws-trace-a',
    idleTimeoutMs: 0,
  });
  const pharm = await vault.upsertStaffMember({ name: 'Dre Sophie Gagnon', role: 'pharmacist', initials: 'SG' });
  await vault.selectStaffMember(pharm.id);
  const tabId = vault.chat.tabs[0].id;

  // Even if caller passes a different senderName, vault stamps the logged-in session user!
  const addRes = await vault.dispatch('pharmacy-chat-message-add', {
    tabId,
    senderName: 'Nom Usurpé',
    senderRole: 'atp',
    text: 'Vérifier interaction warfarine',
    isTask: true,
    dueDate: '2026-12-28',
  });
  assert.equal(addRes.ok, true);
  assert.equal(addRes.message.senderName, 'Dre Sophie Gagnon');
  assert.equal(addRes.message.senderRole, 'pharmacist');
  assert.equal(addRes.message.senderStaffId, pharm.id);

  // Completion is also stamped from the logged-in session user.
  const doneRes = await vault.dispatch('pharmacy-chat-message-update', {
    id: addRes.message.id,
    taskStatus: 'done',
    completedBy: 'Autre Personne',
  });
  assert.equal(doneRes.ok, true);
  assert.equal(doneRes.message.taskCompletedBy, 'Dre Sophie Gagnon');

  // Sticky author is stamped from the logged-in session user.
  const stickyRes = await vault.dispatch('pharmacy-chat-sticky-save', {
    text: 'Rupture amoxicilline 500 mg',
    color: 'amber',
    authorName: 'Autre Personne',
    authorRole: 'atp',
  });
  assert.equal(stickyRes.ok, true);
  assert.equal(stickyRes.sticky.authorName, 'Dre Sophie Gagnon');
  assert.equal(stickyRes.sticky.authorRole, 'pharmacist');
});

test('assistConsultation mode followup-soap scrubs PII, includes de-identified patient history, and Traiter le suivi exposes split-pane SOAP UI', async () => {
  const outboundBodies = [];
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    outboundBodies.push(body);
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        model: 'Digby-Dart-1',
        choices: [{
          message: {
            content: JSON.stringify({
              soapNote: 'S — Subjectif : [Patient] (85-89 ans) rapporte résolution de la brûlure mictionnelle depuis suspension dapagliflozine.\nO — Objectif : DFGe 44 mL/min, TA 128/76.\nA — Analyse : Amélioration clinique compatible avec reprise sécuritaire selon les protocoles cliniques du Québec.\nP — Plan : Reprise dapagliflozine 10 mg die, hydratation, contrôle dans 7 j; aviser 811/911 si aggravation.',
              keyPoints: ['Résolution brûlure mictionnelle', 'Contrôle dans 7 j'],
            }),
          },
        }],
        usage: { prompt_tokens: 120, completion_tokens: 90 },
      }),
    };
  };

  const res = await assistConsultation({
    mode: 'followup-soap',
    locale: 'fr',
    template: 'soap',
    rawNotes: 'Appel avec Jeanne Tremblay (514-555-0199, NAM TREJ36051201): brûlure mictionnelle résolue depuis arrêt dapagliflozine 5j, TA 128/76, reprise demain.',
    followUp: {
      actType: 'ajustement',
      actLabel: 'Ajustement',
      outcome: 'adjusted',
      outcomeLabel: 'Ajustement / modification',
      dueOn: '2026-12-28',
      origNote: 'Suivi tolérance dapagliflozine DT2 + IRC',
      nextDueOn: '2027-01-04',
    },
    patientHistory: {
      ageBand: '85-89 ans',
      sex: 'female',
      allergies: 'Aucune',
      conditions: ['DT2', 'IRC stade 3'],
      medications: ['dapagliflozine 10 mg die', 'metformine 500 mg bid'],
      labs: ['DFGe 44 mL/min (2026-12-10)'],
      priorConsultations: [{ date: '2026-12-20', reason: 'Brûlure mictionnelle légère sous iSGLT2', summary: 'Suspension temporaire 5 jours.' }],
      priorFollowUps: [{ date: '2026-12-23', act: 'Suivi clinique', outcome: 'En cours', note: 'Légère amélioration.' }],
    },
  }, { env: { CQL_API_KEY: 'cql-test-key' }, fetchImpl: fakeFetch });

  assert.equal(res.ok, true);
  assert.equal(res.source, 'cql');
  assert.equal(res.model, 'Digby-Dart-1');
  assert.match(res.soapNote, /Subjectif/);
  assert.match(res.soapNote, /Objectif/);
  assert.match(res.soapNote, /Analyse/);
  assert.match(res.soapNote, /Plan/);
  assert.doesNotMatch(res.soapNote, /\[Patient\]/i, 'bracketed [Patient] must be replaced naturally');
  assert.match(res.soapNote, /Patiente/, 'female patient should be referenced as Patiente');
  const serializedOutbound = JSON.stringify(outboundBodies);
  assert.doesNotMatch(serializedOutbound, /514-555-0199|TREJ36051201/);
  assert.match(serializedOutbound, /85-89 ans/);
  assert.match(serializedOutbound, /DFGe 44/);

  const html = await fs.readFile(path.resolve('site/tableau.html'), 'utf8');
  assert.match(html, /class="followup-soap-split"/);
  assert.match(html, /id="followup-act-raw-notes"/);
  assert.match(html, /id="followup-act-ai-soap-btn"/);
  assert.match(html, /id="followup-act-template"/);
  assert.match(html, /id="followup-act-history-pill"/);
  assert.match(html, /id="followup-act-ai-refs"/);
  assert.match(html, /id="followup-act-reopen"/);

  // Clinical note textareas must not impose restrictive maxlength attributes.
  for (const id of ['followup-act-raw-notes', 'followup-act-note', 'eval-assessment', 'pharmacist-clarification', 'case-note-input', 'intervention-patient-summary']) {
    const tagMatch = html.match(new RegExp(`<textarea[^>]*id="${id}"[^>]*>`));
    assert.ok(tagMatch, `missing textarea #${id}`);
    assert.doesNotMatch(tagMatch[0], /\bmaxlength=/i, `#${id} must not have a restrictive maxlength attribute`);
  }

  // Static guard: tableau.js must always unpack .scrubbedText from scrubOutboundText() (never pass object to redactPublicModePii).
  const tableauJs = await fs.readFile(path.resolve('site/tableau.js'), 'utf8');
  const scrubCalls = [...tableauJs.matchAll(/scrubOutboundText\([^;\n]+/g)].map((m) => m[0]);
  assert.ok(scrubCalls.length >= 2, 'expected scrubOutboundText calls in tableau.js');
  for (const call of scrubCalls) {
    assert.match(call, /\.scrubbedText\b/, `scrubOutboundText() call must unwrap .scrubbedText: ${call}`);
  }
});

test('PharmacyVault admin role, Users tab, Agenda delete confirmation, and Horaire long-note clamp', async () => {
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Poste Admin');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Admin Test', phone: '514-555-0100' },
    passphrase: 'TestPass1234!Admin',
    iterations: 310_000,
    modules,
    deviceId: 'ws-admin-a',
    idleTimeoutMs: 0,
  });

  // Before any user exists, settings remain accessible so the first admin can be created.
  assert.equal(vault.isCurrentActorAdmin(), true);

  // First user created automatically becomes Administrator even if role is pharmacist and isAdmin is omitted/false.
  const first = await vault.upsertStaffMember({ name: 'Dre Sophie Roy', role: 'pharmacist', initials: 'SR', isAdmin: false });
  assert.equal(first.isAdmin, true, 'first user created must automatically receive Admin privileges');

  // Second user created is a standard non-admin by default.
  const second = await vault.upsertStaffMember({ name: 'Marc Tech', role: 'atp', initials: 'MT' });
  assert.equal(second.isAdmin, false, 'subsequent non-admin user must not be Admin by default');

  // Active actor check enforces admin-only Settings.
  await vault.selectStaffMember(second.id);
  assert.equal(vault.isCurrentActorAdmin(), false);
  await vault.selectStaffMember(first.id);
  assert.equal(vault.isCurrentActorAdmin(), true);

  // Cannot demote or deactivate the last active admin.
  await assert.rejects(
    () => vault.upsertStaffMember({ id: first.id, name: 'Dre Sophie Roy', role: 'pharmacist', isAdmin: false }),
    /staff-last-admin/,
  );
  await assert.rejects(
    () => vault.deactivateStaffMember(first.id),
    /staff-last-admin/,
  );

  // Promoting second user to Admin works, allows editing profile info, and then permits demoting/removing the first.
  const promoted = await vault.upsertStaffMember({
    id: second.id,
    name: 'Marc Tremblay',
    role: 'pharmacist',
    initials: 'MTR',
    licenseNumber: '223456',
    isAdmin: true,
  });
  assert.equal(promoted.name, 'Marc Tremblay');
  assert.equal(promoted.role, 'pharmacist');
  assert.equal(promoted.licenseNumber, '223456');
  assert.equal(promoted.isAdmin, true);

  const demotedFirst = await vault.upsertStaffMember({
    id: first.id,
    name: 'Dre Sophie Roy',
    role: 'pharmacist',
    isAdmin: false,
  });
  assert.equal(demotedFirst.isAdmin, false);
  assert.equal(vault.isCurrentActorAdmin(), false, 'activeActor updates immediately when demoted');

  // Static markup & script guards for Admin gate, Users tab, Agenda simplification + delete confirmation, and Horaire expander.
  const html = await fs.readFile(path.resolve('site/tableau.html'), 'utf8');
  assert.match(html, /id="settings-admin-gate"/);
  assert.match(html, /id="settings-admin-content"/);
  assert.match(html, /id="settings-admin-login-btn"/);
  assert.match(html, /id="settings-tab-users"/);
  assert.match(html, /id="settings-pane-users"/);
  assert.match(html, /id="vault-staff-is-admin"/);

  const chatViewJs = await fs.readFile(path.resolve('site/lab-chat-view.js'), 'utf8');
  assert.doesNotMatch(chatViewJs, /\.innerHTML\s*=/, 'lab-chat-view.js must never assign innerHTML');
  assert.doesNotMatch(chatViewJs, /chat-agenda-assignee/, 'Comptoir/Tech/Pharmacien picker removed from Agenda');
  assert.match(chatViewJs, /chat-agenda-del-confirm/, 'Agenda delete requires confirmation');
  assert.match(chatViewJs, /chat-agenda-edit-form/, 'Agenda supports inline note editing');
  assert.match(chatViewJs, /data-agenda-section|agendaSection/, 'Agenda renders À faire / Complétées subsections');

  const tableauJs = await fs.readFile(path.resolve('site/tableau.js'), 'utf8');
  assert.match(tableauJs, /syncSettingsAdminGate/);
  assert.match(tableauJs, /slot-note-expand-btn/);
  assert.doesNotMatch(tableauJs, /aucun courriel patient ne transite par pharmasoins\.ca/);
  assert.doesNotMatch(tableauJs, /Message court copié/);
  assert.doesNotMatch(tableauJs, /Courriel générique copié/);
  assert.doesNotMatch(html, /id="direct-link-pms-chars"/);
  assert.doesNotMatch(html, /id="direct-link-zero-setup-hint"/);
  assert.match(html, /<h3 id="direct-link-zero-setup-title">Partage rapide<\/h3>/);

  const caddyfile = await fs.readFile(path.resolve('deploy/oracle-vps/Caddyfile.full'), 'utf8');
  assert.match(caddyfile, /@professionnel_entry[\s\S]*direct\.api\.cql\.ca[\s\S]*api\.telnyx\.com/);
});

test('Natural Patient/Patiente + approx. age, MCP mode knowledge for BYOK SOAPs, and rich document cross-links + own-message edit/delete', async () => {
  assert.equal(formatNaturalPatientRef({ sex: 'female', ageBand: '55-59', locale: 'fr' }), 'Patiente (55–59 ans)');
  assert.equal(formatNaturalPatientRef({ sex: 'male', ageBand: '60-64 ans', locale: 'fr' }), 'Patient (60–64 ans)');
  assert.equal(formatNaturalPatientRef({ sex: 'female', ageBand: '55-59', locale: 'en' }), 'Female patient (55–59 yrs)');

  const replacedFr = replaceBracketedPatientTokens(
    'NOTE — [Patient]\nSuivi chez le [Patient] : consignes remises au [Patient], évolution favorable du [Patient].',
    { sex: 'female', ageBand: '55-59 ans', locale: 'fr' },
  );
  assert.doesNotMatch(replacedFr, /\[Patient\]/i);
  assert.match(replacedFr, /NOTE — Patiente \(55–59 ans\)/);
  assert.match(replacedFr, /chez la patiente/);
  assert.match(replacedFr, /à la patiente/);
  assert.match(replacedFr, /de la patiente/);

  // mode: 'knowledge' returns de-identified Pharmasoins MCP bundle without calling CQL LLM.
  const knowledgeRes = await assistConsultation({
    mode: 'knowledge',
    locale: 'fr',
    task: 'followup-soap',
    reason: 'Suivi diabète type 2 et IRC DFGe 41 sous metformine et insuline glargine',
    ageBand: '85-89 ans',
    sex: 'female',
  }, { env: {} });
  assert.equal(knowledgeRes.ok, true);
  assert.equal(knowledgeRes.documentationOnly, true);
  assert.equal(knowledgeRes.patientRef, 'Patiente (85–89 ans)');
  assert.ok(Array.isArray(knowledgeRes.references));

  // PharmacyVault accepts rich document link kinds, purges them on deleteCase (Law 25 art. 23), and persists edited/deleted chat messages.
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Poste Links');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie CrossLink', phone: '514-555-0101' },
    passphrase: 'TestPass1234!Cross',
    iterations: 310_000,
    modules,
    deviceId: 'ws-link-a',
    idleTimeoutMs: 0,
  });
  const pharmActor = await vault.upsertStaffMember({ name: 'Dr Alex Gagnon', role: 'pharmacist', initials: 'AG' });
  await vault.selectStaffMember(pharmActor.id);
  const createdCaseRes = await vault.dispatch('pharmacy-case-create', {
    category: 'consultation',
    reason: 'Ajustement metformine + bilan rénal',
    firstName: 'Claire',
    lastName: 'TestLink',
    phone: '514-555-0122',
  });
  assert.equal(createdCaseRes.ok, true);
  const createdCaseId = createdCaseRes.case?.id || createdCaseRes.item?.id || createdCaseRes.id;
  assert.ok(createdCaseId, 'expected created case id');
  const msgAdd = await vault.dispatch('pharmacy-chat-message-add', {
    tabId: 'lab-general',
    text: 'Imprimer requête labo (SCr, DFGe) et faxer avis MD',
    senderSessionId: 'sess-alex',
    links: [
      { kind: 'lab-req', subKind: 'consultation', recordId: createdCaseId, caseId: createdCaseId, label: 'Claire TestLink', meta: 'SCr, DFGe' },
      { kind: 'avis-md', subKind: 'consultation', recordId: createdCaseId, caseId: createdCaseId, label: 'Claire TestLink', meta: 'Fax 514-555-0199' },
      { kind: 'patient-plan', subKind: 'consultation', recordId: createdCaseId, caseId: createdCaseId, label: 'Claire TestLink', meta: 'Plan patient' },
    ],
  });
  assert.equal(msgAdd.ok, true);
  assert.equal(msgAdd.message.links.length, 3);
  assert.deepEqual(msgAdd.message.links.map((l) => l.kind), ['lab-req', 'avis-md', 'patient-plan']);

  // Edit own message text.
  const msgEdit = await vault.dispatch('pharmacy-chat-message-update', {
    id: msgAdd.message.id,
    text: 'Requête labo imprimée + avis MD télécopié',
  });
  assert.equal(msgEdit.ok, true);
  assert.equal(msgEdit.message.text, 'Requête labo imprimée + avis MD télécopié');
  assert.ok(msgEdit.message.updatedAt >= msgAdd.message.createdAt);

  // Law 25 art. 23: deleting the linked case purges all lab-req / avis-md / patient-plan links referencing it.
  const delCaseRes = await vault.dispatch('pharmacy-case-delete', { id: createdCaseId });
  assert.equal(delCaseRes.ok, true);
  const afterDeleteMsg = vault.chat.messages.find((m) => m.id === msgAdd.message.id);
  assert.equal(afterDeleteMsg.links.length, 0, 'deleted case must purge lab-req, avis-md, and patient-plan chat links');

  // Delete message.
  const msgDel = await vault.dispatch('pharmacy-chat-message-delete', { id: msgAdd.message.id });
  assert.equal(msgDel.ok, true);
  assert.equal(vault.chat.messages.some((m) => m.id === msgAdd.message.id), false);

  // Static guards for BYOK MCP grounding, Clavardage own-message edit/delete, and Clinical Docs Agenda/Chat sharing.
  const tableauJs = await fs.readFile(path.resolve('site/tableau.js'), 'utf8');
  assert.match(tableauJs, /fetchMcpKnowledgeForByok/);
  assert.match(tableauJs, /focusAddNext/);
  assert.match(tableauJs, /onShareToTeam/);
  const chatJs = await fs.readFile(path.resolve('site/lab-chat-view.js'), 'utf8');
  assert.match(chatJs, /chat-msg-edit-btn/);
  assert.match(chatJs, /chat-msg-delete-confirm/);
  assert.match(chatJs, /data-doc-link-kind|docLinkKind/);
  const docsJs = await fs.readFile(path.resolve('site/clinical-docs-view.js'), 'utf8');
  assert.match(docsJs, /cdoc-md-agenda/);
  assert.match(docsJs, /cdoc-lab-agenda/);
  assert.match(docsJs, /cdoc-plan-agenda/);
});

test('Clavardage rich formatting, reactions, standalone GIF messages, and vault event replay', async () => {
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Poste RichChat');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie RichChat', phone: '514-555-0144' },
    passphrase: 'TestPass1234!RichChat',
    iterations: 310_000,
    modules,
    deviceId: 'ws-rich-1',
    idleTimeoutMs: 0,
  });
  const pharm = await vault.upsertStaffMember({ name: 'Marie-Claude Lavoie', role: 'pharmacist', initials: 'ML' });
  const atp = await vault.upsertStaffMember({ name: 'Sophie Tremblay', role: 'atp', initials: 'ST' });
  await vault.selectStaffMember(pharm.id);

  // 1. Formatted message with fontSize, fontFamily, tone, and inline/list markdown.
  const fmtRes = await vault.dispatch('pharmacy-chat-message-add', {
    tabId: 'lab-general',
    text: '**Vérifier** *DFGe* et __RNI__ ~~ancien~~\n- Point 1\n- Point 2',
    format: { fontSize: 'lg', fontFamily: 'mono', tone: 'highlight-amber' },
    senderSessionId: 'sess-mc',
  });
  assert.equal(fmtRes.ok, true);
  assert.deepEqual(fmtRes.message.format, { fontSize: 'lg', fontFamily: 'mono', tone: 'highlight-amber' });
  assert.deepEqual(fmtRes.message.reactions, []);

  // 2. Standalone GIF message (no text required), remote GIPHY URL normalized to same-origin proxy.
  const gifRes = await vault.dispatch('pharmacy-chat-message-add', {
    tabId: 'lab-general',
    text: '',
    gif: {
      id: 'abc123',
      title: 'Thumbs up',
      url: 'https://media.giphy.com/media/abc123/giphy.gif',
      previewUrl: 'https://media0.giphy.com/media/abc123/200w.gif',
      width: 200,
      height: 150,
      provider: 'giphy',
    },
    senderSessionId: 'sess-mc',
  });
  assert.equal(gifRes.ok, true);
  assert.equal(gifRes.message.text, '');
  assert.equal(
    gifRes.message.gif.url,
    '/api/chat/gif?media=https%3A%2F%2Fmedia.giphy.com%2Fmedia%2Fabc123%2Fgiphy.gif',
  );

  // 3. SSRF / untrusted host GIF URL is rejected and empty message fails closed.
  const badGifRes = await vault.dispatch('pharmacy-chat-message-add', {
    tabId: 'lab-general',
    text: '',
    gif: {
      id: 'evil',
      title: 'Evil',
      url: 'https://evil.example/tracker.gif',
    },
    senderSessionId: 'sess-mc',
  });
  assert.equal(badGifRes.ok, false);
  assert.equal(badGifRes.code, 'chat-message-empty');

  // 4. Emoji reactions: add from pharm, add from atp, toggle off pharm, verify persistence on reopen.
  const r1 = await vault.dispatch('pharmacy-chat-message-react', { id: fmtRes.message.id, emoji: '👍' });
  assert.equal(r1.ok, true);
  assert.equal(r1.message.reactions.length, 1);
  assert.equal(r1.message.reactions[0].emoji, '👍');
  assert.equal(r1.message.reactions[0].users.length, 1);

  await vault.selectStaffMember(atp.id);
  const r2 = await vault.dispatch('pharmacy-chat-message-react', { id: fmtRes.message.id, emoji: '👍' });
  assert.equal(r2.ok, true);
  assert.equal(r2.message.reactions[0].users.length, 2);

  await vault.selectStaffMember(pharm.id);
  const r3 = await vault.dispatch('pharmacy-chat-message-react', { id: fmtRes.message.id, emoji: '👍' });
  assert.equal(r3.ok, true);
  assert.equal(r3.message.reactions[0].users.length, 1);
  assert.equal(r3.message.reactions[0].users[0].name, 'Sophie Tremblay');

  // Reopen vault from encrypted event log and verify format, gif, and reactions replay cleanly.
  const adapter2 = new MemoryVaultAdapter(store, 'Poste RichChat 2');
  const reopened = await PharmacyVault.unlock({
    adapter: adapter2,
    secret: 'TestPass1234!RichChat',
    modules,
    deviceId: 'ws-rich-2',
    idleTimeoutMs: 0,
  });
  const reFmt = reopened.chat.messages.find((m) => m.id === fmtRes.message.id);
  const reGif = reopened.chat.messages.find((m) => m.id === gifRes.message.id);
  assert.deepEqual(reFmt?.format, { fontSize: 'lg', fontFamily: 'mono', tone: 'highlight-amber' });
  assert.equal(reFmt?.reactions?.[0]?.emoji, '👍');
  assert.equal(reFmt?.reactions?.[0]?.users?.length, 1);
  assert.equal(reGif?.gif?.id, 'abc123');
});

test('lab-chat-rich pure-DOM formatter sanitizes XSS payloads, supports rich markup, and searches bilingual emojis', async () => {
  const {
    buildFormattedMessageNode,
    applyInlineWrap,
    applyListFormat,
    insertAtCursor,
    searchEmojis,
  } = await import('../site/lab-chat-rich.js');

  // Minimal pure-DOM stub to verify zero innerHTML and exact tree structure in Node.
  function makeStubDoc() {
    class NodeStub {
      constructor(tag, text = '') {
        this.tagName = tag;
        this.className = '';
        this.children = [];
        this.textContent = text;
      }
      append(...nodes) {
        for (const n of nodes) this.children.push(n);
      }
    }
    return {
      createElement: (tag) => new NodeStub(tag.toUpperCase()),
      createTextNode: (text) => new NodeStub('#TEXT', String(text)),
    };
  }
  function collectText(node) {
    if (node.tagName === '#TEXT') return node.textContent;
    if (node.children.length === 0) return node.textContent;
    return node.children.map(collectText).join('');
  }
  function findTags(node, tag, acc = []) {
    if (node.tagName === tag) acc.push(node);
    for (const c of node.children) findTags(c, tag, acc);
    return acc;
  }

  const doc = makeStubDoc();
  const xssAndRich = '**Gras** *Ital* __Soul__ ~~Barré~~ `<script>alert(1)</script>` <img src=x onerror=alert(1)>\n- Item A\n- Item B\n1. Un\n2. Deux';
  const root = buildFormattedMessageNode(doc, xssAndRich, { fontSize: 'lg', fontFamily: 'serif', tone: 'blue' });
  assert.match(root.className, /chat-message-text/);
  assert.match(root.className, /chat-fmt-size-lg/);
  assert.match(root.className, /chat-fmt-font-serif/);
  assert.match(root.className, /chat-fmt-tone-blue/);
  assert.equal(findTags(root, 'STRONG').length, 1);
  assert.equal(findTags(root, 'EM').length, 1);
  assert.equal(findTags(root, 'U').length, 1);
  assert.equal(findTags(root, 'S').length, 1);
  assert.equal(findTags(root, 'CODE').length, 1);
  assert.equal(findTags(root, 'UL').length, 1);
  assert.equal(findTags(root, 'OL').length, 1);
  assert.equal(findTags(root, 'SCRIPT').length, 0, 'must never create script elements');
  assert.equal(findTags(root, 'IMG').length, 0, 'must never create img elements from text');
  assert.match(collectText(root), /<script>alert\(1\)<\/script>/);

  // Textarea helpers: wrap/unwrap, list toggle, cursor insert.
  const ta = {
    value: 'Bonjour équipe',
    selectionStart: 0,
    selectionEnd: 7,
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
  };
  applyInlineWrap(ta, '**');
  assert.equal(ta.value, '**Bonjour** équipe');
  applyInlineWrap(ta, '**');
  assert.equal(ta.value, 'Bonjour équipe');
  applyListFormat(ta, 'bullet');
  assert.equal(ta.value, '- Bonjour équipe');
  applyListFormat(ta, 'bullet');
  assert.equal(ta.value, 'Bonjour équipe');
  ta.selectionStart = 7;
  ta.selectionEnd = 7;
  insertAtCursor(ta, ' 💊');
  assert.equal(ta.value, 'Bonjour 💊 équipe');

  // Bilingual FR & EN emoji search.
  assert.ok(searchEmojis('pilule').some((e) => e.emoji === '💊'));
  assert.ok(searchEmojis('vaccine').some((e) => e.emoji === '💉'));

  // Zero innerHTML / inline styles in lab-chat-rich.js as well.
  const richSrc = await fs.readFile(path.resolve('site/lab-chat-rich.js'), 'utf8');
  assert.equal(/\.(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(richSrc), false);
  assert.equal(/style\s*=/.test(richSrc), false);
});

test('Same-origin GIF search & media proxy enforces allowlist, rate limits, KLIPY/GIPHY, and built-in zero-config GIFs', async () => {
  const { onRequest, validateGifMediaUrl, BUILTIN_CHAT_GIFS } = await import('../functions/api/chat/gif.js');

  // 1. Unconfigured returns built-in searchable animated reactions alongside graceful configured:false flag.
  const unconfAll = await onRequest({
    request: new Request('https://pharmasoins.ca/api/chat/gif?lang=fr'),
    env: {},
  });
  assert.equal(unconfAll.status, 200);
  const unconfAllJson = await unconfAll.json();
  assert.equal(unconfAllJson.ok, true);
  assert.equal(unconfAllJson.configured, false);
  assert.equal(unconfAllJson.provider, 'builtin');
  assert.equal(unconfAllJson.code, 'gif-not-configured');
  assert.equal(unconfAllJson.items.length, BUILTIN_CHAT_GIFS.length);
  assert.ok(unconfAllJson.items.length >= 12);
  for (const item of unconfAllJson.items) {
    assert.match(item.url, /^\/chat-gifs\/[a-z0-9-]+\.svg$/);
    const onDisk = path.resolve('site', item.url.slice(1));
    const svg = await fs.readFile(onDisk, 'utf8');
    assert.match(svg, /<svg\b/);
    assert.doesNotMatch(svg, /<script/i, `${item.url} must never contain scripts`);
  }

  const unconfSearch = await onRequest({
    request: new Request('https://pharmasoins.ca/api/chat/gif?q=merci&lang=fr'),
    env: {},
  });
  const unconfSearchJson = await unconfSearch.json();
  assert.equal(unconfSearchJson.configured, false);
  assert.equal(unconfSearchJson.items.length, 1);
  assert.equal(unconfSearchJson.items[0].url, '/chat-gifs/merci.svg');

  // 2. Mocked GIPHY search normalizes results to same-origin proxy URLs.
  const giphyRes = await onRequest({
    request: new Request('https://pharmasoins.ca/api/chat/gif?q=bravo&lang=fr'),
    env: { GIPHY_API_KEY: 'test-giphy-key' },
    fetchImpl: async (url) => {
      assert.match(String(url), /^https:\/\/api\.giphy\.com\/v1\/gifs\/search\?/);
      return new Response(JSON.stringify({
        data: [{
          id: 'g1',
          title: 'Bravo team',
          images: {
            fixed_width: { url: 'https://media.giphy.com/media/g1/200w.gif', width: '200', height: '140' },
            fixed_width_small: { url: 'https://media1.giphy.com/media/g1/100w.gif', width: '100', height: '70' },
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(giphyRes.status, 200);
  const giphyJson = await giphyRes.json();
  assert.equal(giphyJson.ok, true);
  assert.equal(giphyJson.provider, 'giphy');
  assert.equal(giphyJson.items.length, 1);
  assert.match(giphyJson.items[0].url, /^\/api\/chat\/gif\?media=/);

  // 2b. Mocked KLIPY search normalizes static.klipy.com URLs to same-origin proxy URLs.
  const klipyRes = await onRequest({
    request: new Request('https://pharmasoins.ca/api/chat/gif?q=cafe&lang=fr'),
    env: { KLIPY_API_KEY: 'test-klipy-key' },
    fetchImpl: async (url) => {
      assert.match(String(url), /^https:\/\/api\.klipy\.com\/v2\/search\?/);
      return new Response(JSON.stringify({
        results: [{
          id: 'k1',
          title: 'Coffee cheers',
          media_formats: {
            tinygif: { url: 'https://static.klipy.com/ii/abc/tiny.gif', dims: [220, 140] },
            nanogif: { url: 'https://static.klipy.com/ii/abc/nano.gif', dims: [110, 70] },
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(klipyRes.status, 200);
  const klipyJson = await klipyRes.json();
  assert.equal(klipyJson.ok, true);
  assert.equal(klipyJson.provider, 'klipy');
  assert.equal(klipyJson.items.length, 1);
  assert.match(klipyJson.items[0].url, /^\/api\/chat\/gif\?media=https%3A%2F%2Fstatic\.klipy\.com/);

  // 3. Media proxy allows verified GIPHY/KLIPY/Tenor hosts and blocks SSRF/untrusted hosts.
  assert.ok(validateGifMediaUrl('https://media.giphy.com/media/g1/200w.gif'));
  assert.ok(validateGifMediaUrl('https://static.klipy.com/ii/abc/tiny.gif'));
  assert.ok(validateGifMediaUrl('https://media.tenor.com/abc/tenor.gif'));
  assert.equal(validateGifMediaUrl('http://media.giphy.com/media/g1/200w.gif'), null);
  assert.equal(validateGifMediaUrl('https://169.254.169.254/latest/meta-data/'), null);
  assert.equal(validateGifMediaUrl('https://evil.example/a.gif'), null);

  // 3b. Vault persists built-in /chat-gifs/*.svg and KLIPY GIFs cleanly while rejecting untrusted paths.
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Poste GIF');
  const modules = { crypto: vaultCrypto, qr: { encodeQrPayload: () => '' } };
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie GIF' },
    passphrase: 'TestPass1234!GifPack',
    iterations: 310_000,
    modules,
    deviceId: 'ws-gif-a',
    idleTimeoutMs: 0,
  });
  const builtInSent = await vault.dispatch('pharmacy-chat-message-add', {
    tabId: 'lab-general',
    senderName: 'Marie',
    text: '',
    gif: { id: 'builtin-bravo', title: 'Bravo !', url: '/chat-gifs/bravo.svg', provider: 'builtin', width: 240, height: 180 },
  });
  assert.equal(builtInSent.ok, true);
  assert.equal(builtInSent.message.gif?.url, '/chat-gifs/bravo.svg');
  assert.equal(builtInSent.message.gif?.provider, 'builtin');
  const klipySent = await vault.dispatch('pharmacy-chat-message-add', {
    tabId: 'lab-general',
    senderName: 'Marie',
    text: 'Pause',
    gif: { id: 'k1', title: 'Coffee', url: klipyJson.items[0].url, provider: 'klipy' },
  });
  assert.equal(klipySent.ok, true);
  assert.equal(klipySent.message.gif?.provider, 'klipy');
  const badPathSent = await vault.dispatch('pharmacy-chat-message-add', {
    tabId: 'lab-general',
    senderName: 'Marie',
    text: 'Test',
    gif: { id: 'bad', title: 'Bad', url: '/chat-gifs/../secret.svg', provider: 'builtin' },
  });
  assert.equal(badPathSent.ok, true);
  assert.equal(badPathSent.message.gif ?? null, null);

  // 3c. Sovereign Oracle VPS web-server mounts /api/chat/gif.
  const webServerSrc = await fs.readFile(path.resolve('deploy/oracle-vps/web-server.mjs'), 'utf8');
  assert.match(webServerSrc, /pathname === '\/api\/chat\/gif'/);

  const ssrfRes = await onRequest({
    request: new Request('https://pharmasoins.ca/api/chat/gif?media=https%3A%2F%2Fevil.example%2Fa.gif'),
    env: {},
  });
  assert.equal(ssrfRes.status, 400);

  const mediaOk = await onRequest({
    request: new Request('https://pharmasoins.ca/api/chat/gif?media=https%3A%2F%2Fmedia.giphy.com%2Fmedia%2Fg1%2F200w.gif'),
    env: {},
    fetchImpl: async () => new Response(new Uint8Array([71, 73, 70, 56, 57, 97]), {
      status: 200,
      headers: { 'content-type': 'image/gif', 'content-length': '6' },
    }),
  });
  assert.equal(mediaOk.status, 200);
  assert.equal(mediaOk.headers.get('content-type'), 'image/gif');
  assert.equal(mediaOk.headers.get('cross-origin-resource-policy'), 'same-origin');

  // 4. Rejects cross-origin header and non-GET method.
  const crossOrigin = await onRequest({
    request: new Request('https://pharmasoins.ca/api/chat/gif?q=ok', {
      headers: { origin: 'https://evil.example' },
    }),
    env: {},
  });
  assert.equal(crossOrigin.status, 403);
  const badMethod = await onRequest({
    request: new Request('https://pharmasoins.ca/api/chat/gif', { method: 'POST' }),
    env: {},
  });
  assert.equal(badMethod.status, 405);
});

test('PharmacyVault clinical document attachments: attach/update/remove on consultations & follow-ups, encrypted reload, session authorship, and Law 25 cleanup', async () => {
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Poste Docs A');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Docs' },
    passphrase: 'TestPass1234!Docs',
    iterations: 310_000,
    modules,
    deviceId: 'ws-doc-a',
    idleTimeoutMs: 0,
  });
  const pharmA = await vault.upsertStaffMember({ name: 'Dre Sophie Gagnon', role: 'pharmacist', initials: 'SG', licenseNumber: '212345' });
  await vault.selectStaffMember(pharmA.id);

  const caseRes = await vault.dispatch('pharmacy-case-create', {
    category: 'consultation',
    reason: 'Ajustement ramipril / bilan',
    firstName: 'Claire',
    lastName: 'TestDoc',
    phone: '514-555-0123',
  });
  assert.equal(caseRes.ok, true);
  const caseId = caseRes.id;
  assert.ok(caseId);

  const fuRes = await vault.dispatch('pharmacy-followup-create', {
    caseId,
    ramq: 'TEST80010112',
    firstName: 'Claire',
    lastName: 'TestDoc',
    phone: '514-555-0123',
    firstDueOn: '2027-01-15',
    actType: 'suivi-clinique',
    note: 'Contrôle tension',
  });
  assert.equal(fuRes.ok, true);
  const followUpId = fuRes.followUps?.[0]?.id;
  assert.ok(followUpId);

  // Attach an Avis médecin to the consultation; spoofed author fields must be ignored in favour of the session actor.
  const doctorAttach = await vault.dispatch('pharmacy-clinical-doc-attach', {
    targetKind: 'consultation',
    targetId: caseId,
    doc: {
      kind: 'doctor',
      source: 'consultation',
      title: 'Prolongation — Ramipril 5 mg',
      summary: 'Prolongation de 30 jours en attente de réévaluation.',
      patientName: 'Claire TestDoc',
      patientRamq: 'TEST 8001 0112',
      patientDob: '1980-01-01',
      createdBy: 'Nom Usurpé',
      createdByLicense: '000000',
      payload: {
        noticeType: 'prolongation',
        prescriberName: 'Dre Exemple',
        prescriberFax: '514-555-0198',
        subject: 'Prolongation — Ramipril 5 mg',
        body: 'Prolongation de 30 jours en attente de réévaluation médicale.',
        includeFollowUp: true,
        nextDueOn: '2027-01-15',
      },
    },
  });
  assert.equal(doctorAttach.ok, true);
  const doctorDoc = doctorAttach.doc;
  assert.ok(doctorDoc && doctorDoc.id);
  assert.deepEqual(
    Object.keys(doctorDoc).sort(),
    ['id', 'kind', 'createdAt', 'updatedAt', 'createdBy', 'createdByLicense', 'source', 'title', 'summary', 'patientName', 'patientRamq', 'patientDob', 'payload'].sort(),
  );
  assert.equal(doctorDoc.kind, 'doctor');
  assert.equal(doctorDoc.source, 'consultation');
  assert.equal(doctorDoc.createdBy, 'Dre Sophie Gagnon');
  assert.equal(doctorDoc.createdByLicense, '212345');
  assert.equal(doctorDoc.payload.noticeType, 'prolongation');
  assert.equal(doctorDoc.payload.prescriberFax, '514-555-0198');
  assert.equal(doctorDoc.payload.includeFollowUp, true);
  assert.equal(doctorDoc.payload.nextDueOn, '2027-01-15');
  assert.equal(vault.cases.get(caseId).clinical.attachedDocs.length, 1);

  // Attach a Requête labo to the follow-up.
  const labAttach = await vault.dispatch('pharmacy-clinical-doc-attach', {
    targetKind: 'followup',
    targetId: followUpId,
    doc: {
      kind: 'lab',
      source: 'followup',
      title: 'Créatinine, Ionogramme',
      summary: 'Contrôle rénal sous ramipril. À jeun · URGENT',
      patientName: 'Claire TestDoc',
      patientRamq: 'TEST 8001 0112',
      patientDob: '1980-01-01',
      createdBy: 'Nom Usurpé',
      createdByLicense: '000000',
      payload: {
        selectedIds: ['CREAT', 'IONO', 'CREAT'],
        otherText: 'Vitamine D',
        urgency: 'urgent',
        fasting: true,
        clinicalIndication: 'Contrôle rénal sous ramipril',
        copyPrescriber: true,
        copyPrescriberFax: '514-555-0198',
      },
    },
  });
  assert.equal(labAttach.ok, true);
  const labDoc = labAttach.doc;
  assert.ok(labDoc && labDoc.id);
  assert.equal(labDoc.kind, 'lab');
  assert.equal(labDoc.source, 'followup');
  assert.equal(labDoc.createdBy, 'Dre Sophie Gagnon');
  assert.equal(labDoc.createdByLicense, '212345');
  assert.deepEqual(labDoc.payload.selectedIds, ['CREAT', 'IONO']);
  assert.equal(labDoc.payload.otherText, 'Vitamine D');
  assert.equal(labDoc.payload.urgency, 'urgent');
  assert.equal(labDoc.payload.fasting, true);
  assert.equal(labDoc.payload.clinicalIndication, 'Contrôle rénal sous ramipril');
  assert.equal(labDoc.payload.copyPrescriber, true);
  assert.equal(labDoc.payload.copyPrescriberFax, '514-555-0198');
  assert.equal(vault.followUps.get(followUpId).attachedDocs.length, 1);

  // Update the Avis médecin under a different logged-in session actor: authorship is re-stamped from the session.
  const pharmB = await vault.upsertStaffMember({ name: 'Marc Tremblay', role: 'pharmacist', initials: 'MT', licenseNumber: '334455' });
  await vault.selectStaffMember(pharmB.id);
  const doctorUpdate = await vault.dispatch('pharmacy-clinical-doc-attach', {
    targetKind: 'consultation',
    targetId: caseId,
    doc: {
      id: doctorDoc.id,
      kind: 'doctor',
      source: 'consultation',
      title: 'Prolongation — Ramipril 10 mg',
      summary: 'Ajustement de dose validé avec la pharmacie.',
      patientName: 'Claire TestDoc',
      patientRamq: 'TEST 8001 0112',
      patientDob: '1980-01-01',
      createdBy: 'Autre Usurpateur',
      createdByLicense: '999999',
      payload: {
        noticeType: 'ajustement',
        prescriberName: 'Dre Exemple',
        prescriberFax: '514-555-0198',
        subject: 'Ajustement — Ramipril 10 mg',
        body: 'Ajustement de dose proposé avec suivi rapproché.',
        includeFollowUp: true,
        nextDueOn: '2027-02-01',
      },
    },
  });
  assert.equal(doctorUpdate.ok, true);
  const updatedDoc = doctorUpdate.doc;
  assert.equal(updatedDoc.id, doctorDoc.id);
  assert.equal(updatedDoc.createdAt, doctorDoc.createdAt);
  assert.ok(updatedDoc.updatedAt >= doctorDoc.updatedAt);
  assert.equal(updatedDoc.createdBy, 'Marc Tremblay');
  assert.equal(updatedDoc.createdByLicense, '334455');
  assert.equal(updatedDoc.payload.noticeType, 'ajustement');
  assert.equal(updatedDoc.payload.subject, 'Ajustement — Ramipril 10 mg');
  assert.equal(vault.cases.get(caseId).clinical.attachedDocs.length, 1, 'updating a doc must not duplicate it');

  // Compaction / snapshot serialization + encrypted reload keeps both records' docs intact.
  await vault.compactNow({ quiet: true });
  const adapterReload = new MemoryVaultAdapter(store, 'Poste Docs B');
  const reloaded = await PharmacyVault.unlock({
    adapter: adapterReload,
    secret: 'TestPass1234!Docs',
    modules,
    deviceId: 'ws-doc-b',
    idleTimeoutMs: 0,
  });
  const reloadedCaseDoc = reloaded.cases.get(caseId)?.clinical?.attachedDocs?.[0];
  const reloadedFuDoc = reloaded.followUps.get(followUpId)?.attachedDocs?.[0];
  assert.equal(reloadedCaseDoc?.id, doctorDoc.id);
  assert.equal(reloadedCaseDoc?.payload?.subject, 'Ajustement — Ramipril 10 mg');
  assert.equal(reloadedCaseDoc?.createdBy, 'Marc Tremblay');
  assert.equal(reloadedFuDoc?.id, labDoc.id);
  assert.deepEqual(reloadedFuDoc?.payload?.selectedIds, ['CREAT', 'IONO']);
  const reloadedActor = reloaded.staffRoster.find((member) => member.name === 'Marc Tremblay');
  assert.ok(reloadedActor);
  await reloaded.selectStaffMember(reloadedActor.id);

  // Remove both docs through vault actions and verify persistence.
  const removeCaseDoc = await reloaded.dispatch('pharmacy-clinical-doc-remove', {
    targetKind: 'consultation',
    targetId: caseId,
    docId: doctorDoc.id,
  });
  assert.equal(removeCaseDoc.ok, true);
  assert.equal((reloaded.cases.get(caseId)?.clinical?.attachedDocs ?? []).length, 0);
  const removeFuDoc = await reloaded.dispatch('pharmacy-clinical-doc-remove', {
    targetKind: 'followup',
    targetId: followUpId,
    docId: labDoc.id,
  });
  assert.equal(removeFuDoc.ok, true);
  assert.equal((reloaded.followUps.get(followUpId)?.attachedDocs ?? []).length, 0);
  const missingRemove = await reloaded.dispatch('pharmacy-clinical-doc-remove', {
    targetKind: 'consultation',
    targetId: caseId,
    docId: doctorDoc.id,
  });
  assert.equal(missingRemove.ok, false);

  // Attach docs again, then delete the case (Law 25 art. 23) — attached clinical docs are destroyed with the case/follow-up.
  await reloaded.dispatch('pharmacy-clinical-doc-attach', {
    targetKind: 'consultation',
    targetId: caseId,
    doc: {
      kind: 'doctor',
      title: 'Avis avant suppression',
      patientName: 'Claire TestDoc',
      patientRamq: 'TEST 8001 0112',
      patientDob: '1980-01-01',
      payload: { noticeType: 'opinion', subject: 'Avis avant suppression', body: 'Contenu clinique.' },
    },
  });
  await reloaded.dispatch('pharmacy-clinical-doc-attach', {
    targetKind: 'followup',
    targetId: followUpId,
    doc: {
      kind: 'lab',
      title: 'Labo avant suppression',
      patientName: 'Claire TestDoc',
      patientRamq: 'TEST 8001 0112',
      patientDob: '1980-01-01',
      payload: { selectedIds: ['HBA1C'], clinicalIndication: 'Contrôle glycémique' },
    },
  });
  assert.equal(reloaded.cases.get(caseId).clinical.attachedDocs.length, 1);
  assert.equal(reloaded.followUps.get(followUpId).attachedDocs.length, 1);
  const delRes = await reloaded.dispatch('pharmacy-case-delete', { id: caseId });
  assert.equal(delRes.ok, true);
  assert.equal(reloaded.cases.has(caseId), false);
  assert.equal(reloaded.followUps.has(followUpId), false);
  assert.equal(JSON.stringify(reloaded.exportPlainState()).includes('Claire TestDoc'), false, 'deleted attached docs must not remain in serialized vault state');

  // Fresh unlock from encrypted storage after deletion confirms cleanup persists.
  const adapterAfterDelete = new MemoryVaultAdapter(store, 'Poste Docs C');
  const afterDelete = await PharmacyVault.unlock({
    adapter: adapterAfterDelete,
    secret: 'TestPass1234!Docs',
    modules,
    deviceId: 'ws-doc-c',
    idleTimeoutMs: 0,
  });
  assert.equal(afterDelete.cases.has(caseId), false);
  assert.equal(afterDelete.followUps.has(followUpId), false);
  assert.equal(JSON.stringify(afterDelete.exportPlainState()).includes('Claire TestDoc'), false);
});

test('Clinical docs Autres outils inline panes, attach controls, picker, and attached-docs containers are wired with zero DOM/HTML sinks', async () => {
  const extraToolsJs = await fs.readFile(path.resolve('site/extra-tools-view.js'), 'utf8');
  const docsViewJs = await fs.readFile(path.resolve('site/clinical-docs-view.js'), 'utf8');
  const tableauHtml = await fs.readFile(path.resolve('site/tableau.html'), 'utf8');
  const tableauJs = await fs.readFile(path.resolve('site/tableau.js'), 'utf8');
  const tableauCss = await fs.readFile(path.resolve('site/tableau.css'), 'utf8');

  for (const [name, src] of [['extra-tools-view.js', extraToolsJs], ['clinical-docs-view.js', docsViewJs]]) {
    assert.equal(/\.\s*innerHTML\b/.test(src), false, `${name} must not use innerHTML`);
    assert.equal(/\.\s*outerHTML\b/.test(src), false, `${name} must not use outerHTML`);
    assert.equal(/insertAdjacentHTML\b/.test(src), false, `${name} must not use insertAdjacentHTML`);
    assert.equal(/\.style\./.test(src), false, `${name} must not mutate inline styles`);
    assert.equal(/\beval\s*\(/.test(src), false, `${name} must not use eval`);
    assert.equal(/new\s+Function\s*\(/.test(src), false, `${name} must not use new Function`);
  }

  // Autres outils: doctor/lab sub-tabs sit right after Transfert and are wired to the shared inline clinical-docs workspace.
  assert.match(extraToolsJs, /\['transfer',\s*'Transfert'\]/);
  assert.match(extraToolsJs, /\['doctor',\s*'Avis médecin'\]/);
  assert.match(extraToolsJs, /\['lab',\s*'Analyse de sang'\]/);
  assert.match(extraToolsJs, /\['dispill',\s*'Calendrier pilulier \(Dispill\)'\]/);
  assert.match(extraToolsJs, /\['timesheet',\s*'Horaire d’équipe'\]/);
  assert.match(extraToolsJs, /tools-tab-doctor/);
  assert.match(extraToolsJs, /tools-tab-lab/);
  assert.match(extraToolsJs, /tools-pane-doctor/);
  assert.match(extraToolsJs, /tools-pane-lab/);
  assert.match(extraToolsJs, /mountClinicalDocsInline/);
  assert.match(extraToolsJs, /Doctor notice/);
  assert.match(extraToolsJs, /Blood work/);

  // Shared view exports both modal + inline mounts, scoped data-cdoc-field queries, picker, and attach controls.
  assert.match(docsViewJs, /export function mountClinicalDocsModal/);
  assert.match(docsViewJs, /export function mountClinicalDocsInline/);
  assert.match(docsViewJs, /data-cdoc-field/);
  assert.match(docsViewJs, /cdoc-link-picker/);
  // Inline header: no filler subtitle, no duplicate link-trigger button, and one attach button inside .cdoc-inline-head.
  assert.equal(docsViewJs.includes('cdoc-inline-sub'), false, 'inline clinical docs must not render a filler subtitle');
  assert.equal(docsViewJs.includes('cdoc-link-trigger'), false, 'inline clinical docs must not render a duplicate link-trigger button');
  assert.match(docsViewJs, /const head = el\('div', 'cdoc-inline-head'\);[\s\S]*?head\.append\(title, buildAttachBar\(\)\);/);
  assert.match(docsViewJs, /function buildAttachBar\(\) \{[\s\S]*?attachBtn = el\('button', 'primary compact-btn cdoc-attach-btn', 'Joindre au dossier'\)/);
  assert.match(docsViewJs, /if \(inline\) \{\s*targetArea\.append\(attachStatus, attachBtn\);\s*bar\.append\(targetArea\);/);
  assert.match(tableauCss, /\.cdoc-inline-head \.cdoc-attach-bar\s*\{/);
  assert.match(docsViewJs, /Joindre au dossier/);
  assert.match(docsViewJs, /Mettre à jour la pièce jointe/);
  assert.match(docsViewJs, /Joint au dossier/);
  assert.match(docsViewJs, /onAttachDoc/);
  assert.match(docsViewJs, /existingDoc/);
  assert.equal((docsViewJs.match(/document\.getElementById\('cdoc-/g) || []).length, 0, 'clinical docs fields must be container-scoped, not global id lookups');

  // Tableau HTML containers and asset version bumps.
  assert.match(tableauHtml, /id="case-attached-docs"/);
  assert.match(tableauHtml, /id="followup-attached-docs"/);
  assert.match(tableauHtml, /tableau\.css\?v=2026\d{4}-[a-z0-9-]+/);
  assert.match(tableauHtml, /tableau\.js\?v=2026\d{4}-[a-z0-9-]+/);
  assert.match(tableauHtml, /site-lang\.js\?v=/);

  // Tableau JS wires attach/remove vault actions, picker contexts, real-time refresh, and Horaire pill.
  assert.match(tableauJs, /pharmacy-clinical-doc-attach/);
  assert.match(tableauJs, /pharmacy-clinical-doc-remove/);
  assert.match(tableauJs, /renderCaseAttachedDocs/);
  assert.match(tableauJs, /renderFollowUpAttachedDocs/);
  assert.match(tableauJs, /attached-doc-open-btn/);
  assert.match(tableauJs, /attached-doc-rm-btn/);
  assert.match(tableauJs, /followup-doc-pill/);
  assert.match(tableauJs, /listClinicalDocLinkableRecords/);
  assert.match(tableauJs, /buildClinicalDocContextForRecord/);
  assert.match(tableauJs, /getLinkableRecords/);
  assert.match(tableauJs, /clinical-docs-view\.js\?v=2026\d{4}-[a-z0-9-]+/);
  assert.match(tableauJs, /extra-tools-view\.js\?v=2026\d{4}-[a-z0-9-]+/);
  assert.match(tableauJs, /ai-assistant-view\.js\?v=2026\d{4}-[a-z0-9-]+/);
  assert.equal(/\.\s*innerHTML\b/.test(tableauJs), false, 'tableau.js must not use innerHTML');

  // CSS: scoped inline/modal overrides + attachment and attached-doc styling.
  assert.match(tableauCss, /\.cdoc-inline\s*\{/);
  assert.match(tableauCss, /#tools-panel \.cdoc-inline button:not\(\.chip\)/);
  assert.match(tableauCss, /\.cdoc-link-picker\s*\{/);
  assert.match(tableauCss, /\.attached-docs-strip/);
  assert.match(tableauCss, /\.followup-attached-docs/);
  assert.match(tableauCss, /\.followup-doc-pill/);
});

test('Clavardage UX: dynamic viewport fit, tidy GIF picker, hover/context actions, compact agenda pill & WYSIWYG wiring', async () => {
  const [chatViewJs, chatRichJs, tableauCss, tableauHtml, tableauJs] = await Promise.all([
    fs.readFile(path.resolve('site/lab-chat-view.js'), 'utf8'),
    fs.readFile(path.resolve('site/lab-chat-rich.js'), 'utf8'),
    fs.readFile(path.resolve('site/tableau.css'), 'utf8'),
    fs.readFile(path.resolve('site/tableau.html'), 'utf8'),
    fs.readFile(path.resolve('site/tableau.js'), 'utf8'),
  ]);
  const { computeChatAvailableHeight } = await import('../site/lab-chat-view.js');

  // 1. Dynamic viewport height + horizontal fit (AI Chat Tab 1ac2cd8 pattern).
  assert.equal(computeChatAvailableHeight(120, 900, 320, 8), 772);
  assert.equal(computeChatAvailableHeight(120, 200, 320, 8), 320);
  assert.equal(computeChatAvailableHeight(0, 0), 0);
  assert.match(chatViewJs, /function syncViewportHeight\(/);
  assert.match(chatViewJs, /visualViewport\?\.height/);
  assert.match(chatViewJs, /--chat-available-height/);
  assert.match(chatViewJs, /ResizeObserver/);
  assert.match(chatViewJs, /scheduleViewportSync/);
  assert.match(tableauCss, /#chat-panel\[data-workspace-mode="chat"\]:not\(\[hidden\]\)\s*\{[\s\S]*?--chat-available-height/);
  assert.match(tableauCss, /body\.consultation-dashboard:has\(#chat-panel\[data-workspace-mode="chat"\]:not\(\[hidden\]\)\)\s*\{[\s\S]*?height:\s*100dvh;[\s\S]*?overflow:\s*hidden;/);
  assert.match(tableauCss, /#chat-panel\[data-workspace-mode="chat"\] \.chat-workspace-shell\s*\{[\s\S]*?overflow:\s*hidden;/);
  assert.match(tableauCss, /#chat-panel\[data-workspace-mode="chat"\] \.chat-messages-list\s*\{[\s\S]*?overflow-y:\s*auto;[\s\S]*?overflow-x:\s*hidden;/);
  assert.match(tableauCss, /#chat-panel\[data-workspace-mode="chat"\] \.chat-layout\s*\{[\s\S]*?grid-template-columns:\s*clamp\(190px, 21vw, 270px\) minmax\(0, 1fr\);/);

  // 2. GIF picker declutter.
  assert.equal(chatViewJs.includes('GIFs animés intégrés'), false);
  assert.equal(chatViewJs.includes('Built-in animated GIFs'), false);
  assert.equal(chatViewJs.includes('GIPHY_API_KEY'), false);
  assert.equal(chatViewJs.includes('KLIPY_API_KEY'), false);
  assert.equal(chatViewJs.includes('chat-gif-subbar'), false);
  assert.match(chatViewJs, /gifSearchInput\.id = 'chat-gif-search'/);
  assert.match(chatViewJs, /gifBody\.id = 'chat-gif-body'/);
  assert.match(chatViewJs, /gifCloseBtn\.id = 'chat-gif-close'/);

  // 3. Clean bubbles: hover/focus action bar + right-click context menu + GIF-only exclusions.
  assert.match(chatViewJs, /chat-message-action-bar/);
  assert.match(chatViewJs, /chat-msg-context-menu/);
  assert.match(chatViewJs, /setAttribute\('role', 'menu'\)/);
  assert.match(chatViewJs, /addEventListener\('contextmenu'/);
  assert.match(chatViewJs, /function openMessageContextMenu/);
  assert.match(chatViewJs, /function messageActionSpecs/);
  assert.match(chatViewJs, /function buildMessageHoverBar/);
  assert.equal(chatViewJs.includes("el('div', 'chat-task-actions')"), false, 'no permanently visible bottom action row');
  assert.match(chatViewJs, /if \(!gifOnly\) \{[\s\S]*?chat-task-done-btn[\s\S]*?chat-msg-agenda-btn/);
  assert.match(chatViewJs, /if \(own\) \{\s*if \(!gifOnly\) \{/, 'pure GIF messages omit Edit');
  assert.match(chatViewJs, /chat-task-abandon-btn/);
  assert.match(chatViewJs, /Abandonner/);
  assert.match(chatViewJs, /remettre à faire/i);
  assert.match(chatViewJs, /void updateTaskStatus\(m\.id, 'todo'\);/);
  assert.match(chatViewJs, /chat-task-reopen-btn/);
  assert.match(tableauCss, /\.chat-message-action-bar\s*\{[\s\S]*?opacity:\s*0;[\s\S]*?pointer-events:\s*none;/);
  assert.match(tableauCss, /\.chat-message:hover > \.chat-message-action-bar[\s\S]*?opacity:\s*1;/);
  assert.match(tableauCss, /\.chat-msg-context-menu\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?left:\s*var\(--chat-menu-x/);
  assert.match(tableauCss, /\.chat-msg-context-menu\s*\{[\s\S]*?max-height:\s*calc\(100dvh - 16px\);/);

  // 4. Compact `Agenda · 2 janv.` pill matching Pharmacien / À faire pills.
  assert.match(tableauCss, /\.chat-agenda-pill,\s*\.chat-message-head \.chat-due-pill\s*\{[\s\S]*?min-height:\s*22px;[\s\S]*?height:\s*22px;[\s\S]*?padding:\s*0\.1rem 0\.45rem;[\s\S]*?font-size:\s*0\.72rem;/);
  assert.match(chatViewJs, /chat-due-pill chat-agenda-pill/);

  // 5. WYSIWYG contenteditable composer + clean toolbar styling.
  assert.match(chatViewJs, /composerInput\.setAttribute\('contenteditable', 'true'\)/);
  assert.match(chatViewJs, /composerInput\.setAttribute\('role', 'textbox'\)/);
  assert.match(chatViewJs, /composerInput\.setAttribute\('aria-multiline', 'true'\)/);
  assert.match(chatViewJs, /composerInput\.dataset\.placeholder|dataset\.placeholder/);
  assert.match(chatViewJs, /serializeEditorToMarkup\(/);
  assert.match(chatViewJs, /deserializeMarkupToEditor\(/);
  assert.match(chatViewJs, /addEventListener\('paste'/);
  assert.match(chatViewJs, /addEventListener\('selectionchange'/);
  assert.match(tableauCss, /\.chat-fmt-btn,\s*\.chat-media-btn\s*\{[\s\S]*?width:\s*28px;[\s\S]*?height:\s*28px;[\s\S]*?text-decoration:\s*none;/);
  assert.match(tableauCss, /\.chat-fmt-btn\.is-active,\s*\.chat-fmt-btn\[aria-pressed="true"\]/);
  assert.match(tableauCss, /\.chat-wysiwyg\.is-empty::before/);

  // 6. Clavardage sidebar controls + right-click channel menu + sticky note dialog.
  assert.match(chatViewJs, /chat-sidebar-actions/);
  assert.match(chatViewJs, /\+ Onglet/);
  assert.match(chatViewJs, /t\('chat-new-tab-btn', '\+ Onglet', '\+ Tab'\)/);
  assert.match(chatViewJs, /\+ Post-it/);
  assert.match(chatViewJs, /stickyToggleBtn\.disabled = !canAddSticky/);
  assert.equal(chatViewJs.includes('chat-msg-filter-bar'), false, 'message filter bar must be removed');
  assert.equal(chatViewJs.includes('chat-msg-filter-btn'), false, 'message filter buttons must be removed');
  assert.equal(chatViewJs.includes('msgFilter'), false, 'message filtering should default to all');
  assert.equal(chatViewJs.includes('chat-thread-head'), false, 'right-panel channel header bar must be removed');
  assert.match(chatViewJs, /function openThreadContextMenu/);
  assert.match(chatViewJs, /btn\.addEventListener\('contextmenu'/);
  assert.match(chatViewJs, /openThreadContextMenu\(tab, ev\.clientX, ev\.clientY\)/);
  assert.match(chatViewJs, /Renommer/);
  assert.match(chatViewJs, /Archiver/);
  assert.match(chatViewJs, /Désarchiver/);
  assert.match(chatViewJs, /const stickyDialog = el\('dialog', 'chat-sticky-dialog'\)/);
  assert.match(chatViewJs, /stickyDialog\.id = 'chat-sticky-dialog'/);
  assert.match(chatViewJs, /const stickyInput = el\('textarea'/);
  assert.match(chatViewJs, /showModal\(\)/);
  assert.match(chatViewJs, /chat-sticky-dialog-actions/);
  assert.equal(chatViewJs.includes('stickiesBar.append(stickyForm'), false, 'post-it composer must not be inline in the stickies strip');
  assert.match(tableauCss, /\.chat-sticky-dialog\s*\{/);
  assert.match(tableauCss, /\.chat-stickies-bar\s*\{[\s\S]*?flex-shrink:\s*0;/);
  assert.match(tableauCss, /\.chat-stickies-bar\s*\{[\s\S]*?overflow-y:\s*auto;/);

  // 7. Cache busters consistent across html/js imports + zero HTML sinks.
  assert.match(tableauHtml, /tableau\.css\?v=20261231-chat3/);
  assert.match(tableauHtml, /tableau\.js\?v=20261231-chat3/);
  assert.match(tableauJs, /lab-chat-view\.js\?v=20261231-chat3/);
  assert.match(tableauJs, /extra-tools-view\.js\?v=20261231-chat3/);
  assert.match(tableauJs, /clinical-docs-view\.js\?v=20261231-chat3/);
  assert.match(chatViewJs, /lab-chat-rich\.js\?v=20261231-chat3/);
  assert.equal(/\.(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(chatViewJs), false);
  assert.equal(/\.(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(chatRichJs), false);
});

test('Clavardage WYSIWYG editor serializes/deserializes rich DOM to safe tokens with zero innerHTML', async () => {
  const {
    buildEditorNodesFromMarkup,
    deserializeMarkupToEditor,
    serializeEditorToMarkup,
    insertIntoEditor,
  } = await import('../site/lab-chat-rich.js');

  function makeEditorDom() {
    class NodeStub {
      constructor(nodeType, tagName = '', text = '') {
        this.nodeType = nodeType;
        this.tagName = tagName;
        this.nodeValue = text;
        this.textContent = text;
        this.children = [];
        this.className = '';
      }
      get childNodes() { return this.children; }
      append(...nodes) {
        for (const n of nodes) {
          this.children.push(n);
          if (this.nodeType === 1) this.textContent = this.children.map((c) => c.textContent).join('');
        }
      }
      replaceChildren(...nodes) {
        this.children.length = 0;
        this.textContent = '';
        this.append(...nodes);
      }
    }
    return {
      createElement: (tag) => new NodeStub(1, String(tag).toUpperCase()),
      createTextNode: (text) => new NodeStub(3, '#TEXT', String(text)),
    };
  }

  const doc = makeEditorDom();
  const markup = '**Gras** *Ital* __Soul__ ~~Barré~~ `code`\n- Item A\n- Item B\n1. Un\n2. Deux';
  const nodes = buildEditorNodesFromMarkup(doc, markup);
  assert.ok(nodes.length >= 3);
  assert.equal(nodes.some((n) => n.tagName === 'UL'), true);
  assert.equal(nodes.some((n) => n.tagName === 'OL'), true);

  const editor = doc.createElement('div');
  editor.ownerDocument = doc;
  deserializeMarkupToEditor(editor, markup);
  assert.equal(editor.children.length, nodes.length);
  assert.equal(serializeEditorToMarkup(editor), markup);

  // Triple-delimiter bold+italic round-trips through the token format.
  deserializeMarkupToEditor(editor, '***Gras italique***\n~~Barré~~');
  assert.equal(serializeEditorToMarkup(editor), '***Gras italique***\n~~Barré~~');

  // Blank lines preserve paragraph spacing.
  deserializeMarkupToEditor(editor, 'Ligne 1\n\nLigne 2');
  assert.equal(serializeEditorToMarkup(editor), 'Ligne 1\n\nLigne 2');

  // Markup stays inert text when rendered into the editor (no HTML parsing).
  deserializeMarkupToEditor(editor, '<img src=x onerror=alert(1)> **ok**');
  const escaped = serializeEditorToMarkup(editor);
  assert.match(escaped, /<img src=x onerror=alert\(1\)>/);
  assert.equal(editor.children.some((n) => n.tagName === 'IMG'), false);

  // Empty markup clears the editor cleanly.
  deserializeMarkupToEditor(editor, '');
  assert.equal(editor.children.length, 0);
  assert.equal(serializeEditorToMarkup(editor), '');

  // Emoji insertion falls back to appending a text node when there is no selection.
  const insertHost = doc.createElement('div');
  insertHost.ownerDocument = doc;
  insertIntoEditor(insertHost, '💊');
  assert.equal(insertHost.textContent, '💊');
});
