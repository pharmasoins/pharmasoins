// Synchronous zero-PII/PHI client-side blocker for Pharmasoins Public Reference Mode.
// Pure ESM with zero Node built-ins and zero relative imports so the exact same file works
// in Node tests and as /relay/v1/pii-guard.js in the static browser build.
// Never logs, stores, or echoes matched raw identifier values.

export const PII_GUARD_PATTERNS = Object.freeze([
  Object.freeze({
    kind: 'ramq',
    labelFr: 'NAM / RAMQ',
    labelEn: 'RAMQ / Health number',
    placeholder: '[NAM]',
    regex: /(?<![A-Z0-9])[A-Z]{4}(?:[\s.\-\u2010-\u2015/]?\d{2}){4}(?!\d)/gi,
  }),
  Object.freeze({
    kind: 'sin',
    labelFr: 'NAS / SIN',
    labelEn: 'SIN / Social Insurance Number',
    placeholder: '[NAS]',
    regex: /\b(?:nas|sin|ass\.?\s*soc\.?)\s*[:=#-]?\s*\d{3}[\s.\-\u2010-\u2015/]?\d{3}[\s.\-\u2010-\u2015/]?\d{3}\b/gi,
  }),
  Object.freeze({
    kind: 'phone',
    labelFr: 'Numéro de téléphone',
    labelEn: 'Phone number',
    placeholder: '[TÉL]',
    regex: /(?<!\d)(?:\+?1[\s.\-\u2010-\u2015/]?)?\(?\d{3}\)?[\s.\-\u2010-\u2015/]?\d{3}[\s.\-\u2010-\u2015/]?\d{2}[\s.\-\u2010-\u2015/]?\d{2}(?!\d)|\b(?:t[eé]l(?:[eé]phone)?|cell(?:ulaire)?|mobile|appeler|rappeler|joindre|phone|call)\b[^.\n]{0,16}?\b\d{3}[\s.\-\u2010-\u2015/]\d{4}\b/giu,
  }),
  Object.freeze({
    kind: 'email',
    labelFr: 'Adresse courriel',
    labelEn: 'Email address',
    placeholder: '[COURRIEL]',
    regex: /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|[\p{L}\p{N}._%+-]+\s*(?:\(|\[)\s*(?:at|arobase|chez)\s*(?:\)|\])\s*[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu,
  }),
  Object.freeze({
    kind: 'postal',
    labelFr: 'Code postal canadien',
    labelEn: 'Canadian postal code',
    placeholder: '[CODE POSTAL]',
    regex: /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][\s.\-\u2010-\u2015]?\d[ABCEGHJ-NPRSTV-Z]\d\b/gi,
  }),
  Object.freeze({
    kind: 'address',
    labelFr: 'Adresse civique',
    labelEn: 'Street address',
    placeholder: '[ADRESSE]',
    regex: /(?<![\p{L}\p{N}])\d{1,5}(?:\s*-\s*\d{1,5})?\s*,?\s+(?:rue|avenue|ave\.?|av\.?|boul\.?|boulevard|chemin|ch\.?|rang|route|place|all[eé]e|c[oô]te|mont[eé]e|impasse|terrasse|croissant|carr[eé])\s+[\p{L}\p{N}'’.-]+(?:\s+[\p{L}\p{N}'’.-]+){0,4}(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])\d{1,5}(?:\s*-\s*\d{1,5})?\s+(?:[\p{L}\p{N}'’.-]+\s+){1,3}(?:street|st\.?|avenue|ave\.?|boulevard|blvd\.?|road|rd\.?|drive|dr\.?|lane|ln\.?|court|ct\.?|crescent|cres\.?|way|place|pl\.?)(?![\p{L}\p{N}])/giu,
  }),
  Object.freeze({
    kind: 'name',
    labelFr: 'Nom ou salutation personnelle',
    labelEn: 'Personal name or salutation',
    placeholder: '[NOM]',
    regex: /(?:\b(?:patient|patiente|nom|prénom|prenom)\s*[:=]\s*[A-ZÀ-Ö][A-Za-zÀ-ÖØ-öø-ÿ'’-]+(?:\s+[A-ZÀ-Ö][A-Za-zÀ-ÖØ-öø-ÿ'’-]+)?|\b(?:M\.|Mme\.?|Mlle\.?|Monsieur|Madame|Mr\.?|Mrs\.?|Ms\.?|Dr\.?|Dre\.?)\s+[A-ZÀ-Ö][A-Za-zÀ-ÖØ-öø-ÿ'’-]{1,}|\b(?:mon\s+fils|ma\s+fille|mon\s+mari|ma\s+femme|mon\s+conjoint|ma\s+conjointe|ma\s+m[eè]re|mon\s+p[eè]re)\s+[A-ZÀ-Ö][A-Za-zÀ-ÖØ-öø-ÿ'’-]{2,})/gu,
  }),
  Object.freeze({
    kind: 'dob',
    labelFr: 'Date complète (indiquez l’âge en ans seulement, ex. 72 ans)',
    labelEn: 'Full date (enter age in years only, e.g., 72 years)',
    placeholder: '[DATE — indiquer l’âge en ans]',
    regex: /\b(?:(?:19\d{2}|20[0-2]\d)[-/.\u2010-\u2015](?:0?[1-9]|1[0-2])[-/.\u2010-\u2015](?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])[-/.\u2010-\u2015](?:0?[1-9]|1[0-2])[-/.\u2010-\u2015](?:19\d{2}|20[0-2]\d))\b|\b(?:ddn|dob|date\s+de\s+naissance|n[eé]e?\s+le|born(?:\s+on)?)\b(?:\s*[:=])?\s*(?:\d{1,2}[-/.\u2010-\u2015]\d{1,2}[-/.\u2010-\u2015](?:(?:19|20)?\d{2})|\d{1,2}(?:er|e|st|nd|rd|th)?\s+[A-Za-zÀ-ÖØ-öø-ÿ.]+\s+(?:19|20)?\d{2}|[A-Za-zÀ-ÖØ-öø-ÿ.]+\s+\d{1,2}(?:er|st|nd|rd|th)?,?\s+(?:19|20)?\d{2})\b/giu,
  }),
]);

// Case-insensitive variant for labeled patient names like "patient: jean tremblay".
const LABELED_NAME_RE = /\b(?:patient|patiente|nom|prénom|prenom)\s*[:=]\s*[A-ZÀ-Öa-zà-öø-ÿ'-]{2,}(?:\s+[A-ZÀ-Öa-zà-öø-ÿ'-]{2,})?/gi;
// Exclude harmless clinical labels after "patient:" / "nom:".
const SAFE_LABEL_WORDS = new Set([
  'non', 'oui', 'inconnu', 'inconnue', 'anonyme', 'adulte', 'enfant', 'homme', 'femme',
  'aucun', 'aucune', 'sans', 'présent', 'present', 'absent', 'absente', 'enceinte',
  'diabétique', 'diabetique', 'hypertendu', 'asthmatique', 'âgé', 'age', 'fictif',
]);

function countLabeledNames(text) {
  let count = 0;
  LABELED_NAME_RE.lastIndex = 0;
  let m;
  while ((m = LABELED_NAME_RE.exec(text)) !== null) {
    const valuePart = String(m[0]).split(/[:=]/).slice(1).join(' ').trim().toLowerCase();
    const firstWord = valuePart.split(/\s+/)[0] || '';
    if (firstWord && !SAFE_LABEL_WORDS.has(firstWord)) count += 1;
  }
  return count;
}

function collectStrings(input, out, depth = 0, parentKey = '') {
  if (depth > 6 || input === null || input === undefined) return;
  if (typeof input === 'string') {
    // Skip short technical identifiers (locale codes, category slugs, ISO timestamps in metadata fields).
    const key = String(parentKey || '').toLowerCase();
    if (key === 'id' || key === 'locale' || key === 'sourcelocale' || key === 'targetlocale'
      || key === 'patientlocale' || key === 'category' || key === 'template' || key === 'mode'
      || key === 'group' || key === 'sex' || key === 'action' || key === 'type') {
      return;
    }
    if (input.trim()) out.push(input);
    return;
  }
  if (Array.isArray(input)) {
    for (const item of input.slice(0, 60)) collectStrings(item, out, depth + 1, parentKey);
    return;
  }
  if (typeof input === 'object') {
    for (const [k, v] of Object.entries(input)) {
      collectStrings(v, out, depth + 1, k);
    }
  }
}

/**
 * Scan a string or structured request payload for likely direct identifiers.
 * Returns ONLY pattern kinds and counts — never the matched raw text.
 */
export function scanPublicModePii(input) {
  const strings = [];
  collectStrings(input, strings);
  const counts = new Map();

  for (const text of strings) {
    for (const rule of PII_GUARD_PATTERNS) {
      if (rule.kind === 'name') {
        rule.regex.lastIndex = 0;
        const salutationHits = (text.match(rule.regex) || []).length;
        const labeledHits = countLabeledNames(text);
        const total = Math.max(salutationHits, labeledHits);
        // Avoid double-counting overlapping salutation + labeled match in the same short phrase.
        if (total > 0) {
          counts.set(rule.kind, (counts.get(rule.kind) || 0) + total);
        }
        continue;
      }
      rule.regex.lastIndex = 0;
      const matches = text.match(rule.regex);
      if (matches && matches.length > 0) {
        counts.set(rule.kind, (counts.get(rule.kind) || 0) + matches.length);
      }
    }
  }

  const findings = [];
  for (const rule of PII_GUARD_PATTERNS) {
    const count = counts.get(rule.kind) || 0;
    if (count > 0) {
      findings.push({
        kind: rule.kind,
        labelFr: rule.labelFr,
        labelEn: rule.labelEn,
        count,
      });
    }
  }

  return {
    blocked: findings.length > 0,
    findings,
    categories: findings.map((f) => f.kind),
  };
}

/**
 * Redact likely direct identifiers from free text without throwing or logging.
 */
export function redactPublicModePii(text) {
  if (typeof text !== 'string' || !text) return '';
  let out = text;

  for (const rule of PII_GUARD_PATTERNS) {
    if (rule.kind === 'name') {
      LABELED_NAME_RE.lastIndex = 0;
      out = out.replace(LABELED_NAME_RE, (full) => {
        const parts = full.split(/[:=]/);
        const label = parts[0];
        const val = parts.slice(1).join(' ').trim().toLowerCase();
        const firstWord = val.split(/\s+/)[0] || '';
        if (!firstWord || SAFE_LABEL_WORDS.has(firstWord)) return full;
        return `${label}: ${rule.placeholder}`;
      });
      rule.regex.lastIndex = 0;
      out = out.replace(rule.regex, (full) => {
        if (full.includes(rule.placeholder)) return full;
        return rule.placeholder;
      });
      continue;
    }
    rule.regex.lastIndex = 0;
    out = out.replace(rule.regex, rule.placeholder);
  }
  return out;
}

export function formatPublicModePiiSummary(scanResult, locale = 'fr') {
  const findings = Array.isArray(scanResult?.findings) ? scanResult.findings : [];
  if (!findings.length) return '';
  const isEn = String(locale || 'fr').toLowerCase().startsWith('en');
  const labels = findings.map((f) => `${isEn ? f.labelEn : f.labelFr} (${f.count})`);
  return isEn
    ? `Potential identifier(s) detected: ${labels.join(', ')}. Public mode accepts de-identified queries only.`
    : `Identifiant(s) potentiel(s) détecté(s) : ${labels.join(', ')}. Le mode public n’accepte que des requêtes dénominalisées.`;
}
