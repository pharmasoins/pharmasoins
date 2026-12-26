// Search, validation, and pharmacy-local merge helpers for the Pharmasoins
// Boite a outils / References pratiques catalog. Zero external imports.

export const REFERENCES_SCHEMA_VERSION = 'pharmasoins-references-v1';

export const REFERENCE_CATEGORIES = new Set([
  'algorithmes',
  'info-medicaments',
  'lignes-directrices',
  'outils-cliniques',
  'populations-particulieres',
  'pratique-qc',
  'references-rapides',
]);

const ACCESS_TYPES = new Set(['public', 'free-account-required']);
const LANGUAGES = new Set(['fr', 'en', 'bilingual']);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS_URL_RE = /^https:\/\/[^\s]+$/;
const OBJECT_STORAGE_MIRROR_RE = /\/storage\/v1\/object\/public\//i;

const RAMQ_PII_RE = /\b[A-Z]{4}\d{8}\b/;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/;

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function foldText(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function slugifyId(str) {
  return foldText(str)
    .replace(/^local-+/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'item';
}

function isValidHttpsUrl(url) {
  if (typeof url !== 'string' || !HTTPS_URL_RE.test(url.trim())) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function checkPii(value, path, errors) {
  if (typeof value === 'string') {
    if (RAMQ_PII_RE.test(value)) errors.push(`${path}: possible RAMQ identifier pattern detected`);
    if (EMAIL_RE.test(value)) errors.push(`${path}: email address not allowed in public catalog`);
    if (PHONE_RE.test(value)) errors.push(`${path}: phone number not allowed in public catalog`);
    return;
  }
  if (Array.isArray(value)) value.forEach((v, i) => checkPii(v, `${path}[${i}]`, errors));
  else if (isObj(value)) Object.entries(value).forEach(([k, v]) => checkPii(v, `${path}.${k}`, errors));
}

/**
 * Validate a pharmacy-local bookmark entry before rendering or merging.
 * Enforces strict https:// URL (preventing javascript:/http: injection) and PII guards.
 */
export function validateLocalReferenceEntry(entry) {
  const errors = [];
  if (!isObj(entry)) return { ok: false, errors: ['local reference entry must be an object'] };

  if (typeof entry.title !== 'string' || entry.title.trim().length < 2 || entry.title.trim().length > 260) {
    errors.push('title: must be 2..260 chars');
  }
  if (!isValidHttpsUrl(entry.url)) {
    errors.push('url: must be a valid https:// URL');
  } else if (OBJECT_STORAGE_MIRROR_RE.test(entry.url)) {
    errors.push('url: third-party object-storage mirror URLs are not allowed');
  }
  if (entry.accessType !== undefined && !ACCESS_TYPES.has(entry.accessType)) {
    errors.push('accessType: invalid value');
  }
  if (entry.category !== undefined && !REFERENCE_CATEGORIES.has(entry.category)) {
    errors.push('category: invalid value');
  }

  checkPii(
    {
      title: entry.title,
      authority: entry.authority,
      summary: entry.summary,
      url: entry.url,
      tags: entry.tags,
    },
    'localEntry',
    errors,
  );
  return { ok: errors.length === 0, errors };
}

/**
 * Validate the public Boite a outils references catalog structure, URLs, and PII boundaries.
 */
export function validateReferencesCatalog(catalog) {
  const errors = [];
  if (!isObj(catalog)) return { ok: false, errors: ['catalog must be an object'] };

  if (catalog.schemaVersion !== REFERENCES_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${REFERENCES_SCHEMA_VERSION}`);
  }
  if (typeof catalog.updatedAt !== 'string' || !DATE_RE.test(catalog.updatedAt)) {
    errors.push('updatedAt: must match YYYY-MM-DD');
  }

  if (!Array.isArray(catalog.categories) || catalog.categories.length < REFERENCE_CATEGORIES.size) {
    errors.push('categories: all 7 standard categories must be defined');
  } else {
    const catSeen = new Set();
    catalog.categories.forEach((cat, idx) => {
      if (!isObj(cat) || !REFERENCE_CATEGORIES.has(cat.id)) {
        errors.push(`categories[${idx}].id: invalid category`);
      } else if (catSeen.has(cat.id)) {
        errors.push(`categories[${idx}].id: duplicate category "${cat.id}"`);
      } else {
        catSeen.add(cat.id);
      }
      if (!isObj(cat?.label) || typeof cat.label.fr !== 'string' || typeof cat.label.en !== 'string') {
        errors.push(`categories[${idx}].label: fr/en strings required`);
      }
    });
  }

  if (!Array.isArray(catalog.references) || catalog.references.length === 0) {
    errors.push('references: non-empty array required');
  } else {
    const seenIds = new Set();
    const seenUrls = new Set();
    catalog.references.forEach((ref, idx) => {
      const p = `references[${idx}]`;
      if (!isObj(ref)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof ref.id !== 'string' || !SLUG_RE.test(ref.id)) {
        errors.push(`${p}.id: must be kebab-case`);
      } else if (seenIds.has(ref.id)) {
        errors.push(`${p}.id: duplicate id "${ref.id}"`);
      } else {
        seenIds.add(ref.id);
      }

      if (typeof ref.title !== 'string' || ref.title.trim().length < 2) errors.push(`${p}.title: required`);
      if (!REFERENCE_CATEGORIES.has(ref.category)) errors.push(`${p}.category: invalid category`);
      if (typeof ref.authority !== 'string' || ref.authority.trim().length < 2) errors.push(`${p}.authority: required`);

      if (!isValidHttpsUrl(ref.url)) {
        errors.push(`${p}.url: must be a valid https:// URL`);
      } else if (OBJECT_STORAGE_MIRROR_RE.test(ref.url)) {
        errors.push(`${p}.url: third-party object-storage mirror URLs are not allowed for curated references`);
      } else if (seenUrls.has(ref.url)) {
        errors.push(`${p}.url: duplicate URL "${ref.url}"`);
      } else {
        seenUrls.add(ref.url);
      }

      if (typeof ref.isPdf !== 'boolean') errors.push(`${p}.isPdf: boolean required`);
      if (!ACCESS_TYPES.has(ref.accessType)) errors.push(`${p}.accessType: invalid value`);
      if (!LANGUAGES.has(ref.language)) errors.push(`${p}.language: invalid value`);
      if (!Array.isArray(ref.tags) || ref.tags.length === 0) errors.push(`${p}.tags: non-empty array required`);
    });
  }

  checkPii(catalog, 'referencesCatalog', errors);
  return { ok: errors.length === 0, errors };
}

const SEARCH_STOP_WORDS = new Set([
  'de', 'du', 'des', 'la', 'le', 'les', 'un', 'une', 'et', 'ou', 'en', 'au', 'aux', 'pour', 'par', 'sur', 'avec', 'dans',
  'the', 'of', 'for', 'and', 'or', 'in', 'to', 'on', 'with', 'a', 'an',
]);

// High-precision clinical shorthand & bilingual synonym groups for retail pharmacy search.
// Kept intentionally focused so unrelated conditions (e.g. hypertension vs warfarin/INR) never cross-match.
const CLINICAL_SYNONYM_GROUPS = [
  ['paxlovid', 'nirmatrelvir', 'ritonavir', 'covid', 'covid-19'],
  ['hta', 'hypertension', 'antihypertenseur', 'pression'],
  ['dm', 'dt2', 'diabete', 'diabetes', 'glycemie', 'insuline'],
  ['mpoc', 'copd'],
  ['asthme', 'asthma', 'inhalateur', 'inhalateurs', 'pompe', 'pompes'],
  ['itu', 'uti', 'urinaire', 'cystite'],
  ['cou', 'contraception', 'plan b'],
  ['aod', 'doac', 'anticoag', 'anticoagulation', 'anticoagulant'],
  ['dfg', 'egfr', 'clcr', 'crcl', 'creatinine', 'renal', 'rein', 'mrc', 'ckd'],
  ['ecraser', 'crush', 'couper', 'ouvrir', 'modifymeds'],
  ['penurie', 'penuries', 'shortage', 'rupture', 'backorder'],
  ['vaccin', 'vaccins', 'vaccination', 'piq', 'immunisation', 'immunization'],
  ['strep', 'streptocoque', 'pharyngite', 'gorge', 'centor', 'mcisaac'],
  ['grossesse', 'pregnancy', 'enceinte', 'teratogene', 'crat', 'perinatalite'],
  ['allaitement', 'lactation', 'breastfeeding', 'lactmed', 'lactancia'],
  ['pediatrie', 'pediatrics', 'enfant', 'enfants', 'bebe', 'ped'],
  ['opioide', 'opioides', 'opioid', 'mme', 'morphine', 'naloxone', 'surdose'],
  ['qt', 'qtc', 'torsades', 'crediblemeds'],
  ['mvl', 'otc', 'vente libre'],
  ['psn', 'npn', 'plantes', 'herbs', 'naturel', 'naturels'],
  ['sevrage', 'deprescription', 'deprescribing', 'arret', 'switchrx'],
  ['poison', 'antipoison', 'capq', 'intoxication', 'empoisonnement'],
  ['tabac', 'tabagique', 'smoking', 'fumer', 'vapotage', 'cessation'],
  ['lyme', 'tique'],
  ['itss', 'its', 'sti', 'chlamydia', 'gonorrhee', 'syphilis'],
  ['voyage', 'travel', 'paludisme', 'malaria', 'altitude'],
  ['calculateur', 'calculatrices', 'calculator', 'mdcalc', 'score'],
  ['interaction', 'interactions', 'cyp450', 'cyp3a4', 'cyp2d6'],
  ['rappel', 'rappels', 'recall', 'alerte', 'innocuite', 'medeffet'],
  ['corticosteroide', 'corticosteroides', 'steroid', 'prednisone', 'dexamethasone'],
  ['geriatrie', 'aine', 'aines', 'beers', 'stopp', 'rushgq'],
  ['peau', 'dermatologie', 'eczema', 'psoriasis', 'acne', 'impetigo', 'mycose'],
  ['foie', 'hepatique', 'liver', 'livertox', 'child-pugh'],
  ['dlp', 'dyslipidemie', 'cholesterol', 'statine', 'lipids'],
  ['fa', 'fibrillation', 'chadsvasc', 'has-bled', 'avc', 'stroke'],
  ['osteoporose', 'osteoporosis', 'fracture', 'frax', 'bisphosphonates'],
  ['rgo', 'gerd', 'reflux', 'dyspepsie', 'ipp', 'pylori'],
  ['tdah', 'adhd', 'caddra'],
  ['pilule', 'comprime', 'pill', 'identification'],
];

const SYNONYM_LOOKUP = new Map();
for (const group of CLINICAL_SYNONYM_GROUPS) {
  for (const term of group) {
    const existing = SYNONYM_LOOKUP.get(term) || new Set();
    for (const alt of group) existing.add(alt);
    SYNONYM_LOOKUP.set(term, existing);
  }
}

function tokenizeQuery(qFold) {
  const raw = qFold.split(/[\s/+:,;()]+/).filter(Boolean);
  const meaningful = raw.filter((t) => t.length >= 2 && !SEARCH_STOP_WORDS.has(t));
  return meaningful.length ? meaningful : raw;
}

function tokenVariants(token) {
  const variants = new Set([token]);
  const mapped = SYNONYM_LOOKUP.get(token);
  if (mapped) {
    for (const alt of mapped) variants.add(alt);
  }
  // Handle simple plural trimming (e.g. "interactions" -> "interaction", "vaccins" -> "vaccin")
  if (token.length >= 5 && token.endsWith('s')) {
    const singular = token.slice(0, -1);
    variants.add(singular);
    const mappedSing = SYNONYM_LOOKUP.get(singular);
    if (mappedSing) {
      for (const alt of mappedSing) variants.add(alt);
    }
  }
  return [...variants];
}

function matchesWordOrSubstr(haystack, term) {
  if (!term) return false;
  if (term.length <= 3) {
    // Avoid noisy 2-3 char substring false positives (e.g. "qt", "fa", "dm", "ep", "ed", "it")
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`).test(haystack);
  }
  return haystack.includes(term);
}

/**
 * Search catalog references using accent-insensitive multi-token matching, clinical synonym
 * expansion, optional category/tag/accessType/authority filters, and weighted title-first ranking.
 */
export function searchReferences(catalog, { query = '', category = null, tag = null, accessType = null, authority = null } = {}) {
  const refs = Array.isArray(catalog?.references) ? catalog.references : [];
  const qFold = foldText(query);
  const tagFold = tag ? foldText(tag) : '';
  const authFold = authority ? foldText(authority) : '';
  const tokens = qFold ? tokenizeQuery(qFold) : [];

  const scored = [];
  for (let idx = 0; idx < refs.length; idx += 1) {
    const ref = refs[idx];
    if (category && ref.category !== category) continue;
    if (accessType && ref.accessType !== accessType) continue;
    if (authFold && foldText(ref.authority) !== authFold) continue;
    if (tagFold) {
      const hasTag = (ref.tags || []).some((t) => foldText(t).includes(tagFold));
      if (!hasTag) continue;
    }
    if (!qFold) {
      scored.push({ ref, idx, score: 0 });
      continue;
    }

    const titleFold = foldText(ref.title);
    const authText = foldText(ref.authority);
    const summaryFold = foldText(ref.summary || '');
    const tagsFold = foldText((ref.tags || []).join(' '));
    const fullHaystack = `${titleFold} ${authText} ${summaryFold} ${tagsFold} ${foldText(ref.category)}`;

    // Fast path: literal phrase match gets top priority.
    const exactTitlePhrase = titleFold.includes(qFold);
    const exactFullPhrase = fullHaystack.includes(qFold);

    let allTokensMatched = true;
    let score = 0;
    if (exactTitlePhrase) score += 120;
    else if (exactFullPhrase) score += 50;

    for (const token of tokens) {
      const variants = tokenVariants(token);
      if (matchesWordOrSubstr(titleFold, token)) {
        score += 40;
      } else if (matchesWordOrSubstr(authText, token) || matchesWordOrSubstr(tagsFold, token)) {
        score += 24;
      } else if (matchesWordOrSubstr(summaryFold, token)) {
        score += 16;
      } else if (variants.some((v) => v !== token && matchesWordOrSubstr(titleFold, v))) {
        score += 18;
      } else if (variants.some((v) => v !== token && matchesWordOrSubstr(fullHaystack, v))) {
        score += 10;
      } else {
        allTokensMatched = false;
        break;
      }
    }

    if (!allTokensMatched && !exactFullPhrase) continue;
    scored.push({ ref, idx, score });
  }

  if (!qFold) return scored.map((s) => s.ref);

  return scored
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map((item) => item.ref);
}

/**
 * Validate and merge pharmacy-local custom bookmarks without mutating the public catalog
 * or permitting unsafe URLs, PII, or ID collisions.
 */
export function mergeLocalReferences(publicCatalog, localEntries = []) {
  const baseRefs = Array.isArray(publicCatalog?.references) ? publicCatalog.references : [];
  const usedLocalIds = new Set();
  const cleanLocal = [];

  for (const entry of Array.isArray(localEntries) ? localEntries : []) {
    if (!validateLocalReferenceEntry(entry).ok) continue;

    const cleanUrl = entry.url.trim();
    const baseSlug = `local-${slugifyId(entry.id || entry.title)}`;
    let localId = baseSlug;
    let suffix = 2;
    while (usedLocalIds.has(localId)) {
      localId = `${baseSlug}-${suffix++}`;
    }
    usedLocalIds.add(localId);

    const cleanTags = Array.isArray(entry.tags)
      ? entry.tags.map((t) => String(t).trim()).filter(Boolean)
      : [];

    const cleanSummary = typeof entry.summary === 'string' ? entry.summary.trim().slice(0, 240) : '';
    cleanLocal.push({
      id: localId,
      title: entry.title.trim(),
      ...(cleanSummary ? { summary: cleanSummary } : {}),
      category: REFERENCE_CATEGORIES.has(entry.category) ? entry.category : 'references-rapides',
      authority: typeof entry.authority === 'string' && entry.authority.trim() ? entry.authority.trim() : 'Pharmacie locale',
      url: cleanUrl,
      isPdf: Boolean(entry.isPdf || /\.pdf($|\?)/i.test(cleanUrl)),
      accessType: ACCESS_TYPES.has(entry.accessType) ? entry.accessType : 'public',
      tags: cleanTags.length ? cleanTags : ['local'],
      language: LANGUAGES.has(entry.language) ? entry.language : 'fr',
      sourceScope: 'local',
    });
  }

  return [
    ...baseRefs.map((r) => ({ ...r, sourceScope: 'public' })),
    ...cleanLocal,
  ];
}
