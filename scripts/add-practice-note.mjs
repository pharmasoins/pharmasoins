#!/usr/bin/env node
/**
 * Human-in-the-loop intake CLI for Pharmasoins `practice-notes` DKG sub-graph.
 * Accepts one or more de-identified bilingual note objects (--file <path> or --stdin),
 * upserts them into a practice-notes pack, validates strictly before writing
 * (failing closed on PHI, social URLs, chat headers, or schema errors), and optionally
 * compiles & publishes the sub-graph KA to DKG via SSH.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPracticeNoteTemplate, validatePracticeNotesPack } from '../clinical/shared/practice-notes.mjs';
import { compileAll, pushCompiledAssetsOverSsh } from './compile-protocols-to-dkg.mjs';
import { pharmasoinsGraphId } from './dkg.mjs';
import { syncPracticeNotesData } from './sync-practice-notes-data.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_PACK_PATH = path.join(ROOT, 'protocols', 'practice-notes', 'quebec-billing-and-pl67-field-notes.json');

/**
 * Upsert one or more notes into a practice-notes pack, validating strictly before writing.
 */
export function upsertPracticeNotes({
  packPath = DEFAULT_PACK_PATH,
  incomingNotes = [],
  today = new Date().toISOString().slice(0, 10),
  dryRun = false,
} = {}) {
  const list = Array.isArray(incomingNotes) ? incomingNotes : [incomingNotes];
  if (!list.length) {
    throw new Error('Provide at least one practice note object');
  }
  const resolvedPack = path.resolve(packPath);
  if (!fs.existsSync(resolvedPack)) {
    throw new Error(`Practice notes pack not found: ${resolvedPack}`);
  }
  const existing = JSON.parse(fs.readFileSync(resolvedPack, 'utf8'));
  const nextPack = JSON.parse(JSON.stringify(existing));
  nextPack.notes = Array.isArray(nextPack.notes) ? [...nextPack.notes] : [];

  const updatedIds = [];
  const addedIds = [];
  for (const note of list) {
    if (!note || typeof note !== 'object' || Array.isArray(note)) {
      throw new Error('Each incoming practice note must be a JSON object');
    }
    const idx = nextPack.notes.findIndex((item) => item?.id === note.id);
    if (idx >= 0) {
      nextPack.notes[idx] = note;
      updatedIds.push(note.id);
    } else {
      nextPack.notes.push(note);
      addedIds.push(note.id);
    }
  }

  nextPack.effectiveDate = today;
  if (nextPack.provenance && typeof nextPack.provenance === 'object') {
    nextPack.provenance.lastReviewedAt = today;
  }

  const check = validatePracticeNotesPack(nextPack);
  if (!check.ok) {
    throw new Error(`Validation failed (file unchanged): ${check.errors.join('; ')}`);
  }

  if (!dryRun) {
    fs.writeFileSync(resolvedPack, `${JSON.stringify(nextPack, null, 2)}\n`, 'utf8');
    const packsDir = path.join(ROOT, 'protocols', 'practice-notes');
    const rel = path.relative(packsDir, resolvedPack);
    const insideRepoPacks = Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
    if (insideRepoPacks) syncPracticeNotesData({ root: ROOT });
  }

  return {
    ok: true,
    dryRun,
    packPath: resolvedPack,
    packId: nextPack.id,
    totalNotes: nextPack.notes.length,
    addedIds,
    updatedIds,
  };
}

function parseCliArgs(argv) {
  const opts = {
    packPath: DEFAULT_PACK_PATH,
    filePath: null,
    useStdin: false,
    dryRun: false,
    compile: false,
    pushSsh: null,
    graphId: null,
    forceUpdate: false,
    template: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--pack' && argv[i + 1]) opts.packPath = argv[++i];
    else if (arg === '--file' && argv[i + 1]) opts.filePath = argv[++i];
    else if (arg === '--stdin') opts.useStdin = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--compile') opts.compile = true;
    else if (arg === '--push-ssh' && argv[i + 1]) opts.pushSsh = argv[++i];
    else if (arg === '--graph' && argv[i + 1]) opts.graphId = argv[++i];
    else if (arg === '--force-update') opts.forceUpdate = true;
    else if (arg === '--template') opts.template = true;
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.template) {
    console.log(JSON.stringify(createPracticeNoteTemplate(), null, 2));
    process.exit(0);
  }
  if (!opts.filePath && !opts.useStdin) {
    console.error('Usage: node scripts/add-practice-note.mjs --file <note.json> | --stdin [--pack <pack.json>] [--dry-run] [--compile] [--push-ssh <host> [--graph <cgId>]] | --template');
    process.exit(1);
  }
  const rawInput = opts.useStdin
    ? fs.readFileSync(0, 'utf8')
    : fs.readFileSync(path.resolve(opts.filePath), 'utf8');
  const parsed = JSON.parse(rawInput);
  const incomingNotes = Array.isArray(parsed)
    ? parsed
    : (Array.isArray(parsed?.notes) ? parsed.notes : [parsed]);

  const result = upsertPracticeNotes({
    packPath: opts.packPath,
    incomingNotes,
    dryRun: opts.dryRun,
  });

  let compileSummary = null;
  let pushResults = null;
  if (!opts.dryRun && (opts.compile || opts.pushSsh)) {
    const compiled = compileAll({
      onlyPracticeNotes: true,
      onlyIds: [result.packId],
    });
    compileSummary = {
      assetCount: compiled.assetCount,
      totalTriples: compiled.totalTriples,
      assets: compiled.assets.map(({ kaName, protocolId, subGraphName, tripleCount }) => ({
        kaName,
        protocolId,
        subGraphName,
        tripleCount,
      })),
    };
    if (opts.pushSsh) {
      const targetGraph = opts.graphId || pharmasoinsGraphId();
      pushResults = pushCompiledAssetsOverSsh(compiled.assets, {
        host: opts.pushSsh,
        graphId: targetGraph,
        forceUpdate: opts.forceUpdate,
      });
    }
  }

  console.log(JSON.stringify({
    ...result,
    compileSummary,
    pushResults,
  }, null, 2));
}
