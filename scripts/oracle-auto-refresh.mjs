#!/usr/bin/env node
/**
 * Hash-gated daily/weekly auto-refresh orchestrator for the Pharmasoins context graph
 * running under systemd on the Oracle VPS (and testable locally via --dry-run).
 *
 * Step 1 (Daily / 24h): Health Canada recalls & safety alerts refresh -> push on SHA-256 change.
 * Step 2 (Weekly / >=144h age): GAC travel advisories refresh -> push on change.
 * Step 3: Local SWM parity audit (unless --skip-parity).
 * Step 4: Non-secret JSON status summary write (if --status-file provided).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pharmasoinsGraphId } from './dkg.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_GRAPH_ID = '0xE1c9E8C85fBA8FE36cb448dD94662e338D4E7155/pharmasoins';
const RECALLS_PATH = path.join(ROOT, 'protocols', 'safety-alerts', 'health-canada-pharmacy-recalls.json');
const TRAVEL_PATH = path.join(ROOT, 'protocols', 'travel-destinations', 'quebec-travel-destinations.json');
const TRAVEL_REFRESH_MIN_AGE_HOURS = 144; // 6 days (weekly cadence)

function redactSecrets(text, maxLen = 400) {
  return String(text || '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(DKG_API_TOKEN|DKG_AUTH_TOKEN|PHARMASOINS_READER_TOKEN|AIPHARM_READER_TOKEN)\s*=\s*\S+/gi, '$1=[REDACTED]')
    .trim()
    .slice(0, maxLen);
}

function sha256NormalizedFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const normalized = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function runNodeScript(scriptRelPath, args = [], { timeoutMs = 240000 } = {}) {
  const scriptAbsPath = path.join(ROOT, scriptRelPath);
  const res = spawnSync(process.execPath, [scriptAbsPath, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
  });
  return {
    status: res.status ?? (res.error ? 1 : 0),
    stdout: String(res.stdout || ''),
    stderr: String(res.stderr || ''),
    error: res.error ? res.error.message : null,
  };
}

function tryParseJson(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function writeStatusFile(filePath, payload) {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, resolved);
}

function getTravelAgeHours(travelPath) {
  if (!fs.existsSync(travelPath)) return { lastDate: null, ageHours: null };
  const doc = JSON.parse(fs.readFileSync(travelPath, 'utf8'));
  const lastDate = doc?.effectiveDate || doc?.provenance?.lastReviewedAt || null;
  if (typeof lastDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(lastDate)) {
    return { lastDate: null, ageHours: null };
  }
  const ms = Date.parse(`${lastDate}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return { lastDate, ageHours: null };
  const ageHours = Math.max(0, Math.round(((Date.now() - ms) / 3600000) * 100) / 100);
  return { lastDate, ageHours };
}

function parseCliArgs(argv) {
  const out = {
    graph: DEFAULT_GRAPH_ID,
    dryRun: false,
    force: false,
    skipRecalls: false,
    skipTravel: false,
    skipParity: false,
    statusFile: null,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--graph' && argv[i + 1]) out.graph = argv[++i];
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--force') out.force = true;
    else if (arg === '--skip-recalls') out.skipRecalls = true;
    else if (arg === '--skip-travel') out.skipTravel = true;
    else if (arg === '--skip-parity') out.skipParity = true;
    else if (arg === '--status-file' && argv[i + 1]) out.statusFile = argv[++i];
    else if (arg === '--json') out.json = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      'Usage: node scripts/oracle-auto-refresh.mjs [--graph <graphId>] [--dry-run] [--force] '
      + '[--skip-recalls] [--skip-travel] [--skip-parity] [--status-file <path>] [--json]',
    );
    process.exit(0);
  }

  const safeGraphId = pharmasoinsGraphId({ PHARMASOINS_DKG_GRAPH_ID: String(opts.graph || '') });
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const steps = {};
  let hasFailure = false;

  // Step 1: Health Canada pharmacy recalls (daily)
  if (opts.skipRecalls) {
    steps.recalls = { status: 'skipped', reason: 'flag', changed: false, pushed: false };
  } else {
    const shaBefore = sha256NormalizedFile(RECALLS_PATH);
    let tmpDir = null;
    try {
      const args = [];
      let comparePath = RECALLS_PATH;
      if (opts.dryRun) {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmasoins-recalls-dry-'));
        comparePath = path.join(tmpDir, 'health-canada-pharmacy-recalls.json');
        args.push('--out', comparePath);
      }
      if (opts.force) args.push('--force');

      const buildRes = runNodeScript('scripts/build-health-canada-recalls.mjs', args);
      if (buildRes.status !== 0) {
        hasFailure = true;
        steps.recalls = {
          status: 'failed',
          changed: false,
          pushed: false,
          sha256Before: shaBefore,
          sha256After: shaBefore,
          error: redactSecrets(buildRes.error || buildRes.stderr || buildRes.stdout),
        };
      } else {
        const buildMeta = tryParseJson(buildRes.stdout);
        const shaAfter = sha256NormalizedFile(comparePath);
        const changed = shaBefore !== shaAfter;
        let pushed = false;
        let pushError = null;

        if ((changed || opts.force) && !opts.dryRun) {
          const pushRes = runNodeScript('scripts/compile-protocols-to-dkg.mjs', [
            '--only-safety-alerts',
            '--push-local',
            '--graph',
            safeGraphId,
            '--force-update',
          ]);
          if (pushRes.status !== 0) {
            hasFailure = true;
            pushError = redactSecrets(pushRes.error || pushRes.stderr || pushRes.stdout);
          } else {
            pushed = true;
          }
        }

        steps.recalls = {
          status: pushError ? 'failed' : 'ok',
          changed,
          pushed,
          notModified: buildMeta?.notModified ?? null,
          alertCount: buildMeta?.alertCount ?? null,
          sha256Before: shaBefore,
          sha256After: shaAfter,
          ...(pushError ? { error: pushError } : {}),
        };
      }
    } finally {
      if (tmpDir) {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // Ignore temp cleanup errors
        }
      }
    }
  }

  // Step 2: GAC travel advisories (weekly, >= 144h age or --force)
  if (opts.skipTravel) {
    steps.travel = { status: 'skipped', reason: 'flag', changed: false, pushed: false };
  } else {
    const { lastDate, ageHours } = getTravelAgeHours(TRAVEL_PATH);
    const shouldRefresh = opts.force || ageHours === null || ageHours >= TRAVEL_REFRESH_MIN_AGE_HOURS;

    if (!shouldRefresh) {
      steps.travel = {
        status: 'skipped',
        reason: 'fresh',
        lastDate,
        ageHours,
        changed: false,
        pushed: false,
      };
    } else {
      const travelArgs = ['--json'];
      if (opts.dryRun) {
        travelArgs.push('--dry-run');
        if (opts.force) travelArgs.push('--force-touch');
      } else {
        travelArgs.push('--force-touch');
      }

      const travelRes = runNodeScript('scripts/refresh-travel-advisories.mjs', travelArgs);
      if (travelRes.status !== 0) {
        hasFailure = true;
        steps.travel = {
          status: 'failed',
          lastDate,
          ageHours,
          changed: false,
          pushed: false,
          error: redactSecrets(travelRes.error || travelRes.stderr || travelRes.stdout),
        };
      } else {
        const travelMeta = tryParseJson(travelRes.stdout);
        const changed = Boolean(travelMeta?.changed);
        let pushed = false;
        let pushError = null;

        if (changed && !opts.dryRun) {
          const pushRes = runNodeScript('scripts/compile-protocols-to-dkg.mjs', [
            '--only-travel-dests',
            '--push-local',
            '--graph',
            safeGraphId,
            '--force-update',
          ]);
          if (pushRes.status !== 0) {
            hasFailure = true;
            pushError = redactSecrets(pushRes.error || pushRes.stderr || pushRes.stdout);
          } else {
            pushed = true;
          }
        }

        steps.travel = {
          status: pushError ? 'failed' : 'ok',
          lastDate,
          ageHours,
          matchedDestinations: travelMeta?.matchedDestinations ?? null,
          updatedCitations: travelMeta?.updatedCitations ?? null,
          changed,
          pushed,
          sha256Before: travelMeta?.sha256Before ?? null,
          sha256After: travelMeta?.sha256After ?? null,
          ...(pushError ? { error: pushError } : {}),
        };
      }
    }
  }

  // Step 3: Local SWM parity audit
  if (opts.skipParity) {
    steps.parity = { status: 'skipped', reason: 'flag' };
  } else {
    const parityRes = runNodeScript('scripts/audit-swm-parity.mjs', [
      '--local',
      '--graph',
      safeGraphId,
      '--json',
    ]);
    const parityJson = tryParseJson(parityRes.stdout);
    if (!parityJson) {
      hasFailure = true;
      steps.parity = {
        status: 'failed',
        ok: false,
        error: redactSecrets(parityRes.error || parityRes.stderr || parityRes.stdout),
      };
    } else {
      const parityOk = Boolean(parityJson.ok);
      if (!parityOk) hasFailure = true;
      steps.parity = {
        status: parityOk ? 'ok' : 'failed',
        ok: parityOk,
        mismatches: Array.isArray(parityJson.mismatches) ? parityJson.mismatches.length : 0,
        totalTriples: parityJson.swm?.totalTriples ?? null,
        duplicateHashes: Array.isArray(parityJson.swm?.duplicateHashes)
          ? parityJson.swm.duplicateHashes.length
          : 0,
      };
    }
  }

  const finishedAt = new Date().toISOString();
  const report = {
    ok: !hasFailure,
    mode: opts.dryRun ? 'dry-run' : 'live',
    graphId: safeGraphId,
    startedAt,
    finishedAt,
    durationMs: Date.now() - startMs,
    steps,
  };

  if (opts.statusFile) {
    writeStatusFile(opts.statusFile, report);
  }

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Pharmasoins oracle-auto-refresh (${report.mode}): ${report.ok ? 'OK' : 'FAIL'} (${report.durationMs} ms)`);
    console.log(`  recalls: ${steps.recalls.status} changed=${Boolean(steps.recalls.changed)} pushed=${Boolean(steps.recalls.pushed)}`);
    console.log(`  travel:  ${steps.travel.status} changed=${Boolean(steps.travel.changed)} pushed=${Boolean(steps.travel.pushed)}`);
    console.log(`  parity:  ${steps.parity.status}${steps.parity.totalTriples !== undefined ? ` triples=${steps.parity.totalTriples} dups=${steps.parity.duplicateHashes} mismatches=${steps.parity.mismatches}` : ''}`);
  }

  process.exitCode = report.ok ? 0 : 1;
}

const isMainModule = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  try {
    main();
  } catch (err) {
    console.error(`oracle-auto-refresh error: ${redactSecrets(err?.message || String(err))}`);
    process.exit(1);
  }
}
