# Modèle de registre de gouvernance PST et des communications externes — art. 107 & 265 LRSSS

> **Document de travail — ne constitue pas un avis juridique.**
>
> Ce registre aide une pharmacie à tenir à jour l’inventaire de ses produits ou services technologiques (PST), la liste nominative de son personnel autorisé, la revue périodique de son journal d’audit intégral et le suivi des communications externes (art. 107 et 265 de la LRSSS, RLRQ, c. R-22.1 ; `R-22.1, r. 1` [règlement d’application] et `R-22.1, r. 2` [règlement sur la gouvernance] ; exigences PST/TGV — art. 92–93 LRSSS et *C.T. 212626*).
>
> Rappel : Pharmasoins est un compagnon local-first non certifié Santé Québec (`realPatientReady: false`) ; le dossier officiel demeure dans le LGP/SIP-C certifié de la pharmacie.

---

## 1. Inventaire PST de la pharmacie (art. 107 LRSSS)

| Produit / Système | Version / Configuration | Rôle | Statut de certification Santé Québec | Emplacement des données | Responsable interne |
| --- | --- | --- | --- | --- | --- |
| LGP / SIP-C principal (ex. Ubik, RxPro, AssystRx, Kroll) | À compléter | Dossier pharmacologique officiel & facturation RAMQ | ☐ Certifié Santé Québec (N° : `______`) | Serveur / poste certifié | Pharmacien propriétaire |
| Pharmasoins (compagnon local-first) | Commit / build `2026-12-16` | Pré-collecte QR locale, notes structurées, suivis locaux | **Non certifié PST/TGV (`realPatientReady: false`)** | Dossier partagé chiffré AES-256-GCM de la pharmacie | RPRP : `________` |
| IA gérée / locale (le cas échéant) | ☐ Désactivée ☐ CQL Canada ZDR (proxy `ca-montreal-1` → `direct.api.cql.ca`, C.-B.) ☐ Locale (Ollama/vLLM) | Rédaction documentaire techniquement minimisée (sans triage automatisé, sans plan de traitement ni diagnostic) | Sans certification PST ; outil de soutien documentaire | Proxy Montréal → C.-B. (ZDR) / Local | RPRP : `________` |

---

## 2. Registre nominatif des accès autorisés (`Paramètres → Dossier & sauvegardes`)

*Chaque utilisateur créé dans le dossier local chiffré Pharmasoins possède un identifiant unique, un rôle, des initiales, un N° de permis OPQ (si pharmacien) et un NIP local PBKDF2-SHA-256. Conserver la correspondance papier/interne signée :*

| ID membre (dossier) | Nom complet | Rôle (`pharmacist` / `atp` / `intern`…) | N° permis OPQ | NIP local actif ? | Date d’activation | Date de révocation | Signature |
| --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | ☐ Oui ☐ Non | | | |
| | | | | ☐ Oui ☐ Non | | | |
| | | | | ☐ Oui ☐ Non | | | |

---

## 3. Revue périodique du journal d’audit local non tronqué

Les accès en lecture (`audit.access` / `case.view`), sélections d’utilisateur (`staff.select`), créations/modifications (`case.*`, `followup.*`) et restaurations (`snapshot.restore`) sont conservés **sans plafond de taille** dans le dossier chiffré et exportables en CSV / JSON depuis **Paramètres → Dossier & sauvegardes → Journal d’audit**.

| Date de revue | Période auditée | Nombre d’événements exportés (CSV/JSON) | Vérificateur (RPRP) | Anomalie constatée ? (Oui/Non + suivi) |
| --- | --- | --- | --- | --- |
| `____-__-__` | Du `____` au `____` | | | |
| `____-__-__` | Du `____` au `____` | | | |

---

## 4. Registre des communications externes et d’exportation (art. 265 LRSSS)

Le tableau de bord journalise automatiquement les inférences IA externes (`ai-clinical` / `ai-self-hosted`) et les exportations de sauvegardes (`.psbackup.enc`), et permet de consigner manuellement toute communication externe (télécopie, remise patient, communication au prescripteur). Exportable en CSV/JSON sans formule Excel dangereuse.

| Date / Heure | Réf. dossier (`caseCode`) | Canal | Destinataire | Base légale / justification de la communication (ex. art. 77 / 78 LRSSS, consentement, soins) | Minimisation technique (non anonymisé) ? | Utilisateur responsable | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | ☐ Oui ☐ Non | | |
| | | | | | ☐ Oui ☐ Non | | |

---

## 5. Liens vers les documents de gouvernance connexes

- [`docs/contrat-art77-modele.md`](contrat-art77-modele.md) — Modèle de contrat / mandat fournisseur (art. 77 LRSSS / art. 18.3 Loi 25)
- [`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md) — Modèle d’EFVP et de transfert hors Québec (art. 106 & 78 LRSSS)
- [`docs/incident-response.md`](incident-response.md) — Guide et registre des incidents de confidentialité (CAI, conservation 5 ans)
