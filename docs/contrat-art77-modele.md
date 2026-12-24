# Modèle de mandat écrit et contrat de fournisseur — art. 77 LRSSS / art. 18.3 Loi 25

> **Document de travail — ne constitue pas un avis juridique.**  
> Ce modèle aide le responsable de la protection des renseignements personnels (RPRP) d’une pharmacie et son conseiller juridique à rédiger le mandat écrit exigé avant qu’un fournisseur ou sous-traitant traite des renseignements de santé et de services sociaux (RSSS, art. 77 *Loi sur les renseignements de santé et de services sociaux*, RLRQ, c. R-22.1) ou des renseignements personnels (art. 18.3, *Loi sur la protection des renseignements personnels dans le secteur privé*, RLRQ, c. P-39.1).  
> Pharmasoins n’est **pas** certifié par Santé Québec (PST/TGV — art. 92–93 LRSSS / *C.T. 212626*, `realPatientReady: false`).

---

## 1. Parties et rôle

| Rôle | Identification à compléter |
| --- | --- |
| **Organisme / Pharmacie titulaire** (responsable des dossiers) | Raison sociale, NEQ, adresse du site |
| **RPRP de la pharmacie** | Nom, titre, courriel, téléphone |
| **Fournisseur / Sous-traitant visé** | Raison sociale (ex. hébergement infonuagique, inférence IA au Canada, messagerie opérationnelle, soutien TI) |
| **Catégorie de service** | ☐ Infrastructure / relais éphémère zéro-connaissance ☐ Inférence IA au Canada (données minimisées) ☐ Serveur LAN / sauvegarde locale ☐ Autre : __________ |

---

## 2. Objet, finalités limitées et interdiction d’usage propre (art. 77, par. 1 LRSSS)

1. Le fournisseur traite les renseignements **uniquement** sur instruction écrite de la pharmacie et pour la finalité précise suivante :  
   `__________________________________________________________________________`
2. **Interdiction absolue d’utilisation secondaire :** il est interdit au fournisseur d’utiliser, de copier, de conserver ou de commercialiser les données pour ses propres fins, incluant l’entraînement ou l’amélioration de modèles d’intelligence artificielle.
3. **Données minimisées (le cas échéant) :** avant toute inférence IA externe, la pharmacie applique la séparation locale des identifiants et le filtrage technique client/serveur ; le fournisseur s’engage néanmoins à traiter tout contenu reçu comme confidentiel et potentiellement identifiant (la minimisation technique ne valant pas anonymisation juridique).

---

## 3. Mesures de sécurité, confidentialité et chiffrement

- Chiffrement en transit (TLS 1.2+) et au repos (AES-256 ou équivalent) ; séparation logique/physique des clés lorsque l’architecture est à connaissance nulle (*zero-knowledge*).
- Personnel du fournisseur lié par un engagement écrit de confidentialité ; principe du moindre privilège et accès journalisés nominativement.
- Aucune rétention de requêtes pour l’inférence IA (`Zero Data Retention` / ZDR, zéro journalisation des contenus sur le proxy Montréal `ca-montreal-1`, aucun outil web externe, aucun entraînement).
- Interdiction de ré-identification ou de croisement de jeux de données.

---

## 4. Lieu d’hébergement et communication hors Québec (art. 78 LRSSS / art. 17 Loi 25)

- **Région contractuelle autorisée :** `______________________` (ex. proxy Montréal `ca-montreal-1` DNS-Only → CQL `direct.api.cql.ca/v1` en Colombie-Britannique, `Digby-Dart-1` / mode *Approfondi* `DeepSeek-V4.1-Flash-1214`, ZDR, zéro journalisation des contenus, sans outil web externe ni entraînement).
- Aucun transfert ou basculement hors de la juridiction convenue sans autorisation écrite préalable de la pharmacie et EFVP actualisée (art. 17 Loi 25 / art. 78 LRSSS).
- **Sous-traitants ultérieurs :** liste exhaustive annexée ; préavis écrit d’au moins **30 jours** avant ajout ou remplacement de tout sous-traitant ayant accès aux données, avec droit de résiliation sans pénalité.

---

## 5. Avis d’incident de confidentialité et registres (art. 265 et suiv. LRSSS)

- Le fournisseur avise la pharmacie **sans délai** (cible opérationnelle : ≤ 24 h) de toute atteinte confirmée ou soupçonnée à la confidentialité, perte ou accès non autorisé.
- Collaboration complète à l’enquête, préservation des journaux techniques et fourniture des éléments requis pour le **registre des incidents** et toute notification à la **CAI** / au ministère / aux personnes touchées.
- Assistance pour consigner au registre des communications externes (art. 265 LRSSS) les flux autorisés.

---

## 6. Durée, vérification, fin du contrat et destruction sécuritaire

- Droit de vérification / obtention de rapports d’audit (SOC 2 Type II, ISO 27001, attestation ZDR) et preuves de suppression.
- À la fin du contrat ou sur demande de la pharmacie : restitution des dossiers dans un format structuré usuel et **destruction irréversible** (incluant sauvegardes selon calendrier convenu) avec **attestation écrite de destruction**.

---

## 7. Signatures et annexes

- **Annexe A :** Fiche EFVP complétée ([`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md)).
- **Annexe B :** Liste des sous-traitants et régions autorisées ([`docs/vendor-efvp-checklist.md`](vendor-efvp-checklist.md)).

| Pharmacie / RPRP | Fournisseur |
| --- | --- |
| Nom et titre : | Nom et titre : |
| Signature et date : | Signature et date : |
