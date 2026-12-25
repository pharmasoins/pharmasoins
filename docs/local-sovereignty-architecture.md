# Pharmasoins Local-First Sovereignty & Open-Audit Architecture

Pharmasoins exists as an open-source, free-forever alternative to closed commercial pharmacy SaaS platforms. Every architectural boundary in this repository is designed to be **publicly auditable** and **forkable with zero vendor lock-in**.

---

## Three Strict Trust Boundaries

| Tier | Where it runs | What is stored / transferred | What is **never** stored or done |
|---|---|---|---|
| **1. Public Website & Directory** (`pharmasoins.ca`) | Cloudflare Pages + Workers (or any fork's static host + Worker) | **Public static app & optional metadata only:** zero central patient database; optional waiting-room QR drop box holds client-encrypted ciphertext deleted on pickup (max 24 h), or disabled completely in strict offline / LAN mode. Shared hosted SMS & receipt email are **disabled** (`SELF_HOSTED_MODE=false`). | **Never** stores plaintext patient files, names, RAMQ numbers, clinical notes, lab results, or photos; never sells data, trains AI models, or acts as an LRSSS art. 77 custodian. |
| **2. Pharmacy Work Computer (Local App / LAN Vault)** | Pharmacy browser + optional local Node server / Shared Folder (`PharmacyVault`) | **All patient clinical records** (encrypted client-side with AES-GCM keys controlled exclusively by the pharmacy) plus local backups and print generation. | **Zero** outbound patient data synchronization to Pharmasoins servers, telemetry trackers, or vendor clouds. |
| **3. Public Pharmasoins Context Graph via MCP** (`/mcp`) | Public read-only Streamable HTTP MCP server (`server.mjs`, graph ID `aipharmagent`) | Public, traceable Québec pharmacy reference evidence (INESSS, OPQ, RAMQ, Santé Canada DPD) with `sourceQuote`, `sourceDocument`, and verification status. | **Never** accepts patient identifiers on read tools; never acts as an opaque black box or clinical authority. |

---

## How Pharmacies Use Any AI Harness Safely

Because the patient record lives locally on the pharmacy's work computer and the reference knowledge lives separately in the public `/mcp` **Pharmasoins context graph**:

1. **Deterministic first ($0, 100% auditable):** Clinical calculators (CrCl, CKD-EPI 2021, FRS, unit conversions) and structured intake triage run directly inside the browser with no external AI calls.
2. **Zero-Intermediary AI (Mode 1 demo vs Mode 2 direct BYOK vs local/offline):**
   - **Mode 1 (Public Reference / Demo only):** de-identified clinical queries (blocked by a synchronous client-side PII guard) route through the Montréal, QC proxy (`ca-montreal-1`, `api.pharmasoins.ca`, DNS-Only, zero disk payload logging) to CQL Canada (`https://direct.api.cql.ca/v1`, British Columbia, ZDR, zero training, zero external web tools). Never for real patients.
   - **Mode 2 (Real Patients — Direct Pharmacy BYOK):** clinical AI calls go **directly from the pharmacy browser** to `https://direct.api.cql.ca/v1` under the pharmacy's own 2-party DPA (`privacy@cql.ca`) and Law 25 s. 17 / LRSSS s. 78 EFVP — **zero transit through `api.pharmasoins.ca`**.
   - **Local / Offline:** pharmacies can run a browser-direct local server (Ollama / LM Studio / vLLM / llama.cpp), use `Copier pour IA`, or disable external AI completely (local Quebec clinical protocols offline). Queries to `https://pharmasoins.ca/mcp` must stay **general and non-identifying** only.
3. **Full traceability:** Every answer retrieved through `/mcp` links back to verifiable official citations and states whether an excerpt is `automatically curated; not human verified` or human-verified.

---

## Forking & Running Independently

- Any developer or pharmacy banner can fork this repository under **GNU GPLv3** (`GPL-3.0-or-later`), inspect every Worker route and cryptographic primitive (`clinical/shared/envelope.mjs`), and self-host both the static frontend and their own `/mcp` instance.
- Automated privacy boundary documentation lives in [docs/privacy-data-boundary.md](privacy-data-boundary.md) and machine-readable setup contracts live in [site/llms.txt](../site/llms.txt).
