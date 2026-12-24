# Incident response playbook — confidentiality incidents (Loi 25 / LRSSS)

Status: operational draft. It does not create a legal notification decision and does not replace
counsel. It covers both the public plane (Cloudflare / relay) and a pharmacy-local incident. Never put
patient identifiers, credentials, ciphertext bodies or raw logs in this repository.

Official references:

- **Registre des incidents de confidentialité (gabarit officiel, PDF)** —
  https://cdn-contenu.quebec.ca/cdn-contenu/adm/org/secretariat-institution-democratiques/protection-renseignements-personnels/gabarits-modeles/MOD_registre-incident.pdf
- **CAI — Incidents de confidentialité et mesures de sécurité (entreprises privées)** —
  https://www.cai.gouv.qc.ca/protection-renseignements-personnels/information-entreprises-privees/incidents-confidentialite-mesures-securite-entreprises

## 4-step operational playbook

### 1. Contain immediately — *endiguer sans délai*

- Revoke or rotate every credential that may be exposed: Cloudflare `OPERATOR_TOKEN`, connector
  enrollment, Oracle VPS Montréal proxy & CQL API credentials (`CQL_API_KEY` in `/etc/pharmasoins/proxy.env`), Telnyx, Resend, Stripe.
  Use `relay/cloudflare-cli.mjs revoke-connector` for a connector, then rotate the Worker secret.
- Isolate the affected workstation or local vault folder: disconnect it from the network, lock the OS
  account, close the app, and stop any sync client (OneDrive, Dropbox, Google Drive) before copying
  anything.
- Disable the affected function rather than leaving a broken trusted path: turn off
  `CONSULTATION_CLOUD_ENABLED`, disable the Pages service binding or route, disable the fax webhook, or
  disable cloud AI and continue in local-only mode.
- Preserve evidence: record the UTC time, detector, affected service, symptom and actions. Export only
  the minimum sanitized platform metadata (timestamp, status code, route, request id). Do not delete
  logs, do not paste ciphertext or clinical text into a ticket, and do not reuse another project's
  credential.

### 2. Assess the risk of serious harm — *évaluer le risque de préjudice sérieux*

Document, for each affected individual and each data category:

- **Sensitivity:** does the incident involve health information, a clinical note, a diagnosis, a RAMQ
  number, or only registration/technical metadata? Health information is presumptively sensitive.
- **Foreseeable consequences:** identity theft, discrimination, reputational or financial harm, or a
  clinical safety risk if a note or result is altered, lost or disclosed.
- **Probability of malicious use:** is the data exposed publicly, to an unauthorized internal person, or
  only to a compromised but encrypted store? Is the ciphertext readable without pharmacy keys?
- Record the factors, the conclusion (risk of serious harm: yes / no / unknown) and who decided. If the
  answer is "unknown", treat it as a risk until proven otherwise.

### 3. Notify diligently if there is a risk of serious harm — *notifier avec diligence*

- **CAI declaration:** if the incident presents a risk of serious harm, declare it to the Commission
  d'accès à l'information du Québec using the official register/template and the CAI guidance above.
- **Direct notice to affected persons:** inform them promptly, in clear and simple language, of the
  incident, the information concerned, the measures taken and the steps they can take.
- **MSSS / Santé Québec:** check whether a reporting obligation applies under the *Loi sur les services
  de santé et les services sociaux* (LRSSS) for a health-sector incident, and record the conclusion.
- If no notification is made, record the reasons and the decision-maker. Do not promise instant deletion
  from vendor backups.

### 4. Record in the register and retain — *consigner et conserver*

- Record the incident in the pharmacy's confidentiality incident register, using the official Québec
  template and the fields below.
- Retain the register entry for **at least 5 years after the pharmacy becomes aware of the incident**,
  with the corrective measures and their owner.
- Track corrective actions to completion, update the EFVP or controls if a systemic gap is found, and
  close the entry with a date.

## Detailed first 30 minutes (public plane)

1. **Stop the bleed.** If a credential or operator token may be exposed, revoke the connector
   (`relay/cloudflare-cli.mjs revoke-connector`) and rotate the Worker secret (`wrangler secret put
   OPERATOR_TOKEN`). Do not reuse the DKG node-operator token or another project's credential.
2. **Record facts only.** Start a private incident entry outside Git: incident id, UTC start, detector,
   affected service (`pages`, `worker`, `D1`, `durable-object`, `connector`, `email`), observed symptom,
   actions taken, who acted. Do not paste patient data.
3. **Preserve evidence.** Export only the minimum sanitized platform metadata needed (timestamp, status
   code, route, request id). Never export envelope ciphertext, poll tokens, connector secrets or
   registration free text into an unapproved channel.
4. **Contain.** If the public Worker is compromised, disable the Pages service binding or route rather
   than leaving a broken trusted write path. If a pharmacy connector is compromised, revoke it and
   require a fresh enrollment + independent review for replacement.
5. **Assess.** Determine whether the event involves personal information (registration data is personal
   information), clinical data (should not be central), credentials, availability only, or a false
   receipt. Do not label a technical 202 as delivery.

## Pharmacy-local incident

Clinical records belong to the pharmacy, not to the platform. For a stolen laptop, a shared vault
password, a synced folder or an unauthorized staff access, the pharmacy's RPRP owns containment, the
risk assessment, notification and the register entry. Pharmasoins can provide technical facts
(encryption used, whether a central copy exists) but cannot notify on behalf of a pharmacy it does not
control. Platform-side questions: **confidentialite@pharmasoins.ca** (never send patient identifiers,
clinical notes or credentials to this address).

## Owner / privacy officer decisions (not automated here)

- Whether a confidentiality incident must be recorded and notified under applicable law.
- Which individuals, pharmacies or authorities must be informed, and by whom.
- Whether to suspend real/synthetic intake, withdraw a pharmacy from the directory, or deactivate a
  pharmacy.
- Whether a processor (Cloudflare, Oracle Cloud `ca-montreal-1`, CQL Canada `privacy@cql.ca`, Telnyx, Resend, GitHub) must be engaged.

## Recovery

- Re-deploy only from a reviewed commit; apply D1 migrations non-destructively.
- Confirm `/relay/v1/health` reports the expected nonclinical readiness and no unexpected real-patient
  readiness.
- Confirm directory publication, connector authentication, key approval and revocation with synthetic
  checks.
- A disconnected pharmacy remains disconnected: do not invent a central clinical fallback or a message
  that says a request was received when it was not.

## Register template (private, outside Git)

Use the official Québec PDF template for the formal register; this field list is the minimum internal
record.

```
Incident id:
Detected at (UTC):
Detected by:
Services:
Symptom:
Personal information involved? yes/no/unknown
Clinical data involved? yes/no/unknown (central should be no)
Sensitivity (health / registration / credential / metadata):
Foreseeable consequences:
Probability of malicious use:
Risk of serious harm? yes/no/unknown — decided by:
Containment actions + time:
Credentials revoked/rotated:
Evidence location (private):
Owner notified at:
Privacy officer decision:
CAI declaration made? yes/no/not required — date/reference:
Affected persons notified? yes/no/not required — date/method:
MSSS / Santé Québec reporting checked? yes/no/not applicable — conclusion:
Root cause:
Corrective actions + owner:
Retention until (≥ 5 years after awareness):
Closure date:
```

No patient name, RAMQ number, telephone, answer, note, laboratory value, password or token belongs in this
register. This playbook is a practical aid, not legal advice.
