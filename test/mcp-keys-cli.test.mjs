import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAuthStore } from '../mcp-auth-store.mjs';
import { buildNumberedIndex, formatCsv, parseCsv, resolveMenuSelection, resolveMultiMenuSelection, resolveRemoteDir, runCli } from '../scripts/mcp-keys.mjs';
import { createSubmissionsStore } from '../mcp-submissions.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pharmasoins-mcp-cli-'));
}

async function execCli(args, { storePath, submissionsPath, stdinText = null } = {}) {
  const out = [];
  const err = [];
  const code = await runCli([
    '--store', storePath,
    '--submissions', submissionsPath,
    '--no-color',
    ...args,
  ], {
    stdinText,
    isTTY: false,
    stdout: (m) => out.push(m),
    stderr: (m) => err.push(m),
  });
  return { code, stdout: out.join('\n'), stderr: err.join('\n') };
}

test('CSV helpers parse and quote cleanly and single/batch CLI operations manage grants end-to-end', async () => {
  const parsed = parseCsv('label,role,tags,notes\n"Dr. Tremblay, Jr.",contributor,"wave1;pilot","Said ""bonjour"""\n');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].label, 'Dr. Tremblay, Jr.');
  assert.equal(parsed[0].notes, 'Said "bonjour"');
  const dumped = formatCsv(['label', 'notes'], parsed);
  assert.match(dumped, /"Dr\. Tremblay, Jr\."/);

  const dir = makeTempDir();
  const storePath = path.join(dir, 'auth.json');
  const submissionsPath = path.join(dir, 'submissions.json');

  try {
    // Create invite & direct personal token
    const inv = JSON.parse((await execCli(['invite', 'alice-pharmacist', '--role', 'reader', '--expires', '7d', '--tag', 'cohort1', '--json'], { storePath, submissionsPath })).stdout);
    assert.ok(inv.code.startsWith('PHS-INV-'));
    assert.equal(inv.invite.role, 'reader');

    // Rename invite via `rename` and `update --label`
    const renamedInv = JSON.parse((await execCli(['rename', inv.invite.id, 'dr-alice-renamed', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(renamedInv.kind, 'invite');
    assert.equal(renamedInv.record.label, 'dr-alice-renamed');
    const updatedInv = JSON.parse((await execCli(['update', inv.invite.id, '--label', 'dr-alice-final', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(updatedInv.record.label, 'dr-alice-final');
    const inspectedInv = JSON.parse((await execCli(['inspect', inv.invite.id, '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(inspectedInv.record.label, 'dr-alice-final');

    const tok = JSON.parse((await execCli(['token', 'internal-agent', '--role', 'reader', '--rpm', '120', '--tag', 'cohort1', '--json'], { storePath, submissionsPath })).stdout);
    assert.ok(tok.token.startsWith('phs_tok_'));
    assert.equal(tok.grant.rateLimitPerMin, 120);

    // Status & list
    const status = JSON.parse((await execCli(['status', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(status.grantsByStatus.active, 1);
    assert.equal(status.invitesByStatus.active, 1);

    // Non-JSON list renders continuous # column across grants and invites
    const listTable = await execCli(['list'], { storePath, submissionsPath });
    assert.equal(listTable.code, 0);
    assert.match(listTable.stdout, /^#\s+ID\s+LABEL/m);
    assert.match(listTable.stdout, new RegExp(`^1\\s+${tok.grant.id}\\s+internal-agent`, 'm'));
    assert.match(listTable.stdout, new RegExp(`^2\\s+${inv.invite.id}\\s+dr-alice-final`, 'm'));

    // Live role change & update
    const roleUp = JSON.parse((await execCli(['set-role', 'internal-agent', 'contributor', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(roleUp.record.role, 'contributor');

    const upd = JSON.parse((await execCli(['update', tok.grant.id, '--add-tag', 'vip', '--rpm', '240', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(upd.record.rateLimitPerMin, 240);
    assert.ok(upd.record.tags.includes('vip'));

    const adminUp = JSON.parse((await execCli(['set-role', tok.grant.id, 'admin', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(adminUp.record.role, 'admin');
    const adminStatus = JSON.parse((await execCli(['status', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(adminStatus.grantsByRole.admin, 1);
    assert.equal((await execCli(['set-role', tok.grant.id, 'contributor', '--json'], { storePath, submissionsPath })).code, 0);

    // Pause / resume / rotate
    assert.equal((await execCli(['pause', tok.grant.id, '--json'], { storePath, submissionsPath })).code, 0);
    assert.equal((await execCli(['resume', tok.grant.id, '--json'], { storePath, submissionsPath })).code, 0);
    const rotated = JSON.parse((await execCli(['rotate', tok.grant.id, '--json'], { storePath, submissionsPath })).stdout);
    assert.ok(rotated.token.startsWith('phs_tok_'));
    assert.notEqual(rotated.token, tok.token);
    assert.equal(rotated.revokedCount, 1);

    // Batch invite + CSV export
    const csvOut = path.join(dir, 'batch-invites.csv');
    const batchInv = JSON.parse((await execCli([
      'batch', 'invite', '--count', '3', '--prefix', 'pilot', '--role', 'reader', '--tag', 'wave2', '--out', csvOut, '--json',
    ], { storePath, submissionsPath })).stdout);
    assert.equal(batchInv.count, 3);
    assert.equal(fs.existsSync(csvOut), true);
    const exportedRows = parseCsv(fs.readFileSync(csvOut, 'utf8'));
    assert.equal(exportedRows.length, 3);
    assert.match(exportedRows[0].secret, /^PHS-INV-/);

    // Single unused invite rotate + batch rotate --tag wave2 --out
    const invRotated = JSON.parse((await execCli(['rotate', inv.invite.id, '--expires', '14d', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(invRotated.kind, 'invite');
    assert.match(invRotated.code, /^PHS-INV-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.notEqual(invRotated.code, inv.code);
    assert.equal(invRotated.invite.codePrefix, `${invRotated.code.slice(0, 12)}…`);

    const rotatedCsvOut = path.join(dir, 'rotated-invites.csv');
    const batchRotated = JSON.parse((await execCli([
      'batch', 'rotate', '--tag', 'wave2', '--out', rotatedCsvOut, '--json',
    ], { storePath, submissionsPath })).stdout);
    assert.equal(batchRotated.count, 3);
    assert.equal(fs.existsSync(rotatedCsvOut), true);
    const rotatedRows = parseCsv(fs.readFileSync(rotatedCsvOut, 'utf8'));
    assert.equal(rotatedRows.length, 3);
    assert.match(rotatedRows[0].secret, /^PHS-INV-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.notEqual(rotatedRows[0].secret, exportedRows[0].secret);

    // Batch import from CSV (dry-run then live tokens)
    const importCsv = [
      'label,role,expiresIn,rpm,tags',
      'pharm-1,reader,30d,90,import-group',
      'pharm-2,contributor,60d,120,import-group',
    ].join('\n');
    const dryImp = JSON.parse((await execCli(['batch', 'import', '--stdin', '--format', 'csv', '--kind', 'token', '--dry-run', '--json'], {
      storePath, submissionsPath, stdinText: importCsv,
    })).stdout);
    assert.equal(dryImp.dryRun, true);
    assert.equal(dryImp.count, 2);

    const liveImp = JSON.parse((await execCli(['batch', 'import', '--stdin', '--format', 'csv', '--kind', 'token', '--json'], {
      storePath, submissionsPath, stdinText: importCsv,
    })).stdout);
    assert.equal(liveImp.dryRun, false);
    assert.equal(liveImp.count, 2);
    assert.ok(liveImp.items[0].token.startsWith('phs_tok_'));

    // Non-JSON table output of `batch import --kind token` prints full 51-char phs_tok_... without truncation
    const tableCsv = 'label,role,tags\npharm-table,reader,table-group\n';
    const tableRes = await execCli(['batch', 'import', '--stdin', '--format', 'csv', '--kind', 'token'], {
      storePath, submissionsPath, stdinText: tableCsv,
    });
    assert.equal(tableRes.code, 0);
    assert.doesNotMatch(tableRes.stdout, /phs_tok_[A-Za-z0-9_-]*…/);
    assert.match(tableRes.stdout, /phs_tok_[A-Za-z0-9_-]{43}/);

    // Batch set-role & batch pause/resume/revoke by tag
    const batchRole = JSON.parse((await execCli(['batch', 'set-role', '--tag', 'import-group', '--role', 'contributor', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(batchRole.count, 2);

    const batchRevoke = JSON.parse((await execCli(['batch', 'revoke', '--tag', 'import-group', '--reason', 'pilot ended', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(batchRevoke.count, 2);

    // Batch prune revoked records
    const pruned = JSON.parse((await execCli(['batch', 'prune', '--revoked', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(pruned.grantsRemoved, 2);

    // Curator queue CLI approve --add-to-pack against an isolated copy of practice-notes pack
    const tempPack = path.join(dir, 'practice-notes-pack.json');
    fs.copyFileSync(path.resolve('protocols/practice-notes/quebec-billing-and-pl67-field-notes.json'), tempPack);

    const subStore = createSubmissionsStore({ storePath: submissionsPath });
    const draft = subStore.submitDraft({
      grantId: tok.grant.id,
      grantLabel: 'internal-agent',
      kind: 'practice-note',
      payload: {
        id: 'cli-curator-approved-note',
        topic: 'documentation',
        title: { fr: 'Note test validée par curateur', en: 'Curator-approved test note' },
        scenario: { fr: 'Scénario clinique dépersonnalisé pour test CLI.', en: 'De-identified clinical scenario for CLI test.' },
        practicalTakeaway: { fr: 'Validation complète requise au dossier avant soumission RAMQ.', en: 'Full chart documentation required prior to RAMQ claim.' },
        officialCrossCheck: { fr: 'Conforme aux exigences de tenue de dossier OPQ/RAMQ.', en: 'Aligned with OPQ/RAMQ recordkeeping standards.' },
        consent: true,
        noPatientData: true,
      },
    });

    const qList = JSON.parse((await execCli(['queue', 'list', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(qList.total, 1);

    const qApprove = JSON.parse((await execCli([
      'queue', 'approve', draft.id, '--reviewer', 'owner-cli', '--note', 'Approved for pack', '--add-to-pack', '--pack', tempPack, '--json',
    ], { storePath, submissionsPath })).stdout);
    assert.equal(qApprove.status, 'approved');
    const updatedPack = JSON.parse(fs.readFileSync(tempPack, 'utf8'));
    assert.ok(updatedPack.notes.some((n) => n.id === 'cli-curator-approved-note'));

    // Audit & config
    const audit = JSON.parse((await execCli(['audit', '--limit', '10', '--json'], { storePath, submissionsPath })).stdout);
    assert.ok(audit.length > 0);
    const cfg = JSON.parse((await execCli(['config', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(cfg.mcpUrl, 'https://pharmasoins.ca/mcp');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI `show` reveals active multi-use invites, works after batch invite/rotate, and refuses exhausted/legacy codes', async () => {
  const dir = makeTempDir();
  const storePath = path.join(dir, 'auth.json');
  const submissionsPath = path.join(dir, 'submissions.json');

  try {
    // Mint a 3-use invite
    const minted = JSON.parse((await execCli([
      'invite', 'clinic-multi', '--role', 'reader', '--max-uses', '3', '--expires', '7d', '--tag', 'team', '--json',
    ], { storePath, submissionsPath })).stdout);
    assert.equal(minted.invite.remainingUses, 3);
    assert.equal(minted.invite.canReveal, true);
    assert.equal('codeSealed' in minted.invite, false);

    // list --json and inspect --json never leak codeSealed
    const listed = JSON.parse((await execCli(['list', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(listed.invites[0].remainingUses, 3);
    assert.equal(listed.invites[0].canReveal, true);
    assert.equal('codeSealed' in listed.invites[0], false);

    const inspectedJson = JSON.parse((await execCli(['inspect', minted.invite.id, '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(inspectedJson.record.remainingUses, 3);
    assert.equal('codeSealed' in inspectedJson.record, false);

    const inspectedText = await execCli(['inspect', minted.invite.id], { storePath, submissionsPath });
    assert.equal(inspectedText.code, 0);
    assert.match(inspectedText.stdout, /Uses:\s+0\/3 \(3 left\)/);
    assert.match(inspectedText.stdout, new RegExp(`Run "show ${minted.invite.id}"`));

    // `show <id>` JSON + human-readable (full code without truncation)
    const showJson = JSON.parse((await execCli(['show', minted.invite.id, '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(showJson.code, minted.code);
    assert.equal(showJson.remainingUses, 3);

    const showText = await execCli(['show', minted.invite.id], { storePath, submissionsPath });
    assert.equal(showText.code, 0);
    assert.match(showText.stdout, new RegExp(minted.code));
    assert.match(showText.stdout, /0\/3 \(3 left\)/);

    // Redeem once via auth store (1/3 used -> 2 left)
    const store = createAuthStore({ storePath });
    assert.equal(store.redeemInvite({ code: minted.code, mode: 'personal' }).ok, true);

    const showAfterOne = JSON.parse((await execCli(['show', minted.invite.id, '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(showAfterOne.code, minted.code);
    assert.equal(showAfterOne.invite.uses, 1);
    assert.equal(showAfterOne.remainingUses, 2);

    // Batch invite & batch rotate remain showable
    const batchInv = JSON.parse((await execCli([
      'batch', 'invite', '--count', '2', '--prefix', 'group', '--role', 'reader', '--tag', 'wave-show', '--json',
    ], { storePath, submissionsPath })).stdout);
    assert.equal(batchInv.count, 2);
    assert.equal((await execCli(['show', batchInv.items[0].invite.id, '--json'], { storePath, submissionsPath })).code, 0);

    const batchRot = JSON.parse((await execCli([
      'batch', 'rotate', '--tag', 'wave-show', '--json',
    ], { storePath, submissionsPath })).stdout);
    assert.equal(batchRot.count, 2);
    const showRotated = JSON.parse((await execCli(['show', batchRot.items[1].invite.id, '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(showRotated.code, batchRot.items[1].code);

    // Simulate one legacy hash-only invite alongside active sealed invites
    const legacy = JSON.parse((await execCli([
      'invite', 'legacy-one', '--role', 'reader', '--max-uses', '2', '--json',
    ], { storePath, submissionsPath })).stdout);
    const disk = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    delete disk.invites.find((i) => i.id === legacy.invite.id).codeSealed;
    fs.writeFileSync(storePath, `${JSON.stringify(disk, null, 2)}\n`, 'utf8');

    const showAllJson = JSON.parse((await execCli(['show', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(showAllJson.count, 4);
    assert.equal(showAllJson.revealedCount, 3);
    const legacyItem = showAllJson.items.find((i) => i.invite.id === legacy.invite.id);
    assert.equal(legacyItem.recoverable, false);
    assert.equal(legacyItem.reason, 'legacy-hash-only');

    const showAllTable = await execCli(['show'], { storePath, submissionsPath });
    assert.equal(showAllTable.code, 0);
    assert.match(showAllTable.stdout, new RegExp(minted.code));
    assert.match(showAllTable.stdout, new RegExp(batchRot.items[1].code));
    assert.match(showAllTable.stdout, new RegExp(`legacy hash-only — run: rotate ${legacy.invite.id}`));

    // Exhaust minted 3-use invite -> `show <id>` fails cleanly with non-zero exit
    assert.equal(store.redeemInvite({ code: minted.code, mode: 'personal' }).ok, true);
    assert.equal(store.redeemInvite({ code: minted.code, mode: 'personal' }).ok, true);
    const exhaustedRes = await execCli(['show', minted.invite.id], { storePath, submissionsPath });
    assert.equal(exhaustedRes.code, 1);
    assert.match(exhaustedRes.stderr, /no uses left \(3\/3\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('numbered menu helpers index grants and invites continuously and resolve single/multi selections', () => {
  const indexed = buildNumberedIndex({
    grants: [
      { id: 'grt_1111aaaa', label: 'my-workstation' },
      { id: 'grt_2222bbbb', label: 'agent-reader' },
    ],
    invites: [
      { id: 'inv_3333cccc', label: 'pilot-1' },
      { id: 'inv_4444dddd', label: 'pilot-2' },
    ],
  });
  assert.equal(indexed.entries.length, 4);
  assert.deepEqual(indexed.grants.map((g) => g.index), [1, 2]);
  assert.deepEqual(indexed.invites.map((i) => i.index), [3, 4]);

  assert.equal(resolveMenuSelection('', indexed.entries), null);
  assert.equal(resolveMenuSelection('   ', indexed.entries), null);
  assert.deepEqual(resolveMenuSelection('3', indexed.entries), {
    index: 3,
    kind: 'invite',
    id: 'inv_3333cccc',
    label: 'pilot-1',
  });
  assert.deepEqual(resolveMenuSelection('#3', indexed.entries), {
    index: 3,
    kind: 'invite',
    id: 'inv_3333cccc',
    label: 'pilot-1',
  });
  assert.deepEqual(resolveMenuSelection('grt_2222bbbb', indexed.entries), {
    index: 2,
    kind: 'grant',
    id: 'grt_2222bbbb',
    label: 'agent-reader',
  });
  assert.deepEqual(resolveMenuSelection('MY-WORKSTATION', indexed.entries), {
    index: 1,
    kind: 'grant',
    id: 'grt_1111aaaa',
    label: 'my-workstation',
  });
  assert.throws(() => resolveMenuSelection('5', indexed.entries), /1\.\.4/);
  assert.throws(() => resolveMenuSelection('#0', indexed.entries), /1\.\.4/);

  assert.deepEqual(resolveMultiMenuSelection('1,3', indexed.entries), ['grt_1111aaaa', 'inv_3333cccc']);
  assert.deepEqual(resolveMultiMenuSelection('2-4', indexed.entries), ['grt_2222bbbb', 'inv_3333cccc', 'inv_4444dddd']);
  assert.deepEqual(resolveMultiMenuSelection('#1,inv_3333cccc,1', indexed.entries), ['grt_1111aaaa', 'inv_3333cccc']);
  assert.throws(() => resolveMultiMenuSelection('4-2', indexed.entries), /Invalid range/);
  assert.throws(() => resolveMultiMenuSelection('1-9', indexed.entries), /Invalid range/);
});

test('resolveRemoteDir defaults to oracle path, preserves miniclaw legacy path, and respects overrides', () => {
  assert.equal(resolveRemoteDir('oracle', {}, {}), '/root/pharmasoins-cg');
  assert.equal(resolveRemoteDir('miniclaw', {}, {}), '/root/aipharmagent-cg');
  assert.equal(resolveRemoteDir('MINICLAW', {}, {}), '/root/aipharmagent-cg');
  assert.equal(resolveRemoteDir(null, {}, {}), '/root/pharmasoins-cg');
  assert.equal(
    resolveRemoteDir('miniclaw', { 'remote-dir': '/srv/custom-mcp' }, { PHARMASOINS_MCP_REMOTE_DIR: '/env/mcp' }),
    '/srv/custom-mcp',
  );
  assert.equal(
    resolveRemoteDir('oracle', {}, { PHARMASOINS_MCP_REMOTE_DIR: '/env/custom-mcp' }),
    '/env/custom-mcp',
  );
  assert.equal(
    resolveRemoteDir('miniclaw', {}, { PHARMASOINS_MCP_REMOTE_DIR: '/env/custom-mcp' }),
    '/env/custom-mcp',
  );
});
