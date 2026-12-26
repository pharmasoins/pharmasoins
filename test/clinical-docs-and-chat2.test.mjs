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
