import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { qrMatrixAuto } from '../clinical/qr.mjs';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import * as clinicalMetrics from '../clinical/shared/clinical-metrics.mjs';
import * as vaccDomain from '../clinical/shared/vaccination-domain.mjs';
import { standaloneDefinition } from '../clinical/consultation/handoff-definition.mjs';
import { createSharedMemoryStore, MemoryVaultAdapter, LanVaultAdapter, PublicInboxClient, RemoteCloudAdapter, HybridMirrorAdapter } from '../site/vault-adapters.js';
import { createMemoryRemoteVaultStore, handleRemoteVaultRequest, resetRemoteVaultMaintenanceClocks } from '../cloudflare/worker/remote-vault-core.mjs';
import { resetPagesRateLimits } from '../cloudflare/worker/pages-guard.mjs';
import {
  ART77_MANDATE_CANONICAL_TEXT,
  ART77_MANDATE_SHA256,
  ART77_MANDATE_VERSION,
  DEFAULT_CHAT_TAB_ID,
  DEFAULT_CLOSED_CASE_RETENTION_DAYS,
  DESTRUCTION_CERTIFICATE_SCHEMA,
  LEGACY_SUIVIS_SOURCE,
  PATIENT_PORTABILITY_SCHEMA,
  PharmacyVault,
  computeChatUnreadSummary,
  getChatStoragePrefix,
  getOrCreateLocalChatSessionId,
  loadLocalChatReadCursors,
  loadLocalChatSenders,
  parseLegacyReclamacieSuivis,
  saveLocalChatReadCursors,
  saveLocalChatSenders,
} from '../site/pharmacy-vault.js';
import { buildPages, CSP, TABLEAU_CSP } from '../scripts/build-pages.mjs';
import { startVaultServer } from '../scripts/pharmacy-vault-server.mjs';

const require = createRequire(import.meta.url);
let jsQR = null;
for (const candidate of [process.env.JSQR_MODULE, 'jsqr'].filter(Boolean)) {
  try {
    jsQR = require(candidate);
    break;
  } catch { /* optional outside browser CI job */ }
}

const SAMPLE_FORM = {
  version: 1,
  locale: 'fr',
  intent: 'symptoms',
  identity: {
    firstName: 'Camille',
    lastName: 'Fictive',
    phone: '5145550199',
    ramq: 'FICC91041012',
    sex: 'female',
    dateOfBirth: '1991-04-10',
  },
  answers: {
    reason: 'Douleur gorge depuis 2 jours',
    forSelf: 'yes',
    intensity: 6,
  },
};

function decodeMatrixWithJsQr(rows) {
  const quiet = 4;
  const scale = 4;
  const n = rows.length;
  const dim = (n + quiet * 2) * scale;
  const rgba = new Uint8ClampedArray(dim * dim * 4).fill(255);
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      if (rows[y][x] !== '1') continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const px = ((y + quiet) * scale + dy) * dim + ((x + quiet) * scale + dx);
          rgba[px * 4] = 0;
          rgba[px * 4 + 1] = 0;
          rgba[px * 4 + 2] = 0;
        }
      }
    }
  }
  return jsQR(rgba, dim, dim, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

test('qrMatrixAuto selects compact valid versions for small, medium and large payloads', () => {
  for (const size of [120, 600, 1400]) {
    const payload = `PSV1:${'A'.repeat(size - 5)}`;
    const qr = qrMatrixAuto(payload);
    assert.ok(qr && Array.isArray(qr.rows) && qr.rows.length >= 57, `expected matrix >= 57 for ${size}`);
    assert.equal(qr.rows.length, qr.size);
    assert.equal(qr.rows.length, qr.rows[0].length, 'square QR matrix');
    for (const row of qr.rows) assert.match(row, /^[01]+$/);
    if (jsQR) {
      assert.equal(decodeMatrixWithJsQr(qr.rows), payload, `jsQR round-trip for ${size} bytes`);
    }
  }
  for (const [version, byteLen] of [
    [10, 270], [11, 272], [12, 322], [13, 368], [14, 426], [15, 459], [16, 521], [17, 587],
    [18, 645], [19, 719], [20, 793], [21, 859], [22, 930], [23, 1004], [24, 1092], [25, 1172],
    [26, 1274], [27, 1368], [28, 1466], [29, 1529], [30, 1629], [31, 1733], [32, 1841], [33, 1953],
    [34, 2069], [35, 2189], [36, 2304], [37, 2432], [38, 2564], [39, 2700], [40, 2810],
  ]) {
    const payload = 'A'.repeat(byteLen);
    const qr = qrMatrixAuto(payload);
    assert.equal(qr.version, version, `expected V${version} for ${byteLen} bytes`);
    assert.equal(qr.ecl, 'L');
    assert.equal(qr.rows.length, qr.size);
    if (jsQR) {
      assert.equal(decodeMatrixWithJsQr(qr.rows), payload, `jsQR round-trip for V${version}`);
    }
  }
  assert.throws(() => qrMatrixAuto('X'.repeat(3000)));
});

test('vault-crypto handles key derivation, sealing, backups, ECDH inbox and offline QRs', async () => {
  assert.equal(vaultCrypto.DEFAULT_KDF_ITERATIONS, 600_000);
  const FAST_KDF = 310_000;

  const created = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie Fictive Nord', address: '100 Rue Test', phone: '5145550101' },
    passphrase: 'secret-passphrase-2026',
    iterations: FAST_KDF,
  });
  assert.equal(created.meta.format, 'pharmasoins-vault-meta');
  assert.match(created.recoveryKey, /^PS-[A-Z0-9-]+$/);

  const unlockedPass = await vaultCrypto.unlockVaultMeta(created.meta, 'secret-passphrase-2026');
  assert.equal(unlockedPass.unlockedWith, 'passphrase');

  // Normalized recovery key (spaces + lowercase) also unlocks.
  const messyRecovery = ` ${created.recoveryKey.toLowerCase().replace(/-/g, ' ')} `;
  const unlockedRecovery = await vaultCrypto.unlockVaultMeta(created.meta, messyRecovery);
  assert.equal(unlockedRecovery.unlockedWith, 'recovery');

  await assert.rejects(() => vaultCrypto.unlockVaultMeta(created.meta, 'wrong-passphrase-2026'), /vault-unlock-failed/);

  // Passphrase rotation invalidates the old passphrase while keeping access intact.
  const rotatedMeta = await vaultCrypto.changeVaultPassphrase(created.meta, created.recoveryKey, 'new-passphrase-2026', FAST_KDF);
  await assert.rejects(() => vaultCrypto.unlockVaultMeta(rotatedMeta, 'secret-passphrase-2026'), /vault-unlock-failed/);
  const reunlocked = await vaultCrypto.unlockVaultMeta(rotatedMeta, 'new-passphrase-2026');
  assert.equal(reunlocked.unlockedWith, 'passphrase');

  // Event & snapshot AES-GCM sealing + tamper resistance.
  const ev = { id: 'ev001', ts: 1700000000000, deviceId: 'dev1', type: 'case.state', entityId: 'c1', payload: { id: 'c1', status: 'done' } };
  const sealedEv = await vaultCrypto.sealEvent(unlockedPass.vmk, created.meta.vaultId, ev);
  assert.deepEqual(await vaultCrypto.openEvent(unlockedPass.vmk, created.meta.vaultId, sealedEv), ev);
  await assert.rejects(() => vaultCrypto.openEvent(unlockedPass.vmk, created.meta.vaultId, { ...sealedEv, ts: sealedEv.ts + 1 }));

  const snap = { v: 1, revision: 3, cases: [{ id: 'c1' }] };
  const sealedSnap = await vaultCrypto.sealSnapshot(unlockedPass.vmk, created.meta.vaultId, snap);
  if (typeof CompressionStream === 'function') {
    assert.equal(sealedSnap.compression, 'deflate-raw');
  }
  assert.deepEqual(await vaultCrypto.openSnapshot(unlockedPass.vmk, created.meta.vaultId, sealedSnap), snap);
  await assert.rejects(() => vaultCrypto.openSnapshot(unlockedPass.vmk, created.meta.vaultId, { ...sealedSnap, revision: 4 }));
  await assert.rejects(() => vaultCrypto.openSnapshot(unlockedPass.vmk, created.meta.vaultId, { ...sealedSnap, compression: 'none' }));
  await assert.rejects(() => vaultCrypto.openSnapshot(unlockedPass.vmk, created.meta.vaultId, { ...sealedSnap, compression: 'gzip' }), /vault-snapshot-invalid/);

  // Legacy uncompressed snapshot (without `compression` field) remains readable.
  const legacyUncompSnap = { v: 1, revision: 7, cases: [{ id: 'legacy-uncomp' }] };
  const legacyUncompIv = crypto.getRandomValues(new Uint8Array(12));
  const legacyUncompCt = new Uint8Array(await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: legacyUncompIv, additionalData: new TextEncoder().encode(`snapshot|${created.meta.vaultId}|7`) },
    unlockedPass.vmk,
    new TextEncoder().encode(vaultCrypto.canonicalJson(legacyUncompSnap)),
  ));
  assert.deepEqual(await vaultCrypto.openSnapshot(unlockedPass.vmk, created.meta.vaultId, {
    v: 1,
    revision: 7,
    iv: vaultCrypto.toBase64Url(legacyUncompIv),
    ct: vaultCrypto.toBase64Url(legacyUncompCt),
  }), legacyUncompSnap);

  // Large ~1.2 MB vaccination snapshot compresses well below 350 KB JSON and round-trips cleanly.
  const largeSyntheticSnap = {
    v: 1,
    revision: 8,
    cases: [],
    vaccination: {
      schemaVersion: 6,
      appointments: Array.from({ length: 1200 }, (_, i) => ({
        id: `snap-appt-${i}`,
        date: '2026-10-15',
        time: '09:03',
        name: `Patient Compresse ${i}`,
        phone: '514-555-0100',
        ramq: 'COMP80010101',
        birthDate: '1980-01-01',
        vaccines: { grippe: true, covid: true },
        vaccineDetails: {
          grippeProduct: 'fluzone',
          pneumoniaDoseAfter65: '',
          shingrixDose: '',
          eligibilityResults: [
            { label: 'Grippe · Fluzone', state: 'covered', text: 'Gratuit selon les critères saisis.' },
            { label: 'COVID', state: 'covered', text: 'Gratuit selon les critères saisis.' },
          ],
          preImmunization: {
            answers: {
              health: { value: 'non', details: '' },
              immunosuppression: { value: 'non', details: '' },
              reactions: { value: 'non', details: '' },
              coagulation: { value: 'non', details: '' },
              bloodProducts: { value: 'non', details: '' },
              pregnancy: { value: 'sans-objet', details: '' },
              maternalBiologics: { value: 'sans-objet', details: '' },
              precautions: { value: 'non', details: '' },
            },
            consent: { informationGiven: true, decision: 'consent', givenBy: 'patient', details: '', witness: '' },
            review: { reviewedAt: '2026-10-15T12:00:00.000Z', pharmacistName: 'Dr Synthetique', licenseNumber: '112233', source: 'individual' },
          },
        },
        status: 'vaccine',
        notes: 'Note clinique répétitive synthétique pour vérifier la compression deflate-raw des instantanés.',
      })),
    },
  };
  assert.ok(Buffer.byteLength(JSON.stringify(largeSyntheticSnap), 'utf8') > 1_000_000);
  const sealedLargeSnap = await vaultCrypto.sealSnapshot(unlockedPass.vmk, created.meta.vaultId, largeSyntheticSnap);
  assert.ok(Buffer.byteLength(JSON.stringify(sealedLargeSnap), 'utf8') < 350_000);
  assert.deepEqual(await vaultCrypto.openSnapshot(unlockedPass.vmk, created.meta.vaultId, sealedLargeSnap), largeSyntheticSnap);

  // Encrypted backup export, SHA-256 verification and corruption detection.
  const backupObj = await vaultCrypto.exportEncryptedBackup({ revision: 3, cases: [{ id: 'c1' }], followUps: [] }, created.meta, 'backup-pass-2026', FAST_KDF);
  const openedBackup = await vaultCrypto.inspectAndOpenBackup(backupObj, 'backup-pass-2026');
  assert.equal(openedBackup.header.counts.cases, 1);
  assert.equal(openedBackup.state.cases[0].id, 'c1');
  await assert.rejects(() => vaultCrypto.inspectAndOpenBackup(backupObj, 'wrong-backup-pass'), /backup-decrypt-failed/);
  await assert.rejects(() => vaultCrypto.inspectAndOpenBackup({ ...backupObj, sha256: '0'.repeat(64) }, 'backup-pass-2026'));

  // ECDH P-256 kiosk inbox submission sealing.
  const compactPub = vaultCrypto.encodePublicKeyCompact(created.meta.inboxIdentity.publicJwk);
  const decodedPub = vaultCrypto.decodePublicKeyCompact(compactPub);
  const inboxEnv = await vaultCrypto.sealInboxSubmission(decodedPub, created.meta.vaultId, { form: SAMPLE_FORM, approach: 'tablet' });
  const inboxPlain = await vaultCrypto.openInboxSubmission(created.inboxPrivateJwk, created.meta.vaultId, inboxEnv);
  assert.equal(inboxPlain.form.identity.firstName, 'Camille');
  await assert.rejects(() => vaultCrypto.openInboxSubmission(created.inboxPrivateJwk, 'wrong'.padEnd(32, '0'), inboxEnv));

  // Walk-in offline PIN QR (`PSQ1:...`) and serverless pharmacy-locked QR (`PSV1:...`).
  const pinQr = await vaultCrypto.encodePinQr(SAMPLE_FORM, { pin: '482910', iterations: FAST_KDF });
  assert.equal(vaultCrypto.parseQrPayloadKind(pinQr.payload), 'pin-qr');
  const pinDecoded = await vaultCrypto.decodePinQr(pinQr.payload, '482910');
  assert.equal(pinDecoded.form.answers.reason, SAMPLE_FORM.answers.reason);
  await assert.rejects(() => vaultCrypto.decodePinQr(pinQr.payload, '000000'), /pin-qr-decrypt-failed/);

  const vaultQr = await vaultCrypto.encodeVaultQr(SAMPLE_FORM, decodedPub, created.meta.vaultId);
  assert.equal(vaultCrypto.parseQrPayloadKind(vaultQr), 'vault-qr');
  assert.ok(vaultQr.length < 800, `expected compact binary PSV1 payload < 800 chars, got ${vaultQr.length}`);
  const vaultDecoded = await vaultCrypto.decodeVaultQr(vaultQr, created.inboxPrivateJwk, created.meta.vaultId);
  assert.equal(vaultDecoded.form.identity.lastName, 'Fictive');
  const otherVault = await vaultCrypto.createVaultMeta({ pharmacy: { name: 'Autre' }, passphrase: 'other-passphrase-2026', iterations: FAST_KDF });
  await assert.rejects(() => vaultCrypto.decodeVaultQr(vaultQr, otherVault.inboxPrivateJwk, created.meta.vaultId), /vault-qr-wrong-pharmacy/);

  // Legacy JSON v1 PSV1 payloads remain readable for backwards compatibility.
  const ephPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ephPrivJwk = await crypto.subtle.exportKey('jwk', ephPair.privateKey);
  const ephPubJwk = vaultCrypto.publicJwk(await crypto.subtle.exportKey('jwk', ephPair.publicKey));
  const legacySid = '0123456789abcdef0123456789abcdef';
  const legacyKid = await vaultCrypto.keyIdFor(decodedPub);
  const privKey = await crypto.subtle.importKey('jwk', ephPrivJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pubKey = await crypto.subtle.importKey('jwk', decodedPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pubKey }, privKey, 256);
  const enc = new TextEncoder();
  const salt = await crypto.subtle.digest('SHA-256', enc.encode(`${legacySid}|${created.meta.vaultId}|${ephPubJwk.x}|${decodedPub.x}`));
  const hkdfBase = await crypto.subtle.importKey('raw', shared, { name: 'HKDF' }, false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('pharmasoins-vault-inbox-v1') },
    hkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const legacyIv = crypto.getRandomValues(new Uint8Array(12));
  const legacyPlain = await vaultCrypto.compressBytes(enc.encode(vaultCrypto.canonicalJson({ v: 1, createdAt: '2026-12-07T00:00:00.000Z', form: SAMPLE_FORM })));
  const legacyCt = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: legacyIv, additionalData: enc.encode(`PSV1|${created.meta.vaultId}|${legacySid}|${legacyKid}`) },
    aesKey,
    legacyPlain,
  ));
  const legacyEnv = {
    v: 1, sid: legacySid, kid: legacyKid, e: [ephPubJwk.x, ephPubJwk.y],
    iv: vaultCrypto.toBase64Url(legacyIv), ct: vaultCrypto.toBase64Url(legacyCt),
  };
  const legacyVaultQr = `PSV1:${vaultCrypto.toBase64Url(enc.encode(JSON.stringify(legacyEnv)))}`;
  const legacyDecoded = await vaultCrypto.decodeVaultQr(legacyVaultQr, created.inboxPrivateJwk, created.meta.vaultId);
  assert.equal(legacyDecoded.submissionId, legacySid);
  assert.equal(legacyDecoded.form.identity.firstName, 'Camille');
});

test('new direct vaults require an explicit risk acknowledgement while existing direct vaults still open', async () => {
  await assert.rejects(
    () => vaultCrypto.createVaultMeta({
      pharmacy: { name: 'Pharmacie Risque' }, passphrase: '', accessMode: 'direct',
    }),
    /DIRECT_OPEN_RISK_ACK_REQUIRED/,
  );
  const created = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie Risque' },
    passphrase: '',
    accessMode: 'direct',
    acknowledgeDirectOpenRisk: true,
  });
  assert.equal(created.meta.accessMode, 'direct');
  assert.match(created.meta.directOpenRiskAcknowledgedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(vaultCrypto.isVaultPasswordless(created.meta), true);
  const opened = await vaultCrypto.unlockVaultMeta(created.meta);
  assert.ok(opened.vmk);
  const legacy = { ...created.meta };
  delete legacy.directOpenRiskAcknowledgedAt;
  const legacyOpened = await vaultCrypto.unlockVaultMeta(legacy);
  assert.ok(legacyOpened.vmk, 'existing direct vaults open without the new acknowledgement timestamp');
  assert.equal(vaultCrypto.isVaultPasswordless(legacy), true);
  const passphraseVault = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie MotDePasse' },
    passphrase: 'StrongPassphrase2026!',
  });
  assert.equal(vaultCrypto.isVaultPasswordless(passphraseVault.meta), false);
});

test('hardened PSQ1/PSV1 payloads carry 7-day expiry and decode case/space/hyphen-insensitively', async () => {
  const FAST_KDF = 310_000;
  const NOW = Date.parse('2026-12-08T12:00:00.000Z');
  const weekMs = 7 * 24 * 60 * 60 * 1000;

  const pinQr = await vaultCrypto.encodePinQr(SAMPLE_FORM, { iterations: FAST_KDF, nowMs: NOW });
  assert.match(pinQr.pin, /^[a-z]{3,12}-[a-z]{3,12}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/);
  assert.equal(pinQr.pin.split('-').length, 3, '2-word + 5 Base32 hybrid access code (~47 bits, PBKDF2-stretched)');
  assert.ok(pinQr.expiresAt);
  const pinExpiry = Date.parse(pinQr.expiresAt);
  assert.ok(Number.isFinite(pinExpiry));
  assert.equal(pinExpiry - NOW, weekMs);

  const messyPin = pinQr.pin.toLowerCase().replace(/-/g, ' ');
  const pinDecoded = await vaultCrypto.decodePinQr(pinQr.payload, messyPin, { nowMs: NOW + 1000 });
  assert.equal(pinDecoded.form.answers.reason, SAMPLE_FORM.answers.reason);
  assert.equal(pinDecoded.expiresAt, pinQr.expiresAt);

  // Default encodePinQr uses DEFAULT_KDF_ITERATIONS (600,000) and normalizes mixed case/spaces/accents.
  const defaultHybrid = await vaultCrypto.encodePinQr(SAMPLE_FORM, { nowMs: NOW });
  assert.match(defaultHybrid.pin, /^[a-z]{3,12}-[a-z]{3,12}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/);
  const packedBytes = vaultCrypto.fromBase64Url(defaultHybrid.payload.slice(5));
  const encodedIterations = new DataView(packedBytes.buffer, packedBytes.byteOffset, packedBytes.byteLength).getUint32(1, false);
  assert.equal(encodedIterations, vaultCrypto.DEFAULT_KDF_ITERATIONS, 'default PSQ1 uses 600,000 PBKDF2 iterations');
  assert.equal(vaultCrypto.normalizeHybridCode('Lune Sable k7m9p'), 'lune-sable-K7M9P');
  assert.equal(vaultCrypto.formatPinQrCode('vidéo–sable—k7m9p'), 'video-sable-K7M9P');
  const [hw1, hw2, hsuf] = defaultHybrid.pin.split('-');
  const defaultDecoded = await vaultCrypto.decodePinQr(
    defaultHybrid.payload,
    `${hw1[0].toUpperCase()}${hw1.slice(1)} ${hw2.toUpperCase()}–${hsuf.toLowerCase()}`,
    { nowMs: NOW + 1000 },
  );
  assert.equal(defaultDecoded.form.identity.firstName, 'Camille');

  await assert.rejects(
    () => vaultCrypto.decodePinQr(pinQr.payload, pinQr.pin, { nowMs: NOW + weekMs + 1 }),
    /pin-qr-expired/,
  );
  const expiredAllowed = await vaultCrypto.decodePinQr(pinQr.payload, pinQr.pin, { nowMs: NOW + weekMs + 1, allowExpired: true });
  assert.equal(expiredAllowed.form.identity.firstName, 'Camille');

  // Legacy numeric PIN fixtures stay decodable for backwards compatibility.
  const legacyPin = await vaultCrypto.encodePinQr(SAMPLE_FORM, { pin: '482910', iterations: FAST_KDF, nowMs: NOW });
  assert.equal(legacyPin.pin, '482 910');
  const legacyPinDecoded = await vaultCrypto.decodePinQr(legacyPin.payload, '482910', { nowMs: NOW });
  assert.equal(legacyPinDecoded.form.identity.lastName, 'Fictive');

  // Legacy 12-char Base32 codes also stay decodable.
  const legacyBase32 = await vaultCrypto.encodePinQr(SAMPLE_FORM, { pin: 'K7M9P4X2Q8NR', iterations: FAST_KDF, nowMs: NOW });
  assert.equal(legacyBase32.pin, 'K7M9-P4X2-Q8NR');
  const legacyBase32Decoded = await vaultCrypto.decodePinQr(legacyBase32.payload, 'k7m9 p4x2 q8nr', { nowMs: NOW });
  assert.equal(legacyBase32Decoded.form.identity.firstName, 'Camille');

  // Long 4-word codes (28+ chars), French accents + smart dashes, and four 3-letter words stay intact.
  const longWordCode = 'vital-dioxyde-effigie-enzyme';
  const longPinQr = await vaultCrypto.encodePinQr(SAMPLE_FORM, { pin: longWordCode, iterations: FAST_KDF, nowMs: NOW });
  assert.equal(longPinQr.pin, longWordCode);
  const longPinDecoded = await vaultCrypto.decodePinQr(longPinQr.payload, longWordCode, { nowMs: NOW });
  assert.equal(longPinDecoded.form.identity.firstName, 'Camille');
  await assert.rejects(() => vaultCrypto.decodePinQr(longPinQr.payload, longWordCode.slice(0, 20), { nowMs: NOW }), /pin-qr-decrypt-failed/);

  assert.equal(vaultCrypto.normalizeWordCode('vidéo–vipère—zèbre zénith'), 'video-vipere-zebre-zenith');
  const accentedPinQr = await vaultCrypto.encodePinQr(SAMPLE_FORM, { pin: 'video-vipere-zebre-zenith', iterations: FAST_KDF, nowMs: NOW });
  const accentedDecoded = await vaultCrypto.decodePinQr(accentedPinQr.payload, 'vidéo–vipère—zèbre zénith', { nowMs: NOW });
  assert.equal(accentedDecoded.form.identity.lastName, 'Fictive');

  assert.equal(vaultCrypto.normalizeWordCode('bac-bec-cap-duc'), 'bac-bec-cap-duc');
  assert.equal(vaultCrypto.formatPinQrCode('bac-bec-cap-duc'), 'bac-bec-cap-duc');

  const created = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie Expiry' },
    passphrase: 'expiry-passphrase-2026',
    iterations: FAST_KDF,
  });
  const recipient = vaultCrypto.decodePublicKeyCompact(vaultCrypto.encodePublicKeyCompact(created.meta.inboxIdentity.publicJwk));
  const vaultQr = await vaultCrypto.encodeVaultQr(SAMPLE_FORM, recipient, created.meta.vaultId, {
    nowMs: NOW,
    ttlMs: weekMs,
  });
  const okVault = await vaultCrypto.decodeVaultQr(vaultQr, created.inboxPrivateJwk, created.meta.vaultId, { nowMs: NOW + 1000 });
  assert.equal(okVault.expiresAt, new Date(NOW + weekMs).toISOString());
  assert.equal(okVault.form.identity.firstName, 'Camille');
  await assert.rejects(
    () => vaultCrypto.decodeVaultQr(vaultQr, created.inboxPrivateJwk, created.meta.vaultId, { nowMs: NOW + weekMs + 1 }),
    /vault-qr-expired/,
  );
  const expiredVaultAllowed = await vaultCrypto.decodeVaultQr(vaultQr, created.inboxPrivateJwk, created.meta.vaultId, {
    nowMs: NOW + weekMs + 1,
    allowExpired: true,
  });
  assert.equal(expiredVaultAllowed.form.identity.lastName, 'Fictive');
});

test('downloadQrPng never bakes the PIN or access code into the downloadable card', async () => {
  const source = await fs.readFile(new URL('../site/consultation-handoff.js', import.meta.url), 'utf8');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'handoff-qr-test-'));
  try {
    await fs.writeFile(path.join(dir, 'handoff-copy-stub.mjs'), `
      export function handoffCopy() {
        return {
          qrCardSub: 'Subtitle',
          qrCardTitle: 'Scan this code',
          qrCardStep1: 'Step one',
          qrCardStep2: 'Step two',
          qrCardEmergency: 'Urgence : 911',
        };
      }
    `);
    await fs.writeFile(path.join(dir, 'followup-copy-stub.mjs'), `
      export function followupCopy() { return {}; }
      export function followupDate() { return ''; }
    `);
    const rewritten = source
      .replace("import { handoffCopy } from '/consultation-handoff-copy.js';", "import { handoffCopy } from './handoff-copy-stub.mjs';")
      .replace("import { followupCopy, followupDate } from '/consultation-followup-copy.js';", "import { followupCopy, followupDate } from './followup-copy-stub.mjs';");
    assert.doesNotMatch(rewritten, /from '\//, 'all absolute browser imports are rewritten for Node');
    const modulePath = path.join(dir, 'handoff.mjs');
    await fs.writeFile(modulePath, rewritten);
    const { downloadQrPng } = await import(pathToFileURL(modulePath).href + `?t=${Date.now()}`);

    const drawn = [];
    const pen = new Proxy({}, {
      get(target, prop) {
        if (prop === 'measureText') return (text) => ({ width: String(text).length * 8 });
        if (prop === 'createLinearGradient') return () => ({ addColorStop() {} });
        if (prop === 'fillText') return (text) => { drawn.push(String(text)); };
        return () => {};
      },
      set() { return true; },
    });
    const makeCanvas = () => ({
      width: 0,
      height: 0,
      getContext: () => pen,
      toDataURL: () => 'data:image/png;base64,AAAA',
    });
    const link = { href: '', download: '', click() {}, remove() {} };
    const previousDocument = globalThis.document;
    globalThis.document = {
      documentElement: { lang: 'fr' },
      body: { append() {} },
      createElement(tag) { return tag === 'canvas' ? makeCanvas() : link; },
    };
    try {
      const pin = 'K7M9-P4X2-Q8NR';
      downloadQrPng(makeCanvas(), 'pharmasoins-qr.png', {
        pin,
        hasPinSecret: true,
        locale: 'fr',
        pharmacyName: 'Pharmacie Test',
        matrix: [[1, 1], [1, 0]],
      });
    } finally {
      globalThis.document = previousDocument;
    }

    const allText = drawn.join('\n');
    assert.match(allText, /Code d’accès requis séparément/);
    assert.doesNotMatch(allText, /K7M9|P4X2|Q8NR|K7M9P4X2Q8NR/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('PharmacyVault merges concurrent sections, deduplicates kiosk inbox drops and restores snapshots cleanly', async () => {
  const store = createSharedMemoryStore();
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
  };
  const FAST_KDF = 310_000;

  const adapter1 = new MemoryVaultAdapter(store, 'Poste 1');
  const adapter2 = new MemoryVaultAdapter(store, 'Poste 2');
  const { vault: v1 } = await PharmacyVault.create({
    adapter: adapter1,
    pharmacy: { name: 'Pharmacie Multi-Postes', address: '123 Rue Principale', phone: '5145550100' },
    passphrase: 'pharmacy-vault-2026',
    iterations: FAST_KDF,
    modules,
    deviceId: 'ws1',
    compactThreshold: 50,
    idleTimeoutMs: 0,
  });
  const v2 = await PharmacyVault.unlock({
    adapter: adapter2,
    secret: 'pharmacy-vault-2026',
    modules,
    deviceId: 'ws2',
    compactThreshold: 50,
    idleTimeoutMs: 0,
  });

  // 1. Workstation 1 creates a case; Workstation 2 receives it.
  const created = await v1.dispatch('pharmacy-case-create', {
    firstName: 'Marc', lastName: 'Concurrent', phone: '5145550111',
    sex: 'male', dateOfBirth: '1980-02-02', ramq: 'CONM80020212', reason: 'Suivi tension',
  });
  assert.equal(created.ok, true);
  await v2.syncNow();
  assert.equal(v2.cases.has(created.id), true);

  // 2. Concurrent edits to different dossier sections preserve both changes after sync.
  await v1.dispatch('pharmacy-case-clinical', {
    id: created.id,
    techComplements: { smoking: 'yes', allergies: 'Aucune allergie connue', intolerances: 'Aucune intolérance connue' },
    vitals: [{ id: 'vit-1', kind: 'blood-pressure', measuredOn: '2026-12-01', sbp: 132, dbp: 84 }],
    confirmTech: true,
    techInitials: 'TC',
  });
  await v2.dispatch('pharmacy-case-clinical', {
    id: created.id,
    evaluation: { assessment: 'Ajustement envisagé', template: 'soap', pharmInitials: 'PH' },
    pl67: { activityCategory: 'chronic-followup', confirmed: true, dimensions: {} },
  });
  await Promise.all([v1.syncNow(), v2.syncNow()]);
  await Promise.all([v1.syncNow(), v2.syncNow()]);

  for (const v of [v1, v2]) {
    const c = await v.dispatch('pharmacy-case', { id: created.id });
    assert.equal(c.clinical.techInitials, 'TC');
    assert.equal(c.clinical.techComplements.smoking, 'yes');
    assert.equal(c.clinical.vitals.length, 1);
    assert.equal(c.clinical.evaluation.pharmInitials, 'PH');
    assert.equal(c.clinical.evaluation.template, 'soap');
    assert.equal(c.clinical.pl67.confirmed, true);
    assert.equal(c.workflowSteps.tech_confirmed, true);
    assert.equal(c.workflowSteps.pharmacist_eval, true);
    const listed = await v.dispatch('pharmacy-cases', {});
    const row = listed.cases.find((item) => item.id === created.id);
    assert.ok(row?.searchText?.includes('Marc Concurrent'));
    assert.ok(row?.searchText?.includes('Suivi tension'));
    assert.ok(row?.searchText?.includes('Ajustement envisagé'));
  }

  // 3. Simultaneous inbox ingestion on both workstations deduplicates to 1 tablet case.
  const pub = vaultCrypto.decodePublicKeyCompact(vaultCrypto.encodePublicKeyCompact(v1.meta.inboxIdentity.publicJwk));
  const envelope = await vaultCrypto.sealInboxSubmission(pub, v1.meta.vaultId, {
    form: SAMPLE_FORM, approach: 'tablet', urgency: 'semi-urgent',
  });
  await adapter1.writeInboxFile(`1700000000001_${envelope.submissionId}.inbox.enc`, envelope);
  await Promise.all([v1.syncNow(), v2.syncNow()]);
  await Promise.all([v1.syncNow(), v2.syncNow()]);
  assert.equal(v1.cases.size, 2);
  assert.equal(v2.cases.size, 2);
  assert.equal((await adapter1.listInboxFiles()).length, 0);
  const tabletCase = [...v2.cases.values()].find((c) => c.approach === 'tablet');
  assert.equal(tabletCase?.form?.identity?.firstName, 'Camille');

  // 4. Offline PIN QR (`PSQ1:`) and vault QR (`PSV1:`) claim actions.
  const pinQr = await vaultCrypto.encodePinQr(
    { ...SAMPLE_FORM, identity: { ...SAMPLE_FORM.identity, firstName: 'SansReseau' } },
    { pin: '135790', iterations: FAST_KDF },
  );
  assert.equal((await v1.dispatch('pharmacy-claim', { ref: pinQr.payload })).code, 'pin-required');
  assert.equal((await v1.dispatch('pharmacy-claim', { ref: pinQr.payload, pin: '999999' })).code, 'pin-qr-decrypt-failed');
  const pinClaimed = await v1.dispatch('pharmacy-claim', { ref: pinQr.payload, pin: '135790', confirm: true });
  assert.equal(pinClaimed.ok, true);
  await v2.syncNow();
  assert.equal(v2.cases.size, 3);

  // 5. Compaction + cold Workstation 3 load + encrypted backup export & restore propagation.
  const backupJson = await v1.exportBackup('restore-secret-2026', FAST_KDF);
  const extra = await v1.dispatch('pharmacy-case-create', { firstName: 'Extra', lastName: 'Case', phone: '5145550198' });
  assert.equal(extra.ok, true);
  await v2.syncNow();
  assert.equal(v2.cases.size, 4);

  await v1.restoreBackup(backupJson, 'restore-secret-2026');
  await v2.syncNow();
  assert.equal(v1.cases.size, 3);
  assert.equal(v2.cases.size, 3);
  assert.equal(v2.cases.has(extra.id), false);

  await v1.compactNow();
  const v3 = await PharmacyVault.unlock({
    adapter: new MemoryVaultAdapter(store, 'Poste 3'),
    secret: 'pharmacy-vault-2026',
    modules,
    deviceId: 'ws3',
    idleTimeoutMs: 0,
  });
  assert.equal(v3.cases.size, 3);

  v1.lock('test');
  v2.lock('test');
  v3.lock('test');
});

test('pharmacy-vault-server serves CSP-compliant pages, syncs vault files, streams SSE and enforces kiosk isolation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-srv-test-'));
  const distDir = path.join(root, 'dist');
  const vaultDir = path.join(root, 'vault');
  buildPages({ outDir: distDir });
  const srv = await startVaultServer({ dir: vaultDir, distDir, port: 0, host: '127.0.0.1' });

  const wsHeaders = { 'x-ps-vault-workstation': srv.workstationToken };
  const abortSse = new AbortController();
  let sseText = '';
  const sseDone = (async () => {
    const res = await fetch(`${srv.origin}/api/vault/stream`, { headers: wsHeaders, signal: abortSse.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseText += decoder.decode(value, { stream: true });
        if (sseText.includes('event: inbox')) break;
      }
    } catch { /* aborted at end */ }
  })();

  try {
    const pageRes = await fetch(`${srv.origin}/tableau`);
    assert.equal(pageRes.status, 200);
    assert.equal(pageRes.headers.get('content-security-policy'), TABLEAU_CSP);
    assert.equal(pageRes.headers.get('x-frame-options'), 'DENY');
    const formPageRes = await fetch(`${srv.origin}/formulaire`);
    assert.equal(formPageRes.status, 200);
    assert.equal(formPageRes.headers.get('content-security-policy'), CSP);

    // Unauthenticated workstation routes must fail closed (401) even on localhost.
    for (const unauthPath of ['/api/vault/meta', '/api/vault/events', '/api/vault/snapshot', '/api/vault/inbox', '/api/vault/stream']) {
      const unauthRes = await fetch(`${srv.origin}${unauthPath}`);
      assert.equal(unauthRes.status, 401, `expected 401 without workstation token for ${unauthPath}`);
      assert.equal((await unauthRes.json()).code, 'workstation-unauthorized');
    }

    // DNS rebinding Host check rejects untrusted Host headers via raw HTTP request.
    const hostCheckStatus = await new Promise((resolve, reject) => {
      const url = new URL(srv.origin);
      import('node:http').then(({ default: httpMod }) => {
        const req = httpMod.request({
          hostname: url.hostname,
          port: url.port,
          path: '/api/vault/health',
          headers: { host: 'evil.invalid:8796' },
        }, (resp) => {
          resp.resume();
          resolve(resp.statusCode);
        });
        req.on('error', reject);
        req.end();
      });
    });
    assert.equal(hostCheckStatus, 403);

    const health = await (await fetch(`${srv.origin}/api/vault/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'lan-vault');
    assert.equal(health.hasMeta, false);

    const created = await vaultCrypto.createVaultMeta({
      pharmacy: { name: 'Pharmacie Serveur' },
      passphrase: 'server-passphrase-2026',
      iterations: 310_000,
    });
    const kioskSecret = 'kiosk-bearer-token-2026';
    const meta = {
      ...created.meta,
      kiosk: {
        enabled: true,
        mode: 'lan',
        pairingTokenHash: crypto.createHash('sha256').update(kioskSecret).digest('hex'),
        updatedAt: Date.now(),
      },
    };
    const putMeta = await fetch(`${srv.origin}/api/vault/meta`, {
      method: 'PUT',
      headers: { ...wsHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(meta),
    });
    assert.equal(putMeta.status, 200);

    // Encrypted event & snapshot round-trip.
    const sealedEv = await vaultCrypto.sealEvent(created.vmk, meta.vaultId, {
      id: 'ev_srv_1', ts: 1700000000000, deviceId: 'dev1', type: 'settings.set', entityId: null, payload: { callbacks: true },
    });
    assert.equal((await fetch(`${srv.origin}/api/vault/events/2026-12/1700000000000_dev1_ev_srv_1.enc`, {
      method: 'PUT',
      headers: { ...wsHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(sealedEv),
    })).status, 201);
    const listEv = await (await fetch(`${srv.origin}/api/vault/events`, { headers: wsHeaders })).json();
    assert.deepEqual(listEv.files, ['2026-12/1700000000000_dev1_ev_srv_1.enc']);

    const sealedSnap = await vaultCrypto.sealSnapshot(created.vmk, meta.vaultId, { v: 1, revision: 1, cases: [] });
    assert.equal((await fetch(`${srv.origin}/api/vault/snapshot`, {
      method: 'PUT',
      headers: { ...wsHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(sealedSnap),
    })).status, 200);
    const manifest = await (await fetch(`${srv.origin}/api/vault/manifest`, { headers: wsHeaders })).json();
    assert.equal(manifest.hasSnapshot, true);

    // Plaintext PUT /api/vault/inbox/:file is refused even with valid workstation token.
    const badInboxPut = await fetch(`${srv.origin}/api/vault/inbox/bad.enc`, {
      method: 'PUT',
      headers: { ...wsHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ form: SAMPLE_FORM }),
    });
    assert.equal(badInboxPut.status, 400);
    assert.equal((await badInboxPut.json()).code, 'plaintext-refused');

    // Kiosk dropbox security checks: rejects missing/wrong token, rejects plaintext, blocks GET with kiosk token.
    const pub = created.meta.inboxIdentity.publicJwk;
    const sealedInbox = await vaultCrypto.sealInboxSubmission(pub, meta.vaultId, { form: SAMPLE_FORM, approach: 'tablet' });
    assert.equal((await fetch(`${srv.origin}/api/vault/inbox`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sealedInbox),
    })).status, 401);
    assert.equal((await fetch(`${srv.origin}/api/vault/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${kioskSecret}` },
      body: JSON.stringify({ form: SAMPLE_FORM }),
    })).status, 400);
    assert.equal((await fetch(`${srv.origin}/api/vault/events`, {
      headers: { authorization: `Bearer ${kioskSecret}` },
    })).status, 403);
    assert.equal((await fetch(`${srv.origin}/api/vault/inbox`, {
      headers: { authorization: `Bearer ${kioskSecret}` },
    })).status, 403);
    assert.equal((await fetch(`${srv.origin}/api/vault/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${kioskSecret}` },
      body: JSON.stringify(sealedInbox),
    })).status, 201);

    await sseDone;
    assert.match(sseText, /event: ready/);
    assert.match(sseText, /event: meta/);
    assert.match(sseText, /event: inbox/);
  } finally {
    abortSse.abort();
    await sseDone.catch(() => {});
    await srv.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('extractQrPayload, waiting-room PSV1 URLs, URL-wrapped claims and extended pharmacy metadata work together', async () => {
  const store = createSharedMemoryStore();
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
  };
  const FAST_KDF = 310_000;
  const adapter = new MemoryVaultAdapter(store, 'Poste Principal');
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: {
      name: 'Pharmacie Quartier',
      address: '200 Avenue des Pins, Montréal QC H2W 1R9',
      phone: '514-555-0190',
      fax: '514-555-0191',
      email: 'equipe@quartier.example',
      applicantName: 'Dre Claire Tremblay',
      termsVersion: '2026-12-04-v1',
    },
    passphrase: 'pharmacy-url-qr-pass-2026',
    iterations: FAST_KDF,
    modules,
    deviceId: 'ws-url',
    idleTimeoutMs: 0,
  });

  assert.equal(vault.meta.pharmacy.fax, '514-555-0191');
  assert.equal(vault.meta.pharmacy.email, 'equipe@quartier.example');
  assert.equal(vault.meta.pharmacy.applicantName, 'Dre Claire Tremblay');
  assert.equal(vault.meta.pharmacy.termsVersion, '2026-12-04-v1');

  const posterUrl = vault.buildWaitingRoomUrl({ origin: 'http://127.0.0.1:8796' });
  const parsedPoster = new URL(posterUrl);
  assert.equal(parsedPoster.pathname, '/formulaire');
  const posterHash = new URLSearchParams(parsedPoster.hash.slice(1));
  assert.equal(posterHash.get('mode'), 'qr');
  assert.equal(posterHash.get('patient'), '1');
  assert.equal(posterHash.get('v'), vault.meta.vaultId);
  assert.equal(posterHash.get('pn'), 'Pharmacie Quartier');

  const pub = vaultCrypto.decodePublicKeyCompact(posterHash.get('pk'));
  const rawVaultQr = await vaultCrypto.encodeVaultQr(
    { ...SAMPLE_FORM, identity: { ...SAMPLE_FORM.identity, firstName: 'PosterPatient' } },
    pub,
    vault.meta.vaultId,
  );
  const fullVaultQrUrl = `http://127.0.0.1:8796/remise#v=${rawVaultQr}`;

  const pinQr = await vaultCrypto.encodePinQr(
    { ...SAMPLE_FORM, identity: { ...SAMPLE_FORM.identity, firstName: 'DomicilePatient' } },
    { pin: '246810', iterations: FAST_KDF },
  );
  const fullPinQrUrl = `http://127.0.0.1:8796/remise#q=${pinQr.payload}`;
  const relayHex = 'a'.repeat(64);
  const fullRelayUrl = `https://pharmasoins.ca/remise#r=${relayHex}`;

  assert.equal(vaultCrypto.extractQrPayload(rawVaultQr), rawVaultQr);
  assert.equal(vaultCrypto.extractQrPayload(fullVaultQrUrl), rawVaultQr);
  assert.equal(vaultCrypto.extractQrPayload(`#v=${rawVaultQr}`), rawVaultQr);
  assert.equal(vaultCrypto.extractQrPayload(pinQr.payload), pinQr.payload);
  assert.equal(vaultCrypto.extractQrPayload(fullPinQrUrl), pinQr.payload);
  assert.equal(vaultCrypto.extractQrPayload(`#q=${pinQr.payload}`), pinQr.payload);
  assert.equal(vaultCrypto.extractQrPayload(fullRelayUrl), relayHex);
  // Quebec French Canadian (fr-CA) keyboard-wedge mangling (`://` -> `:ÉÉ`, `/remise#` -> `Éremise/`), `%3A`, and Caps Lock inversion.
  const swapCase = (s) => s.replace(/[A-Za-z]/g, (c) => (c <= 'Z' ? c.toLowerCase() : c.toUpperCase()));
  assert.equal(vaultCrypto.extractQrPayload(`https:ÉÉpharmasoins.caÉremise/q=${pinQr.payload}`), pinQr.payload);
  assert.equal(vaultCrypto.extractQrPayload(`https:éépharmasoins.caéremise/v=${rawVaultQr}`), rawVaultQr);
  assert.equal(vaultCrypto.extractQrPayload(`https:ÉÉpharmasoins.caÉremise/r=${relayHex}`), relayHex);
  assert.equal(vaultCrypto.extractQrPayload(`https://pharmasoins.ca/remise#q=${pinQr.payload.replace(':', '%3A')}`), pinQr.payload);
  assert.equal(vaultCrypto.extractQrPayload(`https:ÉÉpharmasoins.caÉremise/v=${rawVaultQr.replace(':', '%3A')}`), rawVaultQr);
  assert.equal(vaultCrypto.extractQrPayload(swapCase(fullPinQrUrl)), pinQr.payload);
  assert.equal(vaultCrypto.extractQrPayload(swapCase(rawVaultQr)), rawVaultQr);
  assert.equal(vaultCrypto.extractQrPayload('PSQ1:bad:colon'), '');
  assert.equal(vaultCrypto.extractQrPayload('#q=PSQ1:bad:colon'), '');
  assert.equal(vaultCrypto.extractQrPayload('not-a-qr'), '');

  assert.equal(vaultCrypto.parseQrPayloadKind(fullPinQrUrl), 'pin-qr');
  assert.equal(vaultCrypto.parseQrPayloadKind(fullVaultQrUrl), 'vault-qr');
  assert.equal(vaultCrypto.parseQrPayloadKind(fullRelayUrl), 'relay-ref');
  assert.equal(vaultCrypto.parseQrPayloadKind('not-a-qr'), 'unknown');

  const claimPin = await vault.dispatch('pharmacy-claim', { ref: fullPinQrUrl, pin: '246810', confirm: true });
  assert.equal(claimPin.ok, true);
  assert.equal(vault.cases.get(claimPin.id)?.form?.identity?.firstName, 'DomicilePatient');

  const dedupPin = await vault.dispatch('pharmacy-claim', { ref: pinQr.payload, pin: '246810', confirm: true });
  assert.equal(dedupPin.id, claimPin.id);
  assert.equal(vault.cases.size, 1);

  const claimPoster = await vault.dispatch('pharmacy-claim', { ref: fullVaultQrUrl, confirm: true });
  assert.equal(claimPoster.ok, true);
  assert.equal(vault.cases.get(claimPoster.id)?.form?.identity?.firstName, 'PosterPatient');
  assert.equal(vault.cases.size, 2);

  vault.lock('test');
});

test('PharmacyVault syncs editable pharmacy profile, RAMQ-only follow-ups, and encrypted vaccination state across workstations', async () => {
  const store = createSharedMemoryStore();
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
    vaccDomain,
  };
  const FAST_KDF = 310_000;
  const adapterA = new MemoryVaultAdapter(store, 'Poste A');
  const adapterB = new MemoryVaultAdapter(store, 'Poste B');

  const { vault: vaultA } = await PharmacyVault.create({
    adapter: adapterA,
    pharmacy: {
      name: 'Pharmacie Vacc Vault',
      street: '10 Rue Principale',
      city: 'Montréal',
      province: 'QC',
      postalCode: 'H2X 1A1',
      phone: '514-555-0140',
      email: 'vacc@quartier.example',
      applicantName: 'Dre Alice Vault',
    },
    passphrase: 'vault-vacc-pass-2026',
    iterations: FAST_KDF,
    modules,
    deviceId: 'ws-vacc-a',
    idleTimeoutMs: 0,
  });

  const vaultB = await PharmacyVault.unlock({
    adapter: adapterB,
    secret: 'vault-vacc-pass-2026',
    modules,
    deviceId: 'ws-vacc-b',
    idleTimeoutMs: 0,
  });

  // 1. Editable profile syncs to workstation B.
  const profGet = await vaultA.dispatch('pharmacy-profile');
  assert.equal(profGet.ok, true);
  assert.equal(profGet.pharmacy.name, 'Pharmacie Vacc Vault');
  const profSave = await vaultA.dispatch('pharmacy-profile', {
    ...profGet.pharmacy,
    name: 'Pharmacie Éditée Vault',
    fax: '5145550141',
    postalCode: 'h3b 2y5',
  });
  assert.equal(profSave.ok, true);
  assert.equal(profSave.pharmacy.postalCode, 'H3B 2Y5');

  await vaultB.syncNow();
  assert.equal((await vaultB.dispatch('pharmacy-profile')).pharmacy.name, 'Pharmacie Éditée Vault');

  // 2. RAMQ-only follow-up succeeds without name/phone.
  const ramqFu = await vaultA.dispatch('pharmacy-followup-create', {
    ramq: 'VAUL90010101',
    rxNumber: 'RX-901',
    urgency: 'semi-urgent',
    firstDueOn: '2026-12-15',
    plannedCount: 1,
  });
  assert.equal(ramqFu.ok, true);
  assert.equal(ramqFu.followUps[0].patientRamq, 'VAUL90010101');

  // 3. Vaccination workflow sync + conflict + encrypted backup/restore across workstations.
  assert.equal((await vaultA.dispatch('pharmacy-vaccination-backup-status')).configured, true);
  const bootA = await vaultA.dispatch('pharmacy-vaccination-bootstrap');
  assert.equal(bootA.ok, true);

  const setSave = await vaultA.dispatch('pharmacy-vaccination-settings', {
    settings: {
      pharmacistName: 'Dr Vault Vacc',
      licenseNumber: '554433',
      vaccineLots: [{ id: 'lot-v1', vaccine: 'zona', product: '', lot: 'SHING-26', current: true, active: true }],
    },
    baseUpdatedAt: bootA.settingsUpdatedAt,
  });
  assert.equal(setSave.ok, true);

  const apptSave = await vaultA.dispatch('pharmacy-vaccination-appointment-save', {
    id: 'appt-v1',
    baseRevision: 0,
    appointment: {
      id: 'appt-v1',
      date: '2026-12-16',
      time: '09:30',
      name: 'Patient Vault Vacc',
      phone: '514-555-0166',
      ramq: 'VPVL62020202',
      birthDate: '1962-02-02',
      vaccines: { zona: true },
      vaccineDetails: { shingrixDose: '1' },
      status: 'planifie',
    },
  });
  assert.equal(apptSave.ok, true);

  const stale = await vaultA.dispatch('pharmacy-vaccination-appointment-save', {
    id: 'appt-v1',
    baseRevision: 0,
    appointment: { ...apptSave.appointment, status: 'present' },
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'conflict');

  const secondDose = await vaultA.dispatch('pharmacy-vaccination-shingrix-second', {
    id: 'appt-v1',
    baseRevision: 1,
  });
  assert.equal(secondDose.ok, true);

  await vaultB.syncNow();
  const bootB = await vaultB.dispatch('pharmacy-vaccination-bootstrap');
  assert.equal(bootB.settings.pharmacistName, 'Dr Vault Vacc');
  assert.equal(bootB.appointments.length, 2);

  // Encrypted backup export & replace-restore on Workstation A propagates to B.
  const exported = await vaultA.dispatch('pharmacy-vaccination-backup-export', {});
  assert.equal(exported.ok, true);
  assert.equal(exported.envelope.format, 'pharmasoins-vaccination-encrypted');

  assert.equal((await vaultA.dispatch('pharmacy-vaccination-appointment-delete', {
    id: secondDose.appointment.id,
    baseRevision: secondDose.appointment.revision,
  })).ok, true);

  const restored = await vaultA.dispatch('pharmacy-vaccination-backup-restore', {
    envelope: exported.envelope,
    confirm: true,
    replace: true,
  });
  assert.equal(restored.ok, true);

  await vaultB.syncNow();
  assert.equal((await vaultB.dispatch('pharmacy-vaccination-bootstrap')).appointments.length, 2);

  // 4. RAMQ+phone case creation (cou intent + dynamicQa), calcOnly treatedHta non-completion, and follow-up by id/caseCode.
  const ramqOnlyCase = await vaultA.dispatch('pharmacy-case-create', {
    intent: 'cou',
    urgency: 'urgent',
    ramq: 'VAUL91020304',
    phone: '5145550177',
    reason: 'Douleur cervicale aiguë',
    answers: {
      dynamicQa: [
        { id: 'cou_trauma', question: 'Traumatisme récent?', answer: 'no' },
        { id: 'cou_intensity', question: 'Intensité?', answer: '7' },
      ],
    },
  });
  assert.equal(ramqOnlyCase.ok, true);
  const ramqCasesList = await vaultA.dispatch('pharmacy-cases');
  const ramqOnlySummary = ramqCasesList.cases.find((item) => item.id === ramqOnlyCase.id);
  assert.equal(ramqOnlySummary?.patientName, 'VAUL 9102 0304');
  const ramqOnlyView = await vaultA.dispatch('pharmacy-case', { id: ramqOnlyCase.id });
  assert.equal(ramqOnlyView.ok, true);
  assert.equal(ramqOnlyView.urgency, 'urgent');
  assert.equal(ramqOnlyView.form.intent, 'cou');
  assert.equal(ramqOnlyView.form.answers.dynamicQa.length, 2);

  const calcOnlyEval = await vaultA.dispatch('pharmacy-case-clinical', {
    id: ramqOnlyCase.id,
    evaluation: { treatedHta: true },
    calcOnly: true,
  });
  assert.equal(calcOnlyEval.ok, true);
  const afterCalcEval = await vaultA.dispatch('pharmacy-case', { id: ramqOnlyCase.id });
  assert.equal(afterCalcEval.clinical?.evaluation?.treatedHta, true);
  assert.equal(Boolean(afterCalcEval.workflowSteps?.pharmacist_eval), false);

  const fuById = await vaultA.dispatch('pharmacy-followup-create-by-case', {
    id: ramqOnlyCase.id,
    firstDueOn: '2026-12-18',
    plannedCount: 2,
    intervalDays: 7,
    note: 'Contrôle douleur cervicale',
  });
  assert.equal(fuById.ok, true);
  assert.equal(fuById.followUps.length, 2);
  const afterFu1 = await vaultA.dispatch('pharmacy-case', { id: ramqOnlyCase.id });
  assert.equal(afterFu1.followUps.length, 2);
  assert.equal(Boolean(afterFu1.workflowSteps?.follow_up), true);

  const fuByCode = await vaultA.dispatch('pharmacy-followup-create-by-case', {
    caseCode: ramqOnlyCase.caseCode,
    firstDueOn: '2026-12-20',
    plannedCount: 1,
    note: 'Suivi supplémentaire par code',
  });
  assert.equal(fuByCode.ok, true);
  assert.equal((await vaultA.dispatch('pharmacy-case', { id: ramqOnlyCase.id })).followUps.length, 3);

  vaultA.lock('test');
  vaultB.lock('test');
});

test('PharmacyVault supports optional passwordless direct mode with encrypted recovery-only .psbackup.enc exports', async () => {
  const store = createSharedMemoryStore();
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
    vaccDomain,
  };
  const FAST_KDF = 310_000;
  const adapter = new MemoryVaultAdapter(store, 'Poste Direct');

  const { vault, recoveryKey } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Ouverture Directe', phone: '514-555-0188' },
    passphrase: '',
    accessMode: 'direct',
    acknowledgeDirectOpenRisk: true,
    iterations: FAST_KDF,
    modules,
    idleTimeoutMs: 0,
  });
  assert.equal(vault.meta.accessMode, 'direct');
  assert.match(recoveryKey, /^PS-[A-Z0-9-]+$/);

  await vault.dispatch('pharmacy-case-create', {
    intent: 'consultation',
    urgency: 'non-urgent',
    firstName: 'Claire',
    lastName: 'SansMotDePasse',
    phone: '5145550170',
    ramq: 'SANC88020300',
    reason: 'Renouvellement sans mot de passe',
  });

  // Quick backup strips unauthenticated directKey/directWrap so external restore ALWAYS needs VMK or recovery key PS-…
  const quick = await vault.exportQuickBackup();
  assert.equal(quick.backup.vaultMeta.directKey, undefined);
  assert.equal(quick.backup.vaultMeta.directWrap, undefined);
  assert.equal(quick.backup.vaultMeta.accessMode, 'recovery-only');
  await assert.rejects(() => vaultCrypto.inspectAndOpenBackup(quick.backup, ''), /backup-decrypt-failed/);

  const openedInVault = await vault.previewBackup(quick.json, '');
  assert.equal(openedInVault.state.cases.length, 1);

  const openedRecovery = await vaultCrypto.inspectAndOpenBackup(quick.backup, recoveryKey);
  assert.equal(openedRecovery.state.cases[0].form.identity.firstName, 'Claire');

  vault.lock('test');

  // Reopening a direct shared folder requires no passphrase.
  const reopened = await PharmacyVault.unlock({ adapter, secret: '', modules, idleTimeoutMs: 0 });
  assert.equal(reopened.unlockedWith, 'direct');
  assert.equal(reopened.cases.size, 1);

  // Toggle password protection ON, then OFF.
  await reopened.setPasswordProtection({ enabled: true, newPassphrase: 'AddedTeamPassword2026!', iterations: FAST_KDF });
  assert.equal(reopened.meta.accessMode, 'passphrase');
  reopened.lock('test');

  await assert.rejects(() => PharmacyVault.unlock({ adapter, secret: '', modules, idleTimeoutMs: 0 }), /vault-unlock-failed/);
  const lockedOpen = await PharmacyVault.unlock({ adapter, secret: 'AddedTeamPassword2026!', modules, idleTimeoutMs: 0 });
  assert.equal(lockedOpen.unlockedWith, 'passphrase');

  await lockedOpen.setPasswordProtection({ enabled: false, currentSecret: 'AddedTeamPassword2026!', iterations: FAST_KDF });
  assert.equal(lockedOpen.meta.accessMode, 'direct');
  lockedOpen.lock('test');

  const directAgain = await PharmacyVault.unlock({ adapter, secret: '', modules, idleTimeoutMs: 0 });
  assert.equal(directAgain.unlockedWith, 'direct');
  directAgain.lock('test');

  // Restoring a direct-mode backup onto a brand-new adapter with recoveryKey works without a new passphrase.
  const freshStore = createSharedMemoryStore();
  const freshAdapter = new MemoryVaultAdapter(freshStore, 'Nouveau Poste');
  const bootstrapped = await PharmacyVault.bootstrapFromBackup({
    adapter: freshAdapter,
    jsonText: quick.json,
    secret: recoveryKey,
    modules,
    idleTimeoutMs: 0,
  });
  assert.equal(bootstrapped.vault.meta.accessMode, 'direct');
  assert.equal(bootstrapped.vault.cases.size, 1);
  bootstrapped.vault.lock('test');
});

test('PharmacyVault imports legacy reclamacie-vaccination JSON (small & >600 KB big logs) locally, enforces security boundaries, and syncs over Memory & LAN Vault', async () => {
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
    vaccDomain,
  };
  const FAST_KDF = 310_000;
  const store = createSharedMemoryStore();
  const adapterA = new MemoryVaultAdapter(store, 'Poste A');
  const adapterB = new MemoryVaultAdapter(store, 'Poste B');
  const pass = 'PharmacieLegacyImport2026!';

  const { vault: vaultA } = await PharmacyVault.create({
    adapter: adapterA,
    pharmacy: { name: 'Pharmacie Migration Test', phone: '514-555-0190' },
    passphrase: pass,
    iterations: FAST_KDF,
    modules,
    idleTimeoutMs: 0,
  });
  const vaultB = await PharmacyVault.unlock({
    adapter: adapterB,
    secret: pass,
    modules,
    idleTimeoutMs: 0,
  });

  // 1. Backup status advertises legacyImportSupported: true in PharmacyVault.
  const status = await vaultA.dispatch('pharmacy-vaccination-backup-status');
  assert.equal(status.ok, true);
  assert.equal(status.configured, true);
  assert.equal(status.legacyImportSupported, true);

  // 2. Realistic synthetic Reclamacie export (v1 arm migration, Shingrix links, deleted 2nd-dose tombstone, manual doses, AS624, lots).
  const legacyPayload = {
    backupType: 'reclamacie-vaccination',
    backupVersion: 1,
    pharmacyId: 'default',
    schemaVersion: 6,
    exportedAt: '2026-12-01T14:30:00.000Z',
    settings: {
      pharmacistName: 'Dr Synthetique Migrateur',
      licenseNumber: '112233',
      vaccineLots: [
        { id: 'lot-flu-1', vaccine: 'grippe', product: 'regulier', lot: 'FLUV-LEG-01', current: true, active: true },
        { id: 'lot-zona-1', vaccine: 'zona', product: '', lot: 'SHING-LEG-02', current: true, active: true },
      ],
    },
    settingsUpdatedAt: '2026-12-01T12:00:00.000Z',
    appointments: [
      {
        id: 'rec-appt-1',
        date: '2026-12-10',
        time: '09:00',
        name: 'Patient Un Fictif',
        phone: '514-555-0111',
        ramq: 'FICU60010101',
        birthDate: '1960-01-01',
        vaccines: { grippe: true, zona: true, hepA: true, dcat: true },
        vaccineDetails: {
          grippeProduct: 'regulier',
          shingrixDose: '1',
          shingrixSecondDoseAppointmentId: 'rec-appt-2',
          doseNumbers: { hepA: '2', dcat: '1' },
          injectionArm: 'BD',
          administeredVaccines: { grippe: true, zona: true },
          vaccineLots: { grippe: 'FLUV-LEG-01', zona: 'SHING-LEG-02' },
          preImmunization: {
            answers: { health: { value: 'oui', details: 'Condition fictive stable' } },
            consent: { informationGiven: true, decision: 'consent', givenBy: 'patient', details: '', witness: '' },
            review: { reviewedAt: '2026-12-01T10:00:00.000Z', pharmacistName: 'Dr Synthetique Migrateur', licenseNumber: '112233', source: 'individual' },
          },
        },
        callNumber: '12',
        status: 'vaccine',
        notes: 'Note clinique synthétique',
        revision: 3,
        createdAt: '2026-11-20T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 'rec-appt-2',
        date: '2027-06-10',
        time: '15:00',
        name: 'Patient Un Fictif',
        phone: '514-555-0111',
        ramq: 'FICU60010101',
        birthDate: '1960-01-01',
        vaccines: { zona: true },
        vaccineDetails: { shingrixDose: '2', shingrixSourceAppointmentId: 'rec-appt-1' },
        status: 'planifie',
        notes: '',
        revision: 1,
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 'rec-appt-3',
        date: '2026-12-11',
        time: '09:03',
        name: 'Patient Deux Fictif',
        phone: '514-555-0112',
        ramq: 'FICD62020202',
        birthDate: '1962-02-02',
        vaccines: { zona: true, covid: true },
        vaccineDetails: { shingrixDose: '1', shingrixSecondDoseAppointmentId: 'rec-appt-3-del' },
        status: 'planifie',
        notes: 'Deuxième dose annulée/supprimée précédemment',
        revision: 2,
      },
    ],
    shingrixLinks: [
      { sourceAppointmentId: 'rec-appt-1', secondDoseAppointmentId: 'rec-appt-2' },
      { sourceAppointmentId: 'rec-appt-3', secondDoseAppointmentId: 'rec-appt-3-del' },
    ],
    interests: [
      {
        id: 'rec-int-1',
        name: 'Attente Fictive',
        phone: '514-555-0113',
        ramq: 'ATTA70030303',
        birthDate: '1970-03-03',
        vaccines: { vrs: true },
        status: 'a_appeler',
        notes: 'Rappeler en après-midi',
        revision: 1,
      },
      {
        id: 'rec-int-2',
        name: 'Patient Deux Fictif',
        phone: '514-555-0112',
        ramq: 'FICD62020202',
        birthDate: '1962-02-02',
        vaccines: { covid: true },
        status: 'planifie',
        appointmentId: 'rec-appt-3',
        revision: 2,
      },
      {
        id: 'rec-int-deleted-appt',
        name: 'Patient Attente Archivee',
        phone: '514-555-0119',
        ramq: 'ARCA65010101',
        birthDate: '1965-01-01',
        vaccines: { zona: true },
        status: 'planifie',
        appointmentId: 'rec-appt-3-del',
        revision: 2,
      },
    ],
    manifest: {
      deletedAppointments: [
        { id: 'rec-appt-3-del', revision: 2, deletedAt: '2026-11-28T15:00:00.000Z' },
      ],
      deletedInterests: [],
    },
  };

  // Preview returns legacy metadata.
  const preview = await vaultA.dispatch('pharmacy-vaccination-backup-restore', {
    envelope: legacyPayload,
    preview: true,
    replace: true,
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.preview, true);
  assert.equal(preview.legacyReclamacie, true);
  assert.equal(preview.sourcePharmacyId, 'default');
  assert.equal(preview.appointments, 3);
  assert.equal(preview.interests, 3);
  assert.equal(preview.vaccineLots, 2);

  // Confirm replace import.
  const imported = await vaultA.dispatch('pharmacy-vaccination-backup-restore', {
    envelope: legacyPayload,
    confirm: true,
    replace: true,
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.legacyReclamacie, true);
  assert.equal(imported.imported, 6);

  const bootAfter = await vaultA.dispatch('pharmacy-vaccination-bootstrap');
  assert.equal(bootAfter.appointments.length, 3);
  assert.equal(bootAfter.interests.length, 3);
  assert.equal(bootAfter.settings.pharmacistName, 'Dr Synthetique Migrateur');
  assert.equal(bootAfter.settings.vaccineLots.length, 2);
  const appt1 = bootAfter.appointments.find((a) => a.id === 'rec-appt-1');
  assert.equal(appt1.vaccineDetails.injectionArmsVersion, 2);
  assert.equal(appt1.vaccineDetails.injectionArms.grippe, 'BD');
  assert.equal(appt1.vaccineDetails.doseNumbers.hepA, '2');
  assert.equal(appt1.vaccineDetails.shingrixSecondDoseAppointmentId, 'rec-appt-2');
  assert.equal(appt1.vaccineDetails.preImmunization.answers.health.value, 'oui');
  assert.ok(bootAfter.manifest.deletedAppointments.some((d) => d.id === 'rec-appt-3-del'));
  assert.ok(bootAfter.interests.some((i) => i.id === 'rec-int-deleted-appt' && i.status === 'planifie' && i.appointmentId === 'rec-appt-3-del'));

  // Re-export from Pharmasoins and restore round-trip must also preserve deleted-appointment waitlist link.
  const exportedPs = await vaultA.dispatch('pharmacy-vaccination-backup-export');
  assert.equal(exportedPs.ok, true);
  const reImportRes = await vaultA.dispatch('pharmacy-vaccination-backup-restore', {
    envelope: exportedPs.envelope,
    confirm: true,
    replace: true,
  });
  assert.equal(reImportRes.ok, true);
  assert.equal(reImportRes.imported, 6);
  const bootRoundTrip = await vaultA.dispatch('pharmacy-vaccination-bootstrap');
  assert.ok(bootRoundTrip.interests.some((i) => i.id === 'rec-int-deleted-appt' && i.status === 'planifie'));

  // 3. Merge mode preserves higher-revision existing records while importing newer/missing ones.
  const mergePayload = {
    backupType: 'reclamacie-vaccination',
    backupVersion: 1,
    pharmacyId: 'default',
    appointments: [
      {
        id: 'rec-appt-merge-new',
        date: '2026-12-12',
        time: '10:00',
        name: 'Patient Merge Nouveau',
        phone: '514-555-0114',
        ramq: 'MERG80040404',
        birthDate: '1980-04-04',
        vaccines: { covid: true },
        status: 'planifie',
        revision: 1,
      },
    ],
    interests: [],
  };
  const merged = await vaultA.dispatch('pharmacy-vaccination-backup-restore', {
    envelope: mergePayload,
    confirm: true,
    replace: false,
  });
  assert.equal(merged.ok, true);
  assert.equal((await vaultA.dispatch('pharmacy-vaccination-bootstrap')).appointments.length, 4);

  // 4. Security negative tests: cross-pharmacy aipharmagent-vaccination still rejected; malformed legacy rejected atomically.
  const foreignStore = new vaccDomain.VaccinationMemoryStore('other-pharmacy-id');
  foreignStore.putAppointment({
    id: 'for-1', date: '2026-12-15', time: '09:00', name: 'Étranger Fictif', phone: '514-555-0199',
    ramq: 'ETRF90010101', birthDate: '1990-01-01', vaccines: { covid: true }, status: 'planifie',
  }, 'for-1', 0);
  assert.throws(() => new vaccDomain.VaccinationMemoryStore(vaultA.meta.vaultId).validateBackupPayload(
    foreignStore.exportPayload(),
    { allowCrossPharmacy: true },
  ), /autre pharmacie/i);

  const badLegacyInvalidSlug = { ...legacyPayload, pharmacyId: 'bad pharmacy!' };
  const errBadSlug = await vaultA.dispatch('pharmacy-vaccination-backup-restore', {
    envelope: badLegacyInvalidSlug, preview: true, replace: true,
  });
  assert.equal(errBadSlug.ok, false);
  assert.equal(errBadSlug.code, 'bad_request');

  const badLegacyDup = {
    ...mergePayload,
    appointments: [mergePayload.appointments[0], mergePayload.appointments[0]],
  };
  const errDup = await vaultA.dispatch('pharmacy-vaccination-backup-restore', {
    envelope: badLegacyDup, confirm: true, replace: true,
  });
  assert.equal(errDup.ok, false);
  assert.equal(errDup.code, 'bad_request');
  assert.equal((await vaultA.dispatch('pharmacy-vaccination-bootstrap')).appointments.length, 4);

  const badLegacyShingrix = {
    ...mergePayload,
    shingrixLinks: [{ sourceAppointmentId: 'rec-appt-merge-new', secondDoseAppointmentId: 'missing-id' }],
  };
  const errLink = await vaultA.dispatch('pharmacy-vaccination-backup-restore', {
    envelope: badLegacyShingrix, confirm: true, replace: true,
  });
  assert.equal(errLink.ok, false);
  assert.equal(errLink.code, 'bad_request');
  assert.equal((await vaultA.dispatch('pharmacy-vaccination-bootstrap')).appointments.length, 4);

  const badLegacyMissingApptLink = {
    ...mergePayload,
    interests: [{
      id: 'rec-int-missing-appt',
      name: 'Patient Lien Manquant',
      phone: '514-555-0115',
      ramq: 'LIEM80010101',
      birthDate: '1980-01-01',
      vaccines: { covid: true },
      status: 'planifie',
      appointmentId: 'nonexistent-appt-id',
      revision: 1,
    }],
  };
  const errMissingLink = await vaultA.dispatch('pharmacy-vaccination-backup-restore', {
    envelope: badLegacyMissingApptLink, confirm: true, replace: true,
  });
  assert.equal(errMissingLink.ok, false);
  assert.equal(errMissingLink.code, 'bad_request');
  assert.match(errMissingLink.message, /rendez-vous lié introuvable/i);
  assert.equal((await vaultA.dispatch('pharmacy-vaccination-bootstrap')).appointments.length, 4);

  // 5. Large-log (>600 KB, 1200 appts + 150 interests) + concurrent consultation on Workstation B.
  await vaultB.syncNow();
  const concurrentCase = await vaultB.dispatch('pharmacy-case-create', {
    intent: 'consultation',
    urgency: 'non-urgent',
    firstName: 'Concurrence',
    lastName: 'Gardee',
    phone: '514-555-0198',
    ramq: 'CONG85050505',
    reason: 'Consultation parallèle pendant import massif',
  });
  assert.equal(concurrentCase.ok, true);

  const bigAppointments = [];
  for (let i = 0; i < 1200; i += 1) {
    const dayOffset = Math.floor(i / 100);
    const slotIdx = i % 100;
    const totalMinutes = 9 * 60 + slotIdx * 3;
    const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
    const mm = String(totalMinutes % 60).padStart(2, '0');
    const date = `2025-10-${String(1 + dayOffset).padStart(2, '0')}`;
    const letter4 = String.fromCharCode(65 + (i % 26));
    const yy = String(50 + (i % 40)).padStart(2, '0');
    const tail = String(10 + (i % 89)).padStart(2, '0');
    bigAppointments.push({
      id: `big-appt-${i}`,
      date,
      time: `${hh}:${mm}`,
      name: `Patient GrandLog ${i}`,
      phone: `514-555-${String(1000 + (i % 9000)).slice(-4)}`,
      ramq: `BIG${letter4}${yy}0101${tail}`,
      birthDate: `19${yy}-01-01`,
      vaccines: { grippe: true, covid: i % 2 === 0 },
      vaccineDetails: {
        grippeProduct: i % 3 === 0 ? 'fluad' : 'regulier',
        administeredVaccines: { grippe: true },
        eligibilityResults: [{ label: 'Grippe', state: 'covered', text: 'Gratuit selon les critères saisis.' }],
        preImmunization: {
          answers: {
            health: { value: 'non', details: '' },
            immunosuppression: { value: 'non', details: '' },
            reactions: { value: 'non', details: '' },
            coagulation: { value: 'non', details: '' },
            bloodProducts: { value: 'non', details: '' },
            pregnancy: { value: 'sans-objet', details: '' },
            maternalBiologics: { value: 'sans-objet', details: '' },
            precautions: { value: 'non', details: '' },
          },
          consent: { informationGiven: true, decision: 'consent', givenBy: 'patient', details: '', witness: '' },
          review: { reviewedAt: '2025-10-15T12:00:00.000Z', pharmacistName: 'Dr Synthetique Migrateur', licenseNumber: '112233', source: 'individual' },
        },
      },
      status: 'vaccine',
      notes: `Note synthétique volume ${i} pour vérifier la taille de l'instantané chiffré et le transfert multi-postes`,
      revision: 1,
    });
  }
  const bigInterests = [];
  for (let i = 0; i < 150; i += 1) {
    const letter4 = String.fromCharCode(65 + (i % 26));
    const yy = String(60 + (i % 30)).padStart(2, '0');
    const tail = String(10 + (i % 89)).padStart(2, '0');
    bigInterests.push({
      id: `big-int-${i}`,
      name: `Attente GrandLog ${i}`,
      phone: `514-555-${String(2000 + (i % 7000)).slice(-4)}`,
      ramq: `INT${letter4}${yy}0202${tail}`,
      birthDate: `19${yy}-02-02`,
      vaccines: { zona: true },
      status: 'a_appeler',
      notes: `Note attente ${i}`,
      revision: 1,
    });
  }
  const bigLegacyPayload = {
    backupType: 'reclamacie-vaccination',
    backupVersion: 1,
    pharmacyId: 'default',
    schemaVersion: 6,
    exportedAt: '2026-12-05T16:00:00.000Z',
    settings: legacyPayload.settings,
    settingsUpdatedAt: '2026-12-05T12:00:00.000Z',
    appointments: bigAppointments,
    interests: bigInterests,
  };
  assert.ok(Buffer.byteLength(JSON.stringify(bigLegacyPayload), 'utf8') > 600 * 1024);

  const eventCountBefore = store.events.size;
  const bigRes = await vaultA.dispatch('pharmacy-vaccination-backup-restore', {
    envelope: bigLegacyPayload,
    confirm: true,
    replace: true,
  });
  assert.equal(bigRes.ok, true);
  assert.equal(bigRes.imported, 1350);

  // Emitted snapshot.restore pointer event must stay tiny (<4 KB) & contain no plaintext PII.
  assert.equal(store.events.size, eventCountBefore + 1);
  const lastEventEntry = [...store.events.values()].at(-1);
  assert.ok(Buffer.byteLength(JSON.stringify(lastEventEntry), 'utf8') < 4096);
  assert.doesNotMatch(JSON.stringify(lastEventEntry), /Patient GrandLog|BIGA50010110/);

  // Encrypted snapshot must stay compressed (<400 KB) & contain no plaintext PII.
  const sealedSnapStr = JSON.stringify(store.snapshot);
  if (typeof CompressionStream === 'function') {
    assert.equal(store.snapshot.compression, 'deflate-raw');
    assert.ok(Buffer.byteLength(sealedSnapStr, 'utf8') < 400_000);
  }
  assert.doesNotMatch(sealedSnapStr, /Patient GrandLog|Attente GrandLog|BIGA50010110/);

  // Sync both workstations and confirm both have all 1200 appts, 150 interests, AND Workstation B's concurrent consultation!
  await vaultB.syncNow();
  await vaultA.syncNow();
  const bootBigA = await vaultA.dispatch('pharmacy-vaccination-bootstrap');
  const bootBigB = await vaultB.dispatch('pharmacy-vaccination-bootstrap');
  assert.equal(bootBigA.appointments.length, 1200);
  assert.equal(bootBigA.interests.length, 150);
  assert.equal(bootBigB.appointments.length, 1200);
  assert.equal(bootBigB.interests.length, 150);
  assert.equal((await vaultA.dispatch('pharmacy-cases')).cases.some((c) => c.id === concurrentCase.id), true);
  assert.equal((await vaultB.dispatch('pharmacy-cases')).cases.some((c) => c.id === concurrentCase.id), true);

  vaultA.lock('test');
  vaultB.lock('test');

  // 6. Live LAN Vault Server integration test with the >600 KB payload across two LanVaultAdapter clients.
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lan-vacc-legacy-'));
  const distDir = path.join(tmpDir, 'dist');
  const vaultDir = path.join(tmpDir, 'vault');
  buildPages({ outDir: distDir });
  const srv = await startVaultServer({ dir: vaultDir, distDir, port: 0, host: '127.0.0.1' });
  try {
    const lanA = new LanVaultAdapter({ baseUrl: srv.origin, label: 'LAN A', workstationToken: srv.workstationToken });
    const lanB = new LanVaultAdapter({ baseUrl: srv.origin, label: 'LAN B', workstationToken: srv.workstationToken });
    const { vault: lvA } = await PharmacyVault.create({
      adapter: lanA,
      pharmacy: { name: 'Pharmacie LAN Vaccination', phone: '514-555-0191' },
      passphrase: pass,
      iterations: FAST_KDF,
      modules,
      idleTimeoutMs: 0,
    });
    const lvB = await PharmacyVault.unlock({
      adapter: lanB,
      secret: pass,
      modules,
      idleTimeoutMs: 0,
    });
    const lanBigRes = await lvA.dispatch('pharmacy-vaccination-backup-restore', {
      envelope: bigLegacyPayload,
      confirm: true,
      replace: true,
    });
    assert.equal(lanBigRes.ok, true);
    assert.equal(lanBigRes.imported, 1350);

    await lvB.syncNow();
    const lvBBoot = await lvB.dispatch('pharmacy-vaccination-bootstrap');
    assert.equal(lvBBoot.appointments.length, 1200);
    assert.equal(lvBBoot.interests.length, 150);
    lvA.lock('test');
    lvB.lock('test');
  } finally {
    await srv.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Wave 3A: direct-mode unwrap refuses explicit wrong secret and LAN Vault omits HSTS and validates /api/ai/translate', async () => {
  const created = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie Directe' },
    passphrase: '',
    accessMode: 'direct',
    acknowledgeDirectOpenRisk: true,
  });
  await assert.rejects(
    () => vaultCrypto.unlockVaultMeta(created.meta, 'wrong-passphrase-2026'),
    /vault-unlock-failed/,
  );
  const cleanDirect = await vaultCrypto.unlockVaultMeta(created.meta, '');
  assert.equal(cleanDirect.unlockedWith, 'direct');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ps-lan-wave3a-'));
  const vaultDir = path.join(tmpDir, 'vault');
  const distDir = path.join(tmpDir, 'dist');
  buildPages({ outDir: distDir });
  const srv = await startVaultServer({ dir: vaultDir, distDir, port: 0, host: '127.0.0.1' });
  try {
    const dlGet = await fetch(`${srv.origin}/api/direct-link`);
    assert.equal(dlGet.status, 200);
    assert.equal(dlGet.headers.get('strict-transport-security'), null);

    for (const legacyPath of ['/staff', '/staff.html', '/equipe', '/equipe.html']) {
      const redir = await fetch(`${srv.origin}${legacyPath}`, { redirect: 'manual' });
      assert.equal(redir.status, 308, `${legacyPath} should redirect`);
      assert.equal(redir.headers.get('location'), '/professionnel', `${legacyPath} -> /professionnel`);
    }

    const trGet = await fetch(`${srv.origin}/api/ai/translate`);
    assert.equal(trGet.status, 405);
    assert.equal(trGet.headers.get('strict-transport-security'), null);

    const trBadLocale = await fetch(`${srv.origin}/api/ai/translate`, {
      method: 'POST',
      headers: { origin: srv.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ targetLocale: 'es', motif: 'Mal de gorge' }),
    });
    assert.equal(trBadLocale.status, 400);
    assert.equal((await trBadLocale.json()).code, 'locale-invalid');
    assert.equal(trBadLocale.headers.get('strict-transport-security'), null);
  } finally {
    await srv.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('PharmacyVault persists transferRequester, timesheet, and posterLabel across sync, reopen, and backup', async () => {
  const store = createSharedMemoryStore();
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const pass = 'tools-vault-sync-2026';
  const FAST_KDF = 310_000;
  const adapterA = new MemoryVaultAdapter(store, 'Poste A');
  const adapterB = new MemoryVaultAdapter(store, 'Poste B');

  const { vault: vaultA } = await PharmacyVault.create({
    adapter: adapterA,
    pharmacy: { name: 'Pharmacie Outils', phone: '514-555-0144' },
    passphrase: pass,
    iterations: FAST_KDF,
    modules,
    deviceId: 'ws-a',
    idleTimeoutMs: 0,
  });
  const vaultB = await PharmacyVault.unlock({
    adapter: adapterB,
    secret: pass,
    modules,
    deviceId: 'ws-b',
    idleTimeoutMs: 0,
  });

  const saved = await vaultA.dispatch('pharmacy-tools-save', {
    transferRequester: {
      pharmacyName: 'Pharmacie Outils Requérante',
      address: '100 Rue Principale, Québec QC G1R 1A1',
      phone: '418-555-0101',
      fax: '418-555-0102',
      pharmacistName: 'Marc Tremblay',
      licenseNumber: '123456',
      pharmacists: [
        { id: 'ph-1', name: 'Marc Tremblay', licenseNumber: '123456' },
        { id: 'ph-2', name: 'Dre Sophie Gagnon', licenseNumber: '204567' },
        { name: 'marc tremblay', licenseNumber: '123456' },
      ],
    },
    timesheet: {
      pharmacyName: 'Horaire Pharmacie Outils',
      employees: ['Alice', 'Bob'],
    },
    posterLabel: 'Pharmacie Personnalisée',
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.tools.transferRequester.pharmacists.length, 2, 'deduplicates saved pharmacists case-insensitively');

  // Partial update of pharmacy phone must preserve saved pharmacists array.
  const partialSave = await vaultA.dispatch('pharmacy-tools-save', {
    transferRequester: { phone: '418-555-0199' },
  });
  assert.equal(partialSave.tools.transferRequester.pharmacists.length, 2);

  await vaultB.syncNow();
  const gotB = await vaultB.dispatch('pharmacy-tools-get');
  assert.equal(gotB.ok, true);
  assert.equal(gotB.tools.transferRequester.pharmacyName, 'Pharmacie Outils Requérante');
  assert.equal(gotB.tools.transferRequester.licenseNumber, '123456');
  assert.equal(gotB.tools.transferRequester.pharmacists.length, 2);
  assert.equal(gotB.tools.transferRequester.pharmacists[0].name, 'Dre Sophie Gagnon');
  assert.deepEqual(gotB.tools.timesheet.employees, ['Alice', 'Bob']);
  assert.equal(gotB.tools.posterLabel, 'Pharmacie Personnalisée');

  const backupText = await vaultB.exportBackup(pass);
  vaultA.lock('done');
  vaultB.lock('done');

  const freshStore = createSharedMemoryStore();
  const freshAdapter = new MemoryVaultAdapter(freshStore, 'Poste Neuf');
  const { vault: restoredVault } = await PharmacyVault.create({
    adapter: freshAdapter,
    pharmacy: { name: 'Vide' },
    passphrase: pass,
    iterations: FAST_KDF,
    modules,
    idleTimeoutMs: 0,
  });
  await restoredVault.restoreBackup(backupText, pass, { mode: 'replace' });
  const gotRestored = await restoredVault.dispatch('pharmacy-tools-get');
  assert.equal(gotRestored.tools.transferRequester.pharmacyName, 'Pharmacie Outils Requérante');
  assert.equal(gotRestored.tools.transferRequester.pharmacists.length, 2);
  assert.equal(gotRestored.tools.posterLabel, 'Pharmacie Personnalisée');
  assert.deepEqual(gotRestored.tools.timesheet.employees, ['Alice', 'Bob']);
  restoredVault.lock('done');
});

test('PharmacyVault persists multiple named timesheet presets, default shifts, legacy partial updates, sync and backup', async () => {
  const store = createSharedMemoryStore();
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const pass = 'presets-vault-sync-2026';
  const FAST_KDF = 310_000;
  const adapterA = new MemoryVaultAdapter(store, 'Poste A');
  const adapterB = new MemoryVaultAdapter(store, 'Poste B');

  const { vault: vaultA } = await PharmacyVault.create({
    adapter: adapterA,
    pharmacy: { name: 'Pharmacie Presets' },
    passphrase: pass,
    iterations: FAST_KDF,
    modules,
    deviceId: 'ws-a',
    idleTimeoutMs: 0,
  });
  const vaultB = await PharmacyVault.unlock({
    adapter: adapterB,
    secret: pass,
    modules,
    deviceId: 'ws-b',
    idleTimeoutMs: 0,
  });

  const saved = await vaultA.dispatch('pharmacy-tools-save', {
    timesheet: {
      activePresetId: 'pharmaciens',
      presets: [
        {
          id: 'atp',
          name: 'Équipe ATP',
          pharmacyName: 'Pharmacie Presets',
          sheetTitle: 'Horaire ATP',
          employees: ['Alice', 'Bob'],
          defaultShifts: {
            week1: [['8h-16h', '8h-16h', '', '8h-16h', '8h-16h', '']],
            week2: [['8h-16h', '', '8h-16h', '8h-16h', '8h-16h', '9h-17h']],
          },
        },
        {
          id: 'pharmaciens',
          name: 'Pharmaciens',
          pharmacyName: 'Pharmacie Presets',
          sheetTitle: 'Équipe Pharmaciens',
          employees: ['Dr. Marc', 'Dr. Sophie'],
          defaultShifts: {
            week1: [['9h-18h', '9h-18h', '', '', '', '']],
            week2: [['', '', '9h-18h', '9h-18h', '', '']],
          },
        },
      ],
    },
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.tools.timesheet.activePresetId, 'pharmaciens');
  assert.equal(saved.tools.timesheet.presets.length, 2);
  assert.deepEqual(saved.tools.timesheet.employees, ['Dr. Marc', 'Dr. Sophie']);

  // Legacy partial update without presets preserves other presets and updates active preset only
  const partialSave = await vaultA.dispatch('pharmacy-tools-save', {
    timesheet: {
      employees: ['Dr. Marc', 'Dr. Sophie', 'Dr. Éric'],
    },
  });
  assert.equal(partialSave.ok, true);
  assert.equal(partialSave.tools.timesheet.presets.length, 2);
  assert.deepEqual(partialSave.tools.timesheet.employees, ['Dr. Marc', 'Dr. Sophie', 'Dr. Éric']);
  assert.deepEqual(partialSave.tools.timesheet.presets[0].employees, ['Alice', 'Bob']);

  await vaultB.syncNow();
  const gotB = await vaultB.dispatch('pharmacy-tools-get');
  assert.equal(gotB.tools.timesheet.activePresetId, 'pharmaciens');
  assert.equal(gotB.tools.timesheet.presets.length, 2);
  assert.equal(gotB.tools.timesheet.presets[1].sheetTitle, 'Équipe Pharmaciens');
  assert.equal(gotB.tools.timesheet.presets[0].defaultShifts.week1[0][0], '8h-16h');

  const backupText = await vaultB.exportBackup(pass);
  vaultA.lock('done');
  vaultB.lock('done');

  const freshStore = createSharedMemoryStore();
  const freshAdapter = new MemoryVaultAdapter(freshStore, 'Poste Neuf');
  const { vault: restoredVault } = await PharmacyVault.create({
    adapter: freshAdapter,
    pharmacy: { name: 'Vide' },
    passphrase: pass,
    iterations: FAST_KDF,
    modules,
    idleTimeoutMs: 0,
  });
  await restoredVault.restoreBackup(backupText, pass, { mode: 'replace' });
  const gotRestored = await restoredVault.dispatch('pharmacy-tools-get');
  assert.equal(gotRestored.tools.timesheet.presets.length, 2);
  assert.equal(gotRestored.tools.timesheet.presets[1].name, 'Pharmaciens');
  assert.deepEqual(gotRestored.tools.timesheet.employees, ['Dr. Marc', 'Dr. Sophie', 'Dr. Éric']);
  restoredVault.lock('done');
});

test('PharmacyVault stores pharmacy-uploaded toolbox references in the encrypted sync folder', async () => {
  const store = createSharedMemoryStore();
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const pass = 'tools-references-2026';
  const FAST_KDF = 310_000;
  const adapterA = new MemoryVaultAdapter(store, 'Poste A');
  const adapterB = new MemoryVaultAdapter(store, 'Poste B');
  const { vault: vaultA } = await PharmacyVault.create({
    adapter: adapterA,
    pharmacy: { name: 'Pharmacie Références' },
    passphrase: pass,
    iterations: FAST_KDF,
    modules,
    deviceId: 'ref-a',
    idleTimeoutMs: 0,
  });
  const vaultB = await PharmacyVault.unlock({
    adapter: adapterB,
    secret: pass,
    modules,
    deviceId: 'ref-b',
    idleTimeoutMs: 0,
  });

  const dataUrl = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 synthetic').toString('base64')}`;
  const added = await vaultA.dispatch('pharmacy-reference-add', {
    title: 'Protocole interne strep',
    authority: 'Équipe clinique',
    summary: 'Repère maison',
    fileName: 'strep.pdf',
    mimeType: 'application/pdf',
    dataUrl,
  });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.reference.title, 'Protocole interne strep');

  const listed = await vaultA.dispatch('pharmacy-references');
  assert.equal(listed.ok, true);
  assert.equal(listed.references.length, 1);
  assert.equal(listed.references[0].hasFile, true);
  assert.equal(Object.hasOwn(listed.references[0], 'dataUrl'), false, 'list must not return file bytes');

  await vaultB.syncNow();
  const listedB = await vaultB.dispatch('pharmacy-references');
  assert.equal(listedB.references.length, 1);
  const fileB = await vaultB.dispatch('pharmacy-reference-file', { id: listedB.references[0].id });
  assert.equal(fileB.ok, true);
  assert.equal(fileB.mimeType, 'application/pdf');
  assert.equal(fileB.dataUrl, dataUrl);

  const removed = await vaultA.dispatch('pharmacy-reference-remove', { id: listed.references[0].id });
  assert.equal(removed.ok, true);
  const after = await vaultA.dispatch('pharmacy-references');
  assert.equal(after.references.length, 0);
  vaultA.lock('done');
  vaultB.lock('done');
});

test('PharmacyVault stores the patient status capability and publishes an encrypted status projection', async () => {
  const store = createSharedMemoryStore();
  const published = [];
  const fakeClient = {
    async publishStatus(submissionId, envelope) {
      published.push({ submissionId, envelope });
      return true;
    },
  };
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
    vaccDomain,
  };
  const adapter = new MemoryVaultAdapter(store, 'Poste Statut');
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Statut' },
    passphrase: '',
    accessMode: 'direct',
    acknowledgeDirectOpenRisk: true,
    iterations: 310_000,
    modules,
    publicInboxClient: fakeClient,
    idleTimeoutMs: 0,
  });

  const pubJwk = vault.meta.inboxIdentity.publicJwk;
  const submissionId = 'c3'.repeat(16);
  const statusKey = vaultCrypto.createPublicStatusKey();
  const statusAuth = await vaultCrypto.publicStatusAuth(statusKey);
  const envelope = await vaultCrypto.sealInboxSubmission(pubJwk, vault.meta.vaultId, {
    submissionId,
    statusKey,
    statusAuth,
    form: {
      version: 1,
      locale: 'fr',
      identity: { firstName: 'Lina', lastName: 'Statut', phone: '5145550333' },
      answers: { reason: 'Suivi de statut' },
    },
    approach: 'web',
  });

  const received = [];
  assert.equal(await vault._ingestSealedSubmission(envelope, received), true);
  const caseId = [...vault.cases.keys()][0];
  const created = vault.cases.get(caseId);
  assert.equal(created.publicStatus.key, statusKey);

  published.length = 0;
  await vault.dispatch('pharmacy-state', { id: caseId, status: 'done' });
  vault._statusPublishAt?.clear();
  assert.equal(await vault.publishCaseStatus(vault.cases.get(caseId)), true);
  const last = published[published.length - 1];
  assert.equal(last.submissionId, submissionId);
  const opened = await vaultCrypto.openPublicStatus(statusKey, submissionId, last.envelope);
  assert.equal(opened.state, 'done');
  assert.equal(opened.workflowSteps.completed, true);
  assert.equal(Object.hasOwn(last.envelope, 'state'), false, 'relay envelope must be ciphertext only');

  // A case created manually has no patient capability and must never publish.
  const manual = await vault.dispatch('pharmacy-case-create', {
    firstName: 'Sans', lastName: 'Capacité', phone: '5145550444', approach: 'counter',
  });
  assert.equal(manual.ok, true);
  published.length = 0;
  vault._statusPublishAt?.clear();
  await vault.publishCaseStatus(vault.cases.get(manual.id));
  assert.equal(published.length, 0);
  vault.lock('done');
});

test('PharmacyVault polls PublicInboxClient, deletes server ciphertext, deduplicates with PSV1: backup QR both ways, and respects offlineOnly', async () => {
  resetPagesRateLimits();
  const store = createSharedMemoryStore();
  const remoteStore = createMemoryRemoteVaultStore();
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
    vaccDomain,
  };
  const baseUrl = 'http://127.0.0.1:8796';
  const fetcher = async (url, init = {}) => {
    const req = new Request(url, {
      method: init.method || 'GET',
      headers: { origin: baseUrl, ...(init.headers ?? {}) },
      body: init.body,
    });
    return handleRemoteVaultRequest(req, {}, { store: remoteStore });
  };

  const publicInboxClient = new PublicInboxClient({ baseUrl, fetchImpl: fetcher });
  const adapter = new MemoryVaultAdapter(store, 'Poste Comptoir');
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Inbox Live' },
    passphrase: '',
    accessMode: 'direct',
    acknowledgeDirectOpenRisk: true,
    iterations: 310_000,
    modules,
    publicInboxClient,
    idleTimeoutMs: 0,
  });

  const pubJwk = vault.meta.inboxIdentity.publicJwk;
  const compactPk = vaultCrypto.encodePublicKeyCompact(pubJwk);
  const mailboxId = await vaultCrypto.computePublicInboxMailboxId(vault.meta.vaultId, compactPk);

  // Direction A: Online submit -> automatic poll & server delete -> claiming backup PSV1: deduplicates.
  const sid1 = 'a1'.repeat(16);
  const statusKey1 = vaultCrypto.createPublicStatusKey();
  const statusAuth1 = await vaultCrypto.publicStatusAuth(statusKey1);
  const sampleForm1 = {
    version: 1,
    locale: 'fr',
    intent: 'consultation',
    identity: { firstName: 'Nadia', lastName: 'AutoInbox', phone: '5145550111', ramq: 'AUTN90010100' },
    answers: { reason: 'Toux persistante' },
  };
  const env1 = await vaultCrypto.sealInboxSubmission(pubJwk, vault.meta.vaultId, {
    submissionId: sid1,
    statusKey: statusKey1,
    statusAuth: statusAuth1,
    form: sampleForm1,
    approach: 'web',
  });
  const qr1 = await vaultCrypto.encodeVaultQr(sampleForm1, pubJwk, vault.meta.vaultId, { submissionId: sid1 });

  // Pharmacy opens its dashboard & authenticates its mailbox via ECDH PoP before accepting public drops (P0-3).
  vault._lastPublicInboxPollAt = 0;
  await vault.syncNow({ forceCloud: true });

  const subRes1 = await fetcher(`${baseUrl}/api/remote-vault/public-inbox/submit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ vaultId: vault.meta.vaultId, pk: compactPk, statusAuth: statusAuth1, envelope: env1 }),
  });
  assert.equal(subRes1.status, 201);

  vault._lastPublicInboxPollAt = 0;
  const syncRes = await vault.syncNow();
  assert.equal(syncRes.received.length, 1);
  assert.equal(vault.cases.size, 1);
  assert.equal((await remoteStore.listBlobs({ vaultId: mailboxId, kind: 'public_inbox' })).length, 0);

  const ingestedCase = [...vault.cases.values()].find((c) => c.submissionId === sid1);
  assert.equal(ingestedCase.publicStatus.key, statusKey1, 'patient status capability is stored privately');
  await vault.dispatch('pharmacy-state', { id: ingestedCase.id, status: 'done' });
  vault._statusPublishAt?.clear();
  assert.equal(await vault.publishCaseStatus(vault.cases.get(ingestedCase.id)), true);
  const statusReadRes = await fetcher(
    `${baseUrl}/api/remote-vault/public-inbox/status/${mailboxId}/${sid1}?auth=${statusAuth1}`,
    { method: 'GET' },
  );
  assert.equal(statusReadRes.status, 200);
  const statusReadJson = await statusReadRes.json();
  const openedStatus = await vaultCrypto.openPublicStatus(statusKey1, sid1, statusReadJson.envelope);
  assert.equal(openedStatus.state, 'done');
  assert.equal(openedStatus.workflowSteps.completed, true);

  const dupClaim = await vault.dispatch('pharmacy-claim', { ref: qr1 });
  assert.equal(dupClaim.ok, true);
  assert.equal(vault.cases.size, 1, 'backup PSV1: claim must deduplicate against online-ingested case');

  // Direction B: Claim offline PSV1: FIRST -> later online drop with same submissionId deduplicates & deletes blob.
  const sid2 = 'b2'.repeat(16);
  const sampleForm2 = {
    version: 1,
    locale: 'fr',
    intent: 'consultation',
    identity: { firstName: 'Marc', lastName: 'QrDabord', phone: '5145550222', ramq: 'QRDM85020200' },
    answers: { reason: 'Éruption cutanée' },
  };
  const qr2 = await vaultCrypto.encodeVaultQr(sampleForm2, pubJwk, vault.meta.vaultId, { submissionId: sid2 });
  const env2 = await vaultCrypto.sealInboxSubmission(pubJwk, vault.meta.vaultId, {
    submissionId: sid2,
    form: sampleForm2,
    approach: 'web',
  });

  const firstQrClaim = await vault.dispatch('pharmacy-claim', { ref: qr2 });
  assert.equal(firstQrClaim.ok, true);
  assert.equal(vault.cases.size, 2);

  await fetcher(`${baseUrl}/api/remote-vault/public-inbox/submit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ vaultId: vault.meta.vaultId, pk: compactPk, envelope: env2 }),
  });
  vault._lastPublicInboxPollAt = 0;
  const syncDupRes = await vault.syncNow();
  assert.equal(syncDupRes.received.length, 0);
  assert.equal(vault.cases.size, 2, 'online drop sharing submissionId must not duplicate QR-claimed case');
  assert.equal((await remoteStore.listBlobs({ vaultId: mailboxId, kind: 'public_inbox' })).length, 0);

  // Strict offline mode sets &offline=1 on waiting-room URL and suppresses public inbox polling.
  await vault.configureKiosk({ enabled: false, mode: 'qr', offlineOnly: true });
  assert.match(vault.buildWaitingRoomUrl({ origin: 'https://pharmasoins.ca' }), /offline=1/);
  const sid3 = 'c3'.repeat(16);
  const env3 = await vaultCrypto.sealInboxSubmission(pubJwk, vault.meta.vaultId, {
    submissionId: sid3,
    form: sampleForm2,
    approach: 'web',
  });
  await fetcher(`${baseUrl}/api/remote-vault/public-inbox/submit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ vaultId: vault.meta.vaultId, pk: compactPk, envelope: env3 }),
  });
  vault._lastPublicInboxPollAt = 0;
  await vault.syncNow();
  assert.equal(vault.cases.size, 2, 'offlineOnly skips public inbox polling');
  assert.equal((await remoteStore.listBlobs({ vaultId: mailboxId, kind: 'public_inbox' })).length, 1);

  vault.lock('done');
});

test('PublicInboxClient.listMessages uses ?include=envelopes in 1 request without /status preflight and falls back to files', async () => {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const vaultId = 'a'.repeat(32);
  const sampleEnvelope = { v: 1, submissionId: 'd4'.repeat(16), ciphertext: 'abc' };

  const calls = [];
  let mode = 'messages';
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method || 'GET'} ${u.pathname}${u.search}`;
    calls.push(key);
    if (u.pathname.endsWith('/status')) {
      throw new Error('unexpected /status preflight');
    }
    if (u.pathname.endsWith('/public-inbox/challenge')) {
      return new Response(JSON.stringify({ ok: true, challengeId: 'c'.repeat(32), serverEpk: 'epk' }), { status: 200 });
    }
    if (u.pathname.endsWith('/public-inbox/session')) {
      return new Response(JSON.stringify({ ok: true, token: 't'.repeat(64), expiresAt: Date.now() + 3_600_000 }), { status: 200 });
    }
    if (u.pathname.endsWith('/public-inbox/messages')) {
      if (mode === 'messages') {
        return new Response(JSON.stringify({ ok: true, messages: [{ file: 'msg1.inbox.enc', envelope: sampleEnvelope }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, files: ['msg2.inbox.enc'] }), { status: 200 });
    }
    if (u.pathname.endsWith('/public-inbox/messages/msg2.inbox.enc')) {
      return new Response(JSON.stringify({ ok: true, envelope: sampleEnvelope }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };
  const fakeCrypto = {
    encodePublicKeyCompact: () => 'compact-pk',
    computePublicInboxProof: async () => 'proof-hex',
  };
  const client = new PublicInboxClient({ baseUrl: 'https://pharmasoins.example', fetchImpl });
  const authOpts = { vaultId, publicJwk: pubJwk, privateJwk: privJwk, crypto: fakeCrypto };

  const first = await client.listMessages(authOpts);
  assert.equal(first.length, 1);
  assert.equal(first[0].file, 'msg1.inbox.enc');
  assert.deepEqual(first[0].envelope, sampleEnvelope);
  assert.equal(calls.some((c) => c.includes('/status')), false, 'must never call /status preflight');
  assert.deepEqual(calls, [
    'POST /api/remote-vault/public-inbox/challenge',
    'POST /api/remote-vault/public-inbox/session',
    'GET /api/remote-vault/public-inbox/messages?include=envelopes',
  ]);

  calls.length = 0;
  const second = await client.listMessages(authOpts);
  assert.equal(second.length, 1);
  assert.deepEqual(calls, ['GET /api/remote-vault/public-inbox/messages?include=envelopes']);

  calls.length = 0;
  mode = 'files-fallback';
  const fallback = await client.listMessages(authOpts);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].file, 'msg2.inbox.enc');
  assert.deepEqual(calls, [
    'GET /api/remote-vault/public-inbox/messages?include=envelopes',
    'GET /api/remote-vault/public-inbox/messages/msg2.inbox.enc',
  ]);
});

test('PharmacyVault.getCloudPollIntervals scales active -> idle -> deep idle and touchActivity resets even when idleTimeoutMs=0', async () => {
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Comptoir');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Quota' },
    accessMode: 'direct',
    acknowledgeDirectOpenRisk: true,
    iterations: 310_000,
    modules,
    idleTimeoutMs: 0,
  });

  const base = 1_700_000_000_000;
  vault.lastUserInteractionAt = base;
  assert.deepEqual(vault.getCloudPollIntervals(base + 30_000), {
    publicInboxMs: 12_000,
    mirrorMs: 30_000,
    localLoopMs: 3000,
  });
  assert.deepEqual(vault.getCloudPollIntervals(base + 120_000), {
    publicInboxMs: 45_000,
    mirrorMs: 90_000,
    localLoopMs: 10_000,
  });
  assert.deepEqual(vault.getCloudPollIntervals(base + 480_000), {
    publicInboxMs: 120_000,
    mirrorMs: 120_000,
    localLoopMs: 15_000,
  });

  vault.lastUserInteractionAt = Date.now() - 600_000;
  vault.touchActivity();
  assert.equal(vault.getCloudPollIntervals(Date.now()).publicInboxMs, 12_000);
  vault.lock('done');
});

test('HybridMirrorAdapter.syncMirror throttles by minIntervalMs, skips unchanged manifest, syncs on change/force, and pulls remote inbox', async () => {
  const localStore = createSharedMemoryStore();
  const localAdapter = new MemoryVaultAdapter(localStore, 'Local');
  const remoteStore = createSharedMemoryStore();
  const remoteBase = new MemoryVaultAdapter(remoteStore, 'RemoteBacking');
  let remoteEventsUpdatedAt = 1000;
  let remoteDown = false;
  const remoteCalls = [];

  const remoteAdapter = {
    kind: 'remote',
    async readManifest() {
      remoteCalls.push('manifest');
      if (remoteDown) throw new Error('network-down');
      const [events, snap, inbox] = await Promise.all([
        remoteBase.listEventFiles(),
        remoteBase.readLatestSnapshot(),
        remoteBase.listInboxFiles(),
      ]);
      return {
        ok: true,
        updatedAt: remoteEventsUpdatedAt,
        hasSnapshot: Boolean(snap),
        eventCount: events.length,
        inboxCount: inbox.length,
      };
    },
    async readMeta() { remoteCalls.push('readMeta'); return remoteBase.readMeta(); },
    async writeMeta(m) {
      remoteCalls.push('writeMeta');
      if (remoteDown) throw new Error('network-down');
      return remoteBase.writeMeta(m);
    },
    async listEventFiles(m) { remoteCalls.push('listEventFiles'); return remoteBase.listEventFiles(m); },
    async readEventFile(p) { remoteCalls.push('readEventFile'); return remoteBase.readEventFile(p); },
    async writeEventFile(p, o) {
      remoteCalls.push('writeEventFile');
      if (remoteDown) throw new Error('network-down');
      return remoteBase.writeEventFile(p, o);
    },
    async readLatestSnapshot() { remoteCalls.push('readLatestSnapshot'); return remoteBase.readLatestSnapshot(); },
    async writeLatestSnapshot(o) {
      remoteCalls.push('writeLatestSnapshot');
      if (remoteDown) throw new Error('network-down');
      return remoteBase.writeLatestSnapshot(o);
    },
    async listInboxFiles() { remoteCalls.push('listInboxFiles'); return remoteBase.listInboxFiles(); },
    async readInboxFile(n) { remoteCalls.push('readInboxFile'); return remoteBase.readInboxFile(n); },
    async deleteInboxFile(n) {
      remoteCalls.push('deleteInboxFile');
      if (remoteDown) throw new Error('network-down');
      return remoteBase.deleteInboxFile(n);
    },
  };

  const hybrid = new HybridMirrorAdapter({ localAdapter, remoteAdapter });
  assert.equal(hybrid.localReadAdapter, localAdapter);

  // First sync runs manifest + full mirror check.
  const first = await hybrid.syncMirror({ minIntervalMs: 30_000 });
  assert.equal(first.ok, true);
  assert.equal(first.skipped, false);
  assert.ok(remoteCalls.includes('manifest'));
  assert.ok(remoteCalls.includes('listEventFiles'));

  // Within minIntervalMs -> 0 remote calls, skipped: true.
  remoteCalls.length = 0;
  const throttled = await hybrid.syncMirror({ minIntervalMs: 30_000 });
  assert.deepEqual(throttled, { ok: true, skipped: true, pushedEvents: 0, pulledEvents: 0 });
  assert.deepEqual(remoteCalls, []);

  // Past minIntervalMs with unchanged manifest -> 1 manifest call only, skipped: true.
  hybrid._lastMirrorCheckAt = Date.now() - 40_000;
  const cached = await hybrid.syncMirror({ minIntervalMs: 30_000 });
  assert.deepEqual(cached, { ok: true, skipped: true, pushedEvents: 0, pulledEvents: 0 });
  assert.deepEqual(remoteCalls, ['manifest']);

  // force: true bypasses both minIntervalMs and unchanged manifest signature.
  remoteCalls.length = 0;
  const forced = await hybrid.syncMirror({ force: true, minIntervalMs: 30_000 });
  assert.equal(forced.ok, true);
  assert.equal(forced.skipped, false);
  assert.ok(remoteCalls.includes('listEventFiles'));

  // Remote change (new event + remote inbox file) is pulled down to localAdapter.
  await remoteBase.writeEventFile('2026-12/000000000001000_rem_evt1.enc', { ct: 'remote-ev' });
  await remoteBase.writeInboxFile('drop1.inbox.enc', { ct: 'remote-inbox' });
  remoteEventsUpdatedAt = 2000;
  hybrid._lastMirrorCheckAt = Date.now() - 40_000;
  remoteCalls.length = 0;
  const pulled = await hybrid.syncMirror({ minIntervalMs: 30_000 });
  assert.equal(pulled.ok, true);
  assert.equal(pulled.skipped, false);
  assert.equal(pulled.pulledEvents, 1);
  assert.deepEqual(await localAdapter.readEventFile('2026-12/000000000001000_rem_evt1.enc'), { ct: 'remote-ev' });
  assert.deepEqual(await localAdapter.readInboxFile('drop1.inbox.enc'), { ct: 'remote-inbox' });

  // Failed remote write marks _hasPendingLocalPush = true so next syncMirror does not skip even within minIntervalMs.
  remoteDown = true;
  await hybrid.writeEventFile('2026-12/000000000002000_loc_evt2.enc', { ct: 'local-ev' });
  assert.equal(hybrid._hasPendingLocalPush, true);
  assert.equal(hybrid.remoteState, 'offline');
  remoteDown = false;
  const pushed = await hybrid.syncMirror({ minIntervalMs: 30_000 });
  assert.equal(pushed.ok, true);
  assert.equal(pushed.pushedEvents, 1);
  assert.equal(hybrid._hasPendingLocalPush, false);
  assert.deepEqual(await remoteBase.readEventFile('2026-12/000000000002000_loc_evt2.enc'), { ct: 'local-ev' });
});

test('syncNow({ background: true }) tags onStatus, respects publicInboxMs cooldown unless forceCloud, and coordinates via VaultTabLeader', async () => {
  const localStore = createSharedMemoryStore();
  const localAdapter = new MemoryVaultAdapter(localStore, 'Local');
  const remoteStore = createSharedMemoryStore();
  const remoteBase = new MemoryVaultAdapter(remoteStore, 'Remote');
  const remoteAdapter = {
    kind: 'remote',
    async readManifest() {
      const [events, snap, inbox] = await Promise.all([
        remoteBase.listEventFiles(),
        remoteBase.readLatestSnapshot(),
        remoteBase.listInboxFiles(),
      ]);
      return { ok: true, updatedAt: 1, hasSnapshot: Boolean(snap), eventCount: events.length, inboxCount: inbox.length };
    },
    readMeta: () => remoteBase.readMeta(),
    writeMeta: (m) => remoteBase.writeMeta(m),
    listEventFiles: (m) => remoteBase.listEventFiles(m),
    readEventFile: (p) => remoteBase.readEventFile(p),
    writeEventFile: (p, o) => remoteBase.writeEventFile(p, o),
    readLatestSnapshot: () => remoteBase.readLatestSnapshot(),
    writeLatestSnapshot: (o) => remoteBase.writeLatestSnapshot(o),
    listInboxFiles: () => remoteBase.listInboxFiles(),
    readInboxFile: (n) => remoteBase.readInboxFile(n),
    deleteInboxFile: (n) => remoteBase.deleteInboxFile(n),
  };
  const hybrid = new HybridMirrorAdapter({ localAdapter, remoteAdapter });

  let inboxPollCount = 0;
  const fakeInboxClient = {
    async listMessages() {
      inboxPollCount += 1;
      return [];
    },
    async deleteFile() { return true; },
  };
  const statusEvents = [];
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const { vault } = await PharmacyVault.create({
    adapter: hybrid,
    pharmacy: { name: 'Pharmacie Background' },
    passphrase: 'passphrase-secrete-1234',
    iterations: 310_000,
    modules,
    publicInboxClient: fakeInboxClient,
    onStatus: (s) => statusEvents.push(s),
    idleTimeoutMs: 0,
  });

  // 1. Background sync tags onStatus with background: true and obeys 12s publicInboxMs cooldown.
  statusEvents.length = 0;
  vault._lastPublicInboxPollAt = Date.now();
  await vault.syncNow({ background: true });
  assert.equal(statusEvents.length >= 2, true);
  assert.equal(statusEvents.every((e) => e.background === true), true);
  assert.equal(inboxPollCount, 0, 'background sync within 12s cooldown skips publicInboxClient');

  // 2. forceCloud: true tags background: false and bypasses cooldown.
  statusEvents.length = 0;
  await vault.syncNow({ forceCloud: true });
  assert.equal(statusEvents.every((e) => e.background === false), true);
  assert.equal(inboxPollCount, 1, 'forceCloud bypasses publicInboxMs cooldown');

  // 3. Multi-tab leader coordination via localStorage + BroadcastChannel skips cloud polls on follower tab.
  const storageMap = new Map();
  const hadStorage = Object.hasOwn(globalThis, 'localStorage');
  const prevStorage = globalThis.localStorage;
  const hadChannel = Object.hasOwn(globalThis, 'BroadcastChannel');
  const prevChannel = globalThis.BroadcastChannel;
  const channels = [];
  class MockBroadcastChannel {
    constructor(name) { this.name = name; this.onmessage = null; channels.push(this); }
    postMessage(data) {
      for (const ch of channels) {
        if (ch !== this && ch.name === this.name) ch.onmessage?.({ data });
      }
    }
    close() {
      const idx = channels.indexOf(this);
      if (idx >= 0) channels.splice(idx, 1);
    }
  }
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => { storageMap.set(k, String(v)); },
      removeItem: (k) => { storageMap.delete(k); },
    },
  });
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: MockBroadcastChannel });
  try {
    storageMap.set(
      `ps_vault_leader_${vault.meta.vaultId}`,
      JSON.stringify({ tabId: 'other-tab', expiresAt: Date.now() + 25_000 }),
    );
    vault.startSyncLoop(60_000);
    vault._lastPublicInboxPollAt = 0;
    inboxPollCount = 0;
    await vault.syncNow({ background: true });
    assert.equal(inboxPollCount, 0, 'follower tab must not hit publicInboxClient on background sync');

    // Releasing other-tab lease lets this tab acquire leadership and poll on background sync.
    storageMap.delete(`ps_vault_leader_${vault.meta.vaultId}`);
    await vault.syncNow({ background: true });
    assert.equal(inboxPollCount, 1, 'leader tab polls publicInboxClient on background sync');
    vault.stopSyncLoop();
    assert.equal(storageMap.has(`ps_vault_leader_${vault.meta.vaultId}`), false, 'stopSyncLoop releases leader lease');
  } finally {
    vault.lock('done');
    if (hadStorage) Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: prevStorage });
    else delete globalThis.localStorage;
    if (hadChannel) Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, writable: true, value: prevChannel });
    else delete globalThis.BroadcastChannel;
  }
});

test('PublicInboxClient.connect exchanges a 60s ticket (never raw session token) and PharmacyVault manages socket lifecycle', async () => {
  resetPagesRateLimits();
  const store = createSharedMemoryStore();
  const remoteStore = createMemoryRemoteVaultStore();
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const baseUrl = 'http://127.0.0.1:8796';
  const env = {
    PUBLIC_ORIGIN: baseUrl,
    PUBLIC_INBOX_SOCKET_ENABLED: 'true',
    PUBLIC_INBOX_NOTIFY_TOKEN: 'unit-test-notify-token-0123456789abcdef',
  };
  const fetcher = async (url, init = {}) => {
    const req = new Request(url, {
      method: init.method || 'GET',
      headers: { origin: baseUrl, ...(init.headers ?? {}) },
      body: init.body,
    });
    return handleRemoteVaultRequest(req, env, { store: remoteStore });
  };
  const publicInboxClient = new PublicInboxClient({ baseUrl, fetchImpl: fetcher });
  const adapter = new MemoryVaultAdapter(store, 'Poste WS');
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Socket Lifecycle' },
    passphrase: '',
    accessMode: 'direct',
    acknowledgeDirectOpenRisk: true,
    iterations: 310_000,
    modules,
    publicInboxClient,
    idleTimeoutMs: 0,
  });

  const sockets = [];
  class FakeInboxSocket {
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      this.closed = false;
      this.sent = [];
      this.listeners = new Map();
      sockets.push(this);
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    }
    emit(name, event = {}) {
      for (const fn of this.listeners.get(name) ?? []) fn(event);
    }
    send(msg) { this.sent.push(msg); }
    close() { this.closed = true; this.emit('close', {}); }
  }

  const waitForSocket = async (count) => {
    const deadline = Date.now() + 2000;
    while (sockets.length < count && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    return sockets[count - 1];
  };

  // First 3 sockets fail before 'open' -> backoff triggers and reaches failure count 3.
  vault._syncLoopActive = true;
  for (let i = 0; i < 3; i += 1) {
    vault.connectInboxSocketIfAvailable({ WebSocketImpl: FakeInboxSocket });
    const sock = await waitForSocket(sockets.length + 1);
    assert.ok(sock);
    assert.equal(vault._inboxSocketOpen, false);
    assert.notEqual(sock.protocols[1], publicInboxClient.session.token, 'WS must use ticket, never raw session token');
    assert.match(sock.protocols[1], /^\d{13}\.[a-f0-9]{16}\.[a-f0-9]{64}$/);
    sock.emit('error');
    if (vault._inboxSocketRetry) {
      clearTimeout(vault._inboxSocketRetry);
      vault._inboxSocketRetry = null;
    }
  }
  assert.equal(vault._inboxSocketFailures, 3);

  // 4th attempt fires 'open' -> resets failure counter and enforces 10-minute safety-net poll cooldown.
  vault.connectInboxSocketIfAvailable({ WebSocketImpl: FakeInboxSocket });
  const openSock = await waitForSocket(sockets.length + 1);
  assert.ok(openSock);
  openSock.emit('open');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(vault._inboxSocketOpen, true);
  assert.equal(vault._inboxSocketFailures, 0);

  let polls = 0;
  const origList = publicInboxClient.listMessages.bind(publicInboxClient);
  publicInboxClient.listMessages = async (opts) => {
    polls += 1;
    return origList(opts);
  };
  vault._lastPublicInboxPollAt = Date.now() - 540_000;
  await vault.syncNow({ background: true });
  assert.equal(polls, 0, 'open socket keeps polling at 10-minute safety-net cadence');

  vault._lastPublicInboxPollAt = Date.now() - 601_000;
  await vault.syncNow({ background: true });
  assert.equal(polls, 1, 'safety-net poll still runs every 10 minutes even when socket stays open');

  vault.lock('done');
  assert.equal(openSock.closed, true);
  assert.equal(vault._inboxSocketOpen, false);
});

test('parseLegacyReclamacieSuivis handles v1 JSON, v2 JSON, wrapped JSON, CSV exports, pendingOnly filtering, and validation errors', () => {
  assert.equal(LEGACY_SUIVIS_SOURCE, 'reclamacie-suivis');

  // 1. v1 JSON array (rxRef + followups array with mixed done states + custom acte).
  const v1Json = JSON.stringify([
    {
      id: 'v1-entry-1',
      createdAt: '2026-03-10T14:00:00Z',
      date: '2026-03-10',
      rxNumber: '123456',
      rxRef: 'REF-100',
      acte: 'Anticoagulation',
      intervalDays: 7,
      plannedCount: 3,
      status: 'En cours',
      initials: 'ab',
      notes: 'Vérifier INR',
      followups: [
        { idx: 1, dueDate: '2026-03-17', done: true, doneAt: '2026-03-17' },
        { idx: 2, dueDate: '2026-03-24', done: false, doneAt: null },
        { idx: 3, dueDate: '2026-03-31', done: false, doneAt: null },
      ],
    },
  ]);
  const v1Parsed = parseLegacyReclamacieSuivis(v1Json, { fileName: 'suivis-2026-03-10.json' });
  assert.equal(v1Parsed.ok, true);
  assert.equal(v1Parsed.format, 'reclamacie-suivis-json');
  assert.equal(v1Parsed.sourceEntries, 1);
  assert.equal(v1Parsed.occurrences.length, 3);
  assert.equal(v1Parsed.occurrences[0].status, 'completed');
  assert.equal(v1Parsed.occurrences[1].status, 'pending');
  assert.equal(v1Parsed.occurrences[1].rxNumber, '123456');
  assert.equal(v1Parsed.occurrences[1].rxRef, 'REF-100');
  assert.equal(v1Parsed.occurrences[1].actType, 'Anticoagulation');
  assert.equal(v1Parsed.occurrences[1].initials, 'AB');
  assert.equal(v1Parsed.occurrences[1].note, 'Vérifier INR');
  assert.equal(v1Parsed.occurrences[1].urgency, 'non-urgent');
  assert.equal(v1Parsed.occurrences[1].legacySource, LEGACY_SUIVIS_SOURCE);

  // 2. v2 JSON array (priority 1/2/3 mapping) + wrapped { suivis: [...] } JSON.
  const v2Wrapped = JSON.stringify({
    suivis: [
      { id: 'v2-p1', date: '2026-06-01', rxNumber: '2001', priority: '1', acte: 'Ajustement', intervalDays: 14, plannedCount: 1 },
      { id: 'v2-p2', date: '2026-06-02', rxNumber: '2002', priority: '2', acte: 'Labo', intervalDays: 14, plannedCount: 1 },
      { id: 'v2-p3', date: '2026-06-03', rxNumber: '2003', priority: '3', acte: 'Vaccination', intervalDays: 14, plannedCount: 1 },
    ],
  });
  const v2Parsed = parseLegacyReclamacieSuivis(v2Wrapped, { fileName: 'suivis-2026-06-15.json' });
  assert.equal(v2Parsed.occurrences.map((o) => o.urgency).join(','), 'urgent,semi-urgent,non-urgent');
  assert.equal(v2Parsed.occurrences.map((o) => o.actType).join(','), 'ajustement,labo,vaccination');

  // 3. v1 & v2 CSV exports (RFC-4180 quoted multiline notes, progress + nextDue anchoring).
  const v1Csv = [
    'id,date,rxNumber,rxRef,acte,intervalDays,plannedCount,status,initials,notes,nextDue,progress',
    'csv-1,2026-03-01,700100,REF-CSV,Suivi clinique,7,3,En cours,cd,"Ligne 1\nLigne 2, INR",2026-04-07,1/3',
  ].join('\r\n');
  const csvParsed = parseLegacyReclamacieSuivis(`\uFEFF${v1Csv}`, { fileName: 'suivis-2026-04-01.csv' });
  assert.equal(csvParsed.format, 'reclamacie-suivis-csv');
  assert.equal(csvParsed.occurrences.length, 3);
  assert.equal(csvParsed.occurrences[0].status, 'completed');
  assert.equal(csvParsed.occurrences[1].status, 'pending');
  assert.equal(csvParsed.occurrences[1].dueOn, '2026-04-07');
  assert.equal(csvParsed.occurrences[2].dueOn, '2026-04-14');
  assert.equal(csvParsed.occurrences[1].rxRef, 'REF-CSV');
  assert.equal(csvParsed.occurrences[1].note, 'Ligne 1 Ligne 2, INR');

  const v2Csv = [
    'id,date,rxNumber,priority,acte,intervalDays,plannedCount,status,initials,notes,nextDue,progress',
    'csv-2,2026-06-10,700200,2,Ajustement,14,2,En cours,ef,"Suivi dose",2026-06-24,0/2',
  ].join('\n');
  const v2CsvParsed = parseLegacyReclamacieSuivis(v2Csv);
  assert.equal(v2CsvParsed.occurrences.length, 2);
  assert.equal(v2CsvParsed.occurrences[0].urgency, 'semi-urgent');
  assert.equal(v2CsvParsed.occurrences[0].actType, 'ajustement');
  assert.equal(v2CsvParsed.occurrences[0].dueOn, '2026-06-24');
  assert.equal(v2CsvParsed.occurrences[1].dueOn, '2026-07-08');

  // 4. pendingOnly filters completed occurrences.
  const onlyPending = parseLegacyReclamacieSuivis(v1Json, { pendingOnly: true });
  assert.equal(onlyPending.filteredCompleted, 1);
  assert.equal(onlyPending.occurrences.length, 2);
  assert.ok(onlyPending.occurrences.every((o) => o.status === 'pending'));

  // 5. Validation rejects empty, invalid JSON, unrelated backups, encrypted vault backups, and bad CSV headers.
  assert.throws(() => parseLegacyReclamacieSuivis('   '));
  assert.throws(() => parseLegacyReclamacieSuivis('{not-json', { fileName: 'bad.json' }));
  assert.throws(() => parseLegacyReclamacieSuivis(JSON.stringify({ backupType: 'reclamacie-vaccination', entries: [] })));
  assert.throws(() => parseLegacyReclamacieSuivis(JSON.stringify({ version: 2, cipher: { ct: 'abc' } })));
  assert.throws(() => parseLegacyReclamacieSuivis('colA,colB\n1,2', { fileName: 'bad.csv' }));
});

test('PharmacyVault supports Rx-only follow-ups, chunked >250 legacy import, idempotency, series RAMQ propagation, and workstation sync', async () => {
  const store = createSharedMemoryStore();
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
    vaccDomain,
  };
  const FAST_KDF = 310_000;
  const adapterA = new MemoryVaultAdapter(store, 'Poste A');
  const adapterB = new MemoryVaultAdapter(store, 'Poste B');

  const { vault: vaultA } = await PharmacyVault.create({
    adapter: adapterA,
    pharmacy: { name: 'Pharmacie Import Test', street: '100 Rue Test', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A1' },
    passphrase: 'vault-import-test-2026',
    iterations: FAST_KDF,
    modules,
    deviceId: 'ws-imp-a',
    idleTimeoutMs: 0,
  });
  const vaultB = await PharmacyVault.unlock({
    adapter: adapterB,
    secret: 'vault-import-test-2026',
    modules,
    deviceId: 'ws-imp-b',
    idleTimeoutMs: 0,
  });

  // 1. Rx-only follow-up succeeds without RAMQ or name/phone; missing all fails.
  const rxOnly = await vaultA.dispatch('pharmacy-followup-create', {
    rxNumber: 'RX-SOLO-1',
    rxRef: 'REF-SOLO-1',
    ramq: '',
    firstName: '',
    lastName: '',
    phone: '',
    firstDueOn: '2026-12-20',
    plannedCount: 1,
  });
  assert.equal(rxOnly.ok, true);
  assert.equal(rxOnly.followUps[0].rxNumber, 'RX-SOLO-1');
  assert.equal(rxOnly.followUps[0].rxRef, 'REF-SOLO-1');
  assert.equal(rxOnly.followUps[0].patientRamq, null);

  const missingId = await vaultA.dispatch('pharmacy-followup-create', {
    ramq: 'AB',
    rxNumber: '',
    firstName: '',
    lastName: '',
    phone: '',
    firstDueOn: '2026-12-20',
    plannedCount: 1,
  });
  assert.equal(missingId.ok, false);
  assert.equal(missingId.code, 'request-invalid');

  // 2. Large synthetic legacy import (90 entries x 3 occurrences = 270 -> chunked >100 & compacted).
  const batch = [];
  batch.push({
    id: 'series-ramq',
    date: '2026-03-01',
    rxNumber: 'RX-SERIE-1',
    rxRef: 'REF-SERIE-1',
    acte: 'Anticoagulation',
    intervalDays: 7,
    plannedCount: 3,
    initials: 'JP',
    notes: 'Contrôle INR',
    followups: [
      { idx: 1, dueDate: '2026-03-08', done: true, doneAt: '2026-03-08' },
      { idx: 2, dueDate: '2026-12-22', done: false, doneAt: null },
      { idx: 3, dueDate: '2026-12-29', done: false, doneAt: null },
    ],
  });
  for (let i = 1; i <= 89; i += 1) {
    batch.push({
      id: `bulk-${i}`,
      date: '2026-06-01',
      rxNumber: i === 1 ? 'RX-SERIE-1' : `RX-BULK-${i}`,
      priority: i % 3 === 0 ? '1' : '3',
      acte: 'Suivi clinique',
      intervalDays: 14,
      plannedCount: 3,
      notes: `Lot synthétique ${i}`,
      followups: [
        { idx: 1, dueDate: '2026-06-15', done: false },
        { idx: 2, dueDate: '2026-06-29', done: false },
        { idx: 3, dueDate: '2026-07-13', done: false },
      ],
    });
  }
  const batchJson = JSON.stringify(batch);

  const preview = await vaultA.dispatch('pharmacy-followups-import-legacy', {
    text: batchJson,
    fileName: 'suivis-batch.json',
    preview: true,
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.preview, true);
  assert.equal(preview.sourceEntries, 90);
  assert.equal(preview.totalOccurrences, 270);
  assert.equal(preview.toImport, 270);
  assert.equal(preview.pendingToImport, 269);
  assert.equal(preview.completedToImport, 1);
  assert.equal(preview.missingRamqPending, 269);

  const unconfirmed = await vaultA.dispatch('pharmacy-followups-import-legacy', {
    text: batchJson,
    fileName: 'suivis-batch.json',
  });
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.code, 'import-unconfirmed');

  const imported = await vaultA.dispatch('pharmacy-followups-import-legacy', {
    text: batchJson,
    fileName: 'suivis-batch.json',
    confirm: true,
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.imported, 270);
  assert.equal(imported.pendingImported, 269);
  assert.equal(imported.completedImported, 1);
  assert.equal(imported.totalFollowUps, 271);

  const listAfterImport = (await vaultA.dispatch('pharmacy-followups')).followUps;
  const seriesItems = listAfterImport
    .filter((f) => f.legacySeriesId === 'series-ramq')
    .sort((a, b) => a.occurrenceIndex - b.occurrenceIndex);
  assert.equal(seriesItems.length, 3);
  assert.match(seriesItems[1].id, /^[0-9a-f]{32}$/);

  // 3. Edit pending occurrence #2 with RAMQ & applyIdentityToSeries: true -> propagates to pending siblings, not completed #1.
  const updated = await vaultA.dispatch('pharmacy-followup-update', {
    id: seriesItems[1].id,
    ramq: 'TREM 8001 0101',
    firstName: 'Jean',
    lastName: 'Tremblay',
    phone: '514-555-0199',
    rxRef: 'REF-SERIE-1B',
    dueOn: '2026-12-23',
    urgency: 'urgent',
    actType: 'Anticoagulation',
    note: 'INR vérifié',
    applyIdentityToSeries: true,
  });
  assert.equal(updated.ok, true);
  // Propagates to pending occ #3 in series-ramq AND 3 pending occurrences of bulk-1 sharing rxNumber RX-SERIE-1 without RAMQ = 4 siblings.
  assert.equal(updated.updatedSiblings, 4);
  assert.equal(updated.followUp.patientRamq, 'TREM80010101');
  assert.equal(updated.followUp.rxRef, 'REF-SERIE-1B');
  assert.equal(updated.followUp.dueOn, '2026-12-23');
  assert.equal(updated.followUp.urgency, 'urgent');
  assert.equal(updated.followUp.note, 'INR vérifié');

  const seriesAfterUpdate = (await vaultA.dispatch('pharmacy-followups')).followUps
    .filter((f) => f.legacySeriesId === 'series-ramq')
    .sort((a, b) => a.occurrenceIndex - b.occurrenceIndex);
  assert.equal(seriesAfterUpdate[0].patientRamq, null, 'completed occurrence stays untouched');
  assert.equal(seriesAfterUpdate[2].patientRamq, 'TREM80010101', 'pending sibling receives RAMQ');
  assert.equal(seriesAfterUpdate[2].patientLastName, 'Tremblay');

  // 4. Re-importing exact same legacy file is idempotent and preserves manually added RAMQ.
  const reimportPreview = await vaultA.dispatch('pharmacy-followups-import-legacy', {
    text: batchJson,
    fileName: 'suivis-batch.json',
    preview: true,
  });
  assert.equal(reimportPreview.ok, true);
  assert.equal(reimportPreview.toImport, 0);
  assert.equal(reimportPreview.duplicateCount, 270);

  // 5. Multi-workstation sync replicates imported follow-ups and manual RAMQ edits to vaultB.
  await vaultB.syncNow();
  const listB = (await vaultB.dispatch('pharmacy-followups')).followUps;
  assert.equal(listB.length, 271);
  assert.ok(listB.some((f) => f.rxNumber === 'RX-SOLO-1' && f.rxRef === 'REF-SOLO-1'));
  const occ2B = listB.find((f) => f.id === seriesItems[1].id);
  assert.equal(occ2B?.patientRamq, 'TREM80010101');
  assert.equal(occ2B?.rxRef, 'REF-SERIE-1B');
  const occ3B = listB.find((f) => f.id === seriesItems[2].id);
  assert.equal(occ3B?.patientRamq, 'TREM80010101');
});

test('PharmacyVault trailing-edge status coalesce publishes latest interventionSummary and followUps reliably', async () => {
  const published = [];
  const store = createSharedMemoryStore();
  const fakeClient = {
    async listSubmissions() { return []; },
    async ackSubmissions() { return true; },
    async publishStatus(submissionId, envelope) {
      published.push({ submissionId, envelope });
      return true;
    },
  };
  const adapter = new MemoryVaultAdapter(store, 'Poste Coalesce');
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { id: 'rx-coalesce', name: 'Pharmacie Coalesce' },
    passphrase: 'secret passphrase coalesce 2026',
    iterations: 310_000,
    modules: { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') }, vaccDomain },
    publicInboxClient: fakeClient,
    idleTimeoutMs: 0,
  });

  const pubJwk = vault.meta.inboxIdentity.publicJwk;
  const submissionId = 'd4'.repeat(16);
  const statusKey = vaultCrypto.createPublicStatusKey();
  const statusAuth = await vaultCrypto.publicStatusAuth(statusKey);
  const envelope = await vaultCrypto.sealInboxSubmission(pubJwk, vault.meta.vaultId, {
    submissionId,
    statusKey,
    statusAuth,
    form: { version: 1, locale: 'fr', identity: { firstName: 'Claire', lastName: 'Suivi', phone: '5145550999' }, answers: { reason: 'Voyage' } },
    approach: 'web',
  });
  await vault._ingestSealedSubmission(envelope, []);
  const caseId = [...vault.cases.keys()][0];
  published.length = 0;

  // Trigger rapid back-to-back updates (tech complements + clinical intervention + follow-up).
  const clinRes1 = await vault.dispatch('pharmacy-case-clinical', { id: caseId, techComplements: { allergies: 'Aucune' } });
  assert.equal(clinRes1.ok, true);
  const clinRes2 = await vault.dispatch('pharmacy-case-clinical', {
    id: caseId,
    intervention: { actType: 'minor-ailment', summary: 'Prophylaxie remise', patientSummary: 'Prenez 1 comprimé avant le départ.' },
  });
  assert.equal(clinRes2.ok, true);
  const fuRes = await vault.dispatch('pharmacy-followup-create-by-case', {
    id: caseId,
    firstDueOn: '2026-12-20',
    intervalDays: 14,
    plannedCount: 1,
    actType: 'suivi-clinique',
  });
  assert.equal(fuRes.ok, true);

  // Allow any asynchronous fire-and-forget microtasks to finish, then confirm the latest summary + follow-up landed.
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(published.length >= 1, 'critical intervention and follow-up updates publish immediately');
  const latest = await vaultCrypto.openPublicStatus(statusKey, submissionId, published[published.length - 1].envelope);
  assert.equal(latest.interventionSummary?.text, 'Prenez 1 comprimé avant le départ.');
  assert.equal(latest.interventionSummary?.actType, 'minor-ailment');
  assert.equal(Array.isArray(latest.followUps), true);
  assert.equal(latest.followUps.length, 1);
  assert.equal(latest.followUps[0].dueOn, '2026-12-20');
  const detail = await vault.dispatch('pharmacy-case', { id: caseId });
  assert.equal(detail.hasPublicStatus, true);
  vault.lock('done');
});

test('PharmacyVault pharmacy-case-delete deletes case + follow-ups, replicates across workstations, and blocks resurrection', async () => {
  const store = createSharedMemoryStore();
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') }, vaccDomain };
  const { vault: vaultA } = await PharmacyVault.create({
    adapter: new MemoryVaultAdapter(store, 'Poste Del A'),
    pharmacy: { name: 'Pharmacie Delete' },
    passphrase: 'delete vault secret 2026',
    iterations: 310_000,
    modules,
    deviceId: 'ws-del-a',
    idleTimeoutMs: 0,
  });
  const vaultB = await PharmacyVault.unlock({
    adapter: new MemoryVaultAdapter(store, 'Poste Del B'),
    secret: 'delete vault secret 2026',
    modules,
    deviceId: 'ws-del-b',
    idleTimeoutMs: 0,
  });

  const created = await vaultA.dispatch('pharmacy-case-create', {
    firstName: 'Marc', lastName: 'Efface', phone: '5145550177', approach: 'counter', reason: 'Consultation à effacer',
  });
  assert.equal(created.ok, true);
  const fu = await vaultA.dispatch('pharmacy-followup-create-by-case', {
    id: created.id, firstDueOn: '2026-12-22', intervalDays: 7, plannedCount: 2, actType: 'suivi-clinique',
  });
  assert.equal(fu.ok, true);

  await vaultB.syncNow();
  assert.equal((await vaultB.dispatch('pharmacy-case', { id: created.id })).ok, true);
  assert.equal((await vaultB.dispatch('pharmacy-followups')).followUps.filter((f) => f.caseId === created.id).length, 2);

  const delRes = await vaultA.dispatch('pharmacy-case-delete', { id: created.id });
  assert.equal(delRes.ok, true);
  assert.equal(delRes.deletedFollowUps, 2);
  assert.equal((await vaultA.dispatch('pharmacy-case', { id: created.id })).ok, false);
  assert.equal((await vaultA.dispatch('pharmacy-followups')).followUps.filter((f) => f.caseId === created.id).length, 0);

  // Replication removes case & follow-ups on vaultB and blocks stale case.upsert events.
  await vaultB.syncNow();
  assert.equal((await vaultB.dispatch('pharmacy-case', { id: created.id })).ok, false);
  assert.equal((await vaultB.dispatch('pharmacy-followups')).followUps.filter((f) => f.caseId === created.id).length, 0);
  vaultB.applyEvent({
    id: 'stale-upsert-1',
    ts: Date.now(),
    deviceId: 'old',
    type: 'case.upsert',
    entityId: created.id,
    payload: { case: { id: created.id, caseCode: 'PS-0000-0000', status: 'prepared' } },
  });
  assert.equal(vaultB.cases.has(created.id), false);

  // Snapshot export/reload preserves deletedCaseIds.
  const snap = vaultA.exportPlainState();
  assert.ok(snap.deletedCaseIds.includes(created.id));
  vaultA.loadSnapshotObject(snap);
  assert.equal(vaultA.deletedCaseIds.has(created.id), true);

  vaultA.lock('done');
  vaultB.lock('done');
});

test('PharmacyVault follow-up outcome, intervention note, promotion with fromFollowUpId, and pharmacy-case id', async () => {
  const store = createSharedMemoryStore();
  const { vault } = await PharmacyVault.create({
    adapter: new MemoryVaultAdapter(store, 'Poste Suivi Act'),
    pharmacy: { id: 'rx-suivi-act', name: 'Pharmacie Suivi Act' },
    passphrase: 'secret passphrase suivi act 2026',
    iterations: 310_000,
    modules: { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') }, vaccDomain },
    idleTimeoutMs: 0,
  });

  // 1. Create a follow-up and complete it with structured outcome + SOAP intervention note.
  const fu1Res = await vault.dispatch('pharmacy-followup-create', {
    ramq: 'MORL75010101',
    firstName: 'Lucie',
    lastName: 'Morin',
    phone: '514-555-0101',
    rxNumber: 'RX-ACT-101',
    rxRef: 'REF-ACT-1',
    urgency: 'urgent',
    actType: 'suivi-clinique',
    note: 'Contrôle TA',
    firstDueOn: '2026-12-12',
    plannedCount: 1,
  });
  assert.equal(fu1Res.ok, true);
  const fu1Id = fu1Res.followUps[0].id;

  const doneRes = await vault.dispatch('pharmacy-followup-update', {
    id: fu1Id,
    outcome: 'intervention',
    interventionNote: 'S — TA 148/92\nA — Cible non atteinte\nP — Suivi 14 j',
    status: 'completed',
  });
  assert.equal(doneRes.ok, true);
  assert.equal(doneRes.followUp.outcome, 'intervention');
  assert.equal(doneRes.followUp.interventionNote, 'S — TA 148/92\nA — Cible non atteinte\nP — Suivi 14 j');
  assert.equal(doneRes.followUp.status, 'completed');
  assert.ok(Number.isSafeInteger(doneRes.followUp.completedAt) && doneRes.followUp.completedAt > 0);

  // Reopening to pending clears completedAt while preserving saved outcome/note.
  const reopened = await vault.dispatch('pharmacy-followup-update', { id: fu1Id, status: 'pending' });
  assert.equal(reopened.ok, true);
  assert.equal(reopened.followUp.status, 'pending');
  assert.equal(reopened.followUp.completedAt, null);
  assert.equal(reopened.followUp.outcome, 'intervention');

  // Re-complete and verify snapshot export/reload retains outcome and interventionNote.
  await vault.dispatch('pharmacy-followup-update', { id: fu1Id, outcome: 'adjusted', status: 'completed' });
  const snap = vault.exportPlainState();
  vault.loadSnapshotObject(snap);
  const afterSnap = (await vault.dispatch('pharmacy-followups')).followUps.find((f) => f.id === fu1Id);
  assert.equal(afterSnap?.outcome, 'adjusted');
  assert.equal(afterSnap?.interventionNote, 'S — TA 148/92\nA — Cible non atteinte\nP — Suivi 14 j');
  assert.ok(afterSnap?.completedAt);

  // 2. Create an Rx-only follow-up (no phone) and promote it via fromFollowUpId + custom locale.
  const fu2Res = await vault.dispatch('pharmacy-followup-create', {
    ramq: '',
    firstName: '',
    lastName: '',
    phone: '',
    rxNumber: 'RX-ACT-202',
    rxRef: 'REF-ACT-2',
    urgency: 'semi-urgent',
    actType: 'Ajustement',
    note: 'Vérifier tolérance gastrique',
    firstDueOn: '2026-12-13',
    plannedCount: 1,
  });
  assert.equal(fu2Res.ok, true);
  const fu2Id = fu2Res.followUps[0].id;

  const promoted = await vault.dispatch('pharmacy-case-create', {
    fromFollowUpId: fu2Id,
    locale: 'vi',
    reason: 'Suivi Ajustement — RX-ACT-202',
  });
  assert.equal(promoted.ok, true);
  assert.ok(promoted.id);

  const fetchedCase = await vault.dispatch('pharmacy-case', { id: promoted.id });
  assert.equal(fetchedCase.ok, true);
  assert.equal(fetchedCase.id, promoted.id);
  assert.equal(fetchedCase.form.locale, 'vi');
  assert.match(fetchedCase.form.answers.reason, /RX-ACT-202/);

  const linkedFu = (await vault.dispatch('pharmacy-followups')).followUps.find((f) => f.id === fu2Id);
  assert.equal(linkedFu?.caseId, promoted.id);

  vault.lock('done');
});

test('PharmacyVault appendEvent publishes immediately across all 6 workflow milestones and preserves interventionSummary under concurrent saves', async () => {
  const store = createSharedMemoryStore();
  const published = [];
  let publishDelayMs = 0;
  const fakeClient = {
    async publishStatus(submissionId, envelope) {
      if (publishDelayMs > 0) await new Promise((r) => setTimeout(r, publishDelayMs));
      published.push({ submissionId, envelope });
      return true;
    },
  };
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
    vaccDomain,
  };
  const adapter = new MemoryVaultAdapter(store, 'Poste Milestones');
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Progression' },
    passphrase: '',
    accessMode: 'direct',
    acknowledgeDirectOpenRisk: true,
    iterations: 310_000,
    modules,
    publicInboxClient: fakeClient,
    idleTimeoutMs: 0,
  });

  const pubJwk = vault.meta.inboxIdentity.publicJwk;
  const submissionId = 'e5'.repeat(16);
  const statusKey = vaultCrypto.createPublicStatusKey();
  const statusAuth = await vaultCrypto.publicStatusAuth(statusKey);
  const env1 = await vaultCrypto.sealInboxSubmission(pubJwk, vault.meta.vaultId, {
    submissionId,
    statusKey,
    statusAuth,
    form: { version: 1, locale: 'fr', identity: { firstName: 'Sonia', lastName: 'Live', phone: '5145550777' }, answers: { reason: 'Sinusite' } },
    approach: 'web',
  });

  // 1. case.upsert publishes immediately with caseCode + step 1 (patient_form).
  assert.equal(await vault._ingestSealedSubmission(env1, []), true);
  assert.equal(published.length, 1, 'case.upsert publishes immediately without sleep');
  const caseId = [...vault.cases.keys()][0];
  let opened = await vaultCrypto.openPublicStatus(statusKey, submissionId, published.at(-1).envelope);
  assert.equal(opened.state, 'received');
  assert.match(opened.caseCode, /^PS-[A-F0-9]{4}-[A-F0-9]{4}$/);
  assert.equal(opened.workflowSteps.patient_form, true);
  assert.equal(opened.workflowSteps.tech_confirmed, false);

  // 2. confirmTech (case.clinical) publishes immediately.
  const countBeforeTech = published.length;
  const techRes = await vault.dispatch('pharmacy-case-clinical', { id: caseId, confirmTech: true, techInitials: 'AT' });
  assert.equal(techRes.ok, true);
  assert.equal(published.length, countBeforeTech + 1, 'confirmTech publishes immediately');
  opened = await vaultCrypto.openPublicStatus(statusKey, submissionId, published.at(-1).envelope);
  assert.equal(opened.workflowSteps.tech_confirmed, true);
  assert.equal(opened.workflowSteps.pharmacist_eval, false);

  // 3. evaluation (case.clinical) publishes immediately.
  const countBeforeEval = published.length;
  const evalRes = await vault.dispatch('pharmacy-case-clinical', {
    id: caseId,
    evaluation: { assessment: 'Rhinosinusite virale probable', pharmInitials: 'PH' },
  });
  assert.equal(evalRes.ok, true);
  assert.equal(published.length, countBeforeEval + 1, 'evaluation publishes immediately');
  opened = await vaultCrypto.openPublicStatus(statusKey, submissionId, published.at(-1).envelope);
  assert.equal(opened.workflowSteps.pharmacist_eval, true);
  assert.equal(opened.workflowSteps.intervention, false);

  // 4. whitespace-only patientSummary stays null; trimmed non-empty patientSummary awaits flush.
  await vault.dispatch('pharmacy-case-clinical', {
    id: caseId,
    intervention: { actType: 'consultation', summary: 'Conseils', patientSummary: '   \n  ' },
  });
  opened = await vaultCrypto.openPublicStatus(statusKey, submissionId, published.at(-1).envelope);
  assert.equal(opened.workflowSteps.intervention, true);
  assert.equal(opened.interventionSummary, null);

  const countBeforeSummary = published.length;
  const intRes = await vault.dispatch('pharmacy-case-clinical', {
    id: caseId,
    intervention: {
      actType: 'minor-ailment',
      summary: 'Vaporisateur nasal recommandé',
      patientSummary: '  Utilisez la solution saline 3 fois par jour pendant 7 jours.  ',
    },
  });
  assert.equal(intRes.ok, true);
  assert.equal(published.length, countBeforeSummary + 1, 'intervention awaits publish flush');
  opened = await vaultCrypto.openPublicStatus(statusKey, submissionId, published.at(-1).envelope);
  assert.equal(opened.interventionSummary?.text, 'Utilisez la solution saline 3 fois par jour pendant 7 jours.');
  assert.equal(opened.interventionSummary?.actType, 'minor-ailment');
  assert.ok(opened.interventionSummary?.recordedAt);

  // 5. followup.upsert and followup.update publish immediately.
  const countBeforeFu = published.length;
  const fuRes = await vault.dispatch('pharmacy-followup-create-by-case', {
    id: caseId,
    firstDueOn: '2026-12-24',
    intervalDays: 7,
    plannedCount: 1,
    actType: 'suivi-clinique',
  });
  assert.equal(fuRes.ok, true);
  assert.equal(published.length, countBeforeFu + 1, 'followup.upsert publishes immediately');
  opened = await vaultCrypto.openPublicStatus(statusKey, submissionId, published.at(-1).envelope);
  assert.equal(opened.workflowSteps.follow_up, true);
  assert.equal(opened.followUps.length, 1);
  assert.equal(opened.followUps[0].dueOn, '2026-12-24');

  const fuId = fuRes.createdIds[0];
  const countBeforeFuUpd = published.length;
  await vault.dispatch('pharmacy-followup-update', { id: fuId, dueOn: '2026-12-26' });
  assert.equal(published.length, countBeforeFuUpd + 1, 'followup.update publishes immediately');
  opened = await vaultCrypto.openPublicStatus(statusKey, submissionId, published.at(-1).envelope);
  assert.equal(opened.followUps[0].dueOn, '2026-12-26');

  // 6. Rapid back-to-back intervention save + case.state = 'done' with slow relay preserves done + summary.
  publishDelayMs = 25;
  const pIntervention = vault.appendEvent('case.clinical', caseId, {
    id: caseId,
    intervention: {
      actType: 'minor-ailment',
      summary: 'Finalisé',
      patientSummary: 'Prenez 1 comprimé si fièvre.',
    },
    interventionSavedAt: Date.now(),
    workflowSteps: { intervention: true },
  });
  await new Promise((r) => setTimeout(r, 3));
  const pDone = vault.appendEvent('case.state', caseId, { id: caseId, status: 'done' });
  await Promise.all([pIntervention, pDone]);
  publishDelayMs = 0;

  const finalOpened = await vaultCrypto.openPublicStatus(statusKey, submissionId, published.at(-1).envelope);
  assert.equal(finalOpened.state, 'done');
  assert.equal(finalOpened.workflowSteps.patient_form, true);
  assert.equal(finalOpened.workflowSteps.tech_confirmed, true);
  assert.equal(finalOpened.workflowSteps.pharmacist_eval, true);
  assert.equal(finalOpened.workflowSteps.intervention, true);
  assert.equal(finalOpened.workflowSteps.follow_up, true);
  assert.equal(finalOpened.workflowSteps.completed, true);
  assert.equal(finalOpened.interventionSummary?.text, 'Prenez 1 comprimé si fièvre.');

  // 7. Direct appendEvent('case.meta', ...) and appendEvent('case.clinical', ..., { confirmTech: true }) publish immediately.
  const sub2 = 'f6'.repeat(16);
  const key2 = vaultCrypto.createPublicStatusKey();
  const auth2 = await vaultCrypto.publicStatusAuth(key2);
  const env2 = await vaultCrypto.sealInboxSubmission(pubJwk, vault.meta.vaultId, {
    submissionId: sub2,
    statusKey: key2,
    statusAuth: auth2,
    form: { version: 1, locale: 'fr', identity: { firstName: 'Marc', lastName: 'DirectEv', phone: '5145550888' }, answers: { reason: 'Toux' } },
  });
  await vault._ingestSealedSubmission(env2, []);
  const id2 = [...vault.cases.values()].find((c) => c.submissionId === sub2).id;
  const beforeDirectTech = published.length;
  await vault.appendEvent('case.clinical', id2, { id: id2, confirmTech: true, techConfirmedAt: Date.now(), workflowSteps: { tech_confirmed: true } });
  assert.equal(published.length, beforeDirectTech + 1);
  const beforeMeta = published.length;
  await vault.appendEvent('case.meta', id2, { id: id2, step: 'pharmacist_eval', done: true });
  assert.equal(published.length, beforeMeta + 1);
  const opened2 = await vaultCrypto.openPublicStatus(key2, sub2, published.at(-1).envelope);
  assert.equal(opened2.workflowSteps.tech_confirmed, true);
  assert.equal(opened2.workflowSteps.pharmacist_eval, true);

  vault.lock('done');
});

test('suivi.js keeps polling done until interventionSummary arrives (max 6 grace polls) and renders 6 steps + summary + followUps', async () => {
  const suiviSource = await fs.readFile(new URL('../site/suivi.js', import.meta.url), 'utf8');
  const followupCopySource = await fs.readFile(new URL('../site/consultation-followup-copy.js', import.meta.url), 'utf8');
  const handoffCopySource = await fs.readFile(new URL('../site/handoff-copy.js', import.meta.url), 'utf8');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'suivi-poll-test-'));

  const makeEl = (tag = 'div', id = '') => {
    const node = {
      tagName: tag.toUpperCase(),
      id,
      hidden: false,
      textContent: '',
      className: '',
      href: '',
      dataset: {},
      children: [],
      listeners: new Map(),
      append(...items) {
        for (const item of items) node.children.push(item);
      },
      replaceChildren(...items) {
        node.children = [...items];
      },
      addEventListener(type, fn) {
        if (!node.listeners.has(type)) node.listeners.set(type, []);
        node.listeners.get(type).push(fn);
      },
      click() {
        for (const fn of node.listeners.get('click') ?? []) fn({});
      },
    };
    return node;
  };

  try {
    const cryptoPath = path.join(dir, 'vault-crypto.mjs');
    const cryptoSource = await fs.readFile(new URL('../clinical/shared/vault-crypto.mjs', import.meta.url), 'utf8');
    await fs.writeFile(cryptoPath, cryptoSource);
    await fs.writeFile(path.join(dir, 'handoff-copy.js'), handoffCopySource);
    await fs.writeFile(
      path.join(dir, 'consultation-followup-copy.js'),
      followupCopySource.replace("from '/handoff-copy.js';", "from './handoff-copy.js';"),
    );
    const rewrittenSuivi = suiviSource
      .replace("from '/consultation-followup-copy.js';", "from './consultation-followup-copy.js';")
      .replace("import('/relay/v1/vault-crypto.js')", "import('./vault-crypto.mjs')");
    assert.doesNotMatch(rewrittenSuivi, /\.innerHTML\b/, 'suivi.js must never use innerHTML');

    const runScenario = async (responses, tag) => {
      const ids = [
        'suivi-title', 'suivi-progress-title', 'suivi-new-request', 'suivi-refresh', 'suivi-subtitle',
        'suivi-card', 'suivi-status', 'suivi-progress', 'suivi-updated', 'suivi-appointment',
        'suivi-summary', 'suivi-summary-block', 'suivi-summary-title', 'suivi-summary-act',
        'suivi-summary-text', 'suivi-summary-copy', 'suivi-summary-print', 'suivi-summary-status',
        'suivi-followups-block', 'suivi-followups-title', 'suivi-followups-list', 'suivi-error',
      ];
      const nodes = new Map(ids.map((id) => [id, makeEl(id.includes('list') || id === 'suivi-progress' ? 'ol' : 'div', id)]));
      nodes.get('suivi-card').hidden = true;
      nodes.get('suivi-summary-block').hidden = true;
      nodes.get('suivi-followups-block').hidden = true;

      let intervalFn = null;
      let clearedCount = 0;
      let responseIdx = 0;

      const prevGlobals = {
        document: globalThis.document,
        location: globalThis.location,
        fetch: globalThis.fetch,
        setInterval: globalThis.setInterval,
        clearInterval: globalThis.clearInterval,
      };
      const sid = 'ab'.repeat(16);
      const mb = `pub-${'cd'.repeat(16)}`;
      const key = vaultCrypto.createPublicStatusKey();
      const auth = await vaultCrypto.publicStatusAuth(key);

      globalThis.document = {
        hidden: false,
        documentElement: { lang: 'fr' },
        getElementById: (id) => nodes.get(id) ?? null,
        createElement: (tagName) => makeEl(tagName),
        addEventListener() {},
      };
      globalThis.location = {
        hash: `#mb=${mb}&sid=${sid}&k=${key}&a=${auth}&cc=PS-0001-0002&pn=Pharmacie%20Test&l=fr`,
      };
      globalThis.setInterval = (fn) => {
        intervalFn = fn;
        return 42;
      };
      globalThis.clearInterval = (id) => {
        if (id === 42) {
          clearedCount += 1;
          intervalFn = null;
        }
      };
      globalThis.fetch = async () => {
        const body = await responses[Math.min(responseIdx, responses.length - 1)]({ sid, key });
        responseIdx += 1;
        return {
          ok: true,
          status: 200,
          json: async () => body,
        };
      };

      const restoreGlobals = () => {
        globalThis.document = prevGlobals.document;
        globalThis.location = prevGlobals.location;
        globalThis.fetch = prevGlobals.fetch;
        globalThis.setInterval = prevGlobals.setInterval;
        globalThis.clearInterval = prevGlobals.clearInterval;
      };

      try {
        const modFile = path.join(dir, `suivi-${tag}.mjs`);
        await fs.writeFile(modFile, rewrittenSuivi);
        await import(pathToFileURL(modFile).href);
        await new Promise((r) => setTimeout(r, 30));
        return {
          nodes,
          tick: async () => {
            if (intervalFn) await intervalFn();
            await new Promise((r) => setTimeout(r, 30));
          },
          isPollingActive: () => intervalFn !== null,
          getClearedCount: () => clearedCount,
          cleanup: restoreGlobals,
        };
      } catch (err) {
        restoreGlobals();
        throw err;
      }
    };

    // Scenario 1: Poll 1 returns state=done WITHOUT summary -> stays polling; Poll 2 returns summary + followUps -> renders & stops.
    const s1 = await runScenario([
      async ({ sid, key }) => ({
        ok: true,
        envelope: await vaultCrypto.sealPublicStatus(key, sid, {
          state: 'done',
          caseCode: 'PS-9999-0001',
          workflowSteps: { patient_form: true, tech_confirmed: true, pharmacist_eval: true, intervention: true, follow_up: true, completed: true },
          interventionSummary: null,
          followUps: [],
        }),
      }),
      async ({ sid, key }) => ({
        ok: true,
        envelope: await vaultCrypto.sealPublicStatus(key, sid, {
          state: 'done',
          caseCode: 'PS-9999-0001',
          workflowSteps: { patient_form: true, tech_confirmed: true, pharmacist_eval: true, intervention: true, follow_up: true, completed: true },
          interventionSummary: { actType: 'consultation', text: 'Prenez 1 comprimé au déjeuner.' },
          followUps: [{ actType: 'suivi-clinique', dueOn: '2026-12-30', plannedCount: 1, occurrenceIndex: 1, status: 'pending' }],
        }),
      }),
    ], 'grace-arrives');
    try {
      assert.equal(s1.isPollingActive(), true, 'done without summary keeps polling for grace cycles');
      assert.equal(s1.getClearedCount(), 0);
      await s1.tick();
      assert.equal(s1.isPollingActive(), false, 'stops polling once summary arrives');
      assert.equal(s1.getClearedCount(), 1);
      assert.equal(s1.nodes.get('suivi-progress').children.length, 6);
      assert.equal(s1.nodes.get('suivi-summary-block').hidden, false);
      assert.equal(s1.nodes.get('suivi-summary-text').textContent, 'Prenez 1 comprimé au déjeuner.');
      assert.equal(s1.nodes.get('suivi-followups-block').hidden, false);
      assert.equal(s1.nodes.get('suivi-followups-list').children.length, 1);
    } finally {
      s1.cleanup();
    }

    // Scenario 2: 6 consecutive done polls without summary stop on the 6th poll.
    const s2 = await runScenario([
      async ({ sid, key }) => ({
        ok: true,
        envelope: await vaultCrypto.sealPublicStatus(key, sid, {
          state: 'done',
          workflowSteps: { patient_form: true, tech_confirmed: true, pharmacist_eval: true, intervention: true, follow_up: true, completed: true },
          interventionSummary: null,
          followUps: [],
        }),
      }),
    ], 'grace-limit');
    try {
      for (let i = 1; i < 6; i += 1) {
        assert.equal(s2.isPollingActive(), true, `poll ${i} keeps polling`);
        await s2.tick();
      }
      assert.equal(s2.isPollingActive(), false, 'stops after 6 grace polls without summary');
    } finally {
      s2.cleanup();
    }

    // Scenario 3: refused stops immediately on poll 1.
    const s3 = await runScenario([
      async ({ sid, key }) => ({
        ok: true,
        envelope: await vaultCrypto.sealPublicStatus(key, sid, {
          state: 'refused',
          workflowSteps: { patient_form: true, tech_confirmed: false, pharmacist_eval: false, intervention: false, follow_up: false, completed: false },
          interventionSummary: null,
          followUps: [],
        }),
      }),
    ], 'refused-stops');
    try {
      assert.equal(s3.isPollingActive(), false, 'refused stops polling immediately');
    } finally {
      s3.cleanup();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('QR access code inputs in remise.html and tableau.html accommodate full multi-word codes', async () => {
  const [remiseHtml, tableauHtml] = await Promise.all([
    fs.readFile(new URL('../site/remise.html', import.meta.url), 'utf8'),
    fs.readFile(new URL('../site/tableau.html', import.meta.url), 'utf8'),
  ]);
  assert.doesNotMatch(remiseHtml, /K7M9-P4X2-Q8NR/);
  assert.doesNotMatch(tableauHtml, /K7M9-P4X2-Q8NR/);

  const apercuInput = remiseHtml.match(/<input\b[^>]*\bid="apercu-pin-input"[^>]*>/)?.[0];
  const claimInput = tableauHtml.match(/<input\b[^>]*\bid="claim-pin"[^>]*>/)?.[0];
  assert.ok(apercuInput, 'remise.html contains #apercu-pin-input');
  assert.ok(claimInput, 'tableau.html contains #claim-pin');

  for (const [label, tag] of [['#apercu-pin-input', apercuInput], ['#claim-pin', claimInput]]) {
    assert.doesNotMatch(tag, /\bmaxlength="20"/i, `${label} must not truncate at 20 chars`);
    const maxMatch = tag.match(/\bmaxlength="(\d+)"/i);
    assert.ok(maxMatch && Number(maxMatch[1]) >= 103, `${label} maxlength must be >= 103 (got ${maxMatch?.[1]})`);
    assert.match(tag, /\bautocapitalize="none"/i, `${label} sets autocapitalize="none"`);
    assert.match(tag, /\bspellcheck="false"/i, `${label} sets spellcheck="false"`);
    assert.match(tag, /\bautocorrect="off"/i, `${label} sets autocorrect="off"`);
  }
});

test('hidden-tab VaultTabLeader keeps WebSocket connected when hidden, yields to visible tab, and avoids wakeup forceCloud', async () => {
  const storageMap = new Map();
  const hadStorage = Object.hasOwn(globalThis, 'localStorage');
  const prevStorage = globalThis.localStorage;
  const hadChannel = Object.hasOwn(globalThis, 'BroadcastChannel');
  const prevChannel = globalThis.BroadcastChannel;
  const hadDocument = Object.hasOwn(globalThis, 'document');
  const prevDocument = globalThis.document;
  const channels = [];
  const docListeners = new Map();
  let mockHidden = true;

  class MockBroadcastChannel {
    constructor(name) { this.name = name; this.onmessage = null; channels.push(this); }
    postMessage(data) {
      for (const ch of channels) {
        if (ch !== this && ch.name === this.name) ch.onmessage?.({ data });
      }
    }
    close() {
      const idx = channels.indexOf(this);
      if (idx >= 0) channels.splice(idx, 1);
    }
  }
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => { storageMap.set(k, String(v)); },
      removeItem: (k) => { storageMap.delete(k); },
    },
  });
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: MockBroadcastChannel });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get hidden() { return mockHidden; },
      addEventListener: (t, fn) => {
        if (!docListeners.has(t)) docListeners.set(t, []);
        docListeners.get(t).push(fn);
      },
      removeEventListener: (t, fn) => {
        const list = docListeners.get(t);
        if (list) docListeners.set(t, list.filter((f) => f !== fn));
      },
    },
  });

  const sockets = [];
  class FakeWs {
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      this.closeArgs = null;
      this.listeners = new Map();
      sockets.push(this);
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    }
    emit(name, ev = {}) {
      for (const fn of this.listeners.get(name) ?? []) fn(ev);
    }
    send() {}
    close(code, reason) {
      this.closeArgs = [code, reason];
      this.emit('close', {});
    }
  }

  let vault = null;
  let visibleTab = null;
  try {
    const store = createSharedMemoryStore();
    const adapter = new MemoryVaultAdapter(store, 'HiddenWS');
    let inboxPolls = 0;
    const inboxClient = {
      async connect(_authOpts, { onEvent }) {
        const s = new FakeWs('wss://example.test/socket', ['ps-inbox', '1700000000000.0123456789abcdef.0']);
        s._onEvent = onEvent;
        return s;
      },
      async listMessages() {
        inboxPolls += 1;
        return [];
      },
      async deleteFile() { return true; },
    };
    const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
    ({ vault } = await PharmacyVault.create({
      adapter,
      pharmacy: { name: 'Pharmacie Hidden WS' },
      passphrase: 'passphrase-secrete-1234',
      iterations: 310_000,
      modules,
      publicInboxClient: inboxClient,
      idleTimeoutMs: 0,
    }));

    vault.startSyncLoop(60_000);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(vault._isCloudLeader(), true, 'single hidden tab retains cloud leadership');
    assert.equal(sockets.length, 1);
    const sock1 = sockets[0];
    vault._lastPublicInboxPollAt = Date.now();
    sock1.emit('open');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(vault._inboxSocketOpen, true, 'hidden leader connects hibernating WS');
    assert.equal(inboxPolls, 0, 'socket.open within 5s does not double-poll listMessages');

    // Staying hidden does not close the WS on visibilitychange, and push event still syncs immediately.
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    assert.equal(vault._inboxSocketOpen, true, 'hidden visibilitychange preserves open WS');
    sock1._onEvent?.({ type: 'inbox', submissionId: 'sub1' });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(inboxPolls, 1, 'hidden leader processes WS inbox push immediately');

    // Switching back to visible with open WS & recent poll skips redundant forceCloud poll.
    mockHidden = false;
    vault._lastPublicInboxPollAt = Date.now();
    vault._lastWakeupSyncAt = 0;
    const pollsBeforeWake = inboxPolls;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(inboxPolls, pollsBeforeWake, 'visible wakeup skips forceCloud when WS stayed open');

    // Going hidden again, then having a visible tab claim the lease preempts the hidden leader via leader-claimed (code 1000).
    mockHidden = true;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    storageMap.set(
      `ps_vault_leader_${vault.meta.vaultId}`,
      JSON.stringify({ tabId: 'visible-tab-2', hidden: false, expiresAt: Date.now() + 25_000 }),
    );
    visibleTab = new MockBroadcastChannel('pharmasoins-vault-sync');
    visibleTab.postMessage({ type: 'leader-claimed', vaultId: vault.meta.vaultId, tabId: 'visible-tab-2' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(vault._inboxSocketOpen, false, 'preempted hidden leader closes WS cleanly');
    assert.equal(sock1.closeArgs?.[0], 1000, 'WS closed with valid close code 1000');
  } finally {
    vault?.lock('done');
    visibleTab?.close?.();
    if (hadStorage) Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: prevStorage });
    else delete globalThis.localStorage;
    if (hadChannel) Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, writable: true, value: prevChannel });
    else delete globalThis.BroadcastChannel;
    if (hadDocument) Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: prevDocument });
    else delete globalThis.document;
  }
});

test('RemoteCloudAdapter syncNow gates remote reads via mirrorMs and manifest signature cache', async () => {
  const remoteStore = createSharedMemoryStore();
  const backing = new MemoryVaultAdapter(remoteStore, 'Backing');
  const calls = [];
  let updatedAt = 1000;
  let eventFiles = [];

  const remoteAdapter = {
    kind: 'remote',
    label: 'Remote Test',
    async reconnect() { return true; },
    async readMeta() { return backing.readMeta(); },
    async writeMeta(m) { return backing.writeMeta(m); },
    async readManifest() {
      calls.push('manifest');
      return { ok: true, updatedAt, hasSnapshot: Boolean(await backing.readLatestSnapshot()), eventCount: eventFiles.length, inboxCount: 0 };
    },
    async readLatestSnapshot() { calls.push('snapshot'); return backing.readLatestSnapshot(); },
    async writeLatestSnapshot(s) { return backing.writeLatestSnapshot(s); },
    async listEventFiles(m) { calls.push('listEvents'); eventFiles = await backing.listEventFiles(m); return eventFiles; },
    async readEventFile(p) { calls.push('readEvent'); return backing.readEventFile(p); },
    async writeEventFile(p, o) { return backing.writeEventFile(p, o); },
    async listInboxFiles() { calls.push('listInbox'); return []; },
    async readInboxFile() { return null; },
    async writeInboxFile() {},
    async deleteInboxFile() {},
  };

  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const { vault } = await PharmacyVault.create({
    adapter: remoteAdapter,
    pharmacy: { name: 'Pharmacie Remote Manifest' },
    passphrase: 'passphrase-secrete-1234',
    iterations: 310_000,
    modules,
    idleTimeoutMs: 0,
  });

  calls.length = 0;
  await vault.syncNow({ initial: true });
  assert.deepEqual(calls, ['manifest', 'snapshot', 'listEvents', 'listInbox']);

  // Background poll inside mirrorMs (30s) -> 0 network calls.
  calls.length = 0;
  await vault.syncNow({ background: true });
  assert.deepEqual(calls, [], 'remote background poll within mirrorMs makes zero calls');

  // Past mirrorMs with unchanged manifest -> 1 manifest call only, zero snapshot/events/inbox reads.
  vault._remoteLastCheckAt = Date.now() - 40_000;
  calls.length = 0;
  await vault.syncNow({ background: true });
  assert.deepEqual(calls, ['manifest'], 'unchanged manifest skips snapshot, events, and inbox');

  // Remote change bumps manifest signature -> pulls events normally.
  const otherSnap = vault.exportPlainState();
  const sealedOther = await vaultCrypto.sealEvent(vault.vmk, vault.meta.vaultId, {
    id: 'evtremote1', ts: Date.now() + 50, deviceId: 'dev2', type: 'openingHours.save', entityId: null, payload: { openingHours: otherSnap.openingHours },
  });
  const month = new Date().toISOString().slice(0, 7);
  await backing.writeEventFile(`${month}/000000000001000_dev2_evtremote1.enc`, sealedOther);
  updatedAt = 2000;
  eventFiles = [`${month}/000000000001000_dev2_evtremote1.enc`];
  vault._remoteLastCheckAt = Date.now() - 40_000;
  calls.length = 0;
  await vault.syncNow({ background: true });
  assert.equal(calls.includes('manifest'), true);
  assert.equal(calls.includes('readEvent'), true);
  assert.equal(vault.seenEventIds.has('evtremote1'), true);
  vault.lock('done');
});

test('HybridMirrorAdapter syncNow honors manifest cache on forceCloud and skips syncMirror on publicInboxOnly', async () => {
  const localAdapter = new MemoryVaultAdapter(createSharedMemoryStore(), 'Local');
  const remoteBase = new MemoryVaultAdapter(createSharedMemoryStore(), 'Remote');
  const calls = [];
  const remoteAdapter = {
    kind: 'remote',
    async readManifest() { calls.push('manifest'); return { ok: true, updatedAt: 1000, hasSnapshot: false, eventCount: 0, inboxCount: 0 }; },
    async readMeta() { calls.push('readMeta'); return remoteBase.readMeta(); },
    async writeMeta(m) { calls.push('writeMeta'); return remoteBase.writeMeta(m); },
    async listEventFiles(m) { calls.push('listEvents'); return remoteBase.listEventFiles(m); },
    async readEventFile(p) { return remoteBase.readEventFile(p); },
    async writeEventFile(p, o) { return remoteBase.writeEventFile(p, o); },
    async readLatestSnapshot() { calls.push('snapshot'); return remoteBase.readLatestSnapshot(); },
    async writeLatestSnapshot(o) { return remoteBase.writeLatestSnapshot(o); },
    async listInboxFiles() { calls.push('listInbox'); return remoteBase.listInboxFiles(); },
    async readInboxFile(n) { return remoteBase.readInboxFile(n); },
    async deleteInboxFile(n) { return remoteBase.deleteInboxFile(n); },
  };
  const hybrid = new HybridMirrorAdapter({ localAdapter, remoteAdapter });
  let publicPolls = 0;
  const fakeInbox = {
    async listMessages() { publicPolls += 1; return []; },
    async deleteFile() { return true; },
  };
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const { vault } = await PharmacyVault.create({
    adapter: hybrid,
    pharmacy: { name: 'Pharmacie Hybrid Cache' },
    passphrase: 'passphrase-secrete-1234',
    iterations: 310_000,
    modules,
    publicInboxClient: fakeInbox,
    idleTimeoutMs: 0,
  });

  await vault.syncNow({ initial: true });
  calls.length = 0;
  publicPolls = 0;

  // forceCloud without forceFullMirror hits readManifest immediately and honors unchanged signature cache.
  await vault.syncNow({ forceCloud: true });
  assert.deepEqual(calls, ['manifest'], 'forceCloud honors unchanged manifest signature without full mirror');
  assert.equal(publicPolls, 1);

  // publicInboxOnly (WS push) skips syncMirror completely and only checks publicInbox.
  calls.length = 0;
  publicPolls = 0;
  await vault.syncNow({ forceCloud: true, publicInboxOnly: true });
  assert.deepEqual(calls, [], 'publicInboxOnly skips syncMirror');
  assert.equal(publicPolls, 1);

  // forceFullMirror explicitly bypasses unchanged signature cache.
  calls.length = 0;
  await vault.syncNow({ forceCloud: true, forceFullMirror: true });
  assert.equal(calls.includes('listEvents'), true, 'forceFullMirror forces full reconciliation');
  vault.lock('done');
});

test('suivi.js pauses interval when hidden, adapts poll interval on backoff, and supports ETag 304', async () => {
  const suiviSource = await fs.readFile(new URL('../site/suivi.js', import.meta.url), 'utf8');
  const followupCopySource = await fs.readFile(new URL('../site/consultation-followup-copy.js', import.meta.url), 'utf8');
  const handoffCopySource = await fs.readFile(new URL('../site/handoff-copy.js', import.meta.url), 'utf8');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'suivi-backoff-'));

  const makeEl = (tag = 'div', id = '') => ({
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    textContent: '',
    dataset: {},
    children: [],
    listeners: new Map(),
    append(...items) { for (const i of items) this.children.push(i); },
    replaceChildren(...items) { this.children = [...items]; },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
  });

  const prevGlobals = {
    document: globalThis.document,
    location: globalThis.location,
    fetch: globalThis.fetch,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  };

  try {
    await fs.writeFile(path.join(dir, 'vault-crypto.mjs'), await fs.readFile(new URL('../clinical/shared/vault-crypto.mjs', import.meta.url), 'utf8'));
    await fs.writeFile(path.join(dir, 'handoff-copy.js'), handoffCopySource);
    await fs.writeFile(
      path.join(dir, 'consultation-followup-copy.js'),
      followupCopySource.replace("from '/handoff-copy.js';", "from './handoff-copy.js';"),
    );
    const rewritten = suiviSource
      .replace("from '/consultation-followup-copy.js';", "from './consultation-followup-copy.js';")
      .replace("import('/relay/v1/vault-crypto.js')", "import('./vault-crypto.mjs')");

    const ids = [
      'suivi-title', 'suivi-progress-title', 'suivi-new-request', 'suivi-refresh', 'suivi-subtitle',
      'suivi-card', 'suivi-status', 'suivi-progress', 'suivi-updated', 'suivi-appointment',
      'suivi-summary', 'suivi-summary-block', 'suivi-summary-title', 'suivi-summary-act',
      'suivi-summary-text', 'suivi-summary-copy', 'suivi-summary-print', 'suivi-summary-status',
      'suivi-followups-block', 'suivi-followups-title', 'suivi-followups-list', 'suivi-error',
    ];
    const nodes = new Map(ids.map((id) => [id, makeEl('div', id)]));
    const docListeners = new Map();
    let hiddenFlag = false;
    let activeInterval = null;
    const intervals = [];
    const seenIfNoneMatch = [];
    let fetchCount = 0;

    const sid = 'ab'.repeat(16);
    const mb = `pub-${'ef'.repeat(16)}`;
    const key = vaultCrypto.createPublicStatusKey();
    const auth = await vaultCrypto.publicStatusAuth(key);
    const sealed = await vaultCrypto.sealPublicStatus(key, sid, {
      state: 'callback',
      workflowSteps: { patient_form: true, tech_confirmed: true },
      interventionSummary: null,
      followUps: [],
    });

    globalThis.document = {
      get hidden() { return hiddenFlag; },
      documentElement: { lang: 'fr' },
      getElementById: (id) => nodes.get(id) ?? null,
      createElement: (tagName) => makeEl(tagName),
      addEventListener: (t, fn) => {
        if (!docListeners.has(t)) docListeners.set(t, []);
        docListeners.get(t).push(fn);
      },
    };
    globalThis.location = { hash: `#mb=${mb}&sid=${sid}&k=${key}&a=${auth}&pn=Pharmacie&l=fr` };
    globalThis.setInterval = (fn, ms) => {
      activeInterval = { fn, ms };
      intervals.push(ms);
      return intervals.length;
    };
    globalThis.clearInterval = () => {
      activeInterval = null;
    };
    globalThis.fetch = async (_url, init = {}) => {
      fetchCount += 1;
      seenIfNoneMatch.push(init?.headers?.['if-none-match'] || null);
      if (seenIfNoneMatch.at(-1) === '"ps-1000"') {
        return { ok: false, status: 304, headers: new Headers({ etag: '"ps-1000"' }) };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ etag: '"ps-1000"' }),
        json: async () => ({ ok: true, envelope: sealed, updatedAt: 1000 }),
      };
    };

    const modPath = path.join(dir, 'suivi-backoff.mjs');
    await fs.writeFile(modPath, rewritten);
    await import(pathToFileURL(modPath).href);
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(intervals[0], 15_000, 'starts at 15s polling');
    assert.ok(activeInterval);

    // 2nd poll sends ETag and receives 304 without re-decrypting error.
    await activeInterval.fn();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(seenIfNoneMatch[1], '"ps-1000"');

    // Hiding tab clears interval completely.
    hiddenFlag = true;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    assert.equal(activeInterval, null, 'hidden tab pauses polling interval');

    // Returning to tab resumes interval and polls immediately.
    hiddenFlag = false;
    const beforeReturn = fetchCount;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(activeInterval !== null, 'visible tab resumes polling interval');
    assert.equal(fetchCount, beforeReturn + 1, 'visible tab triggers immediate status refresh');
  } finally {
    globalThis.document = prevGlobals.document;
    globalThis.location = prevGlobals.location;
    globalThis.fetch = prevGlobals.fetch;
    globalThis.setInterval = prevGlobals.setInterval;
    globalThis.clearInterval = prevGlobals.clearInterval;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('4A: PharmacyVault staff roster (PBKDF2 PIN), read access attribution, art. 265 register and CSV formula escaping', async () => {
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'RosterTest');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const pass = 'passphrase-equipe-2026';
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Équipe Test', phone: '5145550101', address: '100 Rue Principale, Montréal, QC H2X 1Y4' },
    passphrase: pass,
    iterations: 310_000,
    modules,
    idleTimeoutMs: 0,
  });

  assert.equal(vault.requiresStaffSelection(), false);
  await assert.rejects(
    vault.upsertStaffMember({ name: 'Trop Court', pin: '12' }),
    /staff-pin-too-short/,
  );

  const ph = await vault.upsertStaffMember({
    name: 'Marie-Claude Tremblay',
    role: 'pharmacist',
    initials: 'mct',
    licenseNumber: '214567',
    pin: '4829',
  });
  assert.equal(ph.initials, 'MCT');
  assert.equal(ph.hasPin, true);
  assert.equal('pinHash' in ph, false);
  assert.equal('pinSalt' in ph, false);
  assert.equal(vault.requiresStaffSelection(), true);

  // Defense-in-depth: dispatch blocks clinical actions until an active staff member is verified.
  const deniedCaseCreate = await vault.dispatch('pharmacy-case-create', {
    firstName: 'Jean',
    lastName: 'Bloqué',
    phone: '5145550199',
    reason: 'Renouvellement sans attribution',
  });
  assert.deepEqual(deniedCaseCreate, { ok: false, code: 'staff-selection-required' });
  const deniedCaseRead = await vault.dispatch('pharmacy-case', { id: 'nonexistent' });
  assert.deepEqual(deniedCaseRead, { ok: false, code: 'staff-selection-required' });

  await assert.rejects(
    vault.selectStaffMember(ph.id, { pin: '9999' }),
    /staff-pin-invalid/,
  );
  assert.equal(vault.requiresStaffSelection(), true);

  const selectedActor = await vault.selectStaffMember(ph.id, { pin: '4829' });
  assert.equal(selectedActor.name, 'Marie-Claude Tremblay');
  assert.equal(vault.requiresStaffSelection(), false);

  const created = await vault.dispatch('pharmacy-case-create', {
    firstName: 'Jean',
    lastName: 'Fictif',
    phone: '5145550188',
    reason: 'Renouvellement fictif',
  });
  assert.equal(created.ok, true);
  await vault.recordAccess('case.view', created.id, 'C001');

  const upsertAudit = vault.auditLog.find((e) => e.type === 'case.upsert' && e.entityId === created.id);
  const viewAudit = vault.auditLog.find((e) => e.type === 'audit.access' && e.entityId === created.id);
  assert.equal(upsertAudit?.actorName, 'Marie-Claude Tremblay');
  assert.equal(upsertAudit?.actorRole, 'pharmacist');
  assert.equal(upsertAudit?.actorLicense, '214567');
  assert.equal(viewAudit?.actorId, ph.id);
  assert.equal(viewAudit?.action, 'case.view');
  assert.equal(viewAudit?.detail, 'C001');

  // Test CSV formula-injection neutralization across both audit & art. 265 exports, plus honest minimization metadata.
  await vault.recordAccess('case.view', created.id, '=IMPORTXML("https://evil.example")');
  const loggedManual = await vault.recordCommunication({
    caseId: created.id,
    caseCode: 'C001',
    channel: 'fax-transfer',
    recipient: '=CMD("calc")',
    legalBasis: '-2+3',
    purpose: '+1+1',
    notes: '@SUM(A1)',
  });
  assert.equal(loggedManual.technicallyMinimized, false, 'recordCommunication must never overclaim depersonalized=true by default');
  assert.equal(loggedManual.payloadMinimization, 'nominative-full');
  assert.equal('depersonalized' in loggedManual, false);

  const auditCsv = vault.exportAuditLogCsv();
  assert.match(auditCsv, /"'=IMPORTXML\(""https:\/\/evil\.example""\)"/);
  const commCsv = vault.exportCommunicationsRegisterCsv();
  assert.match(commCsv, /\bpayload_minimization\b/);
  assert.doesNotMatch(commCsv, /^[^\n]*\bdepersonalized\b/m);
  assert.match(commCsv, /"'=CMD\(""calc""\)"/);
  assert.match(commCsv, /"'-2\+3"/);
  assert.match(commCsv, /"'\+1\+1"/);
  assert.match(commCsv, /"'@SUM\(A1\)"/);
  assert.equal(JSON.parse(vault.exportCommunicationsRegisterJson()).length, 1);

  vault.lock('done');
  assert.equal(vault.staffRoster.length, 0);
  assert.equal(vault.activeActor, null);

  const unlocked = await PharmacyVault.unlock({ adapter, secret: pass, modules, idleTimeoutMs: 0 });
  assert.equal(unlocked.listStaffMembers().length, 1);
  assert.equal(unlocked.requiresStaffSelection(), true);
  assert.equal(unlocked.communicationsLog.length, 1);
  const reSelected = await unlocked.selectStaffMember(ph.id, { pin: '4829' });
  assert.equal(reSelected.id, ph.id);

  await unlocked.deactivateStaffMember(ph.id);
  assert.equal(unlocked.activeActor, null);
  assert.equal(unlocked.listStaffMembers().length, 0);
  unlocked.lock('done');
});

test('4A: PharmacyVault preserves uncapped >1200 auditLog entries across snapshot and encrypted backup merge/replace', async () => {
  const storeA = createSharedMemoryStore();
  const adapterA = new MemoryVaultAdapter(storeA, 'UncappedA');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const pass = 'passphrase-uncapped-2026';
  const { vault: vaultA } = await PharmacyVault.create({
    adapter: adapterA,
    pharmacy: { name: 'Pharmacie Audit Complet', phone: '5145550102', address: '200 Rue Principale, Montréal, QC H2X 1Y4' },
    passphrase: pass,
    iterations: 310_000,
    modules,
    compactThreshold: 5000,
    idleTimeoutMs: 0,
  });

  await vaultA.upsertStaffMember({ name: 'Sophie ATP', role: 'atp', initials: 'SA' });
  const loggedAi = await vaultA.recordCommunication({
    channel: 'ai-clinical',
    recipient: 'AWS Bedrock Canada (Montréal uniquement)',
    legalBasis: 'Mandat de service (art. 77 LRSSS / art. 18.3 Loi 25)',
    purpose: 'Rédaction documentaire assistée (minimisation technique — non anonymisé)',
    technicallyMinimized: true,
    payloadMinimization: 'technical-minimization-not-anonymized',
  });
  assert.equal(loggedAi.technicallyMinimized, true);
  assert.equal(loggedAi.payloadMinimization, 'technical-minimization-not-anonymized');
  // Legacy snapshot entries with `{ depersonalized: true }` migrate cleanly to honest minimization metadata.
  vaultA.applyEvent({
    id: 'evt_legacy_comm_1',
    ts: Date.now() - 5_000_000,
    deviceId: vaultA.deviceId,
    actor: { id: 's1', name: 'Sophie ATP', role: 'atp', initials: 'SA', licenseNumber: '' },
    type: 'comm.log',
    entityId: null,
    payload: {
      entry: {
        id: 'legacy_comm_1',
        ts: Date.now() - 5_000_000,
        channel: 'ai-clinical',
        recipient: 'Bedrock legacy',
        legalBasis: 'Mandat art. 77 LRSSS',
        purpose: 'Note SOAP',
        depersonalized: true,
      },
    },
  });
  const migratedLegacy = JSON.parse(vaultA.exportCommunicationsRegisterJson()).find((e) => e.id === 'legacy_comm_1');
  assert.equal(migratedLegacy?.technicallyMinimized, true);
  assert.equal(migratedLegacy?.payloadMinimization, 'technical-minimization-not-anonymized');
  assert.equal('depersonalized' in migratedLegacy, false);

  const baseTs = Date.now() - 2_000_000;
  for (let i = 0; i < 1250; i += 1) {
    vaultA.applyEvent({
      id: `evt_uncapped_${i}`,
      ts: baseTs + i,
      deviceId: vaultA.deviceId,
      actor: { id: 's1', name: 'Sophie ATP', role: 'atp', initials: 'SA', licenseNumber: '' },
      type: 'audit.access',
      entityId: `case_${i}`,
      payload: { action: 'case.view', detail: `Dossier ${i}` },
    });
  }
  assert.ok(vaultA.auditLog.length >= 1250);

  const plainSnap = vaultA.exportPlainState();
  assert.equal(plainSnap.auditLog.length, vaultA.auditLog.length, 'snapshot must not cap auditLog at 500');
  await vaultA.compactNow();
  assert.ok(vaultA.auditLog.length >= 1250, 'compaction must not cap auditLog at 1000');

  const backupJson = await vaultA.exportBackup(pass, 310_000);
  vaultA.lock('done');

  const storeB = createSharedMemoryStore();
  const adapterB = new MemoryVaultAdapter(storeB, 'UncappedB');
  const { vault: vaultB } = await PharmacyVault.create({
    adapter: adapterB,
    pharmacy: { name: 'Pharmacie Audit Cible', phone: '5145550103', address: '300 Rue Principale, Montréal, QC H2X 1Y4' },
    passphrase: pass,
    iterations: 310_000,
    modules,
    idleTimeoutMs: 0,
  });
  await vaultB.recordCommunication({
    channel: 'fax-transfer',
    recipient: 'Clinique locale',
    legalBasis: 'Consentement patient',
    purpose: 'Transfert local',
    technicallyMinimized: false,
    payloadMinimization: 'nominative-full',
  });

  await vaultB.restoreBackup(backupJson, pass, { mode: 'merge' });
  assert.ok(vaultB.auditLog.length >= 1250, 'merge restore preserves >1200 audit entries');
  assert.equal(vaultB.communicationsLog.length, 3, 'merge restore preserves all art. 265 logs');
  assert.equal(vaultB.staffRoster.length, 1);

  await vaultB.restoreBackup(backupJson, pass, { mode: 'replace' });
  assert.ok(vaultB.auditLog.length >= 1250, 'replace restore preserves >1200 audit entries');
  assert.equal(vaultB.communicationsLog.length, 2);
  assert.equal(vaultB.staffRoster.length, 1);
  vaultB.lock('done');
});

test('Art. 77 clickwrap supplier mandate validates inputs, logs audit trail, persists across unlock/backup, and supports revocation', async () => {
  const actualHash = crypto.createHash('sha256').update(ART77_MANDATE_CANONICAL_TEXT, 'utf8').digest('hex');
  assert.equal(ART77_MANDATE_SHA256, actualHash);
  assert.equal(ART77_MANDATE_VERSION, '2026-12-24-v2');

  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'Art77Test');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const pass = 'passphrase-art77-2026';

  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Mandat Test', phone: '5145550111', address: '400 Rue Principale, Montréal, QC H2X 1Y4' },
    passphrase: pass,
    iterations: 310_000,
    modules,
    idleTimeoutMs: 0,
  });

  const initial = vault.getArt77Mandate();
  assert.equal(initial.acceptedCurrent, false);
  assert.equal(initial.record, null);

  await assert.rejects(vault.acceptArt77Mandate({ rprpName: '' }), /mandate-rprp-required/);
  await assert.rejects(vault.acceptArt77Mandate({ rprpName: 'Jean RPRP', rprpEmail: 'bad-email' }), /mandate-email-invalid/);
  await assert.rejects(vault.acceptArt77Mandate({ rprpName: 'Jean RPRP', neq: '1234' }), /mandate-neq-invalid/);
  await assert.rejects(
    vault.acceptArt77Mandate({ rprpName: 'Jean RPRP', scopes: { hostedAi: false, smsLink: false, zeroKnowledgeRelay: false } }),
    /mandate-scope-required/,
  );

  const staffMember = await vault.upsertStaffMember({ name: 'Dre Marie RPRP', role: 'pharmacist', licenseNumber: '198765' });
  await vault.selectStaffMember(staffMember.id);
  const accepted = await vault.acceptArt77Mandate({
    rprpName: 'Dre Marie RPRP',
    rprpTitle: 'Pharmacienne propriétaire',
    rprpEmail: 'rprp@pharmacie.example',
    neq: '1234 567 890',
    scopes: { hostedAi: true, smsLink: true, zeroKnowledgeRelay: false },
  });
  assert.equal(accepted.acceptedCurrent, true);
  assert.equal(accepted.record.version, ART77_MANDATE_VERSION);
  assert.equal(accepted.record.sha256, ART77_MANDATE_SHA256);
  assert.equal(accepted.record.neq, '1234567890');
  assert.equal(accepted.record.actorName, 'Dre Marie RPRP');
  assert.equal(vault.auditLog.some((e) => e.type === 'mandate.art77' && e.actorName === 'Dre Marie RPRP'), true);

  const proof = JSON.parse(vault.exportArt77MandateJson());
  assert.equal(proof.acceptedCurrent, true);
  assert.equal(proof.contractUrl, 'https://pharmasoins.ca/contrat-art77');
  assert.equal(proof.record.neq, '1234567890');

  vault.lock('done');
  const reopened = await PharmacyVault.unlock({ adapter, secret: pass, modules, idleTimeoutMs: 0 });
  assert.equal(reopened.getArt77Mandate().acceptedCurrent, true);
  assert.equal(reopened.getArt77Mandate().record.rprpName, 'Dre Marie RPRP');

  const revoked = await reopened.revokeArt77Mandate({ reason: 'Passage auto-hébergé' });
  assert.equal(revoked.acceptedCurrent, false);
  assert.equal(revoked.record.status, 'revoked');
  assert.equal(revoked.record.revokeReason, 'Passage auto-hébergé');
  assert.ok(revoked.record.acceptedAt);
  reopened.lock('done');

  const storeOnboard = createSharedMemoryStore();
  const { vault: onboardVault } = await PharmacyVault.create({
    adapter: new MemoryVaultAdapter(storeOnboard, 'Art77Onboard'),
    pharmacy: { name: 'Pharmacie Accueil', phone: '5145550112', address: '410 Rue Principale, Montréal, QC H2X 1Y4' },
    passphrase: pass,
    iterations: 310_000,
    modules,
    idleTimeoutMs: 0,
    art77Mandate: {
      rprpName: 'Marc Proprio RPRP',
      scopes: { hostedAi: true, smsLink: false, zeroKnowledgeRelay: true },
    },
  });
  assert.equal(onboardVault.getArt77Mandate().acceptedCurrent, true);
  assert.equal(onboardVault.getArt77Mandate().record.rprpName, 'Marc Proprio RPRP');
  assert.equal(onboardVault.auditLog.some((e) => e.type === 'mandate.art77'), true);
  onboardVault.lock('done');
});

test('Compliance checklist and patient portability/access + 30-day rights tracker isolate single patient and persist', async () => {
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'RightsTest');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') }, vaccDomain };
  const pass = 'passphrase-rights-2026';

  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Droits Patient', phone: '5145550199', address: '500 Rue Principale, Montréal, QC H2X 1Y4' },
    passphrase: pass,
    iterations: 310_000,
    modules,
    idleTimeoutMs: 0,
  });

  // 1. Adoption checklist starts at 0/4 and persists updates.
  assert.equal(vault.getComplianceChecklist().completedCount, 0);
  const updatedChk = await vault.updateComplianceChecklist({ efvpCompleted: true, backupTested: true });
  assert.equal(updatedChk.completedCount, 2);
  assert.equal(updatedChk.efvpCompleted, true);
  assert.equal(updatedChk.backupTested, true);

  // 2. Create two separate synthetic patients + cases + follow-ups + vaccination records + comm log.
  const staff = await vault.upsertStaffMember({ name: 'Claire Pharmacienne', role: 'pharmacist', licenseNumber: '204455' });
  await vault.selectStaffMember(staff.id);

  const cA = await vault.dispatch('pharmacy-case-create', {
    firstName: 'Alice',
    lastName: 'Exemple',
    phone: '5145550101',
    reason: 'Renouvellement anticoagulant',
    ramq: 'EXEA85051201',
  });
  const cB = await vault.dispatch('pharmacy-case-create', {
    firstName: 'Bruno',
    lastName: 'Autre',
    phone: '5145550202',
    reason: 'Toux',
    ramq: 'AUTB79020201',
  });
  assert.equal(cA.ok, true);
  assert.equal(cB.ok, true);
  await vault.dispatch('pharmacy-followup-create-by-case', {
    id: cA.id,
    firstDueOn: '2026-12-28',
    actType: 'suivi-clinique',
    note: 'Suivi Alice uniquement',
  });
  await vault.dispatch('pharmacy-followup-create-by-case', {
    id: cB.id,
    firstDueOn: '2026-12-29',
    actType: 'suivi-clinique',
    note: 'Suivi Bruno à exclure',
  });
  await vault.dispatch('pharmacy-vaccination-appointment-save', {
    id: 'vacc-alice-1',
    baseRevision: 0,
    appointment: {
      id: 'vacc-alice-1',
      date: '2026-12-24',
      time: '10:00',
      name: 'Alice Exemple',
      phone: '5145550101',
      ramq: 'EXEA85051201',
      birthDate: '1985-05-12',
      vaccines: { grippe: true },
      status: 'planifie',
    },
  });
  await vault.recordCommunication({
    caseId: cA.id,
    caseCode: cA.caseCode,
    channel: 'prescriber-consult',
    recipient: 'Clinique Saint-Laurent',
    legalBasis: 'Soins pharmaceutiques (art. 62 LRSSS)',
    purpose: 'Ajustement dose Alice',
    payloadMinimization: 'nominative-full',
  });

  // 3. Export Patient A portability JSON -> strictly contains Patient A only and logs audit + art. 265.
  const { json: portJson, bundle } = await vault.exportPatientPortabilityJson({
    caseIds: [cA.id],
    ramq: 'EXEA85051201',
    phone: '5145550101',
    name: 'Alice Exemple',
  });
  const parsed = JSON.parse(portJson);
  assert.equal(parsed.schema, PATIENT_PORTABILITY_SCHEMA);
  assert.equal(parsed.counts.cases, 1);
  assert.equal(parsed.counts.followUps, 1);
  assert.equal(parsed.counts.vaccinationAppointments, 1);
  assert.equal(parsed.counts.communications, 1);
  assert.equal(parsed.cases[0].id, cA.id);
  assert.doesNotMatch(portJson, /Bruno Autre|AUTB79020201|Suivi Bruno/);
  assert.ok(bundle.counts.cases === 1);

  const portAudit = vault.auditLog.find((e) => e.action === 'patient.portability-export');
  assert.ok(portAudit, 'portability export must append an audit.access entry');
  assert.doesNotMatch(String(portAudit.detail || ''), /Alice|EXEA/);
  assert.equal(vault.communicationsLog.some((e) => e.channel === 'patient-portability'), true);

  await vault.recordPatientAccessPrint({ caseIds: [cA.id], name: 'Alice Exemple', phone: '5145550101' });
  assert.equal(vault.auditLog.some((e) => e.action === 'patient.access-print'), true);
  assert.equal(vault.communicationsLog.some((e) => e.channel === 'patient-access-print'), true);

  // 4. 30-day rights request tracker + CSV formula injection defense + reload persistence.
  const req = await vault.recordRightsRequest({
    patientLabel: '=HYPERLINK("https://bad.example","Alice")',
    type: 'portability',
    requestedAt: '2026-12-01',
    identityVerified: true,
    notes: '+CMD test',
  });
  assert.equal(req.dueAt, '2026-12-31', 'must auto-compute 30 calendar day statutory due date');
  const csv = vault.exportRightsRequestsCsv();
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"'\+CMD test/);

  const fulfilled = await vault.updateRightsRequestStatus(req.id, {
    status: 'fulfilled',
    resolutionNote: 'Copie JSON remise en personne',
  });
  assert.equal(fulfilled.status, 'fulfilled');
  assert.ok(fulfilled.resolvedAt);

  vault.lock('done');
  const reopened = await PharmacyVault.unlock({ adapter, secret: pass, modules, idleTimeoutMs: 0 });
  assert.equal(reopened.getComplianceChecklist().completedCount, 2);
  assert.equal(reopened.listRightsRequests().length, 1);
  assert.equal(reopened.listRightsRequests()[0].status, 'fulfilled');
  reopened.lock('done');
});

test('Retention policy defaults to 730 days, blocks legal holds & pending follow-ups, purges safely with destruction cert, and never resurrects on merge backup', async () => {
  const store = createSharedMemoryStore();
  const adapter = new MemoryVaultAdapter(store, 'RetentionTest');
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const pass = 'passphrase-retention-2026';

  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Rétention OPQ', phone: '5145550188', address: '600 Rue Principale, Montréal, QC H2X 1Y4' },
    passphrase: pass,
    iterations: 310_000,
    modules,
    idleTimeoutMs: 0,
  });

  assert.equal(vault.getRetentionPolicy().closedCaseRetentionDays, DEFAULT_CLOSED_CASE_RETENTION_DAYS);
  assert.equal(DEFAULT_CLOSED_CASE_RETENTION_DAYS, 730);
  await assert.rejects(vault.setRetentionPolicy({ closedCaseRetentionDays: 10 }), /retention-days-invalid/);
  await assert.rejects(vault.setRetentionPolicy({ closedCaseRetentionDays: 9999 }), /retention-days-invalid/);
  await vault.setRetentionPolicy({ closedCaseRetentionDays: 30 });

  const baseNow = Date.parse('2026-12-17T12:00:00Z');
  const oldTs = baseNow - 45 * 86_400_000;
  const recentTs = baseNow - 5 * 86_400_000;

  const caseA = await vault.dispatch('pharmacy-case-create', { firstName: 'CasAncien', lastName: 'Purgable', phone: '5145550111', reason: 'Fermé ancien' });
  const caseB = await vault.dispatch('pharmacy-case-create', { firstName: 'CasGel', lastName: 'Legal', phone: '5145550112', reason: 'Sous gel' });
  const caseC = await vault.dispatch('pharmacy-case-create', { firstName: 'CasSuivi', lastName: 'Actif', phone: '5145550113', reason: 'Suivi pending' });
  const caseD = await vault.dispatch('pharmacy-case-create', { firstName: 'CasOuvert', lastName: 'Ancien', phone: '5145550114', reason: 'Ouvert ancien' });
  const caseE = await vault.dispatch('pharmacy-case-create', { firstName: 'CasRecent', lastName: 'Clos', phone: '5145550115', reason: 'Récent' });
  for (const created of [caseA, caseB, caseC, caseD, caseE]) assert.equal(created.ok, true);

  for (const id of [caseA.id, caseB.id, caseC.id, caseE.id]) {
    await vault.dispatch('pharmacy-case-status', { id, status: 'done' });
  }
  const fuA = await vault.dispatch('pharmacy-followup-create-by-case', { id: caseA.id, firstDueOn: '2026-10-01', note: 'Suivi complété' });
  await vault.dispatch('pharmacy-followup-update', { id: fuA.followUps[0].id, status: 'completed', outcome: 'stable' });
  await vault.dispatch('pharmacy-followup-create-by-case', { id: caseC.id, firstDueOn: '2026-12-20', note: 'Suivi en attente' });
  await vault.setCaseLegalHold(caseB.id, true, 'Dossier contesté / conservation');

  // Simulate passage of time (> 45 days) for A, B, C, D while keeping E recent.
  for (const id of [caseA.id, caseB.id, caseC.id, caseD.id]) {
    vault.cases.get(id).updatedAt = oldTs;
  }
  vault.cases.get(caseE.id).updatedAt = recentTs;

  // Legal hold must also block manual delete via dispatch.
  const delHoldRes = await vault.dispatch('pharmacy-case-delete', { id: caseB.id });
  assert.deepEqual(delHoldRes, { ok: false, code: 'case-legal-hold' });

  // Dry-run preview identifies ONLY caseA.
  const preview = vault.previewRetentionPurge({ retentionDays: 30, now: baseNow });
  assert.equal(preview.eligibleCount, 1);
  assert.equal(preview.eligibleCases[0].id, caseA.id);
  assert.equal(preview.skippedLegalHold, 1);
  assert.equal(preview.skippedPendingFollowUp, 1);

  // Confirm flag is mandatory.
  await assert.rejects(vault.executeRetentionPurge({ retentionDays: 30, confirm: false, now: baseNow }), /retention-purge-confirm-required/);

  // Export an encrypted backup BEFORE purging so we can verify merge restore never resurrects caseA.
  const prePurgeBackup = await vault.exportBackup(pass, 310_000);

  const purgeRes = await vault.executeRetentionPurge({
    retentionDays: 30,
    confirm: true,
    reason: 'Destruction périodique OPQ test',
    now: baseNow,
  });
  assert.equal(purgeRes.purgedCount, 1);
  assert.equal(purgeRes.purgedFollowUpCount, 1);
  assert.equal(vault.cases.has(caseA.id), false);
  assert.equal(vault.followUps.has(fuA.followUps[0].id), false);
  assert.equal(vault.cases.has(caseB.id), true);
  assert.equal(vault.cases.has(caseC.id), true);
  assert.equal(vault.cases.has(caseD.id), true);
  assert.equal(vault.cases.has(caseE.id), true);

  const purgeAudit = vault.auditLog.find((e) => e.type === 'retention.purge');
  assert.ok(purgeAudit);
  assert.doesNotMatch(String(purgeAudit.detail || ''), /CasAncien/);

  const certExport = JSON.parse(vault.exportDestructionCertificateJson());
  assert.equal(certExport.schema, DESTRUCTION_CERTIFICATE_SCHEMA);
  assert.equal(certExport.certificate.purgedCaseCount, 1);

  // Merging an older pre-purge backup MUST NOT resurrect caseA or its follow-up.
  await vault.restoreBackup(prePurgeBackup, pass, { mode: 'merge' });
  assert.equal(vault.cases.has(caseA.id), false, 'purged case must never resurrect on merge backup');
  assert.equal(vault.followUps.has(fuA.followUps[0].id), false, 'purged followUp must never resurrect on merge backup');
  assert.equal(vault.cases.has(caseB.id), true);
  assert.equal(vault.isCaseOnLegalHold(caseB.id), true);
  vault.lock('done');
});

test('encrypted lab chat syncs tabs, messages, linked records, archive state, and independent per-poste unread cursors', async () => {
  const store = createSharedMemoryStore();
  const adapterA = new MemoryVaultAdapter(store, 'shared-chat');
  const adapterB = new MemoryVaultAdapter(store, 'shared-chat');
  const modules = { crypto: vaultCrypto, clinicalMetrics, vaccDomain };
  const pass = 'ChatTestPass2026!';

  const { vault: vaultA } = await PharmacyVault.create({
    adapter: adapterA,
    pharmacy: { name: 'Pharmacie Clavardage Test' },
    passphrase: pass,
    iterations: 310_000,
    modules,
    deviceId: 'poste-a',
    idleTimeoutMs: 0,
  });
  const vaultB = await PharmacyVault.unlock({
    adapter: adapterB,
    secret: pass,
    modules,
    deviceId: 'poste-b',
    idleTimeoutMs: 0,
  });

  // Create synthetic Consultation, Suivi, and Vaccination records to link from chat.
  const cRes = await vaultA.dispatch('pharmacy-case-create', {
    intent: 'symptoms',
    urgency: 'semi-urgent',
    firstName: 'Camille',
    lastName: 'Clavardage',
    phone: '5145550191',
    reason: 'Renouvellement synthétique',
  });
  assert.equal(cRes.ok, true);
  const fuRes = await vaultA.dispatch('pharmacy-followup-create-by-case', {
    id: cRes.id,
    actType: 'suivi-clinique',
    firstDueOn: '2026-12-28',
    plannedCount: 1,
    note: 'Vérifier tolérance synthétique',
  });
  assert.equal(fuRes.ok, true);
  const vacRes = await vaultA.dispatch('pharmacy-vaccination-appointment-save', {
    id: 'vacc-chat-1',
    baseRevision: 0,
    appointment: {
      id: 'vacc-chat-1',
      date: '2026-12-29',
      time: '10:00',
      name: 'Noemie VaccTest',
      phone: '514-555-0192',
      ramq: 'VACC62020202',
      birthDate: '1962-02-02',
      vaccines: { grippe: true },
      vaccineDetails: { grippeProduct: 'regulier' },
      status: 'planifie',
    },
  });
  assert.equal(vacRes.ok, true);

  const linkOpts = await vaultA.dispatch('pharmacy-chat-link-options', {});
  assert.equal(linkOpts.ok, true);
  assert.equal(linkOpts.items.consultations.some((i) => i.recordId === cRes.id), true);
  assert.equal(linkOpts.items.followups.some((i) => i.recordId === fuRes.followUps[0].id), true);
  assert.equal(linkOpts.items.vaccinations.some((i) => i.recordId === 'vacc-chat-1'), true);

  // Per-poste local session IDs & storage helpers (using in-memory storage mock).
  const mkStorage = () => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
    };
  };
  const storA = mkStorage();
  const storB = mkStorage();
  const storC = mkStorage();
  const scope = getChatStoragePrefix(vaultA.meta.vaultId, vaultA.adapter.kind);
  const sessionA = getOrCreateLocalChatSessionId(scope, storA);
  const sessionB = getOrCreateLocalChatSessionId(scope, storB);
  const sessionC = getOrCreateLocalChatSessionId(scope, storC);
  assert.notEqual(sessionA, sessionB);
  assert.notEqual(sessionB, sessionC);
  assert.equal(getOrCreateLocalChatSessionId(scope, storA), sessionA);

  saveLocalChatSenders(scope, {
    activeId: 'local-alex',
    activeSource: 'local',
    activeName: 'Alex Pharm',
    activeRole: 'pharmacist',
    localSenders: [{ id: 'local-alex', name: 'Alex Pharm', role: 'pharmacist', lastUsedAt: 100 }],
  }, storA);
  assert.equal(loadLocalChatSenders(scope, storA).activeName, 'Alex Pharm');

  // Create a custom tab, rename it, pin a Consultation, and post a linked message on Poste A.
  const tabCreate = await vaultA.dispatch('pharmacy-chat-tab-save', {
    title: 'Comptoir 1',
    createdBy: 'Alex Pharm',
  });
  assert.equal(tabCreate.ok, true);
  const renamed = await vaultA.dispatch('pharmacy-chat-tab-save', {
    id: tabCreate.tab.id,
    title: 'Piluliers',
  });
  assert.equal(renamed.ok, true);
  assert.equal(renamed.tab.title, 'Piluliers');

  const consultLink = linkOpts.items.consultations.find((i) => i.recordId === cRes.id);
  const fuLink = linkOpts.items.followups.find((i) => i.recordId === fuRes.followUps[0].id);
  const vaccLink = linkOpts.items.vaccinations.find((i) => i.recordId === 'vacc-chat-1');

  const pinned = await vaultA.dispatch('pharmacy-chat-tab-save', {
    id: tabCreate.tab.id,
    pinnedLink: consultLink,
    pinnedBy: 'Alex Pharm',
  });
  assert.equal(pinned.ok, true);
  assert.equal(pinned.tab.pinnedLink.recordId, cRes.id);

  const secretChatPhrase = 'Verification-unique-RX-synth-9988';
  const msg1 = await vaultA.dispatch('pharmacy-chat-message-add', {
    tabId: DEFAULT_CHAT_TAB_ID,
    senderName: 'Alex Pharm',
    senderRole: 'pharmacist',
    senderSessionId: sessionA,
    text: secretChatPhrase,
    links: [consultLink, fuLink, vaccLink],
  });
  assert.equal(msg1.ok, true);
  const msg2 = await vaultA.dispatch('pharmacy-chat-message-add', {
    tabId: tabCreate.tab.id,
    senderName: 'Alex Pharm',
    senderRole: 'pharmacist',
    senderSessionId: sessionA,
    text: 'Vérifier pilulier jeudi',
  });
  assert.equal(msg2.ok, true);

  // Zero plaintext message text in sealed event files on the adapter AND zero detail in auditLog.
  const eventFiles = await adapterA.listEventFiles();
  assert.ok(eventFiles.length > 0);
  for (const rel of eventFiles) {
    const sealed = JSON.stringify(await adapterA.readEventFile(rel));
    assert.equal(sealed.includes(secretChatPhrase), false, 'sealed event must never expose plaintext chat');
    assert.equal(sealed.includes('Camille Clavardage'), false, 'sealed event must never expose patient name');
  }
  const chatAudit = vaultA.auditLog.filter((e) => e.type === 'chat.message.add' || e.type === 'chat.tab.upsert');
  assert.ok(chatAudit.length >= 4);
  for (const entry of chatAudit) {
    assert.equal(entry.detail, null, 'chat audit entries must not store message text or patient names');
  }

  // Sync to Poste B and check independent unread cursors across A, B, and C.
  await vaultB.syncNow();
  const getB = await vaultB.dispatch('pharmacy-chat-get', {});
  assert.equal(getB.ok, true);
  assert.equal(getB.chat.tabs.find((t) => t.id === tabCreate.tab.id)?.title, 'Piluliers');
  assert.equal(getB.chat.tabs.find((t) => t.id === tabCreate.tab.id)?.pinnedLink?.recordId, cRes.id);
  assert.equal(getB.chat.messages.length, 2);

  // Own messages on A are not unread.
  assert.equal(computeChatUnreadSummary(vaultA.chat, { sessionId: sessionA, readCursors: loadLocalChatReadCursors(scope, storA) }).total, 0);
  // Both messages are unread on B and C.
  assert.equal(computeChatUnreadSummary(vaultB.chat, { sessionId: sessionB, readCursors: loadLocalChatReadCursors(scope, storB) }).total, 2);
  assert.equal(computeChatUnreadSummary(vaultB.chat, { sessionId: sessionC, readCursors: loadLocalChatReadCursors(scope, storC) }).total, 2);

  // Reading DEFAULT_CHAT_TAB_ID on B clears only that tab on B, NOT on C.
  saveLocalChatReadCursors(scope, { [DEFAULT_CHAT_TAB_ID]: msg1.message.createdAt }, storB);
  const unreadB = computeChatUnreadSummary(vaultB.chat, { sessionId: sessionB, readCursors: loadLocalChatReadCursors(scope, storB) });
  assert.equal(unreadB.total, 1);
  assert.equal(unreadB.byTab[DEFAULT_CHAT_TAB_ID] || 0, 0);
  assert.equal(unreadB.byTab[tabCreate.tab.id], 1);
  assert.equal(computeChatUnreadSummary(vaultB.chat, { sessionId: sessionC, readCursors: loadLocalChatReadCursors(scope, storC) }).total, 2);

  // Archiving the custom tab blocks new messages there and removes it from active unread header count.
  const archRes = await vaultA.dispatch('pharmacy-chat-tab-save', { id: tabCreate.tab.id, archived: true });
  assert.equal(archRes.ok, true);
  const blockedSend = await vaultA.dispatch('pharmacy-chat-message-add', {
    tabId: tabCreate.tab.id,
    senderName: 'Alex Pharm',
    text: 'Should fail',
  });
  assert.equal(blockedSend.ok, false);
  assert.equal(blockedSend.code, 'chat-tab-archived');

  await vaultB.syncNow();
  const unreadBArchived = computeChatUnreadSummary(vaultB.chat, { sessionId: sessionB, readCursors: loadLocalChatReadCursors(scope, storB) });
  assert.equal(unreadBArchived.total, 0, 'archived tab unread count excluded from header badge');

  // Unpin + restore works cleanly.
  const restoredTab = await vaultA.dispatch('pharmacy-chat-tab-save', { id: tabCreate.tab.id, archived: false, clearPinnedLink: true });
  assert.equal(restoredTab.ok, true);
  assert.equal(restoredTab.tab.archived, false);
  assert.equal(restoredTab.tab.pinnedLink, null);

  // Backup export + merge restore preserves chat tabs and messages.
  const backupJson = await vaultA.exportBackup(pass, 310_000);
  const extraMsg = await vaultA.dispatch('pharmacy-chat-message-add', {
    tabId: tabCreate.tab.id,
    senderName: 'Marie Tech',
    senderRole: 'atp',
    senderSessionId: sessionB,
    text: 'Après sauvegarde',
  });
  assert.equal(extraMsg.ok, true);
  await vaultA.restoreBackup(backupJson, pass, { mode: 'merge' });
  assert.equal(vaultA.chat.messages.length, 3);
  await vaultA.restoreBackup(backupJson, pass, { mode: 'replace' });
  assert.equal(vaultA.chat.messages.length, 2);

  // Locking wipes in-memory chat state.
  vaultA.lock('done');
  assert.equal(vaultA.chat.messages.length, 0);
  vaultB.lock('done');
});

test('Remote mode Actualiser awaits queued forced sync, bypasses unavailableUntil, and keeps 30s visible WS safety net', async () => {
  const remoteStore = createSharedMemoryStore();
  const backing = new MemoryVaultAdapter(remoteStore, 'RemoteBacking');
  let releaseManifest = null;
  let manifestPaused = false;
  const remoteAdapter = {
    kind: 'remote',
    label: 'Remote UX15',
    async reconnect() { return true; },
    async readMeta() { return backing.readMeta(); },
    async writeMeta(m) { return backing.writeMeta(m); },
    async readManifest() {
      if (manifestPaused) {
        await new Promise((resolve) => { releaseManifest = resolve; });
      }
      const events = await backing.listEventFiles();
      return { ok: true, updatedAt: 1000, hasSnapshot: Boolean(await backing.readLatestSnapshot()), eventCount: events.length, inboxCount: 0 };
    },
    async readLatestSnapshot() { return backing.readLatestSnapshot(); },
    async writeLatestSnapshot(s) { return backing.writeLatestSnapshot(s); },
    async listEventFiles(m) { return backing.listEventFiles(m); },
    async readEventFile(p) { return backing.readEventFile(p); },
    async writeEventFile(p, o) { return backing.writeEventFile(p, o); },
    async listInboxFiles() { return []; },
    async readInboxFile() { return null; },
    async writeInboxFile() {},
    async deleteInboxFile() {},
  };

  let pendingPublicMessages = [];
  const listCalls = [];
  const inboxClient = {
    unavailableUntil: Date.now() + 5 * 60_000,
    async listMessages(authOpts) {
      listCalls.push(Boolean(authOpts?.bypassUnavailable));
      if (!authOpts?.bypassUnavailable && this.unavailableUntil > Date.now()) return [];
      const out = pendingPublicMessages;
      pendingPublicMessages = [];
      return out;
    },
    async deleteFile() { return true; },
  };

  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const { vault } = await PharmacyVault.create({
    adapter: remoteAdapter,
    pharmacy: { name: 'Pharmacie Distante UX15' },
    passphrase: 'passphrase-secrete-1234',
    iterations: 310_000,
    modules,
    publicInboxClient: inboxClient,
    idleTimeoutMs: 0,
  });

  // Initial sync settles manifest signature cache.
  await vault.syncNow({ initial: true });
  vault._remoteLastCheckAt = 0;

  // Deposit a patient submission encrypted for the pharmacy's public ECDH key.
  const sealed1 = await vaultCrypto.sealInboxSubmission(
    vault.meta.inboxIdentity.publicJwk,
    vault.meta.vaultId,
    {
      submissionId: 'a'.repeat(32),
      approach: 'web',
      urgency: 'non-urgent',
      form: {
        identity: { firstName: 'Claire', lastName: 'Test', phone: '514-555-0101' },
        answers: { category: 'symptomes', reason: 'Mal de gorge' },
      },
      sentAt: new Date().toISOString(),
    },
  );
  pendingPublicMessages = [{ file: 'sub1.enc', envelope: sealed1 }];

  // Start an in-flight background sync that is paused on readManifest() (and would skip public inbox).
  vault._lastPublicInboxPollAt = Date.now();
  manifestPaused = true;
  const bgSync = vault.syncNow({ background: true });
  await new Promise((r) => setTimeout(r, 10));

  // Click Actualiser while background sync is still in flight; it must wait for the queued forced sync
  // AND bypass unavailableUntil to ingest the submission immediately.
  const manualSync = vault.syncNow({ forceCloud: true, forceFullMirror: true });
  manifestPaused = false;
  releaseManifest?.();
  await bgSync;
  const manualRes = await manualSync;
  assert.equal(manualRes.changed, true, 'manual Actualiser resolves with queued forced sync result');
  assert.equal(manualRes.received.length, 1, 'manual Actualiser ingests pending public-inbox submission');
  assert.equal(vault.cases.size, 1);
  assert.equal(listCalls.at(-1), true, 'forced sync passes bypassUnavailable=true');

  // Now simulate an open WebSocket that misses a push on a visible remote dashboard:
  // after 31 seconds (not 10 minutes!), a normal background poll must pick up the new submission.
  inboxClient.unavailableUntil = 0;
  vault._inboxSocketOpen = true;
  vault._lastPublicInboxPollAt = Date.now() - 31_000;
  const sealed2 = await vaultCrypto.sealInboxSubmission(
    vault.meta.inboxIdentity.publicJwk,
    vault.meta.vaultId,
    {
      submissionId: 'b'.repeat(32),
      approach: 'web',
      urgency: 'non-urgent',
      form: {
        identity: { firstName: 'Marc', lastName: 'Test', phone: '514-555-0102' },
        answers: { category: 'symptomes', reason: 'Toux' },
      },
      sentAt: new Date().toISOString(),
    },
  );
  pendingPublicMessages = [{ file: 'sub2.enc', envelope: sealed2 }];
  const safetyRes = await vault.syncNow({ background: true });
  assert.equal(safetyRes.changed, true, 'visible remote mode polls public-inbox within 30s safety net even with WS open');
  assert.equal(safetyRes.received.length, 1);
  assert.equal(vault.cases.size, 2);

  vault.lock('done');
});
