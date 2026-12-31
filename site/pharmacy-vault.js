// Encrypted client-side Pharmacy Vault engine with event-sourced sync, deterministic
// multi-workstation merging, kiosk inbox ingestion, encrypted backups/restores, and
// a drop-in dispatcher for site/tableau.js. Zero external imports for Node & browser parity.

const DEFAULT_HOURS = {
  slotMinutes: 30,
  days: {
    mon: { open: true, start: '09:00', end: '18:00' },
    tue: { open: true, start: '09:00', end: '18:00' },
    wed: { open: true, start: '09:00', end: '18:00' },
    thu: { open: true, start: '09:00', end: '18:00' },
    fri: { open: true, start: '09:00', end: '18:00' },
    sat: { open: true, start: '09:00', end: '17:00' },
    sun: { open: true, start: '10:00', end: '17:00' },
  },
};

const STATES = new Set(['received', 'callback', 'done', 'cancelled', 'unreachable', 'refused']);
const APPROACHES = new Set(['counter', 'phone', 'assisted', 'tablet', 'web']);
const URGENCIES = new Set(['urgent', 'semi-urgent', 'non-urgent']);
const FOLLOWUP_STATUSES = new Set(['pending', 'completed', 'cancelled']);
const FOLLOWUP_OUTCOMES = new Set(['intervention', 'stable', 'adjusted', 'referred', 'unreachable', 'other']);
const WORKFLOW_STEPS = new Set([
  'patient_form', 'tech_confirmed', 'pharmacist_eval', 'intervention', 'documentation', 'follow_up', 'completed',
]);
const PROGRESS_STEPS = [
  { id: 'patient_form', label: 'Formulaire patient', target: 'section-patient-form' },
  { id: 'tech_confirmed', label: 'Tech / ATP', target: 'section-tech-intake' },
  { id: 'intervention', label: 'Intervention pharmacien', target: 'section-pharmacist-eval' },
  { id: 'follow_up', label: 'Suivi', target: 'section-followups' },
  { id: 'completed', label: 'Terminé', target: 'section-followups' },
];
const CATEGORY_LABELS = {
  consultation: 'Consultation',
  voyage: 'Santé voyage',
  travel: 'Santé voyage',
  vaccination: 'Vaccination',
  cou: 'COU',
  'nouveau-dossier': 'Nouveau dossier',
  'new-rx': 'Nouveau dossier',
};
function categoryOf(c) {
  const raw = String(c?.form?.answers?.category ?? c?.form?.intent ?? c?.category ?? 'consultation').trim().toLowerCase();
  let key = Object.hasOwn(CATEGORY_LABELS, raw) ? raw : 'consultation';
  if (key === 'travel') key = 'voyage';
  if (key === 'new-rx') key = 'nouveau-dossier';
  return { id: key, label: CATEGORY_LABELS[key] ?? 'Consultation' };
}
const PL67_STATES = new Set(['unknown', 'needs-information', 'pharmacist-confirmed', 'not-applicable']);
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
function isValidCalendarDate(value) {
  const s = String(value ?? '').trim();
  if (!DATE_ONLY.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
const ASSISTED_INTENTS = new Set(['symptoms', 'renewal', 'chronic-followup', 'prevention', 'other', 'consultation', 'voyage', 'cou', 'vaccination', 'nouveau-dossier']);
const ASSISTED_CATEGORIES = new Set(['consultation', 'voyage', 'cou', 'vaccination', 'nouveau-dossier']);
const ASSISTED_ANSWER_ENUMS = {
  forSelf: ['self', 'other'],
  alreadyConsulted: ['yes', 'no', 'unknown'],
  familyDoctorAware: ['yes', 'no', 'unknown'],
  course: ['sudden', 'progressive', 'unknown'],
  smoking: ['no', 'yes', 'former'],
  alcohol: ['no', 'yes'],
  otherPharmacy: ['no', 'yes'],
  medsChanged: ['no', 'yes'],
  otcNatural: ['no', 'yes'],
};
const ASSISTED_ANSWER_TEXT = {
  reason: 1000, product: 300, productRecommendedBy: 200, onset: 200,
  location: 200, quality: 200, onsetCircumstances: 300, aggravating: 300,
  relieving: 300, associated: 1000, labs: 500, tried: 1000,
  smokingAmount: 100, alcoholPerWeek: 100, otherPharmacyDetails: 500,
  medsChangedDetails: 500, otcNaturalDetails: 500, other: 1000,
};
const EMAIL_BASIC = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TERMS_VERSION = '2026-12-04-v1';
const TERMS_HASH = 'vault-terms-2026-12-04-v1';
export const PHARMASOINS_COUNTERSIGNER = Object.freeze({
  party: 'Pharmasoins (pharmasoins.ca)',
  roleFr: 'Responsable de la protection des renseignements personnels (RPRP) — Pharmacien',
  roleEn: 'Privacy Officer (RPRP) — Pharmacist',
  contact: 'confidentialite@pharmasoins.ca',
  jurisdiction: 'Québec (Montréal · ca-montreal-1)',
  legalBasisFr: 'Signature électronique bilatérale conforme à la LCCJTI (RLRQ, c. C-1.1, art. 39–40) et au C.c.Q. (art. 2827)',
  legalBasisEn: 'Bilateral electronic signature under Quebec LCCJTI (CQLR c. C-1.1, ss. 39–40) and C.C.Q. (art. 2827)',
});
export const ART77_MANDATE_VERSION = '2026-12-29-v3';
export const ART77_MANDATE_CANONICAL_TEXT = [
  'PHARMASOINS — ENTENTE BILATÉRALE DE CONFORMITÉ ET DE GOUVERNANCE (LOI 25 / LRSSS ART. 77 / LCCJTI)',
  'Version : 2026-12-29-v3 | Parties : (1) La pharmacie signataire (propriétaire / RPRP) et (2) Pharmasoins (pharmasoins.ca, RPRP : confidentialite@pharmasoins.ca, hébergement Québec ca-montreal-1). Logiciel libre GNU GPLv3 fourni « tel quel » (AS-IS, SANS GARANTIE).',
  '1. Acceptation préalable obligatoire : les services faisant transiter des enveloppes chiffrées via pharmasoins.ca (relais QR en ligne <= 24 h et accès à distance chiffré) ainsi que les connexions directes externes (IA CQL Canada, SMS externe) demeurent verrouillés tant que le pharmacien propriétaire ou RPRP n’a pas signé électroniquement la présente entente. Le mode local strict (dossier local chiffré + code QR hors ligne PSV1: + IA locale) demeure utilisable en tout temps sans transit serveur.',
  '2. Services zéro-connaissance hébergés au Québec (pharmasoins.ca · ca-montreal-1) : lorsqu’activés par la pharmacie après signature, le relais QR en ligne (public-inbox, supprimé à la réception ou au plus tard après 24 h) et le miroir d’accès à distance chiffrent les données sur l’appareil avant transmission (ECDH P-256 / AES-256-GCM / PBKDF2 600 000 itérations). Pharmasoins s’engage à maintenir l’hébergement au Québec (ca-montreal-1), à ne conserver aucune clé de déchiffrement, à ne journaliser aucun renseignement de santé personnel et à notifier sans délai tout incident de confidentialité via confidentialite@pharmasoins.ca (Loi 25 art. 3.5–3.8 / art. 18.3, LRSSS art. 77).',
  '3. Fournisseurs directs externes (BYOK — contrats à 2 parties) : pour l’IA souveraine (Canada Quant Labs Inc., direct.api.cql.ca/v1, Colombie-Britannique, ZDR 0 jour) ou les SMS génériques sans donnée patient (Pingram, ClickSend, VoIP.ms, Telnyx), la pharmacie contracte directement avec chaque fournisseur choisi, active les garanties de résidence canadienne et n’y transmet aucun identifiant direct patient.',
  '4. Mode Référence publique et auto-hébergement : le mode démo sur pharmasoins.ca est réservé aux requêtes dénominalisées (pare-feu client actif). La pharmacie peut aussi auto-héberger le code GNU GPLv3 sur sa propre infrastructure sans dépendre de pharmasoins.ca.',
  '5. Obligations du propriétaire / RPRP de la pharmacie : la pharmacie demeure responsable de ses dossiers locaux, de son EFVP (art. 106 et 78 LRSSS / art. 17 Loi 25, incluant tout transfert hors Québec), de son registre PST (art. 107 LRSSS), de son registre des communications externes (art. 265 LRSSS) et de son registre des incidents.',
  '6. Avertissements cliniques et droit impératif : Pharmasoins n’est pas certifié PST/TGV par Santé Québec (realPatientReady: false), ne pose aucun diagnostic et ne remplace ni le jugement du pharmacien ni le 911 / Info-Santé 811. Les règles d’ordre public du Code civil du Québec (art. 1437, 1474–1476) demeurent pleinement applicables.',
  '7. Contresignature électronique bilatérale (LCCJTI art. 39–40 / C.c.Q. art. 2827) : la signature du pharmacien propriétaire / RPRP (nom, titre, cases explicites non précochées, horodatage et empreinte SHA-256) et la contresignature électronique permanente de Pharmasoins (pharmasoins.ca — RPRP · confidentialite@pharmasoins.ca, accompagnée d’un reçu serveur horodaté et scellé par HMAC-SHA256 à l’activation) lient les deux parties pour la version exacte présentée et sont conservées au journal d’audit (révocables en tout temps).',
].join('\n');
export const ART77_MANDATE_SHA256 = 'ecfe9710d85c7c10624bd7c13542f519bdae31312de444e4ad9d7740df51d11a';
export const PATIENT_PORTABILITY_SCHEMA = 'pharmasoins.patient-portability.v1';
export const DESTRUCTION_CERTIFICATE_SCHEMA = 'pharmasoins.destruction-certificate.v1';
export const DEFAULT_CLOSED_CASE_RETENTION_DAYS = 730;
const MIN_RETENTION_DAYS = 30;
const MAX_RETENTION_DAYS = 3650;
const CLOSED_CASE_STATUSES = new Set(['done', 'cancelled', 'unreachable', 'refused']);
const RIGHTS_REQUEST_TYPES = new Set(['access', 'portability', 'rectification', 'deletion']);
const RIGHTS_REQUEST_STATUSES = new Set(['open', 'fulfilled', 'refused']);
export const LEGACY_SUIVIS_SOURCE = 'reclamacie-suivis';
const LEGACY_SUIVIS_MAX_BYTES = 5 * 1024 * 1024;
const LEGACY_SUIVIS_MAX_ENTRIES = 5000;
const LEGACY_SUIVIS_MAX_OCCURRENCES = 20000;

const clone = (v) => structuredClone(v);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const cleanStr = (v, max = 500) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const cleanMultiline = (v, max = 2000) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuote = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuote && text[i + 1] === '"') {
        field += '"';
        i += 1;
        continue;
      }
      inQuote = !inQuote;
      continue;
    }
    if (ch === ',' && !inQuote) {
      row.push(field.trim());
      field = '';
      continue;
    }
    if ((ch === '\n' || ch === '\r') && !inQuote) {
      if (field || row.length > 0) {
        row.push(field.trim());
        if (row.some((cell) => cell !== '')) rows.push(row);
      }
      row = [];
      field = '';
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      continue;
    }
    field += ch;
  }
  if (field || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  return rows;
}

function normalizeLegacyActType(raw) {
  const clean = cleanStr(raw, 120);
  const low = clean.toLowerCase();
  if (!low) return 'suivi-clinique';
  if (low === 'suivi clinique' || low === 'suivi-clinique') return 'suivi-clinique';
  if (low === 'vaccination' || low === 'vaccin') return 'vaccination';
  if (low === 'labo' || low === 'laboratoire') return 'labo';
  if (low === 'ajustement') return 'ajustement';
  if (low === 'autre' || low === 'other') return 'autre';
  return clean;
}

function normalizeLegacyPriority(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === '1' || v === 'urgent') return 'urgent';
  if (v === '2' || v === 'semi-urgent' || v === 'modere' || v === 'modéré') return 'semi-urgent';
  return 'non-urgent';
}

function followUpContentKey(item) {
  return [
    String(item?.rxNumber ?? '').trim().toLowerCase(),
    String(item?.rxRef ?? '').trim().toLowerCase(),
    String(item?.actType ?? '').trim().toLowerCase(),
    String(item?.dueOn ?? '').trim(),
    String(item?.occurrenceIndex || 1),
  ].join('|');
}

export function parseLegacyReclamacieSuivis(rawText, { fileName = '', pendingOnly = false, now = Date.now() } = {}) {
  if (typeof rawText !== 'string') throw new Error('Contenu du fichier invalide.');
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) throw new Error('Le fichier sélectionné est vide.');
  const byteLen = typeof TextEncoder === 'function' ? new TextEncoder().encode(trimmed).byteLength : trimmed.length * 2;
  if (byteLen > LEGACY_SUIVIS_MAX_BYTES) {
    throw new Error('Fichier trop volumineux (limite de 5 Mo).');
  }

  const lowerName = String(fileName ?? '').toLowerCase();
  const looksJson = trimmed.startsWith('[') || trimmed.startsWith('{') || lowerName.endsWith('.json');
  let format = looksJson ? 'reclamacie-suivis-json' : 'reclamacie-suivis-csv';
  let entries = [];

  if (looksJson) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('Fichier JSON invalide.');
    }
    if (Array.isArray(parsed)) {
      entries = parsed;
    } else if (isObj(parsed)) {
      if (parsed.backupType === 'reclamacie-vaccination' || ((parsed.version === 1 || parsed.version === 2) && isObj(parsed.cipher))) {
        throw new Error('Ce fichier est une sauvegarde de dossier ou de vaccination — utilisez « Restaurer une sauvegarde » ou l’onglet Vaccination.');
      }
      const candidate = parsed.suivis ?? parsed.items ?? parsed.followUps ?? parsed.data;
      if (!Array.isArray(candidate)) {
        throw new Error('Format JSON non reconnu : un tableau d’entrées de suivis est attendu.');
      }
      entries = candidate;
    } else {
      throw new Error('Format JSON non reconnu : un tableau d’entrées de suivis est attendu.');
    }
  } else {
    const rows = parseCsvRows(trimmed);
    if (rows.length < 2) {
      throw new Error('Fichier CSV vide ou sans lignes de données.');
    }
    const rawHeaders = rows[0].map((h) => String(h ?? '').trim());
    const headerAliases = {
      id: 'id',
      date: 'date',
      rxnumber: 'rxNumber',
      rx: 'rxNumber',
      rxref: 'rxRef',
      ref: 'rxRef',
      priority: 'priority',
      priorite: 'priority',
      priorité: 'priority',
      acte: 'acte',
      acttype: 'acte',
      intervaldays: 'intervalDays',
      plannedcount: 'plannedCount',
      status: 'status',
      statut: 'status',
      initials: 'initials',
      initiales: 'initials',
      notes: 'notes',
      note: 'notes',
      nextdue: 'nextDue',
      progress: 'progress',
      createdat: 'createdAt',
      ramq: 'ramq',
      patientramq: 'ramq',
      firstname: 'firstName',
      lastname: 'lastName',
      phone: 'phone',
    };
    const headers = rawHeaders.map((h) => headerAliases[h.toLowerCase()] ?? h);
    const hasRxHeader = headers.includes('rxNumber') || headers.includes('rxRef');
    const hasDateHeader = headers.includes('date') || headers.includes('nextDue');
    if (!hasRxHeader || !hasDateHeader) {
      throw new Error('En-têtes CSV non reconnus pour un export Réclamacie de suivis cliniques.');
    }
    entries = rows.slice(1).map((cells) => {
      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = (cells[idx] ?? '').trim();
      });
      return obj;
    });
  }

  if (entries.length === 0) throw new Error('Aucun suivi trouvé dans ce fichier.');
  if (entries.length > LEGACY_SUIVIS_MAX_ENTRIES) {
    throw new Error(`Trop d’entrées dans le fichier (${entries.length}, maximum ${LEGACY_SUIVIS_MAX_ENTRIES}).`);
  }

  const todayFallback = new Date(now).toISOString().slice(0, 10);
  const occurrences = [];
  let skippedInvalid = 0;
  let filteredCompleted = 0;

  for (const rawEntry of entries) {
    if (!isObj(rawEntry)) {
      skippedInvalid += 1;
      continue;
    }
    const rxNumber = cleanStr(rawEntry.rxNumber ?? rawEntry.rx, 64);
    const rxRef = cleanStr(rawEntry.rxRef ?? rawEntry.ref, 64);
    const note = cleanStr(rawEntry.notes ?? rawEntry.note, 1000);
    if (!rxNumber && !rxRef && !note) {
      skippedInvalid += 1;
      continue;
    }

    const actType = normalizeLegacyActType(rawEntry.acte ?? rawEntry.actType);
    const urgency = normalizeLegacyPriority(rawEntry.priority ?? rawEntry.urgency);
    const intervalDays = Math.min(365, Math.max(1, Math.round(Number(rawEntry.intervalDays) || 7)));
    const initials = cleanStr(rawEntry.initials, 16).toUpperCase();
    const ramq = cleanStr(rawEntry.ramq ?? rawEntry.patientRamq, 14).replace(/\s+/g, '').toUpperCase();
    const firstName = cleanStr(rawEntry.firstName ?? rawEntry.patientFirstName, 60);
    const lastName = cleanStr(rawEntry.lastName ?? rawEntry.patientLastName, 60);
    const phone = cleanStr(rawEntry.phone ?? rawEntry.patientPhone, 40);

    const rawCreated = rawEntry.createdAt ? Date.parse(String(rawEntry.createdAt)) : NaN;
    const rawDateStr = String(rawEntry.date ?? '').trim();
    const entryDate = isValidCalendarDate(rawDateStr)
      ? rawDateStr
      : (Number.isFinite(rawCreated) ? new Date(rawCreated).toISOString().slice(0, 10) : todayFallback);
    const parsedEntryDateMs = Date.parse(`${entryDate}T12:00:00Z`);
    const createdAt = Number.isFinite(rawCreated)
      ? rawCreated
      : (Number.isFinite(parsedEntryDateMs) ? parsedEntryDateMs : now);

    const rawStatus = String(rawEntry.status ?? '').trim().toLowerCase();
    const entryCompleted = rawStatus === 'complété' || rawStatus === 'complete' || rawStatus === 'completed';
    const seriesId = cleanStr(rawEntry.id, 80) || `${rxNumber}|${rxRef}|${actType}|${entryDate}`.toLowerCase();

    const rawFollowUps = Array.isArray(rawEntry.followups) ? rawEntry.followups : [];
    const validFollowUps = rawFollowUps
      .map((f, pos) => ({
        pos,
        idx: Number(f?.idx) > 0 ? Math.round(Number(f.idx)) : 0,
        dueDate: String(f?.dueDate ?? '').trim(),
        done: Boolean(f?.done),
        doneAt: String(f?.doneAt ?? '').trim(),
      }))
      .filter((f) => isValidCalendarDate(f.dueDate))
      .sort((a, b) => (a.idx || (a.pos + 1)) - (b.idx || (b.pos + 1)) || (a.pos - b.pos));

    let expanded = [];
    if (validFollowUps.length > 0) {
      const plannedCount = Math.min(24, Math.max(validFollowUps.length, Math.round(Number(rawEntry.plannedCount) || validFollowUps.length)));
      expanded = validFollowUps.map((f, pos) => {
        const occurrenceIndex = f.idx || (pos + 1);
        const isDone = f.done || entryCompleted;
        const doneAtMs = isDone && isValidCalendarDate(f.doneAt) ? Date.parse(`${f.doneAt}T12:00:00Z`) : NaN;
        return {
          occurrenceIndex,
          plannedCount,
          dueOn: f.dueDate,
          status: isDone ? 'completed' : 'pending',
          updatedAt: Number.isFinite(doneAtMs) ? doneAtMs : createdAt,
        };
      });
    } else {
      let doneCount = 0;
      let progressTotal = 0;
      if (typeof rawEntry.progress === 'string') {
        const match = rawEntry.progress.trim().match(/^(\d+)\s*\/\s*(\d+)$/);
        if (match) {
          doneCount = Number(match[1]);
          progressTotal = Number(match[2]);
        }
      }
      const plannedCount = Math.min(24, Math.max(1, Math.round(Number(rawEntry.plannedCount) || progressTotal || 1)));
      if (entryCompleted) doneCount = plannedCount;
      const nextDueRaw = String(rawEntry.nextDue ?? '').trim();
      const nextDue = isValidCalendarDate(nextDueRaw) ? nextDueRaw : '';
      const firstPendingIdx = doneCount < plannedCount ? (doneCount + 1) : null;
      for (let idx = 1; idx <= plannedCount; idx += 1) {
        const isDone = idx <= doneCount;
        const dueOn = (!isDone && nextDue && firstPendingIdx !== null)
          ? addDaysIso(nextDue, (idx - firstPendingIdx) * intervalDays)
          : addDaysIso(entryDate, intervalDays * idx);
        expanded.push({
          occurrenceIndex: idx,
          plannedCount,
          dueOn,
          status: isDone ? 'completed' : 'pending',
          updatedAt: createdAt,
        });
      }
    }

    for (const occ of expanded) {
      if (occurrences.length >= LEGACY_SUIVIS_MAX_OCCURRENCES) {
        throw new Error(`Trop d’échéances générées (maximum ${LEGACY_SUIVIS_MAX_OCCURRENCES}).`);
      }
      if (pendingOnly && occ.status === 'completed') {
        filteredCompleted += 1;
        continue;
      }
      const legacyImportKey = `${seriesId}#${occ.occurrenceIndex}#${occ.dueOn}`.toLowerCase();
      const record = {
        caseId: null,
        status: occ.status,
        dueOn: occ.dueOn,
        appointmentAt: null,
        urgency,
        createdAt,
        updatedAt: occ.updatedAt,
        patientFirstName: firstName || null,
        patientLastName: lastName || null,
        patientPhone: phone || null,
        patientRamq: ramq || null,
        rxNumber: rxNumber || null,
        rxRef: rxRef || null,
        actType,
        intervalDays,
        plannedCount: occ.plannedCount,
        occurrenceIndex: occ.occurrenceIndex,
        initials: initials || null,
        note: note || null,
        legacySource: LEGACY_SUIVIS_SOURCE,
        legacySeriesId: seriesId,
        legacyImportKey,
      };
      occurrences.push({
        ...record,
        contentKey: followUpContentKey(record),
      });
    }
  }

  return {
    ok: true,
    format,
    sourceEntries: entries.length,
    skippedInvalid,
    filteredCompleted,
    occurrences,
  };
}

function randomHex(bytes = 8) {
  const arr = crypto.getRandomValues(new Uint8Array(bytes));
  return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function monthKey(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function recentMonths(now = Date.now()) {
  const d = new Date(now);
  const curr = monthKey(now);
  const prevDate = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const prev = monthKey(prevDate.getTime());
  return prev === curr ? [curr] : [prev, curr];
}

function addDaysIso(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function parseEventIdFromFilename(relPath) {
  const slash = relPath.lastIndexOf('/');
  const base = slash >= 0 ? relPath.slice(slash + 1) : relPath;
  const under = base.lastIndexOf('_');
  if (under < 0 || !base.endsWith('.enc')) return null;
  return base.slice(under + 1, -4);
}

function deriveCaseCode(id) {
  const h = String(id ?? '').replace(/[^a-f0-9]/gi, '').toUpperCase().padEnd(8, '0');
  return `PS-${h.slice(0, 4)}-${h.slice(4, 8)}`;
}

function buildCaseSearchText(c) {
  const parts = [c?.caseCode, c?.id];
  const pushVals = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const val of Object.values(obj)) {
      if (typeof val === 'string' && val.trim()) parts.push(val);
      else if (typeof val === 'number' && Number.isFinite(val)) parts.push(String(val));
      else if (Array.isArray(val)) {
        for (const entry of val) {
          if (typeof entry === 'string') parts.push(entry);
          else if (entry && typeof entry === 'object') pushVals(entry);
        }
      }
    }
  };
  pushVals(c?.form?.identity);
  pushVals(c?.form?.answers);
  pushVals(c?.clinical?.techComplements);
  pushVals(c?.clinical?.evaluation);
  pushVals(c?.clinical?.intervention);
  pushVals(c?.clinical?.documentation);
  for (const n of Array.isArray(c?.notes) ? c.notes : []) {
    if (n?.text) parts.push(n.text);
  }
  for (const l of Array.isArray(c?.clinical?.labs) ? c.clinical.labs : []) {
    if (l?.analyte) parts.push(l.analyte);
    if (l?.value) parts.push(String(l.value));
  }
  for (const v of Array.isArray(c?.clinical?.vitals) ? c.clinical.vitals : []) {
    if (v?.note) parts.push(v.note);
  }
  return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 6000);
}

function computeWorkflowSteps(c, followUpCount = 0) {
  const stored = isObj(c.workflowSteps) ? c.workflowSteps : {};
  const clinical = isObj(c.clinical) ? c.clinical : {};
  const done = c.status === 'done';
  // Legacy `documentation` progress is consolidated into the intervention step.
  const documentationDone = Boolean(clinical.documentationSavedAt
    || String(clinical.documentation?.finalNote ?? '').trim()
    || stored.documentation === true);
  return {
    patient_form: true,
    tech_confirmed: Boolean(clinical.techConfirmedAt || c.approach === 'assisted' || stored.tech_confirmed === true || done),
    pharmacist_eval: Boolean(clinical.evalSavedAt
      || String(clinical.evaluation?.assessment ?? '').trim()
      || clinical.pl67?.confirmed
      || stored.pharmacist_eval === true || done),
    intervention: Boolean(clinical.interventionSavedAt
      || String(clinical.intervention?.summary ?? '').trim()
      || String(clinical.intervention?.patientSummary ?? '').trim()
      || stored.intervention === true || documentationDone || done),
    follow_up: Boolean(followUpCount > 0 || clinical.noFollowUpRequired === true || stored.follow_up === true || done),
    completed: Boolean(done || stored.completed === true),
    // Backwards-compatible alias for older clients that still read the documentation flag.
    documentation: documentationDone || Boolean(stored.documentation === true && stored.intervention === true),
  };
}

// Public-facing alias used by the dashboard contract and tests.
function computeAutoWorkflowSteps(c, followUpCount = 0) {
  return computeWorkflowSteps(c, followUpCount);
}

let cachedModules = null;
async function defaultBrowserModules() {
  if (cachedModules) return cachedModules;
  const [cryptoMod, metricsMod, defMod, vaccMod] = await Promise.all([
    import('/relay/v1/vault-crypto.js'),
    import('/relay/v1/clinical-metrics.js'),
    import('/relay/v1/central/handoff-definition.js'),
    import('/relay/v1/vaccination-domain.js?v=20261214-vacc1'),
  ]);
  cachedModules = {
    crypto: cryptoMod,
    metrics: metricsMod,
    definitions: defMod.STANDALONE_DEFINITIONS,
    vaccDomain: vaccMod,
  };
  return cachedModules;
}

const VACC_BACKUP_FORMAT = 'pharmasoins-vaccination-encrypted';

function createDefaultVaccinationState() {
  return {
    schemaVersion: 6,
    manifestUpdatedAt: '1970-01-01T00:00:00.000Z',
    settings: { pharmacistName: '', licenseNumber: '' },
    settingsUpdatedAt: '',
    appointments: {},
    interests: {},
  };
}

function createDefaultToolsState() {
  return {
    transferRequester: {
      pharmacyName: '',
      address: '',
      phone: '',
      fax: '',
      pharmacistName: '',
      licenseNumber: '',
      pharmacists: [],
    },
    timesheet: {
      pharmacyName: '',
      employees: [],
      activePresetId: '',
      presets: [],
    },
    references: [],
    posterLabel: '',
    updatedAt: '',
  };
}

export const DEFAULT_CHAT_TAB_ID = 'lab-general';
const MAX_CHAT_TABS = 50;
const MAX_CHAT_MESSAGES = 2000;
const MAX_CHAT_STICKIES = 30;
const MAX_CHAT_LINKS_PER_MSG = 5;
const MAX_LOCAL_CHAT_SENDERS = 12;
const CHAT_LINK_KINDS = new Set(['consultation', 'followup', 'vaccination', 'lab-req', 'avis-md', 'patient-plan', 'doc']);
const CHAT_ROLES = new Set(['pharmacist', 'atp', 'intern', 'resident', 'student', 'admin']);
const CHAT_ASSIGNEE_ROLES = new Set(['comptoir', 'atp', 'pharmacist']);
const CHAT_TASK_STATUSES = new Set(['todo', 'doing', 'done']);
const CHAT_SHIFT_SLOTS = new Set(['am', 'pm', 'evening']);
const CHAT_DUE_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CHAT_STICKY_COLORS = new Set(['amber', 'blue', 'teal', 'rose']);
const CHAT_FONT_SIZES = new Set(['sm', 'md', 'lg']);
const CHAT_FONT_FAMILIES = new Set(['sans', 'serif', 'mono']);
const CHAT_TEXT_TONES = new Set(['', 'blue', 'amber', 'emerald', 'rose', 'highlight-amber', 'highlight-blue']);
const CHAT_GIF_PROVIDERS = new Set(['giphy', 'klipy', 'tenor', 'builtin']);
const CHAT_GIF_BUILTIN_PATH_RE = /^\/chat-gifs\/[a-z0-9-]{2,40}\.svg$/;
const CHAT_GIF_ALLOWED_HOSTS = new Set([
  'media.giphy.com', 'media0.giphy.com', 'media1.giphy.com', 'media2.giphy.com', 'media3.giphy.com', 'media4.giphy.com',
  'i.giphy.com', 'static.klipy.com', 'media.klipy.com', 'media.tenor.com', 'c.tenor.com',
]);
const MAX_CHAT_REACTIONS_PER_MSG = 12;
const MAX_CHAT_REACTION_USERS = 50;
const memoryChatStorage = new Map();

function normalizeChatFormat(raw) {
  if (!isObj(raw)) return null;
  const fontSizeRaw = cleanStr(raw.fontSize, 8).toLowerCase();
  const fontSize = CHAT_FONT_SIZES.has(fontSizeRaw) ? fontSizeRaw : 'md';
  const fontFamilyRaw = cleanStr(raw.fontFamily, 12).toLowerCase();
  const fontFamily = CHAT_FONT_FAMILIES.has(fontFamilyRaw) ? fontFamilyRaw : 'sans';
  const toneRaw = cleanStr(raw.tone, 24).toLowerCase();
  const tone = CHAT_TEXT_TONES.has(toneRaw) ? toneRaw : '';
  if (fontSize === 'md' && fontFamily === 'sans' && !tone) return null;
  return { fontSize, fontFamily, tone };
}

function normalizeChatGifUrl(raw) {
  const val = cleanStr(raw, 600);
  if (!val) return '';
  if (CHAT_GIF_BUILTIN_PATH_RE.test(val)) return val;
  let candidate = val;
  if (val.startsWith('/api/chat/gif?')) {
    try {
      const parsed = new URL(val, 'https://pharmasoins.invalid');
      const media = parsed.searchParams.get('media') || '';
      if (!media) return '';
      candidate = media;
    } catch {
      return '';
    }
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    if (!CHAT_GIF_ALLOWED_HOSTS.has(host)) return '';
    if (parsed.username || parsed.password || parsed.port) return '';
    const safeRemote = parsed.toString();
    if (safeRemote.length > 512) return '';
    return `/api/chat/gif?media=${encodeURIComponent(safeRemote)}`;
  } catch {
    return '';
  }
}

function normalizeChatGif(raw) {
  if (!isObj(raw)) return null;
  const url = normalizeChatGifUrl(raw.url || raw.previewUrl);
  if (!url) return null;
  const previewUrl = normalizeChatGifUrl(raw.previewUrl) || url;
  const providerRaw = cleanStr(raw.provider, 16).toLowerCase();
  const widthNum = Number(raw.width);
  const heightNum = Number(raw.height);
  return {
    id: cleanStr(raw.id, 80),
    title: cleanStr(raw.title, 160),
    url,
    previewUrl,
    width: Number.isFinite(widthNum) && widthNum > 0 && widthNum <= 2000 ? Math.round(widthNum) : 0,
    height: Number.isFinite(heightNum) && heightNum > 0 && heightNum <= 2000 ? Math.round(heightNum) : 0,
    provider: CHAT_GIF_PROVIDERS.has(providerRaw) ? providerRaw : 'giphy',
  };
}

function normalizeChatReactionEmoji(raw) {
  const val = cleanStr(raw, 16);
  if (!val || /[\s<>'"`&]/.test(val)) return '';
  return val;
}

function normalizeChatReactions(raw) {
  if (!Array.isArray(raw)) return [];
  const byEmoji = new Map();
  for (const item of raw) {
    if (!isObj(item)) continue;
    const emoji = normalizeChatReactionEmoji(item.emoji);
    if (!emoji) continue;
    const usersRaw = Array.isArray(item.users) ? item.users : [];
    const seenKeys = new Map();
    for (const u of usersRaw) {
      if (typeof u === 'string') {
        const name = cleanStr(u, 120);
        if (!name) continue;
        const key = name.toLowerCase();
        if (!seenKeys.has(key)) seenKeys.set(key, { key, name });
      } else if (isObj(u)) {
        const name = cleanStr(u.name, 120);
        if (!name) continue;
        const key = cleanStr(u.key || u.id, 64).toLowerCase() || name.toLowerCase();
        if (!seenKeys.has(key)) seenKeys.set(key, { key, name });
      }
      if (seenKeys.size >= MAX_CHAT_REACTION_USERS) break;
    }
    if (seenKeys.size === 0) continue;
    if (!byEmoji.has(emoji) && byEmoji.size >= MAX_CHAT_REACTIONS_PER_MSG) continue;
    const existing = byEmoji.get(emoji) || new Map();
    for (const [k, v] of seenKeys) {
      if (existing.size < MAX_CHAT_REACTION_USERS) existing.set(k, v);
    }
    byEmoji.set(emoji, existing);
  }
  return [...byEmoji.entries()].map(([emoji, usersMap]) => ({
    emoji,
    users: [...usersMap.values()],
  }));
}

function toggleChatReactionList(reactions, { emoji, userKey, userName } = {}) {
  const cleanEmoji = normalizeChatReactionEmoji(emoji);
  const cleanName = cleanStr(userName, 120);
  const cleanKey = cleanStr(userKey, 64).toLowerCase() || cleanName.toLowerCase();
  const base = normalizeChatReactions(reactions);
  if (!cleanEmoji || !cleanName || !cleanKey) return base;
  const idx = base.findIndex((r) => r.emoji === cleanEmoji);
  if (idx >= 0) {
    const entry = base[idx];
    const hasUser = entry.users.some((u) => u.key === cleanKey || u.name.toLowerCase() === cleanName.toLowerCase());
    if (hasUser) {
      const nextUsers = entry.users.filter((u) => u.key !== cleanKey && u.name.toLowerCase() !== cleanName.toLowerCase());
      if (nextUsers.length === 0) return base.filter((_, i) => i !== idx);
      return base.map((r, i) => (i === idx ? { emoji: r.emoji, users: nextUsers } : r));
    }
    if (entry.users.length >= MAX_CHAT_REACTION_USERS) return base;
    return base.map((r, i) => (i === idx ? { emoji: r.emoji, users: [...r.users, { key: cleanKey, name: cleanName }] } : r));
  }
  if (base.length >= MAX_CHAT_REACTIONS_PER_MSG) return base;
  return [...base, { emoji: cleanEmoji, users: [{ key: cleanKey, name: cleanName }] }];
}

function normalizeChatDueDate(raw) {
  const val = cleanStr(raw, 16);
  const m = CHAT_DUE_DATE_RE.exec(val);
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  const probe = new Date(y, mo - 1, d);
  return probe.getFullYear() === y && probe.getMonth() === mo - 1 && probe.getDate() === d ? val : '';
}

function localTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function normalizeChatLink(raw) {
  if (!isObj(raw)) return null;
  const kind = cleanStr(raw.kind, 24).toLowerCase();
  if (!CHAT_LINK_KINDS.has(kind)) return null;
  const recordId = cleanStr(raw.recordId, 80);
  if (!recordId) return null;
  return {
    kind,
    subKind: cleanStr(raw.subKind, 32),
    recordId,
    caseId: cleanStr(raw.caseId, 80),
    label: cleanStr(raw.label, 140),
    meta: cleanStr(raw.meta, 180),
    pinnedAt: Number(raw.pinnedAt) || 0,
    pinnedBy: cleanStr(raw.pinnedBy, 120),
  };
}

function normalizeChatTab(raw) {
  if (!isObj(raw)) return null;
  const id = cleanStr(raw.id, 48);
  if (!id) return null;
  const title = cleanStr(raw.title, 80) || (id === DEFAULT_CHAT_TAB_ID ? 'Laboratoire' : 'Discussion');
  return {
    id,
    title,
    archived: Boolean(raw.archived),
    pinnedLink: normalizeChatLink(raw.pinnedLink),
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
    createdBy: cleanStr(raw.createdBy, 120),
  };
}

function normalizeChatMessage(raw) {
  if (!isObj(raw)) return null;
  const id = cleanStr(raw.id, 64);
  const tabId = cleanStr(raw.tabId, 48);
  const senderName = cleanStr(raw.senderName, 120);
  if (!id || !tabId || !senderName) return null;
  const senderRoleRaw = cleanStr(raw.senderRole, 24).toLowerCase();
  const senderRole = CHAT_ROLES.has(senderRoleRaw) ? senderRoleRaw : '';
  const text = cleanMultiline(raw.text, 2000);
  const links = [];
  const seenLinks = new Set();
  if (Array.isArray(raw.links)) {
    for (const item of raw.links) {
      const normalized = normalizeChatLink(item);
      if (!normalized) continue;
      const key = `${normalized.kind}:${normalized.subKind}:${normalized.recordId}`;
      if (seenLinks.has(key)) continue;
      seenLinks.add(key);
      links.push(normalized);
      if (links.length >= MAX_CHAT_LINKS_PER_MSG) break;
    }
  }
  const format = normalizeChatFormat(raw.format);
  const gif = normalizeChatGif(raw.gif);
  const reactions = normalizeChatReactions(raw.reactions);
  if (!text && links.length === 0 && !gif) return null;
  const assigneeRaw = cleanStr(raw.assigneeRole, 24).toLowerCase();
  const assigneeRole = CHAT_ASSIGNEE_ROLES.has(assigneeRaw) ? assigneeRaw : '';
  const dueDate = normalizeChatDueDate(raw.dueDate);
  const shiftRaw = cleanStr(raw.shiftSlot, 16).toLowerCase();
  const shiftSlot = dueDate && CHAT_SHIFT_SLOTS.has(shiftRaw) ? shiftRaw : '';
  const isTask = Boolean(raw.isTask);
  const taskStatusRaw = cleanStr(raw.taskStatus, 16).toLowerCase();
  const taskStatus = isTask
    ? (CHAT_TASK_STATUSES.has(taskStatusRaw) ? taskStatusRaw : 'todo')
    : '';
  return {
    id,
    tabId,
    senderName,
    senderRole,
    senderStaffId: cleanStr(raw.senderStaffId, 48),
    senderSessionId: cleanStr(raw.senderSessionId, 64),
    senderDeviceId: cleanStr(raw.senderDeviceId, 48),
    text,
    ...(format ? { format } : {}),
    ...(gif ? { gif } : {}),
    reactions,
    links,
    urgent: Boolean(raw.urgent),
    assigneeRole,
    dueDate,
    shiftSlot,
    isTask,
    taskStatus,
    taskCompletedBy: taskStatus === 'done' ? cleanStr(raw.taskCompletedBy, 120) : '',
    taskCompletedAt: taskStatus === 'done' ? (Number(raw.taskCompletedAt) || 0) : 0,
    updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || 0,
    createdAt: Number(raw.createdAt) || 0,
  };
}

function normalizeChatSticky(raw) {
  if (!isObj(raw)) return null;
  const id = cleanStr(raw.id, 64);
  const text = cleanMultiline(raw.text, 400);
  if (!id || !text) return null;
  const colorRaw = cleanStr(raw.color, 16).toLowerCase();
  const color = CHAT_STICKY_COLORS.has(colorRaw) ? colorRaw : 'amber';
  const roleRaw = cleanStr(raw.authorRole, 24).toLowerCase();
  return {
    id,
    text,
    color,
    authorName: cleanStr(raw.authorName, 120),
    authorRole: CHAT_ROLES.has(roleRaw) ? roleRaw : '',
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || 0,
  };
}

function createDefaultChatState() {
  return {
    tabs: [
      {
        id: DEFAULT_CHAT_TAB_ID,
        title: 'Laboratoire',
        archived: false,
        pinnedLink: null,
        createdAt: 0,
        updatedAt: 0,
        createdBy: '',
      },
    ],
    messages: [],
    stickies: [],
    updatedAt: 0,
  };
}

function sortChatMessages(messages) {
  messages.sort((a, b) => (a.createdAt - b.createdAt) || String(a.id).localeCompare(String(b.id)));
  return messages.length > MAX_CHAT_MESSAGES ? messages.slice(messages.length - MAX_CHAT_MESSAGES) : messages;
}

function normalizeChatState(raw) {
  if (!isObj(raw)) return createDefaultChatState();
  const tabMap = new Map();
  for (const item of Array.isArray(raw.tabs) ? raw.tabs : []) {
    const tab = normalizeChatTab(item);
    if (!tab) continue;
    const prev = tabMap.get(tab.id);
    if (!prev || tab.updatedAt >= prev.updatedAt) {
      const createdAt = prev?.createdAt && tab.createdAt
        ? Math.min(prev.createdAt, tab.createdAt)
        : (prev?.createdAt || tab.createdAt || 0);
      tabMap.set(tab.id, { ...tab, createdAt });
    }
  }
  if (tabMap.size === 0) {
    const def = createDefaultChatState().tabs[0];
    tabMap.set(def.id, def);
  }
  const msgMap = new Map();
  for (const item of Array.isArray(raw.messages) ? raw.messages : []) {
    const msg = normalizeChatMessage(item);
    if (!msg || msgMap.has(msg.id)) continue;
    msgMap.set(msg.id, msg);
  }
  const tabs = [...tabMap.values()].slice(0, MAX_CHAT_TABS);
  const messages = sortChatMessages([...msgMap.values()]);
  const stickyMap = new Map();
  for (const item of Array.isArray(raw.stickies) ? raw.stickies : []) {
    const st = normalizeChatSticky(item);
    if (!st) continue;
    const prev = stickyMap.get(st.id);
    if (!prev || st.updatedAt >= prev.updatedAt) stickyMap.set(st.id, st);
  }
  const stickies = [...stickyMap.values()]
    .sort((a, b) => (b.updatedAt - a.updatedAt) || String(a.id).localeCompare(String(b.id)))
    .slice(0, MAX_CHAT_STICKIES);
  return {
    tabs,
    messages,
    stickies,
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

function mergeChatState(target, incoming) {
  const base = normalizeChatState(target);
  const inc = normalizeChatState(incoming);
  const tabMap = new Map(base.tabs.map((t) => [t.id, t]));
  for (const tab of inc.tabs) {
    const prev = tabMap.get(tab.id);
    if (!prev) {
      tabMap.set(tab.id, tab);
    } else if (tab.updatedAt >= prev.updatedAt) {
      const createdAt = prev.createdAt && tab.createdAt
        ? Math.min(prev.createdAt, tab.createdAt)
        : (prev.createdAt || tab.createdAt || 0);
      tabMap.set(tab.id, { ...tab, createdAt });
    }
  }
  const msgMap = new Map(base.messages.map((m) => [m.id, m]));
  for (const msg of inc.messages) {
    const prev = msgMap.get(msg.id);
    if (!prev || (msg.updatedAt || msg.createdAt || 0) >= (prev.updatedAt || prev.createdAt || 0)) {
      msgMap.set(msg.id, msg);
    }
  }
  const stickyMap = new Map(base.stickies.map((s) => [s.id, s]));
  for (const st of inc.stickies) {
    const prev = stickyMap.get(st.id);
    if (!prev || st.updatedAt >= prev.updatedAt) stickyMap.set(st.id, st);
  }
  const mergedTabs = [...tabMap.values()].slice(0, MAX_CHAT_TABS);
  const mergedMessages = sortChatMessages([...msgMap.values()]);
  const mergedStickies = [...stickyMap.values()]
    .sort((a, b) => (b.updatedAt - a.updatedAt) || String(a.id).localeCompare(String(b.id)))
    .slice(0, MAX_CHAT_STICKIES);
  return {
    tabs: mergedTabs,
    messages: mergedMessages,
    stickies: mergedStickies,
    updatedAt: Math.max(base.updatedAt, inc.updatedAt),
  };
}

export function computeChatUnreadSummary(chat, { sessionId = '', readCursors = {}, todayIso = '' } = {}) {
  const state = normalizeChatState(chat);
  const tabById = new Map(state.tabs.map((t) => [t.id, t]));
  const today = normalizeChatDueDate(todayIso) || localTodayIso();
  const byTab = {};
  const latestByTab = {};
  let total = 0;
  let openTasks = 0;
  let urgentUnread = 0;
  let agendaTodayOpen = 0;
  let agendaOverdue = 0;
  let agendaUpcoming = 0;
  for (const m of state.messages) {
    const tab = tabById.get(m.tabId);
    if (m.isTask && m.taskStatus !== 'done' && !tab?.archived) {
      openTasks += 1;
    }
    if (m.dueDate && !tab?.archived && (!m.isTask || m.taskStatus !== 'done')) {
      if (m.dueDate === today) agendaTodayOpen += 1;
      else if (m.dueDate < today) agendaOverdue += 1;
      else agendaUpcoming += 1;
    }
    latestByTab[m.tabId] = Math.max(latestByTab[m.tabId] || 0, m.createdAt || 0);
    if (m.senderSessionId && sessionId && m.senderSessionId === sessionId) continue;
    const cursor = Number(readCursors?.[m.tabId]) || 0;
    if ((m.createdAt || 0) > cursor) {
      byTab[m.tabId] = (byTab[m.tabId] || 0) + 1;
      if (!tab?.archived) {
        total += 1;
        if (m.urgent) urgentUnread += 1;
      }
    }
  }
  const stickyColors = [];
  for (const st of state.stickies || []) {
    if (st?.color && !stickyColors.includes(st.color)) stickyColors.push(st.color);
  }
  return {
    total,
    byTab,
    latestByTab,
    openTasks,
    urgentUnread,
    stickyCount: (state.stickies || []).length,
    stickyColors,
    agendaTodayOpen,
    agendaOverdue,
    agendaUpcoming,
  };
}

export function getChatStoragePrefix(vaultId = '', adapterKind = 'local') {
  const vid = cleanStr(vaultId, 64).replace(/[^A-Za-z0-9_.-]/g, '_') || 'default';
  const kind = cleanStr(adapterKind, 24).replace(/[^A-Za-z0-9_.-]/g, '_') || 'local';
  return `pharmasoins.chat.v1.${vid}.${kind}`;
}

function readChatStorageKey(key, storage) {
  try {
    if (storage && typeof storage.getItem === 'function') {
      const val = storage.getItem(key);
      if (val !== null && val !== undefined) return val;
    }
  } catch { /* fallback to memory */ }
  return memoryChatStorage.get(key) ?? null;
}

function writeChatStorageKey(key, value, storage) {
  try {
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(key, value);
      memoryChatStorage.delete(key);
      return;
    }
  } catch { /* fallback to memory */ }
  memoryChatStorage.set(key, value);
}

export function getOrCreateLocalChatSessionId(scopePrefix, storage = globalThis.localStorage) {
  const key = `${scopePrefix}.sessionId`;
  const existing = cleanStr(readChatStorageKey(key, storage), 64);
  if (existing) return existing;
  const created = `poste-${randomHex(8)}`;
  writeChatStorageKey(key, created, storage);
  return created;
}

export function loadLocalChatReadCursors(scopePrefix, storage = globalThis.localStorage) {
  const key = `${scopePrefix}.readCursors`;
  const raw = readChatStorageKey(key, storage);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!isObj(parsed)) return {};
    const out = {};
    for (const [tabId, ts] of Object.entries(parsed)) {
      const cleanId = cleanStr(tabId, 48);
      const num = Number(ts);
      if (cleanId && Number.isFinite(num) && num >= 0) out[cleanId] = num;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveLocalChatReadCursors(scopePrefix, cursors, storage = globalThis.localStorage) {
  const key = `${scopePrefix}.readCursors`;
  const clean = {};
  if (isObj(cursors)) {
    for (const [tabId, ts] of Object.entries(cursors)) {
      const cleanId = cleanStr(tabId, 48);
      const num = Number(ts);
      if (cleanId && Number.isFinite(num) && num >= 0) clean[cleanId] = num;
    }
  }
  writeChatStorageKey(key, JSON.stringify(clean), storage);
  return clean;
}

export function loadLocalChatSenders(scopePrefix, storage = globalThis.localStorage) {
  const key = `${scopePrefix}.senders`;
  const raw = readChatStorageKey(key, storage);
  const empty = { activeId: '', activeSource: '', activeName: '', activeRole: '', localSenders: [] };
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw);
    if (!isObj(parsed)) return empty;
    const seen = new Set();
    const localSenders = [];
    for (const item of Array.isArray(parsed.localSenders) ? parsed.localSenders : []) {
      if (!isObj(item)) continue;
      const name = cleanStr(item.name, 120);
      if (!name) continue;
      const id = cleanStr(item.id, 64) || `local-${randomHex(4)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const roleRaw = cleanStr(item.role, 24).toLowerCase();
      localSenders.push({
        id,
        name,
        role: CHAT_ROLES.has(roleRaw) ? roleRaw : '',
        lastUsedAt: Number(item.lastUsedAt) || 0,
      });
      if (localSenders.length >= MAX_LOCAL_CHAT_SENDERS) break;
    }
    const activeRoleRaw = cleanStr(parsed.activeRole, 24).toLowerCase();
    return {
      activeId: cleanStr(parsed.activeId, 64),
      activeSource: parsed.activeSource === 'staff' || parsed.activeSource === 'local' ? parsed.activeSource : '',
      activeName: cleanStr(parsed.activeName, 120),
      activeRole: CHAT_ROLES.has(activeRoleRaw) ? activeRoleRaw : '',
      localSenders,
    };
  } catch {
    return empty;
  }
}

export function saveLocalChatSenders(scopePrefix, data, storage = globalThis.localStorage) {
  const key = `${scopePrefix}.senders`;
  const seen = new Set();
  const localSenders = [];
  for (const item of Array.isArray(data?.localSenders) ? data.localSenders : []) {
    if (!isObj(item)) continue;
    const name = cleanStr(item.name, 120);
    if (!name) continue;
    const id = cleanStr(item.id, 64) || `local-${randomHex(4)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const roleRaw = cleanStr(item.role, 24).toLowerCase();
    localSenders.push({
      id,
      name,
      role: CHAT_ROLES.has(roleRaw) ? roleRaw : '',
      lastUsedAt: Number(item.lastUsedAt) || 0,
    });
    if (localSenders.length >= MAX_LOCAL_CHAT_SENDERS) break;
  }
  const activeRoleRaw = cleanStr(data?.activeRole, 24).toLowerCase();
  const clean = {
    activeId: cleanStr(data?.activeId, 64),
    activeSource: data?.activeSource === 'staff' || data?.activeSource === 'local' ? data.activeSource : '',
    activeName: cleanStr(data?.activeName, 120),
    activeRole: CHAT_ROLES.has(activeRoleRaw) ? activeRoleRaw : '',
    localSenders,
  };
  writeChatStorageKey(key, JSON.stringify(clean), storage);
  return clean;
}

const REFERENCE_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
]);
const MAX_TOOL_REFERENCES = 12;
const MAX_REFERENCE_DATA_URL = 7_000_000;

function normalizeToolReferences(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!isObj(item)) continue;
    const dataUrl = typeof item.dataUrl === 'string' ? item.dataUrl : '';
    const match = /^data:([a-z0-9.+/-]+);base64,/i.exec(dataUrl);
    if (!match) continue;
    const mimeType = match[1].toLowerCase();
    if (!REFERENCE_MIME_TYPES.has(mimeType) || dataUrl.length > MAX_REFERENCE_DATA_URL) continue;
    const id = cleanStr(item.id, 48) || randomHex(8);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title: cleanStr(item.title, 160) || 'Référence',
      authority: cleanStr(item.authority, 100),
      summary: cleanStr(item.summary, 300),
      fileName: cleanStr(item.fileName, 200),
      mimeType,
      dataUrl,
      size: Math.max(0, Math.min(Number(item.size) || 0, MAX_REFERENCE_DATA_URL)),
      addedAt: typeof item.addedAt === 'string' ? item.addedAt.slice(0, 40) : '',
    });
    if (out.length >= MAX_TOOL_REFERENCES) break;
  }
  return out;
}

const MAX_TIMESHEET_PRESETS = 24;
const TIMESHEET_DAYS_PER_WEEK = 6;

function normalizeShiftRows(rawRows, maxRows = 60) {
  if (!Array.isArray(rawRows)) return [];
  const rows = [];
  for (const row of rawRows.slice(0, maxRows)) {
    const arr = Array.isArray(row) ? row : [];
    const normalized = [];
    for (let i = 0; i < TIMESHEET_DAYS_PER_WEEK; i += 1) {
      normalized.push(cleanStr(arr[i] ?? '', 40));
    }
    rows.push(normalized);
  }
  while (rows.length && rows[rows.length - 1].every((cell) => !cell)) {
    rows.pop();
  }
  return rows;
}

function normalizeTimesheetPreset(rawPreset, index = 0) {
  const p = isObj(rawPreset) ? rawPreset : {};
  const id = cleanStr(p.id, 48) || `preset-${index + 1}`;
  const name = cleanStr(p.name, 80) || (index === 0 ? 'Horaire principal' : `Horaire ${index + 1}`);
  const pharmacyName = cleanStr(p.pharmacyName, 160);
  const sheetTitle = cleanStr(p.sheetTitle, 180);
  const rawEmps = Array.isArray(p.employees) ? p.employees : [];
  const employees = rawEmps.map((entry) => cleanStr(entry, 80)).filter(Boolean).slice(0, 60);
  const ds = isObj(p.defaultShifts) ? p.defaultShifts : {};
  return {
    id,
    name,
    pharmacyName,
    sheetTitle,
    employees,
    defaultShifts: {
      week1: normalizeShiftRows(ds.week1, Math.max(employees.length, 60)),
      week2: normalizeShiftRows(ds.week2, Math.max(employees.length, 60)),
    },
  };
}

function normalizeTimesheetState(raw) {
  const ts = isObj(raw) ? raw : {};
  const rawPresets = Array.isArray(ts.presets) ? ts.presets : [];
  const presets = [];
  const seen = new Set();
  for (let i = 0; i < rawPresets.length && presets.length < MAX_TIMESHEET_PRESETS; i += 1) {
    const preset = normalizeTimesheetPreset(rawPresets[i], i);
    if (seen.has(preset.id)) continue;
    seen.add(preset.id);
    presets.push(preset);
  }
  if (!presets.length) {
    const pharmacyName = cleanStr(ts.pharmacyName, 160);
    const rawEmps = Array.isArray(ts.employees) ? ts.employees : [];
    const employees = rawEmps.map((entry) => cleanStr(entry, 80)).filter(Boolean).slice(0, 60);
    if (pharmacyName || employees.length) {
      presets.push(normalizeTimesheetPreset({
        id: 'default',
        name: 'Horaire principal',
        pharmacyName,
        sheetTitle: '',
        employees,
      }, 0));
    }
  }
  if (!presets.length) {
    return {
      pharmacyName: '',
      employees: [],
      activePresetId: '',
      presets: [],
    };
  }
  const reqActive = cleanStr(ts.activePresetId, 48);
  const active = presets.find((p) => p.id === reqActive) || presets[0];
  return {
    pharmacyName: active.pharmacyName,
    employees: [...active.employees],
    activePresetId: active.id,
    presets,
  };
}

function mergeTimesheetState(currentTs, incomingTs) {
  const cur = normalizeTimesheetState(currentTs);
  if (!isObj(incomingTs)) return cur;
  if (Array.isArray(incomingTs.presets)) {
    return normalizeTimesheetState({
      ...incomingTs,
      activePresetId: incomingTs.activePresetId !== undefined ? incomingTs.activePresetId : cur.activePresetId,
    });
  }
  const nextPresets = clone(cur.presets);
  const requestedId = cleanStr(incomingTs.activePresetId, 48) || cur.activePresetId;
  let target = nextPresets.find((p) => p.id === requestedId);
  if (!target && nextPresets.length) {
    target = nextPresets[0];
  }
  if (!target) {
    target = normalizeTimesheetPreset({ id: requestedId || 'default', name: 'Horaire principal' }, 0);
    nextPresets.push(target);
  }
  if (typeof incomingTs.pharmacyName === 'string') target.pharmacyName = cleanStr(incomingTs.pharmacyName, 160);
  if (Array.isArray(incomingTs.employees)) {
    target.employees = incomingTs.employees.map((entry) => cleanStr(entry, 80)).filter(Boolean).slice(0, 60);
  }
  if (typeof incomingTs.name === 'string') target.name = cleanStr(incomingTs.name, 80) || target.name;
  if (typeof incomingTs.sheetTitle === 'string') target.sheetTitle = cleanStr(incomingTs.sheetTitle, 180);
  if (isObj(incomingTs.defaultShifts)) {
    target.defaultShifts = {
      week1: normalizeShiftRows(incomingTs.defaultShifts.week1),
      week2: normalizeShiftRows(incomingTs.defaultShifts.week2),
    };
  }
  return normalizeTimesheetState({
    activePresetId: target.id,
    presets: nextPresets,
  });
}

function normalizeTransferPharmacists(raw) {
  if (!Array.isArray(raw)) return [];
  const byName = new Map();
  for (const item of raw) {
    if (!isObj(item)) continue;
    const name = cleanStr(item.name ?? item.pharmacistName, 120);
    if (!name) continue;
    const key = name.toLowerCase();
    const prev = byName.get(key);
    const id = cleanStr(item.id, 48) || prev?.id || randomHex(6);
    byName.delete(key);
    byName.set(key, {
      id,
      name,
      licenseNumber: cleanStr(item.licenseNumber, 40),
    });
    if (byName.size >= 40) break;
  }
  return [...byName.values()];
}

function normalizeToolsState(raw) {
  const def = createDefaultToolsState();
  if (!isObj(raw)) return def;
  const tr = isObj(raw.transferRequester) ? raw.transferRequester : {};
  return {
    transferRequester: {
      pharmacyName: cleanStr(tr.pharmacyName, 160),
      address: cleanStr(tr.address, 300),
      phone: cleanStr(tr.phone, 40),
      fax: cleanStr(tr.fax, 40),
      pharmacistName: cleanStr(tr.pharmacistName, 120),
      licenseNumber: cleanStr(tr.licenseNumber, 40),
      pharmacists: normalizeTransferPharmacists(tr.pharmacists),
    },
    timesheet: normalizeTimesheetState(raw.timesheet),
    references: normalizeToolReferences(raw.references),
    posterLabel: cleanStr(raw.posterLabel, 140),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt.slice(0, 40) : '',
  };
}

function mergeToolsState(target, incoming) {
  if (!isObj(incoming)) return target;
  const next = normalizeToolsState(incoming);
  if (!target.updatedAt || (next.updatedAt && next.updatedAt >= target.updatedAt)) {
    target.transferRequester = clone(next.transferRequester);
    target.timesheet = clone(next.timesheet);
    target.references = clone(next.references);
    target.posterLabel = next.posterLabel;
    target.updatedAt = next.updatedAt || target.updatedAt;
  }
  return target;
}

function parseVaccRevision(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)) {
    const rev = Number(value);
    return Number.isSafeInteger(rev) ? rev : null;
  }
  return null;
}

function mergeVaccRecords(targetMapObj, incomingMapObj) {
  if (!isObj(incomingMapObj)) return;
  for (const [id, rec] of Object.entries(incomingMapObj)) {
    if (!id || !isObj(rec)) continue;
    const prev = targetMapObj[id];
    const nextRev = Number(rec.revision || 0);
    const prevRev = Number(prev?.revision || 0);
    if (!prev || nextRev > prevRev || (nextRev === prevRev && String(rec.updatedAt || '') > String(prev.updatedAt || ''))) {
      targetMapObj[id] = clone(rec);
    }
  }
}

function normalizeVaccSnapshot(incoming) {
  const def = createDefaultVaccinationState();
  if (!isObj(incoming)) return def;
  return {
    ...def,
    ...clone(incoming),
    settings: isObj(incoming.settings) ? clone(incoming.settings) : def.settings,
    appointments: isObj(incoming.appointments) ? clone(incoming.appointments) : {},
    interests: isObj(incoming.interests) ? clone(incoming.interests) : {},
  };
}

function mergeVaccSnapshot(target, incoming) {
  if (!isObj(incoming)) return;
  if (typeof incoming.manifestUpdatedAt === 'string'
      && (!target.manifestUpdatedAt || incoming.manifestUpdatedAt > target.manifestUpdatedAt)) {
    target.manifestUpdatedAt = incoming.manifestUpdatedAt;
  }
  if (isObj(incoming.settings) && typeof incoming.settingsUpdatedAt === 'string'
      && incoming.settingsUpdatedAt > (target.settingsUpdatedAt || '')) {
    target.settings = clone(incoming.settings);
    target.settingsUpdatedAt = incoming.settingsUpdatedAt;
  }
  mergeVaccRecords(target.appointments, incoming.appointments);
  mergeVaccRecords(target.interests, incoming.interests);
}

function mergeCaseRecord(existing, incoming) {
  if (!existing) return clone(incoming);
  const newerIncoming = (incoming.updatedAt ?? 0) > (existing.updatedAt ?? 0);
  const base = newerIncoming ? clone(incoming) : clone(existing);
  const older = newerIncoming ? existing : incoming;
  if (!base.patientLinkId && older.patientLinkId) base.patientLinkId = older.patientLinkId;
  const noteSeen = new Set((base.notes ?? []).map((n) => n.id || `${n.at}|${n.text}`));
  for (const note of older.notes ?? []) {
    const key = note.id || `${note.at}|${note.text}`;
    if (!noteSeen.has(key)) {
      base.notes = Array.isArray(base.notes) ? base.notes : [];
      base.notes.push(clone(note));
      noteSeen.add(key);
    }
  }
  if (isObj(older.workflowSteps)) {
    base.workflowSteps = { ...clone(older.workflowSteps), ...(base.workflowSteps ?? {}) };
  }
  base.updatedAt = Math.max(existing.updatedAt ?? 0, incoming.updatedAt ?? 0);
  return base;
}

function mapVaccError(error) {
  if (error?.code === 'BAD_REQUEST') {
    return { ok: false, code: 'bad_request', message: error.message };
  }
  if (error?.code === 'CONFLICT') {
    return {
      ok: false,
      code: 'conflict',
      message: error.message,
      ...(error.remoteRevision !== undefined ? { remoteRevision: error.remoteRevision } : {}),
      ...(error.remoteUpdatedAt !== undefined ? { remoteUpdatedAt: error.remoteUpdatedAt } : {}),
    };
  }
  if (error?.code === 'GONE') {
    return { ok: false, code: 'gone', message: error.message };
  }
  throw error;
}

const VAULT_LEADER_CHANNEL = 'pharmasoins-vault-sync';
const VAULT_LEADER_TTL_MS = 25_000;
const VAULT_LEADER_RENEW_MS = 10_000;

/**
 * Coordinates multi-tab cloud polling on one workstation via BroadcastChannel and a
 * localStorage lease so only one tab polls Cloudflare or holds the hibernating WebSocket
 * while followers read locally. Visible tabs preempt hidden leaders; if all tabs are hidden,
 * one hidden tab retains leadership so background consultations are never missed.
 */
class VaultTabLeader {
  constructor({ vaultId, onSyncChanged = null, onLeaderLost = null, onLeaderAcquired = null } = {}) {
    this.vaultId = String(vaultId || '');
    this.tabId = randomHex(6);
    this.leaseKey = `ps_vault_leader_${this.vaultId}`;
    this.onSyncChanged = onSyncChanged;
    this.onLeaderLost = onLeaderLost;
    this.onLeaderAcquired = onLeaderAcquired;
    this._leader = false;
    this._channel = null;
    this._renewTimer = null;
    this._hiddenAcquireTimer = null;
    this._unloadHandler = null;
    this._started = false;
  }

  _storage() {
    try {
      const s = globalThis.localStorage;
      if (s && typeof s.getItem === 'function' && typeof s.setItem === 'function' && typeof s.removeItem === 'function') {
        return s;
      }
    } catch { /* ignore */ }
    return null;
  }

  _isDocumentHidden() {
    return typeof document !== 'undefined' && Boolean(document.hidden);
  }

  tryAcquire(now = Date.now(), { notifyAcquire = false } = {}) {
    const isHidden = this._isDocumentHidden();
    const storage = this._storage();
    if (!storage || !this.vaultId) {
      const wasLeader = this._leader;
      this._leader = true;
      if (notifyAcquire && !wasLeader) this.onLeaderAcquired?.();
      return true;
    }
    try {
      const raw = storage.getItem(this.leaseKey);
      let current = null;
      if (raw) {
        try { current = JSON.parse(raw); } catch { current = null; }
      }
      const expired = !current || Number(current.expiresAt ?? 0) <= now;
      const sameTab = Boolean(current && current.tabId === this.tabId);
      const preemptHidden = !isHidden && current?.hidden === true;
      if (expired || sameTab || preemptHidden) {
        storage.setItem(this.leaseKey, JSON.stringify({
          tabId: this.tabId,
          hidden: isHidden,
          expiresAt: now + VAULT_LEADER_TTL_MS,
        }));
        const verifyRaw = storage.getItem(this.leaseKey);
        const verified = verifyRaw ? JSON.parse(verifyRaw) : null;
        const acquired = verified?.tabId === this.tabId;
        const wasLeader = this._leader;
        this._leader = acquired;
        if (acquired && current && current.tabId !== this.tabId) {
          try {
            this._channel?.postMessage?.({ type: 'leader-claimed', vaultId: this.vaultId, tabId: this.tabId });
          } catch { /* ignore */ }
        }
        if (acquired && !wasLeader && notifyAcquire) this.onLeaderAcquired?.();
        if (!acquired && wasLeader) this.onLeaderLost?.();
        return acquired;
      }
      const wasLeader = this._leader;
      this._leader = false;
      if (wasLeader) this.onLeaderLost?.();
      return false;
    } catch {
      const wasLeader = this._leader;
      this._leader = true;
      if (notifyAcquire && !wasLeader) this.onLeaderAcquired?.();
      return true;
    }
  }

  isLeader() {
    if (!this._storage() || !this.vaultId) return true;
    return this.tryAcquire(Date.now(), { notifyAcquire: this._started });
  }

  release() {
    this._leader = false;
    const storage = this._storage();
    if (storage && this.vaultId) {
      try {
        const raw = storage.getItem(this.leaseKey);
        const current = raw ? JSON.parse(raw) : null;
        if (current?.tabId === this.tabId) {
          storage.removeItem(this.leaseKey);
        }
      } catch { /* ignore */ }
    }
    try {
      this._channel?.postMessage?.({ type: 'leader-released', vaultId: this.vaultId, tabId: this.tabId });
    } catch { /* ignore */ }
  }

  broadcastChange() {
    try {
      this._channel?.postMessage?.({ type: 'sync-changed', vaultId: this.vaultId, tabId: this.tabId });
    } catch { /* ignore */ }
  }

  start() {
    this.stop();
    this._started = true;
    this.tryAcquire();
    if (typeof globalThis.BroadcastChannel === 'function') {
      try {
        this._channel = new globalThis.BroadcastChannel(VAULT_LEADER_CHANNEL);
        this._channel.onmessage = (event) => {
          const msg = event?.data;
          if (!msg || msg.vaultId !== this.vaultId || msg.tabId === this.tabId) return;
          if (msg.type === 'sync-changed') {
            this.onSyncChanged?.();
          } else if (msg.type === 'leader-claimed') {
            if (this._hiddenAcquireTimer) {
              clearTimeout(this._hiddenAcquireTimer);
              this._hiddenAcquireTimer = null;
            }
            this.tryAcquire();
          } else if (msg.type === 'leader-released') {
            if (!this._isDocumentHidden()) {
              this.tryAcquire(Date.now(), { notifyAcquire: true });
            } else if (!this._hiddenAcquireTimer) {
              this._hiddenAcquireTimer = setTimeout(() => {
                this._hiddenAcquireTimer = null;
                if (this._started) this.tryAcquire(Date.now(), { notifyAcquire: true });
              }, 150);
              this._hiddenAcquireTimer?.unref?.();
            }
          }
        };
      } catch {
        this._channel = null;
      }
    }
    this._renewTimer = setInterval(() => {
      if (!this._started) return;
      this.tryAcquire(Date.now(), { notifyAcquire: true });
    }, VAULT_LEADER_RENEW_MS);
    this._renewTimer?.unref?.();
    if (typeof globalThis.addEventListener === 'function') {
      this._unloadHandler = () => { this.release(); };
      globalThis.addEventListener('beforeunload', this._unloadHandler);
    }
  }

  stop() {
    this._started = false;
    if (this._renewTimer) {
      clearInterval(this._renewTimer);
      this._renewTimer = null;
    }
    if (this._hiddenAcquireTimer) {
      clearTimeout(this._hiddenAcquireTimer);
      this._hiddenAcquireTimer = null;
    }
    this.release();
    if (this._unloadHandler && typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('beforeunload', this._unloadHandler);
      this._unloadHandler = null;
    }
    if (this._channel) {
      try { this._channel.close?.(); } catch { /* ignore */ }
      this._channel = null;
    }
  }
}

const STAFF_ROLES = new Set(['pharmacist', 'atp', 'intern', 'resident', 'student', 'admin']);
const STAFF_PIN_ITERATIONS = 100_000;

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hexStr) {
  const clean = String(hexStr ?? '').trim();
  if (!/^[0-9a-f]+$/i.test(clean) || clean.length % 2 !== 0) return new Uint8Array(0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualStr(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (!sa || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i += 1) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

async function hashStaffPin(pin, saltHex = randomHex(16), iterations = STAFF_PIN_ITERATIONS) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('webcrypto-unavailable');
  const keyMaterial = await subtle.importKey(
    'raw',
    new TextEncoder().encode(String(pin ?? '')),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const saltBytes = hexToBytes(saltHex);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations },
    keyMaterial,
    256,
  );
  return {
    pinHash: bytesToHex(new Uint8Array(bits)),
    pinSalt: saltHex,
    pinIterations: iterations,
  };
}

function deriveStaffInitials(name, explicit = '') {
  const clean = cleanStr(explicit, 12).toUpperCase();
  if (clean) return clean;
  return cleanStr(name, 120)
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 4)
    .toUpperCase();
}

function normalizeStaffMember(raw) {
  if (!isObj(raw)) return null;
  const name = cleanStr(raw.name, 120);
  if (!name) return null;
  const id = cleanStr(raw.id, 48) || randomHex(8);
  const role = STAFF_ROLES.has(raw.role) ? raw.role : 'pharmacist';
  const pinHash = cleanStr(raw.pinHash, 128).toLowerCase();
  const pinSalt = cleanStr(raw.pinSalt, 64).toLowerCase();
  const pinIterations = Number.isInteger(raw.pinIterations) && raw.pinIterations >= 10_000
    ? raw.pinIterations
    : (pinHash && pinSalt ? STAFF_PIN_ITERATIONS : 0);
  const createdAt = Number(raw.createdAt) || Date.now();
  const updatedAt = Number(raw.updatedAt) || createdAt;
  const isAdmin = raw.isAdmin === true || role === 'admin';
  return {
    id,
    name,
    role,
    initials: deriveStaffInitials(name, raw.initials),
    licenseNumber: cleanStr(raw.licenseNumber, 40),
    pinHash: pinHash && pinSalt ? pinHash : '',
    pinSalt: pinHash && pinSalt ? pinSalt : '',
    pinIterations,
    isAdmin,
    active: raw.active !== false,
    createdAt,
    updatedAt,
  };
}

function toPublicStaffMember(member) {
  return {
    id: member.id,
    name: member.name,
    role: member.role,
    initials: member.initials,
    licenseNumber: member.licenseNumber,
    hasPin: Boolean(member.pinHash && member.pinSalt),
    isAdmin: Boolean(member.isAdmin === true || member.role === 'admin'),
    active: member.active !== false,
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
  };
}

function normalizeAuditEntry(raw) {
  const item = isObj(raw) ? raw : {};
  return {
    ts: Number(item.ts) || 0,
    deviceId: cleanStr(item.deviceId, 48),
    type: cleanStr(item.type, 64),
    action: item.action ? cleanStr(item.action, 60) : null,
    entityId: item.entityId ? cleanStr(item.entityId, 80) : null,
    actorId: item.actorId ? cleanStr(item.actorId, 48) : null,
    actorName: item.actorName ? cleanStr(item.actorName, 120) : null,
    actorRole: item.actorRole ? cleanStr(item.actorRole, 32) : null,
    actorLicense: item.actorLicense ? cleanStr(item.actorLicense, 40) : null,
    detail: item.detail ? cleanStr(item.detail, 200) : null,
  };
}

const VALID_COMM_MINIMIZATION_LEVELS = new Set([
  'technical-minimization-not-anonymized',
  'encrypted-local-backup',
  'nominative-full',
]);

function normalizeCommunicationEntry(raw) {
  if (!isObj(raw)) return null;
  const channel = cleanStr(raw.channel, 60);
  const recipient = cleanStr(raw.recipient, 160);
  if (!channel || !recipient) return null;
  const technicallyMinimized = typeof raw.technicallyMinimized === 'boolean'
    ? raw.technicallyMinimized
    : (typeof raw.depersonalized === 'boolean' ? raw.depersonalized : false);
  const rawMinimization = cleanStr(raw.payloadMinimization, 64);
  const payloadMinimization = VALID_COMM_MINIMIZATION_LEVELS.has(rawMinimization)
    ? rawMinimization
    : (technicallyMinimized ? 'technical-minimization-not-anonymized' : 'nominative-full');
  return {
    id: cleanStr(raw.id, 48) || randomHex(8),
    ts: Number(raw.ts) || Date.now(),
    caseId: raw.caseId ? cleanStr(raw.caseId, 64) : null,
    caseCode: raw.caseCode ? cleanStr(raw.caseCode, 32) : null,
    channel,
    recipient,
    legalBasis: cleanStr(raw.legalBasis, 120),
    purpose: cleanStr(raw.purpose, 240),
    technicallyMinimized,
    payloadMinimization,
    actorId: raw.actorId ? cleanStr(raw.actorId, 48) : null,
    actorName: raw.actorName ? cleanStr(raw.actorName, 120) : null,
    actorRole: raw.actorRole ? cleanStr(raw.actorRole, 32) : null,
    actorLicense: raw.actorLicense ? cleanStr(raw.actorLicense, 40) : null,
    deviceId: cleanStr(raw.deviceId, 48),
    notes: cleanStr(raw.notes, 400),
  };
}

const DEFAULT_BYOK_CQL_ENDPOINT = 'https://direct.api.cql.ca/v1';
const DEFAULT_BYOK_LOCAL_ENDPOINT = 'http://localhost:11434/v1';
const BYOK_BUNDLE_SCHEMA = 'pharmasoins.byok-config.v1';
const BYOK_SMS_PROVIDERS = new Set(['none', 'pingram', 'clicksend', 'voipms', 'telnyx', 'webhook']);
const BYOK_EMAIL_PREFS = new Set(['mailto', 'outlook', 'gmail', 'copy']);

function byokBytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function byokBase64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function normalizeVaultByokConfig(raw) {
  const src = isObj(raw) ? raw : {};
  const cqlCustomEndpointEnabled = src.cqlCustomEndpointEnabled === true;
  const rawEndpoint = cleanStr(src.cqlEndpoint, 240).replace(/\/chat\/completions\/?$/i, '').replace(/\/+$/, '');
  const cqlEndpoint = cqlCustomEndpointEnabled && rawEndpoint ? rawEndpoint : DEFAULT_BYOK_CQL_ENDPOINT;
  const rawLocalEndpoint = cleanStr(src.localEndpoint, 240).replace(/\/chat\/completions\/?$/i, '').replace(/\/+$/, '');
  const rawSalt = cleanStr(src.cqlClinicCacheSalt, 64).toLowerCase();
  const cqlClinicCacheSalt = /^[a-f0-9]{32,64}$/.test(rawSalt) ? rawSalt : '';

  const rawSmsProvider = cleanStr(src.smsProvider, 32).toLowerCase();
  const smsProvider = BYOK_SMS_PROVIDERS.has(rawSmsProvider)
    ? rawSmsProvider
    : (src.telnyxEnabled === true ? 'telnyx' : 'none');
  const rawSmsApiKey = cleanStr(src.smsApiKey, 400);
  const rawTelnyxApiKey = cleanStr(src.telnyxApiKey, 400);
  const rawSmsFrom = cleanStr(src.smsFromNumber, 32);
  const rawTelnyxFrom = cleanStr(src.telnyxFromNumber, 32);
  const rawSmsWebhook = cleanStr(src.smsWebhookUrl, 240).replace(/\/+$/, '');
  const rawTelnyxRelay = cleanStr(src.telnyxRelayUrl, 240).replace(/\/+$/, '');
  const rawEmailPref = cleanStr(src.emailClientPref, 24).toLowerCase();
  const emailClientPref = BYOK_EMAIL_PREFS.has(rawEmailPref) ? rawEmailPref : 'mailto';
  const rawSenderEmail = cleanStr(src.pharmacySenderEmail, 254).replace(/[\r\n]/g, '');
  const pharmacySenderEmail = EMAIL_BASIC.test(rawSenderEmail) ? rawSenderEmail : '';

  return {
    cqlEnabled: src.cqlEnabled === true,
    cqlDpaSigned: src.cqlDpaSigned === true,
    cqlApiKey: cleanStr(src.cqlApiKey, 400),
    cqlCustomEndpointEnabled,
    cqlEndpoint,
    cqlClinicCacheSalt,
    localEnabled: src.localEnabled === true,
    localEndpoint: rawLocalEndpoint || DEFAULT_BYOK_LOCAL_ENDPOINT,
    localModel: cleanStr(src.localModel, 160),
    localApiKey: cleanStr(src.localApiKey, 400),
    smsProvider,
    smsApiKey: rawSmsApiKey || (smsProvider === 'telnyx' ? rawTelnyxApiKey : ''),
    smsUsername: cleanStr(src.smsUsername, 160),
    smsFromNumber: rawSmsFrom || (smsProvider === 'telnyx' ? rawTelnyxFrom : ''),
    smsWebhookUrl: rawSmsWebhook || (smsProvider === 'telnyx' ? rawTelnyxRelay : ''),
    smsWebhookToken: cleanStr(src.smsWebhookToken, 400),
    telnyxEnabled: smsProvider === 'telnyx',
    telnyxApiKey: rawTelnyxApiKey || (smsProvider === 'telnyx' ? rawSmsApiKey : ''),
    telnyxFromNumber: rawTelnyxFrom || (smsProvider === 'telnyx' ? rawSmsFrom : ''),
    telnyxMessagingProfileId: cleanStr(src.telnyxMessagingProfileId, 128),
    telnyxRelayUrl: rawTelnyxRelay || (smsProvider === 'telnyx' ? rawSmsWebhook : ''),
    emailClientPref,
    pharmacySenderEmail,
    emailSignature: cleanStr(src.emailSignature, 140),
    persistSecretsLocally: src.persistSecretsLocally === true,
    productionModeEnabled: src.productionModeEnabled === true,
    productionModeActivatedAt: cleanStr(src.productionModeActivatedAt, 40),
    productionLawAck: src.productionLawAck === true,
    updatedAt: cleanStr(src.updatedAt, 40) || null,
  };
}

function normalizeCounterSignature(raw) {
  if (!isObj(raw)) return null;
  const receiptId = cleanStr(raw.receiptId, 64);
  const countersignedAt = cleanStr(raw.countersignedAt, 40);
  if (!receiptId && !countersignedAt) return null;
  return {
    receiptId: receiptId || null,
    countersignedAt: countersignedAt || null,
    countersignedBy: cleanStr(raw.countersignedBy, 160) || PHARMASOINS_COUNTERSIGNER.party,
    countersignerRole: cleanStr(raw.countersignerRole, 160) || PHARMASOINS_COUNTERSIGNER.roleFr,
    countersignerContact: cleanStr(raw.countersignerContact, 160) || PHARMASOINS_COUNTERSIGNER.contact,
    jurisdiction: cleanStr(raw.jurisdiction, 120) || PHARMASOINS_COUNTERSIGNER.jurisdiction,
    legalBasis: cleanStr(raw.legalBasis, 200) || PHARMASOINS_COUNTERSIGNER.legalBasisFr,
    serverSignature: cleanStr(raw.serverSignature, 128) || null,
  };
}

function normalizeArt77Mandate(raw) {
  if (!isObj(raw)) return null;
  const status = raw.status === 'accepted' || raw.status === 'revoked' ? raw.status : '';
  const rprpName = cleanStr(raw.rprpName, 160);
  if (!status || !rprpName) return null;
  const rawEmail = cleanStr(raw.rprpEmail, 254);
  const rawNeq = cleanStr(raw.neq, 20).replace(/\s+/g, '');
  const hasScopes = isObj(raw.scopes);
  const scopes = hasScopes
    ? {
        hostedAi: Boolean(raw.scopes.hostedAi),
        smsLink: Boolean(raw.scopes.smsLink),
        zeroKnowledgeRelay: Boolean(raw.scopes.zeroKnowledgeRelay),
      }
    : { hostedAi: true, smsLink: false, zeroKnowledgeRelay: false };
  return {
    version: cleanStr(raw.version, 40) || ART77_MANDATE_VERSION,
    sha256: cleanStr(raw.sha256, 80) || ART77_MANDATE_SHA256,
    termsVersion: cleanStr(raw.termsVersion, 40) || TERMS_VERSION,
    status,
    pharmacyName: cleanStr(raw.pharmacyName, 160),
    rprpName,
    rprpTitle: cleanStr(raw.rprpTitle, 120),
    rprpEmail: rawEmail && EMAIL_BASIC.test(rawEmail) ? rawEmail : '',
    neq: /^\d{10}$/.test(rawNeq) ? rawNeq : cleanStr(raw.neq, 20),
    scopes,
    declaredAuthority: raw.declaredAuthority !== false,
    acceptedAt: cleanStr(raw.acceptedAt, 40) || null,
    revokedAt: status === 'revoked' ? (cleanStr(raw.revokedAt, 40) || null) : null,
    revokeReason: status === 'revoked' ? cleanStr(raw.revokeReason, 240) : '',
    counterSignature: normalizeCounterSignature(raw.counterSignature),
    actorId: raw.actorId ? cleanStr(raw.actorId, 48) : null,
    actorName: raw.actorName ? cleanStr(raw.actorName, 120) : null,
    actorRole: raw.actorRole ? cleanStr(raw.actorRole, 32) : null,
    actorLicense: raw.actorLicense ? cleanStr(raw.actorLicense, 40) : null,
    deviceId: cleanStr(raw.deviceId, 48),
  };
}

function normalizeComplianceChecklist(raw) {
  const src = isObj(raw) ? raw : {};
  return {
    efvpCompleted: Boolean(src.efvpCompleted),
    pstRegisterReady: Boolean(src.pstRegisterReady),
    staffTrained: Boolean(src.staffTrained),
    backupTested: Boolean(src.backupTested),
    notes: cleanStr(src.notes, 400),
    updatedAt: cleanStr(src.updatedAt, 40) || null,
  };
}

function clampRetentionDays(value) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < MIN_RETENTION_DAYS || num > MAX_RETENTION_DAYS) {
    return DEFAULT_CLOSED_CASE_RETENTION_DAYS;
  }
  return num;
}

function normalizeDestructionCertificate(raw) {
  if (!isObj(raw)) return null;
  const id = cleanStr(raw.id, 64);
  if (!id) return null;
  return {
    id,
    schema: DESTRUCTION_CERTIFICATE_SCHEMA,
    ts: Number(raw.ts) || Date.now(),
    executedAt: cleanStr(raw.executedAt, 40) || new Date(Number(raw.ts) || Date.now()).toISOString(),
    retentionDays: clampRetentionDays(raw.retentionDays),
    cutoffIso: cleanStr(raw.cutoffIso, 40) || '',
    purgedCaseCount: Math.max(0, Number(raw.purgedCaseCount) || 0),
    purgedFollowUpCount: Math.max(0, Number(raw.purgedFollowUpCount) || 0),
    caseCodes: Array.isArray(raw.caseCodes) ? raw.caseCodes.map((c) => cleanStr(c, 32)).filter(Boolean) : [],
    pharmacyName: cleanStr(raw.pharmacyName, 160),
    reason: cleanStr(raw.reason, 240),
    actorId: raw.actorId ? cleanStr(raw.actorId, 48) : null,
    actorName: raw.actorName ? cleanStr(raw.actorName, 120) : null,
    actorRole: raw.actorRole ? cleanStr(raw.actorRole, 32) : null,
    actorLicense: raw.actorLicense ? cleanStr(raw.actorLicense, 40) : null,
    deviceId: cleanStr(raw.deviceId, 48),
    backupRotationWarning: cleanStr(raw.backupRotationWarning, 300),
  };
}

function normalizeRetentionSettings(raw) {
  const src = isObj(raw) ? raw : {};
  const holdSet = new Set(
    (Array.isArray(src.legalHoldCaseIds) ? src.legalHoldCaseIds : [])
      .map((id) => cleanStr(id, 80))
      .filter(Boolean),
  );
  const legalHoldReasons = {};
  if (isObj(src.legalHoldReasons)) {
    for (const cid of holdSet) {
      const entry = src.legalHoldReasons[cid];
      if (!isObj(entry)) continue;
      legalHoldReasons[cid] = {
        reason: cleanStr(entry.reason, 240) || 'Gel légal / conservation',
        setAt: cleanStr(entry.setAt, 40) || null,
        actorName: cleanStr(entry.actorName, 120),
      };
    }
  }
  const purgeHistory = [];
  const seenPurges = new Set();
  for (const rawCert of Array.isArray(src.purgeHistory) ? src.purgeHistory : []) {
    const cert = normalizeDestructionCertificate(rawCert);
    if (!cert || seenPurges.has(cert.id)) continue;
    seenPurges.add(cert.id);
    purgeHistory.push(cert);
  }
  purgeHistory.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  const lastCert = purgeHistory[purgeHistory.length - 1] ?? null;
  return {
    closedCaseRetentionDays: clampRetentionDays(src.closedCaseRetentionDays),
    legalHoldCaseIds: [...holdSet],
    legalHoldReasons,
    lastPurgeAt: cleanStr(src.lastPurgeAt, 40) || lastCert?.executedAt || null,
    lastPurgeCount: Math.max(0, Number(src.lastPurgeCount ?? lastCert?.purgedCaseCount ?? 0) || 0),
    purgeHistory,
  };
}

function normalizeRightsRequest(raw) {
  if (!isObj(raw)) return null;
  const patientLabel = cleanStr(raw.patientLabel, 160);
  if (!patientLabel) return null;
  const type = RIGHTS_REQUEST_TYPES.has(raw.type) ? raw.type : 'access';
  const status = RIGHTS_REQUEST_STATUSES.has(raw.status) ? raw.status : 'open';
  const createdAt = Number(raw.createdAt) || Date.now();
  const fallbackDate = new Date(createdAt).toISOString().slice(0, 10);
  const requestedAt = isValidCalendarDate(raw.requestedAt) ? String(raw.requestedAt).trim() : fallbackDate;
  const dueAt = isValidCalendarDate(raw.dueAt) ? String(raw.dueAt).trim() : addDaysIso(requestedAt, 30);
  return {
    id: cleanStr(raw.id, 64) || randomHex(8),
    patientLabel,
    patientKey: cleanStr(raw.patientKey, 120),
    type,
    status,
    requestedAt,
    dueAt,
    identityVerified: Boolean(raw.identityVerified),
    notes: cleanStr(raw.notes, 1000),
    resolutionNote: status === 'open' ? '' : cleanStr(raw.resolutionNote, 1000),
    resolvedAt: status === 'open' ? null : (cleanStr(raw.resolvedAt, 40) || new Date(Number(raw.updatedAt) || createdAt).toISOString()),
    createdAt,
    updatedAt: Number(raw.updatedAt) || createdAt,
    actorId: raw.actorId ? cleanStr(raw.actorId, 48) : null,
    actorName: raw.actorName ? cleanStr(raw.actorName, 120) : null,
    actorRole: raw.actorRole ? cleanStr(raw.actorRole, 32) : null,
    actorLicense: raw.actorLicense ? cleanStr(raw.actorLicense, 40) : null,
    deviceId: cleanStr(raw.deviceId, 48),
  };
}

const CLINICAL_DOC_KINDS = new Set(['doctor', 'lab']);
const CLINICAL_DOC_SOURCES = new Set(['tools', 'consultation', 'followup']);
const CLINICAL_DOC_NOTICE_TYPES = new Set(['prolongation', 'ajustement', 'initiation', 'substitution', 'opinion', 'reference']);
const MAX_ATTACHED_CLINICAL_DOCS = 40;

function normalizeClinicalDocSnapshot(raw, actor, { defaultSource = 'tools', fallbackTs = Date.now(), fallbackId = '' } = {}) {
  const src = isObj(raw) ? raw : {};
  const kind = CLINICAL_DOC_KINDS.has(src.kind) ? src.kind : 'doctor';
  const createdAtRaw = Number(src.createdAt);
  const createdAt = Number.isFinite(createdAtRaw) && createdAtRaw > 0 ? Math.round(createdAtRaw) : fallbackTs;
  const updatedAtRaw = Number(src.updatedAt);
  const updatedAt = Number.isFinite(updatedAtRaw) && updatedAtRaw > 0
    ? Math.round(updatedAtRaw)
    : Math.max(createdAt, fallbackTs);
  const actorName = cleanStr(actor?.name, 120);
  const actorLicense = cleanStr(actor?.licenseNumber, 40);
  const id = cleanStr(src.id, 64) || cleanStr(fallbackId, 64) || `doc-${Number(createdAt).toString(36)}`;
  const source = CLINICAL_DOC_SOURCES.has(src.source)
    ? src.source
    : (CLINICAL_DOC_SOURCES.has(defaultSource) ? defaultSource : 'tools');
  const rawPayload = isObj(src.payload) ? src.payload : {};
  let payload;
  if (kind === 'lab') {
    const rawIds = Array.isArray(rawPayload.selectedIds) ? rawPayload.selectedIds : [];
    const seen = new Set();
    const selectedIds = [];
    for (const item of rawIds) {
      const testId = cleanStr(item, 48).replace(/[^A-Za-z0-9_-]/g, '');
      if (!testId || seen.has(testId)) continue;
      seen.add(testId);
      selectedIds.push(testId);
      if (selectedIds.length >= 80) break;
    }
    const urgencyRaw = cleanStr(rawPayload.urgency, 16).toLowerCase();
    const urgent = urgencyRaw === 'urgent' || rawPayload.urgent === true;
    payload = {
      selectedIds,
      otherText: cleanStr(rawPayload.otherText ?? rawPayload.otherTests, 220),
      urgency: urgent ? 'urgent' : 'routine',
      fasting: Boolean(rawPayload.fasting),
      trough: Boolean(rawPayload.trough),
      clinicalIndication: cleanStr(rawPayload.clinicalIndication ?? rawPayload.indication, 260),
      copyPrescriber: Boolean(rawPayload.copyPrescriber),
      copyPrescriberFax: cleanStr(rawPayload.copyPrescriberFax, 40),
      date: cleanStr(rawPayload.date ?? rawPayload.targetDate, 40),
      urgent,
    };
  } else {
    const noticeType = CLINICAL_DOC_NOTICE_TYPES.has(rawPayload.noticeType)
      ? rawPayload.noticeType
      : 'opinion';
    const followUp = cleanStr(rawPayload.followUp, 300);
    payload = {
      noticeType,
      prescriberName: cleanStr(rawPayload.prescriberName, 120),
      prescriberFax: cleanStr(rawPayload.prescriberFax, 40),
      prescriberClinic: cleanStr(rawPayload.prescriberClinic, 140),
      subject: cleanStr(rawPayload.subject, 160),
      body: cleanMultiline(rawPayload.body, 4000),
      followUp,
      includeFollowUp: typeof rawPayload.includeFollowUp === 'boolean'
        ? rawPayload.includeFollowUp
        : (typeof rawPayload.includeFollowUp === 'string'
          ? cleanStr(rawPayload.includeFollowUp, 300)
          : Boolean(followUp)),
      nextDueOn: cleanStr(rawPayload.nextDueOn, 40),
      includeReplyBox: Boolean(rawPayload.includeReplyBox),
      logToArt265: rawPayload.logToArt265 !== false,
    };
  }
  return {
    id,
    kind,
    createdAt,
    updatedAt,
    createdBy: actorName || cleanStr(src.createdBy, 120),
    createdByLicense: actorLicense || cleanStr(src.createdByLicense, 40),
    source,
    title: cleanStr(src.title, 160),
    summary: cleanStr(src.summary, 600),
    patientName: cleanStr(src.patientName, 120),
    patientRamq: cleanStr(src.patientRamq, 24),
    patientDob: cleanStr(src.patientDob, 20),
    payload,
  };
}

function normRamqValue(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

function normPhoneDigits(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits;
}

function normPersonName(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function escapeCsvCell(value) {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r\n]/.test(s) || /^[\t\r\n ]+[=+\-@]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

const STAFF_GATED_DISPATCH_ACTIONS = new Set([
  'pharmacy-case',
  'pharmacy-case-create',
  'pharmacy-claim',
  'pharmacy-case-meta',
  'pharmacy-case-note',
  'pharmacy-case-status',
  'pharmacy-state',
  'pharmacy-case-delete',
  'pharmacy-appointment',
  'pharmacy-case-clinical',
  'pharmacy-case-patient-link',
  'pharmacy-followup-create',
  'pharmacy-followup-create-by-case',
  'pharmacy-followup-update',
  'pharmacy-followups-import-legacy',
  'pharmacy-clinical-doc-attach',
  'pharmacy-clinical-doc-remove',
  'pharmacy-tools-save',
  'pharmacy-reference-add',
  'pharmacy-reference-remove',
]);

export class PharmacyVault {
  constructor({
    adapter,
    meta,
    vmk,
    inboxPrivateJwk,
    unlockedWith = 'passphrase',
    modules,
    deviceId = randomHex(6),
    compactThreshold = 40,
    idleTimeoutMs = 0,
    publicInboxClient = null,
    onStatus = null,
    onChange = null,
    onInboxReceived = null,
    onLock = null,
    onMutation = null,
  }) {
    if (!adapter || !meta || !vmk || !inboxPrivateJwk || !modules?.crypto) {
      throw new Error('vault-init-invalid');
    }
    this.adapter = adapter;
    this.meta = meta;
    this.vmk = vmk;
    this.inboxPrivateJwk = inboxPrivateJwk;
    this.unlockedWith = unlockedWith;
    this.modules = modules;
    this.crypto = modules.crypto;
    this.metricsMod = modules.metrics ?? null;
    this.definitions = modules.definitions ?? null;
    this.vaccDomain = modules.vaccDomain ?? null;
    this.deviceId = deviceId;
    this.compactThreshold = compactThreshold;
    this.idleTimeoutMs = idleTimeoutMs;
    this.publicInboxClient = publicInboxClient ?? null;

    this.onStatus = onStatus;
    this.onChange = onChange;
    this.onInboxReceived = onInboxReceived;
    this.onLock = onLock;
    this.onMutation = onMutation;

    this.cases = new Map();
    this.followUps = new Map();
    this.openingHours = clone(DEFAULT_HOURS);
    const parsedAddr = (() => {
      const m = /^(.+?),\s*([^,]+?)(?:,\s*([A-Za-z]{2}))?\s+([GHJ]\d[A-Z]\s?\d[A-Z]\d)$/i.exec(cleanStr(meta.pharmacy?.address, 300));
      return m ? {
        street: cleanStr(m[1], 200),
        city: cleanStr(m[2], 120),
        province: (m[3] || 'QC').toUpperCase(),
        postalCode: `${m[4].replace(/\s+/g, '').slice(0, 3)} ${m[4].replace(/\s+/g, '').slice(3)}`.toUpperCase(),
      } : {};
    })();
    this.profile = {
      name: cleanStr(meta.pharmacy?.name, 160),
      street: cleanStr(meta.pharmacy?.street, 200) || parsedAddr.street || '',
      city: cleanStr(meta.pharmacy?.city, 120) || parsedAddr.city || '',
      province: cleanStr(meta.pharmacy?.province || parsedAddr.province || 'QC', 2).toUpperCase() || 'QC',
      postalCode: cleanStr(meta.pharmacy?.postalCode, 12) || parsedAddr.postalCode || '',
      address: cleanStr(meta.pharmacy?.address, 300),
      phone: cleanStr(meta.pharmacy?.phone, 40),
      fax: cleanStr(meta.pharmacy?.fax, 40),
      email: cleanStr(meta.pharmacy?.email, 254),
      applicantName: cleanStr(meta.pharmacy?.applicantName, 160),
    };
    this.settings = {
      acceptedTermsHash: TERMS_HASH,
      callbacks: false,
      art77Mandate: null,
      byok: normalizeVaultByokConfig(null),
      complianceChecklist: normalizeComplianceChecklist(null),
      retention: normalizeRetentionSettings(null),
    };
    this.vaccination = createDefaultVaccinationState();
    this.tools = createDefaultToolsState();
    this.chat = createDefaultChatState();
    this._lastChatMsgTs = 0;
    this.kiosk = clone(meta.kiosk ?? { enabled: false, mode: 'qr', pairingTokenHash: null, lanUrl: '', updatedAt: null });
    this.seenEventIds = new Set();
    this.ingestedSubmissions = new Set();
    this.deletedCaseIds = new Set();
    this.staffRoster = [];
    this.activeActor = null;
    this.communicationsLog = [];
    this.rightsRequests = [];
    this.auditLog = [];
    this._pendingWrites = new Set();
    this.revision = 0;
    this.uncompactedCount = 0;
    this.snapshotCreatedAt = 0;
    this.restoredAt = 0;
    this.loadedSnapshotId = null;
    this.lastSyncedAt = null;
    this.syncState = 'syncing';
    this.syncError = null;
    this.locked = false;
    this.lastUserInteractionAt = Date.now();

    this._syncInFlight = null;
    this._syncQueued = false;
    this._syncQueuedOpts = null;
    this._syncQueuedPromise = null;
    this._syncQueuedResolve = null;
    this._pollTimer = null;
    this._baseLoopMs = 3000;
    this._syncLoopActive = false;
    this._unsubAdapter = null;
    this._idleTimer = null;
    this._visHandler = null;
    this._focusHandler = null;
    this._onlineHandler = null;
    this._activityHandler = null;
    this._tabLeader = null;
    this._lastWakeupSyncAt = 0;
    this._lastWakeupCloudSyncAt = 0;
    this._lastPublicInboxPollAt = 0;
    this._remoteLastManifestSig = null;
    this._remoteLastCheckAt = 0;
    this._inboxSocket = null;
    this._inboxSocketOpen = false;
    this._inboxSocketConnecting = false;
    this._inboxSocketFailures = 0;
    this._inboxSocketRetry = null;
    this._inboxSocketHeartbeat = null;
    this._inboxSocketPongTimer = null;
    this._inboxSocketPongAt = 0;
    this._inboxSocketClosing = false;
    this._inboxSafetyNetMs = 600_000;
    this._inboxSafetyJitterMs = 0;
    this._inboxPushJitterTimer = null;
  }

  static async create({
    adapter,
    pharmacy,
    passphrase = '',
    accessMode,
    acknowledgeDirectOpenRisk = false,
    iterations,
    modules = null,
    deviceId,
    compactThreshold,
    idleTimeoutMs,
    publicInboxClient = null,
    art77Mandate = null,
    onStatus,
    onChange,
    onInboxReceived,
    onLock,
    onMutation,
  }) {
    const resolved = modules ?? await defaultBrowserModules();
    const effectiveMode = accessMode ?? (passphrase ? 'passphrase' : 'direct');
    const { meta, vmk, inboxPrivateJwk, recoveryKey } = await resolved.crypto.createVaultMeta({
      pharmacy, passphrase, accessMode: effectiveMode, iterations, acknowledgeDirectOpenRisk,
    });
    await adapter.writeMeta(meta);
    const vault = new PharmacyVault({
      adapter, meta, vmk, inboxPrivateJwk, unlockedWith: meta.accessMode === 'direct' ? 'direct' : 'passphrase',
      modules: resolved, deviceId, compactThreshold, idleTimeoutMs, publicInboxClient,
      onStatus, onChange, onInboxReceived, onLock, onMutation,
    });
    if (isObj(art77Mandate) && cleanStr(art77Mandate.rprpName, 160)) {
      await vault.acceptArt77Mandate({
        ...art77Mandate,
        pharmacyName: cleanStr(art77Mandate.pharmacyName, 160) || cleanStr(pharmacy?.name, 160),
      });
    }
    vault.setStatus('synced');
    return { vault, recoveryKey };
  }

  static async unlock({
    adapter,
    secret = '',
    modules = null,
    deviceId,
    compactThreshold,
    idleTimeoutMs,
    publicInboxClient = null,
    onStatus,
    onChange,
    onInboxReceived,
    onLock,
    onMutation,
  }) {
    const resolved = modules ?? await defaultBrowserModules();
    const meta = await adapter.readMeta();
    if (!meta) throw new Error('vault-not-initialized');
    const { vmk, inboxPrivateJwk, unlockedWith } = await resolved.crypto.unlockVaultMeta(meta, secret);
    const vault = new PharmacyVault({
      adapter, meta, vmk, inboxPrivateJwk, unlockedWith,
      modules: resolved, deviceId, compactThreshold, idleTimeoutMs, publicInboxClient,
      onStatus, onChange, onInboxReceived, onLock, onMutation,
    });
    await vault.syncNow({ initial: true });
    return vault;
  }

  /**
   * Restore an encrypted `.psbackup.enc` archive (v1 or v2) directly onto a fresh adapter — e.g.
   * on a brand-new computer or cleared browser — without requiring a pre-initialized vault.
   */
  static async bootstrapFromBackup({
    adapter,
    jsonText,
    secret = '',
    newPassphrase = '',
    modules = null,
    deviceId,
    compactThreshold,
    idleTimeoutMs,
    publicInboxClient = null,
    onStatus,
    onChange,
    onInboxReceived,
    onLock,
    onMutation,
  }) {
    if (!adapter) throw new Error('vault-adapter-required');
    const resolved = modules ?? await defaultBrowserModules();
    const obj = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
    const { header, state } = await resolved.crypto.inspectAndOpenBackup(obj, secret);
    let meta;
    let vmk;
    let inboxPrivateJwk;
    let recoveryKey = null;
    let unlockedWith = 'passphrase';
    if (header.version === 2 && header.authMode === 'vault-key' && isObj(header.vaultMeta)) {
      const nextPass = String(newPassphrase ?? '').trim();
      const wasDirectOnly = header.vaultMeta.accessMode === 'recovery-only' || header.vaultMeta.accessMode === 'direct';
      if (nextPass) {
        meta = await resolved.crypto.changeVaultPassphrase(header.vaultMeta, secret, nextPass);
      } else if (wasDirectOnly && typeof resolved.crypto.setVaultAccessMode === 'function') {
        meta = await resolved.crypto.setVaultAccessMode(header.vaultMeta, {
          currentSecret: secret,
          accessMode: 'direct',
        });
      } else {
        meta = clone(header.vaultMeta);
      }
      const openSecret = nextPass || (wasDirectOnly ? '' : secret);
      const opened = await resolved.crypto.unlockVaultMeta(meta, openSecret);
      vmk = opened.vmk;
      inboxPrivateJwk = opened.inboxPrivateJwk;
      unlockedWith = nextPass ? 'passphrase' : (opened.unlockedWith ?? 'passphrase');
    } else {
      const pass = String(newPassphrase ?? '').trim() || String(secret ?? '');
      const pharmacy = isObj(header.pharmacy) && header.pharmacy.name ? header.pharmacy : { name: 'Ma pharmacie' };
      const created = await resolved.crypto.createVaultMeta({ pharmacy, passphrase: pass });
      meta = created.meta;
      vmk = created.vmk;
      inboxPrivateJwk = created.inboxPrivateJwk;
      recoveryKey = created.recoveryKey;
    }
    const vault = new PharmacyVault({
      adapter, meta, vmk, inboxPrivateJwk, unlockedWith,
      modules: resolved, deviceId, compactThreshold, idleTimeoutMs, publicInboxClient,
      onStatus, onChange, onInboxReceived, onLock, onMutation,
    });
    vault.loadSnapshotObject(state);
    vault.revision = Math.max(vault.revision + 1, Number(state.revision ?? 0) + 1);
    vault.restoredAt = Date.now();
    vault.loadedSnapshotId = randomHex(8);
    vault.uncompactedCount = 0;
    await adapter.writeMeta(meta);
    const snap = vault.exportPlainState({ snapshotId: vault.loadedSnapshotId, restoredAt: vault.restoredAt });
    const sealedSnap = await resolved.crypto.sealSnapshot(vmk, meta.vaultId, snap);
    await adapter.writeLatestSnapshot(sealedSnap);
    vault.setStatus('synced');
    return { vault, recoveryKey, header };
  }

  setStatus(state, error = null, meta = null) {
    this.syncState = this.locked ? 'locked' : state;
    this.syncError = error;
    if (state === 'synced') this.lastSyncedAt = Date.now();
    this.onStatus?.({
      state: this.syncState,
      error: this.syncError,
      background: Boolean(meta?.background),
      lastSyncedAt: this.lastSyncedAt,
      revision: this.revision,
      cases: this.cases.size,
      followUps: this.followUps.size,
      adapterKind: this.adapter.kind,
      adapterLabel: this.adapter.label,
      ...(this.adapter?.remoteState ? { remoteState: this.adapter.remoteState } : {}),
    });
  }

  recordUserActivity(now = Date.now()) {
    if (this.locked) return;
    const prevIdleMs = Math.max(0, now - (this.lastUserInteractionAt || 0));
    this.lastUserInteractionAt = now;
    if (this._syncLoopActive && prevIdleMs >= 120_000) {
      this._scheduleNextPoll();
    }
  }

  getCloudPollIntervals(now = Date.now()) {
    const idleMs = Math.max(0, now - (this.lastUserInteractionAt || 0));
    const sovereign = Boolean(this.publicInboxClient?.sovereignHost);
    if (idleMs < 120_000) {
      return sovereign
        ? { publicInboxMs: 5_000, mirrorMs: 5_000, localLoopMs: this._baseLoopMs || 3000 }
        : { publicInboxMs: 12_000, mirrorMs: 30_000, localLoopMs: this._baseLoopMs || 3000 };
    }
    if (idleMs < 480_000) {
      return sovereign
        ? { publicInboxMs: 20_000, mirrorMs: 30_000, localLoopMs: Math.max(this._baseLoopMs || 3000, 5_000) }
        : { publicInboxMs: 45_000, mirrorMs: 90_000, localLoopMs: Math.max(this._baseLoopMs || 3000, 10_000) };
    }
    return sovereign
      ? { publicInboxMs: 60_000, mirrorMs: 60_000, localLoopMs: Math.max(this._baseLoopMs || 3000, 10_000) }
      : { publicInboxMs: 120_000, mirrorMs: 120_000, localLoopMs: Math.max(this._baseLoopMs || 3000, 15_000) };
  }

  _isCloudLeader() {
    return this._tabLeader ? this._tabLeader.isLeader() : true;
  }

  setIdleTimeoutMs(ms) {
    const next = Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
    this.idleTimeoutMs = next;
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    if (!this.locked && this.idleTimeoutMs > 0) this.touchActivity();
  }

  touchActivity() {
    if (this.locked) return;
    this.recordUserActivity();
    if (this.idleTimeoutMs <= 0) return;
    if (this._idleTimer) clearTimeout(this._idleTimer);
    this._idleTimer = setTimeout(() => {
      this.lock('idle-timeout');
    }, this.idleTimeoutMs);
  }

  lock(reason = 'manual') {
    if (this.locked) return;
    this.locked = true;
    this.stopSyncLoop();
    if (this._syncQueuedResolve) {
      const resolve = this._syncQueuedResolve;
      this._syncQueuedPromise = null;
      this._syncQueuedResolve = null;
      this._syncQueued = false;
      this._syncQueuedOpts = null;
      resolve({ changed: false, received: [] });
    }
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    if (this._statusPublishTimers instanceof Map) {
      for (const timer of this._statusPublishTimers.values()) clearTimeout(timer);
      this._statusPublishTimers.clear();
    }
    this._statusPublishInflight?.clear?.();
    this._statusPublishLastSig?.clear?.();
    this._statusPublishAt?.clear?.();
    this.vmk = null;
    this.inboxPrivateJwk = null;
    this.cases.clear();
    this.followUps.clear();
    this.deletedCaseIds?.clear?.();
    this.seenEventIds?.clear?.();
    this.ingestedSubmissions?.clear?.();
    this.vaccination = normalizeVaccSnapshot(null);
    this.staffRoster = [];
    this.activeActor = null;
    this.communicationsLog = [];
    this.rightsRequests = [];
    this.auditLog = [];
    this.settings = {
      acceptedTermsHash: TERMS_HASH,
      callbacks: false,
      art77Mandate: null,
      byok: normalizeVaultByokConfig(null),
      complianceChecklist: normalizeComplianceChecklist(null),
      retention: normalizeRetentionSettings(null),
    };
    this.tools = createDefaultToolsState();
    this.chat = createDefaultChatState();
    this._lastChatMsgTs = 0;
    this.setStatus('locked');
    this.onLock?.(reason);
  }

  exportPlainState({ snapshotId = this.loadedSnapshotId, restoredAt = this.restoredAt } = {}) {
    return {
      v: 1,
      snapshotId: snapshotId || randomHex(8),
      restoredAt: restoredAt || 0,
      revision: this.revision,
      createdAt: Date.now(),
      seenEventIds: [...this.seenEventIds],
      ingestedSubmissions: [...this.ingestedSubmissions],
      deletedCaseIds: [...this.deletedCaseIds],
      profile: clone(this.profile),
      openingHours: clone(this.openingHours),
      settings: clone(this.settings),
      kiosk: clone(this.kiosk),
      vaccination: clone(this.vaccination),
      tools: clone(this.tools),
      chat: clone(this.chat),
      cases: [...this.cases.values()].map(clone),
      followUps: [...this.followUps.values()].map(clone),
      staffRoster: clone(this.staffRoster),
      communicationsLog: clone(this.communicationsLog),
      rightsRequests: clone(this.rightsRequests),
      auditLog: clone(this.auditLog),
    };
  }

  loadSnapshotObject(snap) {
    if (!snap || typeof snap !== 'object') return;
    this.cases = new Map((snap.cases ?? []).map((c) => [c.id, clone(c)]));
    this.followUps = new Map((snap.followUps ?? []).map((f) => [f.id, clone(f)]));
    if (isObj(snap.profile)) {
      this.profile = { ...this.profile, ...clone(snap.profile) };
      this.meta.pharmacy = { ...this.meta.pharmacy, ...this.profile };
    }
    if (isObj(snap.openingHours)) this.openingHours = clone(snap.openingHours);
    if (isObj(snap.settings)) {
      this.settings = {
        acceptedTermsHash: TERMS_HASH,
        callbacks: false,
        ...clone(snap.settings),
        art77Mandate: normalizeArt77Mandate(snap.settings.art77Mandate),
        byok: normalizeVaultByokConfig(snap.settings.byok),
        complianceChecklist: normalizeComplianceChecklist(snap.settings.complianceChecklist),
        retention: normalizeRetentionSettings(snap.settings.retention),
      };
    } else {
      this.settings = {
        acceptedTermsHash: TERMS_HASH,
        callbacks: false,
        art77Mandate: null,
        byok: normalizeVaultByokConfig(null),
        complianceChecklist: normalizeComplianceChecklist(null),
        retention: normalizeRetentionSettings(null),
      };
    }
    if (isObj(snap.kiosk)) this.kiosk = clone(snap.kiosk);
    this.vaccination = isObj(snap.vaccination)
      ? normalizeVaccSnapshot(snap.vaccination)
      : createDefaultVaccinationState();
    this.tools = normalizeToolsState(snap.tools);
    this.chat = normalizeChatState(snap.chat);
    this._lastChatMsgTs = this.chat.messages.reduce((max, m) => Math.max(max, Number(m.createdAt) || 0), 0);
    this.seenEventIds = new Set(Array.isArray(snap.seenEventIds) ? snap.seenEventIds : []);
    this.ingestedSubmissions = new Set(Array.isArray(snap.ingestedSubmissions) ? snap.ingestedSubmissions : []);
    this.deletedCaseIds = new Set(Array.isArray(snap.deletedCaseIds) ? snap.deletedCaseIds : []);
    this.staffRoster = Array.isArray(snap.staffRoster)
      ? snap.staffRoster.map(normalizeStaffMember).filter(Boolean)
      : [];
    this.communicationsLog = Array.isArray(snap.communicationsLog)
      ? snap.communicationsLog.map(normalizeCommunicationEntry).filter(Boolean)
      : [];
    this.rightsRequests = Array.isArray(snap.rightsRequests)
      ? snap.rightsRequests.map(normalizeRightsRequest).filter(Boolean)
      : [];
    this.auditLog = Array.isArray(snap.auditLog) ? snap.auditLog.map(normalizeAuditEntry) : [];
    if (this.activeActor) {
      const matched = this.staffRoster.find((m) => m.id === this.activeActor.id && m.active !== false);
      this.activeActor = matched
        ? {
            id: matched.id,
            name: matched.name,
            role: matched.role,
            initials: matched.initials,
            licenseNumber: matched.licenseNumber,
            selectedAt: this.activeActor.selectedAt || Date.now(),
          }
        : null;
    }
    this.revision = Number.isInteger(snap.revision) ? snap.revision : 0;
    this.snapshotCreatedAt = Number(snap.createdAt ?? 0);
    this.restoredAt = Number(snap.restoredAt ?? 0);
    this.loadedSnapshotId = snap.snapshotId ?? null;
    this.uncompactedCount = 0;
  }

  recordAudit(event) {
    this.auditLog.push(normalizeAuditEntry({
      ts: event.ts,
      deviceId: event.deviceId,
      type: event.type,
      action: event.payload?.action ?? null,
      entityId: event.entityId ?? null,
      actorId: event.actor?.id ?? null,
      actorName: event.actor?.name ?? null,
      actorRole: event.actor?.role ?? null,
      actorLicense: event.actor?.licenseNumber ?? null,
      detail: event.payload?.detail ?? null,
    }));
  }

  /**
   * Apply a single event idempotently to in-memory state. Concurrent edits on different devices to
   * different sections of the same dossier merge rather than overwriting each other.
   */
  applyEvent(event, { fromRemote = false } = {}) {
    if (!event || !event.id || this.seenEventIds.has(event.id)) return false;
    this.seenEventIds.add(event.id);
    if (event.id !== 'boot') {
      this.revision += 1;
      this.uncompactedCount += 1;
    }
    this.recordAudit(event);

    const p = event.payload ?? {};
    switch (event.type) {
      case 'case.upsert': {
        const incoming = p.case;
        if (!incoming?.id || this.deletedCaseIds.has(incoming.id)) break;
        if (incoming.submissionId) this.ingestedSubmissions.add(incoming.submissionId);
        const existing = this.cases.get(incoming.id);
        if (!existing) {
          this.cases.set(incoming.id, clone(incoming));
        } else {
          existing.updatedAt = Math.max(existing.updatedAt ?? 0, incoming.updatedAt ?? event.ts);
          if (!existing.patientLinkId && incoming.patientLinkId) existing.patientLinkId = incoming.patientLinkId;
        }
        break;
      }
      case 'case.meta': {
        const c = this.cases.get(p.id);
        if (!c) break;
        if (p.urgency && URGENCIES.has(p.urgency)) c.urgency = p.urgency;
        if (p.approach && APPROACHES.has(p.approach)) c.approach = p.approach;
        if (p.step && WORKFLOW_STEPS.has(p.step) && typeof p.done === 'boolean') {
          c.workflowSteps = { ...(c.workflowSteps ?? {}), [p.step]: p.done };
        }
        if (p.note && p.note.text) {
          c.notes = Array.isArray(c.notes) ? c.notes : [];
          const dup = c.notes.some((n) => (p.note.id && n.id === p.note.id) || (n.at === p.note.at && n.text === p.note.text));
          if (!dup) c.notes.push(clone(p.note));
        }
        c.updatedAt = Math.max(c.updatedAt ?? 0, event.ts);
        break;
      }
      case 'case.clinical': {
        const c = this.cases.get(p.id);
        if (!c) break;
        c.clinical = isObj(c.clinical) ? c.clinical : {};
        if (p.vitals !== undefined) c.clinical.vitals = clone(p.vitals);
        if (p.labs !== undefined) c.clinical.labs = clone(p.labs);
        if (isObj(p.techBiometrics)) c.clinical.techBiometrics = { ...(c.clinical.techBiometrics ?? {}), ...clone(p.techBiometrics) };
        if (isObj(p.techComplements)) c.clinical.techComplements = { ...(c.clinical.techComplements ?? {}), ...clone(p.techComplements) };
        if (p.techConfirmedAt !== undefined) c.clinical.techConfirmedAt = p.techConfirmedAt;
        if (p.techInitials !== undefined) c.clinical.techInitials = p.techInitials;
        if (isObj(p.evaluation)) c.clinical.evaluation = { ...(c.clinical.evaluation ?? {}), ...clone(p.evaluation) };
        if (p.evalSavedAt !== undefined) c.clinical.evalSavedAt = p.evalSavedAt;
        if (isObj(p.pl67)) c.clinical.pl67 = { ...(c.clinical.pl67 ?? {}), ...clone(p.pl67) };
        if (isObj(p.intervention)) c.clinical.intervention = { ...(c.clinical.intervention ?? {}), ...clone(p.intervention) };
        if (p.interventionSavedAt !== undefined) c.clinical.interventionSavedAt = p.interventionSavedAt;
        if (isObj(p.documentation)) c.clinical.documentation = { ...(c.clinical.documentation ?? {}), ...clone(p.documentation) };
        if (p.documentationSavedAt !== undefined) c.clinical.documentationSavedAt = p.documentationSavedAt;
        if (p.noFollowUpRequired !== undefined) c.clinical.noFollowUpRequired = Boolean(p.noFollowUpRequired);
        if (p.pharmacistClarification !== undefined) c.clinical.pharmacistClarification = p.pharmacistClarification;
        if (isObj(p.workflowSteps)) c.workflowSteps = { ...(c.workflowSteps ?? {}), ...p.workflowSteps };
        c.updatedAt = Math.max(c.updatedAt ?? 0, event.ts);
        break;
      }
      case 'case.state': {
        const c = this.cases.get(p.id);
        if (!c || !STATES.has(p.status)) break;
        if (c.status !== p.status) c.updatedAt = Math.max(c.updatedAt ?? 0, event.ts);
        c.status = p.status;
        break;
      }
      case 'case.appointment': {
        const c = this.cases.get(p.id);
        if (!c) break;
        c.appointmentAt = p.appointmentAt ?? null;
        c.callback = p.appointmentAt !== null && p.appointmentAt !== undefined;
        c.updatedAt = Math.max(c.updatedAt ?? 0, event.ts);
        break;
      }
      case 'case.patientLink': {
        const c = this.cases.get(p.id);
        if (!c || typeof p.patientLinkId !== 'string') break;
        c.patientLinkId = p.patientLinkId;
        c.updatedAt = Math.max(c.updatedAt ?? 0, event.ts);
        break;
      }
      case 'case.delete': {
        if (!p.id) break;
        this.deletedCaseIds.add(p.id);
        const pendingTimer = this._statusPublishTimers?.get?.(p.id);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          this._statusPublishTimers.delete(p.id);
        }
        this._statusPublishInflight?.delete?.(p.id);
        this._statusPublishLastSig?.delete?.(p.id);
        this._statusPublishAt?.delete?.(p.id);
        this.cases.delete(p.id);
        if (this.settings?.retention?.legalHoldCaseIds?.includes(p.id)) {
          this.settings.retention.legalHoldCaseIds = this.settings.retention.legalHoldCaseIds.filter((cid) => cid !== p.id);
          if (this.settings.retention.legalHoldReasons) delete this.settings.retention.legalHoldReasons[p.id];
        }
        const deletedFollowUpIds = new Set(Array.isArray(p.followUpIds) ? p.followUpIds : []);
        for (const [fid, f] of [...this.followUps.entries()]) {
          if (f?.caseId === p.id || deletedFollowUpIds.has(fid)) {
            deletedFollowUpIds.add(fid);
            this.followUps.delete(fid);
          }
        }
        // Law 25 art. 23: remove deleted case/follow-up patient labels & clinical motifs from local chat/agenda links.
        this._purgeChatLinksForDeletedRecords(new Set([p.id]), deletedFollowUpIds, Number(event.ts) || 0);
        break;
      }
      case 'followup.upsert': {
        for (const item of p.followUps ?? []) {
          if (item?.caseId && this.deletedCaseIds.has(item.caseId)) continue;
          if (item?.id && !this.followUps.has(item.id)) this.followUps.set(item.id, clone(item));
        }
        break;
      }
      case 'followup.update': {
        const f = this.followUps.get(p.id);
        if (!f) break;
        if (p.status && FOLLOWUP_STATUSES.has(p.status)) f.status = p.status;
        if (p.dueOn && isValidCalendarDate(p.dueOn)) f.dueOn = p.dueOn;
        if (p.appointmentAt !== undefined) f.appointmentAt = p.appointmentAt;
        if (p.urgency && URGENCIES.has(p.urgency)) f.urgency = p.urgency;
        if (typeof p.actType === 'string' && cleanStr(p.actType, 120)) f.actType = cleanStr(p.actType, 120);
        if (Object.hasOwn(p, 'outcome')) f.outcome = FOLLOWUP_OUTCOMES.has(p.outcome) ? p.outcome : null;
        if (Object.hasOwn(p, 'interventionNote')) f.interventionNote = p.interventionNote ? String(p.interventionNote) : null;
        if (Object.hasOwn(p, 'completedAt')) f.completedAt = Number.isSafeInteger(p.completedAt) && p.completedAt > 0 ? p.completedAt : null;
        if (Object.hasOwn(p, 'caseId')) f.caseId = p.caseId ? String(p.caseId) : null;
        for (const key of ['patientFirstName', 'patientLastName', 'patientPhone', 'patientRamq', 'rxNumber', 'rxRef', 'initials', 'note']) {
          if (Object.hasOwn(p, key)) f[key] = p[key] ? String(p[key]) : null;
        }
        f.updatedAt = Math.max(f.updatedAt ?? 0, event.ts);
        break;
      }
      case 'case.doc.attach': {
        const c = this.cases.get(p.id);
        if (!c) break;
        const doc = normalizeClinicalDocSnapshot(p.doc, event.actor ?? {}, {
          defaultSource: 'consultation',
          fallbackTs: Number(event.ts) || 0,
          fallbackId: `doc-${cleanStr(event.id, 64)}`,
        });
        c.clinical = isObj(c.clinical) ? c.clinical : {};
        const list = Array.isArray(c.clinical.attachedDocs) ? c.clinical.attachedDocs : [];
        const idx = list.findIndex((item) => item && item.id === doc.id);
        if (idx >= 0) {
          doc.createdAt = list[idx].createdAt || doc.createdAt;
          doc.source = list[idx].source || doc.source;
          if (doc.createdAt > doc.updatedAt) doc.updatedAt = doc.createdAt;
          list[idx] = doc;
        } else if (list.length < MAX_ATTACHED_CLINICAL_DOCS) {
          list.push(doc);
        }
        c.clinical.attachedDocs = list;
        c.updatedAt = Math.max(c.updatedAt ?? 0, Number(event.ts) || 0);
        break;
      }
      case 'case.doc.remove': {
        const c = this.cases.get(p.id);
        if (!c) break;
        const docId = cleanStr(p.docId, 64);
        if (!docId || !isObj(c.clinical)) break;
        const list = Array.isArray(c.clinical.attachedDocs) ? c.clinical.attachedDocs : [];
        const next = list.filter((item) => item && item.id !== docId);
        if (next.length !== list.length) {
          c.clinical.attachedDocs = next;
          c.updatedAt = Math.max(c.updatedAt ?? 0, Number(event.ts) || 0);
        }
        break;
      }
      case 'followup.doc.attach': {
        const f = this.followUps.get(p.id);
        if (!f) break;
        const doc = normalizeClinicalDocSnapshot(p.doc, event.actor ?? {}, {
          defaultSource: 'followup',
          fallbackTs: Number(event.ts) || 0,
          fallbackId: `doc-${cleanStr(event.id, 64)}`,
        });
        const list = Array.isArray(f.attachedDocs) ? f.attachedDocs : [];
        const idx = list.findIndex((item) => item && item.id === doc.id);
        if (idx >= 0) {
          doc.createdAt = list[idx].createdAt || doc.createdAt;
          doc.source = list[idx].source || doc.source;
          if (doc.createdAt > doc.updatedAt) doc.updatedAt = doc.createdAt;
          list[idx] = doc;
        } else if (list.length < MAX_ATTACHED_CLINICAL_DOCS) {
          list.push(doc);
        }
        f.attachedDocs = list;
        f.updatedAt = Math.max(f.updatedAt ?? 0, Number(event.ts) || 0);
        break;
      }
      case 'followup.doc.remove': {
        const f = this.followUps.get(p.id);
        if (!f) break;
        const docId = cleanStr(p.docId, 64);
        if (!docId || !Array.isArray(f.attachedDocs)) break;
        const next = f.attachedDocs.filter((item) => item && item.id !== docId);
        if (next.length !== f.attachedDocs.length) {
          f.attachedDocs = next;
          f.updatedAt = Math.max(f.updatedAt ?? 0, Number(event.ts) || 0);
        }
        break;
      }
      case 'hours.set': {
        if (isObj(p.openingHours)) this.openingHours = clone(p.openingHours);
        break;
      }
      case 'profile.set': {
        if (isObj(p.profile)) {
          this.profile = { ...this.profile, ...clone(p.profile) };
          this.meta.pharmacy = { ...this.meta.pharmacy, ...clone(p.profile) };
        }
        break;
      }
      case 'settings.set': {
        if (typeof p.callbacks === 'boolean') this.settings.callbacks = p.callbacks;
        if (typeof p.acceptedTermsHash === 'string') this.settings.acceptedTermsHash = p.acceptedTermsHash;
        break;
      }
      case 'mandate.art77': {
        this.settings.art77Mandate = normalizeArt77Mandate(p.mandate);
        break;
      }
      case 'byok.set': {
        this.settings.byok = normalizeVaultByokConfig(p.byok);
        break;
      }
      case 'compliance.checklist': {
        this.settings.complianceChecklist = normalizeComplianceChecklist(p.checklist);
        break;
      }
      case 'rights.upsert': {
        const req = normalizeRightsRequest(p.request);
        if (!req) break;
        const idx = this.rightsRequests.findIndex((item) => item.id === req.id);
        if (idx >= 0) {
          if ((req.updatedAt || 0) >= (this.rightsRequests[idx].updatedAt || 0)) {
            this.rightsRequests[idx] = req;
          }
        } else {
          this.rightsRequests.push(req);
        }
        this.rightsRequests.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        break;
      }
      case 'retention.policy': {
        const cur = normalizeRetentionSettings(this.settings?.retention);
        const days = Number(p.closedCaseRetentionDays);
        if (Number.isInteger(days) && days >= MIN_RETENTION_DAYS && days <= MAX_RETENTION_DAYS) {
          cur.closedCaseRetentionDays = days;
        }
        this.settings.retention = cur;
        break;
      }
      case 'retention.hold': {
        const cur = normalizeRetentionSettings(this.settings?.retention);
        const cid = cleanStr(p.caseId, 80);
        if (!cid) break;
        const holds = new Set(cur.legalHoldCaseIds);
        if (p.held === true) {
          holds.add(cid);
          cur.legalHoldReasons[cid] = {
            reason: cleanStr(p.reason, 240) || 'Gel légal / conservation',
            setAt: cleanStr(p.setAt, 40) || new Date(event.ts || Date.now()).toISOString(),
            actorName: cleanStr(event.actor?.name, 120),
          };
        } else {
          holds.delete(cid);
          delete cur.legalHoldReasons[cid];
        }
        cur.legalHoldCaseIds = [...holds];
        this.settings.retention = cur;
        break;
      }
      case 'retention.purge': {
        const cur = normalizeRetentionSettings(this.settings?.retention);
        const cert = normalizeDestructionCertificate(p.certificate);
        if (cert && !cur.purgeHistory.some((h) => h.id === cert.id)) {
          cur.purgeHistory.push(cert);
          cur.purgeHistory.sort((a, b) => (a.ts || 0) - (b.ts || 0));
          cur.lastPurgeAt = cert.executedAt;
          cur.lastPurgeCount = cert.purgedCaseCount;
        }
        this.settings.retention = cur;
        break;
      }
      case 'kiosk.set': {
        if (isObj(p.kiosk)) this.kiosk = clone(p.kiosk);
        break;
      }
      case 'vacc.sync': {
        if (p.replace === true && isObj(p.state)) {
          this.vaccination = normalizeVaccSnapshot(p.state);
          break;
        }
        mergeVaccSnapshot(this.vaccination, p);
        break;
      }
      case 'tools.set': {
        if (isObj(p.tools)) {
          let nextReferences = Array.isArray(p.tools.references)
            ? normalizeToolReferences(p.tools.references)
            : null;
          if (p.tools.referencesMode === 'merge' && nextReferences) {
            nextReferences = normalizeToolReferences([...this.tools.references, ...nextReferences]);
          }
          if (Array.isArray(p.tools.removeReferenceIds)) {
            const removeIds = new Set(p.tools.removeReferenceIds.map(String));
            nextReferences = (nextReferences ?? this.tools.references).filter((ref) => !removeIds.has(ref.id));
          }
          this.tools = normalizeToolsState({
            ...this.tools,
            ...clone(p.tools),
            transferRequester: isObj(p.tools.transferRequester)
              ? { ...this.tools.transferRequester, ...clone(p.tools.transferRequester) }
              : this.tools.transferRequester,
            timesheet: isObj(p.tools.timesheet)
              ? mergeTimesheetState(this.tools.timesheet, clone(p.tools.timesheet))
              : this.tools.timesheet,
            references: nextReferences ?? this.tools.references,
            posterLabel: typeof p.tools.posterLabel === 'string' ? p.tools.posterLabel : this.tools.posterLabel,
          });
        }
        break;
      }
      case 'staff.upsert': {
        const member = normalizeStaffMember(p.member);
        if (!member) break;
        const idx = this.staffRoster.findIndex((item) => item.id === member.id);
        if (idx >= 0) {
          this.staffRoster[idx] = member;
        } else {
          this.staffRoster.push(member);
        }
        if (this.activeActor && this.activeActor.id === member.id) {
          if (member.active === false) {
            this.activeActor = null;
          } else {
            this.activeActor = {
              id: member.id,
              name: member.name,
              role: member.role,
              initials: member.initials,
              licenseNumber: member.licenseNumber,
              selectedAt: this.activeActor.selectedAt || Date.now(),
            };
          }
        }
        break;
      }
      case 'staff.deactivate': {
        const targetId = cleanStr(event.entityId ?? p.id, 48);
        const member = this.staffRoster.find((item) => item.id === targetId);
        if (member) {
          member.active = false;
          member.updatedAt = Number(event.ts) || Date.now();
        }
        if (this.activeActor && this.activeActor.id === targetId) {
          this.activeActor = null;
        }
        break;
      }
      case 'audit.access': {
        // Already appended to this.auditLog by recordAudit(event) above.
        break;
      }
      case 'comm.log': {
        const entry = normalizeCommunicationEntry(p.entry);
        if (entry && !this.communicationsLog.some((item) => item.id === entry.id)) {
          this.communicationsLog.push(entry);
        }
        break;
      }
      case 'chat.tab.upsert': {
        const incoming = normalizeChatTab(p.tab);
        if (!incoming) break;
        const idx = this.chat.tabs.findIndex((t) => t.id === incoming.id);
        if (idx >= 0) {
          const prev = this.chat.tabs[idx];
          if (incoming.updatedAt >= prev.updatedAt) {
            const createdAt = prev.createdAt && incoming.createdAt
              ? Math.min(prev.createdAt, incoming.createdAt)
              : (prev.createdAt || incoming.createdAt || 0);
            this.chat.tabs[idx] = {
              ...prev,
              ...incoming,
              pinnedLink: p.clearPinnedLink ? null : (Object.hasOwn(p.tab ?? {}, 'pinnedLink') ? incoming.pinnedLink : prev.pinnedLink),
              createdAt,
            };
          }
        } else if (this.chat.tabs.length < MAX_CHAT_TABS) {
          this.chat.tabs.push(incoming);
        }
        this.chat.updatedAt = Math.max(this.chat.updatedAt || 0, incoming.updatedAt || Number(event.ts) || 0);
        break;
      }
      case 'chat.message.add': {
        const msg = normalizeChatMessage(p.message);
        if (!msg) break;
        if (!this.chat.messages.some((m) => m.id === msg.id)) {
          let tab = this.chat.tabs.find((t) => t.id === msg.tabId);
          if (!tab && this.chat.tabs.length < MAX_CHAT_TABS) {
            tab = {
              id: msg.tabId,
              title: msg.tabId === DEFAULT_CHAT_TAB_ID ? 'Laboratoire' : msg.tabId,
              archived: false,
              pinnedLink: null,
              createdAt: msg.createdAt || Number(event.ts) || 0,
              updatedAt: msg.createdAt || Number(event.ts) || 0,
              createdBy: msg.senderName,
            };
            this.chat.tabs.push(tab);
          }
          this.chat.messages.push(msg);
          this.chat.messages = sortChatMessages(this.chat.messages);
          if (tab && (msg.createdAt || 0) > (tab.updatedAt || 0)) {
            tab.updatedAt = msg.createdAt || 0;
          }
          this._lastChatMsgTs = Math.max(this._lastChatMsgTs || 0, msg.createdAt || 0);
          this.chat.updatedAt = Math.max(this.chat.updatedAt || 0, msg.createdAt || Number(event.ts) || 0);
        }
        break;
      }
      case 'chat.message.update': {
        const msgId = cleanStr(p.id, 64);
        const idx = this.chat.messages.findIndex((m) => m.id === msgId);
        if (idx >= 0) {
          const prev = this.chat.messages[idx];
          const nextUpdated = Number(p.updatedAt) || Number(event.ts) || 0;
          if (nextUpdated >= (prev.updatedAt || prev.createdAt || 0)) {
            const nextIsTask = Object.hasOwn(p, 'isTask') ? Boolean(p.isTask) : prev.isTask;
            const rawStatus = cleanStr(p.taskStatus, 16).toLowerCase();
            const nextStatus = CHAT_TASK_STATUSES.has(rawStatus)
              ? rawStatus
              : (nextIsTask ? (prev.taskStatus || 'todo') : '');
            const nextDueDate = Object.hasOwn(p, 'dueDate') ? normalizeChatDueDate(p.dueDate) : (prev.dueDate || '');
            const nextShiftSlot = Object.hasOwn(p, 'shiftSlot') ? p.shiftSlot : (prev.shiftSlot || '');
            const nextText = Object.hasOwn(p, 'text') && cleanMultiline(p.text, 2000) ? p.text : prev.text;
            const nextFormat = Object.hasOwn(p, 'format') ? normalizeChatFormat(p.format) : prev.format;
            const merged = normalizeChatMessage({
              ...prev,
              text: nextText,
              format: nextFormat,
              isTask: nextIsTask,
              taskStatus: nextStatus,
              urgent: Object.hasOwn(p, 'urgent') ? Boolean(p.urgent) : prev.urgent,
              assigneeRole: Object.hasOwn(p, 'assigneeRole') ? p.assigneeRole : prev.assigneeRole,
              dueDate: nextDueDate,
              shiftSlot: nextDueDate ? nextShiftSlot : '',
              taskCompletedBy: nextStatus === 'done'
                ? (Object.hasOwn(p, 'taskCompletedBy') ? cleanStr(p.taskCompletedBy, 120) : (prev.taskCompletedBy || ''))
                : '',
              taskCompletedAt: nextStatus === 'done'
                ? (Object.hasOwn(p, 'taskCompletedAt') ? (Number(p.taskCompletedAt) || nextUpdated) : (prev.taskCompletedAt || nextUpdated))
                : 0,
              updatedAt: nextUpdated,
            });
            if (merged) this.chat.messages[idx] = merged;
            this.chat.updatedAt = Math.max(this.chat.updatedAt || 0, nextUpdated);
          }
        }
        break;
      }
      case 'chat.message.react': {
        const msgId = cleanStr(p.id, 64);
        const idx = this.chat.messages.findIndex((m) => m.id === msgId);
        if (idx >= 0) {
          const prev = this.chat.messages[idx];
          const nextUpdated = Number(p.updatedAt) || Number(event.ts) || 0;
          const nextReactions = toggleChatReactionList(prev.reactions, {
            emoji: p.emoji,
            userKey: p.userKey,
            userName: p.userName,
          });
          const merged = normalizeChatMessage({
            ...prev,
            reactions: nextReactions,
            updatedAt: Math.max(prev.updatedAt || prev.createdAt || 0, nextUpdated),
          });
          if (merged) this.chat.messages[idx] = merged;
          this.chat.updatedAt = Math.max(this.chat.updatedAt || 0, nextUpdated);
        }
        break;
      }
      case 'chat.message.delete': {
        const msgId = cleanStr(p.id, 64);
        if (msgId && Array.isArray(this.chat.messages)) {
          this.chat.messages = this.chat.messages.filter((m) => m.id !== msgId);
          this.chat.updatedAt = Math.max(this.chat.updatedAt || 0, Number(event.ts) || 0);
        }
        break;
      }
      case 'chat.sticky.upsert': {
        const st = normalizeChatSticky(p.sticky);
        if (!st) break;
        if (!Array.isArray(this.chat.stickies)) this.chat.stickies = [];
        const idx = this.chat.stickies.findIndex((s) => s.id === st.id);
        if (idx >= 0) {
          if (st.updatedAt >= (this.chat.stickies[idx].updatedAt || 0)) {
            this.chat.stickies[idx] = st;
          }
        } else if (this.chat.stickies.length < MAX_CHAT_STICKIES) {
          this.chat.stickies.unshift(st);
        }
        this.chat.stickies.sort((a, b) => (b.updatedAt - a.updatedAt) || String(a.id).localeCompare(String(b.id)));
        this.chat.updatedAt = Math.max(this.chat.updatedAt || 0, st.updatedAt || Number(event.ts) || 0);
        break;
      }
      case 'chat.sticky.delete': {
        const sid = cleanStr(p.id, 64);
        if (sid && Array.isArray(this.chat.stickies)) {
          this.chat.stickies = this.chat.stickies.filter((s) => s.id !== sid);
          this.chat.updatedAt = Math.max(this.chat.updatedAt || 0, Number(event.ts) || 0);
        }
        break;
      }
      default:
        break;
    }
    return fromRemote;
  }

  _purgeChatLinksForDeletedRecords(caseIds, followUpIds, ts = 0) {
    if (!this.chat || (!caseIds?.size && !followUpIds?.size)) return;
    const isDeletedLink = (link) => {
      if (!link || typeof link !== 'object') return false;
      const rid = String(link.recordId ?? '').trim();
      const cid = String(link.caseId ?? '').trim();
      if (cid && caseIds?.has(cid)) return true;
      if (!rid) return false;
      if (link.kind === 'consultation' && caseIds?.has(rid)) return true;
      if (link.kind === 'followup' && followUpIds?.has(rid)) return true;
      if (link.kind === 'lab-req' || link.kind === 'avis-md' || link.kind === 'patient-plan' || link.kind === 'doc') {
        if (link.subKind === 'followup' && followUpIds?.has(rid)) return true;
        if (caseIds?.has(rid) || followUpIds?.has(rid)) return true;
      }
      return false;
    };
    let touched = false;
    if (Array.isArray(this.chat.tabs)) {
      for (const tab of this.chat.tabs) {
        if (tab?.pinnedLink && isDeletedLink(tab.pinnedLink)) {
          tab.pinnedLink = null;
          touched = true;
        }
      }
    }
    if (Array.isArray(this.chat.messages)) {
      for (const msg of this.chat.messages) {
        if (!Array.isArray(msg?.links) || msg.links.length === 0) continue;
        const kept = msg.links.filter((link) => !isDeletedLink(link));
        if (kept.length !== msg.links.length) {
          msg.links = kept;
          touched = true;
        }
      }
    }
    if (touched && ts > 0) {
      this.chat.updatedAt = Math.max(this.chat.updatedAt || 0, ts);
    }
  }

  async flushPendingWrites() {
    while (this._pendingWrites?.size > 0) {
      await Promise.allSettled([...this._pendingWrites]);
    }
  }

  async appendEvent(type, entityId, payload) {
    if (this.locked) throw new Error('vault-locked');
    const pending = this._appendEventImpl(type, entityId, payload);
    this._pendingWrites.add(pending);
    try {
      return await pending;
    } finally {
      this._pendingWrites.delete(pending);
    }
  }

  async _appendEventImpl(type, entityId, payload) {
    if (this.locked) throw new Error('vault-locked');
    this.touchActivity();
    const ts = Math.max(Date.now(), (this._lastEventTs ?? 0) + 1);
    this._lastEventTs = ts;
    const id = randomHex(8);
    const actor = this.currentActorMeta();
    const event = { id, ts, deviceId: this.deviceId, ...(actor ? { actor } : {}), type, entityId, payload };
    const relPath = `${monthKey(ts)}/${String(ts).padStart(15, '0')}_${this.deviceId}_${id}.enc`;
    const sealed = await this.crypto.sealEvent(this.vmk, this.meta.vaultId, event);
    if (this.locked) throw new Error('vault-locked');
    this.setStatus('syncing');
    await this.adapter.writeEventFile(relPath, sealed);
    if (this.adapter?.kind === 'remote') this._remoteLastManifestSig = null;
    const prevFollowUpCaseId = type === 'followup.update'
      ? (this.followUps.get(entityId ?? payload?.id)?.caseId ?? null)
      : null;
    this.applyEvent(event, { fromRemote: false });
    let touchedCase = null;
    if (typeof type === 'string' && type.startsWith('case.')) {
      const resolvedId = entityId ?? payload?.id ?? payload?.case?.id ?? null;
      touchedCase = resolvedId ? (this.cases.get(resolvedId) ?? null) : null;
    } else if (type === 'followup.upsert') {
      const resolvedId = entityId ?? payload?.followUps?.find((f) => f?.caseId)?.caseId ?? null;
      touchedCase = resolvedId ? (this.cases.get(resolvedId) ?? null) : null;
    } else if (type === 'followup.update') {
      const followUp = this.followUps.get(entityId ?? payload?.id);
      touchedCase = followUp ? (this.cases.get(followUp.caseId) ?? null) : null;
    }
    const isCriticalStatusChange = type === 'case.upsert'
      || (
        type === 'case.clinical' && (
          Boolean(payload?.confirmTech)
          || Boolean(payload?.techConfirmedAt)
          || Boolean(payload?.evaluation)
          || Boolean(payload?.evalSavedAt)
          || Boolean(payload?.intervention)
          || Boolean(payload?.interventionSavedAt)
          || Object.hasOwn(payload ?? {}, 'noFollowUpRequired')
          || Boolean(payload?.workflowSteps)
        )
      )
      || (type === 'case.meta' && Boolean(payload?.step && WORKFLOW_STEPS.has(payload.step)))
      || type === 'case.state'
      || type === 'followup.upsert'
      || type === 'followup.update';
    const shouldAwaitPublish = type === 'case.state'
      || (type === 'case.clinical' && Boolean(payload?.intervention));
    if (touchedCase?.publicStatus) {
      if (shouldAwaitPublish) {
        await this.publishCaseStatus(touchedCase, { immediate: true }).catch(() => false);
      } else if (isCriticalStatusChange) {
        await this._publishStatusBounded(touchedCase, { immediate: true }, 3000);
      } else {
        void this.publishCaseStatus(touchedCase, { immediate: false });
      }
    }
    if (prevFollowUpCaseId && prevFollowUpCaseId !== touchedCase?.id) {
      const prevCase = this.cases.get(prevFollowUpCaseId) ?? null;
      if (prevCase?.publicStatus) {
        await this._publishStatusBounded(prevCase, { immediate: true }, 3000);
      }
    }
    if (this.uncompactedCount >= this.compactThreshold) {
      await this.compactNow({ quiet: true });
    }
    this.setStatus('synced');
    if (type !== 'snapshot.restore') this.onMutation?.(event);
    return event;
  }

  async compactNow({ quiet = false } = {}) {
    if (this.locked) return;
    if (!quiet) this.setStatus('syncing');
    const snap = this.exportPlainState();
    const sealed = await this.crypto.sealSnapshot(this.vmk, this.meta.vaultId, snap);
    await this.adapter.writeLatestSnapshot(sealed);
    if (this.adapter?.kind === 'remote') this._remoteLastManifestSig = null;
    this.uncompactedCount = 0;
    this.snapshotCreatedAt = snap.createdAt;
    if (!quiet) this.setStatus('synced');
  }

  async derivePatientLink(form) {
    const idLayer = form?.identity ?? {};
    const ramq = cleanStr(idLayer.ramq, 14).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    let raw = null;
    if (ramq.length >= 12) {
      raw = `${this.meta.vaultId}:ramq:${ramq}`;
    } else {
      const first = cleanStr(idLayer.firstName, 60).toLowerCase();
      const last = cleanStr(idLayer.lastName, 60).toLowerCase();
      const dob = String(idLayer.dateOfBirth ?? '');
      if (first && last && DATE_ONLY.test(dob)) {
        raw = `${this.meta.vaultId}:namedob:${first}|${last}|${dob}`;
      }
    }
    if (!raw) return null;
    const h = await this.crypto.sha256Hex(raw);
    return `PAT-${h.slice(0, 8).toUpperCase()}`;
  }

  async _ingestSealedSubmission(sealed, received) {
    if (!sealed) return false;
    let submission;
    try {
      submission = await this.crypto.openInboxSubmission(this.inboxPrivateJwk, this.meta.vaultId, sealed);
    } catch {
      return false; // Ignore corrupt/unrelated inbox artifact safely.
    }
    const submissionId = String(submission.submissionId);
    const [caseId, vaultqrId] = await Promise.all([
      this.crypto.sha256Hex(`case:${submissionId}`),
      this.crypto.sha256Hex(`vaultqr:${submissionId}`),
    ]);
    if (!this.ingestedSubmissions.has(submissionId) && !this.cases.has(caseId) && !this.cases.has(vaultqrId)) {
      const form = submission.form ?? {};
      const now = Date.now();
      const patientLinkId = await this.derivePatientLink(form);
      const publicStatus = (typeof submission.statusKey === 'string' && /^[a-f0-9]{64}$/.test(submission.statusKey))
        ? {
          key: submission.statusKey,
          auth: (typeof submission.statusAuth === 'string' && /^[a-f0-9]{64}$/.test(submission.statusAuth))
            ? submission.statusAuth : null,
        }
        : null;
      const newCase = {
        id: caseId,
        submissionId,
        caseCode: deriveCaseCode(caseId),
        patientLinkId,
        status: 'received',
        approach: submission.approach && APPROACHES.has(submission.approach) ? submission.approach : 'tablet',
        urgency: URGENCIES.has(submission.urgency) ? submission.urgency : 'non-urgent',
        callback: false,
        appointmentAt: null,
        form,
        clinical: {},
        notes: [],
        workflowSteps: { patient_form: true },
        ...(publicStatus ? { publicStatus } : {}),
        createdAt: submission.sentAt ? Date.parse(submission.sentAt) || now : now,
        updatedAt: now,
      };
      await this.appendEvent('case.upsert', caseId, { case: newCase });
      received.push(newCase);
    }
    return true;
  }

  publicInboxAuthOpts() {
    return {
      vaultId: this.meta.vaultId,
      publicJwk: this.meta.inboxIdentity?.publicJwk,
      privateJwk: this.inboxPrivateJwk,
      crypto: this.crypto,
      mode: this.isLivePatientMode() ? 'live' : 'demo',
      complianceAttestation: this.buildComplianceAttestationPayload(),
      onComplianceReceipt: (receipt) => {
        void this.attachArt77CounterSignature(receipt).catch(() => null);
      },
    };
  }

  _buildPublicStatusPayload(c, now = Date.now()) {
    const followUps = this.caseFollowUps(c.id)
      .filter((f) => f.status !== 'cancelled')
      .slice(0, 8)
      .map((f) => ({
        actType: cleanStr(f.actType, 40) || 'suivi-clinique',
        dueOn: cleanStr(f.dueOn, 16) || null,
        appointmentAt: Number.isFinite(f.appointmentAt) ? f.appointmentAt : null,
        plannedCount: Number.isInteger(f.plannedCount) ? f.plannedCount : 1,
        occurrenceIndex: Number.isInteger(f.occurrenceIndex) ? f.occurrenceIndex : 1,
        status: cleanStr(f.status, 24) || 'pending',
      }));
    const rawSummary = c.clinical?.intervention?.patientSummary;
    const summaryText = typeof rawSummary === 'string' ? rawSummary.trim().slice(0, 4000) : '';
    const recordedAtRaw = c.clinical?.intervention?.recordedAt ?? c.clinical?.interventionSavedAt ?? c.updatedAt;
    const recordedAt = typeof recordedAtRaw === 'string' && recordedAtRaw
      ? recordedAtRaw
      : (Number.isFinite(recordedAtRaw) ? new Date(recordedAtRaw).toISOString() : new Date(now).toISOString());
    const interventionSummary = summaryText
      ? {
          text: summaryText,
          actType: cleanStr(c.clinical?.intervention?.actType, 40) || null,
          recordedAt,
        }
      : null;
    const workflowSteps = computeAutoWorkflowSteps(c, followUps.length);
    const sig = JSON.stringify([c.status, workflowSteps, c.caseCode ?? null, c.appointmentAt ?? null, interventionSummary, followUps]);
    const status = {
      state: c.status,
      workflowSteps,
      caseCode: c.caseCode ?? null,
      appointmentAt: c.appointmentAt ?? null,
      interventionSummary,
      followUps,
      updatedAt: new Date(now).toISOString(),
    };
    return { status, sig };
  }

  async _publishStatusBounded(caseRecord, opts, timeoutMs = 3000) {
    let timer = null;
    const publishPromise = this.publishCaseStatus(caseRecord, opts).catch(() => false);
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer?.unref?.();
    });
    try {
      return await Promise.race([publishPromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Publish a patient-safe, zero-knowledge status projection for a submission that arrived through
   * the public inbox. The relay stores only ciphertext under the patient's capability hash.
   */
  async publishCaseStatus(caseRecord, { immediate = false } = {}) {
    const c = caseRecord ?? null;
    if (!c?.publicStatus?.key || !c.submissionId || !this.publicInboxClient) return false;
    if (this.deletedCaseIds?.has(c.id)) return false;
    if (!this.isOnlineRelayAllowed()) return false;
    if (typeof this.crypto.sealPublicStatus !== 'function') return false;
    const now = Date.now();
    this._statusPublishAt = this._statusPublishAt instanceof Map ? this._statusPublishAt : new Map();
    this._statusPublishTimers = this._statusPublishTimers instanceof Map ? this._statusPublishTimers : new Map();
    this._statusPublishLastSig = this._statusPublishLastSig instanceof Map ? this._statusPublishLastSig : new Map();
    this._statusPublishInflight = this._statusPublishInflight instanceof Map ? this._statusPublishInflight : new Map();
    const last = this._statusPublishAt.get(c.id) ?? 0;
    const waitMs = Math.max(0, 1500 - (now - last));
    const pendingTimer = this._statusPublishTimers.get(c.id);
    if (!immediate && waitMs > 0) {
      if (!pendingTimer) {
        const timer = setTimeout(() => {
          this._statusPublishTimers.delete(c.id);
          const latest = this.cases.get(c.id) ?? null;
          if (latest && !this.locked) void this.publishCaseStatus(latest, { immediate: true });
        }, waitMs);
        timer?.unref?.();
        this._statusPublishTimers.set(c.id, timer);
      }
      return true;
    }
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      this._statusPublishTimers.delete(c.id);
    }
    const { status, sig } = this._buildPublicStatusPayload(c, now);
    const inflight = this._statusPublishInflight.get(c.id);
    if (inflight && inflight.sig === sig) return await inflight.promise;
    if (!immediate && this._statusPublishLastSig.get(c.id) === sig) return true;
    this._statusPublishAt.set(c.id, now);
    const isLiveCase = this.cases.get(c.id) === c;
    const prevPromise = inflight?.promise ?? null;
    const promise = (async () => {
      if (prevPromise) {
        try { await prevPromise; } catch { /* ignore prior publish error */ }
      }
      if (this.locked || this.deletedCaseIds?.has(c.id)) return false;
      const activeRecord = isLiveCase ? (this.cases.get(c.id) ?? c) : c;
      if (!activeRecord?.publicStatus?.key) return false;
      const latest = (prevPromise && isLiveCase)
        ? this._buildPublicStatusPayload(activeRecord, Date.now())
        : { status, sig };
      if (prevPromise && this._statusPublishLastSig.get(c.id) === latest.sig) {
        return true;
      }
      try {
        const envelope = await this.crypto.sealPublicStatus(activeRecord.publicStatus.key, activeRecord.submissionId, latest.status);
        const ok = await this.publicInboxClient.publishStatus(activeRecord.submissionId, envelope, this.publicInboxAuthOpts());
        if (ok) this._statusPublishLastSig.set(c.id, latest.sig);
        return ok;
      } catch {
        return false;
      } finally {
        if (this._statusPublishInflight.get(c.id)?.promise === promise) {
          this._statusPublishInflight.delete(c.id);
        }
      }
    })();
    this._statusPublishInflight.set(c.id, { sig, promise });
    return await promise;
  }

  async ingestInboxFiles({ pollPublicInbox = false, skipLocalInbox = false, forcePublicInbox = false } = {}) {
    const readAdapter = this.adapter.localReadAdapter || this.adapter;
    const received = [];
    if (!skipLocalInbox) {
      const inboxNames = await readAdapter.listInboxFiles();
      for (const name of inboxNames) {
        const sealed = await readAdapter.readInboxFile(name);
        if (!sealed) continue;
        if (!(await this._ingestSealedSubmission(sealed, received))) continue;
        await this.adapter.deleteInboxFile(name);
      }
    }
    if (pollPublicInbox && this.publicInboxClient && this.isOnlineRelayAllowed()) {
      const baseAuthOpts = this.publicInboxAuthOpts();
      const authOpts = forcePublicInbox ? { ...baseAuthOpts, bypassUnavailable: true } : baseAuthOpts;
      try {
        if (typeof this.publicInboxClient.listMessages === 'function') {
          const messages = await this.publicInboxClient.listMessages(authOpts);
          for (const entry of messages) {
            const name = entry?.file;
            const sealed = entry?.envelope;
            if (!name || !sealed) continue;
            const ok = await this._ingestSealedSubmission(sealed, received);
            if (ok) {
              await this.publicInboxClient.deleteFile(name, authOpts);
            }
          }
        } else {
          const pubNames = await this.publicInboxClient.listFiles(authOpts);
          for (const name of pubNames) {
            const sealed = await this.publicInboxClient.readFile(name, authOpts);
            if (!sealed) continue;
            const ok = await this._ingestSealedSubmission(sealed, received);
            if (ok) {
              await this.publicInboxClient.deleteFile(name, authOpts);
            }
          }
        }
      } catch {
        // Keep local vault sync healthy if public inbox is offline or unreachable.
      }
    }
    return received;
  }

  _nextInboxSafetyJitterMs() {
    if (!this._syncLoopActive || typeof globalThis.window === 'undefined') return 0;
    return Math.round((Math.random() - 0.5) * 60_000);
  }

  async syncNow({
    initial = false,
    background = false,
    forceCloud = false,
    forceFullMirror = false,
    publicInboxOnly = false,
    localOnly = false,
  } = {}) {
    if (this.locked) return { changed: false, received: [] };
    if (this._syncInFlight) {
      const prev = this._syncQueuedOpts;
      this._syncQueued = true;
      this._syncQueuedOpts = {
        initial: Boolean(prev?.initial || initial),
        forceCloud: Boolean(prev?.forceCloud || forceCloud),
        forceFullMirror: Boolean(prev?.forceFullMirror || forceFullMirror),
        background: prev ? (prev.background && background && !forceCloud && !initial && !forceFullMirror) : (background && !forceCloud && !initial && !forceFullMirror),
        publicInboxOnly: prev ? (prev.publicInboxOnly && publicInboxOnly && !initial && !forceFullMirror) : (publicInboxOnly && !initial && !forceFullMirror),
        localOnly: prev ? (prev.localOnly && localOnly && !forceCloud && !initial && !forceFullMirror) : (localOnly && !forceCloud && !initial && !forceFullMirror),
      };
      if (forceCloud || forceFullMirror || initial) {
        if (!this._syncQueuedPromise) {
          this._syncQueuedPromise = new Promise((resolve) => {
            this._syncQueuedResolve = resolve;
          });
        }
        return this._syncQueuedPromise;
      }
      return this._syncInFlight;
    }
    this._syncInFlight = (async () => {
      this.setStatus('syncing', null, { background });
      let changed = false;
      let restored = false;
      let received = [];
      try {
        const intervals = this.getCloudPollIntervals();
        const allowCloud = !localOnly && (forceCloud || initial || forceFullMirror || !background || this._isCloudLeader());
        const readAdapter = this.adapter.localReadAdapter || this.adapter;
        const canReadAdapter = !localOnly || this.adapter.kind !== 'remote';
        const isPublicInboxOnly = Boolean(publicInboxOnly && !initial && !forceFullMirror);
        if (!allowCloud && !localOnly && this._inboxSocket) {
          this._closeInboxSocket({ intentional: true });
        } else if (allowCloud && this._syncLoopActive && !this._inboxSocket && !this._inboxSocketConnecting && !this._inboxSocketRetry) {
          this.connectInboxSocketIfAvailable();
        }

        if (!isPublicInboxOnly && typeof this.adapter.syncMirror === 'function' && allowCloud) {
          await this.adapter.syncMirror({
            force: Boolean(initial || forceFullMirror),
            minIntervalMs: background && !forceCloud && !forceFullMirror ? intervals.mirrorMs : 0,
          }).catch(() => null);
        }

        if (canReadAdapter) {
          let shouldReadVault = !isPublicInboxOnly;
          let pendingRemoteSig = null;
          if (!isPublicInboxOnly && this.adapter.kind === 'remote') {
            const now = Date.now();
            const remoteThrottled = Boolean(
              background && !initial && !forceCloud && !forceFullMirror
              && (now - this._remoteLastCheckAt < intervals.mirrorMs),
            );
            if (remoteThrottled) {
              shouldReadVault = false;
            } else if (typeof readAdapter.readManifest === 'function') {
              const manifest = await readAdapter.readManifest();
              this._remoteLastCheckAt = Date.now();
              const sig = manifest?.ok
                ? `${manifest.updatedAt}|${manifest.hasSnapshot}|${manifest.eventCount}|${manifest.inboxCount}`
                : null;
              if (!initial && !forceFullMirror && sig && this._remoteLastManifestSig === sig) {
                shouldReadVault = false;
              } else {
                pendingRemoteSig = sig;
              }
            }
          }

          if (shouldReadVault) {
            // 1. Check for a newer remote snapshot (initial open or remote restore/compaction).
            let sealedSnap = null;
            try {
              sealedSnap = await readAdapter.readLatestSnapshot();
            } catch {
              sealedSnap = null;
            }
            if (sealedSnap && sealedSnap.revision > this.revision) {
              try {
                const snap = await this.crypto.openSnapshot(this.vmk, this.meta.vaultId, sealedSnap);
                const wasEmpty = this.revision === 0 && this.cases.size === 0;
                this.loadSnapshotObject(snap);
                changed = true;
                if (!wasEmpty) restored = true;
              } catch { /* keep current verified state rather than aborting sync */ }
            }

            // 2. Pull any unseen encrypted events across all months (C-06: never drop older months or clock-skewed folders;
            // C-05: quarantine corrupt/zero-byte event files without freezing sync for other workstations).
            const files = await readAdapter.listEventFiles(null);
            const unseen = files.filter((relPath) => {
              const id = parseEventIdFromFilename(relPath);
              return !id || !this.seenEventIds.has(id);
            });
            if (unseen.length > 0) {
              if (!this.quarantinedEventFiles) this.quarantinedEventFiles = new Set();
              const loaded = [];
              for (const relPath of unseen) {
                try {
                  const sealed = await readAdapter.readEventFile(relPath);
                  if (!sealed) {
                    this.quarantinedEventFiles.add(relPath);
                    continue;
                  }
                  const ev = await this.crypto.openEvent(this.vmk, this.meta.vaultId, sealed);
                  loaded.push(ev);
                } catch {
                  this.quarantinedEventFiles.add(relPath);
                }
              }
              loaded.sort((a, b) => (a.ts - b.ts) || String(a.deviceId).localeCompare(String(b.deviceId)) || String(a.id).localeCompare(String(b.id)));
              for (const ev of loaded) {
                if (ev.type === 'snapshot.restore' && ev.payload?.snapshotId && ev.payload.snapshotId !== this.loadedSnapshotId) {
                  const newerSnap = await readAdapter.readLatestSnapshot();
                  if (newerSnap) {
                    const opened = await this.crypto.openSnapshot(this.vmk, this.meta.vaultId, newerSnap);
                    if (ev.payload.scope === 'vaccination') {
                      this.vaccination = normalizeVaccSnapshot(opened.vaccination);
                      this.loadedSnapshotId = opened.snapshotId ?? this.loadedSnapshotId;
                      this.revision = Math.max(this.revision, Number(opened.revision ?? 0));
                    } else {
                      this.loadSnapshotObject(opened);
                    }
                    changed = true;
                    restored = true;
                  }
                }
                if (this.restoredAt && ev.ts < this.restoredAt) {
                  this.seenEventIds.add(ev.id);
                  continue;
                }
                if (this.applyEvent(ev, { fromRemote: true })) changed = true;
              }
            }
            if (this.adapter.kind === 'remote' && pendingRemoteSig) {
              this._remoteLastManifestSig = pendingRemoteSig;
            }
          }

          // 3. Process any encrypted iPad / kiosk or zero-knowledge waiting-room inbox drops.
          // While a WebSocket is open, stretch the HTTP safety-net poll to 10 minutes in background/local
          // tabs, but keep a tighter 30s safety net when actively viewing a remote dashboard so a missed
          // push or silently dropped socket never requires a manual reload.
          const isHiddenTab = typeof document !== 'undefined' && Boolean(document.hidden);
          const sovereignVisibleSafetyMs = this.publicInboxClient?.sovereignHost ? 15_000 : 30_000;
          const remoteVisibleSafetyMs = (this.adapter.kind === 'remote' && !isHiddenTab)
            ? Math.max(intervals.publicInboxMs, sovereignVisibleSafetyMs)
            : (this._inboxSafetyNetMs + (this._inboxSafetyJitterMs || 0));
          const effectiveInboxIntervalMs = this._inboxSocketOpen
            ? Math.max(intervals.publicInboxMs, remoteVisibleSafetyMs)
            : intervals.publicInboxMs;
          const shouldPollPublicInbox = Boolean(
            allowCloud
            && this.publicInboxClient
            && this.isOnlineRelayAllowed()
            && (forceCloud || initial || forceFullMirror || Date.now() - this._lastPublicInboxPollAt >= effectiveInboxIntervalMs),
          );
          if (shouldPollPublicInbox) {
            this._lastPublicInboxPollAt = Date.now();
            this._inboxSafetyJitterMs = this._nextInboxSafetyJitterMs();
          }
          received = await this.ingestInboxFiles({
            pollPublicInbox: shouldPollPublicInbox,
            skipLocalInbox: isPublicInboxOnly || (!shouldReadVault && this.adapter.kind === 'remote'),
            forcePublicInbox: Boolean(forceCloud || initial || forceFullMirror),
          });
          if (received.length > 0) changed = true;
        }

        this.setStatus('synced', null, { background });
        if (changed) {
          if (allowCloud) this._tabLeader?.broadcastChange();
          this.onChange?.({ reason: restored ? 'restore' : (received.length ? 'inbox' : 'sync'), received });
          for (const item of received) this.onInboxReceived?.(item);
        }
        return { changed, received };
      } catch (err) {
        this.setStatus('offline', err?.message || 'sync-failed', { background });
        return { changed: false, received: [], error: err };
      } finally {
        this._syncInFlight = null;
        const queuedResolve = this._syncQueuedResolve;
        this._syncQueuedPromise = null;
        this._syncQueuedResolve = null;
        if (this._syncQueued && !this.locked) {
          const nextOpts = this._syncQueuedOpts ?? {};
          this._syncQueued = false;
          this._syncQueuedOpts = null;
          queueMicrotask(() => {
            void this.syncNow(nextOpts).then(
              (res) => queuedResolve?.(res),
              (err) => queuedResolve?.({ changed: false, received: [], error: err }),
            );
          });
        } else {
          this._syncQueued = false;
          this._syncQueuedOpts = null;
          queuedResolve?.({ changed: false, received: [] });
        }
      }
    })();
    return this._syncInFlight;
  }

  _scheduleNextPoll() {
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    if (this.locked || !this._syncLoopActive) return;
    const delay = this.getCloudPollIntervals().localLoopMs;
    this._pollTimer = setTimeout(() => {
      this._pollTimer = null;
      if (this.locked || !this._syncLoopActive) return;
      const hidden = typeof document !== 'undefined' && Boolean(document.hidden);
      let run;
      if (hidden) {
        if (!this._isCloudLeader()) {
          run = Promise.resolve();
        } else if (this._inboxSocketOpen) {
          const elapsed = Date.now() - this._lastPublicInboxPollAt;
          const due = elapsed >= (this._inboxSafetyNetMs + (this._inboxSafetyJitterMs || 0));
          run = due ? this.syncNow({ background: true, publicInboxOnly: true }) : Promise.resolve();
        } else {
          const elapsed = Date.now() - this._lastPublicInboxPollAt;
          run = elapsed >= 120_000 ? this.syncNow({ background: true, publicInboxOnly: true }) : Promise.resolve();
        }
      } else {
        run = this.syncNow({ background: true });
      }
      Promise.resolve(run).finally(() => {
        if (!this.locked && this._syncLoopActive) {
          this._scheduleNextPoll();
        }
      });
    }, delay);
    this._pollTimer?.unref?.();
  }

  _clearInboxHeartbeat() {
    if (this._inboxSocketHeartbeat) { clearInterval(this._inboxSocketHeartbeat); this._inboxSocketHeartbeat = null; }
    if (this._inboxSocketPongTimer) { clearTimeout(this._inboxSocketPongTimer); this._inboxSocketPongTimer = null; }
  }

  _closeInboxSocket({ intentional = true } = {}) {
    this._clearInboxHeartbeat();
    if (this._inboxPushJitterTimer) {
      clearTimeout(this._inboxPushJitterTimer);
      this._inboxPushJitterTimer = null;
    }
    if (intentional && this._inboxSocketRetry) {
      clearTimeout(this._inboxSocketRetry);
      this._inboxSocketRetry = null;
    }
    this._inboxSocketOpen = false;
    if (this._inboxSocket) {
      const sock = this._inboxSocket;
      this._inboxSocketClosing = intentional;
      this._inboxSocket = null;
      try { sock.close(1000, intentional ? 'closing' : 'reset'); } catch { /* already closed */ }
    }
  }

  connectInboxSocketIfAvailable({ WebSocketImpl = null } = {}) {
    if (this.locked || !this._syncLoopActive || this._inboxSocket || this._inboxSocketConnecting) return;
    if (!this._isCloudLeader()) return;
    if (!this.publicInboxClient || typeof this.publicInboxClient.connect !== 'function') return;
    if (!this.isOnlineRelayAllowed()) return;
    this._inboxSocketConnecting = true;
    void this.publicInboxClient.connect(this.publicInboxAuthOpts(), {
      WebSocketImpl,
      onEvent: (event) => {
        if (event?.type === 'inbox') {
          const useStagger = (this.adapter?.kind === 'folder' || this.adapter?.kind === 'hybrid')
            && typeof globalThis.window !== 'undefined';
          if (useStagger) {
            if (!this._inboxPushJitterTimer) {
              const jitter = Math.floor(Math.random() * 800);
              this._inboxPushJitterTimer = setTimeout(() => {
                this._inboxPushJitterTimer = null;
                void this.syncNow({ forceCloud: true, publicInboxOnly: true });
              }, jitter);
              this._inboxPushJitterTimer?.unref?.();
            }
          } else {
            void this.syncNow({ forceCloud: true, publicInboxOnly: true });
          }
        }
      },
      onPong: () => {
        this._inboxSocketPongAt = Date.now();
        if (this._inboxSocketPongTimer) {
          clearTimeout(this._inboxSocketPongTimer);
          this._inboxSocketPongTimer = null;
        }
      },
    }).then((socket) => {
      this._inboxSocketConnecting = false;
      if (!socket) return;
      if (this.locked || !this._syncLoopActive || !this._isCloudLeader()) {
        try { socket.close(1000, 'not-leader'); } catch { /* already closed */ }
        return;
      }
      this._inboxSocket = socket;
      this._inboxSocketOpen = false;
      this._inboxSocketClosing = false;
      socket.addEventListener('open', () => {
        if (this._inboxSocket !== socket || this.locked || !this._syncLoopActive || !this._isCloudLeader()) {
          try { socket.close(1000, 'superseded'); } catch { /* already closed */ }
          return;
        }
        this._inboxSocketOpen = true;
        this._inboxSocketFailures = 0;
        this._inboxSocketPongAt = Date.now();
        this._clearInboxHeartbeat();
        this._inboxSocketHeartbeat = setInterval(() => {
          if (this._inboxSocket !== socket || this.locked || !this._inboxSocketOpen || !this._isCloudLeader()) {
            this._closeInboxSocket({ intentional: true });
            return;
          }
          if (this._inboxSocketPongTimer) {
            clearTimeout(this._inboxSocketPongTimer);
            this._inboxSocketPongTimer = null;
          }
          this._inboxSocketPongTimer = setTimeout(() => {
            this._inboxSocketPongTimer = null;
            if (this._inboxSocket === socket) {
              try { socket.close(4000, 'pong-timeout'); } catch { /* already closed */ }
            }
          }, 10_000);
          this._inboxSocketPongTimer?.unref?.();
          try {
            socket.send('ping');
          } catch {
            this._clearInboxHeartbeat();
            try { socket.close(1000, 'send-failed'); } catch { /* already closed */ }
          }
        }, 60_000);
        this._inboxSocketHeartbeat?.unref?.();
        if (Date.now() - this._lastPublicInboxPollAt >= 5000) {
          void this.syncNow({ forceCloud: true, publicInboxOnly: true });
        }
      });
      socket.addEventListener('close', () => {
        this._clearInboxHeartbeat();
        this._inboxSocketOpen = false;
        const wasClosing = this._inboxSocketClosing;
        this._inboxSocketClosing = false;
        if (this._inboxSocket === socket) this._inboxSocket = null;
        if (wasClosing || this.locked || !this._syncLoopActive || !this._isCloudLeader() || this._inboxSocketRetry) return;
        this._inboxSocketFailures = (this._inboxSocketFailures ?? 0) + 1;
        const delay = this._inboxSocketFailures >= 3 ? 300_000 : 30_000;
        this._inboxSocketRetry = setTimeout(() => {
          this._inboxSocketRetry = null;
          this.connectInboxSocketIfAvailable({ WebSocketImpl });
        }, delay);
        this._inboxSocketRetry?.unref?.();
      });
      socket.addEventListener('error', () => {
        try { socket.close(1000, 'error'); } catch { /* already gone */ }
      });
    }).catch(() => {
      this._inboxSocketConnecting = false;
    });
  }

  startSyncLoop(intervalMs = 3000) {
    this.stopSyncLoop();
    this._baseLoopMs = Math.max(250, Number(intervalMs) || 3000);
    this._syncLoopActive = true;
    this.touchActivity();
    this._tabLeader = new VaultTabLeader({
      vaultId: this.meta.vaultId,
      onSyncChanged: () => {
        if (this.locked) return;
        if (this.adapter?.kind === 'remote') {
          void this.syncNow({ forceCloud: true, background: true });
        } else {
          void this.syncNow({ localOnly: true, background: true });
        }
      },
      onLeaderLost: () => {
        this._closeInboxSocket({ intentional: true });
      },
      onLeaderAcquired: () => {
        if (!this.locked && this._syncLoopActive) this.connectInboxSocketIfAvailable();
      },
    });
    this._tabLeader.start();
    this.connectInboxSocketIfAvailable();
    if (typeof this.adapter.subscribe === 'function') {
      this._unsubAdapter = this.adapter.subscribe(() => { void this.syncNow({ background: true }); });
    }
    this._scheduleNextPoll();

    const triggerWakeupSync = ({ reason = 'focus' } = {}) => {
      if (this.locked) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      this.recordUserActivity();
      this._tabLeader?.tryAcquire?.(Date.now(), { notifyAcquire: true });
      if (this._isCloudLeader() && !this._inboxSocket && !this._inboxSocketConnecting && !this._inboxSocketRetry) {
        this.connectInboxSocketIfAvailable();
      }
      const now = Date.now();
      if (now - this._lastWakeupSyncAt < 5000) return;
      this._lastWakeupSyncAt = now;
      const isRemoteAdapter = this.adapter?.kind === 'remote';
      const isCloudAdapter = this.adapter?.kind === 'hybrid' || isRemoteAdapter;
      const needsCloudWakeup = reason === 'online'
        || !this._inboxSocketOpen
        || (now - this._lastPublicInboxPollAt >= 120_000)
        || (isRemoteAdapter && (now - this._lastPublicInboxPollAt >= 5_000))
        || (isCloudAdapter && (now - this._lastWakeupCloudSyncAt >= 30_000));
      if (needsCloudWakeup) {
        this._lastWakeupCloudSyncAt = now;
        void this.syncNow({ forceCloud: true });
      } else if (!isRemoteAdapter) {
        void this.syncNow({ localOnly: true, background: true });
      }
    };

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      let lastActivityEventAt = 0;
      this._activityHandler = () => {
        const now = Date.now();
        if (now - lastActivityEventAt < 1000) return;
        lastActivityEventAt = now;
        this.recordUserActivity(now);
      };
      document.addEventListener('pointerdown', this._activityHandler, { passive: true });
      document.addEventListener('keydown', this._activityHandler, { passive: true });
      this._visHandler = () => {
        if (document.hidden) {
          this._tabLeader?.tryAcquire?.();
        } else {
          triggerWakeupSync({ reason: 'visible' });
        }
      };
      document.addEventListener('visibilitychange', this._visHandler);
    }
    if (typeof globalThis.addEventListener === 'function') {
      this._focusHandler = () => { triggerWakeupSync({ reason: 'focus' }); };
      this._onlineHandler = () => { triggerWakeupSync({ reason: 'online' }); };
      globalThis.addEventListener('focus', this._focusHandler);
      globalThis.addEventListener('online', this._onlineHandler);
    }
  }

  stopSyncLoop() {
    this._syncLoopActive = false;
    if (this._pollTimer) { clearTimeout(this._pollTimer); this._pollTimer = null; }
    this._closeInboxSocket({ intentional: true });
    this._inboxSocketConnecting = false;
    if (this._unsubAdapter) { try { this._unsubAdapter(); } catch { /* ignore */ } this._unsubAdapter = null; }
    if (this._activityHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('pointerdown', this._activityHandler);
      document.removeEventListener('keydown', this._activityHandler);
      this._activityHandler = null;
    }
    if (this._visHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this._visHandler);
      this._visHandler = null;
    }
    if (this._focusHandler && typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('focus', this._focusHandler);
      this._focusHandler = null;
    }
    if (this._onlineHandler && typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('online', this._onlineHandler);
      this._onlineHandler = null;
    }
    if (this._tabLeader) {
      this._tabLeader.stop();
      this._tabLeader = null;
    }
  }

  async exportBackup(backupPassphrase, iterations) {
    if (this.locked) throw new Error('vault-locked');
    this.touchActivity();
    const opts = Number.isInteger(iterations) ? iterations : undefined;
    const backup = await this.crypto.exportEncryptedBackup(this.exportPlainState(), this.meta, backupPassphrase, opts);
    return JSON.stringify(backup, null, 2);
  }

  /**
   * Create a v2 `.psbackup.enc` backup locked to the pharmacy's Vault Master Key without prompting
   * for a second passphrase. Returns `{ backup, json, fileName }`.
   */
  async exportQuickBackup() {
    if (this.locked) throw new Error('vault-locked');
    this.touchActivity();
    const backup = await this.crypto.exportVaultKeyBackup(this.exportPlainState(), this.meta, this.vmk);
    const stamp = String(backup.exportedAt || new Date().toISOString())
      .replace(/[:.]/g, '-')
      .replace('T', '_')
      .slice(0, 19);
    const fileName = `pharmasoins-sauvegarde-${stamp}.psbackup.enc`;
    return { backup, json: JSON.stringify(backup, null, 2), fileName };
  }

  async previewBackup(jsonText, backupPassphrase = '') {
    const obj = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
    return this.crypto.inspectAndOpenBackup(obj, backupPassphrase, {
      vmk: this.vmk,
      expectedVaultId: this.meta?.vaultId,
    });
  }

  async restoreBackup(jsonText, backupPassphrase = '', { mode = 'replace' } = {}) {
    if (this.locked) throw new Error('vault-locked');
    this.touchActivity();
    const safeMode = mode === 'merge' ? 'merge' : 'replace';
    const { state } = await this.previewBackup(jsonText, backupPassphrase);
    const nextRevision = Math.max(this.revision + 1, Number(state.revision ?? 0) + 1);
    const snapshotId = randomHex(8);
    const restoredAt = Date.now();
    if (safeMode === 'merge') {
      // Preserve deletion tombstones across backups so purged or manually deleted records
      // are never resurrected when merging an older encrypted archive.
      for (const did of Array.isArray(state.deletedCaseIds) ? state.deletedCaseIds : []) {
        if (typeof did === 'string' && did) this.deletedCaseIds.add(did);
      }
      for (const did of this.deletedCaseIds) {
        this.cases.delete(did);
      }
      const deletedFollowUpIds = new Set();
      for (const [fid, f] of [...this.followUps.entries()]) {
        if (f?.caseId && this.deletedCaseIds.has(f.caseId)) {
          deletedFollowUpIds.add(fid);
          this.followUps.delete(fid);
        }
      }
      for (const c of state.cases ?? []) {
        if (!c?.id || this.deletedCaseIds.has(c.id)) continue;
        this.cases.set(c.id, mergeCaseRecord(this.cases.get(c.id), c));
      }
      for (const f of state.followUps ?? []) {
        if (!f?.id) continue;
        if (f.caseId && this.deletedCaseIds.has(f.caseId)) {
          deletedFollowUpIds.add(f.id);
          continue;
        }
        const prev = this.followUps.get(f.id);
        if (!prev || (f.updatedAt ?? 0) > (prev.updatedAt ?? 0)) {
          this.followUps.set(f.id, clone(f));
        }
      }
      for (const sid of Array.isArray(state.ingestedSubmissions) ? state.ingestedSubmissions : []) {
        this.ingestedSubmissions.add(sid);
      }
      if (isObj(state.vaccination)) mergeVaccSnapshot(this.vaccination, state.vaccination);
      if (isObj(state.tools)) mergeToolsState(this.tools, state.tools);
      if (isObj(state.chat)) {
        this.chat = mergeChatState(this.chat, state.chat);
        this._purgeChatLinksForDeletedRecords(this.deletedCaseIds, deletedFollowUpIds, restoredAt);
        this._lastChatMsgTs = this.chat.messages.reduce((max, m) => Math.max(max, Number(m.createdAt) || 0), 0);
      }
      const mergedStaff = new Map(this.staffRoster.map((m) => [m.id, m]));
      for (const rawStaff of Array.isArray(state.staffRoster) ? state.staffRoster : []) {
        const m = normalizeStaffMember(rawStaff);
        if (!m) continue;
        const prev = mergedStaff.get(m.id);
        if (!prev || m.updatedAt >= prev.updatedAt) mergedStaff.set(m.id, m);
      }
      this.staffRoster = [...mergedStaff.values()];
      const mergedComms = new Map(this.communicationsLog.map((c) => [c.id, c]));
      for (const rawComm of Array.isArray(state.communicationsLog) ? state.communicationsLog : []) {
        const c = normalizeCommunicationEntry(rawComm);
        if (c && !mergedComms.has(c.id)) mergedComms.set(c.id, c);
      }
      this.communicationsLog = [...mergedComms.values()].sort((a, b) => a.ts - b.ts);
      const mergedRights = new Map(this.rightsRequests.map((r) => [r.id, r]));
      for (const rawReq of Array.isArray(state.rightsRequests) ? state.rightsRequests : []) {
        const req = normalizeRightsRequest(rawReq);
        if (!req) continue;
        const prev = mergedRights.get(req.id);
        if (!prev || req.updatedAt >= prev.updatedAt) mergedRights.set(req.id, req);
      }
      this.rightsRequests = [...mergedRights.values()].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      if (isObj(state.settings)) {
        const localRet = normalizeRetentionSettings(this.settings?.retention);
        const inRet = normalizeRetentionSettings(state.settings.retention);
        const holdSet = new Set([...localRet.legalHoldCaseIds, ...inRet.legalHoldCaseIds]);
        for (const did of this.deletedCaseIds) holdSet.delete(did);
        const mergedReasons = { ...inRet.legalHoldReasons, ...localRet.legalHoldReasons };
        for (const cid of Object.keys(mergedReasons)) {
          if (!holdSet.has(cid)) delete mergedReasons[cid];
        }
        const mergedPurges = new Map(localRet.purgeHistory.map((h) => [h.id, h]));
        for (const h of inRet.purgeHistory) {
          if (!mergedPurges.has(h.id)) mergedPurges.set(h.id, h);
        }
        const sortedPurges = [...mergedPurges.values()].sort((a, b) => (a.ts || 0) - (b.ts || 0));
        const latestPurge = sortedPurges[sortedPurges.length - 1] ?? null;
        this.settings.retention = normalizeRetentionSettings({
          closedCaseRetentionDays: localRet.closedCaseRetentionDays || inRet.closedCaseRetentionDays,
          legalHoldCaseIds: [...holdSet],
          legalHoldReasons: mergedReasons,
          lastPurgeAt: latestPurge?.executedAt || localRet.lastPurgeAt || inRet.lastPurgeAt || null,
          lastPurgeCount: latestPurge?.purgedCaseCount ?? localRet.lastPurgeCount ?? 0,
          purgeHistory: sortedPurges,
        });
        const localChk = normalizeComplianceChecklist(this.settings?.complianceChecklist);
        const inChk = normalizeComplianceChecklist(state.settings.complianceChecklist);
        this.settings.complianceChecklist = normalizeComplianceChecklist({
          efvpCompleted: localChk.efvpCompleted || inChk.efvpCompleted,
          pstRegisterReady: localChk.pstRegisterReady || inChk.pstRegisterReady,
          staffTrained: localChk.staffTrained || inChk.staffTrained,
          backupTested: localChk.backupTested || inChk.backupTested,
          notes: localChk.notes || inChk.notes,
          updatedAt: [localChk.updatedAt, inChk.updatedAt].filter(Boolean).sort().pop() || null,
        });
      }
      const auditSeen = new Set();
      const mergedAudit = [];
      for (const rawAudit of [...this.auditLog, ...(Array.isArray(state.auditLog) ? state.auditLog : [])]) {
        const entry = normalizeAuditEntry(rawAudit);
        const key = `${entry.ts}|${entry.deviceId}|${entry.type}|${entry.entityId ?? ''}`;
        if (auditSeen.has(key)) continue;
        auditSeen.add(key);
        mergedAudit.push(entry);
      }
      mergedAudit.sort((a, b) => a.ts - b.ts);
      this.auditLog = mergedAudit;
    } else {
      this.deletedCaseIds = new Set(Array.isArray(state.deletedCaseIds) ? state.deletedCaseIds : []);
      this.cases = new Map(
        (state.cases ?? [])
          .filter((c) => c?.id && !this.deletedCaseIds.has(c.id))
          .map((c) => [c.id, clone(c)]),
      );
      this.followUps = new Map(
        (state.followUps ?? [])
          .filter((f) => f?.id && (!f.caseId || !this.deletedCaseIds.has(f.caseId)))
          .map((f) => [f.id, clone(f)]),
      );
      if (isObj(state.profile)) {
        this.profile = { ...this.profile, ...clone(state.profile) };
        this.meta.pharmacy = { ...this.meta.pharmacy, ...this.profile };
      }
      if (isObj(state.openingHours)) this.openingHours = clone(state.openingHours);
      if (isObj(state.settings)) {
        this.settings = {
          acceptedTermsHash: TERMS_HASH,
          callbacks: false,
          ...clone(state.settings),
          art77Mandate: normalizeArt77Mandate(state.settings.art77Mandate),
          byok: normalizeVaultByokConfig(state.settings.byok),
          complianceChecklist: normalizeComplianceChecklist(state.settings.complianceChecklist),
          retention: normalizeRetentionSettings(state.settings.retention),
        };
      }
      if (isObj(state.kiosk)) this.kiosk = clone(state.kiosk);
      this.vaccination = isObj(state.vaccination)
        ? normalizeVaccSnapshot(state.vaccination)
        : createDefaultVaccinationState();
      this.tools = normalizeToolsState(state.tools);
      this.chat = normalizeChatState(state.chat);
      this._lastChatMsgTs = this.chat.messages.reduce((max, m) => Math.max(max, Number(m.createdAt) || 0), 0);
      this.ingestedSubmissions = new Set(Array.isArray(state.ingestedSubmissions) ? state.ingestedSubmissions : []);
      this.staffRoster = Array.isArray(state.staffRoster)
        ? state.staffRoster.map(normalizeStaffMember).filter(Boolean)
        : [];
      this.communicationsLog = Array.isArray(state.communicationsLog)
        ? state.communicationsLog.map(normalizeCommunicationEntry).filter(Boolean)
        : [];
      this.rightsRequests = Array.isArray(state.rightsRequests)
        ? state.rightsRequests.map(normalizeRightsRequest).filter(Boolean)
        : [];
      this.auditLog = Array.isArray(state.auditLog)
        ? state.auditLog.map(normalizeAuditEntry)
        : [];
    }
    if (this.activeActor) {
      const matched = this.staffRoster.find((m) => m.id === this.activeActor.id && m.active !== false);
      this.activeActor = matched
        ? {
            id: matched.id,
            name: matched.name,
            role: matched.role,
            initials: matched.initials,
            licenseNumber: matched.licenseNumber,
            selectedAt: this.activeActor.selectedAt || Date.now(),
          }
        : null;
    }
    this.revision = nextRevision;
    this.restoredAt = restoredAt;
    this.loadedSnapshotId = snapshotId;
    this.uncompactedCount = 0;

    const snap = this.exportPlainState({ snapshotId, restoredAt });
    const sealedSnap = await this.crypto.sealSnapshot(this.vmk, this.meta.vaultId, snap);
    this.setStatus('syncing');
    if (safeMode === 'replace') {
      if (isObj(state.kiosk)) this.meta.kiosk = clone(this.kiosk);
      if (isObj(state.profile) || isObj(state.kiosk)) await this.adapter.writeMeta(this.meta);
    }
    await this.adapter.writeLatestSnapshot(sealedSnap);
    if (this.adapter?.kind === 'remote') this._remoteLastManifestSig = null;
    await this.appendEvent('snapshot.restore', null, { targetRevision: nextRevision, snapshotId });
    this.onChange?.({ reason: 'restore', local: true, received: [] });
    return { revision: nextRevision, cases: this.cases.size, followUps: this.followUps.size, mode: safeMode };
  }

  /**
   * Copy vault metadata and a fresh encrypted snapshot to a new storage adapter (e.g. from browser
   * IndexedDB to a shared folder or LAN server) and hot-swap the active adapter.
   */
  async migrateToAdapter(newAdapter) {
    if (this.locked) throw new Error('vault-locked');
    if (!newAdapter) throw new Error('vault-adapter-required');
    this.touchActivity();
    const wasRunning = Boolean(this._syncLoopActive || this._pollTimer || this._unsubAdapter);
    const prevBaseLoopMs = this._baseLoopMs;
    this.stopSyncLoop();
    await newAdapter.writeMeta(this.meta);
    const snap = this.exportPlainState();
    const sealedSnap = await this.crypto.sealSnapshot(this.vmk, this.meta.vaultId, snap);
    await newAdapter.writeLatestSnapshot(sealedSnap);
    this.adapter = newAdapter;
    this._remoteLastManifestSig = null;
    this._remoteLastCheckAt = 0;
    if (wasRunning) this.startSyncLoop(prevBaseLoopMs);
    this.setStatus('synced');
    return { ok: true, kind: newAdapter.kind, label: newAdapter.label };
  }

  async changePassphrase(currentSecret, newPassphrase, iterations) {
    if (this.locked) throw new Error('vault-locked');
    const updated = await this.crypto.changeVaultPassphrase(this.meta, currentSecret, newPassphrase, iterations);
    this.meta = updated;
    await this.adapter.writeMeta(updated);
    return true;
  }

  async setPasswordProtection({ enabled, currentSecret = '', newPassphrase = '', iterations, rotateRecovery = false } = {}) {
    if (this.locked) throw new Error('vault-locked');
    let updated = await this.crypto.setVaultAccessMode(this.meta, {
      currentSecret,
      accessMode: enabled ? 'passphrase' : 'direct',
      newPassphrase,
      ...(Number.isInteger(iterations) ? { iterations } : {}),
    });
    let recoveryKey = '';
    if (enabled && rotateRecovery) {
      const rotated = await this.crypto.rotateVaultRecoveryKey(updated, newPassphrase, iterations);
      updated = rotated.meta;
      recoveryKey = rotated.recoveryKey;
    }
    this.meta = updated;
    await this.adapter.writeMeta(updated);
    return { accessMode: updated.accessMode, ...(recoveryKey ? { recoveryKey } : {}) };
  }

  async configureRemoteSync({ enabled, email = '', syncToken = '' } = {}) {
    if (this.locked) throw new Error('vault-locked');
    if (!enabled) {
      const next = clone(this.meta);
      delete next.remoteSync;
      this.meta = next;
      await this.adapter.writeMeta(this.meta);
      return { enabled: false };
    }
    if (this.meta?.accessMode !== 'passphrase') {
      throw new Error('vault-remote-requires-password');
    }
    const cleanEmail = this.crypto.normalizeRemoteEmail(email);
    const sealedToken = await this.crypto.sealRemoteSyncToken(this.vmk, this.meta.vaultId, syncToken);
    this.meta = {
      ...this.meta,
      remoteSync: {
        enabled: true,
        email: cleanEmail,
        sealedToken,
        updatedAt: Date.now(),
      },
    };
    await this.adapter.writeMeta(this.meta);
    return { enabled: true, email: cleanEmail };
  }

  async getRemoteSyncToken() {
    if (this.locked || !this.meta?.remoteSync?.enabled || !this.meta?.remoteSync?.sealedToken) {
      return '';
    }
    try {
      return await this.crypto.unsealRemoteSyncToken(this.vmk, this.meta.vaultId, this.meta.remoteSync.sealedToken);
    } catch {
      return '';
    }
  }

  async configureKiosk({ enabled, mode, lanUrl = '', offlineOnly, rotateToken = false }) {
    if (this.locked) throw new Error('vault-locked');
    const safeMode = ['lan', 'folder', 'qr'].includes(mode) ? mode : 'qr';
    let pairingToken = null;
    let pairingTokenHash = this.meta.kiosk?.pairingTokenHash ?? null;
    if (safeMode === 'lan' && (rotateToken || !pairingTokenHash)) {
      pairingToken = randomHex(24);
      pairingTokenHash = await this.crypto.sha256Hex(pairingToken);
    }
    const kiosk = {
      enabled: Boolean(enabled),
      mode: safeMode,
      lanUrl: String(lanUrl ?? '').trim().replace(/\/+$/, ''),
      offlineOnly: typeof offlineOnly === 'boolean' ? offlineOnly : Boolean(this.kiosk?.offlineOnly),
      pairingTokenHash,
      updatedAt: Date.now(),
    };
    this.kiosk = kiosk;
    const diskMeta = await this.adapter.readMeta?.().catch(() => null);
    const baseMeta = diskMeta && diskMeta.vaultId === this.meta.vaultId ? diskMeta : this.meta;
    this.meta = { ...baseMeta, kiosk, updatedAt: new Date().toISOString() };
    await this.adapter.writeMeta(this.meta);
    await this.appendEvent('kiosk.set', null, { kiosk });
    return { kiosk, pairingToken };
  }

  buildKioskPairingUrl({ origin, mode, lanUrl = '', pairingToken = '' }) {
    const targetOrigin = (mode === 'lan' && lanUrl ? lanUrl : origin).replace(/\/+$/, '');
    const pub = this.crypto.encodePublicKeyCompact(this.meta.inboxIdentity.publicJwk);
    const params = new URLSearchParams();
    params.set('mode', mode);
    params.set('v', this.meta.vaultId);
    params.set('pk', pub);
    params.set('pn', this.meta.pharmacy.name);
    if (mode === 'lan' && pairingToken) params.set('kt', pairingToken);
    return `${targetOrigin}/formulaire?kiosk=1#${params.toString()}`;
  }

  buildWaitingRoomUrl({ origin, compact = false }) {
    const base = String(origin ?? '').replace(/\/+$/, '');
    const pub = this.crypto.encodePublicKeyCompact(this.meta.inboxIdentity.publicJwk);
    const params = new URLSearchParams();
    params.set('mode', 'qr');
    params.set('patient', '1');
    params.set('v', this.meta.vaultId);
    params.set('pk', pub);
    const rawName = String(this.meta.pharmacy.name ?? '').trim();
    const pn = compact ? (rawName.slice(0, 24).trim() || 'Pharmacie') : rawName;
    params.set('pn', pn);
    if (!this.isOnlineRelayAllowed()) params.set('offline', '1');
    return `${base}/formulaire#${params.toString()}`;
  }

  caseFollowUps(caseId) {
    return [...this.followUps.values()].filter((f) => f.caseId === caseId);
  }

  buildCaseBundle(c) {
    const now = Date.now();
    const followUps = this.caseFollowUps(c.id);
    const activeFollowUps = followUps.filter((f) => f.status !== 'cancelled').length;
    const workflowSteps = computeAutoWorkflowSteps(c, activeFollowUps);
    const clinical = isObj(c.clinical) ? c.clinical : {};
    const m = this.metricsMod;
    const metrics = m ? m.computeDashboardMetrics({ form: c.form, clinical, now: new Date(now) }) : null;
    const aiBrief = m ? m.buildZeroPiiAiBrief({
      caseCode: c.caseCode, patientLinkId: c.patientLinkId, form: c.form, clinical, metrics, followUps,
    }) : null;
    const aiBriefText = m && aiBrief ? m.formatZeroPiiAiBriefText(aiBrief) : '';
    const dkgJsonLd = m ? m.projectDashboardCaseJsonLd({
      caseCode: c.caseCode, patientLinkId: c.patientLinkId, pharmacyId: this.meta.vaultId,
      form: c.form, status: c.status, approach: c.approach, urgency: c.urgency,
      workflowSteps, clinical, metrics, followUps,
      createdAt: new Date(c.createdAt ?? now).toISOString(),
      updatedAt: new Date(c.updatedAt ?? now).toISOString(),
    }) : null;
    const localCopy = m ? m.buildLocalPharmacyCopy({
      caseCode: c.caseCode, form: c.form, clinical, metrics, notes: c.notes ?? [], followUps,
    }) : '';
    const history = [...this.cases.values()]
      .filter((other) => other.id !== c.id && c.patientLinkId && other.patientLinkId === c.patientLinkId)
      .sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt))
      .map((other) => ({
        id: other.id,
        caseCode: other.caseCode,
        createdAt: other.createdAt,
        updatedAt: other.updatedAt,
        reason: other.form?.answers?.reason ?? null,
      }));
    return { followUps, workflowSteps, metrics, aiBrief, aiBriefText, dkgJsonLd, localCopy, history };
  }

  currentActorMeta() {
    if (!this.activeActor) return null;
    return {
      id: this.activeActor.id,
      name: this.activeActor.name,
      role: this.activeActor.role,
      initials: this.activeActor.initials,
      licenseNumber: this.activeActor.licenseNumber,
    };
  }

  hasExplicitAdmin() {
    return this.staffRoster.some((m) => m.active !== false && (m.isAdmin === true || m.role === 'admin'));
  }

  isMemberAdmin(member) {
    if (!member || member.active === false) return false;
    if (member.isAdmin === true || member.role === 'admin') return true;
    // Legacy vault migration safety: if no member has isAdmin yet, treat the earliest active member as admin.
    if (!this.hasExplicitAdmin()) {
      const active = this.staffRoster
        .filter((m) => m.active !== false)
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      return active[0]?.id === member.id;
    }
    return false;
  }

  isCurrentActorAdmin() {
    const activeMembers = this.staffRoster.filter((m) => m.active !== false);
    if (!activeMembers.length) return true;
    if (!this.activeActor?.id) return false;
    const matched = activeMembers.find((m) => m.id === this.activeActor.id);
    return this.isMemberAdmin(matched);
  }

  listStaffMembers({ includeInactive = false } = {}) {
    return this.staffRoster
      .filter((member) => includeInactive || member.active !== false)
      .map((member) => ({
        ...toPublicStaffMember(member),
        isAdmin: this.isMemberAdmin(member),
      }));
  }

  requiresStaffSelection() {
    return this.staffRoster.some((member) => member.active !== false) && !this.activeActor;
  }

  async upsertStaffMember({
    id = '',
    name,
    role = 'pharmacist',
    initials = '',
    licenseNumber = '',
    pin = null,
    clearPin = false,
    isAdmin = undefined,
    active = true,
  } = {}) {
    if (this.locked) throw new Error('vault-locked');
    const cleanName = cleanStr(name, 120);
    if (!cleanName) throw new Error('staff-name-required');
    const targetId = cleanStr(id, 48) || randomHex(8);
    const existing = this.staffRoster.find((item) => item.id === targetId) ?? null;
    const activeMembers = this.staffRoster.filter((item) => item.active !== false);
    const activeAdmins = activeMembers.filter((item) => this.isMemberAdmin(item));
    const now = Date.now();

    let resolvedIsAdmin;
    if (role === 'admin' || (!existing && (activeMembers.length === 0 || activeAdmins.length === 0))) {
      // First user created in a pharmacy (or when no admin exists yet) automatically gets Admin privileges.
      resolvedIsAdmin = true;
    } else if (typeof isAdmin === 'boolean') {
      resolvedIsAdmin = isAdmin;
    } else if (existing) {
      resolvedIsAdmin = this.isMemberAdmin(existing);
    } else {
      resolvedIsAdmin = false;
    }

    // Never allow demoting or deactivating the last active admin of the pharmacy.
    if (existing && this.isMemberAdmin(existing) && (!resolvedIsAdmin || active === false)) {
      const otherAdmins = activeAdmins.filter((item) => item.id !== existing.id);
      if (otherAdmins.length === 0) throw new Error('staff-last-admin');
    }

    let pinFields = existing && !clearPin
      ? {
          pinHash: existing.pinHash || '',
          pinSalt: existing.pinSalt || '',
          pinIterations: existing.pinIterations || 0,
        }
      : { pinHash: '', pinSalt: '', pinIterations: 0 };

    if (pin !== null && pin !== undefined && String(pin).trim() !== '') {
      const cleanPin = String(pin).trim();
      if (cleanPin.length < 4) throw new Error('staff-pin-too-short');
      pinFields = await hashStaffPin(cleanPin);
    }

    const member = normalizeStaffMember({
      id: targetId,
      name: cleanName,
      role,
      initials,
      licenseNumber,
      ...pinFields,
      isAdmin: resolvedIsAdmin,
      active,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    if (!member) throw new Error('staff-invalid');
    await this.appendEvent('staff.upsert', member.id, { member });
    if (this.activeActor?.id === member.id) {
      this.activeActor = {
        ...this.activeActor,
        name: member.name,
        role: member.role,
        initials: member.initials,
        licenseNumber: member.licenseNumber,
        isAdmin: this.isMemberAdmin(member),
      };
    }
    return {
      ...toPublicStaffMember(member),
      isAdmin: this.isMemberAdmin(member),
    };
  }

  async deactivateStaffMember(id) {
    if (this.locked) throw new Error('vault-locked');
    const targetId = cleanStr(id, 48);
    const existing = this.staffRoster.find((item) => item.id === targetId);
    if (!existing) throw new Error('staff-not-found');
    const activeAdmins = this.staffRoster.filter((item) => item.active !== false && this.isMemberAdmin(item));
    if (this.isMemberAdmin(existing) && activeAdmins.filter((item) => item.id !== existing.id).length === 0) {
      throw new Error('staff-last-admin');
    }
    await this.appendEvent('staff.deactivate', targetId, { id: targetId });
    if (this.activeActor?.id === targetId) {
      this.activeActor = null;
    }
    return true;
  }

  async selectStaffMember(id, { pin = '' } = {}) {
    if (this.locked) throw new Error('vault-locked');
    const targetId = cleanStr(id, 48);
    const member = this.staffRoster.find((item) => item.id === targetId && item.active !== false);
    if (!member) throw new Error('staff-not-found');
    if (member.pinHash && member.pinSalt) {
      const candidate = String(pin ?? '').trim();
      if (!candidate) throw new Error('staff-pin-invalid');
      const { pinHash } = await hashStaffPin(candidate, member.pinSalt, member.pinIterations || STAFF_PIN_ITERATIONS);
      if (!timingSafeEqualStr(pinHash, member.pinHash)) {
        throw new Error('staff-pin-invalid');
      }
    }
    this.activeActor = {
      id: member.id,
      name: member.name,
      role: member.role,
      initials: member.initials,
      licenseNumber: member.licenseNumber,
      isAdmin: this.isMemberAdmin(member),
      selectedAt: Date.now(),
    };
    await this.appendEvent('audit.access', member.id, {
      action: 'staff.select',
      detail: member.name,
    });
    return this.currentActorMeta();
  }

  clearActiveStaff() {
    this.activeActor = null;
  }

  async recordAccess(action, entityId = null, detail = '') {
    if (this.locked) throw new Error('vault-locked');
    const cleanAction = cleanStr(action, 60) || 'access';
    const cleanDetail = cleanStr(detail, 160);
    await this.appendEvent('audit.access', entityId ? cleanStr(entityId, 80) : null, {
      action: cleanAction,
      detail: cleanDetail,
    });
    return true;
  }

  async recordCommunication({
    caseId = null,
    caseCode = null,
    channel,
    recipient,
    legalBasis = '',
    purpose = '',
    technicallyMinimized = undefined,
    payloadMinimization = '',
    depersonalized = undefined,
    notes = '',
  } = {}) {
    if (this.locked) throw new Error('vault-locked');
    const actor = this.currentActorMeta();
    const resolvedMinimized = typeof technicallyMinimized === 'boolean'
      ? technicallyMinimized
      : (typeof depersonalized === 'boolean' ? depersonalized : false);
    const entry = normalizeCommunicationEntry({
      id: randomHex(8),
      ts: Date.now(),
      caseId,
      caseCode,
      channel,
      recipient,
      legalBasis,
      purpose,
      technicallyMinimized: resolvedMinimized,
      payloadMinimization,
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? null,
      actorRole: actor?.role ?? null,
      actorLicense: actor?.licenseNumber ?? null,
      deviceId: this.deviceId,
      notes,
    });
    if (!entry) throw new Error('communication-invalid');
    await this.appendEvent('comm.log', entry.caseId, { entry });
    return clone(entry);
  }

  exportAuditLogJson() {
    return JSON.stringify(this.auditLog.map(normalizeAuditEntry), null, 2);
  }

  exportAuditLogCsv() {
    const headers = [
      'ts_iso',
      'ts_ms',
      'type',
      'action',
      'entity_id',
      'actor_id',
      'actor_name',
      'actor_role',
      'actor_license',
      'device_id',
      'detail',
    ];
    const rows = [headers.map(escapeCsvCell).join(',')];
    for (const raw of this.auditLog) {
      const entry = normalizeAuditEntry(raw);
      const tsIso = entry.ts > 0 ? new Date(entry.ts).toISOString() : '';
      rows.push([
        tsIso,
        entry.ts,
        entry.type,
        entry.action ?? '',
        entry.entityId ?? '',
        entry.actorId ?? '',
        entry.actorName ?? '',
        entry.actorRole ?? '',
        entry.actorLicense ?? '',
        entry.deviceId ?? '',
        entry.detail ?? '',
      ].map(escapeCsvCell).join(','));
    }
    return rows.join('\n');
  }

  getByokConfig() {
    if (this.locked) return normalizeVaultByokConfig(null);
    return normalizeVaultByokConfig(this.settings?.byok);
  }

  async setByokConfig(patch = {}, { regenerateSalt = false } = {}) {
    if (this.locked) throw new Error('vault-locked');
    const prev = this.getByokConfig();
    const merged = {
      ...prev,
      ...(isObj(patch) ? patch : {}),
    };
    const next = normalizeVaultByokConfig(merged);
    if (regenerateSalt || !next.cqlClinicCacheSalt) {
      next.cqlClinicCacheSalt = randomHex(16);
    }
    next.updatedAt = new Date().toISOString();
    await this.appendEvent('byok.set', 'clinic-byok', {
      byok: next,
      detail: `cql=${next.cqlEnabled ? 'on' : 'off'};local=${next.localEnabled ? 'on' : 'off'};sms=${next.smsProvider};emailPref=${next.emailClientPref};prod=${next.productionModeEnabled ? 'on' : 'off'}`,
    });
    return this.getByokConfig();
  }

  async clearByokKeys() {
    if (this.locked) throw new Error('vault-locked');
    const prev = this.getByokConfig();
    const cleared = normalizeVaultByokConfig({
      cqlEnabled: false,
      cqlDpaSigned: false,
      cqlApiKey: '',
      cqlCustomEndpointEnabled: false,
      cqlEndpoint: DEFAULT_BYOK_CQL_ENDPOINT,
      cqlClinicCacheSalt: prev.cqlClinicCacheSalt || randomHex(16),
      localEnabled: false,
      localEndpoint: DEFAULT_BYOK_LOCAL_ENDPOINT,
      localModel: '',
      localApiKey: '',
      smsProvider: 'none',
      smsApiKey: '',
      smsUsername: '',
      smsFromNumber: '',
      smsWebhookUrl: '',
      smsWebhookToken: '',
      telnyxEnabled: false,
      telnyxApiKey: '',
      telnyxFromNumber: '',
      telnyxMessagingProfileId: '',
      telnyxRelayUrl: '',
      emailClientPref: prev.emailClientPref || 'mailto',
      pharmacySenderEmail: prev.pharmacySenderEmail || '',
      emailSignature: prev.emailSignature || '',
      persistSecretsLocally: false,
      productionModeEnabled: false,
      productionModeActivatedAt: '',
      productionLawAck: prev.productionLawAck === true,
      updatedAt: new Date().toISOString(),
    });
    await this.appendEvent('byok.set', 'clinic-byok', {
      byok: cleared,
      detail: 'keys-cleared',
    });
    return this.getByokConfig();
  }

  async exportEncryptedByokConfig(passphrase) {
    if (this.locked) throw new Error('vault-locked');
    const pass = typeof passphrase === 'string' ? passphrase.trim() : '';
    if (pass.length < 8) throw new Error('BYOK_PASSPHRASE_TOO_SHORT');
    const byok = this.getByokConfig();
    const encoder = new TextEncoder();
    const salt = new Uint8Array(16);
    const iv = new Uint8Array(12);
    globalThis.crypto.getRandomValues(salt);
    globalThis.crypto.getRandomValues(iv);
    const baseKey = await globalThis.crypto.subtle.importKey('raw', encoder.encode(pass), 'PBKDF2', false, ['deriveKey']);
    const key = await globalThis.crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    );
    const plaintext = encoder.encode(JSON.stringify({ byok }));
    const cipher = new Uint8Array(await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(BYOK_BUNDLE_SCHEMA) },
      key,
      plaintext,
    ));
    await this.appendEvent('byok.export', 'clinic-byok', { detail: 'encrypted-bundle-exported' });
    return {
      schema: BYOK_BUNDLE_SCHEMA,
      exportedAt: new Date().toISOString(),
      alg: 'AES-256-GCM',
      kdf: 'PBKDF2-SHA-256',
      iterations: 600_000,
      salt: byokBytesToBase64(salt),
      iv: byokBytesToBase64(iv),
      ct: byokBytesToBase64(cipher),
    };
  }

  async importEncryptedByokConfig(bundleOrJson, passphrase) {
    if (this.locked) throw new Error('vault-locked');
    const pass = typeof passphrase === 'string' ? passphrase.trim() : '';
    if (!pass) throw new Error('BYOK_PASSPHRASE_REQUIRED');
    let bundle = bundleOrJson;
    if (typeof bundle === 'string') {
      try { bundle = JSON.parse(bundle); } catch { throw new Error('BYOK_BUNDLE_INVALID'); }
    }
    const iterations = Number(bundle?.iterations);
    if (!isObj(bundle)
      || bundle.schema !== BYOK_BUNDLE_SCHEMA
      || bundle.alg !== 'AES-256-GCM'
      || bundle.kdf !== 'PBKDF2-SHA-256'
      || !Number.isFinite(iterations) || iterations < 100_000 || iterations > 2_000_000
      || typeof bundle.salt !== 'string' || typeof bundle.iv !== 'string' || typeof bundle.ct !== 'string') {
      throw new Error('BYOK_BUNDLE_INVALID');
    }
    const encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const baseKey = await globalThis.crypto.subtle.importKey('raw', encoder.encode(pass), 'PBKDF2', false, ['deriveKey']);
    const key = await globalThis.crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: byokBase64ToBytes(bundle.salt), iterations, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    let plain;
    try {
      plain = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: byokBase64ToBytes(bundle.iv), additionalData: encoder.encode(BYOK_BUNDLE_SCHEMA) },
        key,
        byokBase64ToBytes(bundle.ct),
      );
    } catch {
      throw new Error('BYOK_DECRYPT_FAILED');
    }
    let parsed;
    try { parsed = JSON.parse(decoder.decode(plain)); } catch { throw new Error('BYOK_DECRYPT_FAILED'); }
    if (!isObj(parsed) || !isObj(parsed.byok)) throw new Error('BYOK_BUNDLE_INVALID');
    const saved = await this.setByokConfig(parsed.byok);
    await this.appendEvent('byok.import', 'clinic-byok', { detail: 'encrypted-bundle-imported' });
    return saved;
  }

  getArt77Mandate() {
    const record = this.settings?.art77Mandate ? clone(this.settings.art77Mandate) : null;
    const acceptedCurrent = Boolean(
      record
      && record.status === 'accepted'
      && record.version === ART77_MANDATE_VERSION
      && record.sha256 === ART77_MANDATE_SHA256,
    );
    return {
      currentVersion: ART77_MANDATE_VERSION,
      currentSha256: ART77_MANDATE_SHA256,
      termsVersion: TERMS_VERSION,
      counterSigner: PHARMASOINS_COUNTERSIGNER,
      record,
      acceptedCurrent,
      counterSignedByServer: Boolean(acceptedCurrent && record?.counterSignature?.receiptId),
    };
  }

  hasComplianceConsent(scope = 'any') {
    const state = this.getArt77Mandate();
    if (!state.acceptedCurrent || !state.record) return false;
    if (!scope || scope === 'any') return true;
    return Boolean(state.record.scopes?.[scope]);
  }

  isLivePatientMode() {
    const localKind = this.adapter?.kind === 'hybrid'
      ? this.adapter?.localAdapter?.kind
      : this.adapter?.kind;
    if (localKind === 'browser') return false;
    return Boolean(this.settings?.byok?.productionModeEnabled);
  }

  isOnlineRelayAllowed() {
    if (this.kiosk?.offlineOnly) return false;
    if (!this.isLivePatientMode()) return true;
    return this.hasComplianceConsent('zeroKnowledgeRelay');
  }

  buildComplianceAttestationPayload() {
    const state = this.getArt77Mandate();
    if (!state.acceptedCurrent || !state.record) return null;
    const r = state.record;
    return {
      vaultId: this.meta?.vaultId ?? '',
      version: r.version,
      sha256: r.sha256,
      termsVersion: r.termsVersion || TERMS_VERSION,
      accepted: true,
      declaredAuthority: r.declaredAuthority !== false,
      pharmacyName: r.pharmacyName || this.profile?.name || this.meta?.pharmacy?.name || '',
      rprpName: r.rprpName,
      rprpTitle: r.rprpTitle || 'Pharmacien propriétaire / RPRP',
      rprpEmail: r.rprpEmail || '',
      neq: r.neq || '',
      scopes: clone(r.scopes),
      acceptedAt: r.acceptedAt || new Date().toISOString(),
    };
  }

  async acceptArt77Mandate({
    pharmacyName = '',
    rprpName,
    rprpTitle = '',
    rprpEmail = '',
    neq = '',
    scopes,
    counterSignature = null,
  } = {}) {
    if (this.locked) throw new Error('vault-locked');
    const cleanRprp = cleanStr(rprpName, 160);
    if (!cleanRprp) throw new Error('mandate-rprp-required');
    const cleanEmail = cleanStr(rprpEmail, 254);
    if (cleanEmail && !EMAIL_BASIC.test(cleanEmail)) throw new Error('mandate-email-invalid');
    const rawNeq = cleanStr(neq, 20).replace(/\s+/g, '');
    if (rawNeq && !/^\d{10}$/.test(rawNeq)) throw new Error('mandate-neq-invalid');
    const cleanScopes = isObj(scopes)
      ? {
          hostedAi: Boolean(scopes.hostedAi),
          smsLink: Boolean(scopes.smsLink),
          zeroKnowledgeRelay: Boolean(scopes.zeroKnowledgeRelay),
        }
      : { hostedAi: true, smsLink: false, zeroKnowledgeRelay: false };
    if (!cleanScopes.hostedAi && !cleanScopes.smsLink && !cleanScopes.zeroKnowledgeRelay) {
      throw new Error('mandate-scope-required');
    }
    const actor = this.currentActorMeta();
    const mandate = normalizeArt77Mandate({
      version: ART77_MANDATE_VERSION,
      sha256: ART77_MANDATE_SHA256,
      termsVersion: TERMS_VERSION,
      status: 'accepted',
      pharmacyName: cleanStr(pharmacyName, 160) || this.profile?.name || this.meta?.pharmacy?.name || '',
      rprpName: cleanRprp,
      rprpTitle: cleanStr(rprpTitle, 120) || 'Pharmacien propriétaire / RPRP',
      rprpEmail: cleanEmail,
      neq: rawNeq,
      scopes: cleanScopes,
      declaredAuthority: true,
      acceptedAt: new Date().toISOString(),
      revokedAt: null,
      revokeReason: '',
      counterSignature: normalizeCounterSignature(counterSignature),
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? null,
      actorRole: actor?.role ?? null,
      actorLicense: actor?.licenseNumber ?? null,
      deviceId: this.deviceId,
    });
    await this.appendEvent('mandate.art77', mandate.version, { mandate });
    if (this.isOnlineRelayAllowed() && this._syncLoopActive) {
      this.connectInboxSocketIfAvailable();
    } else if (!this.isOnlineRelayAllowed()) {
      this._closeInboxSocket();
      if (this.publicInboxClient) this.publicInboxClient.session = null;
    }
    return this.getArt77Mandate();
  }

  async attachArt77CounterSignature(receipt) {
    if (this.locked) return this.getArt77Mandate();
    const normalized = normalizeCounterSignature(receipt);
    if (!normalized?.receiptId) return this.getArt77Mandate();
    const prev = this.settings?.art77Mandate;
    if (!prev || prev.status !== 'accepted' || prev.version !== ART77_MANDATE_VERSION) {
      return this.getArt77Mandate();
    }
    if (prev.counterSignature?.receiptId === normalized.receiptId) {
      return this.getArt77Mandate();
    }
    const mandate = normalizeArt77Mandate({
      ...prev,
      counterSignature: normalized,
    });
    await this.appendEvent('mandate.art77', mandate.version, { mandate });
    return this.getArt77Mandate();
  }

  async revokeArt77Mandate({ reason = '' } = {}) {
    if (this.locked) throw new Error('vault-locked');
    const prev = this.settings?.art77Mandate;
    if (!prev) throw new Error('mandate-not-found');
    const actor = this.currentActorMeta();
    const mandate = normalizeArt77Mandate({
      ...prev,
      status: 'revoked',
      revokedAt: new Date().toISOString(),
      revokeReason: cleanStr(reason, 240) || 'Retrait manuel par la pharmacie',
      actorId: actor?.id ?? prev.actorId ?? null,
      actorName: actor?.name ?? prev.actorName ?? null,
      actorRole: actor?.role ?? prev.actorRole ?? null,
      actorLicense: actor?.licenseNumber ?? prev.actorLicense ?? null,
      deviceId: this.deviceId,
    });
    await this.appendEvent('mandate.art77', mandate.version, { mandate });
    this._closeInboxSocket();
    if (this.publicInboxClient) this.publicInboxClient.session = null;
    return this.getArt77Mandate();
  }

  exportArt77MandateJson() {
    const state = this.getArt77Mandate();
    return JSON.stringify({
      document: 'Entente bilatérale de conformité et de gouvernance (Loi 25 / LRSSS art. 77 / LCCJTI)',
      contractUrl: 'https://pharmasoins.ca/contrat-art77',
      termsUrl: 'https://pharmasoins.ca/conditions',
      currentVersion: state.currentVersion,
      currentSha256: state.currentSha256,
      termsVersion: state.termsVersion,
      acceptedCurrent: state.acceptedCurrent,
      counterSignedByServer: state.counterSignedByServer,
      counterSigner: PHARMASOINS_COUNTERSIGNER,
      pharmacy: {
        id: this.meta?.vaultId ?? null,
        name: this.profile?.name || this.meta?.pharmacy?.name || '',
        address: this.profile?.address || '',
        phone: this.profile?.phone || '',
        email: this.profile?.email || '',
      },
      record: state.record,
      exportedAt: new Date().toISOString(),
    }, null, 2);
  }

  exportCommunicationsRegisterJson() {
    return JSON.stringify(this.communicationsLog.map(normalizeCommunicationEntry).filter(Boolean), null, 2);
  }

  exportCommunicationsRegisterCsv() {
    const headers = [
      'ts_iso',
      'ts_ms',
      'id',
      'case_id',
      'case_code',
      'channel',
      'recipient',
      'legal_basis',
      'purpose',
      'payload_minimization',
      'actor_id',
      'actor_name',
      'actor_role',
      'actor_license',
      'device_id',
      'notes',
    ];
    const rows = [headers.map(escapeCsvCell).join(',')];
    for (const raw of this.communicationsLog) {
      const entry = normalizeCommunicationEntry(raw);
      if (!entry) continue;
      const tsIso = entry.ts > 0 ? new Date(entry.ts).toISOString() : '';
      rows.push([
        tsIso,
        entry.ts,
        entry.id,
        entry.caseId ?? '',
        entry.caseCode ?? '',
        entry.channel,
        entry.recipient,
        entry.legalBasis,
        entry.purpose,
        entry.payloadMinimization,
        entry.actorId ?? '',
        entry.actorName ?? '',
        entry.actorRole ?? '',
        entry.actorLicense ?? '',
        entry.deviceId ?? '',
        entry.notes,
      ].map(escapeCsvCell).join(','));
    }
    return rows.join('\n');
  }

  getComplianceChecklist() {
    const cur = normalizeComplianceChecklist(this.settings?.complianceChecklist);
    const items = [cur.efvpCompleted, cur.pstRegisterReady, cur.staffTrained, cur.backupTested];
    return {
      ...cur,
      completedCount: items.filter(Boolean).length,
      totalCount: items.length,
    };
  }

  async updateComplianceChecklist(patch = {}) {
    if (this.locked) throw new Error('vault-locked');
    const prev = normalizeComplianceChecklist(this.settings?.complianceChecklist);
    const checklist = normalizeComplianceChecklist({
      ...prev,
      ...(Object.hasOwn(patch, 'efvpCompleted') ? { efvpCompleted: Boolean(patch.efvpCompleted) } : {}),
      ...(Object.hasOwn(patch, 'pstRegisterReady') ? { pstRegisterReady: Boolean(patch.pstRegisterReady) } : {}),
      ...(Object.hasOwn(patch, 'staffTrained') ? { staffTrained: Boolean(patch.staffTrained) } : {}),
      ...(Object.hasOwn(patch, 'backupTested') ? { backupTested: Boolean(patch.backupTested) } : {}),
      ...(Object.hasOwn(patch, 'notes') ? { notes: patch.notes } : {}),
      updatedAt: new Date().toISOString(),
    });
    await this.appendEvent('compliance.checklist', 'adoption', { checklist });
    return this.getComplianceChecklist();
  }

  listRightsRequests() {
    return this.rightsRequests
      .map(normalizeRightsRequest)
      .filter(Boolean)
      .sort((a, b) => {
        if (a.status === 'open' && b.status !== 'open') return -1;
        if (a.status !== 'open' && b.status === 'open') return 1;
        if (a.status === 'open') return String(a.dueAt).localeCompare(String(b.dueAt)) || (a.createdAt - b.createdAt);
        return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
      })
      .map(clone);
  }

  async recordRightsRequest({
    patientLabel,
    patientKey = '',
    type = 'access',
    requestedAt = '',
    identityVerified = false,
    notes = '',
  } = {}) {
    if (this.locked) throw new Error('vault-locked');
    const cleanLabel = cleanStr(patientLabel, 160);
    if (!cleanLabel) throw new Error('rights-patient-required');
    if (!RIGHTS_REQUEST_TYPES.has(type)) throw new Error('rights-type-invalid');
    const reqDate = cleanStr(requestedAt, 16) || new Date().toISOString().slice(0, 10);
    if (!isValidCalendarDate(reqDate)) throw new Error('rights-date-invalid');
    const now = Date.now();
    const actor = this.currentActorMeta();
    const request = normalizeRightsRequest({
      id: `REQ-${randomHex(6).toUpperCase()}`,
      patientLabel: cleanLabel,
      patientKey: cleanStr(patientKey, 120),
      type,
      status: 'open',
      requestedAt: reqDate,
      dueAt: addDaysIso(reqDate, 30),
      identityVerified: Boolean(identityVerified),
      notes: cleanStr(notes, 1000),
      createdAt: now,
      updatedAt: now,
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? null,
      actorRole: actor?.role ?? null,
      actorLicense: actor?.licenseNumber ?? null,
      deviceId: this.deviceId,
    });
    await this.appendEvent('rights.upsert', request.id, {
      request,
      detail: `type=${request.type};due=${request.dueAt}`,
    });
    return clone(request);
  }

  async updateRightsRequestStatus(id, { status, resolutionNote = '', identityVerified } = {}) {
    if (this.locked) throw new Error('vault-locked');
    const existing = this.rightsRequests.find((item) => item.id === id);
    if (!existing) throw new Error('rights-not-found');
    if (!RIGHTS_REQUEST_STATUSES.has(status)) throw new Error('rights-status-invalid');
    const now = Date.now();
    const actor = this.currentActorMeta();
    const request = normalizeRightsRequest({
      ...existing,
      status,
      identityVerified: typeof identityVerified === 'boolean' ? identityVerified : existing.identityVerified,
      resolutionNote: status === 'open' ? '' : cleanStr(resolutionNote, 1000),
      resolvedAt: status === 'open' ? null : new Date(now).toISOString(),
      updatedAt: now,
      actorId: actor?.id ?? existing.actorId ?? null,
      actorName: actor?.name ?? existing.actorName ?? null,
      actorRole: actor?.role ?? existing.actorRole ?? null,
      actorLicense: actor?.licenseNumber ?? existing.actorLicense ?? null,
      deviceId: this.deviceId,
    });
    await this.appendEvent('rights.upsert', request.id, {
      request,
      detail: `status=${request.status}`,
    });
    return clone(request);
  }

  exportRightsRequestsJson() {
    return JSON.stringify(this.listRightsRequests(), null, 2);
  }

  exportRightsRequestsCsv() {
    const headers = [
      'id',
      'requested_at',
      'due_at',
      'type',
      'status',
      'patient_label',
      'identity_verified',
      'resolved_at',
      'resolution_note',
      'notes',
      'actor_name',
      'actor_role',
      'device_id',
    ];
    const rows = [headers.map(escapeCsvCell).join(',')];
    for (const req of this.listRightsRequests()) {
      rows.push([
        req.id,
        req.requestedAt,
        req.dueAt,
        req.type,
        req.status,
        req.patientLabel,
        req.identityVerified ? 'yes' : 'no',
        req.resolvedAt ?? '',
        req.resolutionNote,
        req.notes,
        req.actorName ?? '',
        req.actorRole ?? '',
        req.deviceId ?? '',
      ].map(escapeCsvCell).join(','));
    }
    return rows.join('\n');
  }

  _matchPatientRecords(criteria = {}) {
    const explicitIds = new Set(
      (Array.isArray(criteria.caseIds) ? criteria.caseIds : [])
        .map((id) => cleanStr(id, 80))
        .filter(Boolean),
    );
    const wantedLinkId = cleanStr(criteria.patientLinkId, 64);
    const wantedRamq = normRamqValue(criteria.ramq);
    const wantedPhone = normPhoneDigits(criteria.phone);
    const wantedName = normPersonName(criteria.name);
    if (!explicitIds.size && !wantedLinkId && wantedRamq.length < 8 && wantedPhone.length < 7 && !wantedName) {
      throw new Error('patient-criteria-required');
    }

    const identityMatch = ({ linkId = '', ramq = '', phone = '', fullName = '' }) => {
      if (wantedLinkId && linkId && linkId === wantedLinkId) return true;
      const itemRamq = normRamqValue(ramq);
      if (wantedRamq.length >= 8 && itemRamq && itemRamq === wantedRamq) return true;
      const itemPhone = normPhoneDigits(phone);
      const itemName = normPersonName(fullName);
      if (wantedPhone.length >= 7 && itemPhone && itemPhone === wantedPhone) {
        return !wantedName || !itemName || itemName === wantedName;
      }
      return Boolean(wantedName && !wantedPhone && wantedRamq.length < 8 && itemName && itemName === wantedName);
    };

    const cases = [];
    const matchedCaseIds = new Set();
    for (const c of this.cases.values()) {
      const idLayer = c.form?.identity ?? {};
      const fullName = [idLayer.firstName, idLayer.lastName].filter(Boolean).join(' ') || c.patientName || '';
      const matched = explicitIds.has(c.id) || identityMatch({
        linkId: c.patientLinkId || '',
        ramq: idLayer.ramq || '',
        phone: idLayer.phone || c.phone || '',
        fullName,
      });
      if (matched) {
        cases.push(clone(c));
        matchedCaseIds.add(c.id);
      }
    }
    cases.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));

    const followUps = [];
    for (const f of this.followUps.values()) {
      const fullName = [f.patientFirstName, f.patientLastName].filter(Boolean).join(' ');
      const matched = (f.caseId && matchedCaseIds.has(f.caseId)) || identityMatch({
        ramq: f.patientRamq || '',
        phone: f.patientPhone || '',
        fullName,
      });
      if (matched) followUps.push(clone(f));
    }
    followUps.sort((a, b) => String(a.dueOn ?? '').localeCompare(String(b.dueOn ?? '')));

    const vaccFilter = (record) => identityMatch({
      ramq: record?.ramq || '',
      phone: record?.phone || '',
      fullName: record?.name || '',
    });
    const vaccinationAppointments = Object.values(this.vaccination?.appointments ?? {})
      .filter((item) => item && vaccFilter(item))
      .map(clone);
    const vaccinationInterests = Object.values(this.vaccination?.interests ?? {})
      .filter((item) => item && vaccFilter(item))
      .map(clone);
    const communications = this.communicationsLog
      .map(normalizeCommunicationEntry)
      .filter((entry) => entry && entry.caseId && matchedCaseIds.has(entry.caseId))
      .map(clone);

    return { cases, followUps, vaccinationAppointments, vaccinationInterests, communications };
  }

  buildPatientAccessBundle(criteria = {}) {
    if (this.locked) throw new Error('vault-locked');
    const matched = this._matchPatientRecords(criteria);
    const primary = matched.cases[0] ?? null;
    const primaryId = primary?.form?.identity ?? {};
    const firstVacc = matched.vaccinationAppointments[0] ?? matched.vaccinationInterests[0] ?? null;
    const firstFu = matched.followUps[0] ?? null;
    const resolvedName = cleanStr(criteria.name, 160)
      || cleanStr([primaryId.firstName, primaryId.lastName].filter(Boolean).join(' '), 160)
      || cleanStr(firstVacc?.name, 160)
      || cleanStr([firstFu?.patientFirstName, firstFu?.patientLastName].filter(Boolean).join(' '), 160);
    const resolvedPhone = cleanStr(criteria.phone, 40)
      || cleanStr(primaryId.phone || primary?.phone, 40)
      || cleanStr(firstVacc?.phone || firstFu?.patientPhone, 40);
    const resolvedRamq = normRamqValue(criteria.ramq || primaryId.ramq || firstVacc?.ramq || firstFu?.patientRamq);
    const resolvedLinkId = cleanStr(criteria.patientLinkId || primary?.patientLinkId, 64);

    return {
      schema: PATIENT_PORTABILITY_SCHEMA,
      exportedAt: new Date().toISOString(),
      legalNotice: 'Copie structurée préparée en réponse au droit d’accès / portabilité du patient (art. 27 Loi 25 / art. 17 LRSSS). Usage clinique et remise au patient autorisé.',
      pharmacy: {
        name: this.profile?.name || this.meta?.pharmacy?.name || '',
        address: this.profile?.address || '',
        phone: this.profile?.phone || '',
        fax: this.profile?.fax || '',
        email: this.profile?.email || '',
      },
      patient: {
        name: resolvedName,
        phone: resolvedPhone,
        ramq: resolvedRamq,
        patientLinkId: resolvedLinkId || null,
      },
      counts: {
        cases: matched.cases.length,
        followUps: matched.followUps.length,
        vaccinationAppointments: matched.vaccinationAppointments.length,
        vaccinationInterests: matched.vaccinationInterests.length,
        communications: matched.communications.length,
      },
      cases: matched.cases.map((c) => ({
        id: c.id,
        caseCode: c.caseCode ?? null,
        status: c.status,
        approach: c.approach,
        urgency: c.urgency,
        createdAt: c.createdAt ? new Date(c.createdAt).toISOString() : null,
        updatedAt: c.updatedAt ? new Date(c.updatedAt).toISOString() : null,
        appointmentAt: c.appointmentAt ? new Date(c.appointmentAt).toISOString() : null,
        legalHold: this.isCaseOnLegalHold(c.id),
        form: clone(c.form ?? {}),
        notes: clone(c.notes ?? []),
        clinical: clone(c.clinical ?? {}),
        workflowSteps: clone(c.workflowSteps ?? {}),
      })),
      followUps: matched.followUps,
      vaccination: {
        appointments: matched.vaccinationAppointments,
        interests: matched.vaccinationInterests,
      },
      communications: matched.communications,
    };
  }

  async exportPatientPortabilityJson(criteria = {}, {
    recipient = 'Patient (demande d’accès / portabilité)',
    logAccess = true,
  } = {}) {
    const bundle = this.buildPatientAccessBundle(criteria);
    if (logAccess) {
      const primaryCase = bundle.cases[0] ?? null;
      await this.recordAccess(
        'patient.portability-export',
        primaryCase?.id ?? (bundle.patient.patientLinkId || 'patient-dossier'),
        `cases=${bundle.counts.cases};followUps=${bundle.counts.followUps}`,
      );
      await this.recordCommunication({
        caseId: primaryCase?.id ?? null,
        caseCode: primaryCase?.caseCode ?? null,
        channel: 'patient-portability',
        recipient: cleanStr(recipient, 160) || 'Patient (demande d’accès / portabilité)',
        legalBasis: 'Droit d’accès / portabilité patient (art. 27 Loi 25 / art. 17 LRSSS)',
        purpose: `Exportation structurée JSON (${PATIENT_PORTABILITY_SCHEMA})`,
        technicallyMinimized: false,
        payloadMinimization: 'nominative-full',
      });
    }
    return {
      json: JSON.stringify(bundle, null, 2),
      bundle,
    };
  }

  async recordPatientAccessPrint(criteria = {}, {
    recipient = 'Patient (copie imprimée d’accès)',
  } = {}) {
    const bundle = this.buildPatientAccessBundle(criteria);
    const primaryCase = bundle.cases[0] ?? null;
    await this.recordAccess(
      'patient.access-print',
      primaryCase?.id ?? (bundle.patient.patientLinkId || 'patient-dossier'),
      `cases=${bundle.counts.cases};followUps=${bundle.counts.followUps}`,
    );
    await this.recordCommunication({
      caseId: primaryCase?.id ?? null,
      caseCode: primaryCase?.caseCode ?? null,
      channel: 'patient-access-print',
      recipient: cleanStr(recipient, 160) || 'Patient (copie imprimée d’accès)',
      legalBasis: 'Droit d’accès patient (art. 27 Loi 25 / art. 17 LRSSS)',
      purpose: 'Remise d’une copie imprimée / PDF du dossier patient',
      technicallyMinimized: false,
      payloadMinimization: 'nominative-full',
    });
    return { bundle };
  }

  getRetentionPolicy() {
    return normalizeRetentionSettings(this.settings?.retention);
  }

  async setRetentionPolicy({ closedCaseRetentionDays } = {}) {
    if (this.locked) throw new Error('vault-locked');
    const days = Number(closedCaseRetentionDays);
    if (!Number.isInteger(days) || days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS) {
      throw new Error('retention-days-invalid');
    }
    await this.appendEvent('retention.policy', 'policy', {
      closedCaseRetentionDays: days,
      detail: `days=${days}`,
    });
    return this.getRetentionPolicy();
  }

  isCaseOnLegalHold(caseId) {
    const cid = cleanStr(caseId, 80);
    if (!cid) return false;
    return Boolean(this.settings?.retention?.legalHoldCaseIds?.includes(cid));
  }

  async setCaseLegalHold(caseId, held = true, reason = '') {
    if (this.locked) throw new Error('vault-locked');
    const cid = cleanStr(caseId, 80);
    if (!cid) throw new Error('case-required');
    if (held && !this.cases.has(cid)) throw new Error('request-unavailable');
    const setAt = new Date().toISOString();
    const cleanReason = cleanStr(reason, 240);
    await this.appendEvent('retention.hold', cid, {
      caseId: cid,
      held: Boolean(held),
      reason: cleanReason,
      setAt,
      detail: `held=${Boolean(held)}`,
    });
    return {
      caseId: cid,
      held: Boolean(held),
      reason: cleanReason,
      setAt,
    };
  }

  previewRetentionPurge({ retentionDays, now = Date.now() } = {}) {
    if (this.locked) throw new Error('vault-locked');
    const policy = this.getRetentionPolicy();
    const effectiveDays = retentionDays !== undefined ? Number(retentionDays) : policy.closedCaseRetentionDays;
    if (!Number.isInteger(effectiveDays) || effectiveDays < MIN_RETENTION_DAYS || effectiveDays > MAX_RETENTION_DAYS) {
      throw new Error('retention-days-invalid');
    }
    const cutoffMs = now - effectiveDays * 86_400_000;
    const holdSet = new Set(policy.legalHoldCaseIds);
    const eligibleCases = [];
    let skippedLegalHold = 0;
    let skippedPendingFollowUp = 0;

    for (const c of this.cases.values()) {
      if (!CLOSED_CASE_STATUSES.has(c.status)) continue;
      const activityMs = Number(c.updatedAt ?? c.createdAt ?? 0);
      if (activityMs > cutoffMs) continue;
      if (holdSet.has(c.id)) {
        skippedLegalHold += 1;
        continue;
      }
      const linked = this.caseFollowUps(c.id);
      if (linked.some((f) => f.status === 'pending')) {
        skippedPendingFollowUp += 1;
        continue;
      }
      eligibleCases.push({
        id: c.id,
        caseCode: c.caseCode ?? null,
        status: c.status,
        updatedAt: activityMs,
        linkedFollowUpCount: linked.length,
      });
    }
    eligibleCases.sort((a, b) => a.updatedAt - b.updatedAt);

    return {
      retentionDays: effectiveDays,
      cutoffIso: new Date(cutoffMs).toISOString(),
      eligibleCount: eligibleCases.length,
      eligibleCases,
      skippedLegalHold,
      skippedPendingFollowUp,
    };
  }

  async executeRetentionPurge({ retentionDays, confirm = false, reason = '', now = Date.now() } = {}) {
    if (this.locked) throw new Error('vault-locked');
    if (confirm !== true) throw new Error('retention-purge-confirm-required');
    const preview = this.previewRetentionPurge({ retentionDays, now });
    if (preview.eligibleCount === 0) {
      return { purgedCount: 0, purgedFollowUpCount: 0, certificate: null };
    }
    let purgedFollowUpCount = 0;
    const caseCodes = [];
    for (const item of preview.eligibleCases) {
      const followUpIds = this.caseFollowUps(item.id).map((f) => f.id);
      purgedFollowUpCount += followUpIds.length;
      if (item.caseCode) caseCodes.push(item.caseCode);
      await this.appendEvent('case.delete', item.id, {
        id: item.id,
        followUpIds,
        detail: 'retention-purge',
      });
    }
    const actor = this.currentActorMeta();
    const certificate = normalizeDestructionCertificate({
      id: `PURGE-${randomHex(6).toUpperCase()}`,
      schema: DESTRUCTION_CERTIFICATE_SCHEMA,
      ts: now,
      executedAt: new Date(now).toISOString(),
      retentionDays: preview.retentionDays,
      cutoffIso: preview.cutoffIso,
      purgedCaseCount: preview.eligibleCount,
      purgedFollowUpCount,
      caseCodes,
      pharmacyName: this.profile?.name || this.meta?.pharmacy?.name || '',
      reason: cleanStr(reason, 240) || 'Destruction périodique selon politique de rétention (OPQ)',
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? null,
      actorRole: actor?.role ?? null,
      actorLicense: actor?.licenseNumber ?? null,
      deviceId: this.deviceId,
      backupRotationWarning: 'Créez maintenant une nouvelle sauvegarde .psbackup.enc et détruisez ou remplacez les anciennes copies contenant les dossiers purgés.',
    });
    await this.appendEvent('retention.purge', certificate.id, {
      certificate,
      detail: `purgedCases=${preview.eligibleCount};retentionDays=${preview.retentionDays}`,
    });
    return {
      purgedCount: preview.eligibleCount,
      purgedFollowUpCount,
      certificate: clone(certificate),
    };
  }

  exportDestructionCertificateJson(purgeId = '') {
    const policy = this.getRetentionPolicy();
    const wantedId = cleanStr(purgeId, 64);
    const selectedCert = wantedId
      ? policy.purgeHistory.find((h) => h.id === wantedId) ?? null
      : (policy.purgeHistory[policy.purgeHistory.length - 1] ?? null);
    return JSON.stringify({
      schema: DESTRUCTION_CERTIFICATE_SCHEMA,
      pharmacy: {
        id: this.meta?.vaultId ?? null,
        name: this.profile?.name || this.meta?.pharmacy?.name || '',
      },
      closedCaseRetentionDays: policy.closedCaseRetentionDays,
      certificate: selectedCert,
      purgeHistory: policy.purgeHistory,
      exportedAt: new Date().toISOString(),
    }, null, 2);
  }

  /**
   * Drop-in dispatcher mirroring the Cloudflare Worker /tableau API contract so site/tableau.js
   * works seamlessly in zero-install vault mode.
   */
  async dispatch(action, payload) {
    if (this.locked) return { ok: false, code: 'vault-locked' };
    if (
      this.requiresStaffSelection()
      && (STAFF_GATED_DISPATCH_ACTIONS.has(action)
        || (typeof action === 'string' && action.startsWith('pharmacy-vaccination-')))
    ) {
      return { ok: false, code: 'staff-selection-required' };
    }
    this.touchActivity();
    const now = Date.now();
    const body = payload ?? {};

    if (action.startsWith('config')) {
      const lang = new URLSearchParams(action.split('?')[1] ?? '').get('lang') || 'fr';
      if (!this.definitions) {
        const defMod = await import('/relay/v1/central/handoff-definition.js');
        this.definitions = defMod.STANDALONE_DEFINITIONS;
      }
      return {
        ok: true,
        definition: this.definitions[lang] ?? this.definitions.fr,
        places: { enabled: false, stub: false },
      };
    }

    if (action === 'pharmacy-self') {
      return {
        ok: true,
        mode: 'vault',
        pharmacy: {
          id: this.meta.vaultId,
          ...clone(this.profile),
          address: this.profile.address || '',
          phone: this.profile.phone || '',
        },
      };
    }

    if (action === 'pharmacy-profile') {
      if (payload === undefined || payload === null) {
        return {
          ok: true,
          pharmacy: {
            id: this.meta.vaultId,
            ...clone(this.profile),
            address: this.profile.address || '',
          },
        };
      }
      const name = cleanStr(body.name, 160);
      const street = cleanStr(body.street, 200);
      const city = cleanStr(body.city, 120);
      const province = cleanStr(body.province || 'QC', 2).toUpperCase();
      const compactPostal = cleanStr(body.postalCode, 12).toUpperCase().replace(/\s+/g, '');
      const postalCode = /^[GHJ]\d[A-Z]\d[A-Z]\d$/.test(compactPostal)
        ? `${compactPostal.slice(0, 3)} ${compactPostal.slice(3)}`
        : '';
      const rawPhone = cleanStr(body.phone, 40).replace(/\D/g, '');
      const phone = rawPhone.length === 11 && rawPhone.startsWith('1') ? rawPhone.slice(1) : rawPhone;
      const fax = cleanStr(body.fax, 40);
      const email = cleanStr(body.email, 254).toLowerCase();
      if (email && !EMAIL_BASIC.test(email)) return { ok: false, code: 'request-invalid' };
      const applicantName = cleanStr(body.applicantName, 160);
      const fallbackAddress = cleanStr(body.address ?? this.profile.address, 300);
      const hasStructured = Boolean(street && city && province === 'QC' && postalCode);
      if (!name || (!hasStructured && !fallbackAddress) || phone.length !== 10) {
        return { ok: false, code: 'request-invalid' };
      }
      const address = hasStructured ? `${street}, ${city}, ${province} ${postalCode}` : fallbackAddress;
      const nextProfile = { name, street, city, province, postalCode, address, phone, fax, email, applicantName };
      await this.appendEvent('profile.set', null, { profile: nextProfile });
      // C-04: re-read latest on-disk meta before writing non-key fields so a stale workstation
      // never reverts a password change or re-introduces a directKey.
      const diskMeta = await this.adapter.readMeta?.().catch(() => null);
      const safeMeta = diskMeta && diskMeta.vaultId === this.meta.vaultId
        ? { ...diskMeta, pharmacyName: nextProfile.name || diskMeta.pharmacyName, updatedAt: new Date().toISOString() }
        : this.meta;
      this.meta = safeMeta;
      await this.adapter.writeMeta?.(safeMeta).catch(() => {});
      return { ok: true, pharmacy: { id: this.meta.vaultId, ...clone(this.profile) } };
    }

    if (action === 'pharmacy-terms') {
      return {
        ok: true,
        version: TERMS_VERSION,
        hash: TERMS_HASH,
        accepted: this.settings.acceptedTermsHash === TERMS_HASH,
        callbacks: Boolean(this.settings.callbacks),
        address: this.profile.address || this.profile.name,
      };
    }

    if (action === 'pharmacy-settings') {
      await this.appendEvent('settings.set', null, {
        callbacks: Boolean(body.callbacks),
        acceptedTermsHash: body.accept === TERMS_HASH ? TERMS_HASH : this.settings.acceptedTermsHash,
      });
      return { ok: true };
    }

    if (action === 'pharmacy-hours') {
      if (payload === undefined || payload === null) {
        return { ok: true, openingHours: clone(this.openingHours) };
      }
      const next = body.openingHours ?? body;
      if (!isObj(next)) return { ok: false, code: 'request-invalid' };
      await this.appendEvent('hours.set', null, { openingHours: next });
      return { ok: true, openingHours: clone(this.openingHours) };
    }

    if (action === 'pharmacy-cases') {
      const list = [...this.cases.values()]
        .sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt))
        .map((c) => {
          const idLayer = c.form?.identity ?? {};
          const clinical = c.clinical ?? {};
          const activeFu = this.caseFollowUps(c.id).filter((f) => f.status !== 'cancelled').length;
          return {
            id: c.id,
            caseCode: c.caseCode,
            patientLinkId: c.patientLinkId ?? null,
            status: c.status,
            createdAt: c.createdAt,
            updatedAt: c.updatedAt,
            callback: Boolean(c.callback),
            appointmentAt: c.appointmentAt ?? null,
            approach: c.approach ?? 'web',
            urgency: c.urgency ?? 'non-urgent',
            intent: c.form?.intent ?? null,
            category: categoryOf(c).id,
            categoryLabel: categoryOf(c).label,
            workflowSteps: computeAutoWorkflowSteps(c, activeFu),
            hasVitals: Array.isArray(clinical.vitals) && clinical.vitals.length > 0,
            hasLabs: Array.isArray(clinical.labs) && clinical.labs.length > 0,
            hasIntervention: Boolean(clinical.interventionSavedAt || clinical.intervention?.summary || clinical.intervention?.patientSummary),
            notesCount: Array.isArray(c.notes) ? c.notes.length : 0,
            patientName: cleanStr(idLayer.fullName || `${idLayer.firstName ?? ''} ${idLayer.lastName ?? ''}`, 80)
              || (() => {
                const rawR = String(idLayer.ramq ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                return rawR.length >= 8 ? rawR.replace(/(.{4})(?=.)/g, '$1 ').trim() : null;
              })(),
            phone: cleanStr(idLayer.phone ?? '', 40) || null,
            reason: cleanStr(c.form?.answers?.reason ?? '', 120) || null,
            searchText: buildCaseSearchText(c),
          };
        });
      return { ok: true, cases: list };
    }

    if (action === 'pharmacy-case') {
      const c = this.cases.get(body.id);
      if (!c) return { ok: false, code: 'request-unavailable' };
      const b = this.buildCaseBundle(c);
      return {
        ok: true,
        id: c.id,
        form: clone(c.form),
        status: c.status,
        callback: Boolean(c.callback),
        appointmentAt: c.appointmentAt ?? null,
        approach: c.approach ?? 'web',
        urgency: c.urgency ?? 'non-urgent',
        category: categoryOf(c).id,
        categoryLabel: categoryOf(c).label,
        caseCode: c.caseCode,
        patientLinkId: c.patientLinkId ?? null,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        workflowSteps: b.workflowSteps,
        clinical: clone(c.clinical ?? {}),
        notes: clone(c.notes ?? []),
        addenda: clone(c.addenda ?? []),
        followUps: b.followUps,
        patientHistory: b.history,
        metrics: b.metrics,
        aiBrief: b.aiBrief,
        aiBriefText: b.aiBriefText,
        dkgJsonLd: b.dkgJsonLd,
        localCopy: b.localCopy,
        hasPatientEmail: Boolean(c.form?.identity?.email),
        hasPublicStatus: Boolean(c.publicStatus?.key && c.submissionId && this.isOnlineRelayAllowed()),
      };
    }

    if (action === 'pharmacy-case-create') {
      const rawFromFuId = cleanStr(body.fromFollowUpId, 64);
      const sourceFu = rawFromFuId ? (this.followUps.get(rawFromFuId) ?? null) : null;
      if (rawFromFuId && !sourceFu) return { ok: false, code: 'request-unavailable' };
      const firstName = cleanStr(body.firstName ?? sourceFu?.patientFirstName, 60);
      const lastName = cleanStr(body.lastName ?? sourceFu?.patientLastName, 60);
      const phone = cleanStr(body.phone ?? sourceFu?.patientPhone, 40);
      const ramqRaw = cleanStr(body.ramq ?? sourceFu?.patientRamq, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const fuRxNumber = cleanStr(body.rxNumber ?? sourceFu?.rxNumber, 64);
      const fuRxRef = cleanStr(body.rxRef ?? sourceFu?.rxRef, 64);
      const hasNamePhone = Boolean(firstName && lastName && phone);
      const hasRamqPhone = Boolean(ramqRaw.length >= 12 && phone);
      const hasFollowUpAnchor = Boolean(sourceFu && (ramqRaw.length >= 4 || fuRxNumber || fuRxRef || (firstName && lastName) || phone));
      if (!hasNamePhone && !hasRamqPhone && !hasFollowUpAnchor) return { ok: false, code: 'request-invalid' };
      const approach = body.approach && APPROACHES.has(body.approach) ? body.approach : (sourceFu ? 'phone' : 'counter');
      const urgency = body.urgency && URGENCIES.has(body.urgency) ? body.urgency : (sourceFu && URGENCIES.has(sourceFu.urgency) ? sourceFu.urgency : 'non-urgent');
      const appointmentAt = body.appointmentAt ?? sourceFu?.appointmentAt ?? null;
      const cleanEmail = cleanStr(body.email, 254).toLowerCase();
      const compactPostal = cleanStr(body.postalCode, 12).toUpperCase().replace(/\s+/g, '');
      const postalCode = /^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(compactPostal)
        ? `${compactPostal.slice(0, 3)} ${compactPostal.slice(3)}`
        : cleanStr(body.postalCode, 12);
      const weightVal = Number(body.weightKg);
      const heightVal = Number(body.heightCm);
      const pregnant = ['yes', 'no', 'not-applicable', 'undisclosed'].includes(String(body.pregnant ?? ''))
        ? String(body.pregnant) : '';
      const breastfeeding = ['yes', 'no', 'not-applicable', 'undisclosed'].includes(String(body.breastfeeding ?? ''))
        ? String(body.breastfeeding) : '';
      const dueDate = pregnant === 'yes' && isValidCalendarDate(body.dueDate)
        ? String(body.dueDate).trim() : '';
      const allergies = cleanStr(body.allergies, 1000);
      const intolerances = cleanStr(body.intolerances, 1000);
      const address = cleanStr(body.address, 300);
      const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
      const identity = {
        ...(firstName ? { firstName } : {}),
        ...(lastName ? { lastName } : {}),
        ...(fullName ? { fullName } : {}),
        ...(phone ? { phone } : {}),
        ...(cleanEmail && EMAIL_BASIC.test(cleanEmail) ? { email: cleanEmail } : {}),
        ...(ramqRaw ? { ramq: ramqRaw.slice(0, 12) } : {}),
        ...(cleanStr(body.sex, 20) ? { sex: cleanStr(body.sex, 20) } : {}),
        ...(isValidCalendarDate(body.dateOfBirth) ? { dateOfBirth: String(body.dateOfBirth).trim() } : {}),
        ...(address ? { address } : {}),
        ...(postalCode ? { postalCode } : {}),
        ...(Number.isFinite(weightVal) && weightVal > 0 && weightVal <= 400 ? { weightKg: Math.round(weightVal * 10) / 10 } : {}),
        ...(Number.isFinite(heightVal) && heightVal > 0 && heightVal <= 300 ? { heightCm: Math.round(heightVal * 10) / 10 } : {}),
        ...(allergies ? { allergies } : {}),
        ...(intolerances ? { intolerances } : {}),
        ...(pregnant ? { pregnant } : {}),
        ...(dueDate ? { dueDate } : {}),
        ...(breastfeeding ? { breastfeeding } : {}),
      };
      const rawAnswers = isObj(body.answers) ? body.answers : {};
      const answers = {};
      for (const [key, allowed] of Object.entries(ASSISTED_ANSWER_ENUMS)) {
        if (typeof rawAnswers[key] === 'string' && allowed.includes(rawAnswers[key])) answers[key] = rawAnswers[key];
      }
      for (const [key, max] of Object.entries(ASSISTED_ANSWER_TEXT)) {
        const cleaned = cleanStr(rawAnswers[key], max);
        if (cleaned) answers[key] = cleaned;
      }
      if (rawAnswers.intensity !== undefined && rawAnswers.intensity !== null && rawAnswers.intensity !== '') {
        const intensity = Number(rawAnswers.intensity);
        if (Number.isInteger(intensity) && intensity >= 0 && intensity <= 10) answers.intensity = intensity;
      }
      const fallbackFuReason = sourceFu
        ? (cleanStr(sourceFu.note, 1000) || (fuRxNumber ? `Suivi clinique — Rx ${fuRxNumber}` : 'Suivi clinique'))
        : '';
      const reason = cleanStr(body.reason ?? rawAnswers.reason, 1000) || fallbackFuReason;
      if (reason) answers.reason = reason;
      if (sourceFu && fuRxNumber && !answers.product) answers.product = `Rx ${fuRxNumber}`;
      if (sourceFu && fuRxRef && !answers.other) answers.other = `Rx Réf. ${fuRxRef}`;
      if (Array.isArray(rawAnswers.dynamicQa) && rawAnswers.dynamicQa.length) {
        const cleanQa = rawAnswers.dynamicQa
          .slice(0, 25)
          .map((item) => ({
            id: cleanStr(item?.id ?? '', 64) || undefined,
            question: cleanStr(item?.question ?? '', 300),
            answer: cleanStr(String(item?.answer ?? ''), 500),
            isRedFlag: Boolean(item?.isRedFlag),
          }))
          .filter((item) => item.question && item.answer);
        if (cleanQa.length) answers.dynamicQa = cleanQa;
      }
      if (!answers.product) delete answers.productRecommendedBy;
      if (answers.smoking !== 'yes') delete answers.smokingAmount;
      if (answers.alcohol !== 'yes') delete answers.alcoholPerWeek;
      if (answers.otherPharmacy !== 'yes') delete answers.otherPharmacyDetails;
      if (answers.medsChanged !== 'yes') delete answers.medsChangedDetails;
      if (answers.otcNatural !== 'yes') delete answers.otcNaturalDetails;
      const intent = ASSISTED_INTENTS.has(String(body.intent ?? '')) ? String(body.intent) : 'consultation';
      const rawCat = String(rawAnswers.category ?? '').trim().toLowerCase();
      if (ASSISTED_CATEGORIES.has(rawCat)) answers.category = rawCat;
      else if (ASSISTED_CATEGORIES.has(intent)) answers.category = intent;
      const rawLocale = typeof body.locale === 'string' ? body.locale.trim() : '';
      const formLocale = /^(?:fr|en|vi|es|el|it|zh-Hans|zh-Hant|ar)$/i.test(rawLocale) ? rawLocale : 'fr';
      const form = { version: 1, locale: formLocale, intent, identity, answers };
      const id = randomHex(32);
      const caseCode = deriveCaseCode(id);
      const patientLinkId = await this.derivePatientLink(form);
      const noteText = cleanMultiline(body.note ?? sourceFu?.interventionNote ?? sourceFu?.note, 50_000);
      const newCase = {
        id,
        caseCode,
        patientLinkId,
        status: appointmentAt ? 'callback' : 'received',
        approach,
        urgency,
        callback: Boolean(appointmentAt),
        appointmentAt,
        form,
        clinical: {},
        notes: noteText ? [{ id: randomHex(8), text: noteText, at: now }] : [],
        workflowSteps: approach === 'assisted' ? { patient_form: true, tech_confirmed: true } : { patient_form: true },
        createdAt: now,
        updatedAt: now,
      };
      await this.appendEvent('case.upsert', id, { case: newCase });
      if (sourceFu) {
        await this.appendEvent('followup.update', sourceFu.id, { id: sourceFu.id, caseId: id });
      }
      return { ok: true, id, caseCode, patientLinkId };
    }

    if (action === 'pharmacy-claim') {
      const rawRef = String(body.ref ?? '').trim();
      const ref = this.crypto.extractQrPayload?.(rawRef) ?? rawRef;
      const kind = this.crypto.parseQrPayloadKind(ref);
      let decoded;
      let sourceKind = 'web';
      let id;
      let submissionId = '';
      try {
        if (kind === 'pin-qr') {
          const pin = String(body.pin ?? '').trim();
          if (!pin) return { ok: false, code: 'pin-required' };
          decoded = await this.crypto.decodePinQr(ref, pin);
          id = await this.crypto.sha256Hex(`pinqr:${ref}`);
        } else if (kind === 'vault-qr') {
          decoded = await this.crypto.decodeVaultQr(ref, this.inboxPrivateJwk, this.meta.vaultId);
          submissionId = String(decoded.submissionId ?? '');
          const inboxCaseId = submissionId ? await this.crypto.sha256Hex(`case:${submissionId}`) : '';
          id = await this.crypto.sha256Hex(`vaultqr:${submissionId}`);
          sourceKind = 'tablet';
          if (submissionId && (this.ingestedSubmissions.has(submissionId)
              || (inboxCaseId && this.cases.has(inboxCaseId))
              || this.cases.has(id))) {
            const existing = this.cases.get(id)
              ?? (inboxCaseId ? this.cases.get(inboxCaseId) : null)
              ?? [...this.cases.values()].find((c) => c.submissionId === submissionId);
            if (existing) return { ok: true, id: existing.id };
          }
        } else {
          return { ok: false, code: 'request-closed' };
        }
      } catch (err) {
        const message = err?.message;
        // Surface expiry distinctly so the UI can tell the patient to regenerate the QR,
        // while every other failure keeps its existing error code.
        const code = message === 'pin-qr-expired' || message === 'vault-qr-expired'
          ? message
          : (message || 'claim-failed');
        return { ok: false, code };
      }
      if (this.cases.has(id)) return { ok: true, id };
      const form = decoded.form ?? {};
      const patientLinkId = await this.derivePatientLink(form);
      const newCase = {
        id,
        ...(submissionId ? { submissionId } : {}),
        caseCode: deriveCaseCode(id),
        patientLinkId,
        status: 'received',
        approach: sourceKind,
        urgency: 'non-urgent',
        callback: false,
        appointmentAt: null,
        form,
        clinical: {},
        notes: [],
        workflowSteps: { patient_form: true },
        createdAt: decoded.createdAt ? Date.parse(decoded.createdAt) || now : now,
        updatedAt: now,
      };
      await this.appendEvent('case.upsert', id, { case: newCase });
      return { ok: true, id };
    }

    if (action === 'pharmacy-case-meta') {
      const c = this.cases.get(body.id);
      if (!c) return { ok: false, code: 'request-unavailable' };
      if (body.step === 'patient_form' && body.done === false) return { ok: false, code: 'patient-form-immutable' };
      const note = body.note ? { id: randomHex(8), text: cleanStr(body.note, 2000), at: now } : undefined;
      await this.appendEvent('case.meta', c.id, {
        id: c.id,
        urgency: body.urgency,
        approach: body.approach,
        step: body.step,
        done: body.done,
        ...(note?.text ? { note } : {}),
      });
      const updated = this.cases.get(c.id);
      return {
        ok: true,
        urgency: updated.urgency,
        approach: updated.approach,
        workflowSteps: computeAutoWorkflowSteps(updated, this.caseFollowUps(updated.id).filter((f) => f.status !== 'cancelled').length),
        notes: clone(updated.notes ?? []),
      };
    }

    if (action === 'pharmacy-case-note') {
      const c = this.cases.get(body.id);
      if (!c) return { ok: false, code: 'request-unavailable' };
      const note = cleanMultiline(body.note, 50_000);
      if (!note) return { ok: false, code: 'request-invalid' };
      await this.appendEvent('case.meta', c.id, {
        id: c.id,
        note: { id: randomHex(8), text: note, at: now },
      });
      const updated = this.cases.get(c.id);
      return {
        ok: true,
        notes: clone(updated.notes ?? []),
        workflowSteps: computeAutoWorkflowSteps(updated, this.caseFollowUps(updated.id).filter((f) => f.status !== 'cancelled').length),
      };
    }

    if (action === 'pharmacy-case-status') {
      const c = this.cases.get(body.id);
      if (!c || !STATES.has(body.status)) return { ok: false, code: 'request-invalid' };
      await this.appendEvent('case.state', c.id, { id: c.id, status: body.status });
      const updated = this.cases.get(c.id);
      return {
        ok: true,
        status: updated.status,
        workflowSteps: computeAutoWorkflowSteps(updated, this.caseFollowUps(updated.id).filter((f) => f.status !== 'cancelled').length),
      };
    }

    if (action === 'pharmacy-state') {
      const c = this.cases.get(body.id);
      if (!c || !STATES.has(body.status)) return { ok: false, code: 'request-invalid' };
      await this.appendEvent('case.state', c.id, { id: c.id, status: body.status });
      return { ok: true };
    }

    if (action === 'pharmacy-case-delete') {
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      const c = id ? this.cases.get(id) : null;
      if (!c) return { ok: false, code: 'request-unavailable' };
      if (this.isCaseOnLegalHold(id)) return { ok: false, code: 'case-legal-hold' };
      const followUpIds = [...this.followUps.values()]
        .filter((f) => f.caseId === id)
        .map((f) => f.id);
      await this.appendEvent('case.delete', id, { id, followUpIds });
      return { ok: true, id, deletedFollowUps: followUpIds.length };
    }

    if (action === 'pharmacy-appointment') {
      const c = this.cases.get(body.id);
      if (!c) return { ok: false, code: 'request-unavailable' };
      await this.appendEvent('case.appointment', c.id, { id: c.id, appointmentAt: body.appointmentAt ?? null });
      return { ok: true, appointmentAt: body.appointmentAt ?? null };
    }

    if (action === 'pharmacy-case-clinical') {
      const c = this.cases.get(body.id);
      if (!c) return { ok: false, code: 'request-unavailable' };
      const patch = { id: c.id };
      const wf = {};
      if (Array.isArray(body.vitals)) patch.vitals = body.vitals;
      if (Array.isArray(body.labs)) patch.labs = body.labs;
      if (isObj(body.techBiometrics)) patch.techBiometrics = body.techBiometrics;
      if (isObj(body.techComplements)) patch.techComplements = body.techComplements;
      if (body.techInitials !== undefined) patch.techInitials = cleanStr(body.techInitials, 16) || null;
      if (body.confirmTech === true) {
        patch.techConfirmedAt = now;
        wf.tech_confirmed = true;
      }
      if (isObj(body.evaluation)) {
        const evalKeys = Object.keys(body.evaluation);
        const isCalcOnlyEval = body.calcOnly === true || evalKeys.every((k) => k === 'treatedHta' || k === 'frsModelAcknowledged');
        patch.evaluation = { ...(isObj(c.clinical?.evaluation) ? c.clinical.evaluation : {}), ...body.evaluation };
        if (!isCalcOnlyEval) {
          patch.evalSavedAt = now;
          wf.pharmacist_eval = true;
        }
      }
      if (isObj(body.pl67)) {
        const dims = {};
        for (const [k, v] of Object.entries(body.pl67.dimensions ?? {})) {
          dims[k] = { state: PL67_STATES.has(v?.state) ? v.state : 'unknown' };
        }
        patch.pl67 = {
          activityCategory: body.pl67.activityCategory ?? null,
          serviceDate: body.pl67.serviceDate ?? null,
          authorityBasis: cleanStr(body.pl67.authorityBasis, 1000),
          coverageBasis: cleanStr(body.pl67.coverageBasis, 1000),
          activityRationale: cleanStr(body.pl67.activityRationale, 2000),
          dimensions: dims,
          confirmed: Boolean(body.pl67.confirmed),
        };
      }
      if (isObj(body.intervention)) {
        patch.intervention = body.intervention;
        patch.interventionSavedAt = now;
        wf.intervention = true;
      }
      if (isObj(body.documentation)) {
        patch.documentation = body.documentation;
        patch.documentationSavedAt = now;
        wf.documentation = true;
      }
      if (body.noFollowUpRequired === true) {
        patch.noFollowUpRequired = true;
        wf.follow_up = true;
      }
      if (isObj(body.workflowSteps)) {
        for (const [step, value] of Object.entries(body.workflowSteps)) {
          if (WORKFLOW_STEPS.has(step) && typeof value === 'boolean') wf[step] = value;
        }
      }
      if (Object.hasOwn(body, 'pharmacistClarification')) {
        patch.pharmacistClarification = cleanMultiline(body.pharmacistClarification ?? '', 50_000) || null;
      }
      if (Object.keys(wf).length) patch.workflowSteps = wf;
      await this.appendEvent('case.clinical', c.id, patch);
      const updated = this.cases.get(c.id);
      const b = this.buildCaseBundle(updated);
      return {
        ok: true,
        clinical: clone(updated.clinical ?? {}),
        metrics: b.metrics,
        workflowSteps: b.workflowSteps,
        aiBrief: b.aiBrief,
        aiBriefText: b.aiBriefText,
        dkgJsonLd: b.dkgJsonLd,
        localCopy: b.localCopy,
      };
    }

    if (action === 'pharmacy-case-patient-link') {
      const c = this.cases.get(body.id);
      if (!c) return { ok: false, code: 'request-unavailable' };
      let patientLinkId;
      if (body.split === true) {
        patientLinkId = `PAT-${c.id.slice(0, 8).toUpperCase()}`;
      } else if (body.targetCaseId) {
        const target = this.cases.get(body.targetCaseId);
        if (!target) return { ok: false, code: 'request-unavailable' };
        patientLinkId = target.patientLinkId || `PAT-${target.id.slice(0, 8).toUpperCase()}`;
      } else {
        return { ok: false, code: 'request-invalid' };
      }
      await this.appendEvent('case.patientLink', c.id, { id: c.id, patientLinkId });
      return { ok: true, patientLinkId };
    }

    if (action === 'pharmacy-followups') {
      const followUps = [...this.followUps.values()]
        .sort((a, b) => String(a.dueOn ?? '').localeCompare(String(b.dueOn ?? '')) || (a.createdAt - b.createdAt))
        .map(clone);
      return { ok: true, followUps };
    }

    if (action === 'pharmacy-followup-create') {
      const firstName = cleanStr(body.firstName, 60);
      const lastName = cleanStr(body.lastName, 60);
      const phone = cleanStr(body.phone, 40);
      const ramq = cleanStr(body.ramq, 14).replace(/\s+/g, '').toUpperCase();
      const rxNumber = cleanStr(body.rxNumber, 64);
      const rxRef = cleanStr(body.rxRef, 64);
      const hasNamePhone = Boolean(firstName && lastName && phone);
      if ((ramq.length < 4 && !rxNumber && !hasNamePhone) || !isValidCalendarDate(String(body.firstDueOn ?? ''))) {
        return { ok: false, code: 'request-invalid' };
      }
      const plannedCount = body.plannedCount === undefined ? 1 : Number(body.plannedCount);
      const intervalDays = body.intervalDays === undefined || body.intervalDays === null ? 14 : Number(body.intervalDays);
      if (!Number.isInteger(plannedCount) || plannedCount < 1 || plannedCount > 12) {
        return { ok: false, code: 'request-invalid' };
      }
      if (plannedCount > 1 && (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365)) {
        return { ok: false, code: 'request-invalid' };
      }
      const urgency = URGENCIES.has(body.urgency) ? body.urgency : 'non-urgent';
      const caseId = body.caseId && this.cases.has(body.caseId) ? body.caseId : null;
      const created = [];
      for (let i = 0; i < plannedCount; i += 1) {
        const id = randomHex(16);
        const dueOn = i === 0 ? body.firstDueOn : addDaysIso(body.firstDueOn, i * intervalDays);
        const appointmentAt = i === 0 ? (body.appointmentAt ?? null) : null;
        created.push({
          id,
          caseId,
          status: 'pending',
          dueOn,
          appointmentAt,
          urgency,
          createdAt: now,
          updatedAt: now,
          patientFirstName: firstName || null,
          patientLastName: lastName || null,
          patientPhone: phone || null,
          patientRamq: ramq || null,
          rxNumber: rxNumber || null,
          rxRef: rxRef || null,
          actType: cleanStr(body.actType, 120) || 'suivi-clinique',
          intervalDays,
          plannedCount,
          occurrenceIndex: i + 1,
          initials: cleanStr(body.initials, 16) || null,
          note: cleanStr(body.note, 1000) || null,
        });
      }
      await this.appendEvent('followup.upsert', caseId, { followUps: created });
      return { ok: true, followUps: created };
    }

    if (action === 'pharmacy-followup-create-by-case') {
      const wantedCode = typeof body.caseCode === 'string' ? body.caseCode.trim().toUpperCase() : '';
      const c = (body.id && this.cases.get(body.id))
        || (wantedCode ? [...this.cases.values()].find((item) => String(item.caseCode ?? '').toUpperCase() === wantedCode) : null);
      if (!c) return { ok: false, code: 'request-unavailable' };
      if (!isValidCalendarDate(String(body.firstDueOn ?? ''))) return { ok: false, code: 'request-invalid' };
      const plannedCount = body.plannedCount === undefined ? 1 : Number(body.plannedCount);
      const intervalDays = body.intervalDays === undefined || body.intervalDays === null ? 14 : Number(body.intervalDays);
      if (!Number.isInteger(plannedCount) || plannedCount < 1 || plannedCount > 12) return { ok: false, code: 'request-invalid' };
      const urgency = URGENCIES.has(body.urgency) ? body.urgency : 'non-urgent';
      const idLayer = c.form?.identity ?? {};
      const created = [];
      for (let i = 0; i < plannedCount; i += 1) {
        const id = randomHex(16);
        const dueOn = i === 0 ? body.firstDueOn : addDaysIso(body.firstDueOn, i * intervalDays);
        const appointmentAt = i === 0 ? (body.appointmentAt ?? null) : null;
        created.push({
          id,
          caseId: c.id,
          status: 'pending',
          dueOn,
          appointmentAt,
          urgency,
          createdAt: now,
          updatedAt: now,
          patientFirstName: cleanStr(idLayer.firstName, 60) || null,
          patientLastName: cleanStr(idLayer.lastName, 60) || null,
          patientPhone: cleanStr(idLayer.phone, 40) || null,
          patientRamq: cleanStr(idLayer.ramq, 14).replace(/\s+/g, '').toUpperCase() || null,
          rxNumber: cleanStr(body.rxNumber, 64) || null,
          rxRef: cleanStr(body.rxRef, 64) || null,
          actType: cleanStr(body.actType, 120) || 'suivi-clinique',
          intervalDays,
          plannedCount,
          occurrenceIndex: i + 1,
          initials: cleanStr(body.initials, 16) || null,
          note: cleanStr(body.note, 1000) || null,
        });
      }
      await this.appendEvent('followup.upsert', c.id, { followUps: created });
      return {
        ok: true,
        caseId: c.id,
        caseCode: c.caseCode,
        createdIds: created.map((f) => f.id),
        followUps: created.map((f) => ({
          id: f.id,
          caseId: f.caseId,
          status: f.status,
          dueOn: f.dueOn,
          appointmentAt: f.appointmentAt,
          urgency: f.urgency,
          actType: f.actType,
          intervalDays: f.intervalDays,
          plannedCount: f.plannedCount,
          occurrenceIndex: f.occurrenceIndex,
          note: f.note,
          createdAt: f.createdAt,
          updatedAt: f.updatedAt,
        })),
      };
    }

    if (action === 'pharmacy-followup-update') {
      const f = this.followUps.get(body.id);
      if (!f) return { ok: false, code: 'request-unavailable' };
      const patch = { id: f.id };
      if (body.status !== undefined) {
        if (!FOLLOWUP_STATUSES.has(body.status)) return { ok: false, code: 'request-invalid' };
        patch.status = body.status;
        if (body.status === 'completed' && !f.completedAt) patch.completedAt = now;
        else if (body.status === 'pending') patch.completedAt = null;
      }
      if (Object.hasOwn(body, 'outcome')) {
        if (body.outcome !== null && body.outcome !== '' && !FOLLOWUP_OUTCOMES.has(body.outcome)) {
          return { ok: false, code: 'request-invalid' };
        }
        patch.outcome = FOLLOWUP_OUTCOMES.has(body.outcome) ? body.outcome : null;
      }
      if (Object.hasOwn(body, 'interventionNote')) {
        patch.interventionNote = cleanMultiline(body.interventionNote, 50_000) || null;
      }
      if (Object.hasOwn(body, 'caseId')) {
        if (body.caseId === null || body.caseId === '') {
          patch.caseId = null;
        } else if (typeof body.caseId === 'string' && this.cases.has(body.caseId)) {
          patch.caseId = body.caseId;
        } else {
          return { ok: false, code: 'request-invalid' };
        }
      }
      if (body.dueOn !== undefined) {
        if (!isValidCalendarDate(String(body.dueOn))) return { ok: false, code: 'request-invalid' };
        patch.dueOn = String(body.dueOn).trim();
      }
      if (body.appointmentAt !== undefined) {
        if (body.appointmentAt !== null && (!Number.isSafeInteger(Number(body.appointmentAt)) || Number(body.appointmentAt) <= 0)) {
          return { ok: false, code: 'request-invalid' };
        }
        patch.appointmentAt = body.appointmentAt === null ? null : Number(body.appointmentAt);
      }
      if (body.urgency !== undefined) {
        if (!URGENCIES.has(body.urgency)) return { ok: false, code: 'request-invalid' };
        patch.urgency = body.urgency;
      }
      if (body.actType !== undefined) {
        const cleanAct = cleanStr(body.actType, 120);
        if (!cleanAct) return { ok: false, code: 'request-invalid' };
        patch.actType = cleanAct;
      }
      const hasFirst = Object.hasOwn(body, 'firstName') || Object.hasOwn(body, 'patientFirstName');
      const hasLast = Object.hasOwn(body, 'lastName') || Object.hasOwn(body, 'patientLastName');
      const hasPhone = Object.hasOwn(body, 'phone') || Object.hasOwn(body, 'patientPhone');
      const hasRamq = Object.hasOwn(body, 'ramq') || Object.hasOwn(body, 'patientRamq');
      if (hasFirst) patch.patientFirstName = cleanStr(body.firstName ?? body.patientFirstName, 60) || null;
      if (hasLast) patch.patientLastName = cleanStr(body.lastName ?? body.patientLastName, 60) || null;
      if (hasPhone) patch.patientPhone = cleanStr(body.phone ?? body.patientPhone, 40) || null;
      if (hasRamq) patch.patientRamq = cleanStr(body.ramq ?? body.patientRamq, 14).replace(/\s+/g, '').toUpperCase() || null;
      if (Object.hasOwn(body, 'rxNumber')) patch.rxNumber = cleanStr(body.rxNumber, 64) || null;
      if (Object.hasOwn(body, 'rxRef')) patch.rxRef = cleanStr(body.rxRef, 64) || null;
      if (Object.hasOwn(body, 'initials')) patch.initials = cleanStr(body.initials, 16).toUpperCase() || null;
      if (Object.hasOwn(body, 'note')) patch.note = cleanMultiline(body.note, 20_000) || null;

      const nextFirst = Object.hasOwn(patch, 'patientFirstName') ? patch.patientFirstName : f.patientFirstName;
      const nextLast = Object.hasOwn(patch, 'patientLastName') ? patch.patientLastName : f.patientLastName;
      const nextPhone = Object.hasOwn(patch, 'patientPhone') ? patch.patientPhone : f.patientPhone;
      const nextRamq = (Object.hasOwn(patch, 'patientRamq') ? patch.patientRamq : f.patientRamq) || '';
      const nextRx = Object.hasOwn(patch, 'rxNumber') ? patch.rxNumber : f.rxNumber;
      const nextRxRef = Object.hasOwn(patch, 'rxRef') ? patch.rxRef : f.rxRef;
      if (nextRamq.length < 4 && !nextRx && !nextRxRef && !(nextFirst && nextLast && nextPhone)) {
        return { ok: false, code: 'request-invalid' };
      }

      await this.appendEvent('followup.update', f.id, patch);

      let updatedSiblings = 0;
      if (body.applyIdentityToSeries === true) {
        const identityPatch = {};
        if (nextRamq.length >= 4) identityPatch.patientRamq = nextRamq;
        if (nextFirst) identityPatch.patientFirstName = nextFirst;
        if (nextLast) identityPatch.patientLastName = nextLast;
        if (nextPhone) identityPatch.patientPhone = nextPhone;
        if (Object.keys(identityPatch).length) {
          const rxKey = String(f.rxNumber ?? nextRx ?? '').trim().toLowerCase();
          for (const sib of [...this.followUps.values()]) {
            if (sib.id === f.id || sib.status !== 'pending') continue;
            const sameSeries = Boolean(f.legacySeriesId && sib.legacySeriesId === f.legacySeriesId);
            const sameRxWithoutRamq = Boolean(rxKey && String(sib.rxNumber ?? '').trim().toLowerCase() === rxKey && !sib.patientRamq);
            if (!sameSeries && !sameRxWithoutRamq) continue;
            await this.appendEvent('followup.update', sib.id, { id: sib.id, ...identityPatch });
            updatedSiblings += 1;
          }
        }
      }
      return { ok: true, followUp: clone(this.followUps.get(f.id)), updatedSiblings };
    }

    if (action === 'pharmacy-followups-import-legacy') {
      let parsed;
      try {
        parsed = parseLegacyReclamacieSuivis(body.text, {
          fileName: body.fileName,
          pendingOnly: body.pendingOnly === true,
          now,
        });
      } catch (err) {
        return { ok: false, code: 'import-invalid', message: err?.message || 'Fichier de suivis invalide.' };
      }

      const existingIds = new Set(this.followUps.keys());
      const existingImportKeys = new Set();
      const existingContentKeys = new Set();
      for (const existing of this.followUps.values()) {
        if (existing.legacyImportKey) existingImportKeys.add(String(existing.legacyImportKey).toLowerCase());
        existingContentKeys.add(followUpContentKey(existing));
      }

      const newFollowUps = [];
      let duplicateCount = 0;
      let pendingToImport = 0;
      let completedToImport = 0;
      let missingRamqPending = 0;

      for (const occ of parsed.occurrences) {
        const deterministicHex = await this.crypto.sha256Hex(`${LEGACY_SUIVIS_SOURCE}:${occ.legacyImportKey}`);
        const id = deterministicHex.slice(0, 32);
        if (existingIds.has(id) || existingImportKeys.has(occ.legacyImportKey) || existingContentKeys.has(occ.contentKey)) {
          duplicateCount += 1;
          continue;
        }
        existingIds.add(id);
        existingImportKeys.add(occ.legacyImportKey);
        existingContentKeys.add(occ.contentKey);
        const { contentKey: _contentKey, ...record } = occ;
        newFollowUps.push({ id, ...record });
        if (record.status === 'pending') {
          pendingToImport += 1;
          if (!record.patientRamq) missingRamqPending += 1;
        } else {
          completedToImport += 1;
        }
      }

      if (body.preview === true) {
        return {
          ok: true,
          preview: true,
          format: parsed.format,
          sourceEntries: parsed.sourceEntries,
          totalOccurrences: parsed.occurrences.length,
          toImport: newFollowUps.length,
          pendingToImport,
          completedToImport,
          duplicateCount,
          skippedInvalid: parsed.skippedInvalid,
          filteredCompleted: parsed.filteredCompleted,
          missingRamqPending,
        };
      }

      if (body.confirm !== true) {
        return { ok: false, code: 'import-unconfirmed', message: 'Confirmation explicite requise.' };
      }

      const CHUNK_SIZE = 100;
      for (let i = 0; i < newFollowUps.length; i += CHUNK_SIZE) {
        await this.appendEvent('followup.upsert', null, { followUps: newFollowUps.slice(i, i + CHUNK_SIZE) });
      }
      if (newFollowUps.length >= 20) {
        await this.compactNow({ quiet: true });
      }
      return {
        ok: true,
        format: parsed.format,
        sourceEntries: parsed.sourceEntries,
        imported: newFollowUps.length,
        pendingImported: pendingToImport,
        completedImported: completedToImport,
        duplicateCount,
        skippedInvalid: parsed.skippedInvalid,
        filteredCompleted: parsed.filteredCompleted,
        missingRamqPending,
        totalFollowUps: this.followUps.size,
      };
    }

    if (action === 'pharmacy-clinical-doc-attach') {
      const rawTargetKind = String(
        body.targetKind ?? body.targetType ?? body.recordKind
        ?? (typeof body.target === 'string' ? body.target : ''),
      ).trim().toLowerCase();
      const normalizedTargetKind = rawTargetKind === 'case' ? 'consultation' : rawTargetKind;
      let targetKind = normalizedTargetKind === 'followup' || (!normalizedTargetKind && (body.followupId || body.followUpId))
        ? 'followup'
        : 'consultation';
      let targetId = cleanStr(
        targetKind === 'followup'
          ? (body.targetId ?? body.followupId ?? body.followUpId ?? body.recordId ?? body.id)
          : (body.targetId ?? body.caseId ?? body.recordId ?? body.id),
        80,
      );
      let target = targetKind === 'followup' ? this.followUps.get(targetId) : this.cases.get(targetId);
      if (!target && targetId) {
        const altKind = targetKind === 'followup' ? 'consultation' : 'followup';
        const altTarget = altKind === 'followup' ? this.followUps.get(targetId) : this.cases.get(targetId);
        if (altTarget) {
          targetKind = altKind;
          target = altTarget;
        }
      }
      if (!target) return { ok: false, code: 'request-unavailable' };
      const existingList = targetKind === 'followup'
        ? (Array.isArray(target.attachedDocs) ? target.attachedDocs : [])
        : (Array.isArray(target.clinical?.attachedDocs) ? target.clinical.attachedDocs : []);
      const rawDoc = isObj(body.doc) ? body.doc : body;
      const requestedId = cleanStr(rawDoc.id ?? body.docId, 64);
      const existing = requestedId ? (existingList.find((item) => item && item.id === requestedId) ?? null) : null;
      if (!existing && existingList.length >= MAX_ATTACHED_CLINICAL_DOCS) {
        return { ok: false, code: 'doc-quota' };
      }
      const actor = this.currentActorMeta?.() ?? null;
      const nowTs = Date.now();
      const defaultSource = targetKind === 'followup'
        ? 'followup'
        : (rawDoc.source === 'tools' || body.source === 'tools' ? 'tools' : 'consultation');
      const normalized = normalizeClinicalDocSnapshot(
        {
          ...rawDoc,
          kind: rawDoc.kind ?? body.kind,
          id: existing?.id || requestedId || `doc-${randomHex(8)}`,
          createdAt: existing?.createdAt ?? rawDoc.createdAt ?? nowTs,
          updatedAt: nowTs,
          source: existing?.source || rawDoc.source || body.source,
          createdBy: actor?.name || existing?.createdBy || rawDoc.createdBy,
          createdByLicense: actor?.licenseNumber || existing?.createdByLicense || rawDoc.createdByLicense,
        },
        actor,
        { defaultSource, fallbackTs: nowTs, fallbackId: `doc-${randomHex(8)}` },
      );
      normalized.updatedAt = Math.max(nowTs, normalized.createdAt);
      await this.appendEvent(
        targetKind === 'followup' ? 'followup.doc.attach' : 'case.doc.attach',
        targetId,
        { id: targetId, doc: normalized, detail: `clinical-doc-attach:${normalized.kind}` },
      );
      const savedList = targetKind === 'followup'
        ? (this.followUps.get(targetId)?.attachedDocs ?? [])
        : (this.cases.get(targetId)?.clinical?.attachedDocs ?? []);
      const saved = savedList.find((item) => item && item.id === normalized.id) ?? normalized;
      return { ok: true, doc: clone(saved), targetKind, targetId };
    }

    if (action === 'pharmacy-clinical-doc-remove') {
      const rawTargetKind = String(
        body.targetKind ?? body.targetType ?? body.recordKind
        ?? (typeof body.target === 'string' ? body.target : ''),
      ).trim().toLowerCase();
      const normalizedTargetKind = rawTargetKind === 'case' ? 'consultation' : rawTargetKind;
      let targetKind = normalizedTargetKind === 'followup' || (!normalizedTargetKind && (body.followupId || body.followUpId))
        ? 'followup'
        : 'consultation';
      let targetId = cleanStr(
        targetKind === 'followup'
          ? (body.targetId ?? body.followupId ?? body.followUpId ?? body.recordId ?? body.id)
          : (body.targetId ?? body.caseId ?? body.recordId ?? body.id),
        80,
      );
      const docId = cleanStr(body.docId ?? body.removeDocId ?? (isObj(body.doc) ? body.doc.id : ''), 64);
      if (!docId) return { ok: false, code: 'request-invalid' };
      let target = targetId
        ? (targetKind === 'followup' ? this.followUps.get(targetId) : this.cases.get(targetId))
        : null;
      if (!target) {
        for (const f of this.followUps.values()) {
          if (Array.isArray(f?.attachedDocs) && f.attachedDocs.some((d) => d && d.id === docId)) {
            target = f;
            targetKind = 'followup';
            targetId = f.id;
            break;
          }
        }
      }
      if (!target) {
        for (const c of this.cases.values()) {
          if (Array.isArray(c?.clinical?.attachedDocs) && c.clinical.attachedDocs.some((d) => d && d.id === docId)) {
            target = c;
            targetKind = 'consultation';
            targetId = c.id;
            break;
          }
        }
      }
      if (!target) return { ok: false, code: 'request-unavailable' };
      const list = targetKind === 'followup'
        ? (Array.isArray(target.attachedDocs) ? target.attachedDocs : [])
        : (Array.isArray(target.clinical?.attachedDocs) ? target.clinical.attachedDocs : []);
      if (!list.some((d) => d && d.id === docId)) return { ok: false, code: 'doc-not-found' };
      await this.appendEvent(
        targetKind === 'followup' ? 'followup.doc.remove' : 'case.doc.remove',
        targetId,
        { id: targetId, docId, detail: 'clinical-doc-remove' },
      );
      return { ok: true, targetKind, targetId, docId };
    }

    if (action === 'pharmacy-tools-get') {
      return {
        ok: true,
        tools: clone(this.tools),
        profile: clone(this.profile),
        vaccSettings: clone(this.vaccination?.settings ?? { pharmacistName: '', licenseNumber: '' }),
      };
    }

    if (action === 'pharmacy-tools-save') {
      const prevToolsMs = Date.parse(this.tools?.updatedAt || '') || 0;
      const updatedAt = new Date(Math.max(Date.now(), prevToolsMs + 1)).toISOString();
      const delta = { updatedAt };
      const mergedInput = {
        transferRequester: this.tools.transferRequester,
        timesheet: this.tools.timesheet,
        references: this.tools.references,
        posterLabel: this.tools.posterLabel,
        updatedAt,
      };
      if (isObj(body.transferRequester)) {
        mergedInput.transferRequester = { ...this.tools.transferRequester, ...clone(body.transferRequester) };
      }
      if (isObj(body.timesheet)) {
        mergedInput.timesheet = mergeTimesheetState(this.tools.timesheet, clone(body.timesheet));
      }
      if (typeof body.posterLabel === 'string') {
        mergedInput.posterLabel = body.posterLabel;
      }
      const normalized = normalizeToolsState(mergedInput);
      if (isObj(body.transferRequester)) delta.transferRequester = normalized.transferRequester;
      if (isObj(body.timesheet)) delta.timesheet = normalized.timesheet;
      if (typeof body.posterLabel === 'string') delta.posterLabel = normalized.posterLabel;
      await this.appendEvent('tools.set', null, { tools: delta });
      return { ok: true, tools: clone(this.tools) };
    }

    if (action === 'pharmacy-references') {
      return {
        ok: true,
        references: this.tools.references.map(({ dataUrl, ...meta }) => ({ ...meta, hasFile: Boolean(dataUrl) })),
      };
    }

    if (action === 'pharmacy-reference-file') {
      const ref = this.tools.references.find((item) => item.id === cleanStr(body.id, 48));
      if (!ref) return { ok: false, code: 'reference-not-found' };
      return {
        ok: true,
        dataUrl: ref.dataUrl,
        mimeType: ref.mimeType,
        fileName: ref.fileName,
      };
    }

    if (action === 'pharmacy-reference-add') {
      const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
      const match = /^data:([a-z0-9.+/-]+);base64,/i.exec(dataUrl);
      if (!match || !REFERENCE_MIME_TYPES.has(match[1].toLowerCase())) {
        return { ok: false, code: 'request-invalid' };
      }
      if (dataUrl.length > MAX_REFERENCE_DATA_URL) return { ok: false, code: 'request-invalid' };
      if (this.tools.references.length >= MAX_TOOL_REFERENCES) return { ok: false, code: 'reference-quota' };
      const title = cleanStr(body.title, 160) || cleanStr(body.fileName, 160) || 'Référence';
      const nextRef = normalizeToolReferences([{
        id: randomHex(8),
        title,
        authority: cleanStr(body.authority, 100),
        summary: cleanStr(body.summary, 300),
        fileName: cleanStr(body.fileName, 200),
        mimeType: match[1].toLowerCase(),
        dataUrl,
        size: Math.round((dataUrl.length * 3) / 4),
        addedAt: new Date().toISOString(),
      }]);
      if (!nextRef.length) return { ok: false, code: 'request-invalid' };
      const updatedAt = new Date().toISOString();
      await this.appendEvent('tools.set', null, {
        tools: { references: nextRef, referencesMode: 'merge', updatedAt },
      });
      return { ok: true, reference: { ...nextRef[0], dataUrl: undefined, hasFile: true } };
    }

    if (action === 'pharmacy-reference-remove') {
      const id = cleanStr(body.id, 48);
      const references = this.tools.references.filter((item) => item.id !== id);
      if (references.length === this.tools.references.length) return { ok: false, code: 'reference-not-found' };
      await this.appendEvent('tools.set', null, {
        tools: { removeReferenceIds: [id], updatedAt: new Date().toISOString() },
      });
      return { ok: true };
    }

    if (action === 'pharmacy-chat-get') {
      return {
        ok: true,
        chat: clone(this.chat),
        staffRoster: this.listStaffMembers(),
        activeActor: this.currentActorMeta(),
        deviceId: this.deviceId,
        vaultId: this.meta?.vaultId ?? '',
        adapterKind: this.adapter?.kind ?? 'local',
      };
    }

    if (action === 'pharmacy-chat-tab-save') {
      const requestedId = cleanStr(body.id, 48);
      const existing = requestedId ? (this.chat.tabs.find((t) => t.id === requestedId) ?? null) : null;
      if (!existing && this.chat.tabs.length >= MAX_CHAT_TABS) {
        return { ok: false, code: 'chat-tab-quota' };
      }
      const nextTitle = Object.hasOwn(body, 'title')
        ? cleanStr(body.title, 80)
        : (existing?.title ?? '');
      if (!nextTitle) return { ok: false, code: 'chat-tab-title-required' };
      const tabId = existing?.id || requestedId || `tab-${randomHex(6)}`;
      const prevUpdated = Number(existing?.updatedAt) || 0;
      const nowTs = Math.max(Date.now(), prevUpdated + 1);
      const clearPin = Boolean(body.clearPinnedLink);
      let nextPinned = existing?.pinnedLink ?? null;
      if (clearPin) {
        nextPinned = null;
      } else if (Object.hasOwn(body, 'pinnedLink')) {
        const normPin = normalizeChatLink(body.pinnedLink);
        if (body.pinnedLink && !normPin) return { ok: false, code: 'chat-link-invalid' };
        nextPinned = normPin ? { ...normPin, pinnedAt: nowTs, pinnedBy: cleanStr(body.pinnedBy, 120) || normPin.pinnedBy } : null;
      }
      const tab = normalizeChatTab({
        id: tabId,
        title: nextTitle,
        archived: Object.hasOwn(body, 'archived') ? Boolean(body.archived) : Boolean(existing?.archived),
        pinnedLink: nextPinned,
        createdAt: existing?.createdAt || nowTs,
        updatedAt: nowTs,
        createdBy: existing?.createdBy || cleanStr(body.createdBy, 120),
      });
      await this.appendEvent('chat.tab.upsert', tab.id, { tab, ...(clearPin ? { clearPinnedLink: true } : {}) });
      const saved = this.chat.tabs.find((t) => t.id === tab.id) ?? tab;
      return { ok: true, tab: clone(saved), chat: clone(this.chat) };
    }

    if (action === 'pharmacy-chat-message-add') {
      const tabId = cleanStr(body.tabId, 48) || DEFAULT_CHAT_TAB_ID;
      const tab = this.chat.tabs.find((t) => t.id === tabId);
      if (!tab) return { ok: false, code: 'chat-tab-not-found' };
      if (tab.archived) return { ok: false, code: 'chat-tab-archived' };
      // When a Pharmasoins staff session is active, stamp author strictly from the logged-in session for traceability.
      const activeActor = this.currentActorMeta?.() ?? null;
      const senderName = cleanStr(activeActor?.name || body.senderName, 120);
      if (!senderName) return { ok: false, code: 'chat-sender-required' };
      const senderRole = activeActor?.name ? (activeActor.role || '') : body.senderRole;
      const senderStaffId = activeActor?.id || body.senderStaffId;
      const msgTs = Math.max(Date.now(), (this._lastChatMsgTs ?? 0) + 1);
      const dueDate = normalizeChatDueDate(body.dueDate);
      const isTask = Object.hasOwn(body, 'isTask') ? Boolean(body.isTask) : Boolean(dueDate);
      const message = normalizeChatMessage({
        id: `msg-${randomHex(8)}`,
        tabId,
        senderName,
        senderRole,
        senderStaffId,
        senderSessionId: body.senderSessionId,
        senderDeviceId: this.deviceId,
        text: body.text,
        format: body.format,
        gif: body.gif,
        links: body.links,
        urgent: Boolean(body.urgent),
        assigneeRole: body.assigneeRole,
        dueDate,
        shiftSlot: dueDate ? body.shiftSlot : '',
        isTask,
        taskStatus: isTask ? (body.taskStatus || 'todo') : '',
        createdAt: msgTs,
        updatedAt: msgTs,
      });
      if (!message) return { ok: false, code: 'chat-message-empty' };
      await this.appendEvent('chat.message.add', message.id, { message });
      return { ok: true, message: clone(message), chat: clone(this.chat) };
    }

    if (action === 'pharmacy-chat-message-update') {
      const msgId = cleanStr(body.id, 64);
      const existing = this.chat.messages.find((m) => m.id === msgId);
      if (!existing) return { ok: false, code: 'chat-message-not-found' };
      const nowTs = Math.max(Date.now(), (existing.updatedAt || existing.createdAt || 0) + 1);
      const nextStatusRaw = Object.hasOwn(body, 'taskStatus') ? cleanStr(body.taskStatus, 16).toLowerCase() : '';
      if (nextStatusRaw && !CHAT_TASK_STATUSES.has(nextStatusRaw)) {
        return { ok: false, code: 'chat-task-status-invalid' };
      }
      if (Object.hasOwn(body, 'dueDate') && body.dueDate && !normalizeChatDueDate(body.dueDate)) {
        return { ok: false, code: 'chat-due-date-invalid' };
      }
      const nextDueDate = Object.hasOwn(body, 'dueDate') ? normalizeChatDueDate(body.dueDate) : (existing.dueDate || '');
      const nextIsTask = Object.hasOwn(body, 'isTask')
        ? Boolean(body.isTask)
        : (existing.isTask || Boolean(nextDueDate && !existing.dueDate));
      const resolvedStatus = nextStatusRaw || (nextIsTask ? (existing.taskStatus || 'todo') : '');
      const activeActor = this.currentActorMeta?.() ?? null;
      const stampedCompletedBy = cleanStr(activeActor?.name || body.completedBy, 120);
      const patch = {
        id: msgId,
        ...(Object.hasOwn(body, 'text') ? { text: cleanMultiline(body.text, 2000) } : {}),
        ...(Object.hasOwn(body, 'format') ? { format: normalizeChatFormat(body.format) } : {}),
        isTask: nextIsTask,
        taskStatus: resolvedStatus,
        urgent: Object.hasOwn(body, 'urgent') ? Boolean(body.urgent) : existing.urgent,
        assigneeRole: Object.hasOwn(body, 'assigneeRole') ? body.assigneeRole : existing.assigneeRole,
        dueDate: nextDueDate,
        shiftSlot: nextDueDate
          ? (Object.hasOwn(body, 'shiftSlot') ? cleanStr(body.shiftSlot, 16).toLowerCase() : (existing.shiftSlot || ''))
          : '',
        taskCompletedBy: resolvedStatus === 'done'
          ? (nextStatusRaw === 'done' ? stampedCompletedBy : (existing.taskCompletedBy || stampedCompletedBy))
          : '',
        taskCompletedAt: resolvedStatus === 'done'
          ? (nextStatusRaw === 'done' ? nowTs : (existing.taskCompletedAt || nowTs))
          : 0,
        updatedAt: nowTs,
      };
      await this.appendEvent('chat.message.update', msgId, patch);
      const saved = this.chat.messages.find((m) => m.id === msgId) ?? existing;
      return { ok: true, message: clone(saved), chat: clone(this.chat) };
    }

    if (action === 'pharmacy-chat-message-react') {
      const msgId = cleanStr(body.id, 64);
      const existing = this.chat.messages.find((m) => m.id === msgId);
      if (!existing) return { ok: false, code: 'chat-message-not-found' };
      const emoji = normalizeChatReactionEmoji(body.emoji);
      if (!emoji) return { ok: false, code: 'chat-reaction-invalid' };
      const activeActor = this.currentActorMeta?.() ?? null;
      const userName = cleanStr(activeActor?.name || body.userName, 120);
      if (!userName) return { ok: false, code: 'chat-sender-required' };
      const userKey = cleanStr(activeActor?.id || body.userKey || userName, 64).toLowerCase();
      const nowTs = Math.max(Date.now(), (existing.updatedAt || existing.createdAt || 0) + 1);
      await this.appendEvent('chat.message.react', msgId, {
        id: msgId,
        emoji,
        userKey,
        userName,
        updatedAt: nowTs,
      });
      const saved = this.chat.messages.find((m) => m.id === msgId) ?? existing;
      return { ok: true, message: clone(saved), chat: clone(this.chat) };
    }

    if (action === 'pharmacy-chat-message-delete') {
      const msgId = cleanStr(body.id, 64);
      if (!msgId) return { ok: false, code: 'chat-message-not-found' };
      await this.appendEvent('chat.message.delete', msgId, { id: msgId });
      return { ok: true, chat: clone(this.chat) };
    }

    if (action === 'pharmacy-chat-sticky-save') {
      const existingId = cleanStr(body.id, 64);
      const existing = existingId ? (this.chat.stickies || []).find((s) => s.id === existingId) : null;
      if (!existing && (this.chat.stickies || []).length >= MAX_CHAT_STICKIES) {
        return { ok: false, code: 'chat-sticky-quota' };
      }
      const activeActor = this.currentActorMeta?.() ?? null;
      const nowTs = Math.max(Date.now(), (existing?.updatedAt || 0) + 1);
      const sticky = normalizeChatSticky({
        id: existing?.id || `stk-${randomHex(6)}`,
        text: body.text,
        color: body.color || existing?.color || 'amber',
        authorName: cleanStr(activeActor?.name || body.authorName, 120) || existing?.authorName || '',
        authorRole: (activeActor?.name ? (activeActor.role || '') : body.authorRole) || existing?.authorRole || '',
        createdAt: existing?.createdAt || nowTs,
        updatedAt: nowTs,
      });
      if (!sticky) return { ok: false, code: 'chat-sticky-empty' };
      await this.appendEvent('chat.sticky.upsert', sticky.id, { sticky });
      return { ok: true, sticky: clone(sticky), chat: clone(this.chat) };
    }

    if (action === 'pharmacy-chat-sticky-delete') {
      const sid = cleanStr(body.id, 64);
      if (!sid) return { ok: false, code: 'chat-sticky-not-found' };
      await this.appendEvent('chat.sticky.delete', sid, { id: sid });
      return { ok: true, chat: clone(this.chat) };
    }

    if (action === 'pharmacy-chat-link-options') {
      const consultations = [...this.cases.values()]
        .filter((c) => c && !this.deletedCaseIds.has(c.id))
        .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
        .slice(0, 150)
        .map((c) => {
          const idLayer = c.form?.identity ?? {};
          const patientName = cleanStr(idLayer.fullName || `${idLayer.firstName ?? ''} ${idLayer.lastName ?? ''}`, 80)
            || cleanStr(c.caseCode, 40)
            || 'Consultation';
          const cat = categoryOf(c).label;
          const reason = cleanStr(c.form?.answers?.reason ?? '', 70);
          const dateLabel = c.createdAt ? new Date(c.createdAt).toISOString().slice(0, 10) : '';
          return {
            kind: 'consultation',
            subKind: '',
            recordId: c.id,
            caseId: c.id,
            label: patientName,
            meta: [cat, reason, dateLabel, c.status].filter(Boolean).join(' · '),
            status: c.status || '',
            urgency: c.urgency || 'non-urgent',
            updatedAt: Number(c.updatedAt ?? c.createdAt) || 0,
          };
        });

      const followups = [...this.followUps.values()]
        .filter((fu) => fu && (!fu.caseId || !this.deletedCaseIds.has(fu.caseId)))
        .sort((a, b) => {
          const aPend = a.status === 'pending' ? 0 : 1;
          const bPend = b.status === 'pending' ? 0 : 1;
          if (aPend !== bPend) return aPend - bPend;
          return String(a.dueOn || '9999-12-31').localeCompare(String(b.dueOn || '9999-12-31'));
        })
        .slice(0, 150)
        .map((fu) => {
          const name = cleanStr(`${fu.patientFirstName ?? ''} ${fu.patientLastName ?? ''}`, 80)
            || (fu.rxNumber ? `Rx ${cleanStr(fu.rxNumber, 40)}` : '')
            || (fu.rxRef ? `Réf. ${cleanStr(fu.rxRef, 40)}` : '')
            || 'Suivi clinique';
          return {
            kind: 'followup',
            subKind: '',
            recordId: fu.id,
            caseId: fu.caseId || '',
            label: name,
            meta: [fu.actType, fu.dueOn, fu.status, fu.urgency].filter(Boolean).join(' · '),
            status: fu.status || '',
            dueOn: fu.dueOn || '',
          };
        });

      const vaccAppts = Object.values(this.vaccination?.appointments ?? {})
        .filter((rec) => rec && !rec.deleted)
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.time || '').localeCompare(String(a.time || '')))
        .slice(0, 100)
        .map((rec) => {
          const activeVacc = Object.entries(rec.vaccines ?? {})
            .filter(([, on]) => Boolean(on))
            .map(([k]) => (k === 'other' ? (cleanStr(rec.otherVaccine, 40) || 'Autre') : k));
          return {
            kind: 'vaccination',
            subKind: 'appointment',
            recordId: rec.id,
            caseId: '',
            label: cleanStr(rec.name, 80) || 'Vaccination',
            meta: [[rec.date, rec.time].filter(Boolean).join(' '), activeVacc.join(', '), rec.status].filter(Boolean).join(' · '),
            status: rec.status || '',
          };
        });

      const vaccInterests = Object.values(this.vaccination?.interests ?? {})
        .filter((rec) => rec && !rec.deleted)
        .slice(0, 50)
        .map((rec) => {
          const activeVacc = Object.entries(rec.vaccines ?? {})
            .filter(([, on]) => Boolean(on))
            .map(([k]) => (k === 'other' ? (cleanStr(rec.otherVaccine, 40) || 'Autre') : k));
          return {
            kind: 'vaccination',
            subKind: 'interest',
            recordId: rec.id,
            caseId: '',
            label: cleanStr(rec.name, 80) || 'Intérêt pour la vaccination',
            meta: ['Liste d’intérêt', activeVacc.join(', '), rec.status].filter(Boolean).join(' · '),
            status: rec.status || '',
          };
        });

      return {
        ok: true,
        items: {
          consultations,
          followups,
          vaccinations: [...vaccAppts, ...vaccInterests],
        },
      };
    }

    if (typeof action === 'string' && action.startsWith('pharmacy-vaccination-')) {
      return await this.dispatchVaccination(action, payload);
    }

    if (action === 'pharmacy-signout') {
      this.lock('signout');
      return { ok: true };
    }

    return { ok: false, code: 'action-unsupported' };
  }

  async appendVaccDiff(before, after, entityId = null) {
    const delta = { manifestUpdatedAt: after.manifestUpdatedAt };
    if (after.settingsUpdatedAt !== before.settingsUpdatedAt
        || JSON.stringify(after.settings) !== JSON.stringify(before.settings)) {
      delta.settings = after.settings;
      delta.settingsUpdatedAt = after.settingsUpdatedAt;
    }
    const apptDiff = {};
    for (const [id, rec] of Object.entries(after.appointments)) {
      const prev = before.appointments[id];
      if (!prev || Number(prev.revision) !== Number(rec.revision) || Boolean(prev.deleted) !== Boolean(rec.deleted)
          || prev.updatedAt !== rec.updatedAt || JSON.stringify(prev.vaccineDetails) !== JSON.stringify(rec.vaccineDetails)) {
        apptDiff[id] = rec;
      }
    }
    if (Object.keys(apptDiff).length) delta.appointments = apptDiff;
    const intDiff = {};
    for (const [id, rec] of Object.entries(after.interests)) {
      const prev = before.interests[id];
      if (!prev || Number(prev.revision) !== Number(rec.revision) || Boolean(prev.deleted) !== Boolean(rec.deleted)
          || prev.status !== rec.status || prev.updatedAt !== rec.updatedAt
          || JSON.stringify(prev.vaccineDetails) !== JSON.stringify(rec.vaccineDetails)) {
        intDiff[id] = rec;
      }
    }
    if (Object.keys(intDiff).length) delta.interests = intDiff;
    await this.appendEvent('vacc.sync', entityId, delta);
  }

  async commitVaccinationSnapshot(nextState) {
    if (this.locked) throw new Error('vault-locked');
    this.touchActivity();
    const nextVacc = normalizeVaccSnapshot(nextState);
    const nextRevision = this.revision + 1;
    const snapshotId = randomHex(8);
    const snap = {
      ...this.exportPlainState({ snapshotId, restoredAt: this.restoredAt }),
      revision: nextRevision,
      vaccination: clone(nextVacc),
    };
    const sealedSnap = await this.crypto.sealSnapshot(this.vmk, this.meta.vaultId, snap);
    this.setStatus('syncing');
    try {
      await this.adapter.writeLatestSnapshot(sealedSnap);
    } catch (err) {
      this.setStatus('synced');
      throw err;
    }
    this.vaccination = nextVacc;
    this.revision = nextRevision;
    this.loadedSnapshotId = snapshotId;
    this.uncompactedCount = 0;
    this.snapshotCreatedAt = snap.createdAt;
    await this.appendEvent('snapshot.restore', null, {
      targetRevision: nextRevision,
      snapshotId,
      scope: 'vaccination',
    });
    this.onChange?.({ reason: 'restore', local: true, received: [] });
  }

  async dispatchVaccination(action, payload) {
    if (action === 'pharmacy-vaccination-backup-status') {
      return { ok: true, configured: true, encryptedAtRest: true, legacyImportSupported: true };
    }
    if (!this.vaccDomain && typeof globalThis.location?.protocol === 'string'
        && globalThis.location.protocol.startsWith('http')) {
      const mods = await defaultBrowserModules();
      this.vaccDomain = mods.vaccDomain ?? null;
    }
    if (!this.vaccDomain?.VaccinationMemoryStore) {
      return { ok: false, code: 'unavailable', message: 'Module de vaccination indisponible.' };
    }
    const body = isObj(payload) ? payload : {};
    const hasBody = isObj(payload) && Object.keys(payload).length > 0;
    try {
      const store = new this.vaccDomain.VaccinationMemoryStore(this.meta.vaultId, clone(this.vaccination));
      const before = store.toPlainState();

      if (action === 'pharmacy-vaccination-bootstrap') {
        return { ok: true, ...store.bootstrap() };
      }
      if (action === 'pharmacy-vaccination-manifest') {
        return { ok: true, ...store.getManifest() };
      }
      if (action === 'pharmacy-vaccination-settings') {
        if (!hasBody || (payload.settings === undefined && payload.baseUpdatedAt === undefined)) {
          return { ok: true, ...store.getSettings() };
        }
        const res = store.putSettings(body.settings, body.baseUpdatedAt);
        await this.appendVaccDiff(before, store.toPlainState(), 'settings');
        return { ok: true, ...res };
      }
      if (action === 'pharmacy-vaccination-appointment-save') {
        const appointment = body.appointment ?? body;
        const id = String(body.id || appointment?.id || '');
        const expected = parseVaccRevision(body.baseRevision ?? appointment?.revision ?? 0);
        if (!id || expected === null) {
          return { ok: false, code: 'bad_request', message: 'Identifiant ou révision invalide' };
        }
        let link = null;
        if (body.interestId !== undefined && body.interestId !== null && body.interestId !== '') {
          if (typeof body.interestId !== 'string' || body.interestId.length > 100) {
            return { ok: false, code: 'bad_request', message: 'Identifiant de liste d’attente invalide' };
          }
          const interestRevision = parseVaccRevision(body.interestRevision);
          if (interestRevision === null) {
            return { ok: false, code: 'bad_request', message: 'Révision de la liste d’attente requise et valide' };
          }
          link = { id: body.interestId, expectedRevision: interestRevision };
        }
        const res = store.putAppointment(appointment, id, expected, link);
        await this.appendVaccDiff(before, store.toPlainState(), id);
        return { ok: true, ...res };
      }
      if (action === 'pharmacy-vaccination-appointment-delete') {
        const id = String(body.id || '');
        const expected = parseVaccRevision(body.baseRevision);
        if (!id || expected === null) {
          return { ok: false, code: 'bad_request', message: 'Identifiant ou révision invalide' };
        }
        const res = store.deleteAppointment(id, expected);
        await this.appendVaccDiff(before, store.toPlainState(), id);
        return { ok: true, ...res };
      }
      if (action === 'pharmacy-vaccination-shingrix-second') {
        const id = String(body.id || '');
        const expected = parseVaccRevision(body.baseRevision);
        if (!id || expected === null) {
          return { ok: false, code: 'bad_request', message: 'Identifiant ou révision invalide' };
        }
        const res = store.scheduleShingrixSecondDose(id, expected);
        await this.appendVaccDiff(before, store.toPlainState(), id);
        return { ok: true, ...res };
      }
      if (action === 'pharmacy-vaccination-return-interest') {
        const id = String(body.id || '');
        const expected = parseVaccRevision(body.baseRevision);
        if (!id || expected === null) {
          return { ok: false, code: 'bad_request', message: 'Identifiant ou révision invalide' };
        }
        if (body.interestId !== undefined && (typeof body.interestId !== 'string' || !body.interestId || body.interestId.length > 100)) {
          return { ok: false, code: 'bad_request', message: 'Identifiant de liste d’attente invalide' };
        }
        const interestRevision = body.interestRevision === undefined ? undefined : parseVaccRevision(body.interestRevision);
        if (interestRevision === null) {
          return { ok: false, code: 'bad_request', message: 'Révision de la liste d’attente invalide' };
        }
        const res = store.returnAppointmentToInterest(body.appointment ?? body, id, expected, {
          id: body.interestId,
          expectedRevision: interestRevision,
        });
        await this.appendVaccDiff(before, store.toPlainState(), id);
        return { ok: true, ...res };
      }
      if (action === 'pharmacy-vaccination-interest-save') {
        const interest = body.interest ?? body;
        const id = String(body.id || interest?.id || '');
        const expected = parseVaccRevision(body.baseRevision ?? interest?.revision ?? 0);
        if (!id || expected === null) {
          return { ok: false, code: 'bad_request', message: 'Identifiant ou révision invalide' };
        }
        const res = store.putInterest(interest, id, expected);
        await this.appendVaccDiff(before, store.toPlainState(), id);
        return { ok: true, ...res };
      }
      if (action === 'pharmacy-vaccination-interest-delete') {
        const id = String(body.id || '');
        const expected = parseVaccRevision(body.baseRevision);
        if (!id || expected === null) {
          return { ok: false, code: 'bad_request', message: 'Identifiant ou révision invalide' };
        }
        const res = store.deleteInterest(id, expected);
        await this.appendVaccDiff(before, store.toPlainState(), id);
        return { ok: true, ...res };
      }
      if (action === 'pharmacy-vaccination-bulk-review') {
        const res = store.bulkReviewPreImmunization(body);
        await this.commitVaccinationSnapshot(store.toPlainState());
        return { ok: true, ...res };
      }
      if (action === 'pharmacy-vaccination-backup-export') {
        const exportData = store.exportPayload();
        const sealed = await this.crypto.sealSnapshot(this.vmk, this.meta.vaultId, {
          revision: 0,
          createdAt: exportData.exportedAt || new Date().toISOString(),
          payload: exportData,
        });
        const stamp = String(exportData.exportedAt || new Date().toISOString()).replace(/[:.]/g, '-');
        return {
          ok: true,
          filename: `vaccination-${this.meta.vaultId.slice(0, 12)}-${stamp}.json`,
          envelope: { format: VACC_BACKUP_FORMAT, version: 1, cipher: sealed },
        };
      }
      if (action === 'pharmacy-vaccination-backup-restore') {
        const envObj = body.envelope;
        let restorePayload = null;
        let isLegacyReclamacie = false;
        let sourcePharmacyId = null;
        if (isObj(envObj) && envObj.format === VACC_BACKUP_FORMAT && envObj.version === 1 && isObj(envObj.cipher)) {
          try {
            const opened = await this.crypto.openSnapshot(this.vmk, this.meta.vaultId, envObj.cipher);
            restorePayload = opened?.payload;
            if (!isObj(restorePayload)) throw new Error('invalid');
          } catch {
            return { ok: false, code: 'backup-invalid', message: 'Sauvegarde chiffrée invalide ou créée pour une autre pharmacie.' };
          }
        } else if (isObj(envObj)
          && envObj.backupType === this.vaccDomain.LEGACY_BACKUP_TYPE
          && envObj.backupVersion === this.vaccDomain.BACKUP_VERSION) {
          restorePayload = envObj;
          isLegacyReclamacie = true;
          sourcePharmacyId = typeof envObj.pharmacyId === 'string' ? envObj.pharmacyId.trim() : '';
        } else {
          return {
            ok: false,
            code: 'backup-invalid',
            message: 'Sauvegarde invalide : fournissez une sauvegarde chiffrée Pharmasoins ou un export JSON Réclamacie.',
          };
        }
        const replace = body.replace === true;
        store.validateBackupPayload(restorePayload, {
          replace,
          allowLegacyType: true,
          allowCrossPharmacy: isLegacyReclamacie,
        });
        if (body.preview === true) {
          return {
            ok: true,
            preview: true,
            format: isLegacyReclamacie ? 'reclamacie-legacy' : VACC_BACKUP_FORMAT,
            legacyReclamacie: isLegacyReclamacie,
            sourcePharmacyId: isLegacyReclamacie ? sourcePharmacyId : null,
            appointments: restorePayload.appointments.length,
            interests: restorePayload.interests.length,
            vaccineLots: Array.isArray(restorePayload.settings?.vaccineLots) ? restorePayload.settings.vaccineLots.length : 0,
            exportedAt: typeof restorePayload.exportedAt === 'string' ? restorePayload.exportedAt : null,
          };
        }
        if (body.confirm !== true) {
          return { ok: false, code: 'restore-unconfirmed', message: 'Confirmation explicite requise.' };
        }
        const res = store.importPayload(restorePayload, {
          replace,
          allowLegacyType: true,
          allowCrossPharmacy: isLegacyReclamacie,
        });
        await this.commitVaccinationSnapshot(store.toPlainState());
        return {
          ok: true,
          ...res,
          legacyReclamacie: isLegacyReclamacie,
          sourcePharmacyId: isLegacyReclamacie ? sourcePharmacyId : null,
          exportedAt: typeof restorePayload.exportedAt === 'string' ? restorePayload.exportedAt : null,
        };
      }
      return { ok: false, code: 'action-unsupported' };
    } catch (error) {
      return mapVaccError(error);
    }
  }
}
