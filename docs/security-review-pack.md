# Trousse de revue sécurité et confidentialité — Pharmasoins (architecture locale d’abord)

Mise à jour : 2026-12-24. Ce document prépare une **revue indépendante de sécurité et de protection des renseignements personnels** (ex. test d’intrusion, vérification cryptographique, analyse Loi 25 / LRSSS). **Les contrôles automatisés ci-dessous soutiennent la revue mais ne remplacent pas une évaluation externe indépendante ni une certification PST/TGV de Santé Québec (`realPatientReady: false`).**

## 1. Périmètre et frontières de confiance

1. **Données patients strictement locales par défaut :**
   - Les dossiers patients, suivis cliniques, vaccination, journal d’audit, registre art. 265, demandes d’accès/portabilité et certificats de destruction sont chiffrés côté client (`AES-256-GCM`, clé maître dérivée par PBKDF2-SHA-256) dans le dossier partagé de la pharmacie, le serveur LAN local ou une sauvegarde `.psbackup.enc`.
   - Aucune base centrale de dossiers patients n’existe sur `pharmasoins.ca` : la route `/relay/v1/*` échoue fermée (`404 { ok: false, code: 'handoff-disabled', localFirst: true }`) sauf déploiement privé auto-hébergé activant explicitement `CONSULTATION_CLOUD_ENABLED=true`.
   - Même si des variables d’environnement tentent de forcer la mise en production, [cloudflare/worker/readiness.mjs](../cloudflare/worker/readiness.mjs) maintient `realPatientReady: false` (verrouillage non contournable).

2. **Boîte de réception publique zéro-connaissance (facultative, éphémère ≤ 24 h) :**
   - Enveloppes scellées côté navigateur patient avec `ECDH P-256 + HKDF-SHA-256 + AES-256-GCM` vers la clé publique de la pharmacie avant l’envoi HTTPS, puis supprimées dès récupération.

3. **IA clinique purement documentaire (Proxy Montréal `ca-montreal-1` → CQL Canada direct, ZDR) :**
   - Minimisation en 2 couches : séparation locale des identifiants et réduction de l’âge à une tranche de 5 ans côté client avant `/api/ai/*`, puis pare-feu de sortie côté serveur.
   - Proxy québécois **DNS-Only** à Montréal (`ca-montreal-1`, `api.pharmasoins.ca`, Caddy TLS 1.3 + Node.js, zéro journalisation des contenus sur disque) acheminant vers **CQL Canada direct (`https://direct.api.cql.ca/v1`, Colombie-Britannique, non-Cloudflare, `Digby-Dart-1` et mode *Approfondi* `DeepSeek-V4.1-Flash-1214`, politique ZDR, zéro entraînement, aucun outil web externe)**. L’usage hors Québec en Colombie-Britannique requiert une EFVP art. 78 LRSSS / art. 17 Loi 25 et la DPA CQL (`privacy@cql.ca`) — ou l’usage d’un serveur local auto-hébergé (Ollama/vLLM/llama.cpp) / mode hors ligne.
   - Aucun triage automatisé, aucun `planRapide` et aucun calculateur de dose via l’IA (contrôle SaMD documentaire).

4. **Messagerie SMS (Telnyx) sans renseignement de santé :**
   - `/api/direct-link` transmet uniquement le numéro de téléphone, le nom public de la pharmacie et l’URL générique `/remise` du code QR d’accueil — aucune donnée clinique.
   - `/api/telnyx/fax-webhook` vérifie la signature Ed25519 Telnyx (`telnyx-signature-ed25519`) avec fenêtre anti-rejeu (300 s) et sans journalisation de la charge utile.

## 2. Carte des fichiers critiques à auditer

| Domaine | Fichiers principaux | Points à vérifier |
|---|---|---|
| Cryptographie & sauvegardes | [clinical/shared/vault-crypto.mjs](../clinical/shared/vault-crypto.mjs), [site/pharmacy-vault.js](../site/pharmacy-vault.js) | Dérivation PBKDF2, enveloppes AES-GCM/ECDH, non-résurrection par tombstones `deletedCaseIds` lors des fusions |
| En-têtes HTTP & CSP | [scripts/build-pages.mjs](../scripts/build-pages.mjs), [cloudflare/worker/pages-guard.mjs](../cloudflare/worker/pages-guard.mjs) | CSP stricte (`default-src 'none'`, `require-trusted-types-for 'script'`, zéro `unsafe-inline`), élargissement `connect-src` borné à `/tableau`, absence des modules serveur CQL dans `dist/` |
| Authentification & témoins | [cloudflare/worker/remote-vault-core.mjs](../cloudflare/worker/remote-vault-core.mjs), [cloudflare/worker/index.mjs](../cloudflare/worker/index.mjs) | Témoins `__Host-ps_remote_*` (`HttpOnly; SameSite=Strict; Secure; Path=/`), limitation de débit D1, vérification d’origine |
| Hygiène DOM & XSS | [site/tableau.js](../site/tableau.js), [site/site-lang.js](../site/site-lang.js), `site/*.js` | Construction DOM pure (`document.createElement`, `replaceChildren`), zéro `.innerHTML`, zéro `eval`/`new Function` |
| Droits patients & rétention | [site/pharmacy-vault.js](../site/pharmacy-vault.js), [site/tableau.html](../site/tableau.html) | Export de portabilité mono-patient (`pharmasoins.patient-portability.v1`), registre 30 jours, gel légal, essai à blanc et purge confirmée avec certificat |
| IA & garde-fous SaMD | [clinical/shared/ai-clinical.mjs](../clinical/shared/ai-clinical.mjs), [clinical/shared/privacy-pipeline.mjs](../clinical/shared/privacy-pipeline.mjs), [clinical/shared/cql-provider.mjs](../clinical/shared/cql-provider.mjs), [proxy/server.mjs](../proxy/server.mjs) | Garde-fou d’hôte `direct.api.cql.ca`, blocage des outils web externes, coupe-circuit budgétaire, refus des en-têtes BYOK hérités, nettoyage PII, absence de journalisation des contenus |

## 3. Commandes de vérification reproductibles

```powershell
# 1. Vérification syntaxique + génération statique dist/ et _headers
npm run check

# 2. Suite automatisée d’auto-audit sécurité et confidentialité
node --test test/security-privacy-audit.test.mjs

# 3. Suite unitaire complète CI (portabilité, rétention, crypto, IA, garde-fous)
npm run test:ci

# 4. Vérifications navigateur Playwright (synchronisation, contraste clair/sombre, IA, flux patient)
node test/vault-sync-browser.mjs
node test/ai-intake-browser.mjs
node test/consultation-s5a-browser.mjs
node test/browser-check.mjs
```

## 4. Points ouverts nécessitant une revue externe

- [ ] Test d’intrusion et audit cryptographique indépendant (chiffrement local, enveloppes ECDH, relais distant et webhooks).
- [ ] Validation juridique Québec (P-39.1 / LRSSS / R-22.1, r. 1 et r. 2) par un conseiller juridique mandaté.
- [ ] Signature et conservation de l’EFVP locale (art. 106 / 78) et du registre PST (art. 107) par le RPRP de chaque pharmacie utilisatrice.
- [ ] Évaluation Santé Québec avant toute prétention ou intégration PST/TGV/DSQ.
