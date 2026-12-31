#!/usr/bin/env node
/**
 * Deterministically regenerate clinical/shared/practice-notes-data.mjs from
 * protocols/practice-notes/*.json so Worker/Pages/browser bundles can match practice-note
 * intake/documentation hints at zero network cost without node:fs.
 *
 * Usage:
 *   node scripts/sync-practice-notes-data.mjs           # regenerate
 *   node scripts/sync-practice-notes-data.mjs --check   # verify freshness (exit 1 if stale)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePracticeNotesPack } from '../clinical/shared/practice-notes.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const PRACTICE_NOTES_DATA_REL = path.join('clinical', 'shared', 'practice-notes-data.mjs');
export const PRACTICE_NOTES_PACKS_REL = path.join('protocols', 'practice-notes');

function compactNote(note) {
  const out = {
    id: note.id,
    topic: note.topic,
    observedDate: note.observedDate,
    title: note.title,
    conditions: Array.isArray(note.conditions) ? note.conditions : [],
    medications: Array.isArray(note.medications) ? note.medications : [],
    keywords: Array.isArray(note.keywords) ? note.keywords : [],
  };
  if (Array.isArray(note.intakeQuestionsToEnsure) && note.intakeQuestionsToEnsure.length) {
    out.intakeQuestionsToEnsure = note.intakeQuestionsToEnsure;
  }
  if (Array.isArray(note.documentationChecklist) && note.documentationChecklist.length) {
    out.documentationChecklist = note.documentationChecklist;
  }
  return out;
}

/**
 * Build compact practice-note metadata from every committed practice-notes pack.
 */
export function buildPracticeNotesData({ root = ROOT } = {}) {
  const packsDir = path.join(root, PRACTICE_NOTES_PACKS_REL);
  if (!fs.existsSync(packsDir)) return [];
  const files = fs.readdirSync(packsDir)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
    .sort();
  const notes = [];
  for (const file of files) {
    const full = path.join(packsDir, file);
    const pack = JSON.parse(fs.readFileSync(full, 'utf8'));
    const check = validatePracticeNotesPack(pack);
    if (!check.ok) {
      throw new Error(`Invalid practice-notes pack ${file}: ${check.errors.join('; ')}`);
    }
    for (const note of pack.notes ?? []) notes.push(compactNote(note));
  }
  notes.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return notes;
}

/**
 * Render the deterministic pure-ESM static wrapper module content.
 */
export function renderPracticeNotesDataModule(data = []) {
  return [
    '// Auto-generated static JS wrapper around protocols/practice-notes/*.json for Worker/Pages compatibility.',
    '// Regenerate with: node scripts/sync-practice-notes-data.mjs',
    `export const PRACTICE_NOTES_DATA = ${JSON.stringify(data, null, 2)};`,
    '',
  ].join('\n');
}

/**
 * Regenerate (or verify with check=true) clinical/shared/practice-notes-data.mjs.
 */
export function syncPracticeNotesData({ root = ROOT, check = false } = {}) {
  const data = buildPracticeNotesData({ root });
  const expected = renderPracticeNotesDataModule(data);
  const outPath = path.join(root, PRACTICE_NOTES_DATA_REL);
  const actual = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
  const stale = actual !== expected;
  if (!check && stale) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, expected, 'utf8');
  }
  return {
    ok: !check || !stale,
    changed: !check && stale,
    stale,
    outPath,
    noteCount: data.length,
  };
}

/**
 * Convenience freshness check used by scripts/check.mjs.
 */
export function checkPracticeNotesDataFresh({ root = ROOT } = {}) {
  try {
    const res = syncPracticeNotesData({ root, check: true });
    return {
      ok: res.ok,
      errors: res.ok ? [] : [`${PRACTICE_NOTES_DATA_REL} is stale; run node scripts/sync-practice-notes-data.mjs`],
    };
  } catch (err) {
    return { ok: false, errors: [String(err?.message || err)] };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.slice(2).includes('--check');
  const res = syncPracticeNotesData({ check });
  if (check) {
    if (!res.ok) {
      console.error(`sync-practice-notes-data: STALE ${path.relative(ROOT, res.outPath)} (run node scripts/sync-practice-notes-data.mjs)`);
      process.exit(1);
    }
    console.log(`sync-practice-notes-data: ${res.noteCount} notes OK (${PRACTICE_NOTES_DATA_REL.replace(/\\/g, '/')})`);
  } else {
    console.log(`sync-practice-notes-data: ${res.noteCount} notes ${res.changed ? 'written to' : 'unchanged in'} ${PRACTICE_NOTES_DATA_REL.replace(/\\/g, '/')}`);
  }
}
