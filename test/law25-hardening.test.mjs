import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import { PATIENT_CONSENT_VERSION, PRIVACY_OFFICER_EMAIL } from '../clinical/shared/privacy-governance.mjs';
import { normalizePrivacyConsent } from '../clinical/consultation/schema.mjs';
import { isDevOtpCodeAllowed, handleRemoteVaultRequest, createMemoryRemoteVaultStore } from '../cloudflare/worker/remote-vault-core.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('new passwordless vaults require the direct-open acknowledgement; legacy vaults still open', async () => {
  await assert.rejects(
    () => vaultCrypto.createVaultMeta({
      pharmacy: { name: 'Pharmacie Loi25' }, passphrase: '', accessMode: 'direct',
    }),
    /DIRECT_OPEN_RISK_ACK_REQUIRED/,
  );
  const direct = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie Loi25' },
    passphrase: '',
    accessMode: 'direct',
    acknowledgeDirectOpenRisk: true,
  });
  assert.equal(direct.meta.accessMode, 'direct');
  assert.match(direct.meta.directOpenRiskAcknowledgedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(vaultCrypto.isVaultPasswordless(direct.meta), true);
  const opened = await vaultCrypto.unlockVaultMeta(direct.meta);
  assert.ok(opened.vmk);

  const legacy = { ...direct.meta };
  delete legacy.directOpenRiskAcknowledgedAt;
  const legacyOpened = await vaultCrypto.unlockVaultMeta(legacy);
  assert.ok(legacyOpened.vmk, 'legacy passwordless vault without the new timestamp still opens');
  assert.equal(vaultCrypto.isVaultPasswordless(legacy), true);

  const passwordVault = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie MotDePasse' },
    passphrase: 'StrongPharmacyPassword2026!',
  });
  assert.equal(passwordVault.meta.accessMode, 'passphrase');
  assert.equal(vaultCrypto.isVaultPasswordless(passwordVault.meta), false);
});

test('dev OTP is limited to explicit local development and fails closed elsewhere', async () => {
  const local = new Request('http://127.0.0.1:8787/api/remote-vault/enroll/start', {
    headers: { host: '127.0.0.1:8787' },
  });
  const localhost = new Request('http://localhost:8787/api/remote-vault/enroll/start', {
    headers: { host: 'localhost:8787' },
  });
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'true' }, local), true);
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'true' }, localhost), true);
  assert.equal(isDevOtpCodeAllowed({}, local), false);
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'false' }, local), false);
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'true', ENVIRONMENT: 'production' }, local), false);
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'true', ENVIRONMENT: 'preview', NODE_ENV: 'production' }, local), false);
  for (const url of [
    'https://pharmasoins.ca/api/remote-vault/enroll/start',
    'https://pharmasoins-relay.workers.dev/api/remote-vault/enroll/start',
    'https://pharmasoins-git.pages.dev/api/remote-vault/enroll/start',
  ]) {
    assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'true' }, new Request(url)), false, url);
  }
  assert.equal(isDevOtpCodeAllowed(
    { REMOTE_VAULT_ALLOW_DEV_CODE: 'true' },
    new Request('http://127.0.0.1:8787/api/remote-vault/enroll/start', { headers: { host: 'pharmasoins.ca' } }),
  ), false);

  const errors = [];
  const origError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    const store = createMemoryRemoteVaultStore();
    const res = await handleRemoteVaultRequest(
      new Request('https://pharmasoins.ca/api/remote-vault/enroll/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'pharmasoins.ca' },
        body: JSON.stringify({
          email: 'audit@pharmasoins.example',
          vaultId: '0123456789abcdef0123456789abcdef',
          pharmacyName: 'Pharmacie Audit',
        }),
      }),
      { REMOTE_VAULT_ALLOW_DEV_CODE: 'true', ENVIRONMENT: 'production' },
      { store },
    );
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.devCode, undefined);
    assert.ok(errors.some((line) => line.includes('[remote-vault] REMOTE_VAULT_ALLOW_DEV_CODE ignored: forbidden outside local dev host')));
  } finally {
    console.error = origError;
  }
});

test('privacy consent metadata is versioned and backward-compatible with legacy records', () => {
  assert.equal(PATIENT_CONSENT_VERSION, '2026-12-loi25-rgam-v1');
  assert.equal(PRIVACY_OFFICER_EMAIL, 'confidentialite@pharmasoins.ca');
  const absent = normalizePrivacyConsent(undefined);
  assert.equal(absent.ok, true);
  assert.equal(absent.privacyConsent, null);
  assert.equal(normalizePrivacyConsent(undefined, { requireAccepted: true }).ok, false);
  const valid = normalizePrivacyConsent({
    accepted: true,
    version: PATIENT_CONSENT_VERSION,
    acceptedAt: '2026-12-11T12:00:00.000Z',
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.privacyConsent, {
    accepted: true,
    version: PATIENT_CONSENT_VERSION,
    acceptedAt: '2026-12-11T12:00:00.000Z',
  });
  assert.equal(normalizePrivacyConsent({ accepted: false, version: PATIENT_CONSENT_VERSION }).ok, false);
  assert.equal(normalizePrivacyConsent({ accepted: true, version: 'old-version' }).ok, false);
  assert.equal(normalizePrivacyConsent({ accepted: true, version: PATIENT_CONSENT_VERSION }).privacyConsent.accepted, true);
});

test('Law 25 governance docs carry the RPRP contact, Montreal region, register and vendor DPAs', () => {
  const efvp = read('docs/vendor-efvp-checklist.md');
  const adoption = read('docs/adoption-loi25-pharmacie.md');
  const incident = read('docs/incident-response.md');
  for (const doc of [efvp, adoption, incident]) {
    assert.match(doc, /confidentialite@pharmasoins\.ca/);
  }
  assert.match(efvp, /northamerica-northeast1/);
  assert.match(efvp, /https:\/\/cloud\.google\.com\/terms\/data-processing-addendum/);
  assert.match(efvp, /https:\/\/www\.cloudflare\.com\/cloudflare-customer-dpa\//);
  assert.match(efvp, /https:\/\/telnyx\.com\/legal\/data-processing-addendum/);
  assert.match(efvp, /https:\/\/resend\.com\/security\/gdpr/);
  assert.match(incident, /MOD_registre-incident\.pdf/);
  assert.match(incident, /cai\.gouv\.qc\.ca/);
  assert.match(incident, /5 ans|5 years/);
  assert.match(adoption, /RPRP/);
});
