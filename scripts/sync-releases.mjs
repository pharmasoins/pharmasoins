// Validates bilingual FR + EN release notes in `docs/releases/` and optionally syncs
// existing GitHub Releases in place via `gh release edit` (never creates new releases).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASES_DIR = path.join(ROOT, 'docs', 'releases');
const FILE_RE = /^(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.md$/;

export function tagFromFilename(filename) {
  const match = FILE_RE.exec(filename);
  if (!match) return null;
  const dotted = match[1].replace(/-/g, '.');
  return match[2] ? `v${dotted}.${match[2]}` : `v${dotted}`;
}

function extractSectionBody(markdown, headingRegex) {
  const match = headingRegex.exec(markdown);
  if (!match) return '';
  const start = match.index + match[0].length;
  const rest = markdown.slice(start);
  const nextH2 = rest.search(/\r?\n##\s+/);
  const nextDetails = rest.search(/\r?\n<details>/i);
  const cuts = [nextH2, nextDetails].filter((idx) => idx >= 0);
  const end = cuts.length ? Math.min(...cuts) : rest.length;
  return rest.slice(0, end).trim();
}

export function validateReleaseMarkdown(filename, content) {
  const errors = [];
  if (filename === 'TEMPLATE.md') {
    if (!/^## Français$/m.test(content)) errors.push('TEMPLATE.md missing "## Français" heading');
    if (!/^## English$/m.test(content)) errors.push('TEMPLATE.md missing "## English" heading');
    return errors;
  }

  const fileMatch = FILE_RE.exec(filename);
  if (!fileMatch) {
    errors.push(`Unexpected release filename format: ${filename}`);
    return errors;
  }
  const expectedDate = fileMatch[1];
  const firstLine = content.split(/\r?\n/, 1)[0] || '';
  if (!firstLine.startsWith('# ')) {
    errors.push(`${filename}: line 1 must be an H1 heading`);
  } else if (!firstLine.includes(expectedDate)) {
    errors.push(`${filename}: heading "${firstLine}" must reference ${expectedDate}`);
  }

  if (!/^## Français$/m.test(content)) {
    errors.push(`${filename}: missing "## Français" section`);
  } else {
    const frBody = extractSectionBody(content, /^## Français$/m);
    if (frBody.length < 40) {
      errors.push(`${filename}: "## Français" section content is too short`);
    }
  }

  if (!/^## English$/m.test(content)) {
    errors.push(`${filename}: missing "## English" section`);
  } else {
    const enBody = extractSectionBody(content, /^## English$/m);
    if (enBody.length < 40) {
      errors.push(`${filename}: "## English" section content is too short`);
    }
  }

  return errors;
}

export function checkAllReleases(dir = RELEASES_DIR) {
  const entries = fs.readdirSync(dir).sort();
  const issues = [];
  const files = [];

  const templatePath = path.join(dir, 'TEMPLATE.md');
  if (fs.existsSync(templatePath)) {
    issues.push(...validateReleaseMarkdown('TEMPLATE.md', fs.readFileSync(templatePath, 'utf8')));
  } else {
    issues.push('Missing docs/releases/TEMPLATE.md');
  }

  for (const name of entries) {
    if (!FILE_RE.test(name)) continue;
    const fullPath = path.join(dir, name);
    const content = fs.readFileSync(fullPath, 'utf8');
    issues.push(...validateReleaseMarkdown(name, content));
    files.push({ name, fullPath, tag: tagFromFilename(name) });
  }

  return { ok: issues.length === 0, issues, files };
}

function fetchExistingTags() {
  const raw = execFileSync('gh', ['release', 'list', '--limit', '100', '--json', 'tagName'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const list = JSON.parse(raw);
  return new Set(list.map((entry) => entry.tagName));
}

function main() {
  const args = new Set(process.argv.slice(2));
  const checkOnly = args.has('--check-only');
  const dryRun = args.has('--dry-run');

  const report = checkAllReleases();
  if (!report.ok) {
    for (const issue of report.issues) console.error(`ERROR: ${issue}`);
    process.exit(1);
  }

  console.log(`sync-releases: ${report.files.length} bilingual release files validated OK.`);
  if (checkOnly) return;

  const existingTags = fetchExistingTags();
  let updated = 0;
  let skipped = 0;

  for (const entry of report.files) {
    if (!existingTags.has(entry.tag)) {
      console.log(`SKIP ${entry.tag} (${entry.name}) — release not yet created on GitHub`);
      skipped += 1;
      continue;
    }
    if (dryRun) {
      console.log(`DRY-RUN gh release edit ${entry.tag} --notes-file ${path.relative(ROOT, entry.fullPath)}`);
      updated += 1;
      continue;
    }
    execFileSync('gh', ['release', 'edit', entry.tag, '--notes-file', entry.fullPath], {
      cwd: ROOT,
      stdio: 'inherit',
    });
    console.log(`UPDATED ${entry.tag} from ${entry.name}`);
    updated += 1;
  }

  console.log(`sync-releases: ${updated} ${dryRun ? 'would update' : 'updated'}, ${skipped} skipped.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
