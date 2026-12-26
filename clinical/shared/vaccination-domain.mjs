// Zero-dependency clinical vaccination domain rules, validation, Shingrix 2nd-dose scheduling,
// and in-memory transactional store shared by Cloudflare Worker D1, encrypted Pharmacy Vault,
// and browser tests. Never imports Node built-ins so the exact same code runs everywhere.

export const PHARMACY_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/i;
export const VACCINATION_STATUSES = new Set([
  'a_appeler', 'a_confirmer', 'planifie', 'present', 'vaccine', 'absent', 'reporte', 'annule',
]);
export const BACKUP_TYPE = 'aipharmagent-vaccination';
export const LEGACY_BACKUP_TYPE = 'reclamacie-vaccination';
export const BACKUP_VERSION = 1;
export const SCHEMA_VERSION = 6;

export const DOSE_NUMBER_KEYS = ['hepA', 'hepB', 'hepAB', 'dcat', 'vph'];
export const DOSE_NUMBERS = ['', '1', '2', '3', '4'];
export const VACCINE_KEYS = ['grippe', 'covid', 'pneumonie', 'zona', 'vrs', ...DOSE_NUMBER_KEYS, 'other'];
export const SHINGRIX_LINK_KEYS = ['shingrixSecondDoseAppointmentId', 'shingrixSourceAppointmentId'];
const shingrixCreation = Symbol('shingrixCreation');
const backupRestore = Symbol('backupRestore');
const FLU_PRODUCTS = new Set(['', 'regulier', 'fluzone', 'fluad']);
const LOT_VACCINES = new Set(['grippe', 'covid', 'pneumonie', 'zona', 'vrs', ...DOSE_NUMBER_KEYS]);
const PNEUMONIA_DOSE_ANSWERS = new Set(['', 'oui', 'non', 'inconnu']);
const SHINGRIX_DOSES = new Set(['', '1', '2']);
export const PRE_IMMUNIZATION_KEYS = [
  'health', 'immunosuppression', 'reactions', 'coagulation',
  'bloodProducts', 'pregnancy', 'maternalBiologics', 'precautions',
];

export const CLINIC_SLOT_START = '09:00';
export const CLINIC_SLOT_END = '17:30';
export const CLINIC_SATURDAY_SLOT_END = '16:30';
export const CLINIC_SLOT_STEP = 3;
export const CLINIC_SLOT_CAPACITY = 1;

const clone = (value) => structuredClone(value);
const nowISO = () => new Date().toISOString();
const cleanText = (value, max) => String(value || '').trim().slice(0, max);

export function badRequest(message) {
  return Object.assign(new Error(message), { code: 'BAD_REQUEST' });
}

export function conflictError(message, extra = {}) {
  return Object.assign(new Error(message), { code: 'CONFLICT', ...extra });
}

export function goneError(message) {
  return Object.assign(new Error(message), { code: 'GONE' });
}

function nextTimestamp(previous = '') {
  return new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();
}

export function normalizeVaccinationRamq(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

export function isValidVaccinationRamq(value) {
  return /^[A-Z]{4}\d{8}$/.test(normalizeVaccinationRamq(value));
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isValidTime(value, step = 5) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value || ''));
  if (!match) return false;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 && minute % step === 0;
}

export function isClinicSlot(date, time) {
  if (!isValidDate(date)) return false;
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  const end = day === 6 ? CLINIC_SATURDAY_SLOT_END : CLINIC_SLOT_END;
  return day !== 0 && isValidTime(time, CLINIC_SLOT_STEP) && time >= CLINIC_SLOT_START && time <= end;
}

function parseVaccineDetails(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const details = JSON.parse(value || '{}');
    return details && typeof details === 'object' && !Array.isArray(details) ? details : {};
  } catch {
    return {};
  }
}

function parseVaccineLots(value) {
  if (Array.isArray(value)) return value;
  try {
    const lots = JSON.parse(value || '[]');
    return Array.isArray(lots) ? lots : [];
  } catch {
    return [];
  }
}

function strictObject(value, allowedKeys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((key) => !allowedKeys.includes(key))) {
    throw badRequest(`${label} invalide`);
  }
  return value;
}

function boundedString(value, max, label, fallback = '') {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.length > max) throw badRequest(`${label} invalide`);
  return value.trim();
}

function enumValue(value, allowed, fallback, label) {
  if (value === undefined) return fallback;
  if (!allowed.includes(value)) throw badRequest(`${label} invalide`);
  return value;
}

function reviewTimestamp(value, required = false) {
  const stamp = boundedString(value, 40, 'Date de révision');
  if (!stamp && !required) return '';
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(stamp)
    || !isValidDate(stamp.slice(0, 10)) || Number.isNaN(Date.parse(stamp))) {
    throw badRequest('Date de révision invalide');
  }
  return stamp;
}

export function normalizePreImmunization(raw) {
  const source = raw === undefined ? {} : strictObject(raw, ['answers', 'consent', 'review'], 'Évaluation prévaccinale');
  const answers = source.answers === undefined ? {} : strictObject(source.answers, PRE_IMMUNIZATION_KEYS, 'Réponses prévaccinales');
  const consent = source.consent === undefined ? {} : strictObject(source.consent, ['informationGiven', 'decision', 'givenBy', 'details', 'witness'], 'Consentement');
  const review = source.review === undefined ? {} : strictObject(source.review, ['reviewedAt', 'pharmacistName', 'licenseNumber', 'source'], 'Révision');
  if (consent.informationGiven !== undefined && typeof consent.informationGiven !== 'boolean') {
    throw badRequest('Information donnée invalide');
  }
  return {
    answers: Object.fromEntries(PRE_IMMUNIZATION_KEYS.map((key) => {
      const answer = answers[key] === undefined ? {} : strictObject(answers[key], ['value', 'details'], 'Réponse prévaccinale');
      return [key, {
        value: enumValue(answer.value, ['non', 'oui', 'sans-objet'], 'non', 'Réponse prévaccinale'),
        details: boundedString(answer.details, 2000, 'Détails prévaccinaux'),
      }];
    })),
    consent: {
      informationGiven: consent.informationGiven ?? true,
      decision: enumValue(consent.decision, ['consent', 'refusal', 'not-applicable'], 'consent', 'Décision'),
      givenBy: enumValue(consent.givenBy, ['patient', 'parent', 'spouse', 'mandatary', 'interested-person', 'relative', 'guardian'], 'patient', 'Auteur du consentement'),
      details: boundedString(consent.details, 2000, 'Détails du consentement'),
      witness: boundedString(consent.witness, 160, 'Témoin'),
    },
    review: {
      reviewedAt: reviewTimestamp(review.reviewedAt),
      pharmacistName: boundedString(review.pharmacistName, 160, 'Nom du pharmacien'),
      licenseNumber: boundedString(review.licenseNumber, 40, 'Numéro de permis'),
      source: enumValue(review.source, ['individual', 'bulk', ''], '', 'Source de révision'),
    },
  };
}

function lotKey(vaccine, product) {
  return `${vaccine}:${product || ''}`;
}

function normalizeRecordedLots(raw) {
  if (raw === undefined) return {};
  const source = strictObject(raw, VACCINE_KEYS, 'Lots administrés');
  return Object.fromEntries(VACCINE_KEYS.flatMap((key) => {
    if (!Object.prototype.hasOwnProperty.call(source, key)) return [];
    const lot = boundedString(source[key], 40, 'Lot administré');
    return lot ? [[key, lot]] : [];
  }));
}

export function normalizeVaccineLots(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 200) throw badRequest('Lots de vaccin invalides');
  const seen = new Set();
  const lots = raw.map((item) => {
    const source = strictObject(item, ['id', 'vaccine', 'product', 'lot', 'current', 'active'], 'Lot de vaccin');
    const id = boundedString(source.id, 40, 'Identifiant de lot');
    const vaccine = boundedString(source.vaccine, 20, 'Vaccin du lot');
    const product = boundedString(source.product, 20, 'Produit du lot');
    const lot = boundedString(source.lot, 40, 'Numéro de lot');
    if (!id || !LOT_VACCINES.has(vaccine) || !lot) throw badRequest('Lot de vaccin invalide');
    if (vaccine === 'grippe' && !FLU_PRODUCTS.has(product)) throw badRequest('Produit du lot invalide');
    if (vaccine !== 'grippe' && product) throw badRequest('Produit du lot invalide');
    if (typeof source.current !== 'boolean' || typeof source.active !== 'boolean') throw badRequest('Lot de vaccin invalide');
    if (seen.has(id)) throw badRequest('Identifiant de lot dupliqué');
    seen.add(id);
    return {
      id,
      vaccine,
      product: vaccine === 'grippe' ? product : '',
      lot,
      current: source.current && source.active,
      active: source.active,
    };
  });
  const currentKeys = new Set();
  return lots.map((item) => {
    const key = lotKey(item.vaccine, item.product);
    if (!item.current || currentKeys.has(key)) return { ...item, current: false };
    currentKeys.add(key);
    return item;
  });
}

export function validateSettings(raw) {
  const source = strictObject(raw, ['pharmacistName', 'licenseNumber', 'vaccineLots'], 'Paramètres');
  const settings = {
    pharmacistName: boundedString(source.pharmacistName, 160, 'Nom du pharmacien'),
    licenseNumber: boundedString(source.licenseNumber, 40, 'Numéro de permis'),
  };
  const vaccineLots = normalizeVaccineLots(source.vaccineLots);
  if (vaccineLots.length) settings.vaccineLots = vaccineLots;
  return settings;
}

export function preserveShingrixLinks(details, existingDetails, mode) {
  for (const key of SHINGRIX_LINK_KEYS) {
    const stored = existingDetails?.[key] || '';
    if (details[key] && details[key] !== stored && mode !== shingrixCreation && mode !== backupRestore) {
      throw badRequest('Lien Shingrix réservé au serveur');
    }
    if (stored) details[key] = stored;
  }
  return details;
}

export function normalizeVaccineDetails(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const eligibilityResults = Array.isArray(source.eligibilityResults)
    ? source.eligibilityResults.slice(0, 5).map((result) => ({
      label: cleanText(result?.label, 80),
      state: cleanText(result?.state, 20),
      text: cleanText(result?.text, 240),
    })).filter((result) => result.label
      && ['covered', 'recommended', 'not-covered', 'not-needed', 'verify'].includes(result.state)
      && result.text)
    : [];
  const doseSource = Object.prototype.hasOwnProperty.call(source, 'doseNumbers')
    ? strictObject(source.doseNumbers, DOSE_NUMBER_KEYS, 'Numéros de dose')
    : {};
  const doseNumbers = Object.fromEntries(DOSE_NUMBER_KEYS.map((key) => {
    if (Object.prototype.hasOwnProperty.call(doseSource, key) && !DOSE_NUMBERS.includes(doseSource[key])) {
      throw badRequest('Numéro de dose invalide');
    }
    return [key, doseSource[key] ?? ''];
  }));
  const injectionArms = {};
  const administeredVaccines = {};
  if (source.injectionArmsVersion !== undefined && source.injectionArmsVersion !== 2) {
    throw badRequest('Version des bras invalide');
  }
  const hasRightArm = VACCINE_KEYS.some((vaccine) => source.injectionArms?.[vaccine] === 'BD');
  const useLegacyRightArm = source.injectionArmsVersion === undefined && source.injectionArm === 'BD' && !hasRightArm;
  const legacyArmKey = VACCINE_KEYS.find((vaccine) => Object.prototype.hasOwnProperty.call(source.injectionArms || {}, vaccine));
  const injectionArm = Object.prototype.hasOwnProperty.call(source, 'injectionArm')
    ? source.injectionArm
    : (legacyArmKey ? source.injectionArms[legacyArmKey] : 'BG');
  if (injectionArm !== 'BG' && injectionArm !== 'BD') throw badRequest('Bras d’injection invalide');
  for (const vaccine of VACCINE_KEYS) {
    const arm = Object.prototype.hasOwnProperty.call(source.injectionArms || {}, vaccine) ? source.injectionArms[vaccine] : 'BG';
    if (arm !== 'BG' && arm !== 'BD') throw badRequest('Bras d’injection invalide');
    injectionArms[vaccine] = useLegacyRightArm ? 'BD' : arm;
    if (Object.prototype.hasOwnProperty.call(source.administeredVaccines || {}, vaccine)) {
      const administered = source.administeredVaccines[vaccine];
      if (typeof administered !== 'boolean') throw badRequest('Administration du vaccin invalide');
      administeredVaccines[vaccine] = administered;
    }
  }
  const details = {
    injectionArm,
    injectionArms,
    injectionArmsVersion: 2,
    preImmunization: normalizePreImmunization(source.preImmunization),
    administeredVaccines,
    doseNumbers,
    grippeProduct: cleanText(source.grippeProduct, 20),
    pneumoniaDoseAfter65: cleanText(source.pneumoniaDoseAfter65, 20),
    shingrixDose: Object.prototype.hasOwnProperty.call(source, 'shingrixDose') ? source.shingrixDose : '',
    pneumoniaWantsCapvaxive: Boolean(source.pneumoniaWantsCapvaxive),
    fluadChsld: Boolean(source.fluadChsld ?? source.chsld),
    fluadComorbidities: Boolean(source.fluadComorbidities ?? source.comorbidities),
    fluChronicCondition: Boolean(source.fluChronicCondition),
    fluCollectiveSetting: Boolean(source.fluCollectiveSetting),
    fluPregnantSecondTrimester: Boolean(source.fluPregnantSecondTrimester),
    fluHouseholdRisk: Boolean(source.fluHouseholdRisk ?? source.householdRisk),
    fluHealthcareWorker: Boolean(source.fluHealthcareWorker ?? source.healthcareWorker),
    covidCollectiveSetting: Boolean(source.covidCollectiveSetting ?? (source.chsld || source.collectiveSetting)),
    covidImmunocompromised: Boolean(source.covidImmunocompromised ?? source.immunocompromised),
    covidDialysis: Boolean(source.covidDialysis ?? source.dialysis),
    covidChronicCondition: Boolean(source.covidChronicCondition),
    covidRemoteCommunity: Boolean(source.covidRemoteCommunity),
    covidPregnant: Boolean(source.covidPregnant),
    covidHealthcareWorker: Boolean(source.covidHealthcareWorker),
    zonaImmunocompromised: Boolean(source.zonaImmunocompromised ?? source.immunocompromised),
    chsld: Boolean(source.chsld),
    comorbidities: Boolean(source.comorbidities),
    householdRisk: Boolean(source.householdRisk),
    healthcareWorker: Boolean(source.healthcareWorker),
    collectiveSetting: Boolean(source.collectiveSetting),
    immunocompromised: Boolean(source.immunocompromised),
    dialysis: Boolean(source.dialysis),
    eligibilityResults,
  };
  const vaccineLots = normalizeRecordedLots(source.vaccineLots);
  if (Object.keys(vaccineLots).length) details.vaccineLots = vaccineLots;
  for (const key of SHINGRIX_LINK_KEYS) {
    const link = boundedString(source[key], 100, 'Lien Shingrix');
    if (link) details[key] = link;
  }
  if (!SHINGRIX_DOSES.has(details.shingrixDose)) throw badRequest('Dose de Shingrix invalide');
  if (!FLU_PRODUCTS.has(details.grippeProduct)) throw badRequest('Produit antigrippal invalide');
  if (!PNEUMONIA_DOSE_ANSWERS.has(details.pneumoniaDoseAfter65)) throw badRequest('Réponse sur la dose contre la pneumonie invalide');
  return details;
}

function emptyVaccinesMap(raw = {}) {
  return {
    grippe: Boolean(raw.grippe),
    covid: Boolean(raw.covid),
    pneumonie: Boolean(raw.pneumonie),
    zona: Boolean(raw.zona),
    vrs: Boolean(raw.vrs),
    hepA: Boolean(raw.hepA),
    hepB: Boolean(raw.hepB),
    hepAB: Boolean(raw.hepAB),
    dcat: Boolean(raw.dcat),
    vph: Boolean(raw.vph),
    other: Boolean(raw.other),
  };
}

export function validateInterest(raw, id) {
  if (!raw || typeof raw !== 'object') throw badRequest('Patient intéressé requis');
  const interest = {
    id: cleanText(raw.id || id, 100),
    name: cleanText(raw.name, 160),
    phone: cleanText(raw.phone, 40),
    ramq: normalizeVaccinationRamq(raw.ramq),
    birthDate: cleanText(raw.birthDate, 10),
    vaccines: emptyVaccinesMap(raw.vaccines),
    vaccineDetails: normalizeVaccineDetails(raw.vaccineDetails),
    otherVaccine: cleanText(raw.otherVaccine, 160),
    notes: cleanText(raw.notes, 2000),
    revision: Number(raw.revision || 0),
  };
  if (!interest.id || interest.id !== id) throw badRequest('Identifiant invalide');
  if (!interest.name) throw badRequest('Nom requis');
  if (!interest.phone) throw badRequest('Téléphone requis');
  if (!isValidVaccinationRamq(interest.ramq)) throw badRequest('RAMQ valide requis');
  if (interest.birthDate && (!isValidDate(interest.birthDate) || interest.birthDate > nowISO().slice(0, 10))) {
    throw badRequest('Date de naissance invalide');
  }
  if (!Object.values(interest.vaccines).some(Boolean)) throw badRequest('Choisissez au moins un vaccin');
  if (interest.vaccines.other && !interest.otherVaccine) throw badRequest('Précisez le vaccin Autre');
  return interest;
}

function validateBackupInterest(raw) {
  const interest = validateInterest(raw, raw?.id);
  const status = cleanText(raw.status || 'a_appeler', 30);
  const appointmentId = cleanText(raw.appointmentId, 100);
  if (!['a_appeler', 'planifie'].includes(status)) throw badRequest('Backup invalide: statut de liste d’attente invalide');
  if (status === 'planifie' && !appointmentId) throw badRequest('Sauvegarde invalide : rendez-vous lié requis');
  return { ...interest, status, appointmentId };
}

export function validateAppointment(raw, id) {
  if (!raw || typeof raw !== 'object') throw badRequest('Rendez-vous requis');
  const appointment = {
    id: cleanText(raw.id || id, 100),
    date: cleanText(raw.date, 10),
    time: cleanText(raw.time, 5),
    name: cleanText(raw.name, 160),
    phone: cleanText(raw.phone, 40),
    ramq: normalizeVaccinationRamq(raw.ramq),
    birthDate: cleanText(raw.birthDate, 10),
    vaccines: emptyVaccinesMap(raw.vaccines),
    vaccineDetails: normalizeVaccineDetails(raw.vaccineDetails),
    otherVaccine: cleanText(raw.otherVaccine, 160),
    callNumber: cleanText(raw.callNumber, 12).replace(/[^\d]/g, ''),
    status: cleanText(raw.status || 'planifie', 30),
    notes: cleanText(raw.notes, 2000),
    revision: Number(raw.revision || 0),
    createdAt: cleanText(raw.createdAt, 40),
  };
  if (!appointment.id || appointment.id !== id) throw badRequest('Identifiant invalide');
  if (!isValidDate(appointment.date)) throw badRequest('Date invalide');
  if (!isValidTime(appointment.time, 1)) throw badRequest('Heure invalide');
  if (!appointment.name) throw badRequest('Nom requis');
  if (!appointment.phone) throw badRequest('Téléphone requis');
  if (!isValidVaccinationRamq(appointment.ramq)) throw badRequest('RAMQ valide requis');
  if (appointment.birthDate && (!isValidDate(appointment.birthDate) || appointment.birthDate > nowISO().slice(0, 10))) {
    throw badRequest('Date de naissance invalide');
  }
  if (!Object.values(appointment.vaccines).some(Boolean)) throw badRequest('Choisissez au moins un vaccin');
  if (appointment.vaccines.other && !appointment.otherVaccine) throw badRequest('Précisez le vaccin Autre');
  if (!VACCINATION_STATUSES.has(appointment.status)) throw badRequest('Statut invalide');
  if (appointment.callNumber && !['present', 'vaccine'].includes(appointment.status)) {
    throw badRequest('Marquez le patient présent avant de saisir le numéro');
  }
  return appointment;
}

export function shingrixTargetDate(date) {
  if (!isValidDate(date)) throw badRequest('Date du rendez-vous source invalide');
  const original = new Date(`${date}T00:00:00Z`);
  const target = new Date(original);
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + 6);
  const last = new Date(target);
  last.setUTCMonth(last.getUTCMonth() + 1);
  last.setUTCDate(0);
  target.setUTCDate(Math.min(original.getUTCDate(), last.getUTCDate()));
  return target;
}

export function createEmptyVaccinationState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    manifestUpdatedAt: nowISO(),
    settings: { pharmacistName: '', licenseNumber: '', vaccineLots: [] },
    settingsUpdatedAt: '',
    appointments: {},
    interests: {},
  };
}

/**
 * Stateful in-memory implementation of the multi-tenant Reclamacie vaccination store.
 * Accepts/emits plain JSON snapshots so both Cloudflare Worker D1 and encrypted Pharmacy Vault
 * execute identical business rules, validation, optimistic concurrency, and backup/restore logic.
 */
export class VaccinationMemoryStore {
  constructor(pharmacyId, plainState = null) {
    if (typeof pharmacyId !== 'string' || !PHARMACY_ID_PATTERN.test(pharmacyId)) {
      throw badRequest('Identifiant de pharmacie manquant ou invalide');
    }
    this.pharmacyId = pharmacyId;
    this.loadPlainState(plainState);
  }

  loadPlainState(raw) {
    const src = raw && typeof raw === 'object' ? raw : createEmptyVaccinationState();
    this.schemaVersion = Number(src.schemaVersion || SCHEMA_VERSION);
    this.manifestUpdatedAt = typeof src.manifestUpdatedAt === 'string' && src.manifestUpdatedAt
      ? src.manifestUpdatedAt
      : nowISO();
    const lots = normalizeVaccineLots(parseVaccineLots(src.settings?.vaccineLots));
    this.settings = {
      pharmacistName: cleanText(src.settings?.pharmacistName, 160),
      licenseNumber: cleanText(src.settings?.licenseNumber, 40),
      ...(lots.length ? { vaccineLots: lots } : {}),
    };
    this.settingsUpdatedAt = typeof src.settingsUpdatedAt === 'string' ? src.settingsUpdatedAt : '';
    this.appointments = new Map();
    const rawAppts = src.appointments instanceof Map
      ? [...src.appointments.values()]
      : Array.isArray(src.appointments)
        ? src.appointments
        : Object.values(src.appointments || {});
    for (const row of rawAppts) {
      if (!row?.id) continue;
      this.appointments.set(row.id, {
        ...clone(row),
        vaccineDetails: normalizeVaccineDetails(parseVaccineDetails(row.vaccineDetails)),
        deleted: Boolean(row.deleted),
      });
    }
    this.interests = new Map();
    const rawInterests = src.interests instanceof Map
      ? [...src.interests.values()]
      : Array.isArray(src.interests)
        ? src.interests
        : Object.values(src.interests || {});
    for (const row of rawInterests) {
      if (!row?.id) continue;
      this.interests.set(row.id, {
        ...clone(row),
        vaccineDetails: normalizeVaccineDetails(parseVaccineDetails(row.vaccineDetails)),
        deleted: Boolean(row.deleted),
      });
    }
  }

  toPlainState() {
    return {
      schemaVersion: this.schemaVersion,
      manifestUpdatedAt: this.manifestUpdatedAt,
      settings: clone(this.settings),
      settingsUpdatedAt: this.settingsUpdatedAt,
      appointments: Object.fromEntries([...this.appointments.entries()].map(([id, rec]) => [id, clone(rec)])),
      interests: Object.fromEntries([...this.interests.entries()].map(([id, rec]) => [id, clone(rec)])),
    };
  }

  #bumpManifest() {
    this.manifestUpdatedAt = nextTimestamp(this.manifestUpdatedAt || '');
    return this.manifestUpdatedAt;
  }

  #publicAppointment(rec) {
    if (!rec || rec.deleted) return null;
    const out = clone(rec);
    delete out.deleted;
    delete out.deletedAt;
    return out;
  }

  #publicInterest(rec) {
    if (!rec || rec.deleted) return null;
    const out = clone(rec);
    delete out.deleted;
    delete out.deletedAt;
    return out;
  }

  #countSlotOccupancy(date, time, excludeId = '') {
    let count = 0;
    for (const row of this.appointments.values()) {
      if (!row.deleted && row.status !== 'annule' && row.date === date && row.time === time && row.id !== excludeId) {
        count += 1;
      }
    }
    return count;
  }

  #duplicateCallNumber(appointment) {
    if (!appointment.callNumber || !['present', 'vaccine'].includes(appointment.status)) return null;
    for (const row of this.appointments.values()) {
      if (!row.deleted
        && row.date === appointment.date
        && row.callNumber === appointment.callNumber
        && row.id !== appointment.id
        && ['present', 'vaccine'].includes(row.status)) {
        return { patientName: row.name };
      }
    }
    return null;
  }

  getSettings() {
    const lots = normalizeVaccineLots(this.settings.vaccineLots || []);
    return {
      settings: {
        pharmacistName: this.settings.pharmacistName || '',
        licenseNumber: this.settings.licenseNumber || '',
        ...(lots.length ? { vaccineLots: lots } : {}),
      },
      baseUpdatedAt: this.settingsUpdatedAt || '',
    };
  }

  putSettings(raw, baseUpdatedAt) {
    const next = validateSettings(raw);
    if (typeof baseUpdatedAt !== 'string' || baseUpdatedAt.length > 40) {
      throw badRequest('Révision des paramètres requise');
    }
    const current = this.getSettings();
    if (current.baseUpdatedAt !== baseUpdatedAt) {
      throw conflictError('Paramètres modifiés sur un autre poste', {
        remoteUpdatedAt: current.baseUpdatedAt,
      });
    }
    this.settingsUpdatedAt = nextTimestamp(current.baseUpdatedAt);
    this.settings = {
      pharmacistName: next.pharmacistName,
      licenseNumber: next.licenseNumber,
      ...(next.vaccineLots?.length ? { vaccineLots: next.vaccineLots } : {}),
    };
    return { ...this.getSettings(), manifestUpdatedAt: this.#bumpManifest() };
  }

  bulkReviewPreImmunization(raw) {
    const source = strictObject(raw, ['pharmacistName', 'licenseNumber', 'reviewedAt'], 'Révision en lot');
    const reviewer = validateSettings({ pharmacistName: source.pharmacistName, licenseNumber: source.licenseNumber });
    if (!reviewer.pharmacistName || !reviewer.licenseNumber) throw badRequest('Pharmacien et permis requis');
    const reviewedAt = source.reviewedAt === undefined ? nowISO() : reviewTimestamp(source.reviewedAt, true);
    const review = { ...reviewer, reviewedAt, source: 'bulk' };
    const updatedAt = nextTimestamp(this.manifestUpdatedAt || '');
    const counts = { appointments: 0, interests: 0 };
    for (const rec of this.appointments.values()) {
      if (rec.deleted) continue;
      const details = normalizeVaccineDetails(rec.vaccineDetails);
      details.preImmunization.review = clone(review);
      rec.vaccineDetails = details;
      rec.revision = Number(rec.revision || 0) + 1;
      rec.updatedAt = updatedAt;
      counts.appointments += 1;
    }
    for (const rec of this.interests.values()) {
      if (rec.deleted) continue;
      const details = normalizeVaccineDetails(rec.vaccineDetails);
      details.preImmunization.review = clone(review);
      rec.vaccineDetails = details;
      rec.revision = Number(rec.revision || 0) + 1;
      rec.updatedAt = updatedAt;
      counts.interests += 1;
    }
    this.manifestUpdatedAt = updatedAt;
    return { pharmacyId: this.pharmacyId, ...counts, review, manifestUpdatedAt: updatedAt };
  }

  listAppointments({ date = '' } = {}) {
    return [...this.appointments.values()]
      .filter((row) => !row.deleted && (!date || row.date === date))
      .map((row) => this.#publicAppointment(row))
      .sort((a, b) => (
        a.date.localeCompare(b.date)
        || a.time.localeCompare(b.time)
        || a.name.localeCompare(b.name, 'fr-CA', { sensitivity: 'base' })
      ));
  }

  getAppointment(id) {
    return this.#publicAppointment(this.appointments.get(id));
  }

  putAppointment(raw, id, expectedRevision, interestLink = null, mode = null) {
    const appointment = validateAppointment(raw, id);
    const existing = this.appointments.get(id) || null;
    const existingDetails = existing ? existing.vaccineDetails : null;
    preserveShingrixLinks(appointment.vaccineDetails, existingDetails, mode);
    if (existing?.deleted) throw goneError('Rendez-vous supprimé');
    const base = Number(expectedRevision ?? appointment.revision ?? 0);
    const remoteRevision = existing ? Number(existing.revision) : 0;
    if (remoteRevision !== base) {
      throw conflictError('Rendez-vous modifié sur un autre poste', { remoteRevision });
    }
    const nextRevision = remoteRevision + 1;
    const updatedAt = nowISO();
    const createdAt = existing ? existing.createdAt : (appointment.createdAt || updatedAt);
    const scheduleChanged = !existing || existing.date !== appointment.date || existing.time !== appointment.time;
    if (scheduleChanged && !isClinicSlot(appointment.date, appointment.time)) {
      throw badRequest('Choisissez un créneau de 3 minutes: lundi au vendredi de 09:00 à 17:30, samedi de 09:00 à 16:30; fermé le dimanche');
    }

    let linkedInterest = null;
    if (interestLink?.id) {
      linkedInterest = this.interests.get(interestLink.id) || null;
      if (!linkedInterest || linkedInterest.deleted || linkedInterest.status !== 'a_appeler') {
        throw conflictError('Patient déjà retiré de la liste d’attente', {
          remoteRevision: Number(linkedInterest?.revision || 0),
        });
      }
      if (Number(linkedInterest.revision) !== Number(interestLink.expectedRevision)) {
        throw conflictError('Patient modifié sur un autre poste', {
          remoteRevision: Number(linkedInterest.revision),
        });
      }
    }

    if ((scheduleChanged || existing?.status === 'annule') && appointment.status !== 'annule'
      && this.#countSlotOccupancy(appointment.date, appointment.time, id) >= CLINIC_SLOT_CAPACITY) {
      throw conflictError('Ce créneau est déjà pris', { remoteRevision });
    }
    const duplicate = this.#duplicateCallNumber(appointment);
    if (duplicate) {
      throw conflictError(`Le numéro ${appointment.callNumber} est déjà utilisé par ${duplicate.patientName}`, {
        remoteRevision,
      });
    }

    const stored = {
      ...clone(appointment),
      revision: nextRevision,
      createdAt,
      updatedAt,
      deleted: false,
      deletedAt: null,
    };
    this.appointments.set(id, stored);

    if (linkedInterest) {
      linkedInterest.status = 'planifie';
      linkedInterest.appointmentId = id;
      linkedInterest.revision = Number(linkedInterest.revision || 0) + 1;
      linkedInterest.updatedAt = updatedAt;
    }

    const manifestUpdatedAt = this.#bumpManifest();
    return {
      appointment: this.getAppointment(id),
      interest: interestLink?.id ? this.getInterest(interestLink.id) : null,
      manifestUpdatedAt,
    };
  }

  scheduleShingrixSecondDose(id, expectedRevision) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw badRequest('Révision attendue invalide');
    const source = this.getAppointment(id);
    if (!source) throw goneError('Rendez-vous introuvable ou supprimé');
    if (source.revision !== expectedRevision) {
      throw conflictError('Rendez-vous modifié sur un autre poste', { remoteRevision: source.revision });
    }
    if (!source.vaccines.zona || source.vaccineDetails.shingrixDose !== '1' || source.status === 'annule') {
      throw badRequest('Le rendez-vous source doit être une première dose de Shingrix non annulée');
    }
    let linked = source.vaccineDetails.shingrixSecondDoseAppointmentId || '';
    if (!linked) {
      for (const row of this.appointments.values()) {
        if (row.vaccineDetails?.shingrixSourceAppointmentId === id) {
          linked = row.id;
          break;
        }
      }
    }
    if (linked) {
      return {
        sourceAppointment: source,
        appointment: this.getAppointment(linked),
        alreadyScheduled: true,
        manifestUpdatedAt: this.manifestUpdatedAt,
      };
    }

    const target = shingrixTargetDate(source.date);
    const limit = new Date(target);
    limit.setUTCFullYear(limit.getUTCFullYear() + 1);
    let slot = null;
    for (const day = new Date(target); day < limit && !slot; day.setUTCDate(day.getUTCDate() + 1)) {
      if (![1, 3, 4].includes(day.getUTCDay())) continue;
      const date = day.toISOString().slice(0, 10);
      for (let minute = 15 * 60; minute <= 17 * 60 + 30; minute += CLINIC_SLOT_STEP) {
        const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
        if (isClinicSlot(date, time) && this.#countSlotOccupancy(date, time) < CLINIC_SLOT_CAPACITY) {
          slot = { date, time };
          break;
        }
      }
    }
    if (!slot) {
      throw conflictError('Aucun créneau libre pour la deuxième dose dans un an', { remoteRevision: source.revision });
    }

    const followupId = crypto.randomUUID();
    const created = this.putAppointment({
      id: followupId,
      ...slot,
      name: source.name,
      phone: source.phone,
      ramq: source.ramq,
      birthDate: source.birthDate,
      vaccines: { zona: true },
      status: 'planifie',
      notes: '',
      vaccineDetails: { shingrixDose: '2', shingrixSourceAppointmentId: id },
    }, followupId, 0, null, shingrixCreation).appointment;

    const storedSource = this.appointments.get(id);
    storedSource.vaccineDetails = {
      ...storedSource.vaccineDetails,
      shingrixSecondDoseAppointmentId: followupId,
    };
    storedSource.revision = Number(storedSource.revision || 0) + 1;
    storedSource.updatedAt = nextTimestamp(source.updatedAt);

    return {
      sourceAppointment: this.getAppointment(id),
      appointment: created,
      alreadyScheduled: false,
      manifestUpdatedAt: this.#bumpManifest(),
    };
  }

  returnAppointmentToInterest(raw, id, expectedRevision, interestLink = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('Rendez-vous requis');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw badRequest('Révision attendue invalide');
    const source = this.getAppointment(id);
    if (!source) throw goneError('Rendez-vous introuvable ou supprimé');
    if (source.revision !== expectedRevision) {
      throw conflictError('Rendez-vous modifié sur un autre poste', { remoteRevision: source.revision });
    }
    if (!['planifie', 'present', 'absent'].includes(source.status)) {
      throw conflictError('Ce rendez-vous ne peut pas retourner à la liste d’attente', { remoteRevision: source.revision });
    }

    const linked = [...this.interests.values()].filter((row) => !row.deleted && row.appointmentId === id);
    if (linked.length > 1 || (linked.length === 1 && linked[0].status !== 'planifie')) {
      throw conflictError('Liens de liste d’attente ambigus ou invalides', { remoteRevision: source.revision });
    }
    const existing = linked[0] || null;
    if (interestLink.id != null && (!existing || interestLink.id !== existing.id)) {
      throw conflictError('Patient lié différent ou introuvable', { remoteRevision: Number(existing?.revision || 0) });
    }
    if (existing && (!Number.isSafeInteger(interestLink.expectedRevision) || interestLink.expectedRevision < 0)) {
      throw badRequest('Révision de liste d’attente requise et valide');
    }
    if (existing && Number(existing.revision) !== interestLink.expectedRevision) {
      throw conflictError('Patient modifié sur un autre poste', { remoteRevision: Number(existing.revision) });
    }
    if (raw.vaccineDetails && Object.prototype.hasOwnProperty.call(raw.vaccineDetails, 'doseNumbers')) {
      normalizeVaccineDetails({ doseNumbers: raw.vaccineDetails.doseNumbers });
    }
    const details = raw.vaccineDetails === undefined ? source.vaccineDetails : {
      ...source.vaccineDetails,
      ...raw.vaccineDetails,
      doseNumbers: { ...source.vaccineDetails.doseNumbers, ...raw.vaccineDetails?.doseNumbers },
      injectionArms: { ...source.vaccineDetails.injectionArms, ...raw.vaccineDetails?.injectionArms },
      administeredVaccines: { ...source.vaccineDetails.administeredVaccines, ...raw.vaccineDetails?.administeredVaccines },
    };
    const edited = { ...source, ...raw, vaccineDetails: details };
    if (String(edited.notes || '').trim().length > 2000) throw badRequest('Notes trop longues (maximum 2000 caractères)');
    const appointment = validateAppointment({ ...edited, date: source.date, time: source.time, status: 'annule', callNumber: '' }, id);
    preserveShingrixLinks(appointment.vaccineDetails, source.vaccineDetails);
    const interestId = existing?.id || crypto.randomUUID();
    let notes = appointment.notes;
    const existingNotes = existing?.notes || '';
    if (existingNotes && existingNotes !== notes) {
      notes = `${notes}${notes ? '\n\n' : ''}[Notes de la liste d’attente précédente]\n${existingNotes}`;
    }
    if (notes.length > 2000) throw badRequest('Notes combinées trop longues (maximum 2000 caractères)');
    const interest = validateInterest({ ...appointment, id: interestId, notes }, interestId);
    const updatedAt = nowISO();

    const storedInterest = {
      ...clone(interest),
      status: 'a_appeler',
      appointmentId: '',
      revision: Number(existing?.revision || 0) + 1,
      createdAt: existing?.createdAt || updatedAt,
      updatedAt,
      deleted: false,
      deletedAt: null,
    };
    this.interests.set(interestId, storedInterest);

    const storedAppt = this.appointments.get(id);
    Object.assign(storedAppt, clone(appointment), {
      status: 'annule',
      callNumber: '',
      revision: Number(storedAppt.revision || 0) + 1,
      updatedAt,
      deleted: true,
      deletedAt: updatedAt,
    });

    return {
      appointment: clone(storedAppt),
      interest: this.getInterest(interestId),
      manifestUpdatedAt: this.#bumpManifest(),
    };
  }

  listInterests() {
    return [...this.interests.values()]
      .filter((row) => !row.deleted && ['a_appeler', 'planifie'].includes(row.status))
      .map((row) => this.#publicInterest(row))
      .sort((a, b) => (
        a.name.localeCompare(b.name, 'fr-CA', { sensitivity: 'base' })
        || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      ));
  }

  getInterest(id) {
    return this.#publicInterest(this.interests.get(id));
  }

  putInterest(raw, id, expectedRevision) {
    const interest = validateInterest(raw, id);
    const existing = this.interests.get(id) || null;
    if (existing?.deleted || existing?.status === 'planifie') {
      throw goneError('Patient déjà retiré de la liste d’attente');
    }
    const remoteRevision = Number(existing?.revision || 0);
    if (remoteRevision !== Number(expectedRevision)) {
      throw conflictError('Patient modifié sur un autre poste', { remoteRevision });
    }
    const updatedAt = nowISO();
    const nextRevision = remoteRevision + 1;
    const stored = {
      ...clone(interest),
      status: 'a_appeler',
      appointmentId: '',
      revision: nextRevision,
      createdAt: existing?.createdAt || updatedAt,
      updatedAt,
      deleted: false,
      deletedAt: null,
    };
    this.interests.set(id, stored);
    const manifestUpdatedAt = this.#bumpManifest();
    return { interest: this.getInterest(id), manifestUpdatedAt };
  }

  deleteInterest(id, expectedRevision) {
    const existing = this.interests.get(id) || null;
    if (!existing || existing.deleted || existing.status !== 'a_appeler' || Number(existing.revision) !== Number(expectedRevision)) {
      throw conflictError('Patient modifié sur un autre poste', { remoteRevision: Number(existing?.revision || 0) });
    }
    const deletedAt = nowISO();
    existing.deleted = true;
    existing.deletedAt = deletedAt;
    existing.updatedAt = deletedAt;
    existing.revision = Number(existing.revision || 0) + 1;
    return { ok: true, manifestUpdatedAt: this.#bumpManifest() };
  }

  deleteAppointment(id, expectedRevision) {
    const existing = this.appointments.get(id) || null;
    if (!existing || Number(existing.revision) !== Number(expectedRevision)) {
      throw conflictError('Rendez-vous modifié sur un autre poste', { remoteRevision: Number(existing?.revision || 0) });
    }
    const deletedAt = nowISO();
    if (!existing.deleted) {
      existing.deleted = true;
      existing.deletedAt = deletedAt;
      existing.updatedAt = deletedAt;
      existing.revision = Number(existing.revision || 0) + 1;
    }
    return { ok: true, manifestUpdatedAt: this.#bumpManifest() };
  }

  getManifest() {
    const active = [];
    const deletedAppointments = [];
    for (const row of this.appointments.values()) {
      if (row.deleted) {
        deletedAppointments.push({ id: row.id, revision: Number(row.revision || 0), deletedAt: row.deletedAt });
      } else {
        active.push({ id: row.id, revision: Number(row.revision || 0), updatedAt: row.updatedAt });
      }
    }
    const interests = [];
    const deletedInterests = [];
    for (const row of this.interests.values()) {
      if (row.deleted) {
        deletedInterests.push({ id: row.id, revision: Number(row.revision || 0), deletedAt: row.deletedAt });
      } else if (['a_appeler', 'planifie'].includes(row.status)) {
        interests.push({ id: row.id, revision: Number(row.revision || 0), updatedAt: row.updatedAt });
      }
    }
    return {
      schemaVersion: SCHEMA_VERSION,
      updatedAt: this.manifestUpdatedAt,
      appointments: active,
      deletedAppointments,
      interests,
      deletedInterests,
    };
  }

  bootstrap() {
    const { settings, baseUpdatedAt } = this.getSettings();
    return {
      schemaVersion: SCHEMA_VERSION,
      appointments: this.listAppointments(),
      interests: this.listInterests(),
      manifest: this.getManifest(),
      settings,
      settingsUpdatedAt: baseUpdatedAt,
    };
  }

  exportPayload() {
    const interests = [...this.interests.values()]
      .filter((row) => !row.deleted)
      .map((row) => this.#publicInterest(row))
      .sort((a, b) => (
        a.name.localeCompare(b.name, 'fr-CA', { sensitivity: 'base' })
        || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      ));
    const shingrixLinks = [];
    for (const row of this.appointments.values()) {
      const followupId = row.vaccineDetails?.shingrixSecondDoseAppointmentId;
      if (followupId) shingrixLinks.push({ sourceAppointmentId: row.id, secondDoseAppointmentId: followupId });
    }
    const settingsData = this.getSettings();
    return {
      backupType: BACKUP_TYPE,
      backupVersion: BACKUP_VERSION,
      pharmacyId: this.pharmacyId,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: nowISO(),
      settings: settingsData.settings,
      settingsUpdatedAt: settingsData.baseUpdatedAt,
      appointments: this.listAppointments(),
      shingrixLinks,
      interests,
      manifest: this.getManifest(),
    };
  }

  validateBackupPayload(payload, { replace = false, allowLegacyType = true, allowCrossPharmacy = false } = {}) {
    const isLegacyReclamacie = allowLegacyType && payload?.backupType === LEGACY_BACKUP_TYPE;
    const validType = payload?.backupType === BACKUP_TYPE || isLegacyReclamacie;
    const validPharmacyId = payload?.pharmacyId === this.pharmacyId
      || (allowCrossPharmacy && isLegacyReclamacie
        && typeof payload?.pharmacyId === 'string' && PHARMACY_ID_PATTERN.test(payload.pharmacyId));
    if (!payload || !validType || payload.backupVersion !== BACKUP_VERSION
      || !validPharmacyId || !Array.isArray(payload.appointments) || !Array.isArray(payload.interests)) {
      throw badRequest('Sauvegarde invalide ou créée pour une autre pharmacie');
    }
    const incomingSettings = payload.settings === undefined ? null : validateSettings(payload.settings);
    const incomingSettingsUpdatedAt = incomingSettings ? reviewTimestamp(payload.settingsUpdatedAt) : '';
    const deletedAppointments = Array.isArray(payload.manifest?.deletedAppointments)
      ? payload.manifest.deletedAppointments
      : (Array.isArray(payload.deletedAppointments) ? payload.deletedAppointments : []);
    const deletedInterests = Array.isArray(payload.manifest?.deletedInterests)
      ? payload.manifest.deletedInterests
      : (Array.isArray(payload.deletedInterests) ? payload.deletedInterests : []);
    const validatedAppointments = payload.appointments.map((raw) => ({ raw, appointment: validateAppointment(raw, raw?.id) }));
    const validatedInterests = payload.interests.map((raw) => ({ raw, interest: validateBackupInterest(raw) }));
    const seenAppointmentIds = new Set();
    for (const { appointment } of validatedAppointments) {
      if (seenAppointmentIds.has(appointment.id)) throw badRequest('Sauvegarde invalide : identifiant dupliqué');
      seenAppointmentIds.add(appointment.id);
    }
    const seenInterestIds = new Set();
    for (const { interest } of validatedInterests) {
      if (seenInterestIds.has(interest.id)) throw badRequest('Backup invalide: identifiant dupliqué');
      seenInterestIds.add(interest.id);
    }
    const invalidTombstone = [...deletedAppointments, ...deletedInterests].find((item) => (
      !item || typeof item.id !== 'string' || !item.id || typeof item.deletedAt !== 'string' || !item.deletedAt
      || (item.revision != null && (!Number.isSafeInteger(Number(item.revision)) || Number(item.revision) < 1))
    ));
    if (invalidTombstone) throw badRequest('Backup invalide: suppression invalide');

    const incomingAppointmentIds = seenAppointmentIds;
    const incomingInterestIds = seenInterestIds;
    const deletedAppointmentIds = new Set(deletedAppointments.map((item) => item.id));
    const deletedInterestIds = new Set(deletedInterests.map((item) => item.id));
    if ([...incomingAppointmentIds].some((id) => deletedAppointmentIds.has(id))
      || [...incomingInterestIds].some((id) => deletedInterestIds.has(id))) {
      throw badRequest('Sauvegarde invalide : élément actif et supprimé');
    }
    const linkedAppointmentWillExist = (id) => {
      if (incomingAppointmentIds.has(id) || deletedAppointmentIds.has(id)) return true;
      return Boolean(!replace && this.appointments.has(id));
    };
    const invalidInterestLink = validatedInterests.find(({ interest }) => (
      interest.status === 'planifie' && !linkedAppointmentWillExist(interest.appointmentId)
    ));
    if (invalidInterestLink) throw badRequest('Sauvegarde invalide : rendez-vous lié introuvable');
    if (payload.shingrixLinks !== undefined && !Array.isArray(payload.shingrixLinks)) {
      throw badRequest('Backup invalide: liens Shingrix');
    }
    for (const link of payload.shingrixLinks || []) {
      strictObject(link, ['sourceAppointmentId', 'secondDoseAppointmentId'], 'Lien Shingrix');
      const sourceId = boundedString(link.sourceAppointmentId, 100, 'Source Shingrix');
      const followupId = boundedString(link.secondDoseAppointmentId, 100, 'Deuxième dose Shingrix');
      if (!sourceId || !followupId || sourceId === followupId) throw badRequest('Backup invalide: lien Shingrix');
    }
    return {
      incomingSettings,
      incomingSettingsUpdatedAt,
      deletedAppointments,
      deletedInterests,
      validatedAppointments,
      validatedInterests,
      incomingAppointmentIds,
      incomingInterestIds,
      shingrixLinks: payload.shingrixLinks || [],
    };
  }

  importPayload(payload, { replace = false, allowLegacyType = true, allowCrossPharmacy = false } = {}) {
    const parsed = this.validateBackupPayload(payload, { replace, allowLegacyType, allowCrossPharmacy });
    const snapshot = this.toPlainState();
    const restoreAt = nowISO();
    let imported = 0;
    let skipped = 0;

    try {
      if (replace) {
        for (const row of this.appointments.values()) {
          if (!row.deleted && !parsed.incomingAppointmentIds.has(row.id)) {
            row.deleted = true;
            row.deletedAt = restoreAt;
            row.updatedAt = restoreAt;
            row.revision = Number(row.revision || 0) + 1;
          }
        }
        for (const row of this.interests.values()) {
          if (!row.deleted && !parsed.incomingInterestIds.has(row.id)) {
            row.deleted = true;
            row.deletedAt = restoreAt;
            row.updatedAt = restoreAt;
            row.revision = Number(row.revision || 0) + 1;
          }
        }
      }

      for (const { raw, appointment } of parsed.validatedAppointments) {
        const existing = this.appointments.get(appointment.id) || null;
        const existingDetails = existing ? existing.vaccineDetails : null;
        preserveShingrixLinks(appointment.vaccineDetails, existingDetails, backupRestore);
        const incomingRevision = Number(appointment.revision || 0);
        const storedRevision = replace && existing
          ? Math.max(incomingRevision, Number(existing.revision || 0) + 1)
          : incomingRevision;
        if (existing && !replace && ((!existing.deleted && Number(existing.revision) >= incomingRevision) || existing.deleted)) {
          skipped += 1;
          continue;
        }
        const updatedAt = replace && existing ? restoreAt : (raw.updatedAt || nowISO());
        const createdAt = raw.createdAt || existing?.createdAt || updatedAt;
        this.appointments.set(appointment.id, {
          ...clone(appointment),
          revision: storedRevision,
          createdAt,
          updatedAt,
          deleted: false,
          deletedAt: null,
        });
        imported += 1;
      }

      for (const { raw, interest } of parsed.validatedInterests) {
        const existing = this.interests.get(interest.id) || null;
        const incomingRevision = Number(interest.revision || 0);
        if (existing && !replace && (existing.deleted || Number(existing.revision) >= incomingRevision)) {
          skipped += 1;
          continue;
        }
        const storedRevision = replace && existing
          ? Math.max(incomingRevision, Number(existing.revision || 0) + 1)
          : incomingRevision;
        const updatedAt = replace && existing ? restoreAt : (raw.updatedAt || nowISO());
        const createdAt = raw.createdAt || existing?.createdAt || updatedAt;
        this.interests.set(interest.id, {
          ...clone(interest),
          revision: storedRevision,
          createdAt,
          updatedAt,
          deleted: false,
          deletedAt: null,
        });
        imported += 1;
      }

      for (const tombstone of parsed.deletedAppointments) {
        const id = String(tombstone?.id || '');
        const deletedAt = String(tombstone?.deletedAt || '');
        const incomingRevision = tombstone?.revision == null ? null : Number(tombstone.revision);
        if (!id || !deletedAt) { skipped += 1; continue; }
        const existing = this.appointments.get(id) || null;
        if (existing && incomingRevision != null && Number(existing.revision || 0) >= incomingRevision) { skipped += 1; continue; }
        if (existing && incomingRevision == null && !existing.deleted && existing.updatedAt > deletedAt) { skipped += 1; continue; }
        if (existing?.deleted && incomingRevision == null && (existing.deletedAt || existing.updatedAt) >= deletedAt) { skipped += 1; continue; }
        const storedRevision = incomingRevision == null ? Number(existing?.revision || 0) + 1 : incomingRevision;
        if (existing) {
          existing.deleted = true;
          existing.deletedAt = deletedAt;
          existing.updatedAt = deletedAt;
          existing.revision = storedRevision;
        } else {
          this.appointments.set(id, {
            id, date: '', time: '', name: '', phone: '', ramq: '', birthDate: '',
            vaccines: emptyVaccinesMap(), vaccineDetails: normalizeVaccineDetails({}),
            otherVaccine: '', callNumber: '', status: 'annule', notes: '',
            revision: storedRevision || 1, createdAt: deletedAt, updatedAt: deletedAt,
            deleted: true, deletedAt,
          });
        }
      }

      for (const tombstone of parsed.deletedInterests) {
        const id = String(tombstone.id);
        const deletedAt = String(tombstone.deletedAt);
        const incomingRevision = tombstone.revision == null ? null : Number(tombstone.revision);
        const existing = this.interests.get(id) || null;
        if (existing && incomingRevision != null && Number(existing.revision || 0) >= incomingRevision) { skipped += 1; continue; }
        if (existing && incomingRevision == null && !existing.deleted && existing.updatedAt > deletedAt) { skipped += 1; continue; }
        if (existing?.deleted && incomingRevision == null && (existing.deletedAt || existing.updatedAt) >= deletedAt) { skipped += 1; continue; }
        const storedRevision = incomingRevision == null ? Number(existing?.revision || 0) + 1 : incomingRevision;
        if (existing) {
          existing.deleted = true;
          existing.deletedAt = deletedAt;
          existing.updatedAt = deletedAt;
          existing.revision = storedRevision;
        } else {
          this.interests.set(id, {
            id, name: '', phone: '', ramq: '', birthDate: '',
            vaccines: emptyVaccinesMap(), vaccineDetails: normalizeVaccineDetails({}),
            otherVaccine: '', notes: '', status: 'a_appeler', appointmentId: '',
            revision: storedRevision || 1, createdAt: deletedAt, updatedAt: deletedAt,
            deleted: true, deletedAt,
          });
        }
      }

      for (const link of parsed.shingrixLinks) {
        const sourceId = boundedString(link.sourceAppointmentId, 100, 'Source Shingrix');
        const followupId = boundedString(link.secondDoseAppointmentId, 100, 'Deuxième dose Shingrix');
        for (const [id, key, value] of [
          [sourceId, SHINGRIX_LINK_KEYS[0], followupId],
          [followupId, SHINGRIX_LINK_KEYS[1], sourceId],
        ]) {
          const row = this.appointments.get(id);
          if (!row) throw badRequest('Backup invalide: rendez-vous Shingrix introuvable');
          if (row.vaccineDetails[key] && row.vaccineDetails[key] !== value) {
            throw badRequest('Sauvegarde invalide : lien Shingrix incohérent');
          }
          row.vaccineDetails[key] = value;
        }
      }

      for (const [id, row] of this.appointments) {
        for (const [key, reverse] of [
          [SHINGRIX_LINK_KEYS[0], SHINGRIX_LINK_KEYS[1]],
          [SHINGRIX_LINK_KEYS[1], SHINGRIX_LINK_KEYS[0]],
        ]) {
          const linked = row.vaccineDetails?.[key];
          const target = linked ? this.appointments.get(linked) : null;
          if (linked && (linked === id || !target || target.vaccineDetails?.[reverse] !== id)) {
            throw badRequest('Sauvegarde invalide : lien Shingrix incohérent');
          }
        }
      }

      if (parsed.incomingSettings) {
        const current = this.getSettings();
        if (replace || !current.baseUpdatedAt || Date.parse(parsed.incomingSettingsUpdatedAt) > Date.parse(current.baseUpdatedAt)) {
          this.settingsUpdatedAt = nextTimestamp(current.baseUpdatedAt);
          this.settings = {
            pharmacistName: parsed.incomingSettings.pharmacistName,
            licenseNumber: parsed.incomingSettings.licenseNumber,
            ...(parsed.incomingSettings.vaccineLots?.length ? { vaccineLots: parsed.incomingSettings.vaccineLots } : {}),
          };
        }
      }
      this.#bumpManifest();
      return { ok: true, imported, skipped, manifest: this.getManifest() };
    } catch (error) {
      this.loadPlainState(snapshot);
      throw error;
    }
  }
}
