# Guide RPRP — Modèle sans intermédiaire (BYOK et auto-hébergement) — art. 77 LRSSS / art. 18.3 Loi 25

> **Document de travail — ne constitue pas un avis juridique.**
> **Version canonique :** `2026-12-24-v2` · **SHA-256 :** `5f9e5926c6b59b58b11f71ca5d4356daacbf9d338384221c4d5c56af80411d6d`
> Pharmasoins est un **logiciel libre (GNU GPLv3)** fourni « tel quel » (*AS-IS*), **sans garantie**, et n’est **pas** certifié par Santé Québec (PST/TGV — art. 92–93 LRSSS / *C.T. 212626*, `realPatientReady: false`).

---

## 1. Pharmasoins n’est pas un intermédiaire contractuel art. 77

Le mainteneur de `pharmasoins.ca` :
- **n’héberge, ne conserve et ne fait transiter aucun renseignement de santé personnel (RSSS / RPS)** de pharmacies partenaires ;
- **ne signe pas** de mandat écrit de prestataire de services au sens de l’article 77 LRSSS ou de l’article 18.3 Loi 25 ;
- exploite `pharmasoins.ca` en **Mode Référence publique dénominalisée** uniquement (pare-feu client bloquant les identifiants directs ; envois SMS hébergés partagés désactivés sauf `SELF_HOSTED_MODE=true`).

Pour utiliser Pharmasoins avec de vrais dossiers patients en conformité avec la Loi 25 et la LRSSS, la pharmacie utilise :
1. **Mode 2 — Pharmacie directe (BYOK)** : le navigateur communique directement avec le compte fournisseur propre à la pharmacie (`direct.api.cql.ca/v1` pour l’IA souveraine ; `api.telnyx.com/v2/messages` ou relais personnel pour les SMS génériques), sans transit par `api.pharmasoins.ca`.
2. **Mode 3 — Auto-hébergement complet** : la pharmacie déploie le dépôt GNU GPLv3 sur sa propre infrastructure (voir [`SELF-HOSTING.md`](../SELF-HOSTING.md)).

---

## 2. Contrats directs à deux parties (Pharmacie ↔ Fournisseur)

| Fournisseur | Lien portail / DPA | Points de vigilance RPRP |
| --- | --- | --- |
| **Canada Quant Labs Inc. (CQL)** — IA souveraine au Canada (Colombie-Britannique, ZDR 0 jour) | Portail : https://app.cql.ca · Confidentialité : https://cql.ca/privacy.html · DPA & épinglage C.-B. : `privacy@cql.ca` / `paul@cql.ca` | Signer directement l’Addenda Loi 25 / LRSSS art. 77 ; demander `sovereign_models` C.-B. fail-closed HTTP `503` (modèles épinglés `Digby-Dart-1` et `DeepSeek-V4.1-Flash-1214`) ; vérifier les en-têtes `X-CQL-Serving-Region: CA-BC` et `X-CQL-Capacity-Class: cql-hardware` ; documenter l’EFVP hors Québec (BC). |
| **IA locale auto-hébergée (optionnelle)** — Ollama / LM Studio / vLLM / llama.cpp | Infrastructure interne de la pharmacie (`http://localhost:11434/v1`) | 100 % hors ligne, aucun transfert hors Québec ; sécurité du poste et du modèle sous responsabilité de la pharmacie. |
| **Messagerie SMS optionnelle** — Pingram Canada / ClickSend / VoIP.ms Canada / Telnyx LLC | Pingram : https://www.pingram.io/privacy · ClickSend : https://www.clicksend.com/ca/legal/privacy-policy/ · VoIP.ms : https://voip.ms/privacy-policy · Telnyx DPA : https://telnyx.com/legal/data-processing-addendum | Aucun SMS hébergé partagé sur `pharmasoins.ca`. Copier-coller sans compte ou contrat direct 2 parties `Pharmacie ↔ fournisseur SMS` ; n’envoyer **jamais** de diagnostic, médicament, NAM ni nom complet du patient par SMS (lien générique uniquement). |

---

## 3. Obligations qui demeurent celles de la pharmacie

- Conclure et archiver ses propres ententes DPA / mandats écrits directement avec ses fournisseurs (ex. CQL, Telnyx, hébergeur local) ;
- Compléter son **EFVP (art. 106 et 78 LRSSS / art. 17 Loi 25)** ([`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md)) ;
- Tenir son **registre PST (art. 107 LRSSS)** ([`docs/registre-pst-art107-modele.md`](registre-pst-art107-modele.md)) et son **registre des incidents et communications externes (art. 265 LRSSS)** ;
- Vérifier cliniquement toute ébauche produite par l’IA (aucun triage automatisé, aucun diagnostic, aucun plan de traitement ; urgence : **911**, Info-Santé : **811**).
