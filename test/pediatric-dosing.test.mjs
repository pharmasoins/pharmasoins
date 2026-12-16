import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ABX_PED_DOSE_CAPS,
  PEDI_DOSE_CAPS,
  computePediatricAbxDose,
  computePediatricDose,
} from '../site/extra-tools-view.js';

test('PEDI_DOSE_CAPS and ABX_PED_DOSE_CAPS expose standard clinical limits', () => {
  assert.equal(PEDI_DOSE_CAPS.acetaminophen.maxDoseMg, 1000);
  assert.equal(PEDI_DOSE_CAPS.acetaminophen.maxDayMg, 4000);
  assert.equal(PEDI_DOSE_CAPS.acetaminophen.maxMgKgDay, 75);
  assert.equal(PEDI_DOSE_CAPS.ibuprofen.maxDoseMg, 400);
  assert.equal(PEDI_DOSE_CAPS.ibuprofen.maxDayMg, 1200);
  assert.equal(ABX_PED_DOSE_CAPS.amoxicillinOma.maxDoseMg, 1500);
  assert.equal(ABX_PED_DOSE_CAPS.amoxicillinOma.maxDayMg, 3000);
});

test('computePediatricDose calculates uncapped child doses cleanly and caps when adult or mg/kg/day ceiling is exceeded', () => {
  // 20 kg child, Acetaminophen 15 mg/kg q6h (160 mg / 5 mL): within all limits
  const child = computePediatricDose({
    kg: 20,
    doseMgKg: 15,
    prises: 4,
    conc: 160,
    concMode: 'mg5ml',
    ...PEDI_DOSE_CAPS.acetaminophen,
  });
  assert.equal(child.ok, true);
  assert.equal(child.doseMg, 300);
  assert.equal(child.doseDay, 1200);
  assert.equal(Math.round(child.mlDose * 10) / 10, 9.4);
  assert.equal(child.capped, false);
  assert.equal(child.level, 'ok');

  // 80 kg adolescent/adult on Acetaminophen 15 mg/kg q6h -> capped at 1000 mg/dose and 4000 mg/day
  const heavy = computePediatricDose({
    kg: 80,
    doseMgKg: 15,
    prises: 4,
    conc: 160,
    concMode: 'mg5ml',
    ...PEDI_DOSE_CAPS.acetaminophen,
  });
  assert.equal(heavy.ok, true);
  assert.equal(heavy.capped, true);
  assert.equal(heavy.cappedSingle, true);
  assert.equal(heavy.cappedAbsDay, true);
  assert.equal(heavy.rawDoseMg, 1200);
  assert.equal(heavy.rawDayMg, 4800);
  assert.equal(heavy.doseMg, 1000);
  assert.equal(heavy.doseDay, 4000);
  assert.equal(heavy.level, 'warn');
  assert.ok(heavy.notes.some((n) => /Dose plafonnée/i.test(n)));
  assert.ok(heavy.notes.some((n) => /Poids ≥ 60 kg/i.test(n)));

  // 20 kg child ordered 6x/day at 15 mg/kg -> 90 mg/kg/day exceeds 75 mg/kg/day cap (1500 mg/day)
  const freqCap = computePediatricDose({
    kg: 20,
    doseMgKg: 15,
    prises: 6,
    conc: 160,
    concMode: 'mg5ml',
    ...PEDI_DOSE_CAPS.acetaminophen,
  });
  assert.equal(freqCap.ok, true);
  assert.equal(freqCap.capped, true);
  assert.equal(freqCap.cappedKgDay, true);
  assert.equal(freqCap.doseDay, 1500);
  assert.equal(freqCap.doseMg, 250);
  assert.equal(freqCap.level, 'warn');

  // Ibuprofen 50 kg @ 10 mg/kg q6h -> raw 500 mg/dose (2000 mg/day) capped at 400 mg/dose and 1200 mg/day (300 mg/dose)
  const ibu = computePediatricDose({
    kg: 50,
    doseMgKg: 10,
    prises: 4,
    conc: 100,
    concMode: 'mg5ml',
    ...PEDI_DOSE_CAPS.ibuprofen,
  });
  assert.equal(ibu.ok, true);
  assert.equal(ibu.capped, true);
  assert.equal(ibu.cappedSingle, true);
  assert.equal(ibu.cappedAbsDay, true);
  assert.equal(ibu.doseDay, 1200);
  assert.equal(ibu.doseMg, 300);
  assert.equal(ibu.level, 'warn');

  // Uncapped manual entry warns the pharmacist to set/verify monograph caps
  const noCap = computePediatricDose({
    kg: 18,
    doseMgKg: 12,
    prises: 3,
    conc: 80,
    concMode: 'mgml',
  });
  assert.equal(noCap.ok, true);
  assert.equal(noCap.capped, false);
  assert.equal(noCap.level, 'warn');
  assert.ok(noCap.notes.some((n) => /Aucun plafond de dose saisi/i.test(n)));

  // Invalid bounds reject cleanly
  assert.equal(computePediatricDose({ kg: 0, doseMgKg: 15, conc: 160 }).ok, false);
  assert.equal(computePediatricDose({ kg: -5, doseMgKg: 15, conc: 160 }).ok, false);
  assert.equal(computePediatricDose({ kg: 500, doseMgKg: 15, conc: 160 }).ok, false);
});

test('computePediatricAbxDose enforces adult daily/single ceilings across mL per dose and total volume', () => {
  // Amoxicillin OMA high-dose 70 kg @ 90 mg/kg/day BID -> raw 6300 mg/day capped at 3000 mg/day (1500 mg BID)
  const amoxOma = computePediatricAbxDose({
    kg: 70,
    dose: 90,
    doseMode: 'day',
    prises: 2,
    concMg5: 250,
    duree: 10,
    ...ABX_PED_DOSE_CAPS.amoxicillinOma,
  });
  assert.equal(amoxOma.ok, true);
  assert.equal(amoxOma.capped, true);
  assert.equal(amoxOma.rawDoseDay, 6300);
  assert.equal(amoxOma.doseDay, 3000);
  assert.equal(amoxOma.dosePer, 1500);
  assert.equal(amoxOma.mlPer, 30);
  assert.equal(amoxOma.totalMl, 600);
  assert.equal(amoxOma.level, 'warn');

  // Clarithromycin 50 kg (750 mg/day -> ok) vs 80 kg (1200 mg/day -> capped at 1000 mg/day)
  const clarithOk = computePediatricAbxDose({
    kg: 50,
    dose: 15,
    doseMode: 'day',
    prises: 2,
    concMg5: 250,
    duree: 7,
    ...ABX_PED_DOSE_CAPS.clarithromycin,
  });
  assert.equal(clarithOk.ok, true);
  assert.equal(clarithOk.capped, false);
  assert.equal(clarithOk.doseDay, 750);
  assert.equal(clarithOk.dosePer, 375);
  assert.equal(clarithOk.level, 'ok');

  const clarithCap = computePediatricAbxDose({
    kg: 80,
    dose: 15,
    doseMode: 'day',
    prises: 2,
    concMg5: 250,
    duree: 7,
    ...ABX_PED_DOSE_CAPS.clarithromycin,
  });
  assert.equal(clarithCap.ok, true);
  assert.equal(clarithCap.capped, true);
  assert.equal(clarithCap.doseDay, 1000);
  assert.equal(clarithCap.dosePer, 500);
  assert.equal(clarithCap.level, 'warn');

  // Azithromycin 65 kg @ 10 mg/kg DIE -> capped at 500 mg/day (12.5 mL of 200/5mL)
  const azithro = computePediatricAbxDose({
    kg: 65,
    dose: 10,
    doseMode: 'day',
    prises: 1,
    concMg5: 200,
    duree: 1,
    ...ABX_PED_DOSE_CAPS.azithromycin,
  });
  assert.equal(azithro.ok, true);
  assert.equal(azithro.capped, true);
  assert.equal(azithro.doseDay, 500);
  assert.equal(azithro.mlPer, 12.5);
  assert.equal(azithro.level, 'warn');

  // Invalid inputs refuse cleanly
  assert.equal(computePediatricAbxDose({ kg: 0, dose: 50, concMg5: 250 }).ok, false);
});
