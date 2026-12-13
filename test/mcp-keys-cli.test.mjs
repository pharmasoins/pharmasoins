import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatCsv, parseCsv, runCli } from '../scripts/mcp-keys.mjs';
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

    const tok = JSON.parse((await execCli(['token', 'internal-agent', '--role', 'reader', '--rpm', '120', '--tag', 'cohort1', '--json'], { storePath, submissionsPath })).stdout);
    assert.ok(tok.token.startsWith('phs_tok_'));
    assert.equal(tok.grant.rateLimitPerMin, 120);

    // Status & list
    const status = JSON.parse((await execCli(['status', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(status.grantsByStatus.active, 1);
    assert.equal(status.invitesByStatus.active, 1);

    // Live role change & update
    const roleUp = JSON.parse((await execCli(['set-role', 'internal-agent', 'contributor', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(roleUp.record.role, 'contributor');

    const upd = JSON.parse((await execCli(['update', tok.grant.id, '--add-tag', 'vip', '--rpm', '240', '--json'], { storePath, submissionsPath })).stdout);
    assert.equal(upd.record.rateLimitPerMin, 240);
    assert.ok(upd.record.tags.includes('vip'));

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
