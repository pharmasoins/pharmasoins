# Vendor and EFVP checklist — Cloudflare public plane

Status: checklist for the owner/privacy officer and counsel. Empty boxes mean **unresolved**. A checked
box in this file is not legal approval and is not evidence that a contract or assessment exists.

## Processing inventory

- [ ] Confirm the legal operator/controller and the RPRP (name/title/contact).
- [ ] Confirm the purposes: public directory, pharmacy enrollment/review, encrypted relay, abuse
      protection, operational audit.
- [ ] Confirm categories of personal information: registration contact/identity claims, optional coarse
      geolocation, representative/authority evidence, terms acceptance, routing metadata, operator
      review evidence, logs.
- [ ] Confirm no central clinical data, private key, staff password or clinical session (noting the
      ephemeral 24-hour zero-knowledge ciphertext drop box in D1 `remote_vault_blobs`
      `kind='public_inbox'`, deleted immediately upon ECDH-PoP retrieval by the pharmacy or purged at
      24 hours).
- [ ] Confirm retention per category, including backups, logs and CI/build artifacts. Today: undefined /
      platform setting unknown.

## Vendors and locations

- [ ] Cloudflare: plan, account owner, Workers/Pages/D1/Durable Objects/Email Routing, data location
      option, exact processing locations, subprocessor list, contract/DPA.
- [ ] Google Cloud Vertex AI: project ID, region pinning `northamerica-northeast1` (Montréal, Canada),
      stateless `generateContent`/`streamGenerateContent` configuration (no tools, grounding, caching or
      storage), DPA/subprocessor list, service-account key custody (`GCP_CLIENT_EMAIL`/`GCP_PRIVATE_KEY`
      as Worker secrets), IAM least privilege.
- [ ] GitHub: repository visibility, Actions logs, artifact retention, who can read them.
- [ ] Email: `info@pharmasoins.ca` routing destination, mailbox provider, access list, no clinical use.
- [ ] Any voice/SMS provider: not configured in this slice; do not add without a separate assessment.
- [ ] Domain/DNS registrar and any tunnel/tunnel provider.

## EFVP / Loi 25 analysis (outside-Québec transfers)

- [ ] Describe the data flow (`docs/cloudflare-data-flow.md`) and validate it against the deployed
      configuration.
- [ ] Assess sensitivity, volume, use, retention and access.
- [ ] Assess the possibility that data is processed outside Québec and the resulting risks.
- [ ] Identify mitigation: minimization, encryption in transit/at rest, access control, TTL, redaction,
      no third-party analytics.
- [ ] Record residual risk and whether the transfer is acceptable.
- [ ] Decide whether a privacy impact assessment must be updated before real-patient activation.
- [ ] Record the decision, date, owner and review date.

## Loi 25 art. 17 — EFVP : transferts hors Québec des fournisseurs d’IA

Loi 25 (art. 17) exige que toute communication de renseignements personnels hors Québec soit
évaluée avant la communication, documentée, et que la sensibilité des données, la finalité, les
mesures de protection et le risque résiduel soient pris en compte. Les cases vides restent
**non résolues** ; ce tableau n’est ni une autorisation, ni une certification.

Statut par défaut du projet : la seule voie infonuagique d’IA est `vertex-montreal` (Google Cloud
Vertex AI), épinglée à Montréal (`northamerica-northeast1`, Canada) et appelée en mode **sans état**
(`generateContent` / `streamGenerateContent`) sans outils, sans ancrage (*grounding*), sans mise en
cache, sans stockage et sans entraînement sur les requêtes. Les anciens fournisseurs non évalués
(OpenCode Go, points de terminaison grand public DeepSeek/Zen, Groq, Z.ai, OpenRouter, Gemini/OpenAI/
Anthropic grand public) ont été retirés du code et de la configuration.

Deux couches de minimisation précèdent toute inférence : séparation locale des identifiants (nom,
RAMQ, date de naissance, coordonnées et adresse restent sur l’appareil ; l’âge est réduit à une bande
de 5 ans) puis pare-feu de sortie par expressions régulières et correspondance littérale. L’analyse
**vision (captures d’écran) demeure désactivée** : les images ne sont pas nettoyées au-delà des
métadonnées EXIF (réencodage canvas côté appareil).

Comme le traitement par défaut demeure au Canada (Montréal), il ne déclenche pas à lui seul une
communication hors Québec au sens de l’art. 17 de la Loi 25 ; l’analyse art. 17 reste requise si une
pharmacie pointe vers un point de terminaison situé hors Québec/Canada. Le point de terminaison
**auto-hébergé optionnel** (`self-hosted-openai` : Ollama, vLLM ou llama.cpp, appel direct du
navigateur avec `OLLAMA_ORIGINS=https://pharmasoins.ca`) reste sur l’infrastructure de la pharmacie et
relève de ses propres obligations Loi 25 / LRSSS (EFVP), sans transfert vers Pharmasoins.

| Fournisseur (`provider`) | Juridiction / traitement | Garantie ZDR (*zero data retention*) | Usage prévu | Vision | Risque résiduel documenté |
| --- | --- | --- | --- | --- | --- |
| `vertex-montreal` (Google Cloud Vertex AI) | Canada — Montréal (`northamerica-northeast1`) | Sans état : aucune conservation, mise en cache ni entraînement sur les requêtes (à confirmer par le contrat/DPA Google Cloud) | Texte pré-filtré ; unique voie infonuagique par défaut | Désactivée | Noms non détectés en texte libre ; dépendance au contrat Google Cloud et au maintien de la configuration régionale |
| `self-hosted-openai` (optionnel) | Infrastructure de la pharmacie, aucun transfert à Pharmasoins | Sans objet : aucun tiers ne conserve les requêtes | Texte pré-filtré, appel direct du navigateur (Ollama / vLLM / llama.cpp) | Selon le modèle local ; sous responsabilité de la pharmacie | Sécurité, journalisation et sauvegardes locales ; obligations Loi 25 / LRSSS de la pharmacie |

Points à consigner pour chaque fournisseur avant activation :

- [ ] Base légale et finalité de la communication (assistance clinique au pharmacien, jamais décision automatisée).
- [ ] Catégories transmises : uniquement du texte filtré par les deux couches de minimisation ; aucune image.
- [ ] Sensibilité, volume, fréquence et durée de conservation chez le fournisseur (sans état pour Vertex ; local pour l’auto-hébergement).
- [ ] Mesures : minimisation, séparation locale des identifiants et bandes d’âge de 5 ans, pare-feu de sortie, TLS, secrets Worker (`GCP_CLIENT_EMAIL`, `GCP_PRIVATE_KEY`).
- [ ] Risque résiduel : noms de personnes non détectés dans le texte libre ; métadonnées EXIF seules retirées des images.
- [ ] Mention explicite dans la politique de confidentialité (`PRIVACY.md` et `site/documents.html#confidentialite`, section 10).
- [ ] Décision, date, responsable et date de révision.

## Security review inputs

- [ ] Threat model the public Worker, D1, Durable Objects, Pages service binding, GitHub Actions and
      operator token.
- [ ] Verify rate limits use only platform-authenticated client identity.
- [ ] Verify no secret/PHI in logs, URLs, build previews, PR/fork builds or error responses.
- [ ] Verify revocation/replacement races and D1/DO authority split.
- [ ] Verify expiry-before-read and one-time response consumption.
- [ ] Verify backup/restore and deletion limitations are documented, not overclaimed.
- [ ] Independent security/privacy/clinical review signed off.

## Contract and professional questions

- [ ] Determine whether the service is a technology service only; do not claim it is a clinical service.
- [ ] Confirm pharmacy professional obligations, recordkeeping, identity verification and emergency
      routing.
- [ ] Confirm whether LRSSS or another regime applies and obtain counsel's opinion.
- [ ] Confirm mandatory-law carve-outs and the enforceability of the participation conditions.
- [ ] Confirm insurance, liability and the legal entity status (do not invent them).

## Real-patient launch gate

All of the following must be true and recorded by the owner, not by a config boolean:

1. Legal operator/RPRP identified.
2. EFVP completed, including outside-Québec processing.
3. Processor contracts and locations recorded.
4. LRSSS/professional opinion obtained.
5. Retention, backup and deletion schedule approved.
6. Access/correction/portability procedure and accountable owner in place.
7. Incident response and private register in place.
8. Independent security, privacy and clinical review complete.
9. Participation conditions validated by Québec counsel and versioned.
10. Explicit owner authorization to collect real patient data.

Until then: synthetic/demo only; `realPatientReady:false`.
