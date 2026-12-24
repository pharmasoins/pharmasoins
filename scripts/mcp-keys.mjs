#!/usr/bin/env node
/**
 * Pharmasoins MCP Access Manager & Curator Queue CLI (`npm run mcp:keys`).
 * Interactive TUI + scriptable single/batch management for one-time invite codes,
 * personal Bearer tokens, live on-the-fly permissions, and curator-gated submissions.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { createAuthStore, VALID_ROLES } from '../mcp-auth-store.mjs';
import { createSubmissionsStore } from '../mcp-submissions.mjs';

const DEFAULT_MCP_BASE = 'https://pharmasoins.ca';
const DEFAULT_ORACLE_REMOTE_DIR = '/root/pharmasoins-cg';
const LEGACY_MINICLAW_REMOTE_DIR = '/root/aipharmagent-cg';

export function resolveRemoteDir(sshHost, flags = {}, env = process.env) {
  if (flags['remote-dir']) return String(flags['remote-dir']);
  if (env.PHARMASOINS_MCP_REMOTE_DIR) return String(env.PHARMASOINS_MCP_REMOTE_DIR);
  if (String(sshHost || '').trim().toLowerCase() === 'miniclaw') {
    return LEGACY_MINICLAW_REMOTE_DIR;
  }
  return DEFAULT_ORACLE_REMOTE_DIR;
}

// ---- ANSI Styling & Formatting ----

function makeTheme(useColor) {
  const wrap = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return {
    bold: wrap('1'),
    dim: wrap('2'),
    cyan: wrap('36'),
    green: wrap('32'),
    yellow: wrap('33'),
    red: wrap('31'),
    magenta: wrap('35'),
    blue: wrap('34'),
    white: wrap('37'),
    bgTeal: wrap('46;30'),
  };
}

const ANSI_RE = /\x1b\[[0-9;]*m/g;
function stripAnsi(str) {
  return String(str ?? '').replace(ANSI_RE, '');
}
function visLen(str) {
  return stripAnsi(str).length;
}
function padRight(str, width) {
  const s = String(str ?? '');
  const diff = width - visLen(s);
  return diff > 0 ? s + ' '.repeat(diff) : s;
}
function truncate(str, max) {
  const s = String(str ?? '');
  if (s.length <= max) return s;
  return max <= 1 ? s.slice(0, max) : `${s.slice(0, max - 1)}…`;
}

function relativeTime(iso) {
  if (!iso) return 'never';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return String(iso);
  const diffSec = Math.round((ts - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  const suffix = diffSec < 0 ? 'ago' : 'left';
  const prefix = diffSec < 0 ? '' : 'in ';
  const fmt = (n, u) => (diffSec < 0 ? `${n}${u} ${suffix}` : `${prefix}${n}${u}`);
  if (abs < 45) return diffSec < 0 ? 'just now' : 'in <1m';
  if (abs < 3600) return fmt(Math.round(abs / 60), 'm');
  if (abs < 86400) return fmt(Math.round(abs / 3600), 'h');
  return fmt(Math.round(abs / 86400), 'd');
}

function roleBadge(role, c) {
  if (role === 'admin') return c.yellow('[ADMIN]');
  if (role === 'contributor') return c.magenta('[CONTRIBUTOR]');
  return c.cyan('[READER]');
}

function statusBadge(status, c) {
  if (status === 'active') return c.green('● active');
  if (status === 'paused') return c.yellow('◐ paused');
  if (status === 'revoked') return c.red('✕ revoked');
  if (status === 'expired') return c.dim('⏱ expired');
  if (status === 'used') return c.blue('✓ used');
  if (status === 'pending-curation') return c.yellow('◐ pending');
  if (status === 'approved') return c.green('✓ approved');
  if (status === 'rejected') return c.red('✕ rejected');
  return String(status || '-');
}

function drawBox(title, lines, c, width = 72) {
  const inner = Math.max(width, ...lines.map((l) => visLen(l) + 4), visLen(title) + 6);
  const topTitle = `─ ${c.bold(title)} `;
  const topFill = Math.max(1, inner - visLen(topTitle) - 2);
  const out = [`╭${topTitle}${'─'.repeat(topFill)}╮`];
  for (const line of lines) {
    const pad = Math.max(0, inner - 4 - visLen(line));
    out.push(`│ ${line}${' '.repeat(pad)} │`);
  }
  out.push(`╰${'─'.repeat(inner - 2)}╯`);
  return out.join('\n');
}

function drawTable(columns, rows, c) {
  const widths = columns.map((col, idx) => {
    const cellMax = rows.reduce((m, r) => Math.max(m, visLen(r[idx] ?? '')), 0);
    const natural = Math.max(col.label.length, cellMax);
    return col.noTruncate ? natural : Math.min(col.max || 40, natural);
  });
  const header = columns.map((col, i) => c.bold(padRight(col.label, widths[i]))).join('  ');
  const rule = c.dim(widths.map((w) => '─'.repeat(w)).join('  '));
  const body = rows.map((row) => columns.map((col, i) => {
    const raw = String(row[i] ?? '');
    const clipped = !col.noTruncate && visLen(raw) > widths[i] && stripAnsi(raw) === raw ? truncate(raw, widths[i]) : raw;
    return padRight(clipped, widths[i]);
  }).join('  '));
  return [header, rule, ...body].join('\n');
}

// ---- Numbered Index & Menu Selection Helpers ----

export function buildNumberedIndex(listData = {}) {
  const rawGrants = Array.isArray(listData?.grants) ? listData.grants : [];
  const rawInvites = Array.isArray(listData?.invites) ? listData.invites : [];
  const entries = [];
  const grants = rawGrants.map((g) => {
    const index = entries.length + 1;
    entries.push({ index, kind: 'grant', id: g.id, label: g.label, record: g });
    return { ...g, index };
  });
  const invites = rawInvites.map((inv) => {
    const index = entries.length + 1;
    entries.push({ index, kind: 'invite', id: inv.id, label: inv.label, record: inv });
    return { ...inv, index };
  });
  return { entries, grants, invites };
}

export function resolveMenuSelection(rawInput, entries = []) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) return null;
  const numMatch = /^#?(\d+)$/.exec(trimmed);
  if (numMatch) {
    const num = Number(numMatch[1]);
    if (!entries.length || num < 1 || num > entries.length) {
      throw new Error(
        entries.length
          ? `Selection #${num} is out of range. Choose 1..${entries.length} or enter an ID/label`
          : `Selection #${num} is invalid: no records available`,
      );
    }
    const found = entries[num - 1];
    return { index: found.index, kind: found.kind, id: found.id, label: found.label };
  }
  const exactId = entries.find((e) => e.id === trimmed);
  if (exactId) {
    return { index: exactId.index, kind: exactId.kind, id: exactId.id, label: exactId.label };
  }
  const lower = trimmed.toLowerCase();
  const labelMatches = entries.filter((e) => String(e.label || '').toLowerCase() === lower);
  if (labelMatches.length === 1) {
    const m = labelMatches[0];
    return { index: m.index, kind: m.kind, id: m.id, label: m.label };
  }
  return { index: null, kind: null, id: trimmed, label: trimmed };
}

export function resolveMultiMenuSelection(rawInput, entries = []) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) return [];
  const out = [];
  const seen = new Set();
  const pushUnique = (val) => {
    if (val && !seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  };
  for (const rawPart of trimmed.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    const rangeMatch = /^#?(\d+)\s*-\s*#?(\d+)$/.exec(part);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (!entries.length || start < 1 || end < start || end > entries.length) {
        throw new Error(
          entries.length
            ? `Invalid range "${part}". Choose 1..${entries.length} or enter IDs/labels`
            : `Invalid range "${part}": no records available`,
        );
      }
      for (let n = start; n <= end; n += 1) {
        pushUnique(entries[n - 1].id);
      }
      continue;
    }
    const sel = resolveMenuSelection(part, entries);
    if (sel) pushUnique(sel.id);
  }
  return out;
}

// ---- CSV Helpers ----

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((v) => v.trim() !== '')) rows.push(row);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((vals) => {
    const obj = {};
    headers.forEach((h, idx) => {
      if (!h) return;
      obj[h] = (vals[idx] ?? '').trim();
    });
    return obj;
  });
}

export function formatCsv(headers, records) {
  const esc = (v) => {
    const s = Array.isArray(v) ? v.join(';') : String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(',')];
  for (const rec of records) {
    lines.push(headers.map((h) => esc(rec[h])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

// ---- Arg Parsing ----

function parseArgv(argv) {
  const positionals = [];
  const flags = {};
  const multiFlags = {};
  const VALUE_FLAGS = new Set([
    'store', 'submissions', 'ssh', 'remote-dir', 'url', 'role', 'expires', 'grant-expires',
    'max-uses', 'rpm', 'tag', 'tags', 'add-tag', 'remove-tag', 'note', 'reason', 'label',
    'type', 'status', 'search', 'count', 'prefix', 'out', 'kind', 'format', 'ids', 'limit',
    'reviewer', 'pack', 'token',
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      flags.help = true;
      continue;
    }
    if (!a.startsWith('--')) {
      positionals.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 2) {
      const k = a.slice(2, eq);
      const v = a.slice(eq + 1);
      flags[k] = v;
      (multiFlags[k] ||= []).push(v);
      continue;
    }
    const k = a.slice(2);
    if (VALUE_FLAGS.has(k) && i + 1 < argv.length) {
      const v = argv[++i];
      flags[k] = v;
      (multiFlags[k] ||= []).push(v);
    } else {
      flags[k] = true;
    }
  }
  return { positionals, flags, multiFlags };
}

function collectTags(flags, multiFlags) {
  const raw = [
    ...(multiFlags.tag || []),
    ...(multiFlags.tags || []),
  ];
  return raw.flatMap((item) => String(item).split(',')).map((s) => s.trim()).filter(Boolean);
}

function shellEscapePosix(arg) {
  return `'${String(arg).replace(/'/g, "'\\''")}'`;
}

function writeBatchOutput(filePath, items) {
  const resolved = path.resolve(filePath);
  const ext = path.extname(resolved).toLowerCase();
  fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
  if (ext === '.csv') {
    const headers = ['id', 'label', 'role', 'kind', 'secret', 'expiresAt', 'tags'];
    const rows = items.map((item) => ({
      id: item.id || item.invite?.id || item.grant?.id || '',
      label: item.label || item.invite?.label || item.grant?.label || '',
      role: item.role || item.invite?.role || item.grant?.role || '',
      kind: item.kind || (item.code ? 'invite' : 'token'),
      secret: item.code || item.token || '',
      expiresAt: item.expiresAt || item.invite?.expiresAt || item.grant?.expiresAt || '',
      tags: item.tags || item.invite?.tags || item.grant?.tags || [],
    }));
    fs.writeFileSync(resolved, formatCsv(headers, rows), { mode: 0o600, encoding: 'utf8' });
  } else {
    fs.writeFileSync(resolved, `${JSON.stringify(items, null, 2)}\n`, { mode: 0o600, encoding: 'utf8' });
  }
  return resolved;
}

function printHelp(c, log) {
  log(`
${c.bold('Pharmasoins MCP Access Manager & Curator CLI')}

${c.cyan('Usage:')}
  npm run mcp:keys                                  ${c.dim('# Interactive menu TUI')}
  node scripts/mcp-keys.mjs <command> [options]

${c.cyan('Global Options:')}
  --store <path>         Override auth store path (default: data/mcp-auth.json)
  --submissions <path>   Override submissions queue path (default: data/mcp-submissions.json)
  --ssh <host>           Execute remotely on VPS via SSH (e.g. --ssh oracle)
  --remote-dir <path>    Override remote project dir (default: /root/pharmasoins-cg; /root/aipharmagent-cg for miniclaw)
  --url <origin>         Public base URL for snippets (default: https://pharmasoins.ca)
  --json                 Output machine-readable JSON
  --no-color             Disable ANSI color output

${c.cyan('Single User / Invite Commands:')}
  status                                            KPI dashboard summary
  list [--type all|grants|invites] [--role ...]     Filter & list grants/invites
       [--status active|paused|revoked|expired|used] [--tag t] [--search q]
  inspect <id-or-label>                             Full detail, tokens, and audit trail
  show [id-or-label] [--role ...] [--tag t] [--search q]
                                                    Reveal active invite code(s) that still have uses left
  invite <label> [--role reader|contributor|admin]  Mint one-time invite code (OAuth or Bearer)
         [--expires 7d] [--max-uses 1] [--grant-expires 90d|never] [--rpm 60] [--tag a,b] [--note "..."]
  token <label> [--role reader|contributor|admin]   Mint direct personal Bearer token
        [--expires 90d|never] [--rpm 60] [--tag a,b] [--note "..."]
  set-role <id-or-label> <reader|contributor|admin> Change permissions on the fly (zero restart)
  rename <id-or-label> <new-label>                  Rename a grant or invite label
  update <id-or-label> [--label ...] [--role ...]   Update label, role, expiry, RPM, tags, notes
         [--expires ...] [--rpm N|default] [--add-tag x] [--remove-tag y] [--note "..."]
  pause <id-or-label>                               Temporarily suspend a grant
  resume <id-or-label>                              Re-enable a paused grant
  rotate <id-or-label> [--expires 90d]              Revoke old personal token or rotate invite code (preserving uses)
  revoke <id-or-label> [--reason "..."]             Permanently revoke invite or grant + all tokens
  remove <id-or-label> [--force]                    Delete record from store

${c.cyan('Batch Operations:')}
  batch invite --count <N> --prefix <name> [...] [--out file.csv|file.json]
  batch import <file.csv|file.json> [--kind invite|token] [--dry-run] [--out issued.csv]
  batch rotate (--ids id1,id2 | --tag <t>) [--expires 7d] [--dry-run] [--out file.csv|file.json]
  batch set-role (--ids id1,id2 | --tag <t> | --all-active) --role <r> [--dry-run]
  batch pause (--ids id1,id2 | --tag <t>) [--dry-run]
  batch resume (--ids id1,id2 | --tag <t>) [--dry-run]
  batch revoke (--ids id1,id2 | --tag <t> | --expired) [--reason "..."] [--dry-run]
  batch prune [--expired] [--revoked] [--used-invites] [--dry-run]

${c.cyan('Curator Queue (Staged Contributor Drafts):')}
  queue list [--status pending|approved|rejected|all]
  queue inspect <subId>
  queue approve <subId> [--reviewer owner] [--note "..."] [--add-to-pack] [--pack <path>]
  queue reject <subId> --reason "..."

${c.cyan('Utilities:')}
  audit [--limit 30]                                Recent access/auth audit log
  config [--url https://pharmasoins.ca/mcp]         Show copy-ready AI harness snippets
  ui                                                Launch interactive TUI menu
`);
}

function forwardOverSsh(argv, flags) {
  const host = flags.ssh || process.env.PHARMASOINS_MCP_SSH;
  const remoteDir = resolveRemoteDir(host, flags);
  let forwarded = [];
  let stdinPayload = null;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--ssh' && i + 1 < argv.length) {
      i += 1;
      continue;
    }
    if (a.startsWith('--ssh=')) continue;
    if (a === '--remote-dir' && i + 1 < argv.length) {
      i += 1;
      continue;
    }
    if (a.startsWith('--remote-dir=')) continue;
    forwarded.push(a);
  }

  // If running `batch import <localFile>`, stream file content over SSH stdin so local files work cleanly.
  if (forwarded[0] === 'batch' && forwarded[1] === 'import' && forwarded[2] && !forwarded[2].startsWith('--') && !forwarded.includes('--stdin')) {
    const localFile = path.resolve(forwarded[2]);
    stdinPayload = fs.readFileSync(localFile, 'utf8');
    const ext = path.extname(localFile).toLowerCase() === '.csv' ? 'csv' : 'json';
    forwarded = ['batch', 'import', '--stdin', '--format', ext, ...forwarded.slice(3)];
  }

  // If `--out <localPath>` is passed on a remote batch command, save the exported CSV/JSON locally.
  const localOut = forwarded[0] === 'batch' && ['invite', 'import', 'rotate'].includes(forwarded[1]) && flags.out && !flags['dry-run']
    ? String(flags.out)
    : null;
  if (localOut) {
    const stripped = [];
    for (let i = 0; i < forwarded.length; i += 1) {
      const a = forwarded[i];
      if (a === '--out' && i + 1 < forwarded.length) {
        i += 1;
        continue;
      }
      if (a.startsWith('--out=')) continue;
      stripped.push(a);
    }
    if (!stripped.includes('--json')) stripped.push('--json');
    const cmd = `cd ${shellEscapePosix(remoteDir)} && node scripts/mcp-keys.mjs ${stripped.map(shellEscapePosix).join(' ')}`;
    const res = spawnSync('ssh', [host, cmd], { input: stdinPayload, encoding: 'utf8' });
    if (res.status !== 0) {
      if (res.stderr) process.stderr.write(res.stderr);
      if (res.stdout) process.stdout.write(res.stdout);
      return res.status ?? 1;
    }
    const parsed = JSON.parse(res.stdout);
    const items = parsed.items || [];
    const writtenTo = writeBatchOutput(localOut, items);
    if (flags.json) {
      process.stdout.write(`${JSON.stringify({ ...parsed, writtenTo }, null, 2)}\n`);
      return 0;
    }
    const c = makeTheme(Boolean(process.stdout.isTTY) && !flags['no-color'] && !process.env.NO_COLOR);
    process.stdout.write(`${c.green('✓')} Saved ${items.length} item(s) locally -> ${writtenTo}\n`);
    if (items.length) {
      process.stdout.write(`${drawTable(
        [
          { label: 'ID', max: 14 },
          { label: 'LABEL', max: 22 },
          { label: 'ROLE', max: 15 },
          { label: 'SECRET (SHOWN ONCE)', noTruncate: true },
        ],
        items.map((item) => [
          item.id || item.invite?.id || item.grant?.id || '',
          item.label || item.invite?.label || item.grant?.label || '',
          roleBadge(item.role || item.invite?.role || item.grant?.role || 'reader', c),
          item.code || item.token || '',
        ]),
        c,
      )}\n`);
    }
    return 0;
  }

  const cmd = `cd ${shellEscapePosix(remoteDir)} && node scripts/mcp-keys.mjs ${forwarded.map(shellEscapePosix).join(' ')}`;
  const res = spawnSync('ssh', [host, cmd], {
    input: stdinPayload,
    stdio: stdinPayload !== null ? ['pipe', 'inherit', 'inherit'] : 'inherit',
    encoding: 'utf8',
  });
  return res.status ?? 1;
}

function makeRemoteRunner(sshHost, remoteDir, baseUrl) {
  return (subArgs) => {
    const cmd = `cd ${shellEscapePosix(remoteDir)} && node scripts/mcp-keys.mjs ${[...subArgs, '--json', '--url', baseUrl].map(shellEscapePosix).join(' ')}`;
    const res = spawnSync('ssh', [sshHost, cmd], { encoding: 'utf8' });
    if (res.status !== 0) {
      throw new Error((res.stderr || res.stdout || `SSH command failed (${res.status})`).trim());
    }
    return JSON.parse(res.stdout);
  };
}

// ---- Command Execution ----

export async function runCli(argv, {
  authStore = null,
  submissionsStore = null,
  stdinText = null,
  stdout = (msg) => process.stdout.write(`${msg}\n`),
  stderr = (msg) => process.stderr.write(`${msg}\n`),
  isTTY = Boolean(process.stdout.isTTY),
} = {}) {
  const { positionals, flags, multiFlags } = parseArgv(argv);
  const useColor = isTTY && !flags['no-color'] && !process.env.NO_COLOR && !flags.json;
  const c = makeTheme(useColor);
  const baseUrl = String(flags.url || DEFAULT_MCP_BASE).replace(/\/+$/, '').replace(/\/mcp$/, '');
  const mcpUrl = `${baseUrl}/mcp`;
  const sshHost = flags.ssh || process.env.PHARMASOINS_MCP_SSH || null;

  if (flags.help && positionals.length === 0) {
    printHelp(c, stdout);
    return 0;
  }

  if (sshHost && positionals.length > 0 && positionals[0] !== 'ui') {
    return forwardOverSsh(argv, flags);
  }

  const store = authStore || createAuthStore({ storePath: flags.store || null });
  const subStore = submissionsStore || createSubmissionsStore({ storePath: flags.submissions || null });

  const cmd = positionals[0] || (isTTY ? 'ui' : 'help');
  if (cmd === 'help') {
    printHelp(c, stdout);
    return 0;
  }

  const outJson = (obj) => {
    stdout(JSON.stringify(obj, null, 2));
    return 0;
  };

  try {
    if (cmd === 'ui') {
      return await runInteractiveTui({
        store,
        subStore,
        sshHost,
        remoteDir: resolveRemoteDir(sshHost, flags),
        baseUrl,
        c,
        stdout,
      });
    }

    if (cmd === 'status') {
      const summary = store.getSummary();
      const queue = subStore.getQueueCounts();
      const payload = { ...summary, queue };
      if (flags.json) return outJson(payload);
      stdout(drawBox('Pharmasoins MCP Access Dashboard', [
        `${c.bold('Store file:')}      ${summary.storePath} ${summary.exists ? c.green('(ready)') : c.dim('(not initialized yet)')}`,
        `${c.bold('Active Grants:')}   ${c.green(String(summary.grantsByStatus.active))}  (${c.cyan(`reader: ${summary.grantsByRole.reader}`)}, ${c.magenta(`contributor: ${summary.grantsByRole.contributor}`)}, ${c.yellow(`admin: ${summary.grantsByRole.admin || 0}`)})`,
        `${c.bold('Paused / Revoked:')} ${c.yellow(String(summary.grantsByStatus.paused))} paused · ${c.red(String(summary.grantsByStatus.revoked))} revoked · ${c.dim(String(summary.grantsByStatus.expired))} expired`,
        `${c.bold('One-Time Invites:')} ${c.green(String(summary.invitesByStatus.active))} active · ${c.blue(String(summary.invitesByStatus.used))} used · ${c.red(String(summary.invitesByStatus.revoked))} revoked`,
        `${c.bold('Active Tokens:')}   ${summary.activeTokens} (personal + OAuth) · ${summary.oauthClients} OAuth clients`,
        `${c.bold('Curator Queue:')}   ${c.yellow(String(queue['pending-curation']))} pending · ${c.green(String(queue.approved))} approved · ${c.red(String(queue.rejected))} rejected`,
      ], c));
      return 0;
    }

    if (cmd === 'list') {
      const res = store.listRecords({
        type: flags.type || 'all',
        role: flags.role || null,
        status: flags.status || null,
        tag: flags.tag || null,
        search: flags.search || '',
      });
      if (flags.json) return outJson(res);
      if (!res.grants.length && !res.invites.length) {
        stdout(c.dim('No matching grants or invites found.'));
        return 0;
      }
      const indexed = buildNumberedIndex(res);
      if (indexed.grants.length) {
        stdout(`\n${c.bold('Issued Grants & Tokens')} (${indexed.grants.length})`);
        stdout(drawTable(
          [
            { label: '#', max: 4 },
            { label: 'ID', max: 14 },
            { label: 'LABEL', max: 24 },
            { label: 'ROLE', max: 15 },
            { label: 'STATUS', max: 12 },
            { label: 'REQS', max: 6 },
            { label: 'RPM', max: 7 },
            { label: 'EXPIRES', max: 12 },
            { label: 'LAST USED', max: 12 },
            { label: 'TAGS', max: 20 },
          ],
          indexed.grants.map((g) => [
            String(g.index),
            g.id,
            g.label,
            roleBadge(g.role, c),
            statusBadge(g.effectiveStatus, c),
            String(g.requestCount || 0),
            g.rateLimitPerMin ? String(g.rateLimitPerMin) : '60',
            g.expiresAt ? relativeTime(g.expiresAt) : 'never',
            relativeTime(g.lastUsedAt),
            (g.tags || []).join(','),
          ]),
          c,
        ));
      }
      if (indexed.invites.length) {
        stdout(`\n${c.bold('Invite Codes')} (${indexed.invites.length})`);
        stdout(drawTable(
          [
            { label: '#', max: 4 },
            { label: 'ID', max: 14 },
            { label: 'LABEL', max: 24 },
            { label: 'CODE PREFIX', max: 14 },
            { label: 'ROLE', max: 15 },
            { label: 'STATUS', max: 12 },
            { label: 'USES', max: 8 },
            { label: 'EXPIRES', max: 12 },
            { label: 'TAGS', max: 20 },
          ],
          indexed.invites.map((inv) => [
            String(inv.index),
            inv.id,
            inv.label,
            inv.codePrefix,
            roleBadge(inv.role, c),
            statusBadge(inv.effectiveStatus, c),
            `${inv.uses}/${inv.maxUses}`,
            inv.expiresAt ? relativeTime(inv.expiresAt) : 'never',
            (inv.tags || []).join(','),
          ]),
          c,
        ));
      }
      return 0;
    }

    if (cmd === 'inspect') {
      const target = positionals[1];
      if (!target) throw new Error('Usage: inspect <id-or-label>');
      const info = store.inspectRecord(target);
      if (flags.json) return outJson(info);
      const r = info.record;
      const lines = [
        `${c.bold('Kind:')}      ${info.kind} · ${c.bold('ID:')} ${r.id}`,
        `${c.bold('Label:')}     ${r.label}`,
        `${c.bold('Role:')}      ${roleBadge(r.role, c)} · ${c.bold('Status:')} ${statusBadge(r.effectiveStatus, c)}`,
        ...(info.kind === 'invite'
          ? [`${c.bold('Uses:')}      ${r.uses}/${r.maxUses} (${r.remainingUses ?? 0} left)`]
          : []),
        `${c.bold('Created:')}   ${r.createdAt} · ${c.bold('Expires:')} ${r.expiresAt || 'never'}`,
        `${c.bold('RPM Limit:')} ${r.rateLimitPerMin ? `${r.rateLimitPerMin}/min` : 'default (60/min)'}`,
        `${c.bold('Tags:')}      ${(r.tags || []).join(', ') || c.dim('(none)')}`,
        ...(r.notes ? [`${c.bold('Notes:')}     ${r.notes}`] : []),
        ...(r.revokeReason ? [`${c.bold('Revoke Reason:')} ${r.revokeReason}`] : []),
        ...(info.kind === 'invite' && r.effectiveStatus === 'active'
          ? [c.dim(r.canReveal
            ? `Run "show ${r.id}" to reveal the active code, or "rotate ${r.id}" to issue a replacement.`
            : `Legacy hash-only invite (shown once). Run "rotate ${r.id}" to issue a new showable code preserving ${r.uses}/${r.maxUses} uses.`)]
          : []),
      ];
      stdout(drawBox(`Inspect ${r.id}`, lines, c));
      if (info.linkedGrants?.length) {
        stdout(`\n${c.bold('Redeemed Grants:')}`);
        for (const lg of info.linkedGrants) {
          stdout(`  ${lg.id}  "${lg.label}"  ${roleBadge(lg.role, c)}  ${statusBadge(lg.effectiveStatus, c)}`);
        }
      }
      if (info.tokens?.length) {
        stdout(`\n${c.bold('Tokens:')}`);
        stdout(drawTable(
          [
            { label: 'TOKEN ID', max: 14 },
            { label: 'KIND', max: 14 },
            { label: 'PREFIX', max: 16 },
            { label: 'SCOPE', max: 22 },
            { label: 'STATE', max: 10 },
            { label: 'LAST USED', max: 12 },
          ],
          info.tokens.map((t) => [
            t.id, t.kind, t.tokenPrefix, t.scope,
            t.active ? c.green('active') : (t.revokedAt ? c.red('revoked') : c.dim('expired')),
            relativeTime(t.lastUsedAt),
          ]),
          c,
        ));
      }
      if (info.audit?.length) {
        stdout(`\n${c.bold('Recent Audit Events:')}`);
        for (const a of info.audit.slice(-8)) {
          stdout(`  ${c.dim(a.at)}  ${c.cyan(a.action)}  ${a.detail}`);
        }
      }
      return 0;
    }

    if (cmd === 'show') {
      const target = positionals[1];
      if (target) {
        const out = store.revealInviteCode(target);
        if (flags.json) return outJson(out);
        stdout(drawBox('ACTIVE INVITE CODE (USES REMAINING)', [
          `${c.bold('Invite ID:')}   ${out.invite.id}`,
          `${c.bold('Label:')}       ${out.invite.label}`,
          `${c.bold('Role:')}        ${roleBadge(out.invite.role, c)} · Uses: ${out.invite.uses}/${out.invite.maxUses} (${out.remainingUses} left)`,
          `${c.bold('Expires:')}     ${out.invite.expiresAt || 'never'} (${relativeTime(out.invite.expiresAt)})`,
          `${c.bold('Invite Code:')} ${c.bgTeal(out.code)}`,
          '',
          c.bold('Share with invited user:'),
          `  • ChatGPT / Claude.ai Web: connect to ${c.cyan(mcpUrl)} and enter the code`,
          `  • Gemini CLI / Claude Code / Cursor: redeem once at ${c.cyan(`${baseUrl}/oauth/access`)}`,
        ], c));
        return 0;
      }

      const res = store.listRevealableInvites({
        role: flags.role || null,
        tag: flags.tag || null,
        search: flags.search || '',
      });
      if (flags.json) return outJson(res);
      if (!res.items.length) {
        stdout(c.dim('No active invites with remaining uses found.'));
        return 0;
      }
      stdout(drawTable(
        [
          { label: 'ID', max: 14 },
          { label: 'LABEL', max: 22 },
          { label: 'ROLE', max: 15 },
          { label: 'USES LEFT', max: 11 },
          { label: 'EXPIRES', max: 12 },
          { label: 'INVITE CODE', noTruncate: true },
        ],
        res.items.map((item) => [
          item.invite.id,
          item.invite.label,
          roleBadge(item.invite.role, c),
          `${item.remainingUses}/${item.invite.maxUses}`,
          item.invite.expiresAt ? relativeTime(item.invite.expiresAt) : 'never',
          item.recoverable
            ? item.code
            : (item.reason === 'legacy-hash-only'
              ? c.dim(`(legacy hash-only — run: rotate ${item.invite.id})`)
              : c.red(`(${item.reason} — run: rotate ${item.invite.id})`)),
        ]),
        c,
      ));
      return 0;
    }

    if (cmd === 'invite') {
      const label = positionals[1] || flags.label;
      if (!label) throw new Error('Usage: invite <label> [--role reader|contributor|admin] [--expires 7d] [--max-uses 1]');
      const out = store.createInvite({
        label,
        role: flags.role || 'reader',
        maxUses: flags['max-uses'] ? Number(flags['max-uses']) : 1,
        expiresIn: flags.expires ?? '7d',
        grantExpiresIn: flags['grant-expires'] ?? null,
        rateLimitPerMin: flags.rpm ?? null,
        tags: collectTags(flags, multiFlags),
        notes: flags.note || '',
      });
      if (flags.json) return outJson(out);
      stdout(drawBox('ONE-TIME INVITE CODE ISSUED (SHOWN ONCE)', [
        `${c.bold('Invite ID:')}   ${out.invite.id}`,
        `${c.bold('Label:')}       ${out.invite.label}`,
        `${c.bold('Role:')}        ${roleBadge(out.invite.role, c)} · Uses: ${out.invite.maxUses}`,
        `${c.bold('Expires:')}     ${out.invite.expiresAt || 'never'} (${relativeTime(out.invite.expiresAt)})`,
        `${c.bold('Invite Code:')} ${c.bgTeal(out.code)}`,
        '',
        c.bold('Share with invited user:'),
        `  • ChatGPT / Claude.ai Web: connect to ${c.cyan(mcpUrl)} and enter the code`,
        `  • Gemini CLI / Claude Code / Cursor: redeem once at ${c.cyan(`${baseUrl}/oauth/access`)}`,
      ], c));
      return 0;
    }

    if (cmd === 'token') {
      const label = positionals[1] || flags.label;
      if (!label) throw new Error('Usage: token <label> [--role reader|contributor|admin] [--expires 90d|never]');
      const out = store.createPersonalToken({
        label,
        role: flags.role || 'reader',
        expiresIn: flags.expires ?? null,
        rateLimitPerMin: flags.rpm ?? null,
        tags: collectTags(flags, multiFlags),
        notes: flags.note || '',
      });
      if (flags.json) return outJson(out);
      stdout(drawBox('PERSONAL BEARER TOKEN ISSUED (SHOWN ONCE)', [
        `${c.bold('Grant ID:')} ${out.grant.id} · ${c.bold('Token ID:')} ${out.tokenRecord.id}`,
        `${c.bold('Label:')}    ${out.grant.label} · ${c.bold('Role:')} ${roleBadge(out.grant.role, c)}`,
        `${c.bold('Expires:')}  ${out.grant.expiresAt || 'never'}`,
        `${c.bold('Token:')}    ${c.bgTeal(out.token)}`,
        '',
        c.dim(`claude mcp add --transport http --header "Authorization: Bearer ${out.token}" pharmasoins ${mcpUrl}`),
      ], c));
      return 0;
    }

    if (cmd === 'set-role') {
      const target = positionals[1];
      const role = positionals[2] || flags.role;
      if (!target || !role) throw new Error('Usage: set-role <id-or-label> <reader|contributor|admin>');
      const out = store.setGrantRole(target, role);
      if (flags.json) return outJson(out);
      stdout(`${c.green('✓')} Updated ${out.kind} ${c.bold(out.record.id)} ("${out.record.label}") role: ${out.previousRole} -> ${roleBadge(out.record.role, c)} ${c.dim('(active immediately)')}`);
      return 0;
    }

    if (cmd === 'rename') {
      const target = positionals[1];
      const newLabel = positionals[2] || flags.label;
      if (!target || !newLabel) throw new Error('Usage: rename <id-or-label> <new-label>');
      const out = store.updateGrant(target, { label: newLabel });
      if (flags.json) return outJson(out);
      stdout(`${c.green('✓')} Renamed ${out.kind} ${c.bold(out.record.id)} -> "${out.record.label}"`);
      return 0;
    }

    if (cmd === 'update') {
      const target = positionals[1];
      if (!target) throw new Error('Usage: update <id-or-label> [--label ...] [--role ...] [--expires ...] [--rpm ...]');
      const out = store.updateGrant(target, {
        label: flags.label,
        role: flags.role,
        expiresIn: flags.expires,
        rateLimitPerMin: flags.rpm,
        addTags: multiFlags['add-tag'] || [],
        removeTags: multiFlags['remove-tag'] || [],
        notes: flags.note,
      });
      if (flags.json) return outJson(out);
      stdout(`${c.green('✓')} Updated ${out.kind} ${c.bold(out.record.id)} ("${out.record.label}"): ${out.changes.join(', ') || 'no changes'}`);
      return 0;
    }

    if (cmd === 'pause') {
      const target = positionals[1];
      if (!target) throw new Error('Usage: pause <id-or-label>');
      const out = store.pauseGrant(target);
      if (flags.json) return outJson(out);
      stdout(`${c.yellow('◐')} Paused grant ${c.bold(out.id)} ("${out.label}") — all its tokens are blocked immediately.`);
      return 0;
    }

    if (cmd === 'resume') {
      const target = positionals[1];
      if (!target) throw new Error('Usage: resume <id-or-label>');
      const out = store.resumeGrant(target);
      if (flags.json) return outJson(out);
      stdout(`${c.green('●')} Resumed grant ${c.bold(out.id)} ("${out.label}") — tokens active immediately.`);
      return 0;
    }

    if (cmd === 'rotate') {
      const target = positionals[1];
      if (!target) throw new Error('Usage: rotate <id-or-label> [--expires 90d|never]');
      const out = store.rotateGrantToken(target, { expiresIn: flags.expires });
      if (flags.json) return outJson(out);
      if (out.kind === 'invite') {
        const left = out.invite.remainingUses ?? Math.max(0, Number(out.invite.maxUses || 0) - Number(out.invite.uses || 0));
        stdout(drawBox('INVITE CODE ROTATED', [
          `${c.bold('Invite ID:')}   ${out.invite.id} ("${out.invite.label}") · ${roleBadge(out.invite.role, c)}`,
          `${c.bold('Uses:')}        ${out.invite.uses}/${out.invite.maxUses} (${left} left)`,
          `${c.bold('Expires:')}     ${out.invite.expiresAt || 'never'} (${relativeTime(out.invite.expiresAt)})`,
          `${c.bold('New Code:')}    ${c.bgTeal(out.code)}`,
        ], c));
        return 0;
      }
      stdout(drawBox('PERSONAL TOKEN ROTATED (SHOWN ONCE)', [
        `${c.bold('Grant ID:')} ${out.grant.id} ("${out.grant.label}") · ${roleBadge(out.grant.role, c)}`,
        `${c.bold('Revoked old personal tokens:')} ${out.revokedCount}`,
        `${c.bold('New Token:')} ${c.bgTeal(out.token)}`,
      ], c));
      return 0;
    }

    if (cmd === 'revoke') {
      const target = positionals[1];
      if (!target) throw new Error('Usage: revoke <id-or-label> [--reason "..."]');
      const out = store.revokeTarget(target, { reason: flags.reason || '' });
      if (flags.json) return outJson(out);
      stdout(`${c.red('✕')} Permanently revoked ${out.kind} ${c.bold(out.record.id)} ("${out.record.label}") — invalidated ${out.revokedTokens} token(s).`);
      return 0;
    }

    if (cmd === 'remove') {
      const target = positionals[1];
      if (!target) throw new Error('Usage: remove <id-or-label> [--force]');
      const out = store.removeTarget(target, { force: Boolean(flags.force) });
      if (flags.json) return outJson(out);
      stdout(`${c.green('✓')} Removed ${out.kind} ${c.bold(out.removedId)} ("${out.label}") from store.`);
      return 0;
    }

    if (cmd === 'batch') {
      const sub = positionals[1];
      if (sub === 'invite') {
        const count = Number(flags.count);
        const prefix = flags.prefix || positionals[2] || 'invite';
        if (!Number.isInteger(count) || count < 1) throw new Error('Usage: batch invite --count <N> --prefix <name> [--role reader|contributor|admin]');
        const issued = store.batchCreateInvites({
          count,
          prefix,
          role: flags.role || 'reader',
          maxUses: flags['max-uses'] ? Number(flags['max-uses']) : 1,
          expiresIn: flags.expires ?? '7d',
          grantExpiresIn: flags['grant-expires'] ?? null,
          rateLimitPerMin: flags.rpm ?? null,
          tags: collectTags(flags, multiFlags),
          notes: flags.note || '',
        });
        let writtenTo = null;
        if (flags.out) {
          writtenTo = writeBatchOutput(flags.out, issued);
        }
        if (flags.json) return outJson({ count: issued.length, writtenTo, items: issued });
        stdout(`${c.green('✓')} Issued ${issued.length} one-time invite(s)${writtenTo ? ` -> ${writtenTo}` : ''}:`);
        stdout(drawTable(
          [
            { label: 'ID', max: 14 },
            { label: 'LABEL', max: 22 },
            { label: 'ROLE', max: 15 },
            { label: 'INVITE CODE', noTruncate: true },
            { label: 'EXPIRES', max: 12 },
          ],
          issued.map((item) => [
            item.invite.id,
            item.invite.label,
            roleBadge(item.invite.role, c),
            item.code,
            item.invite.expiresAt ? relativeTime(item.invite.expiresAt) : 'never',
          ]),
          c,
        ));
        return 0;
      }

      if (sub === 'import') {
        const fileArg = positionals[2];
        if (!fileArg && !flags.stdin) throw new Error('Usage: batch import <file.csv|file.json> | --stdin [--format csv|json] [--kind invite|token] [--dry-run] [--out issued.csv]');
        const raw = flags.stdin
          ? (stdinText !== null ? stdinText : fs.readFileSync(0, 'utf8'))
          : fs.readFileSync(path.resolve(fileArg), 'utf8');
        const fmt = flags.format || (fileArg && path.extname(fileArg).toLowerCase() === '.csv' ? 'csv' : (raw.trim().startsWith('[') || raw.trim().startsWith('{') ? 'json' : 'csv'));
        const rows = fmt === 'csv'
          ? parseCsv(raw).map((r) => ({ ...r, tags: r.tags ? r.tags.split(/[;,]/).map((s) => s.trim()).filter(Boolean) : [] }))
          : (() => {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : (parsed.rows || parsed.items || []);
          })();
        const result = store.batchImport({
          rows,
          kind: flags.kind || 'invite',
          dryRun: Boolean(flags['dry-run']),
        });
        let writtenTo = null;
        if (!result.dryRun && flags.out) {
          writtenTo = writeBatchOutput(flags.out, result.items);
        }
        if (flags.json) return outJson({ ...result, writtenTo });
        stdout(`${c.green('✓')} ${result.dryRun ? '[DRY-RUN] ' : ''}Processed ${result.count} ${result.kind}(s)${writtenTo ? ` -> ${writtenTo}` : ''}`);
        if (!result.dryRun && result.items.length) {
          stdout(drawTable(
            [
              { label: 'ID', max: 14 },
              { label: 'LABEL', max: 22 },
              { label: 'ROLE', max: 15 },
              { label: 'SECRET (SHOWN ONCE)', noTruncate: true },
            ],
            result.items.map((item) => [item.id, item.label, roleBadge(item.role, c), item.code || item.token || '']),
            c,
          ));
        }
        return 0;
      }

      if (sub === 'rotate') {
        const result = store.batchRotateInvites({
          ids: flags.ids ? String(flags.ids).split(',') : [],
          tag: flags.tag || null,
          expiresIn: flags.expires,
          dryRun: Boolean(flags['dry-run']),
        });
        let writtenTo = null;
        if (!result.dryRun && flags.out) {
          writtenTo = writeBatchOutput(flags.out, result.items);
        }
        if (flags.json) return outJson({ ...result, writtenTo });
        stdout(`${c.green('✓')} ${result.dryRun ? '[DRY-RUN] ' : ''}Rotated ${result.count} unused invite(s)${writtenTo ? ` -> ${writtenTo}` : ''}:`);
        if (!result.dryRun && result.items.length) {
          stdout(drawTable(
            [
              { label: 'ID', max: 14 },
              { label: 'LABEL', max: 22 },
              { label: 'ROLE', max: 15 },
              { label: 'NEW INVITE CODE', noTruncate: true },
              { label: 'EXPIRES', max: 12 },
            ],
            result.items.map((item) => [
              item.invite.id,
              item.invite.label,
              roleBadge(item.invite.role, c),
              item.code,
              item.invite.expiresAt ? relativeTime(item.invite.expiresAt) : 'never',
            ]),
            c,
          ));
        }
        return 0;
      }

      if (sub === 'set-role') {
        const role = flags.role || positionals[2];
        if (!role) throw new Error('Usage: batch set-role (--ids id1,id2 | --tag t | --all-active) --role <reader|contributor|admin>');
        const result = store.batchSetRole({
          ids: flags.ids ? String(flags.ids).split(',') : [],
          tag: flags.tag || null,
          allActive: Boolean(flags['all-active']),
          role,
          dryRun: Boolean(flags['dry-run']),
        });
        if (flags.json) return outJson(result);
        stdout(`${c.green('✓')} ${result.dryRun ? '[DRY-RUN] ' : ''}Updated ${result.count} target(s) to ${roleBadge(result.role, c)}.`);
        return 0;
      }

      if (sub === 'pause' || sub === 'resume' || sub === 'revoke') {
        const result = store.batchSetStatus({
          ids: flags.ids ? String(flags.ids).split(',') : [],
          tag: flags.tag || null,
          expiredOnly: Boolean(flags.expired),
          action: sub,
          reason: flags.reason || '',
          dryRun: Boolean(flags['dry-run']),
        });
        if (flags.json) return outJson(result);
        stdout(`${c.green('✓')} ${result.dryRun ? '[DRY-RUN] ' : ''}${sub}: affected ${result.count} target(s).`);
        return 0;
      }

      if (sub === 'prune') {
        const result = store.batchPrune({
          expired: Boolean(flags.expired),
          revoked: Boolean(flags.revoked),
          usedInvites: Boolean(flags['used-invites']),
          dryRun: Boolean(flags['dry-run']),
        });
        if (flags.json) return outJson(result);
        stdout(`${c.green('✓')} ${result.dryRun ? '[DRY-RUN] ' : ''}Pruned ${result.invitesRemoved} invite(s), ${result.grantsRemoved} grant(s), ${result.tokensRemoved} token(s).`);
        return 0;
      }

      throw new Error(`Unknown batch subcommand "${sub || ''}". Run with --help for batch usage.`);
    }

    if (cmd === 'queue') {
      const sub = positionals[1] || 'list';
      if (sub === 'list') {
        const list = subStore.listSubmissions({
          status: flags.status || 'pending-curation',
          limit: flags.limit ? Number(flags.limit) : 50,
        });
        if (flags.json) return outJson(list);
        if (!list.submissions.length) {
          stdout(c.dim('No submissions in queue for this filter.'));
          return 0;
        }
        stdout(drawTable(
          [
            { label: 'ID', max: 14 },
            { label: 'KIND', max: 21 },
            { label: 'STATUS', max: 12 },
            { label: 'SUBMITTED BY', max: 20 },
            { label: 'WHEN', max: 10 },
            { label: 'SUMMARY', max: 36 },
          ],
          list.submissions.map((s) => {
            const title = s.kind === 'practice-note'
              ? (s.payload?.note?.title?.fr || s.payload?.note?.id || '')
              : (s.payload?.text || '').slice(0, 60);
            return [
              s.id,
              s.kind,
              statusBadge(s.status, c),
              s.submittedBy?.label || s.submittedBy?.grantId || '-',
              relativeTime(s.submittedAt),
              title,
            ];
          }),
          c,
        ));
        return 0;
      }

      if (sub === 'inspect') {
        const id = positionals[2];
        if (!id) throw new Error('Usage: queue inspect <subId>');
        const item = subStore.getSubmission(id);
        if (!item) throw new Error(`Submission not found: ${id}`);
        if (flags.json) return outJson(item);
        stdout(JSON.stringify(item, null, 2));
        return 0;
      }

      if (sub === 'approve' || sub === 'reject') {
        const id = positionals[2];
        if (!id) throw new Error(`Usage: queue ${sub} <subId>`);
        const updated = await subStore.reviewSubmission({
          id,
          decision: sub,
          reviewer: flags.reviewer || 'owner',
          curatorNote: flags.reason || flags.note || '',
          addToPack: Boolean(flags['add-to-pack']),
          packPath: flags.pack || null,
        });
        if (flags.json) return outJson(updated);
        stdout(`${sub === 'approve' ? c.green('✓') : c.red('✕')} Submission ${c.bold(updated.id)} marked ${statusBadge(updated.status, c)}${updated.review?.addedToPack ? ` (added to ${updated.review.addedToPack.packPath})` : ''}.`);
        return 0;
      }

      throw new Error(`Unknown queue subcommand "${sub}". Use list|inspect|approve|reject.`);
    }

    if (cmd === 'audit') {
      const entries = store.getAuditLog({ limit: flags.limit ? Number(flags.limit) : 30 });
      if (flags.json) return outJson(entries);
      if (!entries.length) {
        stdout(c.dim('No audit log entries yet.'));
        return 0;
      }
      stdout(drawTable(
        [
          { label: 'TIME', max: 20 },
          { label: 'ACTION', max: 20 },
          { label: 'TARGET', max: 14 },
          { label: 'LABEL', max: 22 },
          { label: 'DETAIL', max: 36 },
        ],
        entries.map((e) => [
          relativeTime(e.at),
          c.cyan(e.action),
          e.targetId || '-',
          e.label || '-',
          e.detail || '',
        ]),
        c,
      ));
      return 0;
    }

    if (cmd === 'config') {
      const tokPlaceholder = flags.token || '<YOUR_PERSONAL_TOKEN>';
      const snippets = {
        mcpUrl,
        oauthAuthorize: `${baseUrl}/oauth/authorize`,
        inviteRedeemPage: `${baseUrl}/oauth/access`,
        claudeCodeCli: `claude mcp add --transport http --header "Authorization: Bearer ${tokPlaceholder}" pharmasoins ${mcpUrl}`,
        claudeOrCursorJson: {
          mcpServers: {
            pharmasoins: {
              url: mcpUrl,
              headers: { Authorization: `Bearer ${tokPlaceholder}` },
            },
          },
        },
        opencodeJson: {
          mcp: {
            pharmasoins: {
              type: 'remote',
              url: mcpUrl,
              enabled: true,
              headers: { Authorization: `Bearer ${tokPlaceholder}` },
            },
          },
        },
      };
      if (flags.json) return outJson(snippets);
      stdout(drawBox('AI Harness Connection Snippets', [
        `${c.bold('ChatGPT / Claude.ai Web Connectors (OAuth 2.1):')}`,
        `  Add custom MCP URL: ${c.cyan(mcpUrl)} -> enter one-time invite code when prompted.`,
        '',
        `${c.bold('Invite Redemption Page (for Bearer tokens):')}`,
        `  ${c.cyan(`${baseUrl}/oauth/access`)}`,
        '',
        `${c.bold('Claude Code:')}`,
        `  ${snippets.claudeCodeCli}`,
        '',
        `${c.bold('Cursor / Claude Code JSON:')}`,
        ...JSON.stringify(snippets.claudeOrCursorJson, null, 2).split('\n').map((l) => `  ${l}`),
      ], c));
      return 0;
    }

    throw new Error(`Unknown command "${cmd}". Run with --help to see available commands.`);
  } catch (err) {
    if (flags.json) {
      stdout(JSON.stringify({ ok: false, error: err.message }));
    } else {
      stderr(`${c.red('Error:')} ${err.message}`);
    }
    return 1;
  }
}

// ---- Interactive TUI Menu ----

async function runInteractiveTui({ store, subStore, sshHost, remoteDir, baseUrl, c, stdout }) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const remoteExec = sshHost ? makeRemoteRunner(sshHost, remoteDir, baseUrl) : null;

  const ask = async (promptText, def = '') => {
    const suffix = def ? ` ${c.dim(`[${def}]`)}` : '';
    const ans = await rl.question(`${c.cyan('?')} ${promptText}${suffix}: `);
    const trimmed = ans.trim();
    return trimmed || def;
  };

  const execAction = (subArgs, localFn) => (remoteExec ? remoteExec(subArgs) : localFn());
  const pauseToRead = () => rl.question(c.dim('\nPress Enter to return to menu...'));
  const renderCatalog = (data) => {
    const indexed = buildNumberedIndex(data);
    if (!indexed.entries.length) {
      stdout(c.dim('No grants or invites yet.'));
      return [];
    }
    if (indexed.grants.length) {
      stdout(`\n${c.bold('Grants:')}`);
      stdout(drawTable(
        [{ label: '#', max: 4 }, { label: 'ID', max: 14 }, { label: 'LABEL', max: 22 }, { label: 'ROLE', max: 15 }, { label: 'STATUS', max: 12 }, { label: 'EXPIRES', max: 12 }],
        indexed.grants.map((g) => [String(g.index), g.id, g.label, roleBadge(g.role, c), statusBadge(g.effectiveStatus, c), g.expiresAt ? relativeTime(g.expiresAt) : 'never']),
        c,
      ));
    }
    if (indexed.invites.length) {
      stdout(`\n${c.bold('Invites:')}`);
      stdout(drawTable(
        [{ label: '#', max: 4 }, { label: 'ID', max: 14 }, { label: 'LABEL', max: 22 }, { label: 'PREFIX', max: 14 }, { label: 'ROLE', max: 15 }, { label: 'STATUS', max: 12 }, { label: 'USES', max: 7 }],
        indexed.invites.map((inv) => [String(inv.index), inv.id, inv.label, inv.codePrefix, roleBadge(inv.role, c), statusBadge(inv.effectiveStatus, c), `${inv.uses}/${inv.maxUses}`]),
        c,
      ));
    }
    return indexed.entries;
  };
  const askBatchSelector = async (typeFilter = 'all') => {
    const tag = await ask('Target tag (Enter to pick # from list)', '');
    if (tag) return { tag, ids: [] };
    const data = execAction(
      typeFilter === 'all' ? ['list'] : ['list', '--type', typeFilter],
      () => store.listRecords({ type: typeFilter }),
    );
    const entries = renderCatalog(data);
    if (!entries.length) return null;
    const rawPick = await ask('Select # (e.g. 1,2 or 1-4), IDs, or labels (Enter to cancel)', '');
    const ids = resolveMultiMenuSelection(rawPick, entries);
    if (!ids.length) {
      stdout(c.dim('Cancelled.'));
      return null;
    }
    return { tag: '', ids };
  };

  try {
    while (true) {
      const summary = execAction(['status'], () => ({ ...store.getSummary(), queue: subStore.getQueueCounts() }));
      stdout('');
      stdout(drawBox(`Pharmasoins MCP Access Manager ${sshHost ? `(SSH: ${sshHost})` : '(Local)'}`, [
        `Active grants: ${c.green(String(summary.grantsByStatus.active))} (${summary.grantsByRole.reader} reader, ${summary.grantsByRole.contributor} contributor, ${summary.grantsByRole.admin || 0} admin) · Active invites: ${c.green(String(summary.invitesByStatus.active))}`,
        `Curator queue: ${c.yellow(String(summary.queue['pending-curation']))} pending · Store: ${summary.storePath}`,
      ], c));
      stdout([
        `  ${c.bold('1.')} List grants & invites`,
        `  ${c.bold('2.')} Create one-time invite code`,
        `  ${c.bold('3.')} Create personal Bearer token`,
        `  ${c.bold('4.')} Edit grant or invite (rename label, role, expiry, RPM, tags, notes)`,
        `  ${c.bold('5.')} Show / Pause / Resume / Rotate / Revoke / Remove a grant or invite`,
        `  ${c.bold('6.')} Batch actions (mint N invites, bulk rotate/role/revoke, prune)`,
        `  ${c.bold('7.')} Curator queue (review & approve/reject contributor drafts)`,
        `  ${c.bold('8.')} View audit log`,
        `  ${c.bold('9.')} Show AI harness snippets (ChatGPT / Claude / Gemini / Cursor)`,
        `  ${c.bold('0.')} Exit`,
      ].join('\n'));

      const choice = await ask('Choose action', '1');
      if (choice === '0' || choice.toLowerCase() === 'q' || choice.toLowerCase() === 'exit') break;

      try {
        if (choice === '1') {
          const data = execAction(['list'], () => store.listRecords({}));
          renderCatalog(data);
        } else if (choice === '2') {
          const label = await ask('Label (e.g. colleague-name)');
          const role = await ask('Role (reader/contributor/admin)', 'reader');
          const expires = await ask('Invite expiry (e.g. 7d, 24h, never)', '7d');
          const grantExpires = await ask('Issued grant expiry (e.g. 90d, never)', 'never');
          const maxUses = await ask('Max uses', '1');
          const rpm = await ask('Rate limit RPM (or default)', 'default');
          const tags = await ask('Comma tags (optional)', '');
          const args = ['invite', label, '--role', role, '--expires', expires, '--max-uses', maxUses];
          if (grantExpires !== 'never') args.push('--grant-expires', grantExpires);
          if (rpm !== 'default') args.push('--rpm', rpm);
          if (tags) args.push('--tag', tags);
          const out = execAction(args, () => store.createInvite({
            label,
            role,
            expiresIn: expires,
            grantExpiresIn: grantExpires === 'never' ? null : grantExpires,
            maxUses: Number(maxUses),
            rateLimitPerMin: rpm === 'default' ? null : Number(rpm),
            tags: tags ? tags.split(',') : [],
          }));
          stdout(drawBox('ONE-TIME INVITE CODE', [
            `ID: ${out.invite.id} · Label: ${out.invite.label} · ${roleBadge(out.invite.role, c)}`,
            `Code: ${c.bgTeal(out.code)}`,
            `Connect at ${baseUrl}/mcp (OAuth) or redeem at ${baseUrl}/oauth/access`,
          ], c));
          await pauseToRead();
        } else if (choice === '3') {
          const label = await ask('Label');
          const role = await ask('Role (reader/contributor/admin)', 'reader');
          const expires = await ask('Expiry (e.g. 90d, never)', 'never');
          const rpm = await ask('Rate limit RPM (or default)', 'default');
          const args = ['token', label, '--role', role, '--expires', expires];
          if (rpm !== 'default') args.push('--rpm', rpm);
          const out = execAction(args, () => store.createPersonalToken({
            label,
            role,
            expiresIn: expires === 'never' ? null : expires,
            rateLimitPerMin: rpm === 'default' ? null : Number(rpm),
          }));
          stdout(drawBox('PERSONAL BEARER TOKEN (SHOWN ONCE)', [
            `Grant: ${out.grant.id} · Label: ${out.grant.label} · ${roleBadge(out.grant.role, c)}`,
            `Token: ${c.bgTeal(out.token)}`,
          ], c));
          await pauseToRead();
        } else if (choice === '4') {
          const data = execAction(['list'], () => store.listRecords({}));
          const entries = renderCatalog(data);
          if (!entries.length) continue;
          const rawTarget = await ask(`Select # (1..${entries.length}), ID, or label (Enter to cancel)`, '');
          const sel = resolveMenuSelection(rawTarget, entries);
          if (!sel) {
            stdout(c.dim('Cancelled.'));
            continue;
          }
          const target = sel.id;
          stdout(`${c.cyan('→')} Editing ${sel.index ? `#${sel.index} ${sel.kind} ` : ''}${c.bold(target)}${sel.label && sel.label !== target ? ` ("${sel.label}")` : ''}`);
          const label = await ask('New label (Enter to keep)', '');
          const role = await ask(`New role (${VALID_ROLES.join('/')}, Enter to keep)`, '');
          const expires = await ask('New expiry (e.g. 7d, 90d, never, Enter to keep)', '');
          const rpm = await ask('Rate limit RPM (number, "default", or Enter to keep)', '');
          const addTagsRaw = await ask('Add tag(s) (comma-separated, Enter to skip)', '');
          const removeTagsRaw = await ask('Remove tag(s) (comma-separated, Enter to skip)', '');
          const notes = await ask('Notes (Enter to keep)', '');
          const addTags = addTagsRaw ? addTagsRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
          const removeTags = removeTagsRaw ? removeTagsRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
          if (!label && !role && !expires && !rpm && !addTags.length && !removeTags.length && !notes) {
            stdout(c.dim('No changes requested.'));
            continue;
          }
          const args = ['update', target];
          if (label) args.push('--label', label);
          if (role) args.push('--role', role);
          if (expires) args.push('--expires', expires);
          if (rpm) args.push('--rpm', rpm);
          for (const t of addTags) args.push('--add-tag', t);
          for (const t of removeTags) args.push('--remove-tag', t);
          if (notes) args.push('--note', notes);
          const out = execAction(args, () => store.updateGrant(target, {
            ...(label ? { label } : {}),
            ...(role ? { role } : {}),
            ...(expires ? { expiresIn: expires } : {}),
            ...(rpm ? { rateLimitPerMin: rpm } : {}),
            addTags,
            removeTags,
            ...(notes ? { notes } : {}),
          }));
          stdout(`${c.green('✓')} Updated ${out.kind} ${c.bold(out.record.id)} ("${out.record.label}"): ${out.changes.join(', ') || 'no changes'}`);
        } else if (choice === '5') {
          const op = await ask('Action (show/pause/resume/rotate/revoke/remove)', 'show');
          const grantsOnly = op === 'pause' || op === 'resume';
          const invitesOnly = op === 'show';
          const typeFilter = grantsOnly ? 'grants' : (invitesOnly ? 'invites' : 'all');
          const data = execAction(
            typeFilter === 'all' ? ['list'] : ['list', '--type', typeFilter],
            () => store.listRecords({ type: typeFilter }),
          );
          const entries = renderCatalog(data);
          if (!entries.length) continue;
          const rawTarget = await ask(`Select # (1..${entries.length}), ID, or label (Enter to cancel)`, '');
          const sel = resolveMenuSelection(rawTarget, entries);
          if (!sel) {
            stdout(c.dim('Cancelled.'));
            continue;
          }
          const target = sel.id;
          const displayTarget = `${sel.index ? `#${sel.index} ` : ''}${target}${sel.label && sel.label !== target ? ` ("${sel.label}")` : ''}`;
          if (op === 'revoke' || op === 'remove') {
            const confirm = await ask(`Confirm ${op} ${displayTarget}? (yes/no)`, 'no');
            if (confirm.toLowerCase() !== 'yes') {
              stdout(c.dim('Cancelled.'));
              continue;
            }
          }
          if (op === 'show') {
            const res = execAction(['show', target], () => store.revealInviteCode(target));
            stdout(drawBox('ACTIVE INVITE CODE', [
              `ID: ${res.invite.id} · Label: ${res.invite.label} · ${roleBadge(res.invite.role, c)}`,
              `Uses: ${res.invite.uses}/${res.invite.maxUses} (${res.remainingUses} left)`,
              `Expires: ${res.invite.expiresAt || 'never'} (${relativeTime(res.invite.expiresAt)})`,
              `Code: ${c.bgTeal(res.code)}`,
            ], c));
            await pauseToRead();
          } else if (op === 'pause') {
            const res = execAction(['pause', target], () => store.pauseGrant(target));
            stdout(`${c.yellow('◐')} Paused ${res.id}`);
          } else if (op === 'resume') {
            const res = execAction(['resume', target], () => store.resumeGrant(target));
            stdout(`${c.green('●')} Resumed ${res.id}`);
          } else if (op === 'rotate') {
            const res = execAction(['rotate', target], () => store.rotateGrantToken(target));
            if (res.kind === 'invite') {
              stdout(drawBox('NEW ROTATED INVITE CODE', [`Invite: ${res.invite.id} ("${res.invite.label}")`, `Code: ${c.bgTeal(res.code)}`], c));
            } else {
              stdout(drawBox('NEW ROTATED TOKEN', [`Grant: ${res.grant.id}`, `Token: ${c.bgTeal(res.token)}`], c));
            }
            await pauseToRead();
          } else if (op === 'revoke') {
            const reason = await ask('Reason (optional)', '');
            const args = ['revoke', target, ...(reason ? ['--reason', reason] : [])];
            const res = execAction(args, () => store.revokeTarget(target, { reason }));
            stdout(`${c.red('✕')} Revoked ${res.record.id}`);
          } else if (op === 'remove') {
            const force = (await ask('Force remove even if active? (yes/no)', 'no')).toLowerCase() === 'yes';
            const args = ['remove', target, ...(force ? ['--force'] : [])];
            const res = execAction(args, () => store.removeTarget(target, { force }));
            stdout(`${c.green('✓')} Removed ${res.removedId}`);
          }
        } else if (choice === '6') {
          const sub = await ask('Batch action (invite/rotate/set-role/revoke/prune)', 'invite');
          if (sub === 'invite') {
            const count = await ask('How many invites (1..200)', '5');
            const prefix = await ask('Label prefix', 'pilot');
            const role = await ask('Role (reader/contributor/admin)', 'reader');
            const tag = await ask('Tag (e.g. wave1)', 'batch');
            const out = execAction(['batch', 'invite', '--count', count, '--prefix', prefix, '--role', role, '--tag', tag], () => ({
              items: store.batchCreateInvites({ count: Number(count), prefix, role, tags: [tag] }),
            }));
            stdout(drawBox('BATCH INVITE CODES (SHOWN ONCE)', out.items.map(
              (item) => `${item.invite.id}  ${item.invite.label}  ${c.cyan(item.code)}`,
            ), c));
            const outFile = await ask('Save full codes to local CSV/JSON file (e.g. invites.csv, Enter to skip)', '');
            if (outFile) {
              const saved = writeBatchOutput(outFile, out.items);
              stdout(`${c.green('✓')} Saved ${out.items.length} code(s) to ${saved}`);
            }
            await pauseToRead();
          } else if (sub === 'rotate') {
            const sel = await askBatchSelector('invites');
            if (!sel) continue;
            const expires = await ask('New expiry (e.g. 7d, 24h, never, or Enter to keep)', '');
            const args = ['batch', 'rotate', ...(sel.tag ? ['--tag', sel.tag] : ['--ids', sel.ids.join(',')]), ...(expires ? ['--expires', expires] : [])];
            const out = execAction(args, () => store.batchRotateInvites({
              tag: sel.tag || null,
              ids: sel.ids,
              ...(expires ? { expiresIn: expires } : {}),
            }));
            if (!out.items?.length) {
              stdout(c.dim('No matching unused invites found.'));
            } else {
              stdout(drawBox('ROTATED INVITE CODES (SHOWN ONCE)', out.items.map(
                (item) => `${item.invite.id}  ${item.invite.label}  ${c.cyan(item.code)}`,
              ), c));
              const outFile = await ask('Save full codes to local CSV/JSON file (e.g. rotated.csv, Enter to skip)', '');
              if (outFile) {
                const saved = writeBatchOutput(outFile, out.items);
                stdout(`${c.green('✓')} Saved ${out.items.length} code(s) to ${saved}`);
              }
            }
            await pauseToRead();
          } else if (sub === 'set-role') {
            const sel = await askBatchSelector('all');
            if (!sel) continue;
            const role = await ask('New role (reader/contributor/admin)', 'contributor');
            const args = ['batch', 'set-role', ...(sel.tag ? ['--tag', sel.tag] : ['--ids', sel.ids.join(',')]), '--role', role];
            const out = execAction(args, () => store.batchSetRole({ tag: sel.tag || null, ids: sel.ids, role }));
            stdout(`${c.green('✓')} Updated ${out.count} target(s).`);
          } else if (sub === 'revoke') {
            const sel = await askBatchSelector('all');
            if (!sel) continue;
            const reason = await ask('Reason (optional)', '');
            const confirm = await ask(`Confirm batch revoke (${sel.tag ? `tag=${sel.tag}` : `${sel.ids.length} target(s)`})? (yes/no)`, 'no');
            if (confirm.toLowerCase() !== 'yes') {
              stdout(c.dim('Cancelled.'));
              continue;
            }
            const args = ['batch', 'revoke', ...(sel.tag ? ['--tag', sel.tag] : ['--ids', sel.ids.join(',')]), ...(reason ? ['--reason', reason] : [])];
            const out = execAction(args, () => store.batchSetStatus({ tag: sel.tag || null, ids: sel.ids, action: 'revoke', reason }));
            stdout(`${c.red('✕')} Revoked ${out.count} target(s).`);
          } else if (sub === 'prune') {
            const out = execAction(['batch', 'prune', '--expired', '--revoked', '--used-invites'], () => store.batchPrune({ expired: true, revoked: true, usedInvites: true }));
            stdout(`${c.green('✓')} Pruned ${out.invitesRemoved} invite(s), ${out.grantsRemoved} grant(s).`);
          }
        } else if (choice === '7') {
          const list = execAction(['queue', 'list', '--status', 'all'], () => subStore.listSubmissions({ status: 'all' }));
          if (!list.submissions.length) {
            stdout(c.dim('Curator queue is empty.'));
          } else {
            list.submissions.forEach((s, idx) => {
              const title = s.kind === 'practice-note' ? (s.payload?.note?.title?.fr || s.payload?.note?.id) : s.payload?.text?.slice(0, 60);
              stdout(`  ${c.bold(`${idx + 1}.`)} ${s.id}  [${s.kind}]  ${statusBadge(s.status, c)}  by=${s.submittedBy?.label}  ${title}`);
            });
            const rawSub = await ask(`Select # (1..${list.submissions.length}) or Submission ID (Enter to skip)`, '');
            if (rawSub) {
              let subId = rawSub;
              const numMatch = /^#?(\d+)$/.exec(rawSub.trim());
              if (numMatch) {
                const idx = Number(numMatch[1]);
                if (idx < 1 || idx > list.submissions.length) {
                  throw new Error(`Choose 1..${list.submissions.length} or enter a Submission ID`);
                }
                subId = list.submissions[idx - 1].id;
              }
              const dec = await ask('Decision (approve/reject)', 'approve');
              const note = await ask(dec === 'reject' ? 'Rejection reason (required)' : 'Curator note (optional)', '');
              const addPack = dec === 'approve' && (await ask('Add approved practice note to JSON pack? (yes/no)', 'no')).toLowerCase() === 'yes';
              const args = ['queue', dec, subId, ...(note ? ['--note', note] : []), ...(addPack ? ['--add-to-pack'] : [])];
              const res = await execAction(args, () => subStore.reviewSubmission({ id: subId, decision: dec, curatorNote: note, addToPack: addPack }));
              stdout(`${c.green('✓')} ${res.id} -> ${res.status}`);
            }
          }
        } else if (choice === '8') {
          const entries = execAction(['audit', '--limit', '20'], () => store.getAuditLog({ limit: 20 }));
          for (const e of entries) {
            stdout(`  ${c.dim(relativeTime(e.at))}  ${c.cyan(e.action)}  ${e.targetId || '-'}  ${e.label || ''}  ${e.detail}`);
          }
        } else if (choice === '9') {
          stdout(`  Web OAuth (ChatGPT / Claude.ai): ${c.cyan(`${baseUrl}/mcp`)}`);
          stdout(`  Invite redemption page:          ${c.cyan(`${baseUrl}/oauth/access`)}`);
        }
      } catch (err) {
        stdout(`${c.red('Error:')} ${err.message}`);
      }
    }
  } finally {
    rl.close();
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
