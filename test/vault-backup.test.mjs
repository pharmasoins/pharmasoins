import test from 'node:test';
import assert from 'node:assert/strict';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import * as clinicalMetrics from '../clinical/shared/clinical-metrics.mjs';
import * as vaccDomain from '../clinical/shared/vaccination-domain.mjs';
import { standaloneDefinition } from '../clinical/consultation/handoff-definition.mjs';
import {
  createSharedMemoryStore,
  MemoryVaultAdapter,
  BackupDirectoryAdapter,
  LocalCheckpointStore,
} from '../site/vault-adapters.js';
import { PharmacyVault } from '../site/pharmacy-vault.js';

const FAST_KDF = 310_000;
const MODULES = {
  crypto: vaultCrypto,
  metrics: clinicalMetrics,
  definitions: { fr: standaloneDefinition('fr') },
  vaccDomain,
};

function createMockDirectoryHandle(name = 'AutoBackups') {
  const files = new Map();
  let seq = 0;
  return {
    name,
    kind: 'directory',
    async queryPermission() { return 'granted'; },
    async requestPermission() { return 'granted'; },
    async getFileHandle(fileName, { create = false } = {}) {
      if (!files.has(fileName)) {
        if (!create) {
          const err = new Error('Not found');
          err.name = 'NotFoundError';
          throw err;
        }
        files.set(fileName, { text: '', lastModified: ++seq * 1000 });
      }
      return {
        kind: 'file',
        name: fileName,
        async getFile() {
          const entry = files.get(fileName);
          return {
            size: Buffer.byteLength(entry.text, 'utf8'),
            lastModified: entry.lastModified,
            async text() { return entry.text; },
          };
        },
        async createWritable() {
          let buf = '';
          return {
            async write(chunk) { buf += String(chunk); },
            async close() { files.set(fileName, { text: buf, lastModified: ++seq * 1000 }); },
            async abort() {},
          };
        },
      };
    },
    async *entries() {
      for (const [fname] of files.entries()) {
        const handle = await this.getFileHandle(fname);
        yield [fname, handle];
      }
    },
    async removeEntry(fileName) {
      if (!files.has(fileName)) {
        const err = new Error('Not found');
        err.name = 'NotFoundError';
        throw err;
      }
      files.delete(fileName);
    },
  };
}

test('v2 exportVaultKeyBackup opens with VMK, passphrase, or PS recovery key and rejects wrong secret/tamper', async () => {
  const pass = 'PharmacieTestPass2026!';
  const { meta, vmk, recoveryKey } = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie Backup Test', phone: '5145550100' },
    passphrase: pass,
    iterations: FAST_KDF,
  });
  const plainState = {
    v: 1,
    revision: 4,
    createdAt: Date.now(),
    cases: [{ id: 'case-1', reason: 'Mal de gorge' }],
    followUps: [{ id: 'fu-1', dueOn: '2026-12-10', status: 'pending' }],
  };
  const backup = await vaultCrypto.exportVaultKeyBackup(plainState, meta, vmk);
  assert.equal(backup.format, 'pharmasoins-vault-backup');
  assert.equal(backup.version, 2);
  assert.equal(backup.authMode, 'vault-key');
  assert.equal(backup.counts.cases, 1);
  assert.equal(backup.counts.followUps, 1);

  const byVmk = await vaultCrypto.inspectAndOpenBackup(backup, '', { vmk, expectedVaultId: meta.vaultId });
  assert.deepEqual(byVmk.state.cases, plainState.cases);

  const byPass = await vaultCrypto.inspectAndOpenBackup(backup, pass);
  assert.deepEqual(byPass.state.followUps, plainState.followUps);

  const byRec = await vaultCrypto.inspectAndOpenBackup(backup, recoveryKey);
  assert.equal(byRec.state.revision, 4);

  await assert.rejects(() => vaultCrypto.inspectAndOpenBackup(backup, 'MauvaisePhrase2026!'), /backup-decrypt-failed/);

  const flippedFirst = backup.ct[0] === 'A' ? 'B' : 'A';
  const tamperedCt = { ...backup, ct: `${flippedFirst}${backup.ct.slice(1)}` };
  await assert.rejects(() => vaultCrypto.inspectAndOpenBackup(tamperedCt, pass), /backup-decrypt-failed/);

  const tamperedHash = { ...backup, sha256: '0'.repeat(64) };
  await assert.rejects(() => vaultCrypto.inspectAndOpenBackup(tamperedHash, pass), /backup-decrypt-failed/);
});

test('PharmacyVault exportQuickBackup, merge vs replace restore (with profile/kiosk/vaccination), migrate, and bootstrapFromBackup', async () => {
  const storeA = createSharedMemoryStore();
  const adapterA = new MemoryVaultAdapter(storeA);
  const passA = 'PharmacieOriginal2026!';
  let mutations = 0;

  const { vault: vaultA } = await PharmacyVault.create({
    adapter: adapterA,
    pharmacy: { name: 'Pharmacie Prima', phone: '5145550111', email: 'prima@example.test' },
    passphrase: passA,
    iterations: FAST_KDF,
    modules: MODULES,
    idleTimeoutMs: 0,
    onMutation: () => { mutations += 1; },
  });

  const c1 = await vaultA.dispatch('pharmacy-case-create', {
    firstName: 'Alice', lastName: 'Exemple', phone: '5145550101', dateOfBirth: '1988-05-12', reason: 'Sinusite', consent: true,
  });
  assert.equal(c1.ok, true);
  assert.ok(mutations >= 1);

  await vaultA.dispatch('pharmacy-case-meta', { id: c1.id, note: 'Première note' });
  await vaultA.dispatch('pharmacy-followup-create', {
    firstName: 'Alice', lastName: 'Exemple', phone: '5145550101', firstDueOn: '2026-12-15', actType: 'Suivi', caseId: c1.id,
  });
  const vacRes = await vaultA.dispatch('pharmacy-vaccination-appointment-save', {
    id: 'vac-1',
    baseRevision: 0,
    appointment: {
      id: 'vac-1',
      date: '2026-12-15',
      time: '09:00',
      name: 'Alice Exemple',
      phone: '5145550101',
      ramq: 'EXEA88551200',
      birthDate: '1988-05-12',
      vaccines: { zona: true },
      status: 'planifie',
    },
  });
  assert.equal(vacRes.ok, true, JSON.stringify(vacRes));
  await vaultA.configureKiosk({ enabled: true, mode: 'qr' });
  await vaultA.dispatch('pharmacy-profile', {
    name: 'Pharmacie Prima Renovée', street: '100 Rue Test', city: 'Montréal', province: 'QC', postalCode: 'H2X 1Y4', phone: '5145550199', email: 'prima@example.test',
  });

  const quick = await vaultA.exportQuickBackup();
  assert.equal(quick.backup.version, 2);
  assert.equal(quick.backup.counts.cases, 1);

  // Add second local record and modify state before testing merge vs replace
  const c2 = await vaultA.dispatch('pharmacy-case-create', {
    firstName: 'Bruno', lastName: 'Local', phone: '5145550102', dateOfBirth: '1979-03-04', reason: 'Otite', consent: true,
  });
  assert.equal(c2.ok, true);
  await vaultA.dispatch('pharmacy-profile', {
    name: 'Pharmacie Modifiée Temp', street: '100 Rue Test', city: 'Montréal', province: 'QC', postalCode: 'H2X 1Y4', phone: '5145550199',
  });

  // 1) Merge restore: keeps Bruno Local while merging back Alice + vaccination without dropping local items
  const mergeRes = await vaultA.restoreBackup(quick.json, '', { mode: 'merge' });
  assert.equal(mergeRes.mode, 'merge');
  assert.equal(mergeRes.cases, 2);
  assert.ok(vaultA.cases.has(c1.id));
  assert.ok(vaultA.cases.has(c2.id));
  assert.equal(vaultA.profile.name, 'Pharmacie Modifiée Temp');

  // 2) Replace restore: restores exact cases, followUps, profile, kiosk, vaccination and persists updated meta
  const replaceRes = await vaultA.restoreBackup(quick.json, '', { mode: 'replace' });
  assert.equal(replaceRes.mode, 'replace');
  assert.equal(replaceRes.cases, 1);
  assert.equal(vaultA.cases.has(c2.id), false);
  assert.equal(vaultA.profile.name, 'Pharmacie Prima Renovée');
  assert.ok(vaultA.vaccination.appointments['vac-1']);
  assert.equal(vaultA.kiosk.enabled, true);
  const persistedMeta = await adapterA.readMeta();
  assert.equal(persistedMeta.pharmacy.name, 'Pharmacie Prima Renovée');

  // 3) Adapter migration
  const storeB = createSharedMemoryStore();
  const adapterB = new MemoryVaultAdapter(storeB);
  const mig = await vaultA.migrateToAdapter(adapterB);
  assert.equal(mig.ok, true);
  const migratedMeta = await adapterB.readMeta();
  assert.equal(migratedMeta.vaultId, vaultA.meta.vaultId);
  const unlockedB = await PharmacyVault.unlock({ adapter: adapterB, secret: passA, modules: MODULES, idleTimeoutMs: 0 });
  assert.equal(unlockedB.cases.size, 1);
  assert.ok(unlockedB.vaccination.appointments['vac-1']);

  // 4) Disaster recovery bootstrapFromBackup (v2 preserves vaultId + rotates passphrase when newPassphrase set)
  const freshV2Adapter = new MemoryVaultAdapter(createSharedMemoryStore());
  const nextPass = 'NouvellePhraseForte2026!';
  const bootV2 = await PharmacyVault.bootstrapFromBackup({
    adapter: freshV2Adapter,
    jsonText: quick.json,
    secret: passA,
    newPassphrase: nextPass,
    modules: MODULES,
    idleTimeoutMs: 0,
  });
  assert.equal(bootV2.recoveryKey, null);
  assert.equal(bootV2.vault.meta.vaultId, vaultA.meta.vaultId);
  assert.equal(bootV2.vault.cases.size, 1);
  const reopenV2 = await PharmacyVault.unlock({ adapter: freshV2Adapter, secret: nextPass, modules: MODULES, idleTimeoutMs: 0 });
  assert.equal(reopenV2.cases.size, 1);

  // 5) Disaster recovery bootstrapFromBackup (v1 creates fresh vaultMeta + returns new recovery key)
  const v1Json = await vaultA.exportBackup('LegacyBackupPass2026!', FAST_KDF);
  const freshV1Adapter = new MemoryVaultAdapter(createSharedMemoryStore());
  const bootV1 = await PharmacyVault.bootstrapFromBackup({
    adapter: freshV1Adapter,
    jsonText: v1Json,
    secret: 'LegacyBackupPass2026!',
    newPassphrase: 'RestoredNewVault2026!',
    modules: MODULES,
    idleTimeoutMs: 0,
  });
  assert.ok(typeof bootV1.recoveryKey === 'string' && bootV1.recoveryKey.startsWith('PS-'));
  assert.equal(bootV1.vault.cases.size, 1);
  assert.ok(bootV1.vault.vaccination.appointments['vac-1']);

  vaultA.lock('test');
  unlockedB.lock('test');
  bootV2.vault.lock('test');
  reopenV2.lock('test');
  bootV1.vault.lock('test');
});

test('BackupDirectoryAdapter and LocalCheckpointStore enforce ordering and retention pruning', async () => {
  const dirHandle = createMockDirectoryHandle('OneDrive-Backups');
  const dirAdapter = new BackupDirectoryAdapter(dirHandle);
  await dirAdapter.writeBackupFile('pharmasoins-auto-2026-12-01_10-00-00.psbackup.enc', { seq: 1 });
  await dirAdapter.writeBackupFile('pharmasoins-auto-2026-12-02_10-00-00.psbackup.enc', { seq: 2 });
  await dirAdapter.writeBackupFile('pharmasoins-auto-2026-12-03_10-00-00.psbackup.enc', { seq: 3 });

  const listed = await dirAdapter.listBackupFiles();
  assert.deepEqual(listed.map((f) => f.name), [
    'pharmasoins-auto-2026-12-03_10-00-00.psbackup.enc',
    'pharmasoins-auto-2026-12-02_10-00-00.psbackup.enc',
    'pharmasoins-auto-2026-12-01_10-00-00.psbackup.enc',
  ]);
  const readTwo = await dirAdapter.readBackupFile('pharmasoins-auto-2026-12-02_10-00-00.psbackup.enc');
  assert.equal(readTwo.seq, 2);

  await dirAdapter.pruneBackups(2);
  const afterPrune = await dirAdapter.listBackupFiles();
  assert.equal(afterPrune.length, 2);
  assert.equal(afterPrune.some((f) => f.name.includes('12-01')), false);

  const cpStore = new LocalCheckpointStore();
  for (let i = 1; i <= 4; i += 1) {
    await cpStore.saveCheckpoint('v123', {
      exportedAt: `2026-12-0${i}T12:00:00.000Z`,
      revision: i,
      counts: { cases: i, followUps: 0 },
      pharmacy: { name: 'Test' },
    }, { reason: 'pre-restore', maxCheckpoints: 2 });
    await new Promise((r) => setTimeout(r, 5));
  }
  const cps = await cpStore.listCheckpoints('v123');
  assert.equal(cps.length, 2);
  assert.equal(cps[0].revision, 4);
  assert.equal(cps[1].revision, 3);
  const fetched = await cpStore.getCheckpoint(cps[0].id);
  assert.equal(fetched.revision, 4);
});
