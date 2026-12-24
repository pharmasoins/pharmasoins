# Pharmacy-Owned Telnyx BYOK SMS Relay (Optional)

> **Note:** As of **2026-12-24**, `https://api.telnyx.com/v2/messages` returns CORS headers allowing direct `POST` requests from `https://pharmasoins.ca`, so most pharmacies can send zero-PHI link SMS directly from the browser using their own Telnyx v2 API key without deploying any relay.

Use [`worker.mjs`](worker.mjs) **only** if:
- Your pharmacy's corporate firewall or browser policy blocks direct calls to `api.telnyx.com`, **or**
- You want to store `TELNYX_API_KEY` server-side inside your own pharmacy-controlled Cloudflare Worker / VPS rather than typing it into the browser.

## Deployment (Pharmacy Account Only)

1. Deploy `worker.mjs` under **your pharmacy's own** Cloudflare account (or adapt it to your local Docker/VPS Node server). Never point it at `api.pharmasoins.ca`.
2. Set environment variables:
   - `ALLOWED_ORIGIN`: `https://pharmasoins.ca` (or your self-hosted Pharmasoins origin).
   - Optional: `TELNYX_API_KEY` and `TELNYX_FROM` if you prefer server-side key custody.
3. Paste the deployed HTTPS URL into **Paramètres → Connexions Pharmacie (BYOK) → Messagerie SMS → URL de relais personnel**.
4. Send a test SMS to the pharmacy's own phone (zero patient data).

## Law 25 / CLOUD Act Reminder
Telnyx LLC is U.S.-headquartered. Even with **Canada Data Locality** selected during initial Mission Control setup, SMS bodies must remain strictly generic (links and callback prompts only — zero diagnoses, medications, RAMQ numbers, or patient names).
