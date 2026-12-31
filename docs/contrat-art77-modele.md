# Entente bilatérale de conformité et de gouvernance — art. 77 LRSSS / art. 18.3 Loi 25 / LCCJTI

> **Document de travail — ne constitue pas un avis juridique.**
> **Version canonique :** `2026-12-29-v3` · **SHA-256 du texte canonique d’entente dans `PharmacyVault` (`ART77_MANDATE_CANONICAL_TEXT`) :** `ecfe9710d85c7c10624bd7c13542f519bdae31312de444e4ad9d7740df51d11a`
> Pharmasoins est un **logiciel libre (GNU GPLv3)** fourni « tel quel » (*AS-IS*), **sans garantie**, et n’est **pas** certifié par Santé Québec (PST/TGV — art. 92–93 LRSSS / *C.T. 212626*, `realPatientReady: false`).

---

## 1. Signature électronique bilatérale obligatoire avant activation

Conformément à la **LCCJTI (RLRQ, c. C-1.1, art. 39–40)**, au **C.c.Q. (art. 2827)**, à la **Loi 25 (art. 18.3)** et à la **LRSSS (art. 77)** :
- **Mode local hors ligne strict (toujours actif sans signature)** : dossier local chiffré de la pharmacie, code QR hors ligne (`PSV1:` scanné au comptoir, zéro transit serveur), protocoles cliniques locaux, IA locale (`Ollama` / `LM Studio`) et partage copier-coller / courriel local.
- **Services hébergés zéro-connaissance sur `pharmasoins.ca` (Montréal · `ca-montreal-1`) — verrouillés jusqu’à signature bilatérale** : le relais QR en ligne (`public-inbox`, chiffré côté client par ECDH P-256 / AES-256-GCM, supprimé à la réception ou au plus tard après 24 h) et l’**Accès à distance** facultatif (`Connexion à distance`) ne peuvent être activés qu’après signature électronique explicite du pharmacien propriétaire / RPRP (cases non précochées + identification) et contresignature électronique horodatée du serveur québécois de Pharmasoins (reçu HMAC-SHA256 `ps-art77-...` archivé sur le serveur et dans le coffre-fort local).
- **Fournisseurs directs externes (BYOK)** : pour l’IA souveraine (`direct.api.cql.ca/v1`, Colombie-Britannique, ZDR) ou les SMS génériques sans PHI (Pingram Canada, ClickSend, VoIP.ms, Telnyx), la pharmacie signe son entente de conformité RPRP et confirme son entente directe (DPA) avec chaque fournisseur avant activation.
- **Auto-hébergement complet** : la pharmacie peut déployer le dépôt GNU GPLv3 sur sa propre infrastructure sans dépendre de `pharmasoins.ca` (voir [`SELF-HOSTING.md`](../SELF-HOSTING.md)).

---

## 2. Contrats directs à deux parties (Pharmacie ↔ Fournisseur)

| Fournisseur | Lien portail / DPA | Points de vigilance RPRP |
| --- | --- | --- |
| **Canada Quant Labs Inc. (CQL)** — IA souveraine au Canada (Colombie-Britannique, ZDR 0 jour) | Épinglage C.-B. libre-service : https://app.cql.ca/account/keys#bc-pinning · Confidentialité : https://cql.ca/privacy.html · DPA PDF 1 retour : `privacy@cql.ca` / `paul@cql.ca` | Activer en 1 clic l’épinglage matériel C.-B. fail-closed HTTP `503` sur `#bc-pinning` et désactiver les outils Web serveur (`web_search`, `web_fetch`, `web_research`) sur la clé ; envoyer les 4 informations Section 04 + courriel du compte à `privacy@cql.ca` (objet `Law 25 / LRSSS art. 77 DPA — [Nom légal de la pharmacie]`) pour recevoir le PDF prêt à signer (contrat autonome 2 parties régi par le droit de la C.-B. avec réserve Loi 25 / LRSSS / LCCJTI), signer la page 5 et archiver localement ; vérifier `GET /v1/auth/key` (`sovereign_models` : `Digby-Dart-1`, `DeepSeek-V4.1-Flash-1214`) + en-têtes `X-CQL-Serving-Region: CA-BC` & `X-CQL-Capacity-Class: cql-hardware` ; documenter l’EFVP hors Québec (BC). |
| **IA locale auto-hébergée (optionnelle)** — Ollama / LM Studio / vLLM / llama.cpp | Infrastructure interne de la pharmacie (`http://localhost:11434/v1`) | 100 % hors ligne, aucun transfert hors Québec ; sécurité du poste et du modèle sous responsabilité de la pharmacie. |
| **Messagerie SMS optionnelle** — Pingram Canada / ClickSend / VoIP.ms Canada / Telnyx LLC | Pingram : https://www.pingram.io/privacy · ClickSend : https://www.clicksend.com/ca/legal/privacy-policy/ · VoIP.ms : https://voip.ms/privacy-policy · Telnyx DPA : https://telnyx.com/legal/data-processing-addendum | Aucun SMS hébergé partagé sur `pharmasoins.ca`. Copier-coller sans compte ou contrat direct 2 parties `Pharmacie ↔ fournisseur SMS` ; case de confirmation DPA + signature RPRP obligatoires avant activation ; n’envoyer **jamais** de diagnostic, médicament, NAM ni nom complet du patient par SMS (lien générique uniquement). |

**Indépendance et absence d’affiliation (CQL Canada) :** Pharmasoins n’a **aucune affiliation commerciale, aucun partenariat, aucun parrainage et aucune commission** avec Canada Quant Labs Inc. (`cql.ca`). CQL est suggéré uniquement comme fournisseur d’IA souverain canadien pratique et très économique (environ 0,002 $ par consultation, paiement à l’usage ; tarifs et offres en vigueur sur https://cql.ca), avec épinglage matériel en Colombie-Britannique, conservation zéro (ZDR) et démarche directe de DPA Loi 25 / LRSSS art. 77 adaptée aux milieux de santé. L’IA locale hors ligne (Ollama, LM Studio) ou l’absence d’IA externe demeurent toujours disponibles.

---

## 3. Obligations bilatérales et responsabilités du RPRP

- **Engagements Pharmasoins (contresignature électronique permanente — `confidentialite@pharmasoins.ca`)** : maintien de l’hébergement des relais au Québec (`ca-montreal-1`), zéro accès en clair aux dossiers patients, purge ≤ 24 h des dépôts `public-inbox`, aucune journalisation de PHI, conservation du reçu bilatéral horodaté et notification sans délai en cas d’incident de confidentialité.
- **Obligations de la pharmacie (RPRP)** : conclure et archiver ses propres ententes DPA / mandats écrits directement avec ses fournisseurs externes (CQL, SMS), compléter son **EFVP (art. 106 et 78 LRSSS / art. 17 Loi 25)** ([`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md)), tenir son **registre PST (art. 107 LRSSS)** ([`docs/registre-pst-art107-modele.md`](registre-pst-art107-modele.md)) et son **registre des incidents et communications externes (art. 265 LRSSS)**, et conserver l’entière responsabilité clinique (urgence : **911**, Info-Santé : **811**).
