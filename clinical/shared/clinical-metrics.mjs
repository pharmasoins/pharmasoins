// Shared clinical arithmetic and zero-PII projections for the pharmacy workspace.
//
// This module is deliberately self-contained: it imports nothing (no Node built-in, no i18n catalog,
// no questionnaire schema), so the exact same code runs in Node, in the Cloudflare Worker and in the
// browser module served at /relay/v1/clinical-metrics.js. Every function is pure and synchronous.
// Nothing here is a diagnosis or a recommendation: the output is a decision-support marker a
// pharmacist must verify at use time.
//
// Units are the units stored with the laboratory row. A value without a usable unit is refused the
// same way a missing value is, so a mg/dL creatinine can never be silently read as µmol/L.

const label = (fr, en) => ({ fr, en });
const lab = (id, fr, en, unit, low, high) => ({ id, label: label(fr, en), unit, low, high });

// The eight Québec pharmacy panels, modeled on the Réclamacie panel inventory: same analytes, same
// units, same reference bounds. Bounds are reference intervals, never targets.
export const LAB_PANELS = Object.freeze([
  { id: 'fsc', label: label('FSC', 'CBC'), labs: [
    lab('gb', 'GB', 'WBC', 'x10^9/L', 4.0, 11.0), lab('hb', 'Hb', 'Hb', 'g/L', 120, 160),
    lab('ht', 'Ht', 'Ht', 'L/L', 0.36, 0.47), lab('vgm', 'VGM', 'MCV', 'fL', 80, 100),
    lab('plt', 'Plaq', 'Plt', 'x10^9/L', 150, 400), lab('gr', 'GR', 'RBC', 'x10^12/L', 4.0, 5.5),
    lab('tgmh', 'TGMH', 'MCH', 'pg', 27, 33), lab('cgmh', 'CGMH', 'MCHC', 'g/L', 320, 360),
    lab('vpm', 'VPM', 'MPV', 'fL', 7.5, 11.5), lab('dve', 'DVE', 'RDW', '%', 11.5, 14.5),
  ] },
  { id: 'lipidique', label: label('Lipidique', 'Lipid'), labs: [
    lab('chol_total', 'Chol', 'Total chol', 'mmol/L', null, 5.2), lab('tg', 'TG', 'TG', 'mmol/L', null, 1.7),
    lab('hdl', 'HDL', 'HDL', 'mmol/L', 1.0, null), lab('non_hdl', 'non-HDL', 'non-HDL', 'mmol/L', null, 4.2),
    lab('ldl', 'LDL', 'LDL', 'mmol/L', null, 3.5),
  ] },
  { id: 'ferrique', label: label('Fer', 'Iron'), labs: [
    lab('ferritine', 'Ferritine', 'Ferritin', 'ug/L', 30, 300), lab('fer', 'Fer', 'Iron', 'umol/L', 10, 30),
    lab('transferrine', 'Transferrine/TIBC', 'Transferrin/TIBC', 'g/L', 2.0, 3.6),
    lab('sat_transferrine', 'Saturation transferrine', 'Transferrin saturation', '%', 20, 50),
    lab('b12', 'Vitamine B12', 'Vitamin B12', 'pmol/L', 150, 650),
  ] },
  { id: 'renal', label: label('Biochimie', 'Biochemistry'), labs: [
    lab('na', 'Sodium', 'Sodium', 'mmol/L', 135, 145), lab('k', 'Potassium', 'Potassium', 'mmol/L', 3.5, 5.0),
    lab('cl', 'Chlorure', 'Chloride', 'mmol/L', 98, 107), lab('glucose', 'Glucose', 'Glucose', 'mmol/L', 4.0, 7.0),
    lab('creatinine', 'Créatinine', 'Creatinine', 'umol/L', 45, 105),
    lab('dfge', 'DFGe', 'eGFR', 'mL/min/1.73m2', 60, null),
  ] },
  { id: 'diabete', label: label('Diabétique', 'Diabetes'), labs: [
    lab('hba1c', 'HbA1c', 'HbA1c', '%', null, 7.0), lab('glycemie', 'Glycémie', 'Glucose', 'mmol/L', 4.0, 7.0),
  ] },
  { id: 'hepatique', label: label('Hépatique', 'Hepatic'), labs: [
    lab('alt', 'ALT', 'ALT', 'U/L', null, 45), lab('ast', 'AST', 'AST', 'U/L', null, 35),
    lab('alp', 'PAL/ALP', 'ALP', 'U/L', 35, 120), lab('ggt', 'GGT', 'GGT', 'U/L', null, 55),
    lab('bilirubine', 'Bilirubine totale', 'Total bilirubin', 'umol/L', null, 21),
    lab('albumine', 'Albumine', 'Albumin', 'g/L', 35, 50), lab('amylase', 'Amylase', 'Amylase', 'U/L', 30, 110),
    lab('lipase', 'Lipase', 'Lipase', 'U/L', null, 60), lab('urate', 'Urate', 'Urate', 'umol/L', null, 420),
  ] },
  { id: 'thyroide', label: label('Thyroïde', 'Thyroid'), labs: [
    lab('tsh', 'TSH', 'TSH', 'mUI/L', 0.4, 4.0), lab('t4l', 'T4 libre', 'Free T4', 'pmol/L', 9, 23),
  ] },
  { id: 'autres', label: label('Autres', 'Other'), labs: [
    lab('inr', 'INR', 'INR', '', 2.0, 3.0), lab('ck', 'CK', 'CK', 'U/L', null, 200),
    lab('ca', 'Calcium', 'Calcium', 'mmol/L', 2.15, 2.55),
    lab('mg', 'Magnésium', 'Magnesium', 'mmol/L', 0.65, 1.05),
    lab('vitd', 'Vitamine D', 'Vitamin D', 'nmol/L', 75, null),
  ] },
]);

const MARKS = /\p{M}/gu;
// Analyte matching uses the panel code, the French label and the English label, all normalized the
// same way, so a technician's "Créatinine" and the panel's `creatinine` resolve to one analyte.
const normalizeWord = (value) => String(value ?? '').normalize('NFKD').replace(MARKS, '').toLowerCase().trim();
const ANALYTES = new Map();
for (const panel of LAB_PANELS) {
  for (const entry of panel.labs) {
    for (const alias of [entry.id, entry.label.fr, entry.label.en]) {
      const key = normalizeWord(alias);
      if (!ANALYTES.has(key)) ANALYTES.set(key, { ...entry, panel: panel.id });
    }
  }
}

export function labDefinition(analyte) {
  return ANALYTES.get(normalizeWord(analyte)) ?? null;
}

export function normalizeUnit(value) {
  return String(value ?? '')
    .normalize('NFKC').toLowerCase()
    .replace(/[µμ]/gu, 'u')
    .replace(/litres?|liters?/gu, 'l')
    .replace(/\s+/gu, '');
}

const UMOL = new Set(['umol/l']);
const MMOL = new Set(['mmol/l']);

export function unitIsUmolar(value) {
  return UMOL.has(normalizeUnit(value));
}

export function unitIsMmolar(value) {
  return MMOL.has(normalizeUnit(value));
}

export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Progressive ISO-date formatter: turns `20260101` into `2026-01-01` as the user types or pastes,
 * while ignoring non-digit separators and capping at 8 digits.
 */
export function formatSmartDateInput(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}

const asDateOnly = (value) => (isValidIsoDate(value) ? value : null);

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

function ageAt(year, month, day, now) {
  let age = now.getUTCFullYear() - year;
  const monthNow = now.getUTCMonth() + 1;
  const dayNow = now.getUTCDate();
  if (monthNow < month || (monthNow === month && dayNow < day)) age -= 1;
  return age;
}

/**
 * Age from an exact date of birth only.
 *
 * A RAMQ `YYMMDD` prefix is ambiguous: the same six digits can describe someone born in 1926 or 2026,
 * and the century cannot be derived from the number. Inferring it would silently forge a clinical
 * input (and a wrong age feeds Cockcroft-Gault, CKD-EPI and Framingham), so no age is produced from
 * a RAMQ and the caller must show "unavailable" with guidance instead.
 */
export function calculateAge(dateOfBirth, now = new Date()) {
  const clock = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const dob = asDateOnly(dateOfBirth);
  if (!dob) return null;
  const [year, month, day] = dob.split('-').map(Number);
  const age = ageAt(year, month, day, clock);
  return age >= 0 && age <= 120 ? age : null;
}

/**
 * Cockcroft-Gault creatinine clearance in mL/min, exactly
 * `((140 - age) * weightKg * (female ? 0.85 : 1)) / (0.814 * creatinineUmol)`.
 * Plausible-range checks are refusals, not corrections: an impossible input returns no value.
 */
export function calculateClCr({ age, sex, weightKg, creatinineUmol, creatinineUnit = 'umol/L', collectedOn } = {}) {
  const missing = [];
  if (!Number.isInteger(age) || age < 18 || age > 120) missing.push('age-invalid');
  if (sex !== 'female' && sex !== 'male') missing.push('sex-required');
  const weight = Number(weightKg);
  if (!isNumber(weight) || weight < 20 || weight > 350) missing.push('weight-invalid');
  const creatinine = Number(creatinineUmol);
  if (!isNumber(creatinine) || creatinine < 10 || creatinine > 3000) missing.push('creatinine-invalid');
  if (!unitIsUmolar(creatinineUnit)) missing.push('creatinine-unit-unsupported');
  const date = collectedOn === undefined || collectedOn === null || collectedOn === ''
    ? null : asDateOnly(collectedOn);
  // An undated creatinine is not evidence of the patient's current renal function.
  if (!date) missing.push('creatinine-date-required');
  if (missing.length) return { value: null, unit: 'mL/min', missing };

  const value = Math.round(((140 - age) * weight * (sex === 'female' ? 0.85 : 1)) / (0.814 * creatinine));
  if (!Number.isFinite(value) || value <= 0) return { value: null, unit: 'mL/min', missing: ['not-calculable'] };
  return {
    value,
    unit: 'mL/min',
    // What this number is and is not: an estimate for adults from a single dated serum creatinine and
    // an actual body weight. It is not a dose, a target, or a substitute for a pharmacist's judgement.
    limitations: ['adult-only', 'actual-body-weight', 'single-dated-creatinine', 'stable-renal-function'],
    details: {
      formula: 'cockcroft-gault', age, sex, weightKg: weight, creatinineUmol: creatinine, collectedOn: date,
    },
  };
}

/**
 * Body mass index in kg/m², one decimal. Both inputs are required and bounded: an impossible weight
 * or height refuses the metric instead of producing a category from a guessed value.
 */
export function calculateBmi({ weightKg, heightCm, age = null } = {}) {
  const missing = [];
  const weight = Number(weightKg);
  if (!isNumber(weight) || weight < 1 || weight > 400) missing.push('weight-invalid');
  const height = Number(heightCm);
  if (!isNumber(height) || height < 30 || height > 260) missing.push('height-invalid');
  if (missing.length) return { value: null, unit: 'kg/m2', category: null, missing };
  const value = Math.round((weight / ((height / 100) ** 2)) * 10) / 10;
  const isPediatric = typeof age === 'number' && Number.isFinite(age) && age >= 0 && age < 18;
  const category = isPediatric
    ? 'pediatric-use-percentile'
    : (value < 18.5 ? 'underweight' : value < 25 ? 'normal' : value < 30 ? 'overweight' : 'obese');
  return { value, unit: 'kg/m2', category, missing: [], details: { weightKg: weight, heightCm: height } };
}

/**
 * Adult CKD-EPI 2021 creatinine equation (race-free; Inker et al., NEJM 2021):
 * `142 * min(Scr/kappa, 1)^alpha * max(Scr/kappa, 1)^-1.200 * 0.9938^age * (female ? 1.012 : 1)`.
 * Creatinine must be in µmol/L and carry its collection date: mg/dL is a different number and an
 * undated result is not evidence of current renal function.
 */
export function calculateEgfrCkdEpi2021({
  age, sex, creatinineUmol, creatinineUnit = 'umol/L', collectedOn,
} = {}) {
  const missing = [];
  if (!Number.isInteger(age) || age < 18 || age > 120) missing.push('age-invalid');
  if (sex !== 'female' && sex !== 'male') missing.push('sex-required');
  const creatinine = Number(creatinineUmol);
  if (!isNumber(creatinine) || creatinine < 10 || creatinine > 3000) missing.push('creatinine-invalid');
  if (!unitIsUmolar(creatinineUnit)) missing.push('creatinine-unit-unsupported');
  const date = collectedOn === undefined || collectedOn === null || collectedOn === ''
    ? null : asDateOnly(collectedOn);
  if (!date) missing.push('creatinine-date-required');
  if (missing.length) {
    return { value: null, unit: 'mL/min/1.73m2', formula: 'ckd-epi-2021', collectedOn: null, missing };
  }

  const scr = creatinine / 88.4;
  const female = sex === 'female';
  const kappa = female ? 0.7 : 0.9;
  const alpha = female ? -0.241 : -0.302;
  const sexFactor = female ? 1.012 : 1.0;
  const value = Math.round(142 * Math.pow(Math.min(scr / kappa, 1), alpha)
    * Math.pow(Math.max(scr / kappa, 1), -1.200) * Math.pow(0.9938, age) * sexFactor);
  return { value, unit: 'mL/min/1.73m2', formula: 'ckd-epi-2021', collectedOn: date, missing: [] };
}

export function ckdStageFromEgfr(value) {
  if (!isNumber(value) || value < 0) return null;
  if (value >= 90) return 'G1';
  if (value >= 60) return 'G2';
  if (value >= 45) return 'G3a';
  if (value >= 30) return 'G3b';
  if (value >= 15) return 'G4';
  return 'G5';
}

const round2 = (value) => Math.round(value * 100) / 100;
const unitIsEnzymeUL = (value) => {
  const u = normalizeUnit(value);
  return u === 'u/l' || u === 'ui/l';
};
const unitIsPlatelets10e9L = (value) => {
  const u = normalizeUnit(value);
  return u === 'x10^9/l' || u === '10^9/l';
};
const unitIsGramsPerLitre = (value) => normalizeUnit(value) === 'g/l';
const unitIsPercent = (value) => normalizeUnit(value) === '%';

/**
 * Devine Ideal Body Weight (adults >= 18 y, height >= 152 cm) and Adjusted Body Weight (+0.4 factor
 * when actual weight exceeds 120% of IBW).
 */
export function calculateIdealAndAdjustedWeight({ age, sex, weightKg, heightCm } = {}) {
  const missing = [];
  if (!Number.isInteger(age) || age < 18 || age > 120) missing.push('age-invalid');
  if (sex !== 'female' && sex !== 'male') missing.push('sex-required');
  const height = Number(heightCm);
  if (!isNumber(height) || height < 152 || height > 260) missing.push('height-invalid');
  if (missing.length) {
    return { value: null, ibwKg: null, adjBwKg: null, isObeseOver120Pct: false, unit: 'kg', missing };
  }
  const heightIn = height / CM_PER_IN;
  const ibwKg = round1((sex === 'male' ? 50 : 45.5) + 2.3 * (heightIn - 60));
  const weight = Number(weightKg);
  const hasWeight = isNumber(weight) && weight >= 1 && weight <= 400;
  const isObeseOver120Pct = hasWeight && weight > 1.2 * ibwKg;
  const adjBwKg = isObeseOver120Pct ? round1(ibwKg + 0.4 * (weight - ibwKg)) : null;
  return {
    value: ibwKg,
    ibwKg,
    adjBwKg,
    isObeseOver120Pct,
    unit: 'kg',
    missing: [],
    details: { formula: 'devine', age, sex, heightCm: height, ...(hasWeight ? { weightKg: weight } : {}) },
  };
}

/** Mosteller body surface area in m², 2 decimals. */
export function calculateBsaMosteller({ weightKg, heightCm } = {}) {
  const missing = [];
  const weight = Number(weightKg);
  if (!isNumber(weight) || weight < 1 || weight > 400) missing.push('weight-invalid');
  const height = Number(heightCm);
  if (!isNumber(height) || height < 30 || height > 260) missing.push('height-invalid');
  if (missing.length) return { value: null, unit: 'm2', missing };
  const value = round2(Math.sqrt((height * weight) / 3600));
  return { value, unit: 'm2', formula: 'mosteller', missing: [] };
}

/** Non-HDL cholesterol (mmol/L) and Chol/HDL ratio from dated SI lipid results. */
export function calculateNonHdl({
  cholTotalMmol, hdlMmol, cholUnit = 'mmol/L', hdlUnit = 'mmol/L', cholDate, hdlDate,
} = {}) {
  const missing = [];
  const chol = Number(cholTotalMmol);
  if (!isNumber(chol) || chol < 1 || chol > 20) missing.push('cholesterol-invalid');
  const hdl = Number(hdlMmol);
  if (!isNumber(hdl) || hdl < 0.1 || hdl > 5) missing.push('hdl-invalid');
  if (!unitIsMmolar(cholUnit)) missing.push('chol-unit-unsupported');
  if (!unitIsMmolar(hdlUnit)) missing.push('hdl-unit-unsupported');
  const cDate = asDateOnly(cholDate);
  if (!cDate) missing.push('cholesterol-date-required');
  const hDate = asDateOnly(hdlDate);
  if (!hDate) missing.push('hdl-date-required');
  if (!missing.length && chol < hdl) missing.push('chol-less-than-hdl');
  if (missing.length) return { value: null, cholHdlRatio: null, unit: 'mmol/L', missing };
  return {
    value: round2(chol - hdl),
    cholHdlRatio: round1(chol / hdl),
    unit: 'mmol/L',
    collectedOn: cDate >= hDate ? cDate : hDate,
    missing: [],
  };
}

/** Mean arterial pressure ((SBP + 2*DBP)/3) and pulse pressure (SBP - DBP) in mmHg. */
export function calculateMap({ sbp, dbp, measuredOn } = {}) {
  const missing = [];
  const systolic = Number(sbp);
  const diastolic = Number(dbp);
  if (!isNumber(systolic) || systolic < 60 || systolic > 260) missing.push('sbp-invalid');
  if (!isNumber(diastolic) || diastolic < 20 || diastolic > 200) missing.push('dbp-invalid');
  if (!missing.length && systolic <= diastolic) missing.push('bp-inverted');
  const date = asDateOnly(measuredOn);
  if (!date) missing.push('bp-date-required');
  if (missing.length) return { value: null, pulsePressure: null, unit: 'mmHg', measuredOn: null, missing };
  return {
    value: Math.round((systolic + 2 * diastolic) / 3),
    pulsePressure: Math.round(systolic - diastolic),
    unit: 'mmHg',
    measuredOn: date,
    missing: [],
  };
}

/** Albumin-corrected total calcium in SI units: Ca (mmol/L) + 0.02 * (40 - Albumin (g/L)). */
export function calculateCorrectedCalciumSi({
  calciumMmol, albuminGL, calciumUnit = 'mmol/L', albuminUnit = 'g/L', calciumDate, albuminDate,
} = {}) {
  const missing = [];
  const ca = Number(calciumMmol);
  const alb = Number(albuminGL);
  if (!isNumber(ca) || ca < 0.5 || ca > 6) missing.push('calcium-invalid');
  if (!isNumber(alb) || alb < 5 || alb > 80) missing.push('albumin-invalid');
  if (!unitIsMmolar(calciumUnit)) missing.push('calcium-unit-unsupported');
  if (!unitIsGramsPerLitre(albuminUnit)) missing.push('albumin-unit-unsupported');
  const caDate = asDateOnly(calciumDate);
  if (!caDate) missing.push('calcium-date-required');
  const albDate = asDateOnly(albuminDate);
  if (!albDate) missing.push('albumin-date-required');
  if (missing.length) return { value: null, unit: 'mmol/L', missing };
  return {
    value: round2(ca + 0.02 * (40 - alb)),
    unit: 'mmol/L',
    details: { calciumMmol: ca, albuminGL: alb, calciumDate: caDate, albuminDate: albDate },
    missing: [],
  };
}

/** FIB-4 liver fibrosis screening index: (Age * AST) / (Platelets * sqrt(ALT)). */
export function calculateFib4({
  age, astUL, altUL, platelets10e9L, astUnit = 'U/L', altUnit = 'U/L', plateletsUnit = 'x10^9/L',
  astDate, altDate, pltDate,
} = {}) {
  const missing = [];
  if (!Number.isInteger(age) || age < 18 || age > 120) missing.push('age-invalid');
  const ast = Number(astUL);
  const alt = Number(altUL);
  const plt = Number(platelets10e9L);
  if (!isNumber(ast) || ast < 1 || ast > 5000) missing.push('ast-invalid');
  if (!isNumber(alt) || alt < 1 || alt > 5000) missing.push('alt-invalid');
  if (!isNumber(plt) || plt < 5 || plt > 2000) missing.push('platelets-invalid');
  if (!unitIsEnzymeUL(astUnit)) missing.push('ast-unit-unsupported');
  if (!unitIsEnzymeUL(altUnit)) missing.push('alt-unit-unsupported');
  if (!unitIsPlatelets10e9L(plateletsUnit)) missing.push('platelets-unit-unsupported');
  if (!asDateOnly(astDate)) missing.push('ast-date-required');
  if (!asDateOnly(altDate)) missing.push('alt-date-required');
  if (!asDateOnly(pltDate)) missing.push('platelets-date-required');
  if (missing.length) return { value: null, category: null, missing };
  const value = round2((age * ast) / (plt * Math.sqrt(alt)));
  const lowCutoff = age >= 65 ? 2.0 : 1.3;
  const category = value < lowCutoff ? 'low' : value > 2.67 ? 'high' : 'indeterminate';
  return { value, category, ageAdjustedCutoff: age >= 65, missing: [] };
}

/** Estimated average glucose (mmol/L) from HbA1c (%): 1.59 * HbA1c - 2.59 (ADAG SI). */
export function calculateEstimatedAvgGlucose({ hba1cPct, hba1cUnit = '%', collectedOn } = {}) {
  const missing = [];
  const a1c = Number(hba1cPct);
  if (!isNumber(a1c) || a1c < 2 || a1c > 25) missing.push('hba1c-invalid');
  if (!unitIsPercent(hba1cUnit)) missing.push('hba1c-unit-unsupported');
  const date = asDateOnly(collectedOn);
  if (!date) missing.push('hba1c-date-required');
  if (missing.length) return { value: null, unit: 'mmol/L', hba1cPct: null, collectedOn: null, missing };
  return { value: round1(1.59 * a1c - 2.59), unit: 'mmol/L', hba1cPct: a1c, collectedOn: date, missing: [] };
}

/** Katz SI glucose-corrected sodium (mmol/L) when glucose > 10 mmol/L: Na + 0.3 * (Glucose - 5.5). */
export function calculateCorrectedSodium({
  sodiumMmol, glucoseMmol, sodiumUnit = 'mmol/L', glucoseUnit = 'mmol/L', sodiumDate, glucoseDate,
} = {}) {
  const missing = [];
  const na = Number(sodiumMmol);
  const glu = Number(glucoseMmol);
  if (!isNumber(na) || na < 90 || na > 200) missing.push('sodium-invalid');
  if (!isNumber(glu) || glu < 1 || glu > 80) missing.push('glucose-invalid');
  if (!unitIsMmolar(sodiumUnit)) missing.push('sodium-unit-unsupported');
  if (!unitIsMmolar(glucoseUnit)) missing.push('glucose-unit-unsupported');
  const naDate = asDateOnly(sodiumDate);
  if (!naDate) missing.push('sodium-date-required');
  const gluDate = asDateOnly(glucoseDate);
  if (!gluDate) missing.push('glucose-date-required');
  if (!missing.length && glu <= 10) missing.push('glucose-not-hyperglycemic');
  if (missing.length) return { value: null, unit: 'mmol/L', missing };
  return {
    value: round1(na + 0.3 * (glu - 5.5)),
    unit: 'mmol/L',
    details: { sodiumMmol: na, glucoseMmol: glu, sodiumDate: naDate, glucoseDate: gluDate },
    missing: [],
  };
}

// Framingham age bands, points and risk tables. This is a transcription of the published Framingham
// 10-year CHD points table; it has NOT been independently validated against a primary source in this
// repository and no qualified clinical reviewer has signed it. It is therefore never emitted as a
// percentage by default: the pharmacist must explicitly acknowledge the transcribed model for the
// case, and the label always names the model, its horizon and its limits.
export const FRS_MODEL = Object.freeze({
  id: 'framingham-10y-chd-points',
  name: 'Framingham 10-year CHD risk (points table)',
  horizonYears: 10,
  verified: false,
  limitations: [
    'transcribed-not-independently-validated',
    'chd-endpoint-not-total-cvd',
    'age-20-79-only',
    'untreated-or-treated-sbp-required',
    'not-a-treatment-decision',
  ],
});
const FRS_AGE_BANDS = [[20, 34], [35, 39], [40, 44], [45, 49], [50, 54], [55, 59], [60, 64], [65, 69], [70, 74], [75, 79]];
const FRS_AGE_POINTS_MALE = [-9, -4, 0, 3, 6, 8, 10, 11, 12, 13];
const FRS_AGE_POINTS_FEMALE = [-7, -3, 0, 3, 6, 8, 10, 12, 14, 16];
const FRS_CHOL_POINTS_MALE = [
  [[0, 159, 0], [160, 199, 4], [200, 239, 7], [240, 279, 9], [280, 999, 11]],
  [[0, 159, 0], [160, 199, 3], [200, 239, 5], [240, 279, 6], [280, 999, 8]],
  [[0, 159, 0], [160, 199, 2], [200, 239, 3], [240, 279, 4], [280, 999, 5]],
  [[0, 159, 0], [160, 199, 1], [200, 239, 1], [240, 279, 2], [280, 999, 3]],
  [[0, 159, 0], [160, 199, 0], [200, 239, 0], [240, 279, 1], [280, 999, 1]],
];
const FRS_CHOL_POINTS_FEMALE = [
  [[0, 159, 0], [160, 199, 4], [200, 239, 8], [240, 279, 11], [280, 999, 13]],
  [[0, 159, 0], [160, 199, 3], [200, 239, 6], [240, 279, 8], [280, 999, 10]],
  [[0, 159, 0], [160, 199, 2], [200, 239, 4], [240, 279, 5], [280, 999, 7]],
  [[0, 159, 0], [160, 199, 1], [200, 239, 2], [240, 279, 3], [280, 999, 4]],
  [[0, 159, 0], [160, 199, 1], [200, 239, 1], [240, 279, 2], [280, 999, 2]],
];
const FRS_HDL_POINTS = [[60, 999, -1], [50, 59, 0], [40, 49, 1], [0, 39, 2]];
const FRS_SBP_POINTS = {
  male: {
    treated: [[0, 119, 0], [120, 129, 1], [130, 139, 2], [140, 159, 2], [160, 999, 3]],
    untreated: [[0, 119, 0], [120, 129, 0], [130, 139, 1], [140, 159, 1], [160, 999, 2]],
  },
  female: {
    treated: [[0, 119, 0], [120, 129, 3], [130, 139, 4], [140, 159, 5], [160, 999, 6]],
    untreated: [[0, 119, 0], [120, 129, 1], [130, 139, 2], [140, 159, 3], [160, 999, 4]],
  },
};
const FRS_SMOKER_POINTS = {
  male: [8, 8, 5, 5, 3, 3, 1, 1, 1, 1],
  female: [9, 9, 7, 7, 4, 4, 2, 2, 1, 1],
};
const FRS_RISK_MALE = [[0, 1], [4, 1], [5, 2], [6, 2], [7, 3], [8, 4], [9, 5], [10, 6], [11, 8], [12, 10], [13, 12], [14, 16], [15, 20], [16, 25], [17, 30]];
const FRS_RISK_FEMALE = [[8, 1], [12, 1], [13, 2], [14, 2], [15, 3], [16, 4], [17, 5], [18, 6], [19, 8], [20, 11], [21, 14], [22, 17], [23, 22], [24, 27], [25, 30]];

const bandIndex = (index) => (index <= 1 ? 0 : index <= 3 ? 1 : index <= 5 ? 2 : index <= 7 ? 3 : 4);
// Returns null on a gap instead of silently scoring zero: a missing table interval must make the
// estimate unavailable, never look like a low-risk result.
const pointsForRange = (value, ranges) => ranges.find(([min, max]) => value >= min && value <= max)?.[2] ?? null;

export function frsCategory(score) {
  if (!isNumber(score)) return null;
  return score >= 20 ? 'high' : score >= 10 ? 'intermediate' : 'low';
}

/**
 * Framingham 10-year cardiovascular risk (%). Total cholesterol and HDL are mmol/L and converted to
 * mg/dL with the table's own factor (38.67). Every used value must be dated: an undated result is
 * refused rather than assumed current.
 */
export function calculateFrs({
  age, sex, cholTotalMmol, hdlMmol, ldlMmol = null, sbp, smoker, treatedHta,
  cholDate, hdlDate, bpDate, modelAcknowledged = false,
} = {}) {
  const missing = [];
  // The transcribed table is not a validated local model. Without an explicit staff acknowledgement
  // the only safe output is "unavailable" with its reason, never a percentage.
  if (modelAcknowledged !== true) {
    return { score: null, category: null, points: null, missing: ['model-not-acknowledged'], model: FRS_MODEL };
  }
  const index = Number.isInteger(age) ? FRS_AGE_BANDS.findIndex(([low, high]) => age >= low && age <= high) : -1;
  if (index < 0) missing.push('age-out-of-band');
  if (sex !== 'female' && sex !== 'male') missing.push('sex-required');
  const chol = Number(cholTotalMmol);
  if (!isNumber(chol) || chol < 1 || chol > 20) missing.push('cholesterol-invalid');
  const hdl = Number(hdlMmol);
  if (!isNumber(hdl) || hdl < 0.1 || hdl > 5) missing.push('hdl-invalid');
  const systolic = Number(sbp);
  if (!isNumber(systolic) || systolic < 60 || systolic > 260) missing.push('sbp-invalid');
  if (typeof smoker !== 'boolean') missing.push('smoking-required');
  if (typeof treatedHta !== 'boolean') missing.push('hta-treatment-required');
  const cholDay = asDateOnly(cholDate);
  if (!cholDay) missing.push('cholesterol-date-required');
  const hdlDay = asDateOnly(hdlDate);
  if (!hdlDay) missing.push('hdl-date-required');
  const bpDay = asDateOnly(bpDate);
  if (!bpDay) missing.push('bp-date-required');
  if (missing.length) {
    return { score: null, category: null, points: null, missing, model: FRS_MODEL };
  }

  // The table's intervals are integer mg/dL bands. Rounding the converted values is part of the
  // lookup contract: 6.2 mmol/L is 239.75 mg/dL and belongs to the 240–279 band, not to a gap
  // between 239 and 240 where a raw comparison would score zero points.
  const cholMg = Math.round(chol * 38.67);
  const hdlMg = Math.round(hdl * 38.67);
  const sbpMg = Math.round(systolic);
  const male = sex === 'male';
  const band = bandIndex(index);
  const cholPoints = pointsForRange(cholMg, (male ? FRS_CHOL_POINTS_MALE : FRS_CHOL_POINTS_FEMALE)[band]);
  const hdlPoints = pointsForRange(hdlMg, FRS_HDL_POINTS);
  const sbpPoints = pointsForRange(sbpMg, FRS_SBP_POINTS[sex][treatedHta ? 'treated' : 'untreated']);
  if (cholPoints === null || hdlPoints === null || sbpPoints === null) {
    return { score: null, category: null, points: null, missing: ['table-gap'], model: FRS_MODEL };
  }
  let points = (male ? FRS_AGE_POINTS_MALE : FRS_AGE_POINTS_FEMALE)[index];
  points += cholPoints;
  points += hdlPoints;
  points += sbpPoints;
  if (smoker) points += FRS_SMOKER_POINTS[sex][index];

  const table = male ? FRS_RISK_MALE : FRS_RISK_FEMALE;
  let score = points < table[0][0] ? 1 : 30;
  for (const [threshold, risk] of table) if (points >= threshold) score = risk;
  const ldl = Number(ldlMmol);
  return {
    score,
    category: frsCategory(score),
    points,
    missing: [],
    model: FRS_MODEL,
    details: {
      age, sex, ageBand: index, points, cholTotalMmol: chol, hdlMmol: hdl,
      ldlMmol: isNumber(ldl) && ldl > 0 ? ldl : null,
      cholMg, hdlMg, sbp: sbpMg, smoker, treatedHta,
      cholDate: cholDay, hdlDate: hdlDay, bpDate: bpDay, table: 'framingham-10y',
    },
  };
}

// ---- stored rows -> dashboard markers ----

const latestBy = (rows, dateOf) => rows
  .filter((row) => row && row.availability !== 'not-available' && row.availability !== 'not-checked')
  .sort((left, right) => String(dateOf(right) ?? '').localeCompare(String(dateOf(left) ?? '')))[0] ?? null;

const numericValue = (row) => {
  if (!row || row.value === null || row.value === undefined || typeof row.value === 'boolean') return null;
  const raw = String(row.value).trim();
  if (!raw) return null;
  const value = Number(raw.replace(',', '.'));
  return isNumber(value) ? value : null;
};

function labNumber(labs, analyteCode, { unitCheck = null } = {}) {
  const matches = (Array.isArray(labs) ? labs : []).filter((row) => {
    const definition = labDefinition(row?.analyte);
    if (!definition || definition.id !== analyteCode) return false;
    if (numericValue(row) === null) return false;
    return unitCheck ? unitCheck(row.unit) : true;
  });
  const latest = latestBy(matches, (row) => row.collectedOn);
  if (!latest) return null;
  return {
    value: numericValue(latest),
    unit: latest.unit ?? '',
    collectedOn: asDateOnly(latest.collectedOn),
    referenceRange: latest.referenceRange ?? null,
    availability: latest.availability ?? 'available',
  };
}

const BLOOD_PRESSURE_KIND = 'blood-pressure';

// A positive finite weight/height, or null. Stored private answers may arrive as strings.
const positiveNumber = (value) => {
  const number = Number(value);
  return isNumber(number) && number > 0 ? number : null;
};

/**
 * Dashboard metrics for one case from stored rows only. A refused input leaves the metric `null` with
 * its reason instead of a guessed value.
 */
export function computeDashboardMetrics({ form, clinical = {}, now = new Date() } = {}) {
  const identity = form?.identity ?? {};
  const answers = form?.answers ?? {};
  const meta = clinical ?? {};
  const techComp = meta.techComplements && typeof meta.techComplements === 'object' ? meta.techComplements : {};
  const age = calculateAge(identity.dateOfBirth, now);
  const sex = identity.sex === 'female' || identity.sex === 'male' ? identity.sex : null;
  const weightKg = positiveNumber(meta.techBiometrics?.weightKg) ?? positiveNumber(identity.weightKg);
  const heightCm = positiveNumber(meta.techBiometrics?.heightCm) ?? positiveNumber(identity.heightCm);
  const bmi = calculateBmi({ weightKg, heightCm, age });
  const ibw = calculateIdealAndAdjustedWeight({ age, sex, weightKg, heightCm });
  const bsa = calculateBsaMosteller({ weightKg, heightCm });

  const vitals = Array.isArray(meta.vitals) ? meta.vitals : [];
  const labs = Array.isArray(meta.labs) ? meta.labs : [];

  const creatinine = labNumber(labs, 'creatinine', { unitCheck: unitIsUmolar });
  const clcr = calculateClCr({
    age, sex, weightKg, creatinineUmol: creatinine?.value,
    creatinineUnit: creatinine?.unit ?? 'umol/L', collectedOn: creatinine?.collectedOn,
  });
  const clcrAdjusted = ibw.isObeseOver120Pct && ibw.adjBwKg
    ? calculateClCr({
      age, sex, weightKg: ibw.adjBwKg, creatinineUmol: creatinine?.value,
      creatinineUnit: creatinine?.unit ?? 'umol/L', collectedOn: creatinine?.collectedOn,
    })
    : { value: null, unit: 'mL/min', missing: ['not-applicable'] };
  const egfrCkdEpi = calculateEgfrCkdEpi2021({
    age, sex, creatinineUmol: creatinine?.value,
    creatinineUnit: creatinine?.unit ?? 'umol/L', collectedOn: creatinine?.collectedOn,
  });

  const labDfgeRaw = labNumber(labs, 'dfge');
  const labDfge = labDfgeRaw && labDfgeRaw.value > 0 && labDfgeRaw.value <= 200 ? labDfgeRaw : null;
  const dfge = labDfge
    ? { value: labDfge.value, unit: labDfge.unit || 'mL/min/1.73m2', collectedOn: labDfge.collectedOn }
    : { value: null, unit: 'mL/min/1.73m2', missing: ['dfge-missing'] };
  const ckdStage = ckdStageFromEgfr(egfrCkdEpi.value ?? dfge.value);

  const chol = labNumber(labs, 'chol_total', { unitCheck: unitIsMmolar });
  const hdl = labNumber(labs, 'hdl', { unitCheck: unitIsMmolar });
  const ldl = labNumber(labs, 'ldl', { unitCheck: unitIsMmolar });
  const nonHdlComputed = calculateNonHdl({
    cholTotalMmol: chol?.value, hdlMmol: hdl?.value,
    cholUnit: chol?.unit ?? 'mmol/L', hdlUnit: hdl?.unit ?? 'mmol/L',
    cholDate: chol?.collectedOn, hdlDate: hdl?.collectedOn,
  });
  const labNonHdl = nonHdlComputed.value === null ? labNumber(labs, 'non_hdl', { unitCheck: unitIsMmolar }) : null;
  const nonHdl = nonHdlComputed.value !== null
    ? nonHdlComputed
    : labNonHdl
      ? { value: labNonHdl.value, cholHdlRatio: null, unit: 'mmol/L', collectedOn: labNonHdl.collectedOn, missing: [] }
      : nonHdlComputed;

  const latestBp = latestBy(vitals.filter((row) => row?.kind === BLOOD_PRESSURE_KIND
    && Number(row.sbp) >= 60 && Number(row.sbp) <= 260), (row) => row.measuredOn);
  const map = latestBp
    ? calculateMap({ sbp: latestBp.sbp, dbp: latestBp.dbp, measuredOn: latestBp.measuredOn })
    : { value: null, pulsePressure: null, unit: 'mmHg', measuredOn: null, missing: ['bp-missing'] };

  const ca = labNumber(labs, 'ca', { unitCheck: unitIsMmolar });
  const alb = labNumber(labs, 'albumine', { unitCheck: unitIsGramsPerLitre });
  const correctedCalcium = calculateCorrectedCalciumSi({
    calciumMmol: ca?.value, albuminGL: alb?.value,
    calciumUnit: ca?.unit ?? 'mmol/L', albuminUnit: alb?.unit ?? 'g/L',
    calciumDate: ca?.collectedOn, albuminDate: alb?.collectedOn,
  });

  const ast = labNumber(labs, 'ast', { unitCheck: unitIsEnzymeUL });
  const alt = labNumber(labs, 'alt', { unitCheck: unitIsEnzymeUL });
  const plt = labNumber(labs, 'plt', { unitCheck: unitIsPlatelets10e9L });
  const fib4 = calculateFib4({
    age, astUL: ast?.value, altUL: alt?.value, platelets10e9L: plt?.value,
    astUnit: ast?.unit ?? 'U/L', altUnit: alt?.unit ?? 'U/L', plateletsUnit: plt?.unit ?? 'x10^9/L',
    astDate: ast?.collectedOn, altDate: alt?.collectedOn, pltDate: plt?.collectedOn,
  });

  const hba1c = labNumber(labs, 'hba1c', { unitCheck: unitIsPercent });
  const eag = calculateEstimatedAvgGlucose({
    hba1cPct: hba1c?.value, hba1cUnit: hba1c?.unit ?? '%', collectedOn: hba1c?.collectedOn,
  });

  const na = labNumber(labs, 'na', { unitCheck: unitIsMmolar });
  const gluBio = labNumber(labs, 'glucose', { unitCheck: unitIsMmolar });
  const gluDiab = labNumber(labs, 'glycemie', { unitCheck: unitIsMmolar });
  const latestGlucose = latestBy([gluBio, gluDiab].filter(Boolean), (row) => row.collectedOn);
  const correctedSodium = calculateCorrectedSodium({
    sodiumMmol: na?.value, glucoseMmol: latestGlucose?.value,
    sodiumUnit: na?.unit ?? 'mmol/L', glucoseUnit: latestGlucose?.unit ?? 'mmol/L',
    sodiumDate: na?.collectedOn, glucoseDate: latestGlucose?.collectedOn,
  });

  // Smoking flows from Validation Tech / ATP complements or the patient form (or explicit boolean
  // if provided). Both explicit FRS acknowledgement and treatedHta status are required before
  // emitting a percentage from the unvalidated transcribed CHD table.
  const smokingChoice = techComp.smoking ?? answers.smoking;
  const smoker = techComp.smoking === 'yes' ? true
    : (techComp.smoking === 'no' || techComp.smoking === 'former') ? false
      : typeof meta.evaluation?.smoker === 'boolean' ? meta.evaluation.smoker
        : smokingChoice === 'yes' ? true
          : (smokingChoice === 'no' || smokingChoice === 'former') ? false : null;
  const treatedHta = typeof meta.evaluation?.treatedHta === 'boolean' ? meta.evaluation.treatedHta : null;

  const frs = calculateFrs({
    age, sex, cholTotalMmol: chol?.value, hdlMmol: hdl?.value, ldlMmol: ldl?.value,
    sbp: latestBp ? Number(latestBp.sbp) : null, smoker, treatedHta,
    cholDate: chol?.collectedOn, hdlDate: hdl?.collectedOn, bpDate: latestBp?.measuredOn,
    modelAcknowledged: meta.evaluation?.frsModelAcknowledged === true,
  });

  return {
    age, sex, weightKg, heightCm, bmi, ibw, bsa,
    clcr, clcrAdjusted, dfge, egfrCkdEpi, ckdStage,
    frs, nonHdl, map, correctedCalcium, fib4, eag, correctedSodium,
  };
}

// ---- zero-PII projections ----

const PII_PLACEHOLDER = '[retiré]';
const PII_ESCAPE = /[.*+?^${}()|[\]\\]/gu;
const PII_RULES = [
  // RAMQ: four letters then two groups of four digits, with or without spaces.
  /\b[A-Za-z]{4}\s*\d{4}\s*\d{4}\b/g,
  // North-American phone numbers, with or without separators and country code.
  /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g,
  // E-mail addresses.
  /\S+@\S+\.\S+/g,
  // Québec postal code (A1A 1A1).
  /\b[A-Za-z]\d[A-Za-z]\s?\d[A-Za-z]\d\b/g,
];

const textValue = (value) => (value === undefined || value === null ? '' : String(value));

const replaceAllInsensitive = (text, needle) => {
  if (typeof needle !== 'string') return text;
  const trimmed = needle.trim();
  if (trimmed.length < 2) return text;
  const escaped = trimmed.replace(PII_ESCAPE, '\\$&');
  if (trimmed.length === 2 && /^\p{L}{2}$/u.test(trimmed)) {
    const title = trimmed[0].toLocaleUpperCase('fr-CA') + trimmed[1].toLocaleLowerCase('fr-CA');
    const upper = trimmed.toLocaleUpperCase('fr-CA');
    const pat = `${title.replace(PII_ESCAPE, '\\$&')}|${upper.replace(PII_ESCAPE, '\\$&')}`;
    return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${pat})(?![\\p{L}\\p{N}])`, 'gu'), PII_PLACEHOLDER);
  }
  if (trimmed.length <= 3 && /^\p{L}+$/u.test(trimmed)) {
    return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), PII_PLACEHOLDER);
  }
  return text.replace(new RegExp(escaped, 'giu'), PII_PLACEHOLDER);
};

/**
 * Strip every known patient identifier from a free-text value.
 *
 * Exact stored identity strings are removed first (case-insensitive), then well-known identifier
 * shapes (RAMQ, phone, e-mail, Québec postal code). Registered identity values are always removed,
 * even when they appear inside a longer sentence. The output is not a proof of de-identification on
 * its own: only the whitelist around this helper keeps the brief structurally limited.
 */
export function scrubPotentialPii(text, identity = {}) {
  let value = textValue(text);
  if (!value) return '';
  const source = identity && typeof identity === 'object' ? identity : {};
  const exact = [
    source.firstName, source.lastName, source.fullName,
    source.phone, source.phoneAlt, source.email, source.ramq,
    source.address, source.postalCode,
  ];
  for (const candidate of exact) value = replaceAllInsensitive(value, candidate);
  // A phone number may also be written as a bare run of digits.
  for (const phone of [source.phone, source.phoneAlt]) {
    const digits = textValue(phone).replace(/\D/g, '');
    if (digits.length >= 7 && value.includes(digits)) value = value.split(digits).join(PII_PLACEHOLDER);
  }
  for (const rule of PII_RULES) value = value.replace(rule, PII_PLACEHOLDER);
  return value;
}

const monthOnly = (value) => {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})/.exec(value);
  return match ? `${match[1]}-${match[2]}` : null;
};

const cleanText = (value, identity) => {
  const scrubbed = scrubPotentialPii(value, identity);
  return scrubbed ? scrubbed : null;
};

const answeredPairs = (answers, keys) => {
  const value = {};
  for (const key of keys) {
    const entry = answers?.[key];
    if (entry === undefined || entry === null || entry === '') continue;
    value[key] = entry;
  }
  return value;
};

const briefVitals = (vitals) => (Array.isArray(vitals) ? vitals : []).map((row) => {
  const entry = { kind: typeof row?.kind === 'string' ? row.kind.slice(0, 40) : 'other' };
  const month = monthOnly(row?.measuredOn);
  if (month) entry.measuredOn = month;
  for (const key of ['sbp', 'dbp', 'pulse', 'glycemia']) {
    const raw = row?.[key];
    if (raw === null || raw === undefined || typeof raw === 'boolean' || String(raw).trim() === '') continue;
    const number = Number(String(raw).replace(',', '.'));
    if (isNumber(number) && number > 0) entry[key] = number;
  }
  return entry;
});

const briefLabs = (labs, identity) => (Array.isArray(labs) ? labs : []).map((row) => {
  const definition = labDefinition(row?.analyte);
  const availability = row?.availability === 'not-available' || row?.availability === 'not-checked'
    ? row.availability : 'available';
  const entry = {
    analyte: definition ? definition.id : (cleanText(row?.analyte, identity) ?? 'other'),
    availability,
  };
  if (availability === 'available') {
    const value = numericValue(row);
    if (value !== null) entry.value = value;
  }
  if (typeof row?.unit === 'string' && row.unit) entry.unit = row.unit.slice(0, 20);
  const month = monthOnly(row?.collectedOn);
  if (month) entry.collectedOn = month;
  return entry;
});

const pl67MissingItems = (pl67) => {
  const ids = new Set();
  for (const entries of Object.values(pl67?.lists ?? {})) {
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (entry?.state === 'missing' && typeof entry.id === 'string') ids.add(entry.id);
    }
  }
  (Array.isArray(pl67?.unresolvedQuestions) ? pl67.unresolvedQuestions : [])
    .forEach((_question, index) => ids.add(`question:${index}`));
  return [...ids].sort();
};

const pl67States = (pl67) => {
  const dimensions = {};
  for (const [id, entry] of Object.entries(pl67?.dimensions ?? {})) {
    // State code only: an operator-written reason is free text and never leaves the pharmacy.
    if (entry && typeof entry.state === 'string') dimensions[id] = entry.state;
  }
  return dimensions;
};

const followUpCounts = (followUps) => {
  const list = Array.isArray(followUps) ? followUps : [];
  return {
    total: list.length,
    pending: list.filter((entry) => entry?.status === 'pending').length,
    completed: list.filter((entry) => entry?.status === 'completed').length,
  };
};

const METRIC_KEYS = [
  'bmi', 'ibw', 'bsa', 'clcr', 'clcrAdjusted', 'dfge', 'egfrCkdEpi', 'ckdStage',
  'frs', 'nonHdl', 'map', 'correctedCalcium', 'fib4', 'eag', 'correctedSodium',
];

/**
 * Build the AI-facing brief for one case: structure and codes only, never an identifier.
 *
 * This is a structural whitelist, not a best-effort filter. Patient names, the RAMQ, dates of birth,
 * phones, e-mails, addresses and postal codes are not part of the output at all; the few free-text
 * patient statements that are useful (reason, product, onset, tried, labs) pass through the scrubber
 * first. Staff notes, transcripts and attachments are never read.
 */
export function buildZeroPiiAiBrief({
  caseCode, patientLinkId = null, form, clinical = {}, metrics = null, followUps = [],
} = {}) {
  const identity = form?.identity ?? {};
  const rawAnswers = form?.answers ?? {};
  const meta = clinical ?? {};
  const techComp = meta.techComplements && typeof meta.techComplements === 'object' ? meta.techComplements : {};
  const answers = { ...rawAnswers };
  for (const key of [
    'smoking', 'smokingAmount', 'alcohol', 'alcoholPerWeek',
    'otherPharmacy', 'otherPharmacyDetails', 'medsChanged', 'medsChangedDetails',
    'otcNatural', 'otcNaturalDetails',
  ]) {
    if (techComp[key] !== undefined && techComp[key] !== null && String(techComp[key]).trim() !== '') {
      answers[key] = techComp[key];
    }
  }
  const mergedAllergies = textValue(techComp.allergies).trim() ? techComp.allergies : identity.allergies;
  const mergedIntolerances = textValue(techComp.intolerances).trim() ? techComp.intolerances : identity.intolerances;
  const resolved = metrics ?? computeDashboardMetrics({ form, clinical: meta });

  const clinicalFlags = {
    allergiesPresent: Boolean(textValue(mergedAllergies).trim()),
    allergiesDetail: cleanText(mergedAllergies, identity),
    intolerancesPresent: Boolean(textValue(mergedIntolerances).trim()),
    pregnant: typeof identity.pregnant === 'string' ? identity.pregnant : null,
    breastfeeding: typeof identity.breastfeeding === 'string' ? identity.breastfeeding : null,
  };

  const structuredAnswers = answeredPairs(answers, [
    'forSelf', 'alreadyConsulted', 'familyDoctorAware', 'course', 'intensity',
    'smoking', 'alcohol', 'otherPharmacy', 'medsChanged', 'otcNatural',
  ]);
  for (const key of [
    'reason', 'product', 'onset', 'tried', 'labs',
    'smokingAmount', 'alcoholPerWeek', 'otherPharmacyDetails', 'medsChangedDetails', 'otcNaturalDetails',
  ]) {
    const cleaned = cleanText(answers[key], identity);
    if (cleaned) structuredAnswers[key] = cleaned;
  }

  const pl67Source = meta.pl67 ?? form?.pl67 ?? null;
  const pl67 = pl67Source && typeof pl67Source === 'object' ? {
    activityCategory: typeof pl67Source.activityCategory === 'string' ? pl67Source.activityCategory : null,
    serviceDate: asDateOnly(pl67Source.serviceDate),
    confirmed: pl67Source.confirmed === true,
    dimensions: pl67States(pl67Source),
    missingItems: pl67MissingItems(pl67Source),
  } : null;
  const interventionSource = meta.intervention ?? null;
  const intervention = interventionSource && typeof interventionSource === 'object' ? {
    actType: typeof interventionSource.actType === 'string' ? interventionSource.actType.slice(0, 60) : null,
    summary: cleanText(interventionSource.summary, identity),
  } : null;

  const metricsOut = {};
  for (const key of METRIC_KEYS) metricsOut[key] = resolved?.[key] ?? null;

  const brief = {
    format: 'pharmasoins-zero-pii-brief-v1',
    zeroPii: true,
    caseCode: typeof caseCode === 'string' ? caseCode : null,
    patientLinkId: typeof patientLinkId === 'string' ? patientLinkId : null,
    age: resolved?.age ?? null,
    sex: resolved?.sex ?? null,
    intent: typeof (form?.intent ?? form?.reportedIntent) === 'string'
      ? (form.intent ?? form.reportedIntent) : null,
    weightKg: resolved?.weightKg ?? null,
    heightCm: resolved?.heightCm ?? null,
    metrics: metricsOut,
    clinical: clinicalFlags,
    answers: structuredAnswers,
    vitals: briefVitals(meta.vitals),
    labs: briefLabs(meta.labs, identity),
    pl67,
    intervention,
    followUpSummary: followUpCounts(followUps),
  };
  brief.text = formatZeroPiiAiBriefText(brief);
  return brief;
}

const briefNumber = (entry, unit) => {
  if (!entry || entry.value === null || entry.value === undefined) return 'non disponible';
  const suffix = typeof unit === 'string' && unit ? ` ${unit}` : '';
  return `${entry.value}${suffix}`;
};

const pairText = (pair) => {
  if (!pair || !pair.value) return '';
  return `${pair.value}${pair.unit ? ` ${pair.unit}` : ''}${pair.category ? ` (${pair.category})` : ''}`;
};

/**
 * Render a brief as prompt-ready text. Every value comes from `buildZeroPiiAiBrief`, so nothing here
 * can reintroduce an identifier; the helper is exported so a caller can format a stored brief.
 */
export function formatZeroPiiAiBriefText(brief = {}) {
  const lines = [];
  const add = (label, value) => {
    if (value === null || value === undefined || value === '') return;
    lines.push(`${label}: ${value}`);
  };
  lines.push('Pharmasoins — brief IA sans données identifiantes (v1)');
  add('Dossier', brief.caseCode);
  add('Lien patient', brief.patientLinkId);
  add('Profil', [
    brief.age === null || brief.age === undefined ? null : `${brief.age} ans`,
    brief.sex ? `sexe=${brief.sex}` : null,
    brief.weightKg ? `poids=${brief.weightKg} kg` : null,
    brief.heightCm ? `taille=${brief.heightCm} cm` : null,
  ].filter(Boolean).join(' | '));
  add('Intention', brief.intent);

  const metrics = brief.metrics ?? {};
  add('IMC', pairText(metrics.bmi));
  if (metrics.ibw?.value) {
    add('Poids idéal (Devine)', `${metrics.ibw.value} kg${metrics.ibw.adjBwKg ? ` | ajusté ${metrics.ibw.adjBwKg} kg` : ''}`);
  }
  add('BSA (Mosteller)', metrics.bsa?.value ? `${metrics.bsa.value} m2` : null);
  add('ClCr (Cockcroft-Gault)', briefNumber(metrics.clcr, metrics.clcr?.unit));
  if (metrics.clcrAdjusted?.value) add('ClCr (poids ajusté)', `${metrics.clcrAdjusted.value} ${metrics.clcrAdjusted.unit}`);
  add('DFGe déclaré', briefNumber(metrics.dfge, metrics.dfge?.unit));
  add('DFGe CKD-EPI 2021', metrics.egfrCkdEpi?.value !== null && metrics.egfrCkdEpi?.value !== undefined
    ? `${metrics.egfrCkdEpi.value} ${metrics.egfrCkdEpi.unit}${metrics.ckdStage ? ` (${metrics.ckdStage})` : ''}`
    : 'non disponible');
  const frs = metrics.frs;
  add('FRS 10 ans', frs && frs.score !== null && frs.score !== undefined
    ? `${frs.score} % (${frs.category})` : 'non disponible');
  if (metrics.nonHdl?.value !== null && metrics.nonHdl?.value !== undefined) {
    add('Non-HDL', `${metrics.nonHdl.value} mmol/L${metrics.nonHdl.cholHdlRatio ? ` | ratio ${metrics.nonHdl.cholHdlRatio}` : ''}`);
  }
  if (metrics.map?.value) add('PAM', `${metrics.map.value} mmHg (PP ${metrics.map.pulsePressure} mmHg)`);
  if (metrics.correctedCalcium?.value) add('Calcium corrigé', `${metrics.correctedCalcium.value} mmol/L`);
  if (metrics.fib4?.value !== null && metrics.fib4?.value !== undefined) add('FIB-4', `${metrics.fib4.value} (${metrics.fib4.category})`);
  if (metrics.eag?.value) add('Glycémie moyenne estimée', `${metrics.eag.value} mmol/L`);
  if (metrics.correctedSodium?.value) add('Sodium corrigé', `${metrics.correctedSodium.value} mmol/L`);

  const clinical = brief.clinical ?? {};
  const flags = [
    `allergies=${clinical.allergiesPresent ? 'oui' : 'non'}`,
    `intolérances=${clinical.intolerancesPresent ? 'oui' : 'non'}`,
    clinical.pregnant ? `grossesse=${clinical.pregnant}` : null,
    clinical.breastfeeding ? `allaitement=${clinical.breastfeeding}` : null,
  ].filter(Boolean);
  add('Clinique', flags.join(' | '));
  add('Détail allergies', clinical.allergiesDetail);

  const answers = brief.answers ?? {};
  if (Object.keys(answers).length) {
    lines.push('Réponses structurées:');
    for (const [key, value] of Object.entries(answers)) lines.push(`- ${key}: ${textValue(value)}`);
  }
  if (Array.isArray(brief.vitals) && brief.vitals.length) {
    lines.push('Signes vitaux:');
    for (const vital of brief.vitals) {
      const parts = [vital.kind];
      if (vital.sbp !== undefined) parts.push(`TA ${vital.sbp}${vital.dbp !== undefined ? `/${vital.dbp}` : ''}`);
      if (vital.pulse !== undefined) parts.push(`pouls ${vital.pulse}`);
      if (vital.glycemia !== undefined) parts.push(`glycémie ${vital.glycemia} mmol/L`);
      if (vital.measuredOn) parts.push(vital.measuredOn);
      lines.push(`- ${parts.join(' — ')}`);
    }
  }
  if (Array.isArray(brief.labs) && brief.labs.length) {
    lines.push('Laboratoires:');
    for (const row of brief.labs) {
      const value = row.value === undefined ? row.availability : `${row.value} ${row.unit ?? ''}`.trim();
      lines.push(`- ${row.analyte}: ${value}${row.collectedOn ? ` (${row.collectedOn})` : ''} [${row.availability}]`);
    }
  }
  if (brief.pl67) {
    const pl67 = brief.pl67;
    add('PL67', [
      pl67.activityCategory ? `activité=${pl67.activityCategory}` : null,
      pl67.serviceDate ? `date=${pl67.serviceDate}` : null,
      `confirmé=${pl67.confirmed ? 'oui' : 'non'}`,
      pl67.missingItems.length ? `manquants=${pl67.missingItems.join(',')}` : null,
    ].filter(Boolean).join(' | '));
    const dimensions = Object.entries(pl67.dimensions ?? {});
    if (dimensions.length) lines.push(`- dimensions: ${dimensions.map(([id, state]) => `${id}=${state}`).join(' | ')}`);
  }
  if (brief.intervention) {
    add('Intervention', [
      brief.intervention.actType ? `acte=${brief.intervention.actType}` : null,
      brief.intervention.summary ?? null,
    ].filter(Boolean).join(' | '));
  }
  const followUps = brief.followUpSummary ?? {};
  add('Suivis', `total=${followUps.total ?? 0} | en cours=${followUps.pending ?? 0} | terminés=${followUps.completed ?? 0}`);
  return lines.join('\n').trim();
}

// The subset of `kg/schema/pharmagent.context.jsonld` these projections use. Kept inline so the
// runtime copy is self-contained and identical in Node, the Worker and the browser.
export const PHARMAGENT_CONTEXT = Object.freeze({
  pharm: 'https://aipharmagent.com/ontology#',
  schema: 'https://schema.org/',
  dcterms: 'http://purl.org/dc/terms/',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  id: '@id',
  type: '@type',
  name: 'schema:name',
  description: 'schema:description',
  title: 'dcterms:title',
  needsHumanReview: 'pharm:needsHumanReview',
  reviewStatus: 'pharm:reviewStatus',
  publishStatus: 'pharm:publishStatus',
});

const LAB_ANALYTE_CODES = new Set(LAB_PANELS.flatMap((panel) => panel.labs.map((entry) => entry.id)));

/**
 * De-identified JSON-LD projection for the dashboard's local case document.
 *
 * Only codes, counts, categories and booleans are projected: no name, no RAMQ, no date of birth, no
 * phone, no address, no free text. `publishStatus` stays `local_only` — nothing is exported here.
 */
export function projectDashboardCaseJsonLd({
  caseCode, patientLinkId = null, pharmacyId = 'local', form, status, approach = 'web',
  urgency = 'non-urgent', workflowSteps = {}, clinical = {}, metrics = null, followUps = [],
  updatedAt = null, createdAt = null,
} = {}) {
  const meta = clinical ?? {};
  const resolved = metrics ?? computeDashboardMetrics({ form, clinical: meta });
  const answers = form?.answers ?? {};
  const answeredQuestionCodes = Object.entries(answers)
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
    .map(([key]) => key);
  const workflowStages = Object.entries(workflowSteps ?? {})
    .filter(([, done]) => done === true || done === 'done' || done === 'completed')
    .map(([stage]) => stage);
  const labAnalyteCodes = [...new Set((Array.isArray(meta.labs) ? meta.labs : [])
    .map((row) => labDefinition(row?.analyte)?.id)
    .filter((code) => typeof code === 'string' && LAB_ANALYTE_CODES.has(code)))].sort();
  const pl67 = meta.pl67 && typeof meta.pl67 === 'object' ? meta.pl67 : {};
  const vitals = Array.isArray(meta.vitals) ? meta.vitals : [];
  const intent = form?.intent ?? form?.reportedIntent ?? null;

  const entity = {
    '@id': `https://aipharmagent.com/ka/consultation/${encodeURIComponent(pharmacyId)}/${encodeURIComponent(caseCode)}`,
    '@type': 'pharm:ClinicalCase',
    'pharm:caseCode': caseCode,
    ...(typeof patientLinkId === 'string' && patientLinkId ? { 'pharm:patientLinkId': patientLinkId } : {}),
    'pharm:dkgUal': null,
    'pharm:status': typeof status === 'string' ? status : 'draft',
    'pharm:approach': approach,
    'pharm:urgency': urgency,
    'pharm:intent': typeof intent === 'string' ? intent : null,
    'pharm:workflowStages': workflowStages,
    'pharm:answeredQuestionCodes': answeredQuestionCodes,
    'pharm:clinicalMarkers': {
      hasVitals: vitals.length > 0,
      labAnalyteCodes,
      bmiCategory: resolved?.bmi?.category ?? null,
      clcrCalculated: resolved?.clcr?.value !== null && resolved?.clcr?.value !== undefined,
      egfrCalculated: resolved?.egfrCkdEpi?.value !== null && resolved?.egfrCkdEpi?.value !== undefined,
      frsCategory: resolved?.frs?.category ?? null,
      pl67Activity: typeof pl67.activityCategory === 'string' ? pl67.activityCategory : null,
      pl67Confirmed: pl67.confirmed === true,
    },
    'pharm:followUpCount': Array.isArray(followUps) ? followUps.length : 0,
    needsHumanReview: true,
    reviewStatus: 'human_review',
    publicationStatus: 'automatically curated; not human verified',
    humanVerification: 'not-human-verified',
    publishStatus: 'local_only',
    'dcterms:created': typeof createdAt === 'string' ? createdAt : null,
    'dcterms:modified': typeof updatedAt === 'string' ? updatedAt : null,
  };

  return { '@context': PHARMAGENT_CONTEXT, '@graph': [entity] };
}

// ---- local pharmacy copy (PHI by design; never an AI/export payload) ----

const valueOr = (value, fallback) => (value === undefined || value === null || value === '' ? fallback : String(value));

const FR_SEX_LABELS = Object.freeze({
  female: 'Féminin',
  male: 'Masculin',
  other: 'Autre',
});

const FR_INTENT_LABELS = Object.freeze({
  consultation: 'Consultation',
  symptoms: 'Symptômes',
  renewal: 'Renouvellement',
  'chronic-followup': 'Suivi chronique',
  prevention: 'Prévention',
  vaccination: 'Vaccination',
  cou: 'Contraception orale d’urgence (COU)',
  voyage: 'Santé voyage',
  travel: 'Santé voyage',
  'nouveau-dossier': 'Nouveau dossier',
  'new-rx': 'Nouveau dossier',
  other: 'Autre',
});

const FR_ACT_LABELS = Object.freeze({
  consultation: 'Consultation pharmacien',
  adaptation: 'Ajustement / modification de thérapie',
  prolongation: 'Prolongation d’ordonnance',
  'minor-ailment': 'Condition mineure / prophylaxie',
  'otc-recommendation': 'Recommandation MVL / mesures non pharmacologiques',
  referral: 'Orientation / référence médicale',
  vaccination: 'Évaluation / administration vaccinale',
  other: 'Autre acte clinique',
});

const FR_ANSWER_LABELS = Object.freeze({
  reason: 'Motif',
  forSelf: 'Demande pour',
  alreadyConsulted: 'Déjà consulté',
  familyDoctorAware: 'Médecin de famille informé',
  onset: 'Début / durée',
  course: 'Évolution',
  intensity: 'Intensité',
  location: 'Localisation',
  quality: 'Description',
  onsetCircumstances: 'Circonstances d’apparition',
  aggravating: 'Facteurs aggravants',
  relieving: 'Facteurs soulageants',
  associated: 'Symptômes associés',
  labs: 'Valeurs / résultats',
  tried: 'Déjà essayé',
  product: 'Produit ou médicament concerné',
  productRecommendedBy: 'Recommandé par',
  smoking: 'Tabac / vapotage',
  smokingAmount: 'Quantité de tabac',
  alcohol: 'Alcool',
  alcoholPerWeek: 'Consommation d’alcool',
  otherPharmacy: 'Autre pharmacie',
  otherPharmacyDetails: 'Précisions autre pharmacie',
  medsChanged: 'Médicaments cessés ou modifiés',
  medsChangedDetails: 'Précisions médicaments modifiés',
  otcNatural: 'MVL / produits naturels',
  otcNaturalDetails: 'Précisions MVL / produits naturels',
  other: 'Autres précisions',
});

const FR_ANSWER_VALUES = Object.freeze({
  self: 'Le patient lui-même',
  other: 'Une autre personne',
  yes: 'Oui',
  no: 'Non',
  unknown: 'Ne sait pas',
  former: 'Ancien fumeur',
  sudden: 'Soudain',
  progressive: 'Progressif',
  'not-applicable': 'Sans objet',
  undisclosed: 'Non précisé',
});

const FR_BMI_CATEGORIES = Object.freeze({
  underweight: 'Maigreur',
  normal: 'Normal',
  overweight: 'Embonpoint',
  obese: 'Obésité',
});

const FR_FRS_CATEGORIES = Object.freeze({
  low: 'Risque faible',
  intermediate: 'Risque intermédiaire',
  high: 'Risque élevé',
});

const FR_VITAL_KINDS = Object.freeze({
  'blood-pressure': 'Tension artérielle',
  glycemia: 'Glycémie',
  'heart-rate': 'Fréquence cardiaque',
  temperature: 'Température',
});

const FR_FOLLOWUP_STATUS = Object.freeze({
  pending: 'En cours',
  completed: 'Terminé',
  cancelled: 'Annulé',
});

const FR_LAB_AVAILABILITY = Object.freeze({
  'not-available': 'Non disponible',
  'not-checked': 'Non vérifié',
});

const DEFAULT_NEGATIVE_BOILERPLATE_KEYS = new Set([
  'forSelf', 'alreadyConsulted', 'familyDoctorAware',
  'smoking', 'alcohol', 'otherPharmacy', 'medsChanged', 'otcNatural',
]);

const SKIPPED_ANSWER_KEYS = new Set(['category', 'photoAttachment', 'dynamicQa']);

const frChoice = (value) => {
  const key = String(value ?? '').trim();
  return FR_ANSWER_VALUES[key] ?? key;
};

function formatDynamicQaLines(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') {
      const s = String(item ?? '').trim();
      if (s && s !== '[object Object]') out.push(`- ${s}`);
      continue;
    }
    const q = String(item.question ?? item.label ?? '').trim();
    const rawAns = Array.isArray(item.answer)
      ? item.answer.map((x) => frChoice(x)).filter(Boolean).join(', ')
      : frChoice(item.answer ?? '');
    if (!q && !rawAns) continue;
    out.push(q ? `- ${q} : ${rawAns || '—'}` : `- ${rawAns}`);
  }
  return out;
}

function formatSafeAnswerValue(value) {
  if (Array.isArray(value)) {
    const items = value.map((item) => {
      if (item && typeof item === 'object') {
        const q = String(item.question ?? item.label ?? '').trim();
        const a = frChoice(item.answer ?? item.value ?? '');
        if (q || a) return q ? `${q} : ${a}` : a;
        return '';
      }
      return frChoice(item);
    }).filter(Boolean);
    return items.join(' ; ');
  }
  if (value && typeof value === 'object') {
    const label = String(value.label ?? value.question ?? '').trim();
    const val = frChoice(value.answer ?? value.value ?? '');
    if (label && val) return `${label} : ${val}`;
    if (val) return val;
    if (label) return label;
    return '';
  }
  return frChoice(value);
}

function mergeAnswersForCopy(rawAnswers = {}, techComp = {}) {
  const answers = { ...rawAnswers };
  for (const key of [
    'smoking', 'smokingAmount', 'alcohol', 'alcoholPerWeek',
    'otherPharmacy', 'otherPharmacyDetails', 'medsChanged', 'medsChangedDetails',
    'otcNatural', 'otcNaturalDetails',
  ]) {
    if (techComp[key] !== undefined && techComp[key] !== null && String(techComp[key]).trim() !== '') {
      answers[key] = techComp[key];
    }
  }
  return answers;
}

function computedCalculatorLines(resolved) {
  const lines = [];
  if (resolved?.bmi?.value !== null && resolved?.bmi?.value !== undefined) {
    const cat = FR_BMI_CATEGORIES[resolved.bmi.category] ?? resolved.bmi.category;
    lines.push(`IMC: ${resolved.bmi.value} ${resolved.bmi.unit}${cat ? ` (${cat})` : ''}`);
  }
  if (resolved?.ibw?.value) {
    lines.push(`Poids idéal (Devine): ${resolved.ibw.value} kg${resolved.ibw.adjBwKg ? ` | ajusté ${resolved.ibw.adjBwKg} kg` : ''}`);
  }
  if (resolved?.bsa?.value) lines.push(`Surface corporelle (Mosteller): ${resolved.bsa.value} m²`);
  if (resolved?.clcr?.value !== null && resolved?.clcr?.value !== undefined) {
    lines.push(`ClCr (Cockcroft-Gault): ${resolved.clcr.value} ${resolved.clcr.unit}`);
  }
  if (resolved?.clcrAdjusted?.value) {
    lines.push(`ClCr (poids ajusté): ${resolved.clcrAdjusted.value} ${resolved.clcrAdjusted.unit}`);
  }
  if (resolved?.dfge?.value !== null && resolved?.dfge?.value !== undefined) {
    lines.push(`DFGe: ${resolved.dfge.value} ${resolved.dfge.unit}${resolved.dfge.collectedOn ? ` (${resolved.dfge.collectedOn})` : ''}`);
  }
  if (resolved?.egfrCkdEpi?.value !== null && resolved?.egfrCkdEpi?.value !== undefined) {
    const egfr = resolved.egfrCkdEpi;
    lines.push(`DFGe CKD-EPI 2021: ${egfr.value} ${egfr.unit}${resolved?.ckdStage ? ` [${resolved.ckdStage}]` : ''}${egfr.collectedOn ? ` (${egfr.collectedOn})` : ''}`);
  }
  const frs = resolved?.frs;
  if (frs?.score !== null && frs?.score !== undefined) {
    const frsCat = FR_FRS_CATEGORIES[frs.category] ?? frs.category;
    lines.push(`FRS 10 ans (risque coronarien / CHD, table transcrite non validée — hors MCV totale SCC): ${frs.score} % (${frsCat}) — ${frs.points} points`);
  }
  if (resolved?.nonHdl?.value !== null && resolved?.nonHdl?.value !== undefined) {
    lines.push(`Cholestérol non-HDL: ${resolved.nonHdl.value} mmol/L${resolved.nonHdl.cholHdlRatio ? ` | ratio ${resolved.nonHdl.cholHdlRatio}` : ''}`);
  }
  if (resolved?.map?.value) lines.push(`PAM: ${resolved.map.value} mmHg (PP ${resolved.map.pulsePressure} mmHg)`);
  if (resolved?.correctedCalcium?.value) lines.push(`Calcium corrigé: ${resolved.correctedCalcium.value} mmol/L`);
  if (resolved?.fib4?.value !== null && resolved?.fib4?.value !== undefined) {
    lines.push(`Score FIB-4: ${resolved.fib4.value} (${resolved.fib4.category})`);
  }
  if (resolved?.eag?.value) lines.push(`Glycémie moyenne estimée (eAG): ${resolved.eag.value} mmol/L`);
  if (resolved?.correctedSodium?.value) lines.push(`Sodium corrigé: ${resolved.correctedSodium.value} mmol/L`);
  return lines;
}

function vitalLines(vitals) {
  const out = [];
  for (const row of Array.isArray(vitals) ? vitals : []) {
    if (!row || typeof row !== 'object') continue;
    const parts = [FR_VITAL_KINDS[row.kind] ?? valueOr(row.kind, 'Mesure')];
    if (row.sbp !== undefined && row.sbp !== null) {
      parts.push(`TA ${row.sbp}${row.dbp !== undefined && row.dbp !== null ? `/${row.dbp}` : ''} mmHg`);
    }
    if (row.pulse !== undefined && row.pulse !== null) parts.push(`pouls ${row.pulse}/min`);
    if (row.glycemia !== undefined && row.glycemia !== null) parts.push(`glycémie ${row.glycemia} mmol/L`);
    if (row.measuredOn) parts.push(String(row.measuredOn));
    out.push(parts.join(' — '));
  }
  return out;
}

function labLines(labs) {
  const out = [];
  for (const row of Array.isArray(labs) ? labs : []) {
    if (!row || typeof row !== 'object') continue;
    const definition = labDefinition(row?.analyte);
    const name = definition ? definition.label.fr : valueOr(row?.analyte, '');
    const core = [name, valueOr(row?.value, ''), valueOr(row?.unit, '')].filter(Boolean).join(' ');
    const datePart = row?.collectedOn ? ` (${row.collectedOn})` : '';
    const avail = FR_LAB_AVAILABILITY[row?.availability];
    const availPart = avail ? ` [${avail}]` : '';
    if (core) out.push(`${core}${datePart}${availPart}`);
  }
  return out;
}

function followUpLines(followUps) {
  const out = [];
  for (const entry of Array.isArray(followUps) ? followUps : []) {
    if (!entry || typeof entry !== 'object') continue;
    const status = FR_FOLLOWUP_STATUS[entry.status] ?? valueOr(entry.status, 'En cours');
    out.push([status, entry.dueOn || null, entry.note || null].filter(Boolean).join(' — '));
  }
  return out;
}

/**
 * Clean local copy for the pharmacy's own software: identity, pharmacist SOAP/intervention note,
 * clinical rows, computed metrics, notes and follow-ups — 100% French, zero `[object Object]` or
 * empty placeholder noise. It carries PHI and exists only for local staff paste.
 */
export function buildLocalPharmacyCopy({
  caseCode, form, clinical = {}, metrics = null, notes = [], followUps = [],
} = {}) {
  const identity = form?.identity ?? {};
  const rawAnswers = form?.answers ?? {};
  const meta = clinical ?? {};
  const techComp = meta.techComplements && typeof meta.techComplements === 'object' ? meta.techComplements : {};
  const answers = mergeAnswersForCopy(rawAnswers, techComp);
  const mergedAllergies = textValue(techComp.allergies).trim() ? techComp.allergies : identity.allergies;
  const mergedIntolerances = textValue(techComp.intolerances).trim() ? techComp.intolerances : identity.intolerances;
  const resolved = metrics ?? computeDashboardMetrics({ form, clinical: meta });
  const lines = [];
  const add = (label, value) => {
    if (value === undefined || value === null || value === '') return;
    lines.push(`${label}: ${String(value)}`);
  };

  lines.push(`CONSULTATION ${valueOr(caseCode, '')}`.trim());
  lines.push('', 'PATIENT');
  add('Nom', [identity.firstName, identity.lastName].filter(Boolean).join(' ') || identity.fullName);
  add('Date de naissance', asDateOnly(identity.dateOfBirth));
  add('RAMQ', identity.ramq);
  add('Sexe', FR_SEX_LABELS[identity.sex] ?? identity.sex);
  add('Téléphone', identity.phone);
  add('Téléphone (autre)', identity.phoneAlt);
  add('Courriel', identity.email);
  add('Adresse', identity.address);
  add('Code postal', identity.postalCode);
  add('Personne à joindre en cas d’urgence', identity.emergencyContact);
  add('Médecin traitant', identity.physician);
  add('Allergies', mergedAllergies);
  add('Intolérances', mergedIntolerances);
  add('Grossesse', identity.pregnant ? frChoice(identity.pregnant) : null);
  add('Date d’accouchement prévue', asDateOnly(identity.dueDate));
  add('Allaitement', identity.breastfeeding ? frChoice(identity.breastfeeding) : null);
  add('Poids (kg)', resolved?.weightKg ?? identity.weightKg);
  add('Taille (cm)', resolved?.heightCm ?? identity.heightCm);

  const evaluation = meta.evaluation && typeof meta.evaluation === 'object' ? meta.evaluation : null;
  const assessmentText = textValue(evaluation?.assessment).trim();
  const intervention = meta.intervention && typeof meta.intervention === 'object' ? meta.intervention : null;
  const interventionSummary = textValue(intervention?.summary).trim();
  const patientSummary = textValue(intervention?.patientSummary).trim();
  const clarificationText = textValue(meta.pharmacistClarification).trim();
  const hasPharmacistNote = Boolean(assessmentText || interventionSummary);

  if (hasPharmacistNote || patientSummary || clarificationText || intervention?.actType) {
    lines.push('', 'NOTE CLINIQUE & INTERVENTION');
    if (intervention?.actType) add('Acte', FR_ACT_LABELS[intervention.actType] ?? intervention.actType);
    if (assessmentText) lines.push(assessmentText);
    if (interventionSummary && !assessmentText.includes(interventionSummary)) {
      lines.push('', `Notes d’intervention :\n${interventionSummary}`);
    }
    if (clarificationText && !assessmentText.includes(clarificationText)) {
      add('Précisions du pharmacien', clarificationText);
    }
    if (evaluation?.pharmInitials) add('Initiales pharmacien', evaluation.pharmInitials);
    if (patientSummary) lines.push('', 'RÉSUMÉ POUR LE PATIENT', patientSummary);
  }

  const calcLines = computedCalculatorLines(resolved);
  if (calcLines.length) {
    lines.push('', 'CALCULS', ...calcLines);
  }

  const vLines = vitalLines(meta.vitals);
  if (vLines.length) {
    lines.push('', 'SIGNES VITAUX', ...vLines);
  }

  const lLines = labLines(meta.labs);
  if (lLines.length) {
    lines.push('', 'LABORATOIRES', ...lLines);
  }

  const motifLines = [];
  const rawIntent = form?.intent ?? form?.reportedIntent;
  if (rawIntent) motifLines.push(`Type de demande: ${FR_INTENT_LABELS[rawIntent] ?? rawIntent}`);
  if (answers.reason) motifLines.push(`Motif: ${formatSafeAnswerValue(answers.reason)}`);
  for (const [key, value] of Object.entries(answers)) {
    if (key === 'reason' || SKIPPED_ANSWER_KEYS.has(key)) continue;
    if (value === undefined || value === null || value === '') continue;
    if (hasPharmacistNote && DEFAULT_NEGATIVE_BOILERPLATE_KEYS.has(key)) {
      if ((key === 'forSelf' && value === 'self') || value === 'no') continue;
    }
    const formatted = formatSafeAnswerValue(value);
    if (!formatted) continue;
    motifLines.push(`${FR_ANSWER_LABELS[key] ?? key}: ${formatted}`);
  }
  const qaLines = formatDynamicQaLines(answers.dynamicQa);
  if (qaLines.length) {
    motifLines.push('Questions ciblées :', ...qaLines);
  }
  if (motifLines.length) {
    lines.push('', 'MOTIF ET RÉPONSES', ...motifLines);
  }

  const pl67 = meta.pl67 ?? form?.pl67 ?? null;
  if (pl67 && typeof pl67 === 'object') {
    const plLines = [];
    if (pl67.activityCategory) plLines.push(`Activité: ${pl67.activityCategory}`);
    if (pl67.serviceDate) plLines.push(`Date de service: ${pl67.serviceDate}`);
    if (pl67.confirmed === true) plLines.push('Confirmé: Oui');
    for (const [id, dimension] of Object.entries(pl67.dimensions ?? {})) {
      const desc = [dimension?.state, dimension?.reason].filter(Boolean).join(' — ');
      if (desc) plLines.push(`Dimension ${id}: ${desc}`);
    }
    if (plLines.length) lines.push('', 'PL67', ...plLines);
  }

  const noteLines = [];
  for (const note of Array.isArray(notes) ? notes : []) {
    if (note === undefined || note === null) continue;
    if (typeof note === 'string') {
      if (note.trim()) noteLines.push(note.trim());
    } else {
      const entry = [note.createdAt, note.author, note.text ?? note.note].filter(Boolean).join(' — ');
      if (entry.trim()) noteLines.push(entry.trim());
    }
  }
  if (noteLines.length) {
    lines.push('', 'NOTES', ...noteLines);
  }

  const fLines = followUpLines(followUps);
  if (fLines.length) {
    lines.push('', 'SUIVIS', ...fLines);
  }

  return lines.join('\n').trim();
}

export const PMS_COPY_FORMATS = Object.freeze(['standard', 'compact-pms', 'soap-only']);

function sanitizeForLegacyPms(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[’‘]/g, "'")
    .replace(/[«»“”]/g, '"')
    .replace(/[—–]/g, '-')
    .replace(/[•·]/g, '-')
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Focused, ready-to-paste clinical note for the pharmacist's software (zero PMS connector —
 * clipboard-only): leads with the finalized SOAP / structured evaluation note and act when
 * available, supporting 'standard', 'compact-pms' (legacy Ubik/RxPro/PrioRx/Assyst Rx/Kroll
 * safe ASCII punctuation), and 'soap-only'; falls back to `buildLocalPharmacyCopy` if undrafted.
 */
export function buildPharmacistNoteCopy({
  caseCode, form, clinical = {}, metrics = null, notes = [], followUps = [], format = 'standard',
} = {}) {
  const mode = PMS_COPY_FORMATS.includes(format) ? format : 'standard';
  const meta = clinical ?? {};
  const evaluation = meta.evaluation && typeof meta.evaluation === 'object' ? meta.evaluation : null;
  const intervention = meta.intervention && typeof meta.intervention === 'object' ? meta.intervention : null;
  const assessmentText = textValue(evaluation?.assessment).trim();
  const interventionSummary = textValue(intervention?.summary).trim();

  if (!assessmentText && !interventionSummary) {
    const fallback = buildLocalPharmacyCopy({ caseCode, form, clinical: meta, metrics, notes, followUps });
    return mode === 'compact-pms' ? sanitizeForLegacyPms(fallback) : fallback;
  }

  if (mode === 'soap-only') {
    const soapLines = [];
    if (assessmentText) soapLines.push(assessmentText);
    if (interventionSummary && !assessmentText.includes(interventionSummary)) {
      soapLines.push(interventionSummary);
    }
    if (evaluation?.pharmInitials) {
      soapLines.push(`Pharmacien : ${evaluation.pharmInitials}`);
    }
    return soapLines.join('\n\n').trim();
  }

  const identity = form?.identity ?? {};
  const techComp = meta.techComplements && typeof meta.techComplements === 'object' ? meta.techComplements : {};
  const resolved = metrics ?? computeDashboardMetrics({ form, clinical: meta });
  const mergedAllergies = textValue(techComp.allergies).trim() || textValue(identity.allergies).trim();
  const who = [identity.firstName, identity.lastName].filter(Boolean).join(' ')
    || identity.fullName
    || identity.ramq
    || '';
  const ageBit = resolved?.age !== null && resolved?.age !== undefined ? `${resolved.age} ans` : '';
  const sexBit = FR_SEX_LABELS[identity.sex] ?? '';
  const patientBits = [
    who,
    identity.ramq && identity.ramq !== who ? `RAMQ ${identity.ramq}` : '',
    ageBit,
    sexBit,
    mergedAllergies ? `Allergies : ${mergedAllergies}` : '',
  ].filter(Boolean);

  const actLabel = intervention?.actType ? (FR_ACT_LABELS[intervention.actType] ?? intervention.actType) : '';
  const objBits = [
    ...vitalLines(meta.vitals),
    ...labLines(meta.labs),
    ...computedCalculatorLines(resolved),
  ];
  const fLines = followUpLines(followUps);

  if (mode === 'compact-pms') {
    const headerParts = ['NOTE PHARMACIEN', caseCode || '', actLabel].filter(Boolean);
    const compact = [`[${headerParts.join(' | ')}]`];
    if (patientBits.length) compact.push(`Patient: ${patientBits.join(' | ')}`);
    if (assessmentText) compact.push(assessmentText);
    if (interventionSummary && !assessmentText.includes(interventionSummary)) {
      compact.push(`Intervention: ${interventionSummary}`);
    }
    if (objBits.length) compact.push(`Donnees obj.: ${objBits.join('; ')}`);
    if (fLines.length) compact.push(`Suivi: ${fLines.join('; ')}`);
    if (evaluation?.pharmInitials) compact.push(`Pharm.: ${evaluation.pharmInitials}`);
    return sanitizeForLegacyPms(compact.join('\n'));
  }

  const lines = [
    `NOTE CLINIQUE${caseCode ? ` — ${caseCode}` : ''}`,
    ...(patientBits.length ? [`Patient : ${patientBits.join(' · ')}`] : []),
    ...(actLabel ? [`Acte : ${actLabel}`] : []),
  ];

  if (assessmentText) {
    lines.push('', assessmentText);
  }
  if (interventionSummary && !assessmentText.includes(interventionSummary)) {
    lines.push('', `Notes d’intervention :\n${interventionSummary}`);
  }

  if (objBits.length) {
    lines.push('', 'Données objectives consignées :', ...objBits.map((line) => `- ${line}`));
  }

  if (fLines.length) {
    lines.push('', 'Suivis planifiés :', ...fLines.map((line) => `- ${line}`));
  }

  if (evaluation?.pharmInitials) {
    lines.push('', `Pharmacien : ${evaluation.pharmInitials}`);
  }
  return lines.join('\n').trim();
}

const CORE_CALCULATOR_IDS = Object.freeze(['bmi', 'clcr', 'egfr', 'frs']);
const CORE_CALCULATOR_SET = new Set(CORE_CALCULATOR_IDS);

/**
 * Determine which clinical calculators are relevant to show inline for this case.
 * Simple acute minor ailments hide weight/renal/Framingham clutter unless computed values
 * exist or clinical context / AI warrants them.
 */
export function inferRelevantCalculators({
  form = {}, clinical = {}, metrics = null, aiRelevantCalculators = null,
} = {}) {
  const meta = clinical ?? {};
  const resolved = metrics ?? computeDashboardMetrics({ form, clinical: meta });
  const computed = [];
  if (resolved?.bmi?.value !== null && resolved?.bmi?.value !== undefined) computed.push('bmi');
  if (resolved?.clcr?.value !== null && resolved?.clcr?.value !== undefined) computed.push('clcr');
  if ((resolved?.egfrCkdEpi?.value !== null && resolved?.egfrCkdEpi?.value !== undefined)
    || (resolved?.dfge?.value !== null && resolved?.dfge?.value !== undefined)) computed.push('egfr');
  if (resolved?.frs?.score !== null && resolved?.frs?.score !== undefined) computed.push('frs');

  const hasSecondaryComputed = Boolean(
    resolved?.ibw?.value
    || resolved?.bsa?.value
    || (resolved?.nonHdl?.value !== null && resolved?.nonHdl?.value !== undefined)
    || resolved?.map?.value
    || resolved?.correctedCalcium?.value
    || (resolved?.fib4?.value !== null && resolved?.fib4?.value !== undefined)
    || resolved?.eag?.value
    || resolved?.correctedSodium?.value,
  );

  const vitals = Array.isArray(meta.vitals) ? meta.vitals : [];
  const labs = Array.isArray(meta.labs) ? meta.labs : [];
  const hasBpVital = vitals.some((v) => v?.kind === 'blood-pressure');
  const labCodes = new Set(labs.map((l) => labDefinition(l?.analyte)?.id || normalizeWord(l?.analyte)));

  const visibleSet = new Set(computed);
  if (hasBpVital && labCodes.has('chol_total') && labCodes.has('hdl')) {
    visibleSet.add('frs');
  }

  if (Array.isArray(aiRelevantCalculators)) {
    for (const rawId of aiRelevantCalculators) {
      const id = String(rawId ?? '').trim().toLowerCase();
      if (CORE_CALCULATOR_SET.has(id)) visibleSet.add(id);
    }
  } else {
    const answers = form?.answers ?? {};
    const category = normalizeWord(answers.category || form?.intent || '');
    const evaluation = meta.evaluation && typeof meta.evaluation === 'object' ? meta.evaluation : {};
    const qaText = Array.isArray(answers.dynamicQa)
      ? answers.dynamicQa.map((q) => (q && typeof q === 'object' ? `${q.question ?? ''} ${q.answer ?? ''}` : '')).join(' ')
      : '';
    const textBlob = normalizeWord([
      answers.reason, answers.product, answers.tried, answers.associated,
      answers.labs, qaText, meta.pharmacistClarification,
      evaluation.assessment, evaluation.conditions, evaluation.meds,
      ...(Array.isArray(meta.conditions) ? meta.conditions : []),
    ].filter(Boolean).join(' '));

    const needsCardio = hasBpVital
      || labCodes.has('chol_total') || labCodes.has('hdl') || labCodes.has('ldl') || labCodes.has('hba1c')
      || /\b(hta|hypertens|tension arterielle|pression arterielle|dyslipid|cholesterol|statine|atorvastatin|rosuvastatin|diabet|hba1c|cardiovasc|risque cv|framingham|frs|cessation tabag|tabagisme|angine|coronarien|insuffisance cardiaque)\b/.test(textBlob);

    const needsRenal = labCodes.has('creatinine') || labCodes.has('dfge')
      || /\b(rein|renal|nephr|irc|ckd|dfg|dfge|clcr|creatinin|urinaire|cystite|pyelo|nitrofurantoin|macrobid|bactrim|cipro|levoflox|valacyclovir|valtrex|famciclovir|acyclovir|aod|doac|apixaban|rivaroxaban|dabigatran|edoxaban|metform|gabapentin|pregabalin|allopurinol|digoxin|lithium|ajustement|insuffisance renale)\b/.test(textBlob);

    const needsBmi = category === 'cou'
      || positiveNumber(meta.techBiometrics?.weightKg) !== null
      || positiveNumber(meta.techBiometrics?.heightCm) !== null
      || /\b(poids|obesite|surpoids|imc|bmi|contracept|levonorgestrel|plan b|ulipristal|glp1|semaglutide|ozempic|wegovy|pediatr|enfant|posologie poids)\b/.test(textBlob);

    if (needsBmi) visibleSet.add('bmi');
    if (needsRenal) {
      visibleSet.add('clcr');
      visibleSet.add('egfr');
    }
    if (needsCardio) {
      visibleSet.add('frs');
      visibleSet.add('bmi');
      visibleSet.add('egfr');
    }
  }

  const visible = CORE_CALCULATOR_IDS.filter((id) => visibleSet.has(id));
  const optional = CORE_CALCULATOR_IDS.filter((id) => !visibleSet.has(id));
  return { visible, optional, computed, hasSecondaryComputed };
}

// ---- Québec clinical biometrics unit auto-detection & dual formatting ----

export const KG_PER_LB = 0.45359237;
export const CM_PER_IN = 2.54;

const round1 = (value) => Math.round(value * 10) / 10;

/**
 * Parse a weight string (e.g. `72`, `72 kg`, `165`, `165 lb`, `165,5 livres`) into canonical kg + lb.
 * Bare values > 120 kg threshold auto-detect as pounds unless `preferredUnit` explicitly pins `kg`.
 */
export function parseWeightInput(raw, { preferredUnit = null } = {}) {
  const cleaned = String(raw ?? '').replace(/,/g, '.').trim();
  if (!cleaned) {
    return { ok: true, empty: true, kg: null, lb: null, unit: preferredUnit ?? 'kg', autoDetected: false };
  }
  const fail = { ok: false, empty: false, kg: null, lb: null, unit: null, autoDetected: false };
  const explicit = /^(\d+(?:\.\d+)?)\s*(kg|kilos?|lbs?|livres?|#)$/i.exec(cleaned);
  let value;
  let unit;
  let autoDetected = false;
  if (explicit) {
    value = Number(explicit[1]);
    unit = /^k/i.test(explicit[2]) ? 'kg' : 'lb';
  } else if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    value = Number(cleaned);
    if (preferredUnit === 'lb' || preferredUnit === 'kg') {
      unit = preferredUnit;
    } else if (value > 120 && value <= 880) {
      unit = 'lb';
      autoDetected = true;
    } else {
      unit = 'kg';
    }
  } else {
    return fail;
  }
  if (!Number.isFinite(value) || value <= 0) return fail;
  const kg = round1(unit === 'lb' ? value * KG_PER_LB : value);
  if (!Number.isFinite(kg) || kg < 0.5 || kg > 400) return fail;
  const lb = round1(unit === 'lb' ? value : kg / KG_PER_LB);
  return { ok: true, empty: false, kg, lb, unit, autoDetected };
}

/**
 * Parse height in cm, m, inches, or feet+inches (`175`, `1.75 m`, `1m75`, `68 po`, `5'10"`, `5 pi 10`).
 * Bare values 0.50–2.50 auto-detect as meters; 40–85 auto-detect as inches unless pinned by `preferredUnit`.
 */
export function parseHeightInput(raw, { preferredUnit = null } = {}) {
  const cleaned = String(raw ?? '').replace(/,/g, '.').trim();
  if (!cleaned) {
    return {
      ok: true, empty: true, cm: null, feet: null, inches: null, totalInches: null,
      unit: preferredUnit ?? 'cm', autoDetected: false,
    };
  }
  const fail = {
    ok: false, empty: false, cm: null, feet: null, inches: null, totalInches: null,
    unit: null, autoDetected: false,
  };
  let cm = null;
  let unit = null;
  let autoDetected = false;

  const ftIn = /^([1-8])\s*(?:'|’|ft|feet|pieds?|pi|p|\s)\s*(\d{1,2}(?:\.\d+)?)\s*(?:"|”|po|pouces?|in|inch|inches)?$/i.exec(cleaned);
  const ftOnly = /^([1-8])\s*(?:'|’|ft|feet|pieds?|pi|p)$/i.exec(cleaned);
  const metersCompact = /^([0-2])\s*m\s*(\d{2})$/i.exec(cleaned);
  const metersStd = /^(\d+(?:\.\d+)?)\s*(?:m|mètres?|meters?)$/i.exec(cleaned);
  const explicitInches = /^(\d+(?:\.\d+)?)\s*(?:po|pouces?|in|inch|inches|"|”)$/i.exec(cleaned);
  const explicitCm = /^(\d+(?:\.\d+)?)\s*(?:cm|centimètres?|centimeters?)$/i.exec(cleaned);

  if (ftIn) {
    const feetVal = Number(ftIn[1]);
    const inchVal = Number(ftIn[2]);
    if (!Number.isFinite(inchVal) || inchVal < 0 || inchVal >= 12) return fail;
    cm = round1((feetVal * 12 + inchVal) * CM_PER_IN);
    unit = 'ft-in';
    autoDetected = true;
  } else if (ftOnly) {
    cm = round1(Number(ftOnly[1]) * 12 * CM_PER_IN);
    unit = 'ft-in';
    autoDetected = true;
  } else if (metersCompact) {
    cm = round1(Number(metersCompact[1]) * 100 + Number(metersCompact[2]));
    unit = 'm';
    autoDetected = true;
  } else if (metersStd) {
    const meters = Number(metersStd[1]);
    if (!Number.isFinite(meters) || meters <= 0) return fail;
    cm = round1(meters * 100);
    unit = 'm';
    autoDetected = true;
  } else if (explicitInches) {
    const ins = Number(explicitInches[1]);
    if (!Number.isFinite(ins) || ins <= 0) return fail;
    cm = round1(ins * CM_PER_IN);
    unit = 'in';
  } else if (explicitCm) {
    const val = Number(explicitCm[1]);
    if (!Number.isFinite(val) || val <= 0) return fail;
    cm = round1(val);
    unit = 'cm';
  } else if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const val = Number(cleaned);
    if (!Number.isFinite(val) || val <= 0) return fail;
    if (preferredUnit !== 'cm' && preferredUnit !== 'in' && val >= 0.5 && val <= 2.5) {
      cm = round1(val * 100);
      unit = 'm';
      autoDetected = true;
    } else if (preferredUnit === 'in') {
      cm = round1(val * CM_PER_IN);
      unit = 'in';
    } else if (preferredUnit === 'cm') {
      cm = round1(val);
      unit = 'cm';
    } else if (val >= 40 && val <= 85) {
      cm = round1(val * CM_PER_IN);
      unit = 'in';
      autoDetected = true;
    } else {
      cm = round1(val);
      unit = 'cm';
    }
  } else {
    return fail;
  }

  if (!Number.isFinite(cm) || cm < 20 || cm > 260) return fail;
  const totalInches = Math.round(cm / CM_PER_IN);
  const feet = Math.floor(totalInches / 12);
  const inches = totalInches % 12;
  return { ok: true, empty: false, cm, feet, inches, totalInches, unit, autoDetected };
}

export function formatWeightDual(kg, locale = 'fr') {
  const n = Number(kg);
  if (!Number.isFinite(n) || n <= 0) return '';
  const roundedKg = round1(n);
  const lb = round1(roundedKg / KG_PER_LB);
  const fmt = (v) => (locale === 'fr' ? String(v).replace('.', ',') : String(v));
  return `${fmt(roundedKg)} kg · ${fmt(lb)} lb`;
}

export function formatHeightDual(cm, locale = 'fr') {
  const n = Number(cm);
  if (!Number.isFinite(n) || n <= 0) return '';
  const roundedCm = round1(n);
  const totalInches = Math.round(roundedCm / CM_PER_IN);
  const feet = Math.floor(totalInches / 12);
  const inches = totalInches % 12;
  const fmtCm = locale === 'fr' ? String(roundedCm).replace('.', ',') : String(roundedCm);
  const imp = locale === 'fr' ? `${feet} pi ${inches} po` : `${feet}' ${inches}"`;
  return `${fmtCm} cm · ${imp}`;
}
