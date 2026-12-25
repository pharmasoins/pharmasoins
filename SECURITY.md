# Security policy

Pharmasoins is a small, independently maintained project. This policy covers the code in this
repository, not a participating pharmacy's own systems or clinical practice.

## Reporting a vulnerability

GitHub Private Vulnerability Reporting is active. Use the repository Security tab, then "Report a
vulnerability". You may also report privately to the repository owner, who is also the project's
privacy contact:

- GitHub private vulnerability reporting (repository **Security** tab → **Report a vulnerability**), or
- `info@pharmasoins.ca` with a short description and reproduction steps.

Do not open a public issue for a suspected vulnerability. Do not send secrets, credentials, patient
records, health information or personal data in an issue report, a pull request or an email. Use
synthetic values when demonstrating a problem.

There is no bug bounty and no guaranteed response or fix deadline. Reports are reviewed on a
best-effort basis; a fix, disclosure timeline and affected-version statement will be decided when the
report is understood. Passing tests or a merged fix is not a security certification of the project or
of any deployment.

## Scope notes

- `pharmasoins.ca` publishes static public web tools in a **local-folder-first** model: no real
  pharmacy is activated in the central hosted directory/relay (`realPatientReady: false`), and the
  site hosts no central patient clinical database. Any community pharmacy that chooses to open the
  local workspace stores its records solely inside its own encrypted local folder or LAN server (or
  an optional zero-knowledge encrypted mirror controlled by that pharmacy), under keys and Law 25 /
  LRSSS RPRP governance that the pharmacy controls.
- For pharmacy waiting-room QR intake (`#mode=qr&patient=1`), an ephemeral 24-hour zero-knowledge
  public inbox (`/api/remote-vault/public-inbox/*`) temporarily holds ECDH P-256 + HKDF-SHA256 +
  AES-256-GCM ciphertexts addressed to the pharmacy's public key and deletes each blob immediately
  after the pharmacy pulls it using an ECDH proof-of-possession challenge (with automatic deduplicated
  `PSV1:` offline QR fallback and an optional strict offline-only mode).
- Security researchers must test exclusively against synthetic data and local/staging setups. Never
  target a real pharmacy, a real deployment, or real patient data.
- The public site and relay are nonclinical infrastructure. Central clinical production remains
  disabled in the current code; a relay sees only encrypted envelopes and metadata.
- A relay cannot read an encrypted envelope by design, but a compromised relay or hosting provider can
  observe metadata and may be able to influence delivered code. Do not assume cryptographic
  impossibility of access.
- This repository's tests never contact an external AI provider and never use real patient data.
