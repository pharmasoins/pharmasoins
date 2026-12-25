import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CM_PER_IN,
  KG_PER_LB,
  buildLocalPharmacyCopy,
  buildPharmacistNoteCopy,
  buildZeroPiiAiBrief,
  calculateBmi,
  calculateBsaMosteller,
  calculateCorrectedCalciumSi,
  calculateCorrectedSodium,
  calculateEgfrCkdEpi2021,
  calculateEstimatedAvgGlucose,
  calculateFib4,
  calculateIdealAndAdjustedWeight,
  calculateMap,
  calculateNonHdl,
  ckdStageFromEgfr,
  computeDashboardMetrics,
  formatHeightDual,
  formatSmartDateInput,
  formatWeightDual,
  formatZeroPiiAiBriefText,
  inferRelevantCalculators,
  isValidIsoDate,
  parseHeightInput,
  parseWeightInput,
  projectDashboardCaseJsonLd,
} from '../clinical/shared/clinical-metrics.mjs';
import { assertZeroPiiPayload, createPharmacyMcpServer } from '../scripts/pharmacy-mcp.mjs';

test('calculateBmi computes categories accurately and refuses out-of-range inputs', () => {
  assert.deepEqual(
    calculateBmi({ weightKg: 48, heightCm: 170 }),
    { value: 16.6, unit: 'kg/m2', category: 'underweight', missing: [], details: { weightKg: 48, heightCm: 170 } },
  );
  assert.equal(calculateBmi({ weightKg: 70, heightCm: 175 }).value, 22.9);
  assert.equal(calculateBmi({ weightKg: 70, heightCm: 175 }).category, 'normal');
  assert.equal(calculateBmi({ weightKg: 82, heightCm: 172 }).category, 'overweight');
  assert.equal(calculateBmi({ weightKg: 105, heightCm: 170 }).category, 'obese');

  const refused = calculateBmi({ weightKg: 0, heightCm: 290 });
  assert.equal(refused.value, null);
  assert.equal(refused.category, null);
  assert.deepEqual(refused.missing, ['weight-invalid', 'height-invalid']);
});

test('calculateEgfrCkdEpi2021 implements race-free Inker 2021 and enforces units and dates', () => {
  // Female, age 55, creatinine 80 umol/L -> Scr = 80/88.4 = 0.904977 > 0.7 -> 142 * (Scr/0.7)^-1.200 * 0.9938^55 * 1.012 = 75
  const female = calculateEgfrCkdEpi2021({
    age: 55, sex: 'female', creatinineUmol: 80, creatinineUnit: 'µmol/L', collectedOn: '2026-11-28',
  });
  assert.deepEqual(female.missing, []);
  assert.equal(female.formula, 'ckd-epi-2021');
  assert.equal(female.value, 75);

  // Male, age 40, creatinine 75 umol/L -> Scr = 0.8484 <= 0.9 -> 142 * (Scr/0.9)^-0.302 * 0.9938^40
  const male = calculateEgfrCkdEpi2021({
    age: 40, sex: 'male', creatinineUmol: 75, creatinineUnit: 'umol/L', collectedOn: '2026-11-28',
  });
  assert.deepEqual(male.missing, []);
  assert.equal(male.value, 113);

  const wrongUnit = calculateEgfrCkdEpi2021({
    age: 55, sex: 'female', creatinineUmol: 1.0, creatinineUnit: 'mg/dL', collectedOn: '2026-11-28',
  });
  assert.equal(wrongUnit.value, null);
  assert.ok(wrongUnit.missing.includes('creatinine-unit-unsupported'));

  const undated = calculateEgfrCkdEpi2021({
    age: 55, sex: 'female', creatinineUmol: 80, creatinineUnit: 'umol/L',
  });
  assert.equal(undated.value, null);
  assert.ok(undated.missing.includes('creatinine-date-required'));

  const minor = calculateEgfrCkdEpi2021({
    age: 16, sex: 'male', creatinineUmol: 70, creatinineUnit: 'umol/L', collectedOn: '2026-11-28',
  });
  assert.equal(minor.value, null);
  assert.ok(minor.missing.includes('age-invalid'));
});

test('computeDashboardMetrics blends tech biometrics override with vitals and labs', () => {
  const form = {
    intent: 'chronic-followup',
    identity: {
      firstName: 'Marie-Chantal',
      lastName: 'Bouchard-Lavoie',
      fullName: 'Marie-Chantal Bouchard-Lavoie',
      dateOfBirth: '1970-06-15',
      sex: 'female',
      weightKg: 80,
      heightCm: 165,
    },
    answers: { reason: 'Suivi', smoking: 'yes' },
  };
  const clinical = {
    techBiometrics: { weightKg: 72 },
    vitals: [{ kind: 'blood-pressure', sbp: 142, dbp: 88, measuredOn: '2026-11-30' }],
    labs: [
      { analyte: 'Créatinine', value: 80, unit: 'µmol/L', collectedOn: '2026-11-29' },
      { analyte: 'dfge', value: 74, unit: 'mL/min/1.73m2', collectedOn: '2026-11-29' },
      { analyte: 'Chol', value: 6.2, unit: 'mmol/L', collectedOn: '2026-11-29' },
      { analyte: 'HDL', value: 1.1, unit: 'mmol/L', collectedOn: '2026-11-29' },
    ],
    evaluation: { treatedHta: true, frsModelAcknowledged: true },
  };
  const metrics = computeDashboardMetrics({
    form,
    clinical,
    now: new Date('2026-12-01T12:00:00Z'),
  });
  assert.equal(metrics.age, 56);
  assert.equal(metrics.weightKg, 72);
  assert.equal(metrics.heightCm, 165);
  assert.equal(metrics.bmi.value, 26.4);
  assert.equal(metrics.bmi.category, 'overweight');
  assert.ok(metrics.clcr.value > 0);
  assert.equal(metrics.dfge.value, 74);
  assert.equal(metrics.egfrCkdEpi.value, 75);
  assert.ok(metrics.frs.score > 0);
  assert.ok(['low', 'intermediate', 'high'].includes(metrics.frs.category));
});

test('Zero-PII AI brief & DKG v10 JSON-LD strip planted PII everywhere while local pharmacy copy retains full PHI', () => {
  const planted = {
    firstName: 'Marie-Chantal',
    lastName: 'Bouchard-Lavoie',
    ramq: 'BOUM85041200',
    phone: '514-555-0199',
    email: 'marie@example.invalid',
    address: '123 Rue Principale',
    postalCode: 'H2X 1A1',
    dateOfBirth: '1985-04-12',
  };
  const form = {
    intent: 'chronic-followup',
    identity: {
      ...planted,
      fullName: `${planted.firstName} ${planted.lastName}`,
      sex: 'female',
      heightCm: 165,
      weightKg: 70,
      allergies: `Pénicilline — contacter ${planted.firstName} ${planted.lastName} au ${planted.phone}`,
      pregnant: 'no',
      breastfeeding: 'no',
    },
    answers: {
      reason: `Renouvellement pour ${planted.firstName} (${planted.ramq}) habitant ${planted.address} ${planted.postalCode}, courriel ${planted.email}, tél ${planted.phone}.`,
      smoking: 'no',
      alcohol: 'no',
      otherPharmacy: 'yes',
      otherPharmacyDetails: 'Pharmacie voisine (tél 514-555-0188)',
    },
  };
  const clinical = {
    vitals: [{ kind: 'blood-pressure', sbp: 124, dbp: 78, measuredOn: '2026-12-01' }],
    labs: [{ analyte: 'creatinine', value: 70, unit: 'umol/L', collectedOn: '2026-11-30' }],
    evaluation: {
      assessment: `Note interne confidentielle pour ${planted.lastName} (${planted.ramq})`,
      treatedHta: false,
      frsModelAcknowledged: false,
    },
    intervention: {
      actType: 'adaptation',
      summary: `Intervention clinique pour ${planted.firstName} ${planted.lastName}, joindre ${planted.email} / 438-555-0122`,
    },
    pl67: {
      activityCategory: 'chronic-followup',
      serviceDate: '2026-12-01',
      confirmed: true,
      dimensions: { clinicalJudgment: { state: 'pharmacist-confirmed', reason: `Raison privée ${planted.ramq}` } },
    },
  };
  const followUps = [{ status: 'pending', dueOn: '2026-12-10', note: `Appeler ${planted.firstName}` }];

  const brief = buildZeroPiiAiBrief({
    caseCode: 'PS-AAAA-BBBB',
    patientLinkId: 'PAT-12345678',
    form,
    clinical,
    followUps,
  });
  const text = formatZeroPiiAiBriefText(brief);
  const jsonLd = projectDashboardCaseJsonLd({
    caseCode: 'PS-AAAA-BBBB',
    patientLinkId: 'PAT-12345678',
    pharmacyId: 'fx-qc-nord',
    form,
    status: 'received',
    approach: 'web',
    urgency: 'semi-urgent',
    workflowSteps: { patient_form: true, tech_confirmed: true, intervention: true },
    clinical,
    followUps,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T11:00:00Z',
  });

  const serializedBrief = JSON.stringify(brief);
  const serializedLd = JSON.stringify(jsonLd);
  for (const needle of Object.values(planted)) {
    assert.equal(serializedBrief.includes(needle), false, `AI brief leaked ${needle}`);
    assert.equal(text.includes(needle), false, `AI brief text leaked ${needle}`);
    assert.equal(serializedLd.includes(needle), false, `JSON-LD leaked ${needle}`);
  }
  assert.equal(serializedBrief.includes('514-555-0188'), false);
  assert.equal(serializedBrief.includes('438-555-0122'), false);
  assert.equal(brief.zeroPii, true);
  assert.equal(brief.format, 'pharmasoins-zero-pii-brief-v1');
  assert.equal(brief.caseCode, 'PS-AAAA-BBBB');
  assert.equal(brief.patientLinkId, 'PAT-12345678');

  const node = jsonLd['@graph'][0];
  assert.equal(node['@type'], 'pharm:ClinicalCase');
  assert.equal(node['pharm:caseCode'], 'PS-AAAA-BBBB');
  assert.equal(node['pharm:patientLinkId'], 'PAT-12345678');
  assert.equal(node['pharm:dkgUal'], null);
  assert.equal(node.publishStatus, 'local_only');
  assert.equal(node.needsHumanReview, true);

  // Local pharmacy copy (explicit staff-only paste) keeps the full patient identity & calculations.
  const localCopy = buildLocalPharmacyCopy({
    caseCode: 'PS-AAAA-BBBB',
    form,
    clinical,
    notes: ['Note locale'],
    followUps,
  });
  assert.ok(localCopy.includes('Marie-Chantal Bouchard-Lavoie'));
  assert.ok(localCopy.includes('BOUM85041200'));
  assert.ok(localCopy.includes('70 umol/L'));
});

test('pharmacy-mcp bridge refuses PII fields and serves de-identified queue, case, PL-67 audit and open slots', async () => {
  assert.throws(
    () => assertZeroPiiPayload({ caseCode: 'PS-1111-2222', nested: { firstName: 'Secret' } }),
    (error) => error.code === 'pii-fields-present',
  );
  assert.doesNotThrow(() => assertZeroPiiPayload({ caseCode: 'PS-1111-2222', patientLinkId: 'PAT-ABCDEF12', firstName: '' }));

  // Mon 2026-12-07 is open 09:00-12:00 with 45-min slots; Sun 2026-12-06 is closed.
  // Booked slot: 2026-12-07 09:45 America/Toronto (EST = UTC-5 -> 14:45:00Z).
  const bookedIso = '2026-12-07T14:45:00.000Z';
  const fetchImpl = async (url, init) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/relay/v1/handoff/pharmacy-ai-queue') {
      return new Response(JSON.stringify({
        ok: true,
        zeroPii: true,
        cases: [
          {
            id: 'a'.repeat(64),
            caseCode: 'PS-1111-2222',
            patientLinkId: 'PAT-AAAA1111',
            status: 'done',
            urgency: 'urgent',
            approach: 'counter',
            intent: 'renewal',
            appointmentAt: Date.parse(bookedIso),
            workflowSteps: { patient_form: true, intervention: true, completed: true },
            pl67Confirmed: false,
            firstName: 'ShouldBeStripped',
          },
          {
            id: 'b'.repeat(64),
            caseCode: 'PS-3333-4444',
            patientLinkId: 'PAT-BBBB2222',
            status: 'callback',
            urgency: 'non-urgent',
            approach: 'web',
            intent: 'prevention',
            appointmentAt: null,
            workflowSteps: { patient_form: true, intervention: true },
            pl67Confirmed: true,
          },
        ],
        followUps: [
          { id: 'fu-1', caseCode: 'PS-1111-2222', status: 'pending', dueOn: '2026-12-10', appointmentAt: null },
        ],
        missedPl67Candidates: [
          { id: 'a'.repeat(64), caseCode: 'PS-1111-2222', patientLinkId: 'PAT-AAAA1111', status: 'done', pl67Confirmed: false },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (pathname === '/relay/v1/handoff/pharmacy-case-ai') {
      const body = JSON.parse(init.body);
      assert.equal(body.caseCode, 'PS-1111-2222');
      return new Response(JSON.stringify({
        ok: true,
        zeroPii: true,
        caseCode: 'PS-1111-2222',
        patientLinkId: 'PAT-AAAA1111',
        status: 'done',
        approach: 'counter',
        urgency: 'urgent',
        workflowSteps: { patient_form: true, intervention: true, completed: true },
        metrics: { age: 40 },
        aiBrief: { format: 'pharmasoins-zero-pii-brief-v1', zeroPii: true, caseCode: 'PS-1111-2222' },
        aiBriefText: 'Pharmasoins — brief IA sans données identifiantes (v1)',
        dkgJsonLd: { '@graph': [{ '@type': 'pharm:ClinicalCase', 'pharm:dkgUal': null }] },
        linkedCaseCodes: ['PS-0000-9999'],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (pathname === '/relay/v1/handoff/pharmacy-hours') {
      return new Response(JSON.stringify({
        ok: true,
        openingHours: {
          slotMinutes: 45,
          days: {
            mon: { open: true, start: '09:00', end: '12:00' },
            tue: { open: true, start: '09:00', end: '18:00' },
            wed: { open: true, start: '09:00', end: '18:00' },
            thu: { open: true, start: '09:00', end: '18:00' },
            fri: { open: true, start: '09:00', end: '18:00' },
            sat: { open: true, start: '09:00', end: '17:00' },
            sun: { open: false, start: '10:00', end: '17:00' },
          },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  };

  const server = createPharmacyMcpServer({
    origin: 'http://127.0.0.1:8795',
    staffCookie: 'dummy-cookie-value',
    fetchImpl,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.1.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    const listed = JSON.parse((await client.callTool({ name: 'list_deidentified_cases', arguments: {} })).content[0].text);
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 2);
    assert.equal(listed.followUps.length, 1);
    assert.equal(listed.followUpCounts.pending, 1);
    assert.equal('firstName' in listed.cases[0], false);

    const detail = JSON.parse((await client.callTool({ name: 'get_deidentified_case', arguments: { caseCode: 'PS-1111-2222' } })).content[0].text);
    assert.equal(detail.caseCode, 'PS-1111-2222');
    assert.equal(detail.patientLinkId, 'PAT-AAAA1111');
    assert.equal(detail.workflowSteps.intervention, true);
    assert.deepEqual(detail.linkedCaseCodes, ['PS-0000-9999']);

    const audit = JSON.parse((await client.callTool({ name: 'audit_missed_pl67_claims', arguments: {} })).content[0].text);
    assert.equal(audit.completedCount, 2);
    assert.equal(audit.confirmedPl67Count, 1);
    assert.equal(audit.missedCount, 1);
    assert.equal(audit.missedPl67Candidates[0].caseCode, 'PS-1111-2222');

    const sundaySlots = JSON.parse((await client.callTool({ name: 'list_open_slots', arguments: { date: '2026-12-06' } })).content[0].text);
    assert.equal(sundaySlots.hoursConfigured, false);
    assert.equal(sundaySlots.openSlots, 0);

    // 09:00-12:00 at 45 min = 09:00, 09:45, 10:30, 11:15 (4 slots); 09:45 is booked -> 3 open slots!
    const mondaySlots = JSON.parse((await client.callTool({ name: 'list_open_slots', arguments: { date: '2026-12-07' } })).content[0].text);
    assert.equal(mondaySlots.hoursConfigured, true);
    assert.equal(mondaySlots.slotMinutes, 45);
    assert.deepEqual(mondaySlots.slots.map((s) => s.label), ['09:00', '10:30', '11:15']);
  } finally {
    await client.close();
    await server.close();
  }
});

test('parseWeightInput and parseHeightInput auto-detect units and format dual values', () => {
  assert.equal(KG_PER_LB, 0.45359237);
  assert.equal(CM_PER_IN, 2.54);

  const wMetric = parseWeightInput('72.5');
  assert.equal(wMetric.ok, true);
  assert.equal(wMetric.unit, 'kg');
  assert.equal(wMetric.autoDetected, false);
  assert.equal(wMetric.kg, 72.5);

  assert.equal(parseWeightInput('72,5').kg, 72.5);

  const wAutoLb = parseWeightInput('165');
  assert.equal(wAutoLb.ok, true);
  assert.equal(wAutoLb.unit, 'lb');
  assert.equal(wAutoLb.autoDetected, true);
  assert.equal(wAutoLb.kg, 74.8);
  assert.equal(wAutoLb.lb, 165);

  assert.equal(parseWeightInput('165 lb').kg, 74.8);
  assert.equal(parseWeightInput('165 livres').kg, 74.8);
  assert.equal(parseWeightInput('125', { preferredUnit: 'kg' }).kg, 125);
  assert.equal(parseWeightInput('125', { preferredUnit: 'kg' }).unit, 'kg');
  assert.equal(parseWeightInput('70', { preferredUnit: 'lb' }).kg, 31.8);
  assert.equal(parseWeightInput('70', { preferredUnit: 'lb' }).unit, 'lb');
  assert.equal(parseWeightInput('').empty, true);
  assert.equal(parseWeightInput('').ok, true);
  for (const bad of ['0', '500 kg', 'abc']) assert.equal(parseWeightInput(bad).ok, false, bad);

  const hCm = parseHeightInput('175');
  assert.equal(hCm.ok, true);
  assert.equal(hCm.unit, 'cm');
  assert.equal(hCm.autoDetected, false);
  assert.equal(hCm.cm, 175);

  assert.equal(parseHeightInput('1.75').cm, 175);
  assert.equal(parseHeightInput('1.75').unit, 'm');
  assert.equal(parseHeightInput('1m75').cm, 175);

  const hFtIn = parseHeightInput("5'10\"");
  assert.equal(hFtIn.ok, true);
  assert.equal(hFtIn.unit, 'ft-in');
  assert.equal(hFtIn.autoDetected, true);
  assert.equal(hFtIn.cm, 177.8);
  assert.equal(hFtIn.feet, 5);
  assert.equal(hFtIn.inches, 10);

  assert.equal(parseHeightInput('5 pi 10 po').cm, 177.8);
  assert.equal(parseHeightInput("6'0\"").cm, 182.9);
  assert.equal(parseHeightInput('68 po').cm, 172.7);
  assert.equal(parseHeightInput('68').unit, 'in');
  assert.equal(parseHeightInput('68').autoDetected, true);
  assert.equal(parseHeightInput('68').cm, 172.7);
  assert.equal(parseHeightInput('75', { preferredUnit: 'cm' }).cm, 75);
  assert.equal(parseHeightInput('75', { preferredUnit: 'cm' }).unit, 'cm');
  assert.equal(parseHeightInput('').empty, true);
  for (const bad of ["5'14\"", '300 cm', 'abc']) assert.equal(parseHeightInput(bad).ok, false, bad);

  assert.equal(formatWeightDual(74.8, 'fr'), '74,8 kg · 164,9 lb');
  assert.equal(formatWeightDual(74.8, 'en'), '74.8 kg · 164.9 lb');
  assert.equal(formatHeightDual(177.8, 'fr'), '177,8 cm · 5 pi 10 po');
  assert.equal(formatHeightDual(177.8, 'en'), '177.8 cm · 5\' 10"');
});

test('smart date formatting and validation reject invalid calendar dates', () => {
  assert.equal(formatSmartDateInput('20260101'), '2026-01-01');
  assert.equal(formatSmartDateInput('202612'), '2026-12');
  assert.equal(formatSmartDateInput('2026'), '2026');
  assert.equal(formatSmartDateInput('2026-01-01abc99'), '2026-01-01');
  assert.equal(isValidIsoDate('2026-01-01'), true);
  assert.equal(isValidIsoDate('2026-02-29'), false);
  assert.equal(isValidIsoDate('2024-02-29'), true);
  assert.equal(isValidIsoDate('2026-13-01'), false);
});

test('extended clinical scores (IBW/AdjBW, BSA, CKD stage, Non-HDL, MAP, Ca corr, FIB-4, eAG, Na corr) compute accurately and refuse missing/invalid units', () => {
  assert.equal(ckdStageFromEgfr(95), 'G1');
  assert.equal(ckdStageFromEgfr(68), 'G2');
  assert.equal(ckdStageFromEgfr(52), 'G3a');
  assert.equal(ckdStageFromEgfr(36), 'G3b');
  assert.equal(ckdStageFromEgfr(22), 'G4');
  assert.equal(ckdStageFromEgfr(10), 'G5');

  // Obese male (>120% IBW) triggers Adjusted Body Weight + clcrAdjusted in computeDashboardMetrics
  const ibwMale = calculateIdealAndAdjustedWeight({ age: 50, sex: 'male', weightKg: 110, heightCm: 175 });
  assert.equal(ibwMale.value, 70.5);
  assert.equal(ibwMale.isObeseOver120Pct, true);
  assert.equal(ibwMale.adjBwKg, 86.3);

  const bsa = calculateBsaMosteller({ weightKg: 72, heightCm: 175 });
  assert.equal(bsa.value, 1.87);

  const nonHdl = calculateNonHdl({
    cholTotalMmol: 6.2, hdlMmol: 1.1, cholDate: '2026-12-01', hdlDate: '2026-12-01',
  });
  assert.equal(nonHdl.value, 5.1);
  assert.equal(nonHdl.cholHdlRatio, 5.6);

  const map = calculateMap({ sbp: 140, dbp: 80, measuredOn: '2026-12-01' });
  assert.equal(map.value, 100);
  assert.equal(map.pulsePressure, 60);

  const caCorr = calculateCorrectedCalciumSi({
    calciumMmol: 2.05, albuminGL: 25, calciumDate: '2026-12-01', albuminDate: '2026-12-01',
  });
  assert.equal(caCorr.value, 2.35);

  const fib4 = calculateFib4({
    age: 55, astUL: 60, altUL: 40, platelets10e9L: 120,
    astDate: '2026-12-01', altDate: '2026-12-01', pltDate: '2026-12-01',
  });
  assert.equal(fib4.value, 4.35);
  assert.equal(fib4.category, 'high');

  const eag = calculateEstimatedAvgGlucose({ hba1cPct: 7.0, collectedOn: '2026-12-01' });
  assert.equal(eag.value, 8.5);

  const naCorr = calculateCorrectedSodium({
    sodiumMmol: 130, glucoseMmol: 25.6, sodiumDate: '2026-12-01', glucoseDate: '2026-12-01',
  });
  assert.equal(naCorr.value, 136);

  // Unit mismatch must fail closed
  const badCa = calculateCorrectedCalciumSi({
    calciumMmol: 9.2, albuminGL: 2.5, calciumUnit: 'mg/dL', albuminUnit: 'g/dL',
    calciumDate: '2026-12-01', albuminDate: '2026-12-01',
  });
  assert.equal(badCa.value, null);
});

test('computeDashboardMetrics requires explicit frsModelAcknowledged and treatedHta boolean, and emits CHD caveat when acknowledged', () => {
  const form = {
    identity: { firstName: 'Luc', lastName: 'Bouchard', dateOfBirth: '1970-01-15', sex: 'male', weightKg: 110, heightCm: 175 },
    answers: { reason: 'Suivi' },
  };
  const clinical = {
    techComplements: { smoking: 'yes', allergies: 'Aucune allergie connue' },
    vitals: [{ kind: 'blood-pressure', sbp: 145, dbp: 90, measuredOn: '2026-12-01' }],
    labs: [
      { analyte: 'creatinine', value: 95, unit: 'umol/L', collectedOn: '2026-12-01' },
      { analyte: 'chol_total', value: 6.2, unit: 'mmol/L', collectedOn: '2026-12-01' },
      { analyte: 'hdl', value: 1.1, unit: 'mmol/L', collectedOn: '2026-12-01' },
      { analyte: 'hba1c', value: 7.0, unit: '%', collectedOn: '2026-12-01' },
    ],
    evaluation: { treatedHta: true }, // Note: frsModelAcknowledged omitted!
  };
  const unacked = computeDashboardMetrics({ form, clinical, now: new Date('2026-12-02T12:00:00Z') });
  assert.equal(unacked.frs.score, null);
  assert.deepEqual(unacked.frs.missing, ['model-not-acknowledged']);

  const missingHta = computeDashboardMetrics({
    form,
    clinical: { ...clinical, evaluation: { frsModelAcknowledged: true } }, // treatedHta omitted!
    now: new Date('2026-12-02T12:00:00Z'),
  });
  assert.equal(missingHta.frs.score, null);
  assert.ok(missingHta.frs.missing.includes('hta-treatment-required'));

  const acknowledgedClinical = { ...clinical, evaluation: { treatedHta: true, frsModelAcknowledged: true } };
  const metrics = computeDashboardMetrics({ form, clinical: acknowledgedClinical, now: new Date('2026-12-02T12:00:00Z') });
  assert.ok(metrics.frs.score > 0);
  assert.equal(metrics.clcrAdjusted.value > 0, true);
  assert.equal(metrics.ckdStage, 'G2');
  assert.equal(metrics.nonHdl.value, 5.1);
  assert.equal(metrics.map.value, 108);
  assert.equal(metrics.eag.value, 8.5);

  const brief = buildZeroPiiAiBrief({ caseCode: 'PS-1111-2222', form, clinical: acknowledgedClinical, metrics });
  assert.equal(brief.answers.smoking, 'yes');
  assert.equal(brief.clinical.allergiesPresent, true);
  assert.doesNotMatch(JSON.stringify(brief), /Bouchard|Luc/);

  const localCopy = buildLocalPharmacyCopy({ caseCode: 'PS-1111-2222', form, clinical: acknowledgedClinical });
  const pharmNote = buildPharmacistNoteCopy({ caseCode: 'PS-1111-2222', form, clinical: acknowledgedClinical });
  assert.match(localCopy, /risque coronarien \/ CHD, table transcrite non validée/i);
  assert.match(pharmNote, /risque coronarien \/ CHD, table transcrite non validée/i);
});

test('buildLocalPharmacyCopy and buildPharmacistNoteCopy emit clean French ERP copy without enum keys, [object Object], or placeholder noise', () => {
  const form = {
    identity: { firstName: 'Marc', lastName: 'Lavoie', dateOfBirth: '1980-05-12', sex: 'male' },
    answers: {
      category: 'consultation',
      forSelf: 'self',
      reason: 'Mal de gorge',
      course: 'progressive',
      dynamicQa: [{ question: 'Fièvre ≥ 38 °C ?', answer: 'Oui' }],
    },
  };
  const soapAssessment = 'S — Subjectif :\nMal de gorge.\n\nO — Objectif :\nT° 38,2 °C.\n\nA — Analyse :\nPharyngite virale probable.\n\nP — Plan d’intervention :\nMesures de confort.';
  const clinical = {
    evaluation: { assessment: soapAssessment },
    intervention: { actType: 'minor-ailment', patientSummary: 'Hydratez-vous bien.' },
  };

  const localCopy = buildLocalPharmacyCopy({ caseCode: 'PS-9000-0001', form, clinical });
  assert.doesNotMatch(localCopy, /\[object Object\]/);
  assert.doesNotMatch(localCopy, /\bforSelf\b/);
  assert.doesNotMatch(localCopy, /Sexe:\s*male\b/);
  assert.doesNotMatch(localCopy, /minor-ailment/);
  assert.doesNotMatch(localCopy, /Non disponible|Aucun\./);
  assert.match(localCopy, /Sexe:\s*Masculin/);
  assert.match(localCopy, /Acte:\s*Condition mineure \/ prophylaxie/);
  assert.match(localCopy, /A — Analyse :/);
  assert.match(localCopy, /P — Plan d’intervention :/);
  assert.match(localCopy, /Questions ciblées :/);
  assert.match(localCopy, /- Fièvre ≥ 38 °C \? : Oui/);

  const pharmCopy = buildPharmacistNoteCopy({ caseCode: 'PS-9000-0001', form, clinical });
  assert.match(pharmCopy, /^NOTE CLINIQUE/);
  assert.match(pharmCopy, /A — Analyse :/);
  assert.match(pharmCopy, /P — Plan d’intervention :/);

  // Zero-connector legacy PMS compact clipboard preset normalizes Unicode punctuation cleanly.
  const compactCopy = buildPharmacistNoteCopy({
    caseCode: 'PS-9000-0001',
    form,
    clinical: { ...clinical, evaluation: { ...clinical.evaluation, pharmInitials: 'OT' } },
    format: 'compact-pms',
  });
  assert.match(compactCopy, /^\[NOTE PHARMACIEN \| PS-9000-0001 \| Condition mineure \/ prophylaxie\]/);
  assert.match(compactCopy, /Patient: Marc Lavoie/);
  assert.match(compactCopy, /Pharm\.: OT$/);
  assert.doesNotMatch(compactCopy, /[—–’‘«»•·]/, 'compact-pms strips smart punctuation that legacy PMS fields mangle');

  // SOAP-only preset omits redundant demographic headers for direct paste into an already-open chart.
  const soapOnly = buildPharmacistNoteCopy({
    caseCode: 'PS-9000-0001',
    form,
    clinical: { ...clinical, evaluation: { ...clinical.evaluation, pharmInitials: 'OT' } },
    format: 'soap-only',
  });
  assert.doesNotMatch(soapOnly, /^NOTE CLINIQUE|Marc Lavoie|PS-9000-0001/);
  assert.match(soapOnly, /A — Analyse :/);
  assert.match(soapOnly, /Pharmacien : OT$/);

  const undraftedCopy = buildPharmacistNoteCopy({
    caseCode: 'PS-9000-0001',
    form,
    clinical: { intervention: { actType: 'minor-ailment', patientSummary: 'Hydratez-vous bien.' } },
  });
  const undraftedLocal = buildLocalPharmacyCopy({
    caseCode: 'PS-9000-0001',
    form,
    clinical: { intervention: { actType: 'minor-ailment', patientSummary: 'Hydratez-vous bien.' } },
  });
  assert.equal(undraftedCopy, undraftedLocal);
});

test('inferRelevantCalculators hides irrelevant calculators on acute minor ailments and preserves computed or contextual ones', () => {
  const acute = inferRelevantCalculators({
    form: { answers: { category: 'consultation', reason: 'Mal de gorge' } },
    clinical: {},
  });
  assert.deepEqual(acute.visible, []);
  assert.deepEqual(acute.optional, ['bmi', 'clcr', 'egfr', 'frs']);

  const cou = inferRelevantCalculators({
    form: { answers: { category: 'cou', reason: 'Contraception orale d’urgence' } },
    clinical: {},
  });
  assert.ok(cou.visible.includes('bmi'));

  const computedBmi = inferRelevantCalculators({
    form: { identity: { weightKg: 70, heightCm: 175 }, answers: { category: 'consultation', reason: 'Mal de gorge' } },
    clinical: {},
    aiRelevantCalculators: [],
  });
  assert.deepEqual(computedBmi.visible, ['bmi']);

  const computedRenal = inferRelevantCalculators({
    form: {
      identity: { dateOfBirth: '1970-01-15', sex: 'male', weightKg: 80, heightCm: 175 },
      answers: { category: 'consultation', reason: 'Mal de gorge' },
    },
    clinical: {
      labs: [{ analyte: 'creatinine', value: 90, unit: 'umol/L', collectedOn: '2026-12-01' }],
    },
    aiRelevantCalculators: [],
  });
  assert.ok(computedRenal.visible.includes('clcr'));
  assert.ok(computedRenal.visible.includes('egfr'));
});

test('computeDashboardMetrics & buildZeroPiiAiBrief never coerce empty strings or null labs/vitals to zero', () => {
  const metrics = computeDashboardMetrics({
    form: { identity: { dateOfBirth: '1980-05-10', sex: 'female' }, answers: { reason: 'Suivi' } },
    clinical: {
      vitals: [{ kind: 'blood-pressure', sbp: '', dbp: null, pulse: null, glycemia: '' }],
      labs: [
        { analyte: 'dfge', value: '', unit: 'mL/min/1.73m2', collectedOn: '2026-12-01' },
        { analyte: 'creatinine', value: 0, availability: 'not-available', unit: 'µmol/L', collectedOn: '2026-12-01' },
      ],
    },
    now: new Date('2026-12-02T12:00:00Z'),
  });
  assert.equal(metrics.dfge.value, null);
  assert.equal(metrics.ckdStage, null);

  const brief = buildZeroPiiAiBrief({
    form: { identity: { dateOfBirth: '1980-05-10', sex: 'female' }, answers: { reason: 'Suivi' } },
    clinical: {
      vitals: [{ kind: 'blood-pressure', sbp: '', dbp: null, pulse: null, glycemia: '' }],
      labs: [{ analyte: 'creatinine', value: 0, availability: 'not-available', unit: 'µmol/L', collectedOn: '2026-12-01' }],
    },
  });
  assert.deepEqual(brief.vitals, [{ kind: 'blood-pressure' }]);
  assert.equal('value' in brief.labs[0], false);
  const text = formatZeroPiiAiBriefText(brief);
  assert.doesNotMatch(text, /pouls 0|glycémie 0/i);
});

test('calculateBmi marks pediatric patients (< 18) with pediatric-use-percentile and computeDashboardMetrics passes age', () => {
  const ped = calculateBmi({ weightKg: 21, heightCm: 115, age: 6 });
  assert.equal(ped.value, 15.9);
  assert.equal(ped.category, 'pediatric-use-percentile');

  const dash = computeDashboardMetrics({
    form: {
      identity: { dateOfBirth: '2020-05-10', sex: 'female', weightKg: 21, heightCm: 115 },
      answers: { reason: 'Toux pédiatrique' },
    },
    clinical: {},
    now: new Date('2026-12-07T12:00:00Z'),
  });
  assert.equal(dash.age, 6);
  assert.equal(dash.bmi.category, 'pediatric-use-percentile');
});
