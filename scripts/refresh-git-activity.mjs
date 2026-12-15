#!/usr/bin/env node
// Generates `cloudflare/worker/git-activity-snapshot.mjs` from real Git commit timestamps.
// Keeps the generated Worker module pure JS with zero `node:*` imports or personal paths.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = path.join(ROOT, 'cloudflare', 'worker', 'git-activity-snapshot.mjs');

const SESSION_GAP_SECONDS = 7200;
const PRE_COMMIT_RAMP_MINUTES = 25;
const MIN_SESSION_MINUTES = 30;

export function computeGitActivityFromTimestamps(timestamps = []) {
  const sorted = (Array.isArray(timestamps) ? timestamps : [])
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n))
    .sort((a, b) => a - b);

  const methodology = {
    sessionGapMinutes: Math.round(SESSION_GAP_SECONDS / 60),
    preCommitRampMinutes: PRE_COMMIT_RAMP_MINUTES,
    minSessionMinutes: MIN_SESSION_MINUTES,
  };

  if (sorted.length === 0) {
    return {
      commits: 0,
      firstCommit: null,
      lastCommit: null,
      activeDays: 0,
      codingSessions: 0,
      estimatedHours: 0,
      methodology,
    };
  }

  let codingSessions = 0;
  let totalMinutes = 0;
  let sessionStart = null;
  let prev = null;
  const days = new Set();

  for (const ts of sorted) {
    days.add(new Date(ts * 1000).toISOString().slice(0, 10));
    if (prev === null || (ts - prev) > SESSION_GAP_SECONDS) {
      if (sessionStart !== null) {
        totalMinutes += Math.max(
          MIN_SESSION_MINUTES,
          Math.round((prev - sessionStart) / 60) + PRE_COMMIT_RAMP_MINUTES,
        );
      }
      sessionStart = ts;
      codingSessions += 1;
    }
    prev = ts;
  }
  if (sessionStart !== null && prev !== null) {
    totalMinutes += Math.max(
      MIN_SESSION_MINUTES,
      Math.round((prev - sessionStart) / 60) + PRE_COMMIT_RAMP_MINUTES,
    );
  }

  return {
    commits: sorted.length,
    firstCommit: new Date(sorted[0] * 1000).toISOString().slice(0, 10),
    lastCommit: new Date(sorted[sorted.length - 1] * 1000).toISOString().slice(0, 10),
    activeDays: days.size,
    codingSessions,
    estimatedHours: Math.round(totalMinutes / 60),
    methodology,
  };
}

export function renderGitActivitySnapshotModule(snapshot) {
  const payload = {
    ...snapshot,
    methodology: Object.freeze({ ...(snapshot?.methodology ?? {}) }),
  };
  return [
    '// Auto-generated from Git commit history via `npm run usage:sync-git`.',
    '// Zero runtime `node:*` imports so Cloudflare Workers/Pages bundles cleanly.',
    `export const GIT_ACTIVITY_SNAPSHOT = Object.freeze(${JSON.stringify(payload, null, 2)});`,
    '',
  ].join('\n');
}

export function syncGitActivitySnapshot({ root = ROOT, outFile = OUT_FILE } = {}) {
  const raw = execFileSync('git', ['log', '--format=%at'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  const timestamps = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => Number(line));
  const snapshot = computeGitActivityFromTimestamps(timestamps);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, renderGitActivitySnapshotModule(snapshot), 'utf8');
  return snapshot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const snapshot = syncGitActivitySnapshot();
  console.log(
    `Updated ${path.relative(ROOT, OUT_FILE)}: ${snapshot.commits} commits, ${snapshot.activeDays} active days, ${snapshot.codingSessions} sessions, ~${snapshot.estimatedHours} h`,
  );
}
