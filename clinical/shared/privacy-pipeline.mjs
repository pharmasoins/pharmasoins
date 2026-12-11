// Local-first privacy pipeline shared by the consultation UI, the relay browser client and the
// static /relay/v1/*.js copies. It is pure ESM with no Node built-ins and no relative imports so the
// exact same file can run in Cloudflare Workers, Node.js and browsers.
//
// The pipeline has two halves:
//   1. Outbound scrubbing — remove direct identifiers from any text sent to an inference provider.
//   2. Local rehydration — keep the identifiers client-side and optionally rebuild a local note header.

export const LOCAL_IDENTIFIER_FIELDS = Object.freeze([
  'firstName',
  'lastName',
  'fullName',
  'nam',
  'ramq',
  'dob',
  'dateOfBirth',
  'birthdate',
  'phone',
  'email',
  'address',
  'street',
  'postalCode',
  'prescriberName',
  'clinicName',
]);

const LOCAL_IDENTIFIER_FIELD_SET = new Set(LOCAL_IDENTIFIER_FIELDS);

// Generic place words that must never become a redaction token on their own: they appear in nearly
// every Quebec address and pharmacy note, so scrubbing them would destroy clinical context.
const STOP_WORDS = new Set([
  'rue',
  'avenue',
  'ave',
  'boulevard',
  'boul',
  'chemin',
  'rang',
  'route',
  'place',
  'montreal',
  'quebec',
  'laval',
  'longueuil',
  'gatineau',
  'sherbrooke',
  'canada',
  'saint',
  'sainte',
]);

// Lowercase base letter -> every common French accented variant. The `i` flag covers uppercase.
const ACCENT_VARIANTS = {
  a: 'aàâäáãå',
  c: 'cç',
  e: 'eéèêë',
  i: 'iíìîï',
  o: 'oóòôöõ',
  u: 'uúùûü',
  n: 'nñ',
  y: 'yýÿ',
};

const QUOTE_VARIANTS = "'’‘`";

// Hard identifier patterns, applied in this exact order after the known-identifier pass. Each match
// increments redactionCount so callers can audit how much was removed.
const PATTERN_RULES = [
  [/\b[A-Z]{4}\s?\d{4}\s?\d{4}\b/gi, '[REDACTED_NAM]'], // Quebec NAM (RAMQ number)
  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]'],
  [/\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}\b/g, '[REDACTED_PHONE]'],
  [/\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][ -]?\d[ABCEGHJ-NPRSTV-Z]\d\b/gi, '[REDACTED_POSTAL]'],
  [/\b(?:19|20)\d{2}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])\b/g, '[REDACTED_DATE]'],
  [/\b(?:0?[1-9]|[12]\d|3[01])[-/.](?:0?[1-9]|1[0-2])[-/.](?:19|20)\d{2}\b/g, '[REDACTED_DATE]'],
  [
    /(?<![\p{L}\p{N}])\d{1,5}(?:\s*-\s*\d{1,5})?\s+(?:rue|avenue|ave\.?|boul\.?|boulevard|chemin|ch\.?|rang|route|place|allée|allee|côte|cote|montée|montee|street|st\.?|road|rd\.?|drive|dr\.?)\s+[\p{L}\p{N}'’.-]+(?:\s+[\p{L}\p{N}'’.-]+){0,3}(?![\p{L}\p{N}])/giu,
    '[REDACTED_ADDRESS]',
  ],
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Accent-insensitive comparison key: "Hélène" and "helene" fold to the same value.
function foldLoose(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Builds a literal token pattern that also matches French accent and quote variants, wrapped in
// Unicode-aware boundaries so "Anne" does not match inside "Annemarie".
function buildIdentifierPattern(identifier) {
  let body = '';
  for (const char of String(identifier).normalize('NFC')) {
    if (/\s/.test(char)) {
      body += '\\s+';
      continue;
    }
    const lower = char.toLowerCase();
    const base = foldLoose(lower);
    if (QUOTE_VARIANTS.includes(lower) || QUOTE_VARIANTS.includes(base)) {
      body += "['’‘`]";
      continue;
    }
    if (base === 'œ') {
      body += '(?:œ|oe)';
      continue;
    }
    if (base === 'æ') {
      body += '(?:æ|ae)';
      continue;
    }
    const variants = ACCENT_VARIANTS[base];
    if (variants && variants.length > 1) {
      body += `[${variants}]`;
      continue;
    }
    body += escapeRegExp(char);
  }
  return `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`;
}

function replaceAndCount(text, regex, replacement) {
  let count = 0;
  const scrubbedText = text.replace(regex, () => {
    count += 1;
    return replacement;
  });
  return { scrubbedText, count };
}

/**
 * Turns a DOB (ISO YYYY-MM-DD) or an age (0-120) into a coarse 5-year band.
 * Returns '' for empty or invalid input.
 */
export function ageToFiveYearBand(dobOrAge) {
  let age = null;

  if (typeof dobOrAge === 'number') {
    if (Number.isFinite(dobOrAge)) age = Math.trunc(dobOrAge);
  } else if (typeof dobOrAge === 'string') {
    const value = dobOrAge.trim();
    if (!value) return '';
    if (/^\d{1,3}$/.test(value)) {
      age = Number(value);
    } else {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      if (!match) return '';
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      const date = new Date(Date.UTC(year, month - 1, day));
      if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
      ) {
        return '';
      }
      const now = new Date();
      age =
        now.getUTCFullYear() -
        year -
        (now.getUTCMonth() + 1 < month ||
        (now.getUTCMonth() + 1 === month && now.getUTCDate() < day)
          ? 1
          : 0);
    }
  } else if (dobOrAge instanceof Date && !Number.isNaN(dobOrAge.getTime())) {
    return ageToFiveYearBand(dobOrAge.toISOString().slice(0, 10));
  }

  if (!Number.isInteger(age) || age < 0 || age > 120) return '';
  if (age >= 85) return '85+ ans';
  const low = Math.floor(age / 5) * 5;
  return `${low}-${low + 4} ans`;
}

/**
 * Removes direct identifiers from text destined for an inference provider.
 * @returns {{ scrubbedText: string, redactionCount: number }}
 */
export function scrubOutboundText(text, knownIdentifiers = []) {
  if (!text || typeof text !== 'string') {
    return { scrubbedText: '', redactionCount: 0 };
  }

  let scrubbedText = text;
  let redactionCount = 0;

  const candidates = Array.isArray(knownIdentifiers)
    ? knownIdentifiers
    : typeof knownIdentifiers === 'string'
      ? [knownIdentifiers]
      : [];

  const seen = new Set();
  const literals = [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (trimmed.length < 3) continue;
    const folded = foldLoose(trimmed);
    if (STOP_WORDS.has(folded) || seen.has(folded)) continue;
    seen.add(folded);
    literals.push(trimmed);
  }
  // Longest first so "Marie-Claire Tremblay" is removed before "Marie".
  literals.sort((left, right) => right.length - left.length);

  for (const literal of literals) {
    const regex = new RegExp(buildIdentifierPattern(literal), 'giu');
    const replaced = replaceAndCount(scrubbedText, regex, '[REDACTED]');
    scrubbedText = replaced.scrubbedText;
    redactionCount += replaced.count;
  }

  for (const [pattern, replacement] of PATTERN_RULES) {
    const replaced = replaceAndCount(scrubbedText, new RegExp(pattern.source, pattern.flags), replacement);
    scrubbedText = replaced.scrubbedText;
    redactionCount += replaced.count;
  }

  return { scrubbedText, redactionCount };
}

function collectLocalIdentifiers(state) {
  const sources = [state, state?.identity, state?.form?.identity].filter(isPlainObject);
  const localIdentifiers = {};
  for (const source of sources) {
    for (const field of LOCAL_IDENTIFIER_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(localIdentifiers, field)) continue;
      const raw = source[field];
      if (typeof raw !== 'string' && typeof raw !== 'number') continue;
      const value = String(raw).trim();
      if (value) localIdentifiers[field] = value;
    }
  }
  return localIdentifiers;
}

const NAME_TOKEN_FIELDS = Object.freeze([
  'firstName',
  'lastName',
  'fullName',
  'prescriberName',
  'clinicName',
]);

function buildKnownIdentifiers(localIdentifiers) {
  const seen = new Set();
  const knownIdentifiers = [];
  const add = (value) => {
    const trimmed = String(value ?? '').trim();
    if (trimmed.length < 3) return;
    const folded = foldLoose(trimmed);
    if (!folded || seen.has(folded)) return;
    seen.add(folded);
    knownIdentifiers.push(trimmed);
  };

  // Every full identifier value is scrubbed as one literal.
  for (const value of Object.values(localIdentifiers)) add(value);
  // Only names are split into tokens; splitting phone/RAMQ/postal values would redact digits that
  // legitimately appear in clinical values.
  for (const field of NAME_TOKEN_FIELDS) {
    const value = localIdentifiers[field];
    if (!value) continue;
    for (const token of String(value).split(/[\s-]+/)) add(token);
  }
  return knownIdentifiers;
}

function sanitizeValue(value, knownIdentifiers) {
  if (typeof value === 'string') {
    return scrubOutboundText(value, knownIdentifiers).scrubbedText;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, knownIdentifiers));
  }
  if (value instanceof Date) {
    return scrubOutboundText(value.toISOString(), knownIdentifiers).scrubbedText;
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (LOCAL_IDENTIFIER_FIELD_SET.has(key)) continue;
      out[key] = sanitizeValue(item, knownIdentifiers);
    }
    return out;
  }
  return value;
}

/**
 * Deep-clones a consultation state, strips every local identifier field and scrubs the remaining
 * strings. The returned payload is safe to send to an inference provider; identifiers stay local.
 */
export function stripIdentifiersForInference(state = {}) {
  const source = isPlainObject(state) ? state : {};
  const localIdentifiers = collectLocalIdentifiers(source);
  const ageBand = ageToFiveYearBand(
    localIdentifiers.dob ||
      localIdentifiers.dateOfBirth ||
      localIdentifiers.birthdate ||
      source.ageYears,
  );
  const knownIdentifiers = buildKnownIdentifiers(localIdentifiers);
  const sanitizedPayload = sanitizeValue(source, knownIdentifiers);

  if (ageBand && isPlainObject(sanitizedPayload)) {
    sanitizedPayload.ageBand = ageBand;
  }

  return { sanitizedPayload, localIdentifiers, knownIdentifiers, ageBand };
}

function cleanHeaderValue(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Client-only helper: rebuilds a readable local note header from identifiers that never left the
 * device. Returns the untouched note when no header field is available.
 */
export function rehydrateLocalNote(noteText, localIdentifiers = {}) {
  const identifiers = isPlainObject(localIdentifiers) ? localIdentifiers : {};
  const value = (field) => cleanHeaderValue(identifiers[field]);

  const patient =
    value('fullName') ||
    [value('firstName'), value('lastName')].filter(Boolean).join(' ');
  const dob = value('dob') || value('dateOfBirth') || value('birthdate');
  const nam = value('nam') || value('ramq');
  const phone = value('phone');
  const prescriber = value('prescriberName');
  const clinic = value('clinicName');

  const lines = [];
  if (patient) lines.push(`Patient: ${patient}`);
  if (dob) lines.push(`DDN: ${dob}`);
  if (nam) lines.push(`NAM: ${nam}`);
  if (phone) lines.push(`Téléphone: ${phone}`);
  if (prescriber) lines.push(`Prescripteur: ${prescriber}`);
  if (clinic) lines.push(`Clinique: ${clinic}`);

  if (lines.length === 0) return String(noteText ?? '');

  const note = String(noteText ?? '').trim();
  return note ? `${lines.join('\n')}\n\n${note}` : lines.join('\n');
}
