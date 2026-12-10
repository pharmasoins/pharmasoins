#!/usr/bin/env node
// Zero-Worker-invocation usage metrics report & landing-page snapshot CLI for Pharmasoins.
// Queries Cloudflare D1 directly via the D1 HTTP REST API or `npx wrangler@4 d1 execute --remote`.
//
//   node scripts/usage-report.mjs
//   node scripts/usage-report.mjs --json
//   node scripts/usage-report.mjs --write-snapshot
//   node scripts/usage-report.mjs --migrate

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildPublicUsageSnapshot, queryUsageSummary } from '../cloudflare/worker/usage-metrics.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DB = 'pharmasoins-remote-vault';
const MIGRATION_REL = path.join('cloudflare', 'remote-vault-migrations', '0003_usage_metrics.sql');
const SNAPSHOT_REL = path.join('site', 'usage-snapshot.json');
const IS_WINDOWS = process.platform === 'win32';
const NPX = IS_WINDOWS ? 'npx.cmd' : 'npx';
const WRANGLER = ['--yes', 'wrangler@4'];

export function usageText() {
  return `Usage:
  node scripts/usage-report.mjs [options]

Options:
  --json             Print raw JSON usage summary
  --write-snapshot   Write non-PII public summary to site/usage-snapshot.json
  --migrate          Apply 0003_usage_metrics.sql to remote D1 before querying
  --db <name>        D1 database name for Wrangler mode (default: ${DEFAULT_DB})
  --days <n>         Summary lookback window in days, 1-365 (default: 30)
  --help, -h         Show this help

Authentication (zero Worker invocations):
  Option 1: CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_D1_DATABASE_ID
  Option 2: Authenticated Wrangler CLI (npx wrangler@4 login)`;
}

export function parseArgs(argv) {
  const opts = {
    json: false,
    writeSnapshot: false,
    migrate: false,
    help: false,
    db: DEFAULT_DB,
    days: 30,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--json': opts.json = true; break;
      case '--write-snapshot': opts.writeSnapshot = true; break;
      case '--migrate': opts.migrate = true; break;
      case '--db': opts.db = argv[i + 1] ?? opts.db; i += 1; break;
      case '--days': {
        const parsed = Number(argv[i + 1]);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 365) {
          opts.days = Math.trunc(parsed);
        }
        i += 1;
        break;
      }
      case '--help':
      case '-h': opts.help = true; break;
      default:
        console.warn(`Ignoring unknown argument: ${arg}`);
    }
  }
  return opts;
}

export function formatSqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) throw new Error('Invalid SQL numeric parameter');
    return String(Math.trunc(val));
  }
  if (typeof val === 'string') {
    if (/[\u0000]/.test(val)) throw new Error('Invalid null byte in SQL string parameter');
    return `'${val.replace(/'/g, "''")}'`;
  }
  throw new Error(`Unsupported SQL parameter type: ${typeof val}`);
}

export function bindSqlLiterals(sql, params = []) {
  let out = String(sql);
  for (let idx = params.length; idx >= 1; idx -= 1) {
    out = out.replaceAll(`?${idx}`, formatSqlLiteral(params[idx - 1]));
  }
  return out;
}

function parseWranglerJsonOutput(rawText) {
  const text = String(rawText ?? '').trim();
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) {
    throw new Error(text.slice(0, 300) || 'Empty Wrangler JSON output');
  }
  const parsed = JSON.parse(text.slice(start, end + 1));
  const entry = Array.isArray(parsed) ? parsed[0] : parsed;
  return Array.isArray(entry?.results) ? entry.results : [];
}

function runWrangler(args, timeout = 90_000) {
  return spawnSync(NPX, [...WRANGLER, ...args], {
    cwd: ROOT,
    shell: IS_WINDOWS,
    encoding: 'utf8',
    timeout,
    stdio: 'pipe',
  });
}

function createWranglerD1Adapter(dbName) {
  const execSql = async (sql, params = []) => {
    const rendered = bindSqlLiterals(sql, params).replace(/\s+/g, ' ').trim();
    const res = runWrangler(['d1', 'execute', dbName, '--remote', '--json', '--command', rendered]);
    const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
    if (res.error) throw res.error;
    if (res.status !== 0) {
      throw new Error(combined || `Wrangler exited with code ${res.status}`);
    }
    return parseWranglerJsonOutput(res.stdout);
  };
  return {
    mode: `wrangler (${dbName})`,
    async applyMigration(migrationFile) {
      const rel = path.relative(ROOT, migrationFile);
      const res = runWrangler(['d1', 'execute', dbName, '--remote', '--yes', '--file', rel]);
      if (res.error) throw res.error;
      if (res.status !== 0) {
        const msg = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
        throw new Error(msg || `Migration failed (${res.status})`);
      }
    },
    prepare(sql) {
      let args = [];
      return {
        bind(...binds) { args = binds; return this; },
        async first() {
          const rows = await execSql(sql, args);
          return rows[0] ?? null;
        },
        async all() {
          const results = await execSql(sql, args);
          return { results };
        },
        async run() {
          await execSql(sql, args);
          return { success: true };
        },
      };
    },
  };
}

export function createRestD1Adapter({ accountId, databaseId, apiToken, fetchImpl = fetch }) {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`;
  const execSql = async (sql, params = []) => {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ sql, params }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      const msg = data?.errors?.map((e) => e?.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
      throw new Error(`Cloudflare D1 API error: ${msg}`);
    }
    const first = Array.isArray(data.result) ? data.result[0] : data.result;
    return Array.isArray(first?.results) ? first.results : [];
  };
  return {
    mode: `D1 REST API (${databaseId})`,
    async applyMigration(migrationFile) {
      const sql = fs.readFileSync(migrationFile, 'utf8');
      await execSql(sql, []);
    },
    prepare(sql) {
      let args = [];
      return {
        bind(...binds) { args = binds; return this; },
        async first() {
          const rows = await execSql(sql, args);
          return rows[0] ?? null;
        },
        async all() {
          const results = await execSql(sql, args);
          return { results };
        },
        async run() {
          await execSql(sql, args);
          return { success: true };
        },
      };
    },
  };
}

export function formatUsageReport(summary, { source = 'remote D1' } = {}) {
  const p = summary?.pharmacies ?? {};
  const t = summary?.totals ?? {};
  const w = summary?.last30d ?? {};
  const winLabel = `${summary?.windowDays ?? 30}d`;
  const lines = [
    `Pharmasoins Usage Report (${source})`,
    `Generated: ${summary?.updatedAt ?? new Date().toISOString()}`,
    '',
    'Pharmacies (distinct hashed workspaces / mailboxes):',
    `  Active today (UTC):      ${p.activeToday ?? 0}`,
    `  Active last 7 days:      ${p.active7d ?? 0}`,
    `  Active last 30 days:     ${p.active30d ?? 0}`,
    `  All-time recorded:       ${p.allTime ?? 0}`,
    `  Cloud mirror accounts:   ${p.cloudMirrorAccounts ?? 0}`,
    `  Live inbox sessions now: ${p.liveSessionsNow ?? 0}`,
    '',
    `Activity counters (${winLabel} / all-time):`,
    `  Patient submissions:     ${w.patientSubmissions ?? 0} / ${t.patientSubmissions ?? 0}`,
    `  Direct SMS links:        ${w.directLinksSms ?? 0} / ${t.directLinksSms ?? 0}`,
    `  Direct Email links:      ${w.directLinksEmail ?? 0} / ${t.directLinksEmail ?? 0}`,
    `  Short links (/p/*):      ${w.shortLinksOpened ?? 0} / ${t.shortLinksOpened ?? 0}`,
    `  AI clinical analyses:    ${w.aiAnalyses ?? 0} / ${t.aiAnalyses ?? 0}`,
  ];
  const daily = Array.isArray(summary?.daily) ? summary.daily : [];
  if (daily.length > 0) {
    lines.push('', 'Recent UTC days:');
    lines.push('  Day         | Pharmacies | Forms | SMS | Email | /p/ | AI');
    lines.push('  ------------+------------+-------+-----+-------+-----+----');
    for (const row of daily) {
      lines.push(
        `  ${String(row.day).padEnd(11)} | ${String(row.pharmaciesActive).padStart(10)} | ${String(row.patientSubmissions).padStart(5)} | ${String(row.directLinksSms).padStart(3)} | ${String(row.directLinksEmail).padStart(5)} | ${String(row.shortLinksOpened).padStart(3)} | ${String(row.aiAnalyses).padStart(2)}`,
      );
    }
  } else {
    lines.push('', 'No daily metric rows recorded yet.');
  }
  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usageText());
    return;
  }

  const token = String(process.env.CLOUDFLARE_API_TOKEN ?? '').trim();
  const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID ?? '').trim();
  const databaseId = String(process.env.CLOUDFLARE_D1_DATABASE_ID ?? '').trim();

  const adapter = (token && accountId && databaseId)
    ? createRestD1Adapter({ accountId, databaseId, apiToken: token })
    : createWranglerD1Adapter(opts.db);

  try {
    if (opts.migrate) {
      const migPath = path.join(ROOT, MIGRATION_REL);
      await adapter.applyMigration(migPath);
    }
    const summary = await queryUsageSummary(adapter, { days: opts.days });
    if (opts.writeSnapshot) {
      const snapPath = path.join(ROOT, SNAPSHOT_REL);
      const payload = `${JSON.stringify(buildPublicUsageSnapshot(summary), null, 2)}\n`;
      fs.writeFileSync(snapPath, payload, 'utf8');
    }
    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(formatUsageReport(summary, { source: adapter.mode }));
      if (opts.writeSnapshot) {
        console.log(`\nUpdated ${SNAPSHOT_REL}`);
      }
    }
  } catch (err) {
    const msg = String(err?.message || err);
    if (/not authenticated|not logged in|please run.*login|CLOUDFLARE_API_TOKEN/i.test(msg)) {
      console.error('Unable to query Cloudflare D1: Wrangler is not authenticated and D1 REST env vars are not set.');
      console.error('Run either:');
      console.error('  npx wrangler@4 login');
      console.error('or set CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, and CLOUDFLARE_D1_DATABASE_ID.');
    } else {
      console.error(`Usage report failed: ${msg}`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
