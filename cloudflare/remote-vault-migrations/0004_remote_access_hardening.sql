-- Trusted device tokens for 2FA remote access logins (zero-PHI: stores only SHA-256 token hash, vault_id, and epoch timestamps).
-- Apply with: npx wrangler@4 d1 execute pharmasoins-remote-vault --remote --file cloudflare/remote-vault-migrations/0004_remote_access_hardening.sql

CREATE TABLE IF NOT EXISTS remote_vault_trusted_devices (
  device_hash TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_remote_vault_trusted_devices_vault
  ON remote_vault_trusted_devices(vault_id);

CREATE INDEX IF NOT EXISTS idx_remote_vault_trusted_devices_expires
  ON remote_vault_trusted_devices(expires_at);
