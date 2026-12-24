# Self-Hosting & Deployment Tiers — Pharmasoins

Pharmasoins is free, open-source software (**GNU GPLv3**, provided **AS-IS, NO WARRANTY**) designed around a **Zero-Intermediary Architecture**: the public maintainer of `pharmasoins.ca` never hosts, retains, or proxies real patient records (PHI / RSSS) for partner pharmacies.

---

## The 3 Deployment Tiers

| Tier | Who uses it | Data path | Legal posture |
| --- | --- | --- | --- |
| **1. Public Reference Mode** (default on `pharmasoins.ca`) | Any pharmacist exploring Pharmasoins with zero setup | Browser → `api.pharmasoins.ca` → CQL (`direct.api.cql.ca/v1`), strictly de-identified clinical queries only (hard client-side PII blocker). Shared hosted Telnyx SMS/fax **disabled** (`SELF_HOSTED_MODE=false`). | Zero PHI touches `pharmasoins.ca` or the maintainer's CQL account. No `contrat-art77` supplier mandate with Pharmasoins. |
| **2. Hosted Frontend + Direct BYOK** (recommended for community pharmacies) | Quebec pharmacies needing Law 25 / LRSSS art. 77 compliance without managing servers | AI: Browser → `https://direct.api.cql.ca/v1` directly with the pharmacy's own CQL API key + random 128-bit `prompt_cache_key`. SMS: Browser → `https://api.telnyx.com/v2/messages` (or pharmacy-owned relay) with the pharmacy's own Telnyx key (zero-PHI links only). | Clean **2-party contracts** (`Pharmacy ↔ CQL` and `Pharmacy ↔ Telnyx`). Pharmasoins never sees API keys or clinical payloads. |
| **3. Full Self-Hosted** (LAN / Docker / VPS) | Pharmacies wanting total infrastructure control, local LLMs, or server-side Telnyx SMS/fax | Pharmacy-owned Node/Docker/LAN server (`scripts/pharmacy-vault-server.mjs` + optional `SELF_HOSTED_MODE=true`), local Ollama/vLLM/llama.cpp or own CQL key, optional pharmacy-owned Telnyx relay. | Zero third-party SaaS dependency on `pharmasoins.ca`. Pharmacy controls all keys, logs, backups, and EFVP records. |

---

## Quick Start — Tier 3 (Full Self-Hosted)

1. **Prerequisites:** Node.js 22+ and a dedicated pharmacy-owned machine/VPS.
2. **Build static site:**
   ```sh
   npm install
   npm run check
   ```
3. **Run the local LAN vault server (`scripts/pharmacy-vault-server.mjs`):**
   ```sh
   node scripts/pharmacy-vault-server.mjs --dir /path/to/pharmacy-vault --dist dist --host 127.0.0.1 --port 8788
   ```
4. **Optional server-side Telnyx SMS / Fax (pharmacy-owned only):**
   Set `SELF_HOSTED_MODE=true` alongside your own `TELNYX_API_KEY`, `TELNYX_FROM` (or `TELNYX_MESSAGING_PROFILE_ID`), and `TELNYX_PUBLIC_KEY` (for fax webhooks). Without `SELF_HOSTED_MODE=true`, both `/api/direct-link` (SMS) and `/api/telnyx/fax-webhook` fail closed with HTTP `503`.
   Alternatively, deploy the standalone ~60-line relay in [`docs/telnyx-byok-relay/worker.mjs`](docs/telnyx-byok-relay/worker.mjs) under your pharmacy's own Cloudflare account.
5. **AI Backend (choose one):**
   - **Self-hosted LLM:** Run Ollama / vLLM / llama.cpp on pharmacy hardware (for Ollama, set `OLLAMA_ORIGINS=https://your-origin`) and configure it in **Paramètres → Intelligence artificielle → Serveur local auto-hébergé**.
   - **Direct sovereign Canadian CQL BYOK:** Open your own account at `https://app.cql.ca`, sign CQL's Law 25 / LRSSS art. 77 DPA directly via `privacy@cql.ca`, request `sovereign_models` BC pinning, and paste your key in **Paramètres → Connexions Pharmacie (BYOK)**.
6. **Optional Sovereign Proxy:** See [`docs/oracle-vps-cql-runbook.md`](docs/oracle-vps-cql-runbook.md) to run your own `proxy/server.mjs` instance with `CQL_REQUIRE_PROVENANCE_HEADERS=true`.
7. **Relay Fork Setup:** For advanced encrypted central-relay deployments, see [`docs/relay-self-hosting.md`](docs/relay-self-hosting.md).

---

## Security & Compliance Notes
- Pharmasoins is **not** certified PST/TGV by Santé Québec (`realPatientReady: false`).
- AI output is strictly documentation assistance — zero automated triage, diagnosis, treatment plans, or dosing adjudication. Emergency: **911** · Info-Santé: **811**.
- Complete your own pharmacy EFVP ([`docs/efvp-art106-art78-modele.md`](docs/efvp-art106-art78-modele.md)), vendor checklist ([`docs/vendor-efvp-checklist.md`](docs/vendor-efvp-checklist.md)), and direct supplier DPAs before real-patient use.
