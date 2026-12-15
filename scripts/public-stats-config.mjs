#!/usr/bin/env node
// Safe operator CLI for toggling `/statistiques` (`/api/usage/public`) between private-by-default
// and open-public mode on Cloudflare Pages, or provisioning the founder read token.
//
//   node scripts/public-stats-config.mjs --status
//   node scripts/public-stats-config.mjs --public on
//   node scripts/public-stats-config.mjs --public off
//   node scripts/public-stats-config.mjs --init-founder-token

import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PAGES_PROJECT = 'pharmasoins-git';
export const DEFAULT_ORIGIN = 'https://pharmasoins.ca';

export function usageText() {
  return `Usage:
  node scripts/public-stats-config.mjs [--status] [--origin <url>] [--project <name>]
  node scripts/public-stats-config.mjs --public <on|off> [--no-deploy] [--project <name>]
  node scripts/public-stats-config.mjs --init-founder-token [--no-deploy] [--project <name>]

Options:
  --status               Show current Cloudflare Pages env state and live /api/usage/public probe
  --public <on|off>      Toggle PUBLIC_USAGE_STATS_ENABLED ('true' or 'false') on Pages production
  --init-founder-token   Generate a random 32-byte USAGE_STATS_READ_TOKEN secret and deploy it
  --project <name>       Cloudflare Pages project name (default: ${DEFAULT_PAGES_PROJECT})
  --origin <url>         Public origin to probe (default: ${DEFAULT_ORIGIN})
  --no-deploy            Update Pages env vars without retrying the latest production deployment
  --help, -h             Show this help

Auth:
  Requires CLOUDFLARE_API_TOKEN (and optional CLOUDFLARE_ACCOUNT_ID) to update Cloudflare Pages.`;
}

export function parsePublicConfigArgs(argv, env = process.env) {
  const defaultProject = String(env?.CLOUDFLARE_PAGES_PROJECT ?? '').trim() || DEFAULT_PAGES_PROJECT;
  const opts = {
    mode: 'status',
    publicValue: null,
    project: defaultProject,
    origin: DEFAULT_ORIGIN,
    deploy: true,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--status':
        opts.mode = 'status';
        break;
      case '--init-founder-token':
        opts.mode = 'init-founder-token';
        break;
      case '--public': {
        const raw = String(argv[i + 1] ?? '').trim().toLowerCase();
        i += 1;
        if (raw === 'on' || raw === 'true' || raw === '1') {
          opts.mode = 'set-public';
          opts.publicValue = true;
        } else if (raw === 'off' || raw === 'false' || raw === '0') {
          opts.mode = 'set-public';
          opts.publicValue = false;
        } else {
          throw new Error(`Invalid --public value: "${raw || ''}" (expected on or off)`);
        }
        break;
      }
      case '--project':
        opts.project = String(argv[i + 1] ?? '').trim() || opts.project;
        i += 1;
        break;
      case '--origin':
        opts.origin = String(argv[i + 1] ?? '').trim().replace(/\/+$/, '') || opts.origin;
        i += 1;
        break;
      case '--no-deploy':
        opts.deploy = false;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        console.warn(`Ignoring unknown argument: ${arg}`);
    }
  }
  return opts;
}

/**
 * Cloudflare Pages PATCH merges `deployment_configs.production.env_vars` by key:
 * unspecified keys remain untouched, so passing ONLY the updated variable(s) preserves
 * every existing secret_text binding and D1/KV configuration.
 */
export function buildEnvPatchPayload(updates = {}) {
  const cleanUpdates = {};
  for (const [k, v] of Object.entries(updates)) {
    if (!v || typeof v !== 'object') continue;
    cleanUpdates[k] = {
      type: v.type === 'secret_text' ? 'secret_text' : 'plain_text',
      value: String(v.value ?? ''),
    };
  }
  return {
    deployment_configs: {
      production: {
        env_vars: cleanUpdates,
      },
    },
  };
}

async function resolveAccountId({ apiToken, accountId = '', fetchImpl = fetch }) {
  const clean = String(accountId ?? '').trim();
  if (clean) return clean;
  const res = await fetchImpl('https://api.cloudflare.com/client/v4/accounts?per_page=10', {
    headers: { authorization: `Bearer ${apiToken}` },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.success || !Array.isArray(data.result) || data.result.length === 0) {
    throw new Error('Unable to resolve CLOUDFLARE_ACCOUNT_ID from CLOUDFLARE_API_TOKEN');
  }
  return String(data.result[0].id ?? '').trim();
}

async function fetchProjectConfig({ apiToken, accountId, project, fetchImpl = fetch }) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(project)}`;
  const res = await fetchImpl(url, { headers: { authorization: `Bearer ${apiToken}` } });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.success) {
    const msg = data?.errors?.map((e) => e?.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
    throw new Error(`Cloudflare Pages GET failed: ${msg}`);
  }
  return data.result;
}

async function patchProductionEnv({ apiToken, accountId, project, updates, fetchImpl = fetch }) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(project)}`;
  const res = await fetchImpl(url, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${apiToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildEnvPatchPayload(updates)),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.success) {
    const msg = data?.errors?.map((e) => e?.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
    throw new Error(`Cloudflare Pages PATCH failed: ${msg}`);
  }
  return data.result;
}

async function retryLatestProductionDeployment({ apiToken, accountId, project, fetchImpl = fetch }) {
  const listUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(project)}/deployments?env=production&per_page=1`;
  const listRes = await fetchImpl(listUrl, { headers: { authorization: `Bearer ${apiToken}` } });
  const listData = await listRes.json().catch(() => null);
  const latest = Array.isArray(listData?.result) ? listData.result[0] : null;
  if (!latest?.id) {
    return null;
  }
  const retryUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(project)}/deployments/${encodeURIComponent(latest.id)}/retry`;
  const retryRes = await fetchImpl(retryUrl, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiToken}` },
  });
  const retryData = await retryRes.json().catch(() => null);
  if (!retryRes.ok || !retryData?.success) {
    const msg = retryData?.errors?.map((e) => e?.message).filter(Boolean).join('; ') || `HTTP ${retryRes.status}`;
    throw new Error(`Cloudflare Pages retry deployment failed: ${msg}`);
  }
  return retryData.result;
}

async function probeLiveEndpoint(origin, fetchImpl = fetch) {
  const endpoint = `${origin}/api/usage/public`;
  console.log(`\nLive endpoint probe: ${endpoint}`);
  try {
    const res = await fetchImpl(endpoint, { headers: { accept: 'application/json' } });
    const data = await res.json().catch(() => null);
    console.log(`  HTTP ${res.status}`);
    if (data && typeof data === 'object') {
      console.log(`  Mode: ${data.mode ?? 'unknown'} | public: ${Boolean(data.public)} | founderAuthConfigured: ${Boolean(data.founderAuthConfigured)}`);
    }
  } catch (err) {
    console.log(`  Probe failed: ${err?.message || err}`);
  }
}

async function main() {
  let opts;
  try {
    opts = parsePublicConfigArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
    return;
  }
  if (opts.help) {
    console.log(usageText());
    return;
  }

  const apiToken = String(process.env.CLOUDFLARE_API_TOKEN ?? '').trim();
  if (!apiToken) {
    if (opts.mode === 'status') {
      console.log('Cloudflare Pages API check skipped (CLOUDFLARE_API_TOKEN is not set in this shell).');
      await probeLiveEndpoint(opts.origin);
      console.log('\nTo update remotely via CLI, set CLOUDFLARE_API_TOKEN, or change PUBLIC_USAGE_STATS_ENABLED / USAGE_STATS_READ_TOKEN in Cloudflare Dashboard -> Pages -> pharmasoins-git -> Settings -> Environment Variables.');
      return;
    }
    console.error('Missing CLOUDFLARE_API_TOKEN.');
    console.error('Set CLOUDFLARE_API_TOKEN in your shell, or update PUBLIC_USAGE_STATS_ENABLED / USAGE_STATS_READ_TOKEN in Cloudflare Dashboard -> Pages -> pharmasoins-git -> Settings -> Environment Variables.');
    process.exitCode = 1;
    return;
  }

  const accountId = await resolveAccountId({
    apiToken,
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  });

  if (opts.mode === 'status') {
    const project = await fetchProjectConfig({ apiToken, accountId, project: opts.project });
    const envVars = project?.deployment_configs?.production?.env_vars ?? {};
    const pubVar = envVars.PUBLIC_USAGE_STATS_ENABLED?.value ?? '(unset -> false)';
    const hasFounderToken = Boolean(envVars.USAGE_STATS_READ_TOKEN);
    console.log(`Pages project: ${opts.project}`);
    console.log(`  PUBLIC_USAGE_STATS_ENABLED: ${pubVar}`);
    console.log(`  USAGE_STATS_READ_TOKEN:     ${hasFounderToken ? 'configured (secret_text)' : 'not configured'}`);
    await probeLiveEndpoint(opts.origin);
    return;
  }

  if (opts.mode === 'set-public') {
    const targetValue = opts.publicValue ? 'true' : 'false';
    await patchProductionEnv({
      apiToken,
      accountId,
      project: opts.project,
      updates: {
        PUBLIC_USAGE_STATS_ENABLED: { type: 'plain_text', value: targetValue },
      },
    });
    console.log(`Updated ${opts.project} production env: PUBLIC_USAGE_STATS_ENABLED=${targetValue}`);
    if (opts.deploy) {
      const deployment = await retryLatestProductionDeployment({ apiToken, accountId, project: opts.project });
      console.log(deployment?.id
        ? `Triggered production redeploy (${deployment.id}) so the change takes effect live.`
        : 'No existing production deployment found to retry; push or trigger a Pages deploy for changes to go live.');
    } else {
      console.log('Skipped redeploy (--no-deploy); next production deploy will pick up the setting.');
    }
    return;
  }

  if (opts.mode === 'init-founder-token') {
    const generatedToken = crypto.randomBytes(32).toString('base64url');
    await patchProductionEnv({
      apiToken,
      accountId,
      project: opts.project,
      updates: {
        USAGE_STATS_READ_TOKEN: { type: 'secret_text', value: generatedToken },
      },
    });
    console.log(`Configured USAGE_STATS_READ_TOKEN (secret_text) on ${opts.project} production.`);
    if (opts.deploy) {
      const deployment = await retryLatestProductionDeployment({ apiToken, accountId, project: opts.project });
      console.log(deployment?.id
        ? `Triggered production redeploy (${deployment.id}).`
        : 'No existing production deployment found to retry; trigger a Pages deploy.');
    }
    console.log('\nSave this founder read token in your password manager (it will not be shown again):');
    console.log(`  ${generatedToken}`);
    console.log(`\nThen sign in at ${opts.origin}/statistiques once the deployment completes.`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((err) => {
    console.error(err?.message || err);
    process.exitCode = 1;
  });
}
