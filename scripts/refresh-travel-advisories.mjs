#!/usr/bin/env node
/**
 * Refreshes GAC/PHAC citation publication dates in
 * `protocols/travel-destinations/quebec-travel-destinations.json` using official
 * Global Affairs Canada Open Data (`OGL-Canada-2.0`) under source-registry gating.
 *
 * Strictly syncs metadata & citation publication dates — never mutates clinical prose.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTravelDestinationCatalog } from '../clinical/shared/travel-destinations.mjs';
import { DEFAULT_RAW_ROOT, fetchRegisteredSource } from './enrich/fetch.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_CATALOG_PATH = path.join(ROOT, 'protocols', 'travel-destinations', 'quebec-travel-destinations.json');

export const GAC_SOURCE_ID = 'gac-phac-travel-health';
export const GAC_TRAVEL_ADVISORIES_URL = 'https://data.international.gc.ca/travel-voyage/index-alpha-fra.json';

const ISO_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/;
const EXACT_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const GAC_HOST_SET = new Set([
  'voyage.gc.ca',
  'www.voyage.gc.ca',
  'travel.gc.ca',
  'www.travel.gc.ca',
]);

function sha256Text(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function extractGacDate(entry) {
  const raw = entry?.['date-published']?.date;
  if (typeof raw !== 'string') return null;
  const m = ISO_DATE_PREFIX_RE.exec(raw.trim());
  return m ? m[1] : null;
}

function isGacCitation(citation) {
  if (!citation || typeof citation !== 'object') return false;
  if (typeof citation.id === 'string' && citation.id.toLowerCase().endsWith('-gac')) {
    return true;
  }
  if (typeof citation.url === 'string') {
    try {
      const host = new URL(citation.url).hostname.toLowerCase();
      return GAC_HOST_SET.has(host);
    } catch {
      return false;
    }
  }
  return false;
}

function buildGacIso2Index(gacJson) {
  const data = gacJson?.data && typeof gacJson.data === 'object' && !Array.isArray(gacJson.data)
    ? gacJson.data
    : {};
  const byIso = new Map();

  // Pass 1: prefer top-level country entries (keys without region suffix like "PT-20").
  for (const [key, entry] of Object.entries(data)) {
    if (!entry || typeof entry !== 'object' || key.includes('-')) continue;
    const countryIso = String(entry['country-iso'] || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(countryIso) && !byIso.has(countryIso)) {
      byIso.set(countryIso, entry);
    }
  }

  // Pass 2: match exact 2-letter keys.
  for (const [key, entry] of Object.entries(data)) {
    if (!entry || typeof entry !== 'object') continue;
    const upperKey = String(key).trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(upperKey) && !byIso.has(upperKey)) {
      byIso.set(upperKey, entry);
    }
  }

  // Pass 3: fallback to any remaining country-iso entries.
  for (const entry of Object.values(data)) {
    if (!entry || typeof entry !== 'object') continue;
    const countryIso = String(entry['country-iso'] || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(countryIso) && !byIso.has(countryIso)) {
      byIso.set(countryIso, entry);
    }
  }

  return byIso;
}

/**
 * Pure helper that merges GAC Open Data publication dates into a cloned travel catalog
 * without modifying clinical prose or mutating the input catalog.
 */
export function mergeGacTravelAdvisories(
  catalog,
  gacJson,
  { forceTouch = false, today = new Date().toISOString().slice(0, 10) } = {},
) {
  if (!catalog || typeof catalog !== 'object' || !Array.isArray(catalog.destinations)) {
    throw new Error('mergeGacTravelAdvisories requires a valid travel destination catalog object.');
  }
  const safeToday = EXACT_ISO_DATE_RE.test(String(today))
    ? String(today)
    : new Date().toISOString().slice(0, 10);

  const sha256Before = sha256Text(JSON.stringify(catalog));
  const nextCatalog = structuredClone(catalog);
  const gacByIso = buildGacIso2Index(gacJson);

  let matchedDestinations = 0;
  let updatedCitations = 0;
  let dataChanged = false;

  for (const dest of nextCatalog.destinations) {
    if (!dest || typeof dest !== 'object') continue;
    const iso2 = String(dest.iso2 || '').trim().toUpperCase();
    const gacEntry = gacByIso.get(iso2);
    if (!gacEntry) continue;

    matchedDestinations += 1;
    const gacDate = extractGacDate(gacEntry);
    let destUpdated = false;

    if (gacDate && Array.isArray(dest.citations)) {
      for (const cit of dest.citations) {
        if (!isGacCitation(cit)) continue;
        if (cit.publishedDate !== gacDate) {
          cit.publishedDate = gacDate;
          updatedCitations += 1;
          destUpdated = true;
          dataChanged = true;
        }
      }
    }

    if (destUpdated || forceTouch) {
      if (dest.retrievedAt !== safeToday) {
        dest.retrievedAt = safeToday;
      }
    }
  }

  if (dataChanged || forceTouch) {
    nextCatalog.effectiveDate = safeToday;
    if (nextCatalog.provenance && typeof nextCatalog.provenance === 'object') {
      nextCatalog.provenance.lastReviewedAt = safeToday;
    }
  }

  const sha256After = sha256Text(JSON.stringify(nextCatalog));
  const changed = sha256After !== sha256Before || Boolean(forceTouch);

  return {
    catalog: nextCatalog,
    changed,
    matchedDestinations,
    updatedCitations,
    sha256Before,
    sha256After,
  };
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function parseCliArgs(argv) {
  const out = {
    catalogPath: DEFAULT_CATALOG_PATH,
    rawDir: DEFAULT_RAW_ROOT,
    forceTouch: false,
    dryRun: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--catalog' && argv[i + 1]) out.catalogPath = path.resolve(argv[++i]);
    else if (arg === '--raw-dir' && argv[i + 1]) out.rawDir = path.resolve(argv[++i]);
    else if (arg === '--force-touch') out.forceTouch = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/refresh-travel-advisories.mjs [--catalog file.json] [--raw-dir dir] [--force-touch] [--dry-run] [--json]');
    process.exit(0);
  }

  const fetchMeta = await fetchRegisteredSource({
    sourceId: GAC_SOURCE_ID,
    url: GAC_TRAVEL_ADVISORIES_URL,
    outDir: opts.rawDir,
  });

  const gacJson = JSON.parse(fs.readFileSync(fetchMeta.filePath, 'utf8'));
  const currentCatalog = JSON.parse(fs.readFileSync(opts.catalogPath, 'utf8'));
  const today = fetchMeta.retrievedAt.slice(0, 10);

  const merged = mergeGacTravelAdvisories(currentCatalog, gacJson, {
    forceTouch: opts.forceTouch,
    today,
  });

  const validation = validateTravelDestinationCatalog(merged.catalog);
  if (!validation.ok) {
    throw new Error(`Refreshed travel destination catalog failed validation: ${validation.errors.slice(0, 10).join('; ')}`);
  }

  let wroteFile = false;
  if (merged.changed && !opts.dryRun) {
    writeFileAtomic(opts.catalogPath, `${JSON.stringify(merged.catalog, null, 2)}\n`);
    wroteFile = true;
  }

  const summary = {
    ok: true,
    mode: opts.dryRun ? 'dry-run' : 'live',
    catalogPath: opts.catalogPath,
    sourceId: GAC_SOURCE_ID,
    notModified: fetchMeta.notModified,
    destinationCount: merged.catalog.destinations.length,
    matchedDestinations: merged.matchedDestinations,
    updatedCitations: merged.updatedCitations,
    forceTouch: opts.forceTouch,
    changed: merged.changed,
    wroteFile,
    effectiveDate: merged.catalog.effectiveDate,
    lastReviewedAt: merged.catalog.provenance?.lastReviewedAt ?? null,
    sha256Before: merged.sha256Before,
    sha256After: merged.sha256After,
  };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(
      `Travel advisories refresh (${summary.mode}): matched=${summary.matchedDestinations}/${summary.destinationCount}, `
      + `updatedCitations=${summary.updatedCitations}, changed=${summary.changed}, wroteFile=${summary.wroteFile}, `
      + `effectiveDate=${summary.effectiveDate}`,
    );
  }
}

const isMainModule = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  main().catch((err) => {
    console.error(`refresh-travel-advisories error: ${err?.message || String(err)}`);
    process.exit(1);
  });
}
