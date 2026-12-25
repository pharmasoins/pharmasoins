# Modèle d’évaluation des facteurs relatifs à la vie privée (EFVP) et transfert hors Québec — art. 106 et 78 LRSSS / art. 3.3 et 17 Loi 25

> **Document de travail — ne constitue pas un avis juridique.**  
> Ce modèle permet au RPRP d’une pharmacie (et à son conseiller juridique) de documenter l’EFVP requise pour tout projet d’acquisition, de développement ou de refonte d’un système d’information (art. 106 LRSSS / art. 3.3 Loi 25) ainsi que l’analyse préalable à toute communication de renseignements **hors Québec** (art. 78 LRSSS / art. 17 Loi 25), notamment lorsque la pharmacie connecte directement son propre compte **CQL Canada** en **Colombie-Britannique** (`direct.api.cql.ca/v1`, Mode 2 BYOK — aucun transit par `api.pharmasoins.ca`).
> Pharmasoins est un logiciel libre (**GNU GPLv3**) fourni « tel quel » (*AS-IS*), sans garantie, sans base centrale de patients, et ne détient pas de certification Santé Québec (PST/TGV — art. 92–93 LRSSS / *C.T. 212626*, `realPatientReady: false`). Le mainteneur bénévole de `pharmasoins.ca` ne signe aucun mandat de fournisseur art. 77.

---

## 1. Description du projet et gouvernance

| Élément | Réponse à compléter |
| --- | --- |
| **Pharmacie / Organisme** | Nom légal, adresse, permis |
| **RPRP responsable de l’EFVP** | Nom, titre, courriel, téléphone |
| **Pharmacien(ne) propriétaire / désigné(e)** | Nom, N° permis OPQ |
| **Portée du déploiement** | ☐ Mode dossier local sans IA externe ☐ IA directe CQL Canada BYOK (`navigateur → direct.api.cql.ca`, BC, ZDR — zéro transit `api.pharmasoins.ca`) ☐ Serveur local auto-hébergé (Ollama / LM Studio / vLLM / llama.cpp) |
| **Date d’évaluation et prochaine révision** | Date : `____-__-__` · Révision annuelle : `____-__-__` |

---

## 2. Nécessité, proportionnalité et alternatives moins intrusives

1. **Finalités poursuivies :** pré-collecte structurée de consultation, organisation de suivis cliniques locaux et rédaction assistée de notes pharmaceutiques copiées dans le logiciel certifié (LGP/SIP-C).
2. **Alternatives retenues pour limiter l’atteinte :**
   - Stockage principal local chiffré AES-256-GCM sous clés de la pharmacie (aucune base centrale patient sur `pharmasoins.ca`).
   - Dictée vocale navigateur (`SpeechRecognition`) désactivée.
   - Filtrage client des identifiants avant `/api/ai/questions` + séparation locale des identifiants et pare-feu de sortie avant toute inférence IA.
   - Possibilité de désactiver complètement l’IA externe ou d’utiliser un serveur local sur le réseau de la pharmacie.

---

## 3. Inventaire des données, acteurs et lieux de traitement

| Flux / Donnée | Catégorie | Lieu de stockage / traitement | Chiffrement & accès | Conservation |
| --- | --- | --- | --- | --- |
| Dossier local pharmacie (`PharmacyVault`) | Identité, RAMQ, DDN, clinique, vaccination, audit | Dossier partagé / NAS / LAN de la pharmacie (copie chiffrée) | AES-256-GCM, PBKDF2 600k + registre nominatif du personnel (NIP PBKDF2) | Selon politique OPQ / pharmacie |
| File d’attente QR (`public-inbox`, facultative — désactivable via mode hors ligne strict ou serveur LAN local) | Paquet patient chiffré dans le navigateur pour la clé publique de la pharmacie | Infrastructure relais Cloudflare (zéro-connaissance) | ECDH P-256 + HKDF + AES-256-GCM (sans clé sur le serveur) | Effacée dès récupération, max **24 h** |
| IA directe BYOK — **CQL Canada (`direct.api.cql.ca/v1`)** *(le proxy Montréal `ca-montreal-1` / `api.pharmasoins.ca` sert uniquement au Mode 1 démo publique dénominalisée, jamais aux vrais patients)* | Motif/faits filtrés, bande d’âge de 5 ans (aucun champ d’identité structuré) | Appel **direct du navigateur** → **Colombie-Britannique (HORS QUÉBEC)**, zéro transit `api.pharmasoins.ca` | TLS 1.3 ; `Digby-Dart-1` (mode *Approfondi* `DeepSeek-V4.1-Flash-1214`), politique **ZDR**, sel aléatoire 128 bits, en-têtes `CA-BC` & `cql-hardware` vérifiés, aucun outil web externe, aucun entraînement | Zéro rétention (nécessite analyse art. 17/78 pour la Colombie-Britannique + DPA directe `Pharmacie ↔ CQL` via `privacy@cql.ca`) |
| Compteurs d’usage (`usage-beacon.js`) | Compteurs agrégés techniques sans donnée patient | Cloudflare D1 | Empreinte à sens unique, opt-out en un clic, désactivé si hors ligne strict | Agrégats sans RSSS |

---

## 4. Analyse spécifique de communication hors Québec (art. 78 LRSSS / art. 17 Loi 25)

*À remplir obligatoirement si la pharmacie connecte directement son compte CQL Canada (`direct.api.cql.ca`, Colombie-Britannique), utilise la boîte QR éphémère Cloudflare hors Québec ou un point de terminaison externe hors Québec :*

1. **Juridiction(s) de destination :** Colombie-Britannique (Canada — *PIPA BC* / *LPRPDE* fédérale), et/ou juridiction du fournisseur d’infrastructure CDN/relais.
2. **Sensibilité des renseignements :** renseignements techniques minimisés (et potentiels identifiants résiduels en texte libre si non saisis en champ structuré) ; paquets `public-inbox` chiffrés dans le navigateur sans clé côté serveur.
3. **Finalité du recours hors Québec :** inférence souveraine canadienne directe non-Cloudflare avec politique ZDR sous contrat direct à 2 parties `Pharmacie ↔ CQL` (option évitée par un serveur local auto-hébergé ou la désactivation de l’IA externe).
4. **Garanties juridiques et techniques :** guide sans intermédiaire ([`docs/contrat-art77-modele.md`](contrat-art77-modele.md)), entente DPA directe signée entre la pharmacie et CQL (`privacy@cql.ca`), politique ZDR, vérification client `CA-BC` & `cql-hardware`, aucun outil web externe, absence d’entraînement, filtrage préalable à 2 couches.
5. **Conclusion sur le niveau de protection adéquat :** ☐ Adéquat sous réserve des mesures ci-dessous ☐ Non retenu — utiliser un serveur local auto-hébergé ou le mode hors ligne sans IA externe.

---

## 5. Matrice des risques et mesures d’atténuation

| Risque identifié | Probabilité / Impact | Mesure technique ou organisationnelle en place | Risque résiduel |
| --- | --- | --- | --- |
| Nom d’un proche ou identifiant saisi en texte libre envoyé à l’IA | Moyen / Élevé | Filtrage client + pare-feu contextuel + revue obligatoire du pharmacien + possibilité de désactiver l’IA | Moyen (revue humaine requise ; minimisation ≠ anonymisation) |
| Accès au poste sans traçabilité individuelle | Élevé sans registre / Faible avec 4A | Registre local du personnel avec NIP PBKDF2 + journal d’audit non tronqué (lectures & écritures) | Dépend de la discipline de verrouillage au comptoir |
| Usage ou interprétation inadéquate d’une ébauche documentaire IA | Élevé sans garde-fou / Faible après durcissement | Mode strictement documentaire (`documentationOnly: true`, aucun triage automatisé, aucun `planRapide` ni calculateur posologique), affichage textuel des signaux déclarés avec rappel 911/811, mention « Ébauche à réviser par le pharmacien » | Responsabilité clinique du pharmacien (ne remplace pas le jugement) |
| Inférence hors Québec (Colombie-Britannique) sans EFVP / DPA | Moyen / Élevé | Connexion directe BYOK `navigateur → direct.api.cql.ca` (zéro transit `api.pharmasoins.ca`), vérification des en-têtes `CA-BC` & `cql-hardware`, présent modèle EFVP et DPA directe `Pharmacie ↔ CQL` (`privacy@cql.ca`) | Résolu si DPA/EFVP signés directement par la pharmacie, ou si IA locale / mode hors ligne activé |

---

## 6. Approbation du RPRP et consultation

- **Consultation du pharmacien responsable et du comité / conseiller juridique :** `______________________`
- **Décision du RPRP :** ☐ Approuvé (usage pilote / synthétique) ☐ Approuvé avec conditions par la pharmacie (dossiers locaux + ententes directes fournisseurs archivées) ☐ Refusé
- **Signature du RPRP et date :** `______________________________________`
