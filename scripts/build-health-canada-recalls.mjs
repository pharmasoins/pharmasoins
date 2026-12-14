#!/usr/bin/env node
/**
 * Builds the OGL-Canada v2.0 Health Canada pharmacy recalls & safety alerts catalog
 * (`protocols/safety-alerts/health-canada-pharmacy-recalls.json`) while keeping raw
 * downloads outside Git and scrubbing embedded consumer phone/email contacts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SAFETY_ALERTS_V1_SCHEMA_VERSION,
  validateSafetyAlertCatalog,
} from '../clinical/shared/safety-alerts.mjs';
import { collectProtocolInns } from './build-dpd-for-protocols.mjs';
import { DEFAULT_RAW_ROOT, fetchRegisteredSource } from './enrich/fetch.mjs';
import {
  RECALLS_OPENDATA_URL,
  cleanTextField,
  isPharmacyHealthRecall,
} from './scrape-health-canada-recalls.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_OUT_PATH = path.join(ROOT, 'protocols', 'safety-alerts', 'health-canada-pharmacy-recalls.json');

const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]?\d{3}[-.\s]?\d{4}\b/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const RAMQ_PII_RE = /(?<![\p{L}\p{N}])(?!(?:PMID|ISSN|ISBN)(?![\p{L}\p{N}]))(?:[A-Z]{4}(?:\d{8}|[\s-]\d{4}[\s-]\d{4})|[a-z]{4}\d{8})(?![\p{L}\p{N}])/gu;

const GENERIC_SALT_STOPWORDS = new Set([
  'acid', 'acide', 'sodium', 'sodique', 'calcium', 'potassium', 'magnesium', 'zinc', 'aluminum', 'aluminium',
  'chlorure', 'chloride', 'hydrochloride', 'chlorhydrate', 'monohydrate', 'dihydrate', 'trihydrate',
  'anhydrous', 'hemihydrate', 'phosphate', 'sulfate', 'fumarate', 'tartrate', 'maleate', 'succinate',
  'besylate', 'mesylate', 'furoate', 'propionate', 'valerate', 'dipropionate', 'acetonide', 'bromide',
  'nitrate', 'lactate', 'gluconate', 'disoproxil', 'alafenamide', 'tromethamine', 'trometamol', 'axetil',
  'etexilate', 'subsalicylate', 'hexahydrate', 'citrate', 'acetate', 'ferreux', 'ferrous', 'vitamine',
  'vitamin', 'oxyde', 'oxide', 'carbonate', 'hydroxide', 'bicarbonate', 'salts', 'sels', 'glucose',
  'orale', 'oral', 'topique', 'topical', 'nasal', 'nasale', 'ophthalmic', 'ophtalmique', 'vaginal',
  'vaginale', 'rectal', 'rectale', 'sublingual', 'inhaler', 'inhalateur', 'intranasal', 'intravaginal',
  'creme', 'cream', 'ointment', 'onguent', 'lotion', 'shampoo', 'powder', 'poudre', 'comprime',
  'tablet', 'tablets', 'capsule', 'capsules', 'solution', 'suspension', 'systeme', 'system',
  'timbre', 'patch', 'ring', 'anneau', 'spray', 'gel', 'gouttes', 'goutte', 'drops', 'injection',
  'injectable', 'therapy', 'therapie', 'replacement', 'microsphere', 'intermittent', 'fast', 'acting',
  'short', 'term', 'long', 'high', 'low', 'dose', 'double', 'single', 'standard', 'adulte', 'adult',
  'pediatric', 'pediatrique', 'prenatal', 'prenatale', 'multivitamin', 'multivitamine', 'barrier',
  'mucoadhesive', 'conditioner', 'comb', 'hair', 'fine', 'tooth', 'copper', 'cuivre', 'device',
  'referral', 'tier', 'progestin', 'only', 'pill', 'balanced', 'rehydration', 'emollient',
  'petrolatum', 'ceramide', 'inducers', 'serum', 'water', 'eau', 'saline', 'base', 'free',
  'extended', 'release', 'delayed', 'modified', 'sustained', 'immediate', 'chewable', 'lozenge',
  'pastille', 'gomme', 'gum', 'film', 'coated', 'plus', 'sans', 'avec', 'pour', 'dans', 'and',
  'with', 'from', 'into', 'non', 'for', 'the', 'les', 'des', 'une', 'par', 'sur',
  // Non-drug clinical/protocol terms & dosage abbreviations
  'intrauterine', 'clinical', 'surveillance', 'confirmatory', 'bacterial', 'deprescribing',
  'preservative', 'rapid', 'prefer', 'preferred', 'strictly', 'pregnant', 'avoid', 'eviter',
  'none', 'aucun', 'macrocrystals', 'inhibitor', 'pump', 'proton', 'corticosteroid', 'inhaled',
  'cyclomethicone',
]);

const DOSAGE_ABBREV_STOPWORDS = new Set([
  'sr', 'xr', 'er', 'cr', 'xl', 'mr', 'mlr', 'oros', 'hcl', 'df', 'dmpa', 'who', 'ors', 'sro',
  'iud', 'bic', 'ftc', 'taf', 'tdf', 'rzv', 'po', 'iv', 'im', 'sc', 'mg', 'mcg', 'ug', 'ml',
  'iu', 'ui', 'ics',
]);

const MULTI_WORD_CANONICAL_INNS = [
  { canonical: 'folic acid', matchTerms: ['folic acid', 'acide folique'] },
  { canonical: 'azelaic acid', matchTerms: ['azelaic acid', 'acide azelaique'] },
  { canonical: 'salicylic acid', matchTerms: ['salicylic acid', 'acide salicylique'] },
  { canonical: 'valproic acid', matchTerms: ['valproic acid', 'acide valproique'] },
  { canonical: 'tranexamic acid', matchTerms: ['tranexamic acid', 'acide tranexamique'] },
  { canonical: 'fusidic acid', matchTerms: ['fusidic acid', 'acide fusidique'] },
  { canonical: 'benzoyl peroxide', matchTerms: ['benzoyl peroxide', 'peroxyde de benzoyle'] },
  { canonical: 'piperonyl butoxide', matchTerms: ['piperonyl butoxide', 'butoxyde de piperonyle'] },
  { canonical: 'isopropyl myristate', matchTerms: ['isopropyl myristate', 'myristate d isopropyle', 'myristate disopropyle'] },
  { canonical: 'ethinyl estradiol', matchTerms: ['ethinyl estradiol', 'ethinylestradiol'] },
  { canonical: 'bismuth subsalicylate', matchTerms: ['bismuth subsalicylate', 'sous salicylate de bismuth', 'bismuth'] },
  { canonical: 'penicillin v', matchTerms: ['penicillin v', 'penicilline v', 'phenoxymethylpenicillin', 'phenoxymethylpenicilline'] },
];

const FR_EN_INN_ALIASES = [
  ['acetaminophen', 'acetaminophene'],
  ['ibuprofen', 'ibuprofene'],
  ['naproxen', 'naproxene'],
  ['amoxicillin', 'amoxicilline'],
  ['ampicillin', 'ampicilline'],
  ['clavulanate', 'clavulanic', 'clavulanique'],
  ['cephalexin', 'cefalexin', 'cephalexine', 'cefalexine'],
  ['clindamycin', 'clindamycine'],
  ['azithromycin', 'azithromycine'],
  ['clarithromycin', 'clarithromycine'],
  ['mupirocin', 'mupirocine'],
  ['nitrofurantoin', 'nitrofurantoine'],
  ['fosfomycin', 'fosfomycine'],
  ['trimethoprim', 'trimethoprime'],
  ['ciprofloxacin', 'ciprofloxacine'],
  ['levofloxacin', 'levofloxacine'],
  ['moxifloxacin', 'moxifloxacine'],
  ['metformin', 'metformine'],
  ['empagliflozin', 'empagliflozine'],
  ['dapagliflozin', 'dapagliflozine'],
  ['canagliflozin', 'canagliflozine'],
  ['sitagliptin', 'sitagliptine'],
  ['linagliptin', 'linagliptine'],
  ['atorvastatin', 'atorvastatine'],
  ['rosuvastatin', 'rosuvastatine'],
  ['warfarin', 'warfarine'],
  ['digoxin', 'digoxine'],
  ['vancomycin', 'vancomycine'],
  ['phenytoin', 'phenytoine'],
  ['permethrin', 'permethrine'],
  ['pyrethrins', 'pyrethrin', 'pyrethrine'],
  ['tretinoin', 'tretinoine'],
  ['ketotifen', 'ketotifene'],
  ['pregabalin', 'pregabaline'],
  ['gabapentin', 'gabapentine'],
  ['enoxaparin', 'enoxaparine'],
  ['piperacillin', 'piperacilline'],
  ['polymyxin', 'polymyxine'],
  ['gramicidin', 'gramicidine'],
  ['bacitracin', 'bacitracine'],
  ['erythromycin', 'erythromycine'],
  ['tobramycin', 'tobramycine'],
  ['nystatin', 'nystatine'],
  ['melatonin', 'melatonine'],
  ['rifaximin', 'rifaximine'],
  ['insulin', 'insuline'],
  ['albuterol', 'salbutamol'],
  ['aspirin', 'acetylsalicylic'],
];

const SINGLE_WORD_ALIAS_LOOKUP = new Map();
for (const group of FR_EN_INN_ALIASES) {
  const canonical = group[0];
  for (const term of group) {
    SINGLE_WORD_ALIAS_LOOKUP.set(term, { canonical, matchTerms: group });
  }
}

function normalizeAscii(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isCleanCanonicalInn(canonical) {
  return Boolean(
    canonical
    && !/[\/+,;()]/.test(canonical)
    && !/\b(?:or|ou|hydrochloride|chlorhydrate)\b/i.test(canonical)
  );
}

/**
 * Normalizes raw protocol/guideline/drug-reference INN strings into a deduplicated
 * canonical single-agent dictionary `{ canonical, matchTerms }` (never composite strings).
 */
export function buildCanonicalInnDictionary(rawInnVocab = []) {
  const byCanonical = new Map();
  const addEntry = (canonical, terms = []) => {
    const cleanCanon = normalizeAscii(canonical).replace(/\s+/g, ' ').trim();
    if (!cleanCanon || cleanCanon.length < 4 || /^\d+$/.test(cleanCanon)) return;
    if (!isCleanCanonicalInn(cleanCanon)) return;
    let bucket = byCanonical.get(cleanCanon);
    if (!bucket) {
      bucket = new Set([cleanCanon]);
      byCanonical.set(cleanCanon, bucket);
    }
    for (const t of terms) {
      const cleanTerm = normalizeAscii(t).replace(/[^a-z0-9]+/g, ' ').trim();
      if (cleanTerm && cleanTerm.length >= 4 && !/^\d+$/.test(cleanTerm)) {
        bucket.add(cleanTerm);
      }
    }
  };

  for (const rawInn of rawInnVocab) {
    if (typeof rawInn !== 'string' || !rawInn.trim()) continue;
    let ascii = normalizeAscii(rawInn);
    // Strip explicit dosage strengths & range units (e.g., "0.35 mg", "4-5 mg", "1%")
    ascii = ascii.replace(/\b\d+(?:[.,–-]\d+)?\s*(?:mg|mcg|ug|g|ml|%|iu|ui)\b/gi, ' ');

    // First extract any known multi-word single-agent INNs before generic stopword removal
    for (const mw of MULTI_WORD_CANONICAL_INNS) {
      for (const term of mw.matchTerms) {
        const mwRe = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(term)}(?:$|[^a-z0-9])`, 'i');
        if (mwRe.test(ascii)) {
          addEntry(mw.canonical, mw.matchTerms);
          ascii = ascii.replace(new RegExp(escapeRegExp(term), 'gi'), ' ');
        }
      }
    }

    // Split composites on /, ,, +, ;, |, (, ), and standalone or/ou/and/et
    const segments = ascii
      .replace(/[()]/g, ',')
      .split(/\s*(?:[/+,;|]|\b(?:or|ou|and|et)\b|->)\s*/i);

    for (const seg of segments) {
      const words = seg
        .split(/[^a-z0-9]+/)
        .map((w) => w.trim())
        .filter((w) => (
          w.length >= 4
          && !/^\d+$/.test(w)
          && !GENERIC_SALT_STOPWORDS.has(w)
          && !DOSAGE_ABBREV_STOPWORDS.has(w)
        ));

      for (const w of words) {
        const alias = SINGLE_WORD_ALIAS_LOOKUP.get(w);
        if (alias) {
          addEntry(alias.canonical, alias.matchTerms);
        } else {
          addEntry(w, [w]);
        }
      }
    }
  }

  return [...byCanonical.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([canonical, termSet]) => ({
      canonical,
      matchTerms: [...termSet].sort((a, b) => b.length - a.length || a.localeCompare(b)),
    }));
}

/**
 * Normalizes a raw Health Canada category label to our closed schema enum.
 */
export function normalizeAlertCategory(rawCategory) {
  const txt = String(rawCategory ?? '');
  if (/vaccin|biologiqu/i.test(txt)) return 'biologic-vaccine';
  if (/m[ée]dicament|radiopharmaceut/i.test(txt)) return 'drug';
  if (/produits de sant[ée] naturels/i.test(txt)) return 'natural-health-product';
  if (/mat[ée]riel m[ée]dical|instrument|dispositif/i.test(txt)) return 'medical-device';
  return 'health-product';
}

/**
 * Normalizes a Health Canada recall classification (checking III -> II -> I order).
 */
export function normalizeRecallClass(rawClass) {
  const txt = String(rawClass ?? '');
  if (/\bType\s*III\b/i.test(txt)) return 'Type III';
  if (/\bType\s*II\b/i.test(txt)) return 'Type II';
  if (/\bType\s*I\b/i.test(txt)) return 'Type I';
  if (/avis|advisory|communication/i.test(txt)) return 'Advisory';
  return 'Unknown';
}

/**
 * Strips HTML and replaces embedded consumer phone numbers, emails, or RAMQ patterns.
 */
export function scrubContactAndPhi(text, maxLen = 800) {
  const cleaned = cleanTextField(text, Math.max(maxLen * 2, 1600));
  if (!cleaned) return '';
  return cleaned
    .replace(EMAIL_RE, '[voir avis officiel Santé Canada]')
    .replace(PHONE_RE, '[voir avis officiel Santé Canada]')
    .replace(RAMQ_PII_RE, '[voir avis officiel Santé Canada]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Extracts explicit 8-digit Drug Identification Numbers (DINs) prefixed by DIN.
 */
export function extractExplicitDins(text) {
  const dins = new Set();
  const str = String(text ?? '');
  const re = /\bDIN\s*[:#-]?\s*(\d{8})\b/gi;
  let m;
  while ((m = re.exec(str)) !== null) {
    dins.add(m[1]);
  }
  return [...dins].sort();
}

/**
 * Matches canonical single-agent INNs (>= 4 chars, word-boundary) inside alert text.
 * Accepts either a raw string vocabulary or a pre-built canonical dictionary.
 */
export function matchInnsInText(text, innVocab = []) {
  const normText = normalizeAscii(text).replace(/[^a-z0-9]+/g, ' ').trim();
  if (!normText || !Array.isArray(innVocab) || innVocab.length === 0) return [];

  const canonicalDict = typeof innVocab[0] === 'string'
    ? buildCanonicalInnDictionary(innVocab)
    : innVocab;

  const matched = new Set();
  for (const entry of canonicalDict) {
    if (!entry?.canonical || !Array.isArray(entry.matchTerms)) continue;
    for (const term of entry.matchTerms) {
      const re = new RegExp(`(?:^|\\s)${escapeRegExp(term)}(?:$|\\s)`, 'i');
      if (re.test(normText)) {
        matched.add(entry.canonical);
        break;
      }
    }
    if (matched.size >= 12) break;
  }
  return [...matched].sort((a, b) => a.localeCompare(b)).slice(0, 12);
}

/**
 * Builds and validates a `pharmasoins-safety-alerts-v1` catalog from raw open data rows.
 */
export function buildSafetyAlertsCatalogFromRaw(
  rawRecords,
  {
    since = '2025-01-01',
    limit = 250,
    retrievedAt = new Date().toISOString().slice(0, 10),
    innVocab = [],
  } = {},
) {
  if (!Array.isArray(rawRecords)) {
    throw new Error('rawRecords must be an array');
  }

  const normalizedSince = /^\d{4}-\d{2}-\d{2}$/.test(String(since)) ? String(since) : '2025-01-01';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 250, 500));
  const canonicalVocab = buildCanonicalInnDictionary(innVocab);
  const candidates = [];

  for (const row of rawRecords) {
    if (!row || typeof row !== 'object') continue;
    const archivedFlag = String(row['Archivé'] ?? row.archived ?? '').trim();
    if (archivedFlag === '1') continue;
    if (!isPharmacyHealthRecall(row)) continue;

    const nid = String(row.NID ?? row.nid ?? '').trim();
    if (!/^\d{1,12}$/.test(nid)) continue;

    const publishedAt = String(row['Dernière mise à jour'] ?? row.publishedAt ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(publishedAt) || publishedAt < normalizedSince) continue;

    const rawUrl = String(row.URL ?? row.url ?? '').trim();
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      continue;
    }
    if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname.toLowerCase() !== 'recalls-rappels.canada.ca') {
      continue;
    }

    const title = scrubContactAndPhi(row.Titre ?? row.title, 360);
    if (!title) continue;

    const rawCategory = scrubContactAndPhi(row['Catégorie'] ?? row.category ?? 'Produits de santé', 200) || 'Produits de santé';
    const product = scrubContactAndPhi(row.Produit ?? row.product ?? title, 360) || title;
    const issue = scrubContactAndPhi(row['Problème'] ?? row.issue ?? title, 360) || title;
    const actionSummary = scrubContactAndPhi(row['Ce que vous devriez faire'] ?? row.actionSummary, 800)
      || 'Consulter la fiche officielle sur recalls-rappels.canada.ca et contacter le 811 ou 911 au besoin.';
    const organization = scrubContactAndPhi(row.Organization ?? row.organization ?? 'Santé Canada', 160) || 'Santé Canada';

    const fullText = [
      row.Titre,
      row.Produit,
      row['Problème'],
      row['Ce que vous devriez faire'],
    ].filter(Boolean).join(' ');

    candidates.push({
      id: `hc-${nid}`,
      nid,
      publishedAt,
      status: 'active',
      category: normalizeAlertCategory(rawCategory),
      rawCategory,
      recallClass: normalizeRecallClass(row['Classe de rappel'] ?? row.recallClass),
      title,
      product,
      issue,
      actionSummary,
      organization,
      url: parsedUrl.href,
      matchedInns: matchInnsInText(`${title} ${product} ${issue}`, canonicalVocab),
      dins: extractExplicitDins(fullText),
      retrievedAt,
      ttlDays: 7,
    });
  }

  candidates.sort((a, b) => (
    b.publishedAt.localeCompare(a.publishedAt)
    || (Number(b.nid) - Number(a.nid))
  ));

  const seenNid = new Set();
  const alerts = [];
  for (const item of candidates) {
    if (seenNid.has(item.nid)) continue;
    seenNid.add(item.nid);
    alerts.push(item);
    if (alerts.length >= safeLimit) break;
  }

  const catalog = {
    schemaVersion: SAFETY_ALERTS_V1_SCHEMA_VERSION,
    id: 'health-canada-pharmacy-recalls',
    jurisdiction: 'CA',
    effectiveDate: retrievedAt,
    retrievedAt,
    verificationStatus: 'community-proposed',
    title: {
      fr: 'Rappels et avis de sécurité pharmacie — Santé Canada (Données ouvertes OGL-Canada v2.0)',
      en: 'Health Canada Pharmacy Recalls & Safety Alerts (Open Data OGL-Canada v2.0)',
    },
    description: {
      fr: 'Extraction structurée des rappels et avis de sécurité actifs de Santé Canada pertinents à la pharmacie (médicaments, vaccins/biologiques et produits de santé naturels), triés par date de publication et classe de rappel (Type I à III).',
      en: 'Structured feed of active Health Canada recalls and safety alerts relevant to pharmacy practice (drugs, biologics/vaccines, and natural health products), ordered by publication date and recall class (Type I to III).',
    },
    disclaimer: {
      fr: 'Données automatiquement extraites du portail officiel recalls-rappels.canada.ca et non vérifiées par un clinicien humain. Vérifiez toujours l’avis officiel complet sur recalls-rappels.canada.ca (numéros de lot, DIN exacts et instructions de retour) avant toute intervention au dossier. En cas d’effet indésirable grave ou d’urgence vitale, appelez le 911 ; pour un triage clinique hors urgence, consultez Info-Santé 811.',
      en: 'Automatically extracted from official recalls-rappels.canada.ca open data; not human verified. Always confirm lot numbers, exact DINs, and corrective steps on recalls-rappels.canada.ca before acting. For severe symptoms or life-threatening reactions, call 911 immediately; for non-urgent symptom triage, contact Info-Santé 811.',
    },
    licence: {
      name: 'Open Government Licence - Canada',
      spdxOrTag: 'OGL-Canada-2.0',
      url: 'https://open.canada.ca/en/open-government-licence-canada',
    },
    provenance: {
      curationMode: 'automatically curated; not human verified',
      humanVerification: 'unverified',
      sourceId: 'health-canada-recalls-opendata',
      sourceUrl: RECALLS_OPENDATA_URL,
      lastReviewedAt: retrievedAt,
    },
    alerts,
  };

  const validation = validateSafetyAlertCatalog(catalog);
  if (!validation.ok) {
    throw new Error(`Safety alerts catalog failed validation: ${validation.errors.slice(0, 10).join('; ')}`);
  }
  return catalog;
}

function parseCliArgs(argv) {
  const out = {
    outPath: DEFAULT_OUT_PATH,
    since: '2025-01-01',
    limit: 250,
    rawDir: DEFAULT_RAW_ROOT,
    force: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) out.outPath = path.resolve(argv[++i]);
    else if (arg === '--since' && argv[i + 1]) out.since = argv[++i];
    else if (arg === '--limit' && argv[i + 1]) out.limit = Number(argv[++i]);
    else if (arg === '--raw-dir' && argv[i + 1]) out.rawDir = path.resolve(argv[++i]);
    else if (arg === '--force') out.force = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

const isMainModule = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/build-health-canada-recalls.mjs [--out file.json] [--since 2025-01-01] [--limit 250] [--raw-dir dir] [--force]');
    process.exit(0);
  }
  const fetchMeta = await fetchRegisteredSource({
    sourceId: 'health-canada-recalls-opendata',
    url: RECALLS_OPENDATA_URL,
    outDir: opts.rawDir,
    force: opts.force,
  });
  const rawRecords = JSON.parse(fs.readFileSync(fetchMeta.filePath, 'utf8'));
  const innVocab = collectProtocolInns(ROOT);
  const retrievedAt = fetchMeta.retrievedAt.slice(0, 10);
  const catalog = buildSafetyAlertsCatalogFromRaw(rawRecords, {
    since: opts.since,
    limit: opts.limit,
    retrievedAt,
    innVocab,
  });

  fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
  fs.writeFileSync(opts.outPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');

  const byClass = {};
  const byCategory = {};
  let withInns = 0;
  let withDins = 0;
  for (const a of catalog.alerts) {
    byClass[a.recallClass] = (byClass[a.recallClass] || 0) + 1;
    byCategory[a.category] = (byCategory[a.category] || 0) + 1;
    if (a.matchedInns.length > 0) withInns += 1;
    if (a.dins.length > 0) withDins += 1;
  }
  console.log(JSON.stringify({
    ok: true,
    outPath: opts.outPath,
    rawFile: fetchMeta.filePath,
    notModified: fetchMeta.notModified,
    rawTotal: Array.isArray(rawRecords) ? rawRecords.length : 0,
    alertCount: catalog.alerts.length,
    innVocabCount: innVocab.length,
    withInns,
    withDins,
    byClass,
    byCategory,
  }, null, 2));
}
