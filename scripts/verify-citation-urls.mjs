#!/usr/bin/env node
/**
 * Pharmasoins citation & primary reference URL auditor.
 *
 * Collects unique citation URLs from v2 clinical protocol JSON files and
 * `protocols/references-catalog.json`, then executes bounded HEAD probes with
 * GET fallback to detect dead links (404/410) vs. WAF/network blocks.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const HEAD_FALLBACK_STATUSES = new Set([400, 403, 405]);

function addCitationSource(byUrl, rawUrl, source) {
  if (typeof rawUrl !== 'string') return;
  const url = rawUrl.trim();
  if (!url) return;
  if (!byUrl.has(url)) {
    byUrl.set(url, new Set());
  }
  byUrl.get(url).add(source);
}

/**
 * Collect sorted unique citation URLs and their source identifiers across
 * v2 clinical protocol files and optionally `protocols/references-catalog.json`.
 */
export function collectCitationUrls({ root = ROOT, includeCatalog = true } = {}) {
  const byUrl = new Map();
  const condDir = path.join(root, 'protocols', 'conditions');
  const guideDir = path.join(root, 'protocols', 'guidelines');
  const evidenceDir = path.join(root, 'protocols', 'clinical-evidence');
  const drugRefDir = path.join(root, 'protocols', 'drug-references');
  const drugIntDir = path.join(root, 'protocols', 'drug-interactions');
  const lactPregDir = path.join(root, 'protocols', 'lactation-pregnancy');
  const pedDoseDir = path.join(root, 'protocols', 'pediatric-dosing');
  const renalHepDir = path.join(root, 'protocols', 'renal-hepatic-dosing');
  const counterMatricesDir = path.join(root, 'protocols', 'counter-matrices');
  const travelDestDir = path.join(root, 'protocols', 'travel-destinations');
  const piqVacDir = path.join(root, 'protocols', 'piq-vaccines');
  const labIntervalsDir = path.join(root, 'protocols', 'lab-intervals');
  const labRequisitionsDir = path.join(root, 'protocols', 'lab-requisitions');
  const safetyAlertsDir = path.join(root, 'protocols', 'safety-alerts');

  if (fs.existsSync(condDir)) {
    const files = fs.readdirSync(condDir).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      const proto = JSON.parse(fs.readFileSync(path.join(condDir, file), 'utf8'));
      if (proto?.schemaVersion !== 'pharmasoins-protocol-v2') continue;
      const protoId = typeof proto.id === 'string' && proto.id.trim() ? proto.id.trim() : file;
      for (const cit of proto.citations ?? []) {
        const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
        addCitationSource(byUrl, cit?.url, `protocol:${protoId}#${citId}`);
      }
    }
  }

  if (fs.existsSync(guideDir)) {
    const files = fs.readdirSync(guideDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const guide = JSON.parse(fs.readFileSync(path.join(guideDir, file), 'utf8'));
      if (guide?.schemaVersion !== 'pharmasoins-guideline-v1') continue;
      const guideId = typeof guide.id === 'string' && guide.id.trim() ? guide.id.trim() : file;
      for (const cit of guide.citations ?? []) {
        const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
        addCitationSource(byUrl, cit?.url, `guideline:${guideId}#${citId}`);
      }
      for (const res of guide.publicPatientResources ?? []) {
        const resId = typeof res?.id === 'string' && res.id.trim() ? res.id.trim() : 'resource';
        addCitationSource(byUrl, res?.url, `guideline:${guideId}#resource:${resId}`);
      }
    }
  }

  if (fs.existsSync(evidenceDir)) {
    const files = fs.readdirSync(evidenceDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const pack = JSON.parse(fs.readFileSync(path.join(evidenceDir, file), 'utf8'));
      if (pack?.schemaVersion !== 'pharmasoins-clinical-evidence-v1') continue;
      const packId = typeof pack.id === 'string' && pack.id.trim() ? pack.id.trim() : file;
      for (const item of pack.items ?? []) {
        const itemId = typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : 'item';
        for (const cit of item.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `evidence:${packId}/${itemId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(drugRefDir)) {
    const files = fs.readdirSync(drugRefDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(drugRefDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-drug-reference-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      for (const entry of catalog.entries ?? []) {
        const entryId = typeof entry?.id === 'string' && entry.id.trim() ? entry.id.trim() : 'entry';
        for (const cit of entry.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `drugref:${catId}/${entryId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(travelDestDir)) {
    const files = fs.readdirSync(travelDestDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(travelDestDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-travel-destinations-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      for (const dest of catalog.destinations ?? []) {
        const destId = typeof dest?.id === 'string' && dest.id.trim() ? dest.id.trim() : 'dest';
        for (const cit of dest.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `traveldest:${catId}/${destId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(piqVacDir)) {
    const files = fs.readdirSync(piqVacDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(piqVacDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-piq-vaccines-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      for (const vac of catalog.vaccines ?? []) {
        const vacId = typeof vac?.id === 'string' && vac.id.trim() ? vac.id.trim() : 'vaccine';
        for (const cit of vac.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `piqvaccine:${catId}/${vacId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(labIntervalsDir)) {
    const files = fs.readdirSync(labIntervalsDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(labIntervalsDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-lab-intervals-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      for (const entry of catalog.intervals ?? []) {
        const intId = typeof entry?.id === 'string' && entry.id.trim() ? entry.id.trim() : 'interval';
        for (const cit of entry.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `labinterval:${catId}/${intId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(drugIntDir)) {
    const files = fs.readdirSync(drugIntDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(drugIntDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-drug-interactions-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      for (const pair of catalog.interactions ?? []) {
        const pairId = typeof pair?.id === 'string' && pair.id.trim() ? pair.id.trim() : 'pair';
        for (const cit of pair.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `drugint:${catId}/${pairId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(lactPregDir)) {
    const files = fs.readdirSync(lactPregDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(lactPregDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-lactation-pregnancy-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      for (const profile of catalog.profiles ?? []) {
        const pId = typeof profile?.id === 'string' && profile.id.trim() ? profile.id.trim() : 'profile';
        for (const cit of profile.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `lactpreg:${catId}/${pId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(pedDoseDir)) {
    const files = fs.readdirSync(pedDoseDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(pedDoseDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-pediatric-dosing-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      for (const rule of catalog.rules ?? []) {
        const rId = typeof rule?.id === 'string' && rule.id.trim() ? rule.id.trim() : 'rule';
        for (const cit of rule.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `peddose:${catId}/${rId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(renalHepDir)) {
    const files = fs.readdirSync(renalHepDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(renalHepDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-renal-hepatic-dosing-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      for (const item of [...(catalog.rules ?? []), ...(catalog.sickDayRules ?? [])]) {
        const itemId = typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : 'item';
        for (const cit of item.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `renalhep:${catId}/${itemId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(counterMatricesDir)) {
    const files = fs.readdirSync(counterMatricesDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(counterMatricesDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-counter-matrix-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      for (const item of [...(catalog.rules ?? []), ...(catalog.platforms ?? []), ...(catalog.steroids ?? []), ...(catalog.ftuRules ?? [])]) {
        const itemId = typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : 'item';
        for (const cit of item.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `countermatrix:${catId}/${itemId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(labRequisitionsDir)) {
    const files = fs.readdirSync(labRequisitionsDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(labRequisitionsDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-lab-requisitions-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      for (const item of [...(catalog.forms ?? []), ...(catalog.tests ?? []), ...(catalog.followUpPanels ?? [])]) {
        const itemId = typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : 'item';
        for (const cit of item.citations ?? []) {
          const citId = typeof cit?.id === 'string' && cit.id.trim() ? cit.id.trim() : 'citation';
          addCitationSource(byUrl, cit?.url, `labreq:${catId}/${itemId}#${citId}`);
        }
      }
    }
  }

  if (fs.existsSync(safetyAlertsDir)) {
    const files = fs.readdirSync(safetyAlertsDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      const catalog = JSON.parse(fs.readFileSync(path.join(safetyAlertsDir, file), 'utf8'));
      if (catalog?.schemaVersion !== 'pharmasoins-safety-alerts-v1') continue;
      const catId = typeof catalog.id === 'string' && catalog.id.trim() ? catalog.id.trim() : file;
      addCitationSource(byUrl, catalog?.provenance?.sourceUrl, `safetyalerts:${catId}#source`);
      addCitationSource(byUrl, catalog?.licence?.url, `safetyalerts:${catId}#licence`);
    }
  }

  if (includeCatalog) {
    const catalogPath = path.join(root, 'protocols', 'references-catalog.json');
    if (fs.existsSync(catalogPath)) {
      const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
      for (const ref of catalog?.references ?? []) {
        const refId = typeof ref?.id === 'string' && ref.id.trim() ? ref.id.trim() : 'reference';
        addCitationSource(byUrl, ref?.url, `catalog:${refId}`);
      }
    }
  }

  return Array.from(byUrl.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([url, sources]) => ({
      url,
      sources: Array.from(sources).sort((a, b) => a.localeCompare(b)),
    }));
}

function shouldFallbackToGet(status) {
  return HEAD_FALLBACK_STATUSES.has(status) || status >= 500;
}

async function probeMethod(url, method, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  let res = null;
  try {
    res = await fetchImpl(url, {
      method,
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': 'PharmasoinsCitationAuditor/1.0 (+https://pharmasoins.ca)',
        accept: 'text/html,application/pdf,application/xhtml+xml,*/*;q=0.8',
      },
    });
    const status = Number(res?.status ?? 0);
    const finalUrl = typeof res?.url === 'string' && res.url ? res.url : url;
    return { status, finalUrl, method, error: null };
  } catch (err) {
    return {
      status: 0,
      finalUrl: url,
      method,
      error: err?.name === 'AbortError' ? `Timeout after ${timeoutMs}ms` : (err?.message || String(err)),
    };
  } finally {
    clearTimeout(timer);
    try {
      await res?.body?.cancel?.();
    } catch {
      // Ignore stream cancellation failures on closed or mocked responses.
    }
  }
}

async function probeCitationEntry(entry, { timeoutMs, fetchImpl }) {
  let probe = await probeMethod(entry.url, 'HEAD', timeoutMs, fetchImpl);
  if (shouldFallbackToGet(probe.status)) {
    probe = await probeMethod(entry.url, 'GET', timeoutMs, fetchImpl);
  }
  return {
    url: entry.url,
    status: probe.status,
    method: probe.method,
    finalUrl: probe.finalUrl,
    ...(probe.error ? { error: probe.error } : {}),
    sources: entry.sources,
  };
}

/**
 * Probe collected citation URLs using bounded concurrency (HEAD with GET fallback).
 * Returns categorized results where only 404/410 fail `ok`.
 */
export async function auditCitationUrls({
  root = ROOT,
  includeCatalog = true,
  concurrency = 10,
  timeoutMs = 10000,
  fetchImpl = fetch,
} = {}) {
  const entries = collectCitationUrls({ root, includeCatalog });
  const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10000;
  const safeConcurrency = Math.max(1, Math.min(entries.length || 1, Math.floor(Number(concurrency) || 10)));

  const probed = new Array(entries.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < entries.length) {
      const idx = nextIndex++;
      probed[idx] = await probeCitationEntry(entries[idx], { timeoutMs: safeTimeoutMs, fetchImpl });
    }
  }

  if (entries.length > 0) {
    await Promise.all(Array.from({ length: safeConcurrency }, () => worker()));
  }

  let okCount = 0;
  const broken = [];
  const wafOrNetwork = [];

  for (const item of probed) {
    if (item.status >= 200 && item.status < 400) {
      okCount += 1;
    } else if (item.status === 404 || item.status === 410) {
      broken.push(item);
    } else {
      wafOrNetwork.push(item);
    }
  }

  return {
    ok: broken.length === 0,
    total: entries.length,
    okCount,
    brokenCount: broken.length,
    wafOrNetworkCount: wafOrNetwork.length,
    broken,
    wafOrNetwork,
  };
}

function parseCliArgs(argv) {
  const opts = {
    json: false,
    includeCatalog: true,
    timeoutMs: 10000,
    concurrency: 10,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--no-catalog') opts.includeCatalog = false;
    else if (arg === '--timeout' && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --timeout value: "${argv[i]}"`);
      }
      opts.timeoutMs = parsed;
    } else if (arg === '--concurrency' && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error(`Invalid --concurrency value: "${argv[i]}"`);
      }
      opts.concurrency = parsed;
    } else {
      throw new Error(`Unknown or incomplete CLI argument: "${arg}"`);
    }
  }
  return opts;
}

function formatSummary(report) {
  const lines = [
    `Citation URL audit: ${report.ok ? 'PASS' : 'FAIL'} (total=${report.total}, ok=${report.okCount}, broken=${report.brokenCount}, wafOrNetwork=${report.wafOrNetworkCount})`,
  ];
  if (report.broken.length > 0) {
    lines.push('Broken URLs (404/410):');
    for (const item of report.broken) {
      lines.push(`  - [${item.status}] ${item.url} (${item.sources.join(', ')})`);
    }
  }
  if (report.wafOrNetwork.length > 0) {
    lines.push('WAF / Network / Non-404 Issues:');
    for (const item of report.wafOrNetwork) {
      const detail = item.error ? `${item.status} ${item.error}` : String(item.status);
      lines.push(`  - [${detail}] ${item.url} (${item.sources.join(', ')})`);
    }
  }
  return lines.join('\n');
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log([
      'Usage:',
      '  node scripts/verify-citation-urls.mjs [--json] [--no-catalog] [--timeout <ms>] [--concurrency <n>]',
    ].join('\n'));
    return;
  }

  const report = await auditCitationUrls({
    root: ROOT,
    includeCatalog: opts.includeCatalog,
    timeoutMs: opts.timeoutMs,
    concurrency: opts.concurrency,
  });

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatSummary(report));
  }
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
