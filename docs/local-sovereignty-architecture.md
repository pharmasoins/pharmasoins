# Pharmasoins Local-First Sovereignty & Open-Audit Architecture

Pharmasoins exists as an open-source, free-forever alternative to closed commercial pharmacy SaaS platforms. Every architectural boundary in this repository is designed to be **publicly auditable** and **forkable with zero vendor lock-in**.

---

## Three Strict Trust Boundaries

| Tier | Where it runs | What is stored / transferred | What is **never** stored or done |
|---|---|---|---|
| **1. Public Website & Directory** (`pharmasoins.ca`) | Cloudflare Pages + Workers (or any fork's static host + Worker) | **Public pharmacy directory metadata only:** pharmacy name, address, city, postal code, phone, fax, opening hours, timezone, public settings, plus ephemeral E2EE envelopes deleted on delivery. | **Never** stores plaintext patient files, names, RAMQ numbers, clinical notes, lab results, or photos permanently; never sells data or trains AI models. |
| **2. Pharmacy Work Computer (Local App / LAN Vault)** | Pharmacy browser + optional local Node server / Shared Folder (`PharmacyVault`) | **All patient clinical records** (encrypted client-side with AES-GCM keys controlled exclusively by the pharmacy) plus local backups and print generation. | **Zero** outbound patient data synchronization to Pharmasoins servers, telemetry trackers, or vendor clouds. |
| **3. Public Pharmasoins Context Graph via MCP** (`/mcp`) | Public read-only Streamable HTTP MCP server (`server.mjs`, graph ID `aipharmagent`) | Public, traceable Québec pharmacy reference evidence (INESSS, OPQ, RAMQ, Santé Canada DPD) with `sourceQuote`, `sourceDocument`, and verification status. | **Never** accepts patient identifiers on read tools; never acts as an opaque black box or clinical authority. |

---

## How Pharmacies Use Any AI Harness Safely

Because the patient record lives locally on the pharmacy's work computer and the reference knowledge lives separately in the public `/mcp` **Pharmasoins context graph**:

1. **Deterministic first ($0, 100% auditable):** Clinical calculators (CrCl, CKD-EPI 2021, FRS, unit conversions) and structured intake triage run directly inside the browser with no external AI calls.
2. **Minimized AI assistance (ZDR or local):** Managed `/api/ai/*` routes apply two-layer technical minimization (not legal anonymization) before crossing the Montréal, QC proxy (`ca-montreal-1`, `api.pharmasoins.ca` DNS-Only, zero disk payload logging) to **CQL Canada direct (`https://direct.api.cql.ca/v1`, British Columbia, `Digby-Dart-1` / *Approfondi* `DeepSeek-V4.1-Flash-1214`, ZDR, zero training, zero external web tools)** — requiring a Law 25 s. 17 / LRSSS s. 78 outside-Québec EFVP and CQL DPA (`privacy@cql.ca`). Pharmacies can instead strip identifying fields locally (`Copier pour IA`), connect a browser-direct self-hosted server (Ollama / vLLM / llama.cpp), or disable external AI completely (local Quebec protocols offline). Queries to `https://pharmasoins.ca/mcp` must stay **general and non-identifying** only.
3. **Full traceability:** Every answer retrieved through `/mcp` links back to verifiable official citations and states whether an excerpt is `automatically curated; not human verified` or human-verified.

---

## Forking & Running Independently

- Any developer or pharmacy banner can fork this repository under **GNU GPLv3** (`GPL-3.0-or-later`), inspect every Worker route and cryptographic primitive (`clinical/shared/envelope.mjs`), and self-host both the static frontend and their own `/mcp` instance.
- Automated privacy boundary documentation lives in [docs/privacy-data-boundary.md](privacy-data-boundary.md) and machine-readable setup contracts live in [site/llms.txt](../site/llms.txt).
