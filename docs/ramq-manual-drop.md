# Dépôt manuel RAMQ — Codes de médicaments d’exception / RAMQ Manual Drop Guide

## FR — Procédure opérateur hors Git

Le portail `ramq.gouv.qc.ca` protège ses téléchargements par un défi Cloudflare Turnstile. **Ne jamais automatiser ni contourner** ce défi.

1. Téléchargez manuellement le tableau ou export officiel des codes de médicaments d’exception depuis la RAMQ et convertissez-le en `.csv` (RFC-4180) ou `.json` (tableau ou `{ codes | rows | items }`).
2. Déposez le fichier brut **hors du dépôt Git**, dans :
   `D:\AI-Storage\chief\pharmasoins-58fbba\manual-drops\ramq\`
   (L’importateur `scripts/import-ramq-exception-codes.mjs` refuse tout fichier situé dans le dépôt via `assertOutsideRepo`.)
3. Aucune donnée patient / PHI / courriel / numéro de téléphone n’est acceptée. Les entrées importées reçoivent par défaut `verificationStatus: "needs-official-verification"` (jamais `"pharmacist-verified"`).
4. **Validation et fusion (1 ligne) :**
   ```powershell
   node scripts/import-ramq-exception-codes.mjs --input "D:\AI-Storage\chief\pharmasoins-58fbba\manual-drops\ramq\exception-codes.csv" --merge-existing --source-date 2026-12-25 --json
   ```
   Ajoutez `--dry-run` pour vérifier sans écrire `protocols/ramq-codes.json`.
5. **Compilation et publication DKG (1 ligne) :**
   - Depuis le poste Windows vers l’hôte distant :
     ```powershell
     node scripts/compile-protocols-to-dkg.mjs --only-ramq-codes --push-ssh <host> --graph <contextGraphId>
     ```
   - Directement sur l’hôte DKG local (sans SSH) :
     ```bash
     node scripts/compile-protocols-to-dkg.mjs --only-ramq-codes --push-local --graph <contextGraphId>
     node scripts/audit-swm-parity.mjs --local --graph <contextGraphId> --json
     ```
6. **Vérification :** les données importées dans Pharmasoins demeurent non vérifiées cliniquement jusqu’à revue humaine contre les manuels officiels RAMQ. Urgences : **911** | Info-Santé : **811**.

---

## EN — Offline Manual-Drop Operator Procedure

`ramq.gouv.qc.ca` gates downloads behind a Cloudflare Turnstile challenge. **Never scrape or bypass** this challenge.

1. Manually download the official RAMQ exception-medication codes table and prepare it as RFC-4180 `.csv` or `.json` (array or `{ codes | rows | items }`).
2. Store the raw drop **strictly outside the Git repository** at:
   `D:\AI-Storage\chief\pharmasoins-58fbba\manual-drops\ramq\`
   (`scripts/import-ramq-exception-codes.mjs` enforces `assertOutsideRepo` and fails closed on any in-repo path.)
3. Zero patient data, emails, phone numbers, or RAMQ personal identifiers are permitted. Imported rows default to `verificationStatus: "needs-official-verification"` (never `"pharmacist-verified"`).
4. **Supported fields (JSON/CSV headers):** `code`, `category` (default `medicament-exception`), `inn`, `therapeuticClass`, `ramqAppendix`, `dinList` (8-digit DINs), `labelFr`/`labelEn`, `summaryFr`/`summaryEn`, `recognizedIndicationFr`/`recognizedIndicationEn`, `initialDurationMonths`, `renewalCriteriaFr`/`renewalCriteriaEn`, `conditions`, `exclusions`, `relatedProtocolIds`, `sourceDocumentDate`, `citationUrl`.
5. **1-line import & merge:**
   ```powershell
   node scripts/import-ramq-exception-codes.mjs --input "D:\AI-Storage\chief\pharmasoins-58fbba\manual-drops\ramq\exception-codes.csv" --merge-existing --source-date 2026-12-25 --json
   ```
   Pass `--dry-run` first to validate without overwriting `protocols/ramq-codes.json`.
6. **1-line compile & push:**
   - Remote via SSH:
     ```powershell
     node scripts/compile-protocols-to-dkg.mjs --only-ramq-codes --push-ssh <host> --graph <contextGraphId>
     ```
   - Local on the DKG host (no SSH loopback):
     ```bash
     node scripts/compile-protocols-to-dkg.mjs --only-ramq-codes --push-local --graph <contextGraphId>
     node scripts/audit-swm-parity.mjs --local --graph <contextGraphId> --json
     ```
7. **Clinical restraint:** Pharmasoins entries are documentation support only — confirm exact criteria in official RAMQ publications. Emergencies: **911** | Info-Santé: **811**.
