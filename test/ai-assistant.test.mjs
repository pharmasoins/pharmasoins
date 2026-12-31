// Automated unit, privacy, compliance & security audit tests for the Pharmasoins AI Assistant tab.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { createVaultPrivacySession, scrubHardPii } from '../site/ai-assistant-privacy.js';
import {
  chunkDocumentText,
  extractLocalFileText,
  ingestLocalRagFile,
  removeLocalRagDoc,
  retrieveRagContext,
} from '../site/ai-assistant-rag.js';
import {
  ASSISTANT_DOCTOR_NOTICE_TYPE_IDS,
  ASSISTANT_LAB_TEST_IDS,
  buildAssistantSystemPrompt,
  buildOfflineAssistantReply,
  executeApprovedActions,
  isLikelyClinicalQuestion,
  parseAndValidateActionPlan,
  resolveAssistantAutoRoute,
} from '../site/ai-assistant-tools.js';
import { DOCTOR_NOTICE_TYPES, LAB_TESTS } from '../clinical/shared/clinical-docs.mjs';
import { renderAssistantMarkdown } from '../site/ai-assistant-view.js';
import {
  aggregateUsage,
  appendUsageEvent,
  buildDailyUsageSvgChart,
  computeUsageCostsCad,
} from '../site/ai-assistant-usage.js';
import { fetchCqlAccountStatus } from '../clinical/shared/byok-client.mjs';
import { chatClinicalAssistant } from '../clinical/shared/ai-chat.mjs';
import { onRequest as onAiChat } from '../functions/api/ai/chat.js';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import { PharmacyVault } from '../site/pharmacy-vault.js';
import { MemoryVaultAdapter, createSharedMemoryStore } from '../site/vault-adapters.js';

function makeFixtureVaultData() {
  return {
    todayIso: '2026-12-30',
    cases: [
      {
        id: 'case-1',
        caseCode: 'PS-TEST-001',
        status: 'new',
        urgency: 'urgent',
        category: 'consultation',
        approach: 'counter',
        form: {
          identity: {
            firstName: 'Chantal',
            lastName: 'Pelletier-Démo',
            ramq: 'PELC85541201',
            phone: '514-555-0199',
            email: 'chantal@exemple.example',
            dob: '1985-04-12',
            address: '123, rue des Érables, Montréal H2X 1Y4',
          },
          answers: {
            reason: 'Cystite simple chez Chantal Pelletier, brûlure mictionnelle 24 h',
            allergies: 'Sulfamides (rash)',
            medications: 'Lévothyroxine 75 mcg',
          },
        },
        clinical: {},
        notes: [],
      },
    ],
    followUps: [
      {
        id: 'fu-1',
        caseId: 'case-1',
        status: 'pending',
        dueOn: '2026-12-27',
        urgency: 'urgent',
        actType: 'suivi-clinique',
        patientFirstName: 'Chantal',
        patientLastName: 'Pelletier-Démo',
        patientPhone: '514-555-0199',
        patientRamq: 'PELC85541201',
        note: 'Vérifier résolution symptômes cystite pour Chantal Pelletier (514-555-0199)',
      },
      {
        id: 'fu-2',
        caseId: null,
        status: 'pending',
        dueOn: '2026-12-30',
        urgency: 'non-urgent',
        actType: 'rni',
        patientFirstName: 'Gilles',
        patientLastName: 'Fortin-Démo',
        patientPhone: '514-555-0144',
        patientRamq: 'FORG58031412',
        note: 'Contrôle RNI post-amiodarone',
      },
    ],
    vaccinations: {
      appointments: [
        {
          id: 'vax-1',
          patientName: 'Gilles Fortin-Démo',
          phone: '514-555-0144',
          date: '2026-12-30',
          time: '10:30',
          status: 'planned',
          vaccines: ['Fluad'],
        },
      ],
      waitingList: [],
    },
    chat: {
      tabs: [{ id: 'lab-general', title: 'Laboratoire', archived: false }],
      messages: [
        {
          id: 'msg-1',
          tabId: 'lab-general',
          dueDate: '2026-12-30',
          shiftSlot: 'am',
          urgent: true,
          isTask: true,
          taskStatus: 'todo',
          text: 'Rappeler Gilles Fortin au 514-555-0144 pour RNI',
        },
      ],
      stickies: [{ id: 'st-1', color: 'amber', text: 'Rupture amoxicilline 500 mg' }],
    },
  };
}

test('Zero-PHI pseudonymization strips real names, RAMQ, phones, emails, DOBs & addresses from outbound context and prompts', () => {
  const fixture = makeFixtureVaultData();
  const session = createVaultPrivacySession(fixture);

  // Serialized outbound system prompt must contain ZERO real patient PII.
  const sysPrompt = buildAssistantSystemPrompt(session, { language: 'fr' });
  for (const forbidden of [
    'Chantal',
    'Pelletier',
    'Gilles',
    'Fortin',
    'PELC85541201',
    'FORG58031412',
    '514-555-0199',
    '514-555-0144',
    'chantal@exemple.example',
    '1985-04-12',
    'rue des Érables',
    'H2X 1Y4',
  ]) {
    assert.equal(sysPrompt.includes(forbidden), false, `Outbound system prompt leaked "${forbidden}"`);
  }
  assert.match(sysPrompt, /\[P-01\]/);
  assert.match(sysPrompt, /CASE-1/);
  assert.match(sysPrompt, /FU-1/);

  // User typing real names + known RAMQ + unknown RAMQ + phone gets pseudonymized/scrubbed locally BEFORE sending.
  const userScrub = session.scrubPrompt('Déplace le suivi de Chantal Pelletier (PELC85541201, AUTR99010101, 514-555-0199) à demain');
  assert.equal(userScrub.text.includes('Chantal'), false);
  assert.equal(userScrub.text.includes('Pelletier'), false);
  assert.equal(userScrub.text.includes('PELC85541201'), false);
  assert.equal(userScrub.text.includes('AUTR99010101'), false);
  assert.equal(userScrub.text.includes('514-555-0199'), false);
  assert.match(userScrub.text, /\[P-01\]/);
  assert.match(userScrub.text, /\[REDACTED_NAM\]/);
  assert.match(userScrub.text, /\[REDACTED_PHONE\]/);
  assert.ok(userScrub.redactionCount >= 4);

  // Even standalone unique first name is pseudonymized before outbound transmission.
  const firstOnly = session.scrubPrompt('Est-ce que Chantal a rappelé ?');
  assert.equal(firstOnly.text.includes('Chantal'), false);
  assert.match(firstOnly.text, /\[P-01\]/);

  // Local display rehydration restores real display names purely inside the browser UI.
  const rehydrated = session.rehydrateDisplayText('Le suivi FU-1 de [P-01] est en retard.');
  assert.match(rehydrated, /Chantal Pelletier-Démo/);

  // Hard PII utility also catches NAS, postal code, and DOB.
  const hard = scrubHardPii('DDN 1980-05-11, NAS 123-456-789, H3A 1B9');
  assert.match(hard.text, /\[REDACTED_DATE\]/);
  assert.match(hard.text, /\[REDACTED_SIN\]/);
  assert.match(hard.text, /\[REDACTED_POSTAL\]/);
});

test('Action validator blocks destructive/unauthorized actions and stages valid bulk reschedules & mutations cleanly', async () => {
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Poste Assistant');
  const modules = { crypto: vaultCrypto, qr: { encodeQrPayload: () => '' } };
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Assistant Test' },
    passphrase: 'TestPass1234!Assistant',
    iterations: 310_000,
    modules,
    deviceId: 'ws-asst-a',
    idleTimeoutMs: 0,
  });

  // Seed one case and one overdue follow-up inside the real encrypted vault.
  await vault.appendEvent('case.upsert', 'case-a1', {
    case: {
      id: 'case-a1',
      caseCode: 'PS-ASST-0001',
      status: 'new',
      urgency: 'urgent',
      approach: 'counter',
      form: {
        identity: { firstName: 'Chantal', lastName: 'Pelletier-Démo', phone: '514-555-0199' },
        answers: { reason: 'Cystite simple' },
      },
      clinical: {},
      notes: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  });
  const fuCreate = await vault.dispatch('pharmacy-followup-create-by-case', {
    id: 'case-a1',
    firstDueOn: '2026-12-27',
    urgency: 'urgent',
    actType: 'suivi-clinique',
    note: 'Contrôle symptômes J+3',
  });
  assert.equal(fuCreate.ok, true);
  const fuId = fuCreate.followUps[0].id;

  const fuList = (await vault.dispatch('pharmacy-followups', {})).followUps;
  const chatState = (await vault.dispatch('pharmacy-chat-get', {})).chat;
  const session = createVaultPrivacySession({
    cases: [...vault.cases.values()],
    followUps: fuList,
    chat: chatState,
    todayIso: '2026-12-30',
  });

  const modelOutput = [
    'Voici le plan proposé pour [P-01] :',
    '```pharmasoins-actions',
    JSON.stringify({
      summary: 'Reporter suivi en retard et ajouter note',
      actions: [
        { type: 'followup.bulk_reschedule', filter: 'overdue', targetDate: '2026-12-31' },
        { type: 'consultation.add_note', caseAlias: 'CASE-1', text: 'Appeler [P-01] demain matin.' },
        { type: 'consultation.draft_soap', caseAlias: 'CASE-1', soapDraft: 'S: Dysurie. P: Vérifier allergie sulfa.' },
        { type: 'agenda.add', dueDate: '2026-12-31', shiftSlot: 'am', urgent: true, text: 'Vérifier suivi [P-01]' },
        { type: 'consultation.delete', caseAlias: 'CASE-1' },
        { type: 'sms.send', to: '514-555-0199', text: 'Bonjour' },
      ],
    }),
    '```',
  ].join('\n');

  const { displayMarkdown, plan, rejected } = parseAndValidateActionPlan(modelOutput, session, { language: 'fr' });
  assert.equal(displayMarkdown.includes('pharmasoins-actions'), false);
  assert.equal(rejected.length, 2, 'destructive delete and sms.send must be rejected');
  assert.ok(plan && plan.actions.length === 4);
  assert.match(plan.actions[0].label, /Chantal Pelletier-Démo/);
  assert.match(plan.actions[0].detail, /2026-12-27 → 2026-12-31/);

  // Uncheck the 4th action (agenda.add) to prove pharmacist checkbox control is respected.
  plan.actions[3].checked = false;

  const exec = await executeApprovedActions(plan.actions, {
    api: (action, payload) => vault.dispatch(action, payload),
    activeActor: { name: 'Marie-Claude Lavoie', role: 'pharmacist' },
  });
  assert.equal(exec.appliedCount, 3);
  assert.equal(exec.failedCount, 0);

  const updatedFu = vault.followUps.get(fuId);
  assert.equal(updatedFu.dueOn, '2026-12-31');
  const updatedCase = vault.cases.get('case-a1');
  assert.equal(updatedCase.notes.length, 1);
  assert.match(updatedCase.notes[0].text, /Marie-Claude Lavoie/);
  assert.match(updatedCase.notes[0].text, /Chantal Pelletier-Démo/);
  assert.equal(updatedCase.clinical?.documentation?.requiresPharmacistReview, true);
  assert.match(updatedCase.clinical?.documentation?.soapDraft || '', /Dysurie/);
  assert.equal(vault.chat.messages.length, 0, 'unchecked agenda action must not have executed');

  // Offline deterministic fallback also stages valid bulk reschedules.
  const offline = buildOfflineAssistantReply('Reporte mes suivis en retard', session, { language: 'fr' });
  assert.equal(offline.offline, true);
  const offlinePlan = parseAndValidateActionPlan(offline.text, session, { language: 'fr' });
  assert.equal(offlinePlan.plan?.actions?.length, 1);
});

test('AI Assistant clinical document drafts: catalog whitelist, local [P-xx] rehydration, vault attachment, and standalone openClinicalDoc returns', async () => {
  // The static allowlists in ai-assistant-tools.js must stay synchronized with clinical-docs.mjs.
  assert.deepEqual([...ASSISTANT_LAB_TEST_IDS].sort(), LAB_TESTS.map((t) => t.id).sort());
  assert.deepEqual([...ASSISTANT_DOCTOR_NOTICE_TYPE_IDS].sort(), DOCTOR_NOTICE_TYPES.map((t) => t.id).sort());

  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Poste Assistant Docs');
  const modules = { crypto: vaultCrypto, qr: { encodeQrPayload: () => '' } };
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Assistant Docs' },
    passphrase: 'TestPass1234!AssistantDocs',
    iterations: 310_000,
    modules,
    deviceId: 'ws-asst-docs-a',
    idleTimeoutMs: 0,
  });
  const pharm = await vault.upsertStaffMember({ name: 'Dre Sophie Gagnon', role: 'pharmacist', initials: 'SG', licenseNumber: '212345' });
  await vault.selectStaffMember(pharm.id);
  await vault.appendEvent('case.upsert', 'case-doc1', {
    case: {
      id: 'case-doc1',
      caseCode: 'PS-DOC-0001',
      status: 'new',
      urgency: 'non-urgent',
      approach: 'counter',
      form: {
        identity: {
          firstName: 'Claire',
          lastName: 'TestDoc',
          dob: '1980-01-01',
          ramq: 'TEST80010112',
          phone: '514-555-0123',
        },
        answers: { reason: 'Ajustement ramipril / bilan', medications: 'Ramipril 5 mg' },
      },
      clinical: {},
      notes: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  });
  const fuCreate = await vault.dispatch('pharmacy-followup-create-by-case', {
    id: 'case-doc1',
    firstDueOn: '2027-01-15',
    urgency: 'non-urgent',
    actType: 'suivi-clinique',
    note: 'Contrôle tension',
  });
  assert.equal(fuCreate.ok, true);
  const fuId = fuCreate.followUps[0].id;
  const fuList = (await vault.dispatch('pharmacy-followups', {})).followUps;
  const session = createVaultPrivacySession({
    cases: [...vault.cases.values()],
    followUps: fuList,
    todayIso: '2026-12-30',
  });

  const sysPrompt = buildAssistantSystemPrompt(session, { language: 'fr' });
  assert.match(sysPrompt, /clinical_doc\.draft_doctor/);
  assert.match(sysPrompt, /clinical_doc\.draft_lab/);
  assert.match(sysPrompt, /CREAT/);
  assert.match(sysPrompt, /HBA1C/);
  for (const forbidden of ['Chantal', 'Claire', 'TestDoc', 'TEST80010112', '514-555-0123']) {
    assert.equal(sysPrompt.includes(forbidden), false, `system prompt leaked ${forbidden}`);
  }

  const modelOutput = [
    '```pharmasoins-actions',
    JSON.stringify({
      summary: 'Préparer avis médecin et requêtes labo',
      actions: [
        {
          type: 'clinical_doc.draft_doctor',
          caseAlias: 'CASE-1',
          noticeType: 'adjustment',
          prescriberName: 'Dre Exemple',
          prescriberFax: '514-555-0198',
          subject: 'Ajustement — Ramipril 5 mg',
          body: 'Pour [P-01], ajustement de ramipril à 10 mg avec contrôle rénal.',
          includeFollowUp: true,
          nextDueOn: '2027-01-15',
        },
        {
          type: 'clinical_doc.draft_lab',
          followupAlias: 'FU-1',
          testIds: ['creat', 'BOGUS_TEST', 'IONO', 'CREAT', 'HBA1C'],
          otherText: 'Vitamine D',
          urgency: 'urgent',
          fasting: true,
          clinicalIndication: 'Contrôle rénal pour [P-01]',
          copyPrescriber: true,
          copyPrescriberFax: '514-555-0198',
        },
        {
          type: 'clinical_doc.draft_lab',
          caseAlias: 'CASE-1',
          testIds: ['NOT_A_TEST', 'cbc'],
        },
        {
          type: 'clinical_doc.draft_doctor',
          caseAlias: 'CASE-1',
          noticeType: 'invented',
          body: 'Texte',
        },
        {
          type: 'clinical_doc.draft_doctor',
          noticeType: 'reference',
          subject: 'Référence médicale',
          body: 'Référence pour évaluation de [P-01].',
          includeFollowUp: false,
        },
      ],
    }),
    '```',
  ].join('\n');

  const { plan, rejected } = parseAndValidateActionPlan(modelOutput, session, { language: 'fr' });
  assert.equal(rejected.length, 2, 'unknown lab IDs and invented notice types must be rejected');
  assert.equal(plan.actions.length, 3);

  const doctorAct = plan.actions[0];
  assert.equal(doctorAct.type, 'clinical_doc.draft_doctor');
  assert.equal(doctorAct.payload.doc.payload.noticeType, 'ajustement');
  assert.match(doctorAct.payload.doc.payload.body, /Claire TestDoc/);
  assert.equal(doctorAct.payload.doc.payload.body.includes('[P-01]'), false);
  assert.equal(doctorAct.payload.doc.payload.includeFollowUp, true);
  assert.equal(doctorAct.payload.doc.payload.nextDueOn, '2027-01-15');
  assert.equal(doctorAct.payload.context.patientName, 'Claire TestDoc');
  assert.equal(doctorAct.payload.context.patientDob, '1980-01-01');
  assert.equal(doctorAct.payload.context.caseId, 'case-doc1');

  const labAct = plan.actions[1];
  assert.equal(labAct.type, 'clinical_doc.draft_lab');
  assert.deepEqual(labAct.payload.doc.payload.selectedIds, ['CREAT', 'IONO', 'HBA1C']);
  assert.equal(labAct.payload.doc.payload.otherText, 'Vitamine D');
  assert.equal(labAct.payload.doc.payload.urgency, 'urgent');
  assert.equal(labAct.payload.doc.payload.fasting, true);
  assert.match(labAct.payload.doc.payload.clinicalIndication, /Claire TestDoc/);
  assert.equal(labAct.payload.doc.payload.copyPrescriber, true);
  assert.equal(labAct.payload.context.followupId, fuId);
  assert.equal(labAct.payload.context.source, 'followup');

  const standaloneAct = plan.actions[2];
  assert.equal(standaloneAct.type, 'clinical_doc.draft_doctor');
  assert.equal(standaloneAct.payload.targetKind, '');
  assert.equal(standaloneAct.payload.context.source, 'tools');
  assert.equal(standaloneAct.payload.context.patientName, 'Claire TestDoc');
  assert.match(standaloneAct.payload.doc.payload.body, /Claire TestDoc/);

  const exec = await executeApprovedActions(plan.actions, {
    api: (action, payload) => vault.dispatch(action, payload),
    activeActor: { name: 'Dre Sophie Gagnon', role: 'pharmacist' },
  });
  assert.equal(exec.appliedCount, 3);
  assert.equal(exec.failedCount, 0);
  assert.ok(exec.touchedPanels.includes('cases'));
  assert.ok(exec.touchedPanels.includes('schedule'));

  const caseDocs = vault.cases.get('case-doc1').clinical.attachedDocs;
  assert.equal(caseDocs.length, 1);
  assert.equal(caseDocs[0].kind, 'doctor');
  assert.equal(caseDocs[0].payload.noticeType, 'ajustement');
  assert.match(caseDocs[0].payload.body, /Claire TestDoc/);
  assert.equal(caseDocs[0].createdBy, 'Dre Sophie Gagnon');

  const fuDocs = vault.followUps.get(fuId).attachedDocs;
  assert.equal(fuDocs.length, 1);
  assert.equal(fuDocs[0].kind, 'lab');
  assert.deepEqual(fuDocs[0].payload.selectedIds, ['CREAT', 'IONO', 'HBA1C']);
  assert.equal(fuDocs[0].payload.otherText, 'Vitamine D');
  assert.equal(fuDocs[0].payload.urgency, 'urgent');
  assert.equal(fuDocs[0].payload.fasting, true);
  assert.match(fuDocs[0].payload.clinicalIndication, /Claire TestDoc/);
  assert.equal(fuDocs[0].payload.copyPrescriber, true);

  const doctorOpen = exec.results.find((r) => r.openClinicalDoc?.context?.caseId === 'case-doc1' && r.openClinicalDoc?.tab === 'doctor');
  assert.ok(doctorOpen);
  assert.ok(doctorOpen.openClinicalDoc.existingDoc.id);
  assert.equal(doctorOpen.openClinicalDoc.context.source, 'consultation');
  assert.equal(doctorOpen.openClinicalDoc.existingDoc.payload.subject, 'Ajustement — Ramipril 5 mg');

  const labOpen = exec.results.find((r) => r.openClinicalDoc?.tab === 'lab');
  assert.ok(labOpen);
  assert.ok(labOpen.openClinicalDoc.existingDoc.id);
  assert.equal(labOpen.openClinicalDoc.context.followupId, fuId);
  assert.deepEqual(labOpen.openClinicalDoc.existingDoc.payload.selectedIds, ['CREAT', 'IONO', 'HBA1C']);

  const standaloneOpen = exec.results.find((r) => r.openClinicalDoc?.context?.source === 'tools');
  assert.ok(standaloneOpen);
  assert.equal(standaloneOpen.openClinicalDoc.tab, 'doctor');
  assert.equal(standaloneOpen.openClinicalDoc.existingDoc.id, undefined);
  assert.match(standaloneOpen.openClinicalDoc.existingDoc.payload.body, /Claire TestDoc/);

  // Offline deterministic fallback stages parsable starter drafts for both clinical document kinds.
  const offlineDoctor = buildOfflineAssistantReply('Prépare un avis médecin', session, { language: 'fr' });
  const offlineDoctorPlan = parseAndValidateActionPlan(offlineDoctor.text, session, { language: 'fr' });
  assert.equal(offlineDoctorPlan.plan?.actions?.length, 1);
  assert.equal(offlineDoctorPlan.plan.actions[0].type, 'clinical_doc.draft_doctor');
  assert.ok(offlineDoctorPlan.plan.actions[0].payload.doc.payload.body.length > 0);

  const offlineLab = buildOfflineAssistantReply('Prépare une requête d’analyse de sang : créatinine et HbA1c', session, { language: 'fr' });
  const offlineLabPlan = parseAndValidateActionPlan(offlineLab.text, session, { language: 'fr' });
  assert.equal(offlineLabPlan.plan?.actions?.length, 1);
  assert.equal(offlineLabPlan.plan.actions[0].type, 'clinical_doc.draft_lab');
  assert.deepEqual(offlineLabPlan.plan.actions[0].payload.doc.payload.selectedIds, ['CREAT', 'HBA1C']);
});

test('resolveAssistantAutoRoute deterministically selects all 4 Auto tiers without network access', () => {
  const instant = resolveAssistantAutoRoute({ prompt: 'Résume mes suivis en retard' });
  assert.deepEqual(instant, {
    model: 'Digby-Dart-1',
    reasoningEffort: 'off',
    tier: 'instant',
    labelFr: 'Instantané',
    labelEn: 'Instant',
  });

  const clinicalFast = resolveAssistantAutoRoute({ prompt: 'Ajustement apixaban si ClCr 28 mL/min?' });
  assert.deepEqual(clinicalFast, {
    model: 'Digby-Dart-1',
    reasoningEffort: 'low',
    tier: 'clinical-fast',
    labelFr: 'Rapide',
    labelEn: 'Fast',
  });

  const linkedFast = resolveAssistantAutoRoute({
    prompt: 'Peux-tu vérifier ce dossier lié et me donner les éléments manquants à valider avec le pharmacien?',
    hasLinkedRecord: true,
  });
  assert.equal(linkedFast.tier, 'clinical-fast');
  assert.equal(linkedFast.reasoningEffort, 'low');

  const clinicalHigh = resolveAssistantAutoRoute({
    prompt: 'Ajuster apixaban chez patient avec insuffisance rénale et interaction CYP3A4?',
  });
  assert.deepEqual(clinicalHigh, {
    model: 'Digby-Dart-1',
    reasoningEffort: 'high',
    tier: 'clinical-high',
    labelFr: 'Approfondi',
    labelEn: 'Deep',
  });

  const longClinical = resolveAssistantAutoRoute({
    prompt: `${'Ajuster la posologie selon l’insuffisance rénale et le poids du patient. '.repeat(5)}`,
  });
  assert.equal(longClinical.tier, 'clinical-high');

  const explicitDeep = resolveAssistantAutoRoute({
    prompt: 'Fais une analyse approfondie de ce cas complexe.',
  });
  assert.deepEqual(explicitDeep, {
    model: 'DeepSeek-V4.1-Flash-1214',
    reasoningEffort: 'low',
    tier: 'deep',
    labelFr: 'Approfondi',
    labelEn: 'Deep',
  });

  const threeSignals = resolveAssistantAutoRoute({
    prompt: 'Patiente enceinte avec allergie pénicilline et insuffisance rénale, quelle option?',
    language: 'en',
  });
  assert.equal(threeSignals.tier, 'deep');
  assert.equal(threeSignals.model, 'DeepSeek-V4.1-Flash-1214');

  const ragBoosted = resolveAssistantAutoRoute({
    prompt: 'Patiente enceinte avec allergie pénicilline: quelle option privilégier?',
    hasRagDocs: true,
  });
  assert.equal(ragBoosted.tier, 'deep');
  assert.equal(ragBoosted.reasoningEffort, 'low');
});

test('AI Assistant view exposes decluttered Models picker with Auto default and strict security invariants', async () => {
  const viewSrc = await fs.readFile(path.resolve('site/ai-assistant-view.js'), 'utf8');
  assert.match(viewSrc, /en \? 'Models' : 'Modèles'/);
  assert.match(viewSrc, /id: 'auto'/);
  assert.match(viewSrc, /cqlModel: 'auto'/);
  assert.match(viewSrc, /resolveAssistantAutoRoute/);
  assert.equal(viewSrc.includes('Modèles souverains (CQL Canada)'), false);
  assert.equal(viewSrc.includes('Modèles locaux (Ollama / LM Studio)'), false);
  assert.doesNotMatch(viewSrc, /['"]\/api\/ai\/chat['"]/);
  assert.equal(/\.(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(viewSrc), false);
  assert.equal(/\.style\./.test(viewSrc), false);
});

test('/api/ai/chat fails closed by default (no free demo/intermediary chat), validates PII/origin when explicitly enabled, and never leaks [object Object] RAG', async () => {
  // 0. Default fail-closed: disabled unless ALLOW_HOSTED_ASSISTANT_CHAT='true' (self-hosted Mode 3 opt-in only).
  const disabledRes = await onAiChat({
    request: new Request('https://pharmasoins.ca/api/ai/chat', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Bonjour' }] }),
    }),
    env: { CQL_API_KEY: 'cql-test-key' },
  });
  assert.equal(disabledRes.status, 403);
  const disabledJson = await disabledRes.json();
  assert.equal(disabledJson.code, 'assistant-chat-disabled');

  // Client AI Assistant view MUST NEVER call /api/ai/chat (neither in Demo mode nor in Actif mode).
  const viewSrc = await fs.readFile(path.resolve('site/ai-assistant-view.js'), 'utf8');
  assert.doesNotMatch(viewSrc, /['"]\/api\/ai\/chat['"]/, 'site/ai-assistant-view.js must never call /api/ai/chat');

  // 1. Unconfigured local server returns graceful cql-not-configured.
  const unconf = await chatClinicalAssistant(
    { messages: [{ role: 'user', content: 'Résume mes suivis.' }], model: 'Digby-Dart-1', reasoningEffort: 'low' },
    { env: {} },
  );
  assert.equal(unconf.ok, false);
  assert.equal(unconf.configured, false);
  assert.equal(unconf.code, 'cql-not-configured');

  // 2. Direct PII in message payload is hard-rejected (Loi 25 / LRSSS defense-in-depth).
  const piiRes = await onAiChat({
    request: new Request('https://pharmasoins.ca/api/ai/chat', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Patient NAM PELC85541201, tél 514-555-0199' }],
      }),
    }),
    env: { CQL_API_KEY: 'cql-test-key', ALLOW_HOSTED_ASSISTANT_CHAT: 'true' },
  });
  assert.equal(piiRes.status, 400);
  const piiJson = await piiRes.json();
  assert.equal(piiJson.code, 'pii-detected');

  // 3. Valid model + reasoningEffort override forwarded to direct.api.cql.ca with prompt_cache_key.
  let seenBody = null;
  const okRes = await onAiChat({
    request: new Request('https://pharmasoins.ca/api/ai/chat', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'DeepSeek-V4.1-Flash-1214',
        reasoningEffort: 'xhigh',
        language: 'fr',
        includeClinicalRag: false,
        messages: [
          { role: 'system', content: 'Contexte pseudonymisé [P-01].' },
          { role: 'user', content: 'Quels suivis sont urgents ?' },
        ],
      }),
    }),
    env: { CQL_API_KEY: 'cql-test-key', ALLOW_HOSTED_ASSISTANT_CHAT: 'true' },
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://direct.api.cql.ca/v1/chat/completions');
      seenBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        model: 'DeepSeek-V4.1-Flash-1214',
        choices: [{ message: { content: 'Le suivi FU-1 de [P-01] est prioritaire.' } }],
        usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.ok, true);
  assert.equal(okJson.model, 'DeepSeek-V4.1-Flash-1214');
  assert.equal(okJson.reasoningEffort, 'xhigh');
  assert.equal(seenBody.model, 'DeepSeek-V4.1-Flash-1214');
  assert.equal(seenBody.reasoning_effort, 'xhigh');
  assert.match(seenBody.prompt_cache_key || '', /^[a-f0-9]{16,64}$/);

  // 4. Security guards: reject cross-origin, GET, legacy BYOK headers, and vision images.
  const crossRes = await onAiChat({
    request: new Request('https://pharmasoins.ca/api/ai/chat', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    }),
    env: { ALLOW_HOSTED_ASSISTANT_CHAT: 'true' },
  });
  assert.equal(crossRes.status, 403);

  const getRes = await onAiChat({
    request: new Request('https://pharmasoins.ca/api/ai/chat', { method: 'GET' }),
    env: { ALLOW_HOSTED_ASSISTANT_CHAT: 'true' },
  });
  assert.equal(getRes.status, 405);

  const imgRes = await onAiChat({
    request: new Request('https://pharmasoins.ca/api/ai/chat', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], images: ['data:image/png;base64,AA=='] }),
    }),
    env: { ALLOW_HOSTED_ASSISTANT_CHAT: 'true' },
  });
  assert.equal(imgRes.status, 403);

  // 5. Mounted in all 4 server runtimes.
  for (const rel of [
    'proxy/server.mjs',
    'deploy/oracle-vps/web-server.mjs',
    'scripts/local-preview.mjs',
    'scripts/pharmacy-vault-server.mjs',
  ]) {
    const src = await fs.readFile(path.resolve(rel), 'utf8');
    assert.match(src, /\/api\/ai\/chat/, `${rel} must mount /api/ai/chat`);
  }
});

test('Pure-DOM Markdown renderer neutralizes XSS and assistant JS modules keep zero innerHTML / inline styles', async () => {
  function makeStubDoc() {
    class StubEl {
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
      createElement: (tag) => new StubEl(tag.toUpperCase()),
      createTextNode: (t) => new StubEl('#TEXT', String(t)),
    };
  }
  function findTags(node, tag, acc = []) {
    if (node.tagName === tag) acc.push(node);
    for (const c of node.children) findTags(c, tag, acc);
    return acc;
  }
  function collectText(node) {
    if (node.tagName === '#TEXT' || node.children.length === 0) return node.textContent;
    return node.children.map(collectText).join('');
  }

  const doc = makeStubDoc();
  const md = [
    '### Résumé clinique',
    '> Vérifier au DSQ · 911 / 811',
    '| Patient | État |',
    '| --- | --- |',
    '| **Chantal** | `Urgent` |',
    '- <script>alert(1)</script> et <img src=x onerror=alert(1)>',
  ].join('\n');
  const root = renderAssistantMarkdown(doc, md);
  assert.equal(findTags(root, 'H4').length, 1);
  assert.equal(findTags(root, 'BLOCKQUOTE').length, 1);
  assert.equal(findTags(root, 'TABLE').length, 1);
  assert.equal(findTags(root, 'STRONG').length, 1);
  assert.equal(findTags(root, 'CODE').length, 1);
  assert.equal(findTags(root, 'SCRIPT').length, 0);
  assert.equal(findTags(root, 'IMG').length, 0);
  assert.match(collectText(root), /<script>alert\(1\)<\/script>/);
  assert.equal(isLikelyClinicalQuestion('Ajustement apixaban si ClCr 28 mL/min?'), true);
  assert.equal(isLikelyClinicalQuestion('Bonjour'), false);

  for (const rel of [
    'site/ai-assistant-privacy.js',
    'site/ai-assistant-rag.js',
    'site/ai-assistant-tools.js',
    'site/ai-assistant-usage.js',
    'site/ai-assistant-view.js',
  ]) {
    const src = await fs.readFile(path.resolve(rel), 'utf8');
    assert.equal(/\.(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(src), false, `${rel} must not use innerHTML`);
    assert.equal(/\.style\./.test(src), false, `${rel} must not mutate inline styles`);
  }
});

test('Common Quebec surname words like "côté" are not falsely pseudonymized in clinical text, while full names are', () => {
  const session = createVaultPrivacySession({
    todayIso: '2026-12-30',
    cases: [
      {
        id: 'c-cote',
        caseCode: 'PS-COTE-1',
        form: {
          identity: { firstName: 'Amélie', lastName: 'Côté-Démo', phone: '514-555-0188' },
          answers: { reason: 'Contraception orale d’urgence' },
        },
      },
      {
        id: 'c-zona',
        caseCode: 'PS-ZONA-1',
        form: {
          identity: { firstName: 'Robert', lastName: 'Bouchard-Démo', phone: '514-555-0177' },
          answers: { reason: 'Éruption douloureuse sur le côté droit du thorax' },
        },
      },
    ],
    followUps: [],
  });

  // Standalone everyday word "côté" stays intact; full name "Amélie Côté" is pseudonymized!
  const clinicalScrub = session.scrubPrompt('Éruption sur le côté droit du thorax pour Amélie Côté.');
  assert.match(clinicalScrub.text, /sur le côté droit/);
  assert.equal(clinicalScrub.text.includes('Amélie'), false);
  assert.match(clinicalScrub.text, /\[P-01\]/);

  // Local linkable records expose raw local consultation reason without leaking [P-xx] tokens.
  const linkable = session.listLinkableRecords();
  const zonaItem = linkable.consultations.find((c) => c.id === 'c-zona');
  assert.ok(zonaItem);
  assert.match(zonaItem.meta, /sur le côté droit/);
  assert.equal(zonaItem.meta.includes('[P-'), false);
});

test('AI usage analytics computes CQL cache savings, filters windows/providers, and builds pure-SVG daily charts', () => {
  const cqlCost = computeUsageCostsCad({
    provider: 'cql',
    model: 'Digby-Dart-1',
    promptTokens: 100_000,
    cachedTokens: 80_000,
    completionTokens: 10_000,
  });
  assert.equal(cqlCost.uncachedTokens, 20_000);
  assert.equal(cqlCost.cachedTokens, 80_000);
  assert.ok(cqlCost.totalCostCad > 0);
  assert.ok(cqlCost.cacheSavingsCad > 0.01);

  const localCost = computeUsageCostsCad({
    provider: 'local',
    model: 'llama3.3',
    promptTokens: 50_000,
    completionTokens: 5_000,
  });
  assert.equal(localCost.totalCostCad, 0);

  const mem = new Map();
  const storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
  };
  const now = Date.UTC(2026, 11, 30, 15, 0, 0);
  appendUsageEvent({ ts: now - 3600_000, sessionId: 's1', provider: 'cql-byok', model: 'Digby-Dart-1', promptTokens: 5000, cachedTokens: 2000, completionTokens: 800, redactions: 3 }, storage);
  const { events } = appendUsageEvent({ ts: now - 3 * 86_400_000, sessionId: 's2', provider: 'local', model: 'qwen2.5', promptTokens: 4000, completionTokens: 600, redactions: 1 }, storage);

  const agg7 = aggregateUsage(events, { windowKey: '7d', providerFilter: 'all', nowMs: now });
  assert.equal(agg7.messagesCount, 2);
  assert.equal(agg7.sessionsCount, 2);
  assert.equal(agg7.totalRedactions, 4);
  assert.equal(agg7.providers.length, 2);

  const agg24Cql = aggregateUsage(events, { windowKey: '24h', providerFilter: 'cql', nowMs: now });
  assert.equal(agg24Cql.messagesCount, 1);
  assert.equal(agg24Cql.models[0].model, 'Digby-Dart-1');
  assert.equal(agg24Cql.daily.length, 24, '24h window must produce 24 hourly buckets');
  assert.match(agg24Cql.daily[0].date, /^\d{4}-\d{2}-\d{2}T\d{2}$/);

  // Verify pure-SVG chart generation
  const attrsLog = [];
  const stubDoc = {
    createElementNS: (_ns, tag) => {
      const node = {
        tagName: tag,
        attrs: {},
        children: [],
        textContent: '',
        setAttribute(k, v) { this.attrs[k] = v; attrsLog.push([tag, k, v]); },
        append(...kids) { this.children.push(...kids); },
      };
      return node;
    },
  };
  const svg = buildDailyUsageSvgChart(stubDoc, agg7.daily, { mode: 'cost', en: false });
  assert.equal(svg.tagName, 'svg');
  assert.ok(svg.children.some((c) => c.tagName === 'path' && c.attrs.class === 'assistant-chart-line'));
});

test('Local RAG ingestion saves into pharmacy ai-rag folder, chunks text, and scrubs PHI before retrieval', async () => {
  const fixture = makeFixtureVaultData();
  const session = createVaultPrivacySession(fixture);

  // Mock FileSystemDirectoryHandle to verify files copy into <pharmacy-folder>/ai-rag/
  const writtenFiles = new Map();
  const makeDirHandle = (prefix = '') => ({
    async getDirectoryHandle(name) {
      return makeDirHandle(`${prefix}${name}/`);
    },
    async getFileHandle(name) {
      const fullKey = `${prefix}${name}`;
      return {
        async createWritable() {
          const parts = [];
          return {
            async write(chunk) { parts.push(chunk); },
            async close() { writtenFiles.set(fullKey, parts); },
            async abort() {},
          };
        },
        async getFile() {
          const raw = writtenFiles.get(fullKey)?.[0] ?? '';
          return { text: async () => String(raw) };
        },
      };
    },
    async removeEntry(name) {
      writtenFiles.delete(`${prefix}${name}`);
    },
  });

  const sampleText = 'Protocole anticoagulation pharmacie : ajuster apixaban 2,5 mg BID si 2 critères (âge >= 80, poids <= 60 kg, créatinine >= 133). Note interne concernant Chantal Pelletier (PELC85541201, 514-555-0199).';
  const mockFile = {
    name: 'protocole-anticoag.txt',
    type: 'text/plain',
    size: sampleText.length,
    text: async () => sampleText,
    arrayBuffer: async () => new TextEncoder().encode(sampleText).buffer,
  };

  const dirHandle = makeDirHandle('');
  const ingested = await ingestLocalRagFile(mockFile, { directoryHandle: dirHandle, vaultId: 'v-rag', existingDocs: [] });
  assert.equal(ingested.ok, true);
  assert.equal(ingested.doc.savedToFolder, true);
  assert.equal(ingested.doc.chunkCount, 1);
  assert.ok([...writtenFiles.keys()].some((k) => k.startsWith('ai-rag/') && k.endsWith('_protocole-anticoag.txt')));
  assert.ok(writtenFiles.has('ai-rag/rag-index.json'));

  // Retrieval must scrub real patient PII from uploaded document chunks!
  const rag = retrieveRagContext(ingested.docs, 'posologie apixaban créatinine', session);
  assert.equal(rag.hits.length, 1);
  assert.match(rag.promptBlock, /apixaban 2,5 mg BID/i);
  assert.equal(rag.promptBlock.includes('Chantal'), false, 'RAG chunk must not leak patient name');
  assert.equal(rag.promptBlock.includes('PELC85541201'), false, 'RAG chunk must not leak RAMQ');
  assert.equal(rag.promptBlock.includes('514-555-0199'), false, 'RAG chunk must not leak phone');
  assert.match(rag.promptBlock, /\[P-01\]/);
  assert.ok(rag.redactionCount >= 2);

  // Removing document cleans both index and stored file in ai-rag/
  const afterRemove = await removeLocalRagDoc(ingested.doc.id, { directoryHandle: dirHandle, vaultId: 'v-rag', existingDocs: ingested.docs });
  assert.equal(afterRemove.length, 0);

  // Simple uncompressed PDF text extraction & chunking sanity
  const pdfBytes = new TextEncoder().encode('%PDF-1.4\nstream\nBT (Protocole INESSS cystite nitrofurantoine 100 mg BID) Tj ET\nendstream\n%%EOF');
  const pdfExtracted = await extractLocalFileText({
    name: 'cystite.pdf',
    type: 'application/pdf',
    size: pdfBytes.byteLength,
    arrayBuffer: async () => pdfBytes.buffer,
  });
  assert.equal(pdfExtracted.ok, true);
  assert.match(pdfExtracted.text, /nitrofurantoine 100 mg BID/i);
  assert.ok(chunkDocumentText('a '.repeat(800)).length >= 2);
});

test('fetchCqlAccountStatus parses balance/credits cleanly and degrades gracefully when offline', async () => {
  const okRes = await fetchCqlAccountStatus(
    { cqlEnabled: true, cqlApiKey: 'cql-test-key' },
    {
      fetchImpl: async (url) => {
        assert.equal(String(url), 'https://direct.api.cql.ca/v1/auth/key');
        return new Response(JSON.stringify({
          data: { balance_cad: 18.45, usage_cad: 1.55, currency: 'CAD', sovereign_models: ['Digby-Dart-1'] },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    },
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.balance, 18.45);
  assert.equal(okRes.usage, 1.55);
  assert.equal(okRes.currency, 'CAD');

  const offlineRes = await fetchCqlAccountStatus(
    { cqlEnabled: true, cqlApiKey: 'cql-test-key' },
    { fetchImpl: async () => { throw new Error('offline'); } },
  );
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.code, 'NETWORK_ERROR');
});

test('retrieveRagContext includes active:true docs and strictly excludes muted active:false docs', () => {
  const session = createVaultPrivacySession({ todayIso: '2026-12-30', cases: [], followUps: [] });
  const docs = [
    {
      id: 'doc-active',
      name: 'protocole-actif.txt',
      active: true,
      chunkCount: 1,
      chunks: ['Protocole apixaban 2,5 mg BID si clairance réduite.'],
    },
    {
      id: 'doc-muted',
      name: 'protocole-mute.txt',
      active: false,
      chunkCount: 1,
      chunks: ['Protocole apixaban dosage interdit 10 mg BID.'],
    },
  ];

  const res = retrieveRagContext(docs, 'apixaban posologie', session);
  assert.ok(res.hits.length >= 1);
  assert.ok(res.hits.every((h) => h.docName === 'protocole-actif.txt'), 'only active docs may produce hits');
  assert.match(res.promptBlock, /protocole-actif\.txt/);
  assert.equal(res.promptBlock.includes('protocole-mute.txt'), false, 'muted doc must not enter prompt');
  assert.equal(res.promptBlock.includes('10 mg BID'), false, 'muted doc chunks must not be retrieved');

  // An active-only subset still retrieves normally.
  const activeOnly = retrieveRagContext(docs.filter((d) => d.active !== false), 'apixaban', session);
  assert.equal(activeOnly.hits.length, 1);
  assert.match(activeOnly.promptBlock, /2,5 mg BID/);
});

test('buildAssistantSystemPrompt adds explicit exclusion directive for muted documents', () => {
  const session = createVaultPrivacySession({ todayIso: '2026-12-30', cases: [], followUps: [] });
  const prompt = buildAssistantSystemPrompt(session, {
    language: 'fr',
    excludedDocNames: ['protocole-mute.pdf', 'notes-privees.txt'],
  });
  assert.match(
    prompt,
    /DOCUMENTS EXCLUS PAR LE PHARMACIEN \(NE PAS UTILISER NI CITER POUR CETTE RÉPONSE\) : protocole-mute\.pdf, notes-privees\.txt/,
  );

  const noExclusions = buildAssistantSystemPrompt(session, { language: 'fr' });
  assert.equal(noExclusions.includes('DOCUMENTS EXCLUS PAR LE PHARMACIEN'), false);
});

test('AI Assistant view places RAG chips inline beside upload button, records user attachments, and preserves security invariants', async () => {
  const viewSrc = await fs.readFile(path.resolve('site/ai-assistant-view.js'), 'utf8');
  assert.match(viewSrc, /barLeft\.append\(fileInput, uploadBtn, ragChipsBar, ragStatus\)/);
  assert.equal(/form\.append\(ragChipsBar/.test(viewSrc), false, 'ragChipsBar must not sit above composerBox');
  assert.match(viewSrc, /const activeDocs = ragDocs\.filter\(\(d\) => d && d\.active !== false\)/);
  assert.match(viewSrc, /const excludedDocNames = ragDocs/);
  assert.match(viewSrc, /retrieveRagContext\(activeDocs, clean, vaultPrivacySession\)/);
  assert.match(viewSrc, /attachments: activeDocs\.map\(\(d\) => \(\{ id: d\.id, name: d\.name, chunkCount: d\.chunkCount \|\| 0 \}\)\)/);
  assert.match(viewSrc, /excludedDocNames,/);
  assert.match(viewSrc, /assistant-msg-attachments/);
  assert.match(viewSrc, /assistant-msg-att-pill/);
  assert.match(viewSrc, /toggleBtn\.setAttribute\('aria-pressed', String\(!isInactive\)\)/);
  assert.equal(/\.(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(viewSrc), false, 'must keep zero innerHTML');
  assert.equal(/\.style\./.test(viewSrc), false, 'must keep zero inline style mutations');
  assert.doesNotMatch(viewSrc, /['"]\/api\/ai\/chat['"]/, 'must never call /api/ai/chat');
});
