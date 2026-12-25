#!/usr/bin/env node
/**
 * Offline manual-drop importer for official RAMQ exception medication codes.
 * Rejects any input path located inside the Pharmasoins repository, scrubs
 * accidental PII patterns, validates against `validateRamqCodeCatalog`, and
 * emits deterministic sorted JSON. Never scrapes or bypasses WAF challenges.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RAMQ_SCHEMA_VERSION, validateRamqCodeCatalog } from '../clinical/shared/protocols.mjs';
import { assertOutsideRepo } from './enrich/fetch.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_OUT_PATH = path.join(ROOT, 'protocols', 'ramq-codes.json');
const DEFAULT_CITATION_URL = 'https://www.ramq.gouv.qc.ca/fr/professionnels/pharmaciens/medicaments/liste-medicaments';
const DEFAULT_CITATION_TITLE = 'RAMQ — Liste des médicaments (codes de médicaments d’exception)';
const ALLOWED_IMPORT_STATUSES = new Set(['needs-official-verification', 'community-proposed']);

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RAMQ_PII_RE = /(?<![\p{L}\p{N}])(?!(?:PMID|ISSN|ISBN)(?![\p{L}\p{N}]))[A-Z]{4}(?:\d{8}|[\s-]\d{4}[\s-]\d{4})(?![\p{L}\p{N}])/giu;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/g;

function scrubPiiText(value, counter) {
  if (typeof value !== 'string') return '';
  let text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ').trim();
  for (const re of [EMAIL_RE, PHONE_RE, RAMQ_PII_RE]) {
    re.lastIndex = 0;
    text = text.replace(re, () => {
      counter.count += 1;
      return '[redacted]';
    });
  }
  return text.replace(/\s+/gu, ' ').trim();
}

function firstValue(row, keys) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key) && row[key] !== undefined && row[key] !== null) {
      return row[key];
    }
  }
  return undefined;
}

function parseList(raw, counter, { splitRegex = /[|;]/u } = {}) {
  if (Array.isArray(raw)) {
    return raw.map((item) => scrubPiiText(String(item ?? ''), counter)).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(splitRegex).map((item) => scrubPiiText(item, counter)).filter(Boolean);
  }
  return [];
}

function normalizeLocalized(objVal, frVal, enVal, fallbackFr, fallbackEn, counter, maxLen = 2000) {
  let fr = '';
  let en = '';
  if (objVal && typeof objVal === 'object' && !Array.isArray(objVal)) {
    fr = scrubPiiText(String(objVal.fr ?? ''), counter);
    en = scrubPiiText(String(objVal.en ?? ''), counter);
  } else if (typeof objVal === 'string') {
    fr = scrubPiiText(objVal, counter);
    en = fr;
  }
  if (typeof frVal === 'string' && frVal.trim()) fr = scrubPiiText(frVal, counter);
  if (typeof enVal === 'string' && enVal.trim()) en = scrubPiiText(enVal, counter);
  if (!fr && en) fr = en;
  if (!en && fr) en = fr;
  if (!fr) fr = fallbackFr;
  if (!en) en = fallbackEn;
  return {
    fr: fr.slice(0, maxLen),
    en: en.slice(0, maxLen),
  };
}

function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Parse RFC-4180 CSV text into an array of row objects keyed by header names.
 */
export function parseCsvRfc4180(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((c) => c.trim().length > 0)) records.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((c) => c.trim().length > 0)) records.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (inQuotes) {
    throw new Error('Malformed CSV: unterminated quoted field');
  }
  row.push(field);
  if (row.some((c) => c.trim().length > 0)) records.push(row);
  if (records.length === 0) return [];

  const headers = records[0].map((h) => h.trim());
  const out = [];
  for (let r = 1; r < records.length; r += 1) {
    const obj = {};
    for (let c = 0; c < headers.length; c += 1) {
      if (!headers[c]) continue;
      obj[headers[c]] = records[r][c] ?? '';
    }
    out.push(obj);
  }
  return out;
}

/**
 * Pure helper converting raw manual-drop RAMQ exception rows into validated,
 * deterministically sorted `pharmasoins-ramq-v1` code entries.
 */
export function parseRamqExceptionDropRows(rows, options = {}) {
  if (!Array.isArray(rows)) {
    throw new Error('rows must be an array');
  }
  const sourceDate = options.sourceDate || utcToday();
  if (!DATE_RE.test(sourceDate)) {
    throw new Error(`Invalid sourceDate "${sourceDate}": expected YYYY-MM-DD`);
  }
  const defaultStatus = options.defaultStatus || 'needs-official-verification';
  if (!ALLOWED_IMPORT_STATUSES.has(defaultStatus)) {
    throw new Error(`Invalid defaultStatus "${defaultStatus}": only "needs-official-verification" or "community-proposed" are permitted`);
  }
  const defaultCategory = options.defaultCategory || 'medicament-exception';
  const defaultCitationUrl = options.defaultCitationUrl || DEFAULT_CITATION_URL;
  const defaultAuthority = options.defaultAuthority || 'RAMQ';
  const defaultCitationTitle = options.defaultCitationTitle || DEFAULT_CITATION_TITLE;

  const counter = { count: 0 };
  const warnings = [];
  const byCode = new Map();

  for (let idx = 0; idx < rows.length; idx += 1) {
    const raw = rows[idx];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      warnings.push(`Row ${idx}: skipped non-object row`);
      continue;
    }

    const codeRaw = firstValue(raw, ['code', 'exceptionCode', 'code_exception', 'codeException', 'CODE']);
    const code = typeof codeRaw === 'string' || typeof codeRaw === 'number'
      ? String(codeRaw).trim().toUpperCase()
      : '';
    if (!code) {
      warnings.push(`Row ${idx}: skipped missing code`);
      continue;
    }

    const categoryRaw = firstValue(raw, ['category', 'categorie']);
    const category = typeof categoryRaw === 'string' && categoryRaw.trim()
      ? scrubPiiText(categoryRaw, counter)
      : defaultCategory;

    const innRaw = firstValue(raw, ['inn', 'dci', 'genericName', 'denomination_commune', 'DENOMINATION_COMMUNE']);
    const inn = typeof innRaw === 'string' && innRaw.trim() ? scrubPiiText(innRaw, counter) : undefined;

    const classRaw = firstValue(raw, ['therapeuticClass', 'classeTherapeutique', 'classe_therapeutique', 'CLASSE']);
    const therapeuticClass = typeof classRaw === 'string' && classRaw.trim()
      ? scrubPiiText(classRaw, counter)
      : undefined;

    const appendixRaw = firstValue(raw, ['ramqAppendix', 'annexe', 'appendix', 'ANNEXE']);
    const ramqAppendix = typeof appendixRaw === 'string' && appendixRaw.trim()
      ? scrubPiiText(appendixRaw, counter)
      : undefined;

    const dinRaw = firstValue(raw, ['dinList', 'dins', 'din', 'DIN']);
    const dinList = parseList(dinRaw, counter, { splitRegex: /[|,;\s]+/u });

    const docDateRaw = firstValue(raw, ['sourceDocumentDate', 'source_document_date', 'date_publication']);
    const sourceDocumentDate = typeof docDateRaw === 'string' && docDateRaw.trim()
      ? docDateRaw.trim()
      : sourceDate;

    const effRaw = firstValue(raw, ['effectiveDate', 'effective_date']);
    const effectiveDate = typeof effRaw === 'string' && effRaw.trim() ? effRaw.trim() : sourceDocumentDate;

    const statusRaw = firstValue(raw, ['verificationStatus', 'verification_status']);
    let verificationStatus = defaultStatus;
    if (typeof statusRaw === 'string' && statusRaw.trim()) {
      const candidate = statusRaw.trim();
      if (candidate === 'pharmacist-verified') {
        throw new Error(`Row ${idx} (${code}): imported rows may never set verificationStatus to "pharmacist-verified"`);
      }
      verificationStatus = candidate;
    }

    const indObj = firstValue(raw, ['recognizedIndication', 'recognized_indication']);
    const indFr = firstValue(raw, ['recognizedIndicationFr', 'indication_fr', 'indicationFr', 'indication']);
    const indEn = firstValue(raw, ['recognizedIndicationEn', 'indication_en', 'indicationEn']);
    const hasIndication = Boolean(
      (indObj && (typeof indObj === 'string' ? indObj.trim() : (indObj.fr || indObj.en)))
      || (typeof indFr === 'string' && indFr.trim())
      || (typeof indEn === 'string' && indEn.trim()),
    );
    const recognizedIndication = hasIndication
      ? normalizeLocalized(indObj, indFr, indEn, '', '', counter, 2000)
      : undefined;

    const fallbackLabelFr = inn ? `Code ${code} — ${inn}` : `Code ${code}`;
    const fallbackLabelEn = inn ? `Code ${code} — ${inn}` : `Code ${code}`;
    const label = normalizeLocalized(
      firstValue(raw, ['label']),
      firstValue(raw, ['labelFr', 'label_fr']),
      firstValue(raw, ['labelEn', 'label_en']),
      fallbackLabelFr,
      fallbackLabelEn,
      counter,
      200,
    );

    const fallbackSummaryFr = recognizedIndication?.fr
      ? recognizedIndication.fr.slice(0, 600)
      : `Entrée importée pour le code RAMQ ${code} ; à vérifier directement dans la Liste des médicaments officielle.`;
    const fallbackSummaryEn = recognizedIndication?.en
      ? recognizedIndication.en.slice(0, 600)
      : `Imported entry for RAMQ code ${code}; verify directly in the official List of Medications.`;
    const summary = normalizeLocalized(
      firstValue(raw, ['summary']),
      firstValue(raw, ['summaryFr', 'summary_fr']),
      firstValue(raw, ['summaryEn', 'summary_en']),
      fallbackSummaryFr,
      fallbackSummaryEn,
      counter,
      600,
    );

    const durRaw = firstValue(raw, ['initialDurationMonths', 'duree_initiale_mois', 'initial_duration_months']);
    let initialDurationMonths;
    if (durRaw === '' || durRaw === null || durRaw === undefined) {
      initialDurationMonths = undefined;
    } else if (typeof durRaw === 'number') {
      initialDurationMonths = durRaw;
    } else {
      const parsedNum = Number(String(durRaw).trim());
      initialDurationMonths = Number.isFinite(parsedNum) ? parsedNum : String(durRaw).trim();
    }

    const renObj = firstValue(raw, ['renewalCriteria', 'renewal_criteria']);
    const renFr = firstValue(raw, ['renewalCriteriaFr', 'criteres_renouvellement', 'criteres_renouvellement_fr', 'renewal_fr']);
    const renEn = firstValue(raw, ['renewalCriteriaEn', 'criteres_renouvellement_en', 'renewal_en']);
    const hasRenewal = Boolean(
      (renObj && (typeof renObj === 'string' ? renObj.trim() : (renObj.fr || renObj.en)))
      || (typeof renFr === 'string' && renFr.trim())
      || (typeof renEn === 'string' && renEn.trim()),
    );
    const renewalCriteria = hasRenewal
      ? normalizeLocalized(renObj, renFr, renEn, '', '', counter, 2000)
      : undefined;

    const conditions = parseList(firstValue(raw, ['conditions', 'conditions_fr']), counter);
    const exclusions = parseList(firstValue(raw, ['exclusions', 'exclusions_fr']), counter);
    const relatedProtocolIds = parseList(firstValue(raw, ['relatedProtocolIds', 'related_protocol_ids']), counter, { splitRegex: /[|,;\s]+/u });

    let citations;
    if (Array.isArray(raw.citations) && raw.citations.length > 0) {
      citations = raw.citations.map((c) => ({
        authority: scrubPiiText(String(c?.authority || defaultAuthority), counter),
        title: scrubPiiText(String(c?.title || defaultCitationTitle), counter),
        url: typeof c?.url === 'string' ? c.url.trim() : '',
        publishedDate: typeof c?.publishedDate === 'string' && c.publishedDate.trim() ? c.publishedDate.trim() : sourceDocumentDate,
      }));
    } else {
      const citUrlRaw = firstValue(raw, ['citationUrl', 'sourceUrl', 'url']);
      const citUrl = typeof citUrlRaw === 'string' && citUrlRaw.trim() ? citUrlRaw.trim() : defaultCitationUrl;
      const citTitleRaw = firstValue(raw, ['citationTitle', 'sourceTitle']);
      const citTitle = typeof citTitleRaw === 'string' && citTitleRaw.trim()
        ? scrubPiiText(citTitleRaw, counter)
        : defaultCitationTitle;
      const citAuthRaw = firstValue(raw, ['authority', 'citationAuthority']);
      const citAuth = typeof citAuthRaw === 'string' && citAuthRaw.trim()
        ? scrubPiiText(citAuthRaw, counter)
        : defaultAuthority;
      citations = [{
        authority: citAuth,
        title: citTitle,
        url: citUrl,
        publishedDate: sourceDocumentDate,
      }];
    }

    const existing = byCode.get(code);
    if (existing) {
      existing.dinList = [...new Set([...(existing.dinList || []), ...dinList])].sort();
      existing.conditions = [...new Set([...existing.conditions, ...conditions])];
      existing.exclusions = [...new Set([...existing.exclusions, ...exclusions])];
      existing.relatedProtocolIds = [...new Set([...(existing.relatedProtocolIds || []), ...relatedProtocolIds])].sort();
      if (!existing.dinList.length) delete existing.dinList;
      if (!existing.relatedProtocolIds.length) delete existing.relatedProtocolIds;
      for (const cit of citations) {
        if (!existing.citations.some((c) => c.url === cit.url)) existing.citations.push(cit);
      }
      continue;
    }

    const entry = {
      code,
      category,
      label,
      summary,
      verificationStatus,
      effectiveDate,
      conditions,
      exclusions,
      citations,
    };
    if (inn) entry.inn = inn;
    if (therapeuticClass) entry.therapeuticClass = therapeuticClass;
    if (ramqAppendix) entry.ramqAppendix = ramqAppendix;
    if (dinList.length > 0) entry.dinList = [...new Set(dinList)].sort();
    if (recognizedIndication) entry.recognizedIndication = recognizedIndication;
    if (initialDurationMonths !== undefined) entry.initialDurationMonths = initialDurationMonths;
    if (renewalCriteria) entry.renewalCriteria = renewalCriteria;
    if (relatedProtocolIds.length > 0) {
      entry.relatedProtocolIds = [...new Set(relatedProtocolIds)].sort();
      for (const pid of entry.relatedProtocolIds) {
        if (!SLUG_RE.test(pid)) {
          warnings.push(`Row ${idx} (${code}): keeping invalid relatedProtocolId "${pid}" for validator check`);
        }
      }
    }
    entry.sourceDocumentDate = sourceDocumentDate;
    byCode.set(code, entry);
  }

  const codes = [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code, 'en'));
  return {
    codes,
    warnings,
    scrubbedCount: counter.count,
  };
}

function loadDropRows(inputPath) {
  const rawText = fs.readFileSync(inputPath, 'utf8');
  const ext = path.extname(inputPath).toLowerCase();
  if (ext === '.csv') {
    return parseCsvRfc4180(rawText);
  }
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (ext === '.json' || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed.codes)) return parsed.codes;
      if (Array.isArray(parsed.rows)) return parsed.rows;
      if (Array.isArray(parsed.items)) return parsed.items;
    }
    throw new Error('JSON drop must be an array or an object with codes, rows, or items array');
  }
  return parseCsvRfc4180(rawText);
}

function parseCliArgs(argv) {
  const opts = {
    input: null,
    mergeExisting: false,
    out: DEFAULT_OUT_PATH,
    sourceDate: utcToday(),
    status: 'needs-official-verification',
    dryRun: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' && argv[i + 1]) opts.input = argv[++i];
    else if (arg === '--merge-existing') opts.mergeExisting = true;
    else if (arg === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (arg === '--source-date' && argv[i + 1]) opts.sourceDate = argv[++i];
    else if (arg === '--status' && argv[i + 1]) opts.status = argv[++i];
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || !opts.input) {
    console.log('Usage: node scripts/import-ramq-exception-codes.mjs --input <outside-repo-path> [--merge-existing] [--out <path>] [--source-date <YYYY-MM-DD>] [--status <needs-official-verification|community-proposed>] [--dry-run] [--json]');
    process.exit(opts.help ? 0 : 1);
  }

  const resolvedInput = fs.existsSync(opts.input)
    ? fs.realpathSync(opts.input)
    : path.resolve(opts.input);
  assertOutsideRepo(resolvedInput, ROOT);

  const rawRows = loadDropRows(resolvedInput);
  const parsed = parseRamqExceptionDropRows(rawRows, {
    sourceDate: opts.sourceDate,
    defaultStatus: opts.status,
  });

  const mergedMap = new Map();
  if (opts.mergeExisting && fs.existsSync(opts.out)) {
    const existing = JSON.parse(fs.readFileSync(opts.out, 'utf8'));
    for (const entry of existing.codes ?? []) {
      if (entry?.code) mergedMap.set(String(entry.code).toUpperCase(), entry);
    }
  }
  for (const entry of parsed.codes) {
    mergedMap.set(entry.code, entry);
  }

  const catalog = {
    schemaVersion: RAMQ_SCHEMA_VERSION,
    updatedAt: opts.sourceDate,
    codes: [...mergedMap.values()].sort((a, b) => a.code.localeCompare(b.code, 'en')),
  };

  const validation = validateRamqCodeCatalog(catalog);
  if (!validation.ok) {
    const errPayload = {
      ok: false,
      errors: validation.errors,
      warnings: parsed.warnings,
      scrubbedCount: parsed.scrubbedCount,
    };
    console.error(opts.json ? JSON.stringify(errPayload, null, 2) : `Validation failed: ${validation.errors.join('; ')}`);
    process.exit(1);
  }

  if (!opts.dryRun) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  }

  const summary = {
    ok: true,
    dryRun: opts.dryRun,
    outPath: opts.out,
    importedCount: parsed.codes.length,
    totalCount: catalog.codes.length,
    scrubbedCount: parsed.scrubbedCount,
    warnings: parsed.warnings,
    sourceDate: opts.sourceDate,
  };
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`RAMQ import ${opts.dryRun ? '(dry-run) ' : ''}OK: imported=${summary.importedCount}, total=${summary.totalCount}, scrubbed=${summary.scrubbedCount}, out=${summary.outPath}`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`import-ramq-exception-codes error: ${err?.message || String(err)}`);
    process.exit(1);
  }
}
