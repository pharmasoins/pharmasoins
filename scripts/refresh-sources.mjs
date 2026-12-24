#!/usr/bin/env node
/**
 * Audits `protocols/sources/registry.json` and computes pack freshness against
 * category TTLs across `protocols/*` without making unsolicited network calls.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluatePackFreshness,
  validateSourceRegistry,
} from '../clinical/shared/source-registry.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const PACK_FOLDER_TTL_HOURS = Object.freeze({
  'safety-alerts': 24,
  'travel-destinations': 168,
  'drug-references': 720,
  'drug-interactions': 720,
  'lactation-pregnancy': 720,
  'pediatric-dosing': 720,
  'renal-hepatic-dosing': 720,
  'counter-matrices': 720,
  'piq-vaccines': 720,
  billing: 720,
  activities: 720,
  'clinical-evidence': 2160,
  conditions: 2160,
  guidelines: 2160,
  'practice-notes': 2160,
  'lab-intervals': 2160,
  'lab-requisitions': 2160,
});

const PACK_FOLDERS = Object.keys(PACK_FOLDER_TTL_HOURS);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function pickPackDate(doc) {
  if (!doc || typeof doc !== 'object') return null;
  const candidates = [
    doc.updatedAt,
    doc.lastReviewedAt,
    doc.provenance?.lastReviewedAt,
    doc.effectiveDate,
    doc.publishedAt,
    doc.retrievedAt,
  ];
  for (const val of candidates) {
    if (typeof val === 'string') {
      const dateOnly = val.slice(0, 10);
      if (ISO_DATE_RE.test(dateOnly)) return dateOnly;
    }
  }
  return null;
}

/**
 * Validates the source registry and audits pack freshness across all protocol folders.
 */
export function auditSourcesAndFreshness({ root = ROOT, nowMs = Date.now() } = {}) {
  const registryPath = path.join(root, 'protocols', 'sources', 'registry.json');
  let registryValid = false;
  let registryErrors = [];
  let sources = [];

  if (!fs.existsSync(registryPath)) {
    registryErrors.push('Missing protocols/sources/registry.json');
  } else {
    try {
      const parsed = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      const res = validateSourceRegistry(parsed);
      registryValid = res.ok;
      registryErrors = res.errors;
      sources = Array.isArray(parsed.sources) ? parsed.sources : [];
    } catch (err) {
      registryErrors.push(`Failed to parse protocols/sources/registry.json: ${err.message}`);
    }
  }

  const byStatus = { active: 0, 'manual-drop': 0, 'permission-required': 0, disabled: 0 };
  const byRightsStatus = { open: 0, attribution: 0, 'cite-only': 0, 'permission-required': 0, forbidden: 0 };
  for (const src of sources) {
    if (src && typeof src.status === 'string') {
      byStatus[src.status] = (byStatus[src.status] || 0) + 1;
    }
    if (src && typeof src.rightsStatus === 'string') {
      byRightsStatus[src.rightsStatus] = (byRightsStatus[src.rightsStatus] || 0) + 1;
    }
  }

  const packs = [];
  const byFolder = {};
  let freshCount = 0;
  let staleCount = 0;

  for (const folder of PACK_FOLDERS) {
    const dir = path.join(root, 'protocols', folder);
    const ttlHours = PACK_FOLDER_TTL_HOURS[folder];
    byFolder[folder] = { total: 0, fresh: 0, stale: 0, ttlHours };
    if (!fs.existsSync(dir)) continue;

    const files = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
      .sort();

    for (const file of files) {
      const relFile = path.posix.join('protocols', folder, file);
      let updatedDate = null;
      let parseError = null;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        updatedDate = pickPackDate(parsed);
      } catch (err) {
        parseError = err.message;
      }

      const freshness = evaluatePackFreshness({ updatedDate, ttlHours, nowMs });
      byFolder[folder].total += 1;
      if (freshness.stale) {
        staleCount += 1;
        byFolder[folder].stale += 1;
      } else {
        freshCount += 1;
        byFolder[folder].fresh += 1;
      }

      packs.push({
        file: relFile,
        folder,
        ...freshness,
        ...(parseError ? { parseError } : {}),
      });
    }
  }

  const totalPacks = packs.length;
  const staleRatio = totalPacks > 0 ? Math.round((staleCount / totalPacks) * 10000) / 10000 : 0;

  return {
    ok: registryValid,
    registryValid,
    registryErrors,
    sourceCounts: {
      total: sources.length,
      byStatus,
      byRightsStatus,
    },
    packCounts: {
      total: totalPacks,
      fresh: freshCount,
      stale: staleCount,
      byFolder,
    },
    staleRatio,
    packs,
  };
}

function formatTextReport(report) {
  const lines = [
    `Source Registry: ${report.registryValid ? 'VALID' : 'INVALID'} (${report.sourceCounts.total} sources)`,
    `  Statuses: active=${report.sourceCounts.byStatus.active}, manual-drop=${report.sourceCounts.byStatus['manual-drop']}, permission-required=${report.sourceCounts.byStatus['permission-required']}, disabled=${report.sourceCounts.byStatus.disabled}`,
  ];
  if (report.registryErrors.length > 0) {
    lines.push('  Registry Errors:');
    for (const err of report.registryErrors) lines.push(`    - ${err}`);
  }
  lines.push(
    `Packs Freshness: total=${report.packCounts.total}, fresh=${report.packCounts.fresh}, stale=${report.packCounts.stale} (staleRatio=${report.staleRatio})`
  );
  for (const [folder, counts] of Object.entries(report.packCounts.byFolder)) {
    if (counts.total === 0) continue;
    lines.push(`  - ${folder}: total=${counts.total}, fresh=${counts.fresh}, stale=${counts.stale} (ttl=${counts.ttlHours}h)`);
  }
  return lines.join('\n');
}

const isMainModule = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const args = new Set(process.argv.slice(2));
  const asJson = args.has('--json');
  const check = args.has('--check');
  const report = auditSourcesAndFreshness({ root: ROOT });

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTextReport(report));
  }

  if (check && !report.registryValid) {
    process.exit(1);
  }
}
