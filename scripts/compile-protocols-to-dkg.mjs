#!/usr/bin/env node
// Deterministic compiler from validated Pharmasoins clinical protocols & public catalog
// to N-Triples Knowledge Assets for the `pharmasoins` DKG context graph.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_V2_SCHEMA_VERSION, validateClinicalProtocol } from '../clinical/shared/protocols.mjs';
import { validateClinicalGuideline } from '../clinical/shared/guidelines.mjs';
import { validateBillingSchedule } from '../clinical/shared/billing.mjs';
import { validateProfessionalActivities } from '../clinical/shared/activities.mjs';
import { validateClinicalEvidencePack } from '../clinical/shared/clinical-evidence.mjs';
import { validateDrugReferenceCatalog } from '../clinical/shared/drug-references.mjs';
import { validateTravelDestinationCatalog } from '../clinical/shared/travel-destinations.mjs';
import { validatePiqVaccineCatalog } from '../clinical/shared/piq-vaccines.mjs';
import { PRACTICE_NOTES_SUBGRAPH_NAME, validatePracticeNotesPack } from '../clinical/shared/practice-notes.mjs';
import { validateLabIntervalCatalog } from '../clinical/shared/lab-intervals.mjs';
import { validateSafetyAlertCatalog } from '../clinical/shared/safety-alerts.mjs';
import {
  COVERAGE_REGIMES,
  LISTE_6_2_4_1_EXCLUSIONS,
  PL67_BILLING_PRINCIPLES,
  PL67_DECISION_TREES,
  PL67_SCOPE_CRITERIA,
  REGLE_30_NAMED_OTC_EXCEPTIONS,
  REGLE_31_NAMED_OTC_EXCEPTIONS,
  REGLE_32_TARGETED_CHRONIC_FIELDS,
} from '../clinical/shared/pl67-decision-trees.mjs';
import { pharmasoinsGraphId } from './dkg.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_OUT_DIR = path.join(ROOT, 'data', 'dkg-compiled');

export const PS = 'https://pharmasoins.ca/ontology#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const DCTERMS_TITLE = 'http://purl.org/dc/terms/title';
const DCTERMS_DESC = 'http://purl.org/dc/terms/description';
const DCTERMS_ID = 'http://purl.org/dc/terms/identifier';
const DCTERMS_DATE = 'http://purl.org/dc/terms/date';
const PROV_PRIMARY = 'http://www.w3.org/ns/prov#hadPrimarySource';
const XSD_BOOLEAN = 'http://www.w3.org/2001/XMLSchema#boolean';
const XSD_INTEGER = 'http://www.w3.org/2001/XMLSchema#integer';
const XSD_DECIMAL = 'http://www.w3.org/2001/XMLSchema#decimal';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function escapeLiteral(str) {
  return String(str)
    .normalize('NFC')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
}

function iri(value) {
  const clean = String(value).trim();
  if (!/^https?:\/\/[^\s<>"{}|\\^`]+$/u.test(clean)) {
    throw new Error(`Invalid IRI: ${clean}`);
  }
  return `<${clean}>`;
}

function lit(value, lang = null) {
  const escaped = escapeLiteral(value);
  return lang ? `"${escaped}"@${lang}` : `"${escaped}"`;
}

function typedLit(value, datatype) {
  return `"${escapeLiteral(String(value))}"^^<${datatype}>`;
}

function addLocalized(triples, s, p, localized) {
  if (!localized || typeof localized !== 'object') return;
  if (typeof localized.fr === 'string' && localized.fr.trim()) {
    triples.push(`${s} ${iri(p)} ${lit(localized.fr.trim(), 'fr')} .`);
  }
  if (typeof localized.en === 'string' && localized.en.trim()) {
    triples.push(`${s} ${iri(p)} ${lit(localized.en.trim(), 'en')} .`);
  }
}

function triple(s, p, o) {
  return `${s} ${iri(p)} ${o} .`;
}

function citationIri(base, citationId, index) {
  const slug = encodeURIComponent(citationId || `c${index}`);
  return iri(`${base}#citation/${slug}`);
}

/**
 * Compile one validated clinical protocol object into deterministic N-Triples lines.
 */
export function compileProtocolToTriples(protocol, { catalogMap = new Map() } = {}) {
  const check = validateClinicalProtocol(protocol);
  if (!check.ok) {
    throw new Error(`Protocol "${protocol?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const base = `https://pharmasoins.ca/ka/protocol/${encodeURIComponent(protocol.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(protocol));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}ClinicalProtocol`)));
  triples.push(triple(root, DCTERMS_ID, lit(protocol.id)));
  addLocalized(triples, root, RDFS_LABEL, protocol.title);
  addLocalized(triples, root, DCTERMS_TITLE, protocol.title);
  if (protocol.summary) addLocalized(triples, root, DCTERMS_DESC, protocol.summary);
  triples.push(triple(root, DCTERMS_DATE, lit(protocol.effectiveDate)));
  triples.push(triple(root, `${PS}schemaVersion`, lit(protocol.schemaVersion)));
  triples.push(triple(root, `${PS}framework`, lit(protocol.framework)));
  triples.push(triple(root, `${PS}verificationStatus`, lit(protocol.verificationStatus)));
  triples.push(triple(root, `${PS}protocolSha256`, lit(digest)));

  if (protocol.category) triples.push(triple(root, `${PS}category`, lit(protocol.category)));
  for (const domain of protocol.clinicalDomains ?? []) {
    triples.push(triple(root, `${PS}clinicalDomain`, lit(domain)));
  }

  if (protocol.emergencyRouting) {
    triples.push(triple(root, `${PS}emergencyNumber`, lit(protocol.emergencyRouting.emergencyNumber)));
    triples.push(triple(root, `${PS}infoSanteNumber`, lit(protocol.emergencyRouting.infoSanteNumber)));
    addLocalized(triples, root, `${PS}emergencyGuidance`, protocol.emergencyRouting.emergencyGuidance);
    addLocalized(triples, root, `${PS}infoSanteGuidance`, protocol.emergencyRouting.infoSanteGuidance);
  } else {
    triples.push(triple(root, `${PS}emergencyNumber`, lit('911')));
    triples.push(triple(root, `${PS}infoSanteNumber`, lit('811')));
  }

  const curationMode = protocol.provenance?.curationMode || 'automatically curated; not human verified';
  triples.push(triple(root, `${PS}curationLabel`, lit(curationMode)));
  if (protocol.provenance) {
    triples.push(triple(root, `${PS}humanVerification`, lit(protocol.provenance.humanVerification)));
    triples.push(triple(root, `${PS}cleanRoomBasis`, lit(protocol.provenance.cleanRoomBasis)));
    triples.push(triple(root, `${PS}lastReviewedAt`, lit(protocol.provenance.lastReviewedAt)));
  }

  const citMap = new Map();
  (protocol.citations ?? []).forEach((c, idx) => {
    const cIri = citationIri(base, c.id, idx);
    if (c.id) citMap.set(c.id, cIri);
    triples.push(triple(root, `${PS}hasCitation`, cIri));
    triples.push(triple(cIri, RDF_TYPE, iri(`${PS}PrimaryCitation`)));
    triples.push(triple(cIri, `${PS}authority`, lit(c.authority)));
    triples.push(triple(cIri, DCTERMS_TITLE, lit(c.title)));
    triples.push(triple(cIri, `${PS}sourceDocument`, iri(c.url)));
    triples.push(triple(cIri, PROV_PRIMARY, iri(c.url)));
    triples.push(triple(cIri, `${PS}publishedDate`, lit(c.publishedDate)));
  });

  if (protocol.regulatoryEligibility) {
    const reg = protocol.regulatoryEligibility;
    const regIri = iri(`${base}#eligibility`);
    triples.push(triple(root, `${PS}hasRegulatoryEligibility`, regIri));
    triples.push(triple(regIri, RDF_TYPE, iri(`${PS}RegulatoryEligibility`)));
    triples.push(triple(regIri, `${PS}framework`, lit(reg.framework)));
    addLocalized(triples, regIri, `${PS}activeLawSummary`, reg.activeLawSummary);
    triples.push(triple(regIri, `${PS}physicianCommunicationRequired`, typedLit(reg.physicianCommunicationRequired, XSD_BOOLEAN)));
    if (reg.regulatoryNotes) addLocalized(triples, regIri, `${PS}regulatoryNotes`, reg.regulatoryNotes);

    for (const item of reg.prerequisites ?? []) {
      const pIri = iri(`${base}#prereq/${encodeURIComponent(item.id)}`);
      triples.push(triple(regIri, `${PS}hasPrerequisite`, pIri));
      triples.push(triple(pIri, RDF_TYPE, iri(`${PS}Prerequisite`)));
      addLocalized(triples, pIri, RDFS_LABEL, item.label);
      if (citMap.has(item.citationRef)) triples.push(triple(pIri, `${PS}hasCitation`, citMap.get(item.citationRef)));
    }
    for (const item of reg.legalExclusions ?? []) {
      const eIri = iri(`${base}#excl/${encodeURIComponent(item.id)}`);
      triples.push(triple(regIri, `${PS}hasLegalExclusion`, eIri));
      triples.push(triple(eIri, RDF_TYPE, iri(`${PS}LegalExclusion`)));
      addLocalized(triples, eIri, RDFS_LABEL, item.label);
      if (citMap.has(item.citationRef)) triples.push(triple(eIri, `${PS}hasCitation`, citMap.get(item.citationRef)));
    }
    (reg.documentationRequired ?? []).forEach((docReq, idx) => {
      const dIri = iri(`${base}#docreq/${idx + 1}`);
      triples.push(triple(regIri, `${PS}requiresDocumentation`, dIri));
      triples.push(triple(dIri, RDF_TYPE, iri(`${PS}DocumentationRequirement`)));
      addLocalized(triples, dIri, RDFS_LABEL, docReq);
    });
  }

  for (const q of protocol.intakeQuestions ?? []) {
    const qIri = iri(`${base}#q/${encodeURIComponent(q.id)}`);
    triples.push(triple(root, `${PS}hasIntakeQuestion`, qIri));
    triples.push(triple(qIri, RDF_TYPE, iri(`${PS}IntakeQuestion`)));
    triples.push(triple(qIri, `${PS}questionId`, lit(q.id)));
    triples.push(triple(qIri, `${PS}questionType`, lit(q.type)));
    if (q.unit) triples.push(triple(qIri, `${PS}unit`, lit(q.unit)));
    addLocalized(triples, qIri, RDFS_LABEL, q.label);
    if (q.showWhen) triples.push(triple(qIri, `${PS}showWhenJson`, lit(JSON.stringify(q.showWhen))));
  }

  for (const rf of protocol.redFlags ?? []) {
    const rfIri = iri(`${base}#rf/${encodeURIComponent(rf.code)}`);
    triples.push(triple(root, `${PS}hasRedFlag`, rfIri));
    triples.push(triple(rfIri, RDF_TYPE, iri(`${PS}RedFlagRule`)));
    triples.push(triple(rfIri, `${PS}ruleCode`, lit(rf.code)));
    triples.push(triple(rfIri, `${PS}severity`, lit(rf.severity)));
    addLocalized(triples, rfIri, RDFS_LABEL, rf.label);
    triples.push(triple(rfIri, `${PS}conditionJson`, lit(JSON.stringify(rf.when))));
    if (citMap.has(rf.citationRef)) triples.push(triple(rfIri, `${PS}hasCitation`, citMap.get(rf.citationRef)));
  }

  for (const calc of protocol.clinicalCalculators ?? []) {
    const cIri = iri(`${base}#calc/${encodeURIComponent(calc.id)}`);
    triples.push(triple(root, `${PS}hasCalculator`, cIri));
    triples.push(triple(cIri, RDF_TYPE, iri(`${PS}ClinicalCalculator`)));
    triples.push(triple(cIri, DCTERMS_ID, lit(calc.id)));
    addLocalized(triples, cIri, RDFS_LABEL, calc.name);
    addLocalized(triples, cIri, DCTERMS_DESC, calc.description);
    if (citMap.has(calc.citationRef)) triples.push(triple(cIri, `${PS}hasCitation`, citMap.get(calc.citationRef)));

    for (const item of calc.items ?? []) {
      const iIri = iri(`${base}#calc/${encodeURIComponent(calc.id)}/item/${encodeURIComponent(item.id)}`);
      triples.push(triple(cIri, `${PS}hasCalculatorItem`, iIri));
      triples.push(triple(iIri, RDF_TYPE, iri(`${PS}CalculatorItem`)));
      triples.push(triple(iIri, `${PS}questionId`, lit(item.questionId)));
      triples.push(triple(iIri, `${PS}points`, typedLit(item.points, XSD_DECIMAL)));
      addLocalized(triples, iIri, RDFS_LABEL, item.label);
      triples.push(triple(iIri, `${PS}conditionJson`, lit(JSON.stringify(item.when))));
    }
    for (const band of calc.bands ?? []) {
      const bIri = iri(`${base}#calc/${encodeURIComponent(calc.id)}/band/${encodeURIComponent(band.id)}`);
      triples.push(triple(cIri, `${PS}hasCalculatorBand`, bIri));
      triples.push(triple(bIri, RDF_TYPE, iri(`${PS}CalculatorBand`)));
      triples.push(triple(bIri, `${PS}minScore`, typedLit(band.minScore, XSD_DECIMAL)));
      triples.push(triple(bIri, `${PS}maxScore`, typedLit(band.maxScore, XSD_DECIMAL)));
      addLocalized(triples, bIri, RDFS_LABEL, band.label);
      addLocalized(triples, bIri, `${PS}recommendation`, band.recommendation);
    }
  }

  for (const node of protocol.decisionTree ?? []) {
    const dIri = iri(`${base}#decision/${encodeURIComponent(node.id)}`);
    triples.push(triple(root, `${PS}hasDecisionNode`, dIri));
    triples.push(triple(dIri, RDF_TYPE, iri(`${PS}DecisionNode`)));
    triples.push(triple(dIri, `${PS}priority`, typedLit(node.priority, XSD_INTEGER)));
    triples.push(triple(dIri, `${PS}outcome`, lit(node.outcome)));
    addLocalized(triples, dIri, RDFS_LABEL, node.label);
    addLocalized(triples, dIri, `${PS}rationale`, node.rationale);
    triples.push(triple(dIri, `${PS}conditionJson`, lit(JSON.stringify(node.when))));
    if (citMap.has(node.citationRef)) triples.push(triple(dIri, `${PS}hasCitation`, citMap.get(node.citationRef)));
  }

  for (const opt of protocol.therapeuticOptions ?? []) {
    const tIri = iri(`${base}#therapy/${encodeURIComponent(opt.id)}`);
    triples.push(triple(root, `${PS}hasTherapeuticOption`, tIri));
    triples.push(triple(tIri, RDF_TYPE, iri(`${PS}TherapeuticRegimen`)));
    triples.push(triple(tIri, `${PS}therapyLine`, lit(opt.line)));
    triples.push(triple(tIri, `${PS}targetPopulation`, lit(opt.population)));
    triples.push(triple(tIri, `${PS}medicationInn`, lit(opt.medicationInn)));
    triples.push(triple(tIri, `${PS}route`, lit(opt.route)));
    addLocalized(triples, tIri, `${PS}regimen`, opt.regimen);
    addLocalized(triples, tIri, `${PS}duration`, opt.duration);
    if (opt.maxDose) addLocalized(triples, tIri, `${PS}maxDose`, opt.maxDose);
    if (opt.cautions) addLocalized(triples, tIri, `${PS}cautions`, opt.cautions);
    if (citMap.has(opt.citationRef)) triples.push(triple(tIri, `${PS}hasCitation`, citMap.get(opt.citationRef)));
  }

  for (const np of protocol.nonPharmacologic ?? []) {
    const npIri = iri(`${base}#nonpharm/${encodeURIComponent(np.id)}`);
    triples.push(triple(root, `${PS}hasNonPharmacologicMeasure`, npIri));
    triples.push(triple(npIri, RDF_TYPE, iri(`${PS}NonPharmacologicMeasure`)));
    addLocalized(triples, npIri, RDFS_LABEL, np.label);
    if (citMap.has(np.citationRef)) triples.push(triple(npIri, `${PS}hasCitation`, citMap.get(np.citationRef)));
  }

  for (const fu of protocol.followUpPlan ?? []) {
    const fuIri = iri(`${base}#followup/${encodeURIComponent(fu.id)}`);
    triples.push(triple(root, `${PS}hasFollowUpMilestone`, fuIri));
    triples.push(triple(fuIri, RDF_TYPE, iri(`${PS}FollowUpMilestone`)));
    addLocalized(triples, fuIri, `${PS}timeframe`, fu.timeframe);
    addLocalized(triples, fuIri, `${PS}criteria`, fu.criteria);
    addLocalized(triples, fuIri, `${PS}actionIfNotImproved`, fu.actionIfNotImproved);
    if (citMap.has(fu.citationRef)) triples.push(triple(fuIri, `${PS}hasCitation`, citMap.get(fu.citationRef)));
  }

  for (const ck of protocol.pl67Checklist ?? []) {
    const ckIri = iri(`${base}#checklist/${encodeURIComponent(ck.id)}`);
    triples.push(triple(root, `${PS}hasChecklistItem`, ckIri));
    triples.push(triple(ckIri, RDF_TYPE, iri(`${PS}ChecklistItem`)));
    addLocalized(triples, ckIri, RDFS_LABEL, ck.label);
    if (ck.citationRef && citMap.has(ck.citationRef)) {
      triples.push(triple(ckIri, `${PS}hasCitation`, citMap.get(ck.citationRef)));
    }
  }

  for (const refId of protocol.externalCatalogRefs ?? []) {
    const xIri = iri(`${base}#extref/${encodeURIComponent(refId)}`);
    triples.push(triple(root, `${PS}hasExternalCatalogLink`, xIri));
    triples.push(triple(xIri, RDF_TYPE, iri(`${PS}ExternalCatalogLink`)));
    triples.push(triple(xIri, DCTERMS_ID, lit(refId)));
    const cat = catalogMap.get(refId);
    if (cat) {
      triples.push(triple(xIri, DCTERMS_TITLE, lit(cat.title)));
      triples.push(triple(xIri, `${PS}authority`, lit(cat.authority)));
      if (cat.url) triples.push(triple(xIri, `${PS}officialUrl`, iri(cat.url)));
      if (cat.accessType) triples.push(triple(xIri, `${PS}accessType`, lit(cat.accessType)));
    }
  }

  if (protocol.schemaVersion === PROTOCOL_V2_SCHEMA_VERSION && protocol.actionTemplates?.length) {
    for (const act of protocol.actionTemplates) {
      const aIri = iri(`${base}#action/${encodeURIComponent(act.id)}`);
      triples.push(triple(root, `${PS}hasActionTemplate`, aIri));
      triples.push(triple(aIri, RDF_TYPE, iri(`${PS}ActionTemplate`)));
      addLocalized(triples, aIri, RDFS_LABEL, act.label);
    }
  }

  return triples;
}

/**
 * Compile one validated clean-room clinical practice guideline into deterministic N-Triples lines.
 */
export function compileGuidelineToTriples(guideline, { catalogMap = new Map() } = {}) {
  const check = validateClinicalGuideline(guideline);
  if (!check.ok) {
    throw new Error(`Guideline "${guideline?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const base = `https://pharmasoins.ca/ka/guideline/${encodeURIComponent(guideline.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(guideline));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}ClinicalGuideline`)));
  triples.push(triple(root, DCTERMS_ID, lit(guideline.id)));
  addLocalized(triples, root, RDFS_LABEL, guideline.title);
  addLocalized(triples, root, DCTERMS_TITLE, guideline.title);
  addLocalized(triples, root, `${PS}conditionName`, guideline.conditionName);
  addLocalized(triples, root, DCTERMS_DESC, guideline.summary);
  triples.push(triple(root, DCTERMS_DATE, lit(guideline.effectiveDate)));
  triples.push(triple(root, `${PS}schemaVersion`, lit(guideline.schemaVersion)));
  triples.push(triple(root, `${PS}framework`, lit(guideline.framework)));
  triples.push(triple(root, `${PS}verificationStatus`, lit(guideline.verificationStatus)));
  triples.push(triple(root, `${PS}guidelineSha256`, lit(digest)));

  for (const domain of guideline.clinicalDomains ?? []) {
    triples.push(triple(root, `${PS}clinicalDomain`, lit(domain)));
  }
  for (const kw of guideline.keywords ?? []) {
    triples.push(triple(root, `${PS}keyword`, lit(kw)));
  }
  for (const protoId of guideline.relatedProtocolIds ?? []) {
    triples.push(triple(root, `${PS}relatesToProtocol`, iri(`https://pharmasoins.ca/ka/protocol/${encodeURIComponent(protoId)}`)));
  }

  triples.push(triple(root, `${PS}emergencyNumber`, lit(guideline.emergencyRouting.emergencyNumber)));
  triples.push(triple(root, `${PS}infoSanteNumber`, lit(guideline.emergencyRouting.infoSanteNumber)));
  addLocalized(triples, root, `${PS}emergencyGuidance`, guideline.emergencyRouting.emergencyGuidance);
  addLocalized(triples, root, `${PS}infoSanteGuidance`, guideline.emergencyRouting.infoSanteGuidance);

  triples.push(triple(root, `${PS}curationLabel`, lit(guideline.provenance.curationMode)));
  triples.push(triple(root, `${PS}humanVerification`, lit(guideline.provenance.humanVerification)));
  triples.push(triple(root, `${PS}cleanRoomBasis`, lit(guideline.provenance.cleanRoomBasis)));
  triples.push(triple(root, `${PS}lastReviewedAt`, lit(guideline.provenance.lastReviewedAt)));
  triples.push(triple(root, `${PS}reconstructedFromPrimarySources`, typedLit(guideline.provenance.reconstructedFromPrimarySources, XSD_BOOLEAN)));

  const citMap = new Map();
  (guideline.citations ?? []).forEach((c, idx) => {
    const cIri = citationIri(base, c.id, idx);
    if (c.id) citMap.set(c.id, cIri);
    triples.push(triple(root, `${PS}hasCitation`, cIri));
    triples.push(triple(cIri, RDF_TYPE, iri(`${PS}PrimaryCitation`)));
    triples.push(triple(cIri, `${PS}authority`, lit(c.authority)));
    triples.push(triple(cIri, DCTERMS_TITLE, lit(c.title)));
    triples.push(triple(cIri, `${PS}sourceDocument`, iri(c.url)));
    triples.push(triple(cIri, PROV_PRIMARY, iri(c.url)));
    triples.push(triple(cIri, `${PS}publishedDate`, lit(c.publishedDate)));
  });

  for (const item of guideline.diagnosticCriteria ?? []) {
    const dIri = iri(`${base}#diag/${encodeURIComponent(item.id)}`);
    triples.push(triple(root, `${PS}hasDiagnosticCriterion`, dIri));
    triples.push(triple(dIri, RDF_TYPE, iri(`${PS}DiagnosticCriterion`)));
    triples.push(triple(dIri, DCTERMS_ID, lit(item.id)));
    triples.push(triple(dIri, `${PS}category`, lit(item.category)));
    addLocalized(triples, dIri, RDFS_LABEL, item.title);
    addLocalized(triples, dIri, `${PS}criteria`, item.criteria);
    if (item.labThresholds) addLocalized(triples, dIri, `${PS}labThresholds`, item.labThresholds);
    if (item.clinicalNotes) addLocalized(triples, dIri, `${PS}clinicalNotes`, item.clinicalNotes);
    if (citMap.has(item.citationRef)) triples.push(triple(dIri, `${PS}hasCitation`, citMap.get(item.citationRef)));
  }

  for (const item of guideline.therapeuticTargets ?? []) {
    const tIri = iri(`${base}#target/${encodeURIComponent(item.id)}`);
    triples.push(triple(root, `${PS}hasTherapeuticTarget`, tIri));
    triples.push(triple(tIri, RDF_TYPE, iri(`${PS}TherapeuticTarget`)));
    triples.push(triple(tIri, DCTERMS_ID, lit(item.id)));
    addLocalized(triples, tIri, `${PS}targetPopulation`, item.population);
    addLocalized(triples, tIri, `${PS}parameter`, item.parameter);
    addLocalized(triples, tIri, `${PS}targetRange`, item.targetRange);
    addLocalized(triples, tIri, `${PS}rationale`, item.rationale);
    if (citMap.has(item.citationRef)) triples.push(triple(tIri, `${PS}hasCitation`, citMap.get(item.citationRef)));
  }

  for (const opt of guideline.pharmacotherapyOptions ?? []) {
    const pIri = iri(`${base}#drug/${encodeURIComponent(opt.id)}`);
    triples.push(triple(root, `${PS}hasPharmacotherapyOption`, pIri));
    triples.push(triple(pIri, RDF_TYPE, iri(`${PS}PharmacotherapyOption`)));
    triples.push(triple(pIri, DCTERMS_ID, lit(opt.id)));
    addLocalized(triples, pIri, `${PS}drugClass`, opt.drugClass);
    triples.push(triple(pIri, `${PS}medicationInn`, lit(opt.medicationInn)));
    for (const brand of opt.brandExamplesCanada ?? []) {
      triples.push(triple(pIri, `${PS}brandExample`, lit(brand)));
    }
    triples.push(triple(pIri, `${PS}therapyRole`, lit(opt.therapyRole)));
    if (opt.t3T4Ratio) triples.push(triple(pIri, `${PS}t3T4Ratio`, lit(opt.t3T4Ratio)));
    addLocalized(triples, pIri, `${PS}startingDose`, opt.startingDose);
    addLocalized(triples, pIri, `${PS}maintenanceAndMaxDose`, opt.maintenanceAndMaxDose);
    addLocalized(triples, pIri, `${PS}titrationGuidance`, opt.titrationGuidance);
    addLocalized(triples, pIri, `${PS}renalAdjustment`, opt.renalAdjustment);
    addLocalized(triples, pIri, `${PS}hepaticAdjustment`, opt.hepaticAdjustment);
    addLocalized(triples, pIri, `${PS}contraindications`, opt.contraindications);
    addLocalized(triples, pIri, `${PS}adverseEffects`, opt.adverseEffects);
    if (opt.onsetAndPeak) addLocalized(triples, pIri, `${PS}onsetAndPeak`, opt.onsetAndPeak);
    addLocalized(triples, pIri, `${PS}canadianAvailabilityAndCoverage`, opt.canadianAvailabilityAndCoverage);
    addLocalized(triples, pIri, `${PS}clinicalPearls`, opt.clinicalPearls);
    if (citMap.has(opt.citationRef)) triples.push(triple(pIri, `${PS}hasCitation`, citMap.get(opt.citationRef)));
  }

  for (const eq of guideline.doseEquivalences ?? []) {
    const eIri = iri(`${base}#equiv/${encodeURIComponent(eq.id)}`);
    triples.push(triple(root, `${PS}hasDoseEquivalence`, eIri));
    triples.push(triple(eIri, RDF_TYPE, iri(`${PS}DoseEquivalence`)));
    triples.push(triple(eIri, DCTERMS_ID, lit(eq.id)));
    addLocalized(triples, eIri, `${PS}summary`, eq.summary);
    addLocalized(triples, eIri, `${PS}cautions`, eq.cautions);
    if (citMap.has(eq.citationRef)) triples.push(triple(eIri, `${PS}hasCitation`, citMap.get(eq.citationRef)));
  }

  for (const inter of guideline.interactions ?? []) {
    const iIri = iri(`${base}#inter/${encodeURIComponent(inter.id)}`);
    triples.push(triple(root, `${PS}hasInteraction`, iIri));
    triples.push(triple(iIri, RDF_TYPE, iri(`${PS}DrugInteraction`)));
    triples.push(triple(iIri, DCTERMS_ID, lit(inter.id)));
    triples.push(triple(iIri, `${PS}category`, lit(inter.category)));
    addLocalized(triples, iIri, `${PS}direction`, inter.direction);
    for (const agent of inter.interactingAgents ?? []) {
      triples.push(triple(iIri, `${PS}interactingAgent`, lit(agent)));
    }
    addLocalized(triples, iIri, `${PS}mechanism`, inter.mechanism);
    addLocalized(triples, iIri, `${PS}clinicalManagement`, inter.clinicalManagement);
    if (citMap.has(inter.citationRef)) triples.push(triple(iIri, `${PS}hasCitation`, citMap.get(inter.citationRef)));
  }

  for (const tit of guideline.titrationAndAlgorithms ?? []) {
    const aIri = iri(`${base}#titration/${encodeURIComponent(tit.id)}`);
    triples.push(triple(root, `${PS}hasTitrationAlgorithm`, aIri));
    triples.push(triple(aIri, RDF_TYPE, iri(`${PS}TitrationAlgorithm`)));
    triples.push(triple(aIri, DCTERMS_ID, lit(tit.id)));
    addLocalized(triples, aIri, `${PS}profile`, tit.profile);
    addLocalized(triples, aIri, `${PS}initialDose`, tit.initialDose);
    addLocalized(triples, aIri, `${PS}stepAdjustment`, tit.stepAdjustment);
    addLocalized(triples, aIri, `${PS}monitoringInterval`, tit.monitoringInterval);
    addLocalized(triples, aIri, `${PS}escalationOrReferralCriteria`, tit.escalationOrReferralCriteria);
    if (citMap.has(tit.citationRef)) triples.push(triple(aIri, `${PS}hasCitation`, citMap.get(tit.citationRef)));
  }

  (guideline.doseStepLadder ?? []).forEach((step, idx) => {
    const sIri = iri(`${base}#step/${idx + 1}`);
    triples.push(triple(root, `${PS}hasDoseStep`, sIri));
    triples.push(triple(sIri, RDF_TYPE, iri(`${PS}DoseStep`)));
    triples.push(triple(sIri, `${PS}priority`, typedLit(idx + 1, XSD_INTEGER)));
    triples.push(triple(sIri, `${PS}currentDose`, lit(step.currentDose)));
    triples.push(triple(sIri, `${PS}nextStepUp`, lit(step.nextStepUp)));
    if (step.context) triples.push(triple(sIri, `${PS}context`, lit(step.context)));
    if (step.note) addLocalized(triples, sIri, `${PS}note`, step.note);
  });

  for (const mon of guideline.monitoringSchedule ?? []) {
    const mIri = iri(`${base}#monitor/${encodeURIComponent(mon.id)}`);
    triples.push(triple(root, `${PS}hasMonitoringMilestone`, mIri));
    triples.push(triple(mIri, RDF_TYPE, iri(`${PS}MonitoringMilestone`)));
    triples.push(triple(mIri, DCTERMS_ID, lit(mon.id)));
    addLocalized(triples, mIri, `${PS}phase`, mon.phase);
    addLocalized(triples, mIri, `${PS}parameters`, mon.parameters);
    addLocalized(triples, mIri, `${PS}interval`, mon.interval);
    addLocalized(triples, mIri, `${PS}actionThresholds`, mon.actionThresholds);
    if (citMap.has(mon.citationRef)) triples.push(triple(mIri, `${PS}hasCitation`, citMap.get(mon.citationRef)));
  }

  for (const pop of guideline.specialPopulations ?? []) {
    const popIri = iri(`${base}#pop/${encodeURIComponent(pop.id)}`);
    triples.push(triple(root, `${PS}hasSpecialPopulationGuidance`, popIri));
    triples.push(triple(popIri, RDF_TYPE, iri(`${PS}SpecialPopulationGuidance`)));
    triples.push(triple(popIri, DCTERMS_ID, lit(pop.id)));
    addLocalized(triples, popIri, `${PS}targetPopulation`, pop.population);
    addLocalized(triples, popIri, `${PS}recommendations`, pop.recommendations);
    addLocalized(triples, popIri, `${PS}cautionsAndExclusions`, pop.cautionsAndExclusions);
    if (citMap.has(pop.citationRef)) triples.push(triple(popIri, `${PS}hasCitation`, citMap.get(pop.citationRef)));
  }

  for (const item of guideline.nonPharmacologicAndCounseling ?? []) {
    const cIri = iri(`${base}#counsel/${encodeURIComponent(item.id)}`);
    triples.push(triple(root, `${PS}hasCounselingGuidance`, cIri));
    triples.push(triple(cIri, RDF_TYPE, iri(`${PS}CounselingGuidance`)));
    triples.push(triple(cIri, DCTERMS_ID, lit(item.id)));
    addLocalized(triples, cIri, RDFS_LABEL, item.topic);
    addLocalized(triples, cIri, `${PS}guidance`, item.guidance);
    if (item.expectedTimelineOrEffect) {
      addLocalized(triples, cIri, `${PS}expectedTimelineOrEffect`, item.expectedTimelineOrEffect);
    }
    if (citMap.has(item.citationRef)) triples.push(triple(cIri, `${PS}hasCitation`, citMap.get(item.citationRef)));
  }

  for (const res of guideline.publicPatientResources ?? []) {
    const rIri = iri(`${base}#resource/${encodeURIComponent(res.id)}`);
    triples.push(triple(root, `${PS}hasPublicPatientResource`, rIri));
    triples.push(triple(rIri, RDF_TYPE, iri(`${PS}PublicPatientResource`)));
    triples.push(triple(rIri, DCTERMS_ID, lit(res.id)));
    triples.push(triple(rIri, `${PS}authority`, lit(res.authority)));
    addLocalized(triples, rIri, DCTERMS_TITLE, res.title);
    triples.push(triple(rIri, `${PS}officialUrl`, iri(res.url)));
  }

  for (const refId of guideline.externalCatalogRefs ?? []) {
    const xIri = iri(`${base}#extref/${encodeURIComponent(refId)}`);
    triples.push(triple(root, `${PS}hasExternalCatalogLink`, xIri));
    triples.push(triple(xIri, RDF_TYPE, iri(`${PS}ExternalCatalogLink`)));
    triples.push(triple(xIri, DCTERMS_ID, lit(refId)));
    const cat = catalogMap.get(refId);
    if (cat) {
      triples.push(triple(xIri, DCTERMS_TITLE, lit(cat.title)));
      triples.push(triple(xIri, `${PS}authority`, lit(cat.authority)));
      if (cat.url) triples.push(triple(xIri, `${PS}officialUrl`, iri(cat.url)));
      if (cat.accessType) triples.push(triple(xIri, `${PS}accessType`, lit(cat.accessType)));
    }
  }

  return triples;
}

const BILLING_OFFICIAL_CITATIONS = [
  {
    id: 'legisquebec-p10',
    authority: 'LégisQuébec',
    title: 'Loi sur la pharmacie (RLRQ, c. P-10 — PL 67 / Décret 1340-2026)',
    url: 'https://www.legisquebec.gouv.qc.ca/fr/document/lc/P-10',
    publishedDate: '2026-12-09',
  },
  {
    id: 'ramq-manuel',
    authority: 'RAMQ',
    title: 'Manuel des pharmaciens — Entente MSSS–pharmaciens 2025–2030',
    url: 'https://www.ramq.gouv.qc.ca/fr/professionnels/pharmaciens',
    publishedDate: '2026-12-09',
  },
  {
    id: 'ramq-liste-6241',
    authority: 'RAMQ',
    title: 'Liste des médicaments — Article 6.2.4.1 (exclusions)',
    url: 'https://www.ramq.gouv.qc.ca/fr/professionnels/pharmaciens/medicaments/liste-medicaments',
    publishedDate: '2026-10-22',
  },
  {
    id: 'opq-normes',
    authority: 'OPQ',
    title: 'Ordre des pharmaciens du Québec — Normes et guides d’exercice',
    url: 'https://www.opq.org/',
    publishedDate: '2026-12-09',
  },
];

const TREE_BI_METADATA = {
  'regle-30': {
    title: {
      fr: 'Prescrire pour une condition courante — Outil d’aide à la facturation (Règle 30)',
      en: 'Prescribing for a Minor Condition — Billing Decision Aid (Rule 30)',
    },
    description: {
      fr: 'Arbre décisionnel PL 67 / RAMQ pour évaluer l’admissibilité de la Règle 30 (collecte suffisante, exclusions art. 6.2.4.1, annexe I vs 17 exceptions nommées, tarif à 0 $ si non admissible).',
      en: 'Bill 67 / RAMQ decision tree to assess Rule 30 billing eligibility (appropriate professional, Liste art. 6.2.4.1 exclusions, Schedule I vs 17 named OTC exceptions, $0 insured tariff if ineligible).',
    },
    domains: ['conditions-courantes', 'facturation-pl67'],
    keywords: [
      'condition courante', 'pharyngite', 'sinusite', 'impetigo', 'vaginite',
      'eczema', 'annexe i', '6.2.4.1', 'mvl', 'regle 30', 'facturation', 'pl67', 'remuneration',
    ],
    refLists: ['liste-6-2-4-1', 'regle-30-otc-exceptions'],
  },
  'regle-31': {
    title: {
      fr: 'Prescrire en prévention — Outil d’aide à la facturation (Règle 31)',
      en: 'Preventive Prescribing — Billing Decision Aid (Rule 31)',
    },
    description: {
      fr: 'Arbre décisionnel PL 67 / RAMQ pour évaluer la Règle 31 (exclusions art. 6.2.4.1 et mal des transports, annexe I dont COU/PrEP/statines vs 4 exceptions nommées, renvoi vaccination vers Règle 42).',
      en: 'Bill 67 / RAMQ decision tree to assess Rule 31 eligibility (art. 6.2.4.1 and motion sickness exclusions, Schedule I incl. EC/PrEP/statins vs 4 named exceptions, vaccination redirect to Rule 42).',
    },
    domains: ['prevention-pl67', 'facturation-pl67'],
    keywords: [
      'prevention', 'prophylaxie', 'contraception orale d urgence', 'cou',
      'levonorgestrel', 'prep', 'cessation tabagique', 'voyageur', 'paludisme',
      'mal des transports', 'vaccination', 'regle 42', 'regle 31', 'pl67', 'facturation',
    ],
    refLists: ['liste-6-2-4-1', 'regle-31-otc-exceptions'],
  },
  'chronique-38-32-10': {
    title: {
      fr: 'Du patient à l’entente — Règles 38, 32 et 10 (maladies chroniques et concomitance)',
      en: 'Chronic Conditions Pathway — RAMQ Rules 38, 32 and 10 (Concurrency)',
    },
    description: {
      fr: 'Arbre parallèle PL 67 / RAMQ : Voie B prise en charge Règle 32 (11 champs dont TAG, dépression majeure, IC sans clinique spécialisée, max 2/an) et Voie A Règle 38 / Règle 10 / Référence avec règles de concomitance.',
      en: 'Parallel Bill 67 / RAMQ chronic pathway: Track B Rule 32 chronic care (11 fields incl. GAD, MDD, HF without specialized HF clinic, max 2/yr) and Track A Rule 38 / Rule 10 / Referral with concurrency rules.',
    },
    domains: ['maladies-chroniques', 'facturation-pl67'],
    keywords: [
      'maladie chronique', 'hypertension', 'diabete', 'dyslipidemie', 'asthme',
      'mpoc', 'hypothyroidie', 'migraine', 'douleur chronique', 'anxiete generalisee',
      'depression majeure', 'insuffisance cardiaque', 'prise en charge', 'pec',
      'concomitance', 'regle 32', 'regle 38', 'regle 10', 'opinion pharmaceutique', 'pl67', 'facturation',
    ],
    refLists: ['liste-6-2-4-1', 'regle-32-chronic-fields'],
  },
  'regle-38-cessation': {
    title: {
      fr: 'Règle 38 – Volet cessation (Arbre décisionnel)',
      en: 'Rule 38 – Therapy Cessation Decision Tree',
    },
    description: {
      fr: 'Arbre décisionnel PL 67 / RAMQ pour la cessation sous la Règle 38 (initiative du pharmacien, exceptions 7 j antibiotique test négatif et 90 j substance désignée, justification clinique, non-cumul après acte R30/R31/R37/R38).',
      en: 'Bill 67 / RAMQ cessation decision tree under Rule 38 (pharmacist initiative, 7d antibiotic negative-test and 90d controlled substance exceptions, clinical justification, non-cumulation after R30/R31/R37/R38 acts).',
    },
    domains: ['cessation-therapie', 'facturation-pl67'],
    keywords: [
      'cessation', 'arret de traitement', 'tenue de dossier', 'antibiotique 7 jours',
      'substance designee 90 jours', 'sitagliptine', 'semaglutide', 'regle 38', 'pl67', 'facturation',
    ],
    refLists: [],
  },
};

const BILLING_DISCLAIMER = {
  fr: 'Aide documentaire PL 67 / RAMQ uniquement : ne constitue ni une validation clinique automatisée ni une adjudication RAMQ. Vérification par le pharmacien requise selon les textes officiels; urgences 911 / Info-Santé 811.',
  en: 'Bill 67 / RAMQ documentation support only: neither automated clinical validation nor RAMQ billing adjudication. Pharmacist verification against official texts required; emergencies 911 / Info-Santé 811.',
};

const BILLING_CLEAN_ROOM_BASIS =
  'Synthesized clean-room from Bill 67 (Loi sur la pharmacie, Décret 1340-2026), Entente MSSS-pharmaciens 2025-2030, Liste des médicaments art. 6.2.4.1, and RAMQ Manuel des pharmaciens.';

function emitCommonBillingMetadata(triples, root, {
  base,
  identifier,
  title,
  description,
  category,
  digest,
}) {
  triples.push(triple(root, DCTERMS_ID, lit(identifier)));
  addLocalized(triples, root, RDFS_LABEL, title);
  addLocalized(triples, root, DCTERMS_TITLE, title);
  addLocalized(triples, root, DCTERMS_DESC, description);
  triples.push(triple(root, DCTERMS_DATE, lit('2026-12-09')));
  triples.push(triple(root, `${PS}schemaVersion`, lit('2.0.0')));
  triples.push(triple(root, `${PS}framework`, lit('PL67')));
  triples.push(triple(root, `${PS}category`, lit(category)));
  triples.push(triple(root, `${PS}decisionTreeSha256`, lit(digest)));
  triples.push(triple(root, `${PS}verificationStatus`, lit('community-proposed')));
  triples.push(triple(root, `${PS}humanVerification`, lit('unverified')));
  triples.push(triple(root, `${PS}curationLabel`, lit('automatically curated; not human verified')));
  triples.push(triple(root, `${PS}cleanRoomBasis`, lit(BILLING_CLEAN_ROOM_BASIS)));
  triples.push(triple(root, `${PS}lastReviewedAt`, lit('2026-12-09')));
  triples.push(triple(root, `${PS}emergencyNumber`, lit('911')));
  triples.push(triple(root, `${PS}infoSanteNumber`, lit('811')));
  addLocalized(triples, root, `${PS}disclaimer`, BILLING_DISCLAIMER);

  for (const cit of BILLING_OFFICIAL_CITATIONS) {
    const cIri = citationIri(base, cit.id, 0);
    triples.push(triple(root, `${PS}hasCitation`, cIri));
    triples.push(triple(cIri, RDF_TYPE, iri(`${PS}PrimaryCitation`)));
    triples.push(triple(cIri, `${PS}authority`, lit(cit.authority)));
    triples.push(triple(cIri, DCTERMS_TITLE, lit(cit.title)));
    triples.push(triple(cIri, `${PS}sourceDocument`, iri(cit.url)));
    triples.push(triple(cIri, PROV_PRIMARY, iri(cit.url)));
    triples.push(triple(cIri, `${PS}publishedDate`, lit(cit.publishedDate)));
  }
}

/**
 * Compile one structured Bill 67 / RAMQ decision tree into deterministic N-Triples lines.
 */
export function compileDecisionTreeToTriples(tree) {
  if (!tree?.id || !Array.isArray(tree.nodes)) {
    throw new Error(`Invalid decision tree: ${String(tree?.id || 'unknown')}`);
  }
  const meta = TREE_BI_METADATA[tree.id];
  const base = `https://pharmasoins.ca/ka/decision-tree/${encodeURIComponent(tree.id)}`;
  const root = iri(base);
  const title = meta?.title || { fr: tree.title, en: tree.title };
  const description = meta?.description || { fr: tree.title, en: tree.title };
  const digest = sha256(JSON.stringify({ tree, meta }));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}BillingDecisionTree`)));
  emitCommonBillingMetadata(triples, root, {
    base,
    identifier: tree.id,
    title,
    description,
    category: 'billing-decision-tree',
    digest,
  });

  if (tree.coverageRegime) triples.push(triple(root, `${PS}coverageRegime`, lit(tree.coverageRegime)));
  if (tree.entryNodeId) triples.push(triple(root, `${PS}entryNodeId`, lit(tree.entryNodeId)));
  for (const rule of tree.rules ?? []) {
    triples.push(triple(root, `${PS}ramqRule`, lit(rule)));
  }
  for (const domain of meta?.domains ?? []) {
    triples.push(triple(root, `${PS}clinicalDomain`, lit(domain)));
  }
  for (const kw of meta?.keywords ?? []) {
    triples.push(triple(root, `${PS}keyword`, lit(kw)));
  }

  tree.nodes.forEach((node, idx) => {
    const nIri = iri(`${base}#node/${encodeURIComponent(node.id)}`);
    triples.push(triple(root, `${PS}hasDecisionNode`, nIri));
    triples.push(triple(nIri, RDF_TYPE, iri(`${PS}DecisionTreeNode`)));
    triples.push(triple(nIri, DCTERMS_ID, lit(node.id)));
    triples.push(triple(nIri, `${PS}priority`, typedLit(idx + 1, XSD_INTEGER)));
    if (node.factKey) triples.push(triple(nIri, `${PS}factKey`, lit(node.factKey)));
    if (node.question) triples.push(triple(nIri, RDFS_LABEL, lit(node.question, 'fr')));
    if (node.yesNext) triples.push(triple(nIri, `${PS}yesNext`, lit(node.yesNext)));
    if (node.noNext) triples.push(triple(nIri, `${PS}noNext`, lit(node.noNext)));
    if (node.trackA) triples.push(triple(nIri, `${PS}trackA`, lit(node.trackA)));
    if (node.trackB) triples.push(triple(nIri, `${PS}trackB`, lit(node.trackB)));
  });

  for (const [outcomeId, outcome] of Object.entries(tree.outcomes ?? {})) {
    const oIri = iri(`${base}#outcome/${encodeURIComponent(outcomeId)}`);
    triples.push(triple(root, `${PS}hasOutcome`, oIri));
    triples.push(triple(oIri, RDF_TYPE, iri(`${PS}DecisionTreeOutcome`)));
    triples.push(triple(oIri, DCTERMS_ID, lit(outcomeId)));
    if (outcome?.status) triples.push(triple(oIri, `${PS}outcomeStatus`, lit(outcome.status)));
    if (outcome?.label) triples.push(triple(oIri, RDFS_LABEL, lit(outcome.label, 'fr')));
  }

  (tree.compactSteps ?? []).forEach((step, idx) => {
    const sIri = iri(`${base}#step/${idx + 1}`);
    triples.push(triple(root, `${PS}hasCompactStep`, sIri));
    triples.push(triple(sIri, RDF_TYPE, iri(`${PS}DecisionTreeStep`)));
    triples.push(triple(sIri, `${PS}priority`, typedLit(idx + 1, XSD_INTEGER)));
    triples.push(triple(sIri, RDFS_LABEL, lit(step, 'fr')));
  });

  (tree.particularities ?? []).forEach((note, idx) => {
    const pIri = iri(`${base}#note/${idx + 1}`);
    triples.push(triple(root, `${PS}hasParticularity`, pIri));
    triples.push(triple(pIri, RDF_TYPE, iri(`${PS}BillingNote`)));
    triples.push(triple(pIri, RDFS_LABEL, lit(note, 'fr')));
  });

  (tree.nonCumulation ?? []).forEach((ruleText, idx) => {
    const cIri = iri(`${base}#noncumul/${idx + 1}`);
    triples.push(triple(root, `${PS}hasNonCumulationRule`, cIri));
    triples.push(triple(cIri, RDF_TYPE, iri(`${PS}NonCumulationRule`)));
    triples.push(triple(cIri, RDFS_LABEL, lit(ruleText, 'fr')));
  });

  for (const listId of meta?.refLists ?? []) {
    const refIri = iri(`https://pharmasoins.ca/ka/decision-tree/pl67-reference-lists#list/${encodeURIComponent(listId)}`);
    triples.push(triple(root, `${PS}referencesList`, refIri));
  }

  return triples;
}

/**
 * Compile Bill 67 shared reference lists, scope criteria, coverage regimes, and billing principles.
 */
export function compileBillingReferenceListsToTriples() {
  const id = 'pl67-reference-lists';
  const base = `https://pharmasoins.ca/ka/decision-tree/${id}`;
  const root = iri(base);
  const title = {
    fr: 'Listes de référence PL 67 / RAMQ — Exclusions 6.2.4.1, exceptions MVL, champs Règle 32 et régimes',
    en: 'Bill 67 / RAMQ Reference Lists — Art. 6.2.4.1 Exclusions, OTC Exceptions, Rule 32 Fields and Coverage Regimes',
  };
  const description = {
    fr: 'Catalogue structuré PL 67 / Entente MSSS–pharmaciens : 11 exclusions art. 6.2.4.1, 17 exceptions Règle 30, 4 exceptions Règle 31, 11 champs chroniques Règle 32, régimes et principes transversaux.',
    en: 'Structured Bill 67 / Entente MSSS–pharmaciens catalog: 11 art. 6.2.4.1 exclusions, 17 Rule 30 exceptions, 4 Rule 31 exceptions, 11 Rule 32 chronic fields, coverage regimes and cross-cutting principles.',
  };
  const payload = {
    LISTE_6_2_4_1_EXCLUSIONS,
    REGLE_30_NAMED_OTC_EXCEPTIONS,
    REGLE_31_NAMED_OTC_EXCEPTIONS,
    REGLE_32_TARGETED_CHRONIC_FIELDS,
    PL67_SCOPE_CRITERIA,
    COVERAGE_REGIMES,
    PL67_BILLING_PRINCIPLES,
  };
  const digest = sha256(JSON.stringify(payload));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}BillingReferenceCatalog`)));
  emitCommonBillingMetadata(triples, root, {
    base,
    identifier: id,
    title,
    description,
    category: 'billing-reference-catalog',
    digest,
  });

  const lists = [
    {
      listId: 'liste-6-2-4-1',
      label: 'Exclusions de l’article 6.2.4.1 de la Liste des médicaments (11 catégories)',
      items: LISTE_6_2_4_1_EXCLUSIONS,
    },
    {
      listId: 'regle-30-otc-exceptions',
      label: 'Exceptions nommées à la Règle 30 — Annexe II, III ou hors annexe (17 conditions)',
      items: REGLE_30_NAMED_OTC_EXCEPTIONS,
    },
    {
      listId: 'regle-31-otc-exceptions',
      label: 'Exceptions nommées à la Règle 31 — Prévention annexe II, III ou hors annexe (4 conditions)',
      items: REGLE_31_NAMED_OTC_EXCEPTIONS,
    },
    {
      listId: 'regle-32-chronic-fields',
      label: 'Champs thérapeutiques ciblés par la Règle 32 — Prise en charge (11 champs dont 3 nouveaux PL 67)',
      items: REGLE_32_TARGETED_CHRONIC_FIELDS,
    },
  ];

  for (const group of lists) {
    const lIri = iri(`${base}#list/${encodeURIComponent(group.listId)}`);
    triples.push(triple(root, `${PS}hasReferenceList`, lIri));
    triples.push(triple(lIri, RDF_TYPE, iri(`${PS}BillingReferenceList`)));
    triples.push(triple(lIri, DCTERMS_ID, lit(group.listId)));
    triples.push(triple(lIri, RDFS_LABEL, lit(group.label, 'fr')));

    for (const item of group.items) {
      const iIri = iri(`${base}#list/${encodeURIComponent(group.listId)}/${encodeURIComponent(item.id)}`);
      triples.push(triple(lIri, `${PS}hasReferenceItem`, iIri));
      triples.push(triple(iIri, RDF_TYPE, iri(`${PS}BillingReferenceItem`)));
      triples.push(triple(iIri, DCTERMS_ID, lit(item.id)));
      triples.push(triple(iIri, RDFS_LABEL, lit(item.label, 'fr')));
      if (item.article) triples.push(triple(iIri, `${PS}article`, lit(item.article)));
      if (item.limitNote) triples.push(triple(iIri, `${PS}limitNote`, lit(item.limitNote, 'fr')));
      if (item.isNewPl67 !== undefined) triples.push(triple(iIri, `${PS}isNewPl67`, typedLit(item.isNewPl67, XSD_BOOLEAN)));
      if (item.exclusionCondition) triples.push(triple(iIri, `${PS}exclusionCondition`, lit(item.exclusionCondition, 'fr')));
      for (const kw of item.keywords ?? []) {
        triples.push(triple(iIri, `${PS}keyword`, lit(kw)));
      }
    }
  }

  for (const [scopeId, entry] of Object.entries(PL67_SCOPE_CRITERIA)) {
    const sIri = iri(`${base}#scope/${encodeURIComponent(scopeId)}`);
    triples.push(triple(root, `${PS}hasScopeCriterion`, sIri));
    triples.push(triple(sIri, RDF_TYPE, iri(`${PS}ScopeCriterion`)));
    triples.push(triple(sIri, DCTERMS_ID, lit(scopeId)));
    triples.push(triple(sIri, RDFS_LABEL, lit(entry.legalBasis, 'fr')));
    for (const crit of entry.criteria ?? []) {
      triples.push(triple(sIri, `${PS}criterionText`, lit(crit, 'fr')));
    }
  }

  for (const regime of Object.values(COVERAGE_REGIMES)) {
    const rIri = iri(`${base}#regime/${encodeURIComponent(regime.id)}`);
    triples.push(triple(root, `${PS}hasCoverageRegime`, rIri));
    triples.push(triple(rIri, RDF_TYPE, iri(`${PS}CoverageRegime`)));
    triples.push(triple(rIri, DCTERMS_ID, lit(regime.id)));
    triples.push(triple(rIri, RDFS_LABEL, lit(regime.label, 'fr')));
    for (const rule of regime.rules ?? []) {
      triples.push(triple(rIri, `${PS}ramqRule`, lit(rule)));
    }
  }

  for (const [principleId, text] of Object.entries(PL67_BILLING_PRINCIPLES)) {
    const bIri = iri(`${base}#principle/${encodeURIComponent(principleId)}`);
    triples.push(triple(root, `${PS}hasBillingPrinciple`, bIri));
    triples.push(triple(bIri, RDF_TYPE, iri(`${PS}BillingPrinciple`)));
    triples.push(triple(bIri, DCTERMS_ID, lit(principleId)));
    triples.push(triple(bIri, RDFS_LABEL, lit(text, 'fr')));
  }

  return triples;
}

/**
 * Compile the public Boîte à outils references catalog into clean metadata-only N-Triples.
 */
export function compileCatalogToTriples(catalog) {
  const triples = [];
  const list = Array.isArray(catalog?.references) ? catalog.references : [];
  for (const ref of list) {
    if (!ref?.id || !ref?.url) continue;
    const subj = iri(`https://pharmasoins.ca/ka/catalog/${encodeURIComponent(ref.id)}`);
    triples.push(triple(subj, RDF_TYPE, iri(`${PS}ReferenceCatalogEntry`)));
    triples.push(triple(subj, DCTERMS_ID, lit(ref.id)));
    triples.push(triple(subj, DCTERMS_TITLE, lit(ref.title)));
    triples.push(triple(subj, RDFS_LABEL, lit(ref.title)));
    triples.push(triple(subj, `${PS}authority`, lit(ref.authority)));
    triples.push(triple(subj, `${PS}officialUrl`, iri(ref.url)));
    if (ref.category) triples.push(triple(subj, `${PS}category`, lit(ref.category)));
    if (ref.accessType) triples.push(triple(subj, `${PS}accessType`, lit(ref.accessType)));
    if (ref.isPdf !== undefined) triples.push(triple(subj, `${PS}isPdf`, typedLit(Boolean(ref.isPdf), XSD_BOOLEAN)));
    if (ref.summary?.fr || ref.summary?.en) addLocalized(triples, subj, DCTERMS_DESC, ref.summary);
    for (const kw of ref.keywords ?? []) {
      if (typeof kw === 'string' && kw.trim()) triples.push(triple(subj, `${PS}keyword`, lit(kw.trim())));
    }
    triples.push(triple(subj, `${PS}curationLabel`, lit('automatically curated; not human verified')));
  }
  return triples;
}

/**
 * Compile Santé Canada DPD ProductMetadata records (OGL-Canada v2.0) into N-Triples.
 */
export function compileDpdProductsToTriples(records, { attribution, licenceUrl } = {}) {
  const triples = [];
  const oglAttr = attribution || 'Contains information licensed under the Open Government Licence – Canada (Version 2.0), Health Canada Drug Product Database (DPD).';
  const oglUrl = licenceUrl || 'https://open.canada.ca/en/open-government-licence-canada';

  for (const rec of records ?? []) {
    if (!rec?.drugCode || !rec?.din) continue;
    const subj = iri(`https://pharmasoins.ca/ka/dpd/${encodeURIComponent(String(rec.drugCode))}`);
    triples.push(triple(subj, RDF_TYPE, iri(`${PS}ProductMetadata`)));
    triples.push(triple(subj, `${PS}drugCode`, lit(String(rec.drugCode))));
    triples.push(triple(subj, `${PS}din`, lit(String(rec.din))));
    if (rec.brandName) {
      triples.push(triple(subj, `${PS}brandName`, lit(rec.brandName)));
      triples.push(triple(subj, RDFS_LABEL, lit(`${rec.brandName} (DIN ${rec.din})`)));
    }
    if (rec.activeIngredients) triples.push(triple(subj, `${PS}activeIngredients`, lit(rec.activeIngredients)));
    if (rec.dosageForm) triples.push(triple(subj, `${PS}dosageForm`, lit(rec.dosageForm)));
    if (rec.route) triples.push(triple(subj, `${PS}route`, lit(rec.route)));
    if (rec.companyName) triples.push(triple(subj, `${PS}companyName`, lit(rec.companyName)));
    if (rec.productStatus) triples.push(triple(subj, `${PS}productStatus`, lit(rec.productStatus)));
    if (rec.sourceUrl) {
      triples.push(triple(subj, `${PS}sourceDocument`, iri(rec.sourceUrl)));
      triples.push(triple(subj, PROV_PRIMARY, iri(rec.sourceUrl)));
    }
    for (const inn of rec.matchedInns ?? []) {
      triples.push(triple(subj, `${PS}matchesMedicationInn`, lit(inn)));
    }
    triples.push(triple(subj, `${PS}licenceName`, lit('Open Government Licence – Canada v2.0')));
    triples.push(triple(subj, `${PS}licenceUrl`, iri(oglUrl)));
    triples.push(triple(subj, `${PS}attribution`, lit(oglAttr)));
    triples.push(triple(subj, `${PS}curationLabel`, lit('automatically curated; not human verified')));
  }
  return triples;
}

/**
 * Compile all non-template protocol files (plus optional catalog/DPD) to `.nt` files.
 */
/**
 * Compile one validated clean-room fee schedule into deterministic N-Triples lines.
 */
export function compileBillingScheduleToTriples(schedule) {
  const check = validateBillingSchedule(schedule);
  if (!check.ok) {
    throw new Error(`Billing schedule "${schedule?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const base = `https://pharmasoins.ca/ka/billing/${encodeURIComponent(schedule.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(schedule));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}BillingSchedule`)));
  triples.push(triple(root, DCTERMS_ID, lit(schedule.id)));
  addLocalized(triples, root, RDFS_LABEL, schedule.title);
  addLocalized(triples, root, DCTERMS_TITLE, schedule.title);
  addLocalized(triples, root, DCTERMS_DESC, schedule.description);
  addLocalized(triples, root, `${PS}disclaimer`, schedule.disclaimer);
  triples.push(triple(root, `${PS}jurisdiction`, lit(schedule.jurisdiction)));
  triples.push(triple(root, `${PS}periodFrom`, lit(schedule.period.from)));
  triples.push(triple(root, `${PS}periodTo`, lit(schedule.period.to)));
  if (schedule.agreementPeriod) {
    triples.push(triple(root, `${PS}agreementPeriodFrom`, lit(schedule.agreementPeriod.from)));
    triples.push(triple(root, `${PS}agreementPeriodTo`, lit(schedule.agreementPeriod.to)));
  }
  if (schedule.retroactivePayment) {
    triples.push(triple(root, `${PS}retroactiveFrom`, lit(schedule.retroactivePayment.from)));
    triples.push(triple(root, `${PS}retroactiveTo`, lit(schedule.retroactivePayment.to)));
    if (schedule.retroactivePayment.note) addLocalized(triples, root, `${PS}retroactiveNote`, schedule.retroactivePayment.note);
  }
  (schedule.indexation ?? []).forEach((row, idx) => {
    const iIri = iri(`${base}#indexation/${idx}`);
    triples.push(triple(root, `${PS}hasIndexation`, iIri));
    triples.push(triple(iIri, RDF_TYPE, iri(`${PS}Indexation`)));
    triples.push(triple(iIri, DCTERMS_DATE, lit(row.effectiveDate)));
    triples.push(triple(iIri, `${PS}pilulierPct`, typedLit(row.pilulierPct, XSD_DECIMAL)));
    triples.push(triple(iIri, `${PS}clinicalPct`, typedLit(row.clinicalPct, XSD_DECIMAL)));
    triples.push(triple(iIri, `${PS}otherPct`, typedLit(row.otherPct, XSD_DECIMAL)));
  });
  (schedule.indexationExclusions ?? []).forEach((item, idx) => {
    const eIri = iri(`${base}#indexationExclusion/${idx}`);
    triples.push(triple(root, `${PS}indexationExclusion`, eIri));
    addLocalized(triples, eIri, RDFS_LABEL, item);
  });
  triples.push(triple(root, `${PS}verificationStatus`, lit(schedule.verificationStatus)));
  triples.push(triple(root, `${PS}curationLabel`, lit(schedule.provenance.curationMode)));
  triples.push(triple(root, `${PS}humanVerification`, lit(schedule.provenance.humanVerification)));
  triples.push(triple(root, `${PS}cleanRoomBasis`, lit(schedule.provenance.cleanRoomBasis)));
  triples.push(triple(root, `${PS}lastReviewedAt`, lit(schedule.provenance.lastReviewedAt)));
  triples.push(triple(root, `${PS}reconstructedFromPrimarySources`, typedLit(schedule.provenance.reconstructedFromPrimarySources === true, XSD_BOOLEAN)));
  triples.push(triple(root, `${PS}billingScheduleSha256`, lit(digest)));

  const citMap = new Map();
  (schedule.citations ?? []).forEach((c, idx) => {
    const cIri = citationIri(base, c.id, idx);
    if (c.id) citMap.set(c.id, cIri);
    triples.push(triple(root, `${PS}hasCitation`, cIri));
    triples.push(triple(cIri, RDF_TYPE, iri(`${PS}PrimaryCitation`)));
    triples.push(triple(cIri, `${PS}authority`, lit(c.authority)));
    triples.push(triple(cIri, DCTERMS_TITLE, lit(c.title)));
    triples.push(triple(cIri, `${PS}sourceDocument`, iri(c.url)));
    triples.push(triple(cIri, PROV_PRIMARY, iri(c.url)));
    triples.push(triple(cIri, `${PS}publishedDate`, lit(c.publishedDate)));
  });

  const instMap = new Map();
  for (const inst of schedule.legalInstruments ?? []) {
    const iIri = iri(`${base}#instrument/${encodeURIComponent(inst.id)}`);
    if (inst.id) instMap.set(inst.id, iIri);
    triples.push(triple(root, `${PS}hasLegalInstrument`, iIri));
    triples.push(triple(iIri, RDF_TYPE, iri(`${PS}LegalInstrument`)));
    triples.push(triple(iIri, DCTERMS_ID, lit(inst.id)));
    addLocalized(triples, iIri, RDFS_LABEL, inst.label);
    addLocalized(triples, iIri, DCTERMS_DESC, inst.description);
    if (citMap.has(inst.citationRef)) triples.push(triple(iIri, `${PS}hasCitation`, citMap.get(inst.citationRef)));
  }

  const addLocalizedList = (subjectIri, predicate, items, slug) => {
    (items ?? []).forEach((item, idx) => {
      const nodeIri = iri(`${base}#act/${encodeURIComponent(slug)}/${predicate.split('/').pop()}/${idx}`);
      triples.push(triple(subjectIri, `${PS}${predicate}`, nodeIri));
      addLocalized(triples, nodeIri, RDFS_LABEL, item);
    });
  };

  const actIriById = new Map();

  for (const act of schedule.acts ?? []) {
    const aIri = iri(`${base}#act/${encodeURIComponent(act.id)}`);
    actIriById.set(act.id, aIri);
    triples.push(triple(root, `${PS}hasBillingAct`, aIri));
    triples.push(triple(aIri, RDF_TYPE, iri(`${PS}BillingAct`)));
    triples.push(triple(aIri, DCTERMS_ID, lit(act.id)));
    addLocalized(triples, aIri, RDFS_LABEL, act.title);
    addLocalized(triples, aIri, DCTERMS_TITLE, act.title);
    addLocalized(triples, aIri, DCTERMS_DESC, act.description);
    triples.push(triple(aIri, `${PS}actCategory`, lit(act.category)));
    triples.push(triple(aIri, `${PS}feeAmountCad`, typedLit(act.fee.amountCad, XSD_DECIMAL)));
    triples.push(triple(aIri, `${PS}feeUnit`, lit(act.fee.unit)));
    if (act.fee.label) addLocalized(triples, aIri, `${PS}feeLabel`, act.fee.label);
    triples.push(triple(aIri, `${PS}claimability`, lit(act.claimability)));
    if (act.legalInstrument !== 'none' && instMap.has(act.legalInstrument)) {
      triples.push(triple(aIri, `${PS}legalInstrument`, instMap.get(act.legalInstrument)));
    }
    (act.serviceCodes ?? []).forEach((sc, scIdx) => {
      const scIri = iri(`${base}#act/${encodeURIComponent(act.id)}/serviceCode/${scIdx}`);
      triples.push(triple(aIri, `${PS}hasServiceCode`, scIri));
      triples.push(triple(scIri, RDF_TYPE, iri(`${PS}ServiceCode`)));
      triples.push(triple(scIri, DCTERMS_ID, lit(sc.code)));
      addLocalized(triples, scIri, RDFS_LABEL, sc.label);
      (sc.serviceTypes ?? []).forEach((st, stIdx) => {
        const stIri = iri(`${base}#act/${encodeURIComponent(act.id)}/serviceCode/${scIdx}/serviceType/${stIdx}`);
        triples.push(triple(scIri, `${PS}hasServiceType`, stIri));
        triples.push(triple(stIri, RDF_TYPE, iri(`${PS}ServiceType`)));
        triples.push(triple(stIri, DCTERMS_ID, lit(st.code)));
        addLocalized(triples, stIri, RDFS_LABEL, st.label);
      });
      (sc.interventionCodes ?? []).forEach((ic, icIdx) => {
        const icIri = iri(`${base}#act/${encodeURIComponent(act.id)}/serviceCode/${scIdx}/interventionCode/${icIdx}`);
        triples.push(triple(scIri, `${PS}hasInterventionCode`, icIri));
        triples.push(triple(icIri, RDF_TYPE, iri(`${PS}InterventionCode`)));
        triples.push(triple(icIri, DCTERMS_ID, lit(ic.code)));
        addLocalized(triples, icIri, RDFS_LABEL, ic.label);
      });
    });
    addLocalizedList(aIri, 'billableWhen', act.billableWhen, act.id);
    addLocalizedList(aIri, 'notBillableWhen', act.notBillableWhen, act.id);
    addLocalizedList(aIri, 'limit', act.limits, act.id);
    addLocalizedList(aIri, 'note', act.notes, act.id);
    for (const code of act.relatedRuleCodes ?? []) {
      triples.push(triple(aIri, `${PS}relatesToRule`, lit(code)));
    }
    for (const ref of act.citationRefs ?? []) {
      if (citMap.has(ref)) triples.push(triple(aIri, `${PS}hasCitation`, citMap.get(ref)));
    }
  }

  for (const item of schedule.billingItems ?? []) {
    const iIri = iri(`${base}#item/${encodeURIComponent(item.pseudoDin)}`);
    triples.push(triple(root, `${PS}hasBillingItem`, iIri));
    triples.push(triple(iIri, RDF_TYPE, iri(`${PS}BillingItem`)));
    triples.push(triple(iIri, DCTERMS_ID, lit(item.pseudoDin)));
    triples.push(triple(iIri, `${PS}pseudoDin`, lit(item.pseudoDin)));
    addLocalized(triples, iIri, RDFS_LABEL, item.label);
    addLocalized(triples, iIri, DCTERMS_TITLE, item.label);
    if (item.rule) triples.push(triple(iIri, `${PS}rule`, lit(item.rule)));
    if (item.serviceCode) triples.push(triple(iIri, `${PS}serviceCode`, lit(item.serviceCode)));
    if (item.serviceType) triples.push(triple(iIri, `${PS}serviceType`, lit(item.serviceType)));
    triples.push(triple(iIri, `${PS}feeAmountCad`, typedLit(item.amountCad, XSD_DECIMAL)));
    triples.push(triple(iIri, `${PS}coverage`, lit(item.coverage)));
    if (item.relatedActId && actIriById.has(item.relatedActId)) {
      triples.push(triple(iIri, `${PS}relatesToAct`, actIriById.get(item.relatedActId)));
    }
  }

  for (const prog of schedule.coveragePrograms ?? []) {
    const pIri = iri(`${base}#program/${encodeURIComponent(prog.id)}`);
    triples.push(triple(root, `${PS}hasCoverageProgram`, pIri));
    triples.push(triple(pIri, RDF_TYPE, iri(`${PS}CoverageProgram`)));
    triples.push(triple(pIri, DCTERMS_ID, lit(prog.id)));
    addLocalized(triples, pIri, RDFS_LABEL, prog.title);
    addLocalized(triples, pIri, DCTERMS_TITLE, prog.title);
    addLocalized(triples, pIri, `${PS}eligibility`, prog.eligibility);
    addLocalized(triples, pIri, `${PS}covers`, prog.covers);
    for (const ref of prog.citationRefs ?? []) {
      if (citMap.has(ref)) triples.push(triple(pIri, `${PS}hasCitation`, citMap.get(ref)));
    }
  }

  return triples;
}

/**
 * Compile one validated professional-activities document into deterministic N-Triples lines.
 */
export function compileActivitiesToTriples(doc, { billingScheduleId = 'quebec-pharmacy-fee-schedule' } = {}) {
  const check = validateProfessionalActivities(doc);
  if (!check.ok) {
    throw new Error(`Professional activities "${doc?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const base = `https://pharmasoins.ca/ka/activities/${encodeURIComponent(doc.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(doc));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}ProfessionalActivities`)));
  triples.push(triple(root, DCTERMS_ID, lit(doc.id)));
  addLocalized(triples, root, RDFS_LABEL, doc.title);
  addLocalized(triples, root, DCTERMS_TITLE, doc.title);
  addLocalized(triples, root, DCTERMS_DESC, doc.description);
  addLocalized(triples, root, `${PS}disclaimer`, doc.disclaimer);
  triples.push(triple(root, `${PS}jurisdiction`, lit(doc.jurisdiction)));
  triples.push(triple(root, DCTERMS_DATE, lit(doc.effectiveDate)));
  triples.push(triple(root, `${PS}verificationStatus`, lit(doc.verificationStatus)));
  triples.push(triple(root, `${PS}curationLabel`, lit(doc.provenance.curationMode)));
  triples.push(triple(root, `${PS}humanVerification`, lit(doc.provenance.humanVerification)));
  triples.push(triple(root, `${PS}cleanRoomBasis`, lit(doc.provenance.cleanRoomBasis)));
  triples.push(triple(root, `${PS}lastReviewedAt`, lit(doc.provenance.lastReviewedAt)));
  triples.push(triple(root, `${PS}reconstructedFromPrimarySources`, typedLit(doc.provenance.reconstructedFromPrimarySources === true, XSD_BOOLEAN)));
  triples.push(triple(root, `${PS}activitiesSha256`, lit(digest)));

  const citMap = new Map();
  (doc.citations ?? []).forEach((c, idx) => {
    const cIri = citationIri(base, c.id, idx);
    if (c.id) citMap.set(c.id, cIri);
    triples.push(triple(root, `${PS}hasCitation`, cIri));
    triples.push(triple(cIri, RDF_TYPE, iri(`${PS}PrimaryCitation`)));
    triples.push(triple(cIri, `${PS}authority`, lit(c.authority)));
    triples.push(triple(cIri, DCTERMS_TITLE, lit(c.title)));
    triples.push(triple(cIri, `${PS}sourceDocument`, iri(c.url)));
    triples.push(triple(cIri, PROV_PRIMARY, iri(c.url)));
    triples.push(triple(cIri, `${PS}publishedDate`, lit(c.publishedDate)));
  });

  const addLocalizedList = (subjectIri, predicate, items, slug) => {
    (items ?? []).forEach((item, idx) => {
      const nodeIri = iri(`${base}#activity/${encodeURIComponent(slug)}/${predicate}/${idx}`);
      triples.push(triple(subjectIri, `${PS}${predicate}`, nodeIri));
      addLocalized(triples, nodeIri, RDFS_LABEL, item);
    });
  };

  const activityIriById = new Map();

  for (const act of doc.activities ?? []) {
    const aIri = iri(`${base}#activity/${encodeURIComponent(act.id)}`);
    activityIriById.set(act.id, aIri);
    triples.push(triple(root, `${PS}hasProfessionalActivity`, aIri));
    triples.push(triple(aIri, RDF_TYPE, iri(`${PS}ProfessionalActivity`)));
    triples.push(triple(aIri, DCTERMS_ID, lit(act.id)));
    addLocalized(triples, aIri, RDFS_LABEL, act.title);
    addLocalized(triples, aIri, DCTERMS_TITLE, act.title);
    addLocalized(triples, aIri, DCTERMS_DESC, act.summary);
    addLocalized(triples, aIri, `${PS}legalBasis`, act.legalBasis);
    triples.push(triple(aIri, `${PS}activityCategory`, lit(act.category)));
    triples.push(triple(aIri, `${PS}activityStatus`, lit(act.status)));
    if (act.effectiveDate) triples.push(triple(aIri, DCTERMS_DATE, lit(act.effectiveDate)));
    addLocalizedList(aIri, 'condition', act.conditions, act.id);
    addLocalizedList(aIri, 'exclusion', act.exclusions, act.id);
    addLocalizedList(aIri, 'documentation', act.documentation, act.id);
    for (const protoId of act.relatedProtocolIds ?? []) {
      triples.push(triple(aIri, `${PS}relatesToProtocol`, iri(`https://pharmasoins.ca/ka/protocol/${encodeURIComponent(protoId)}`)));
    }
    for (const billingId of act.relatedBillingActIds ?? []) {
      triples.push(triple(aIri, `${PS}relatesToBillingAct`, iri(`https://pharmasoins.ca/ka/billing/${encodeURIComponent(billingScheduleId)}#act/${encodeURIComponent(billingId)}`)));
    }
    for (const code of act.relatedRuleCodes ?? []) {
      triples.push(triple(aIri, `${PS}relatesToRule`, lit(code)));
    }
    for (const ref of act.citationRefs ?? []) {
      if (citMap.has(ref)) triples.push(triple(aIri, `${PS}hasCitation`, citMap.get(ref)));
    }
  }

  for (const q of doc.practiceQuestions ?? []) {
    const qIri = iri(`${base}#question/${encodeURIComponent(q.id)}`);
    triples.push(triple(root, `${PS}hasPracticeQuestion`, qIri));
    triples.push(triple(qIri, RDF_TYPE, iri(`${PS}PracticeQuestion`)));
    triples.push(triple(qIri, DCTERMS_ID, lit(q.id)));
    addLocalized(triples, qIri, RDFS_LABEL, q.question);
    addLocalized(triples, qIri, DCTERMS_TITLE, q.question);
    addLocalized(triples, qIri, DCTERMS_DESC, q.answer);
    (q.keyPoints ?? []).forEach((point, idx) => {
      const kIri = iri(`${base}#question/${encodeURIComponent(q.id)}/keyPoint/${idx}`);
      triples.push(triple(qIri, `${PS}keyPoint`, kIri));
      addLocalized(triples, kIri, RDFS_LABEL, point);
    });
    for (const activityId of q.relatedActivityIds ?? []) {
      if (activityIriById.has(activityId)) {
        triples.push(triple(qIri, `${PS}relatesToActivity`, activityIriById.get(activityId)));
      }
    }
    for (const ref of q.citationRefs ?? []) {
      if (citMap.has(ref)) triples.push(triple(qIri, `${PS}hasCitation`, citMap.get(ref)));
    }
  }

  return triples;
}

/**
 * Compile one validated clean-room clinical evidence pack into deterministic N-Triples lines.
 */
export function compileClinicalEvidenceToTriples(pack, { billingScheduleId = 'quebec-pharmacy-fee-schedule' } = {}) {
  const check = validateClinicalEvidencePack(pack);
  if (!check.ok) {
    throw new Error(`Clinical evidence pack "${pack?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const base = `https://pharmasoins.ca/ka/evidence/${encodeURIComponent(pack.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(pack));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}ClinicalEvidencePack`)));
  triples.push(triple(root, DCTERMS_ID, lit(pack.id)));
  addLocalized(triples, root, RDFS_LABEL, pack.title);
  addLocalized(triples, root, DCTERMS_TITLE, pack.title);
  addLocalized(triples, root, DCTERMS_DESC, pack.description);
  addLocalized(triples, root, `${PS}disclaimer`, pack.disclaimer);
  triples.push(triple(root, `${PS}jurisdiction`, lit(pack.jurisdiction)));
  triples.push(triple(root, DCTERMS_DATE, lit(pack.effectiveDate)));
  triples.push(triple(root, `${PS}verificationStatus`, lit(pack.verificationStatus)));
  triples.push(triple(root, `${PS}curationLabel`, lit(pack.provenance.curationMode)));
  triples.push(triple(root, `${PS}humanVerification`, lit(pack.provenance.humanVerification)));
  triples.push(triple(root, `${PS}cleanRoomBasis`, lit(pack.provenance.cleanRoomBasis)));
  triples.push(triple(root, `${PS}lastReviewedAt`, lit(pack.provenance.lastReviewedAt)));
  triples.push(triple(root, `${PS}sourceAuthority`, lit(pack.provenance.sourceAuthority)));
  triples.push(triple(root, `${PS}evidenceSha256`, lit(digest)));

  for (const item of pack.items ?? []) {
    const iIri = iri(`${base}#item/${encodeURIComponent(item.id)}`);
    triples.push(triple(root, `${PS}hasEvidenceItem`, iIri));
    triples.push(triple(iIri, RDF_TYPE, iri(`${PS}ClinicalEvidenceItem`)));
    triples.push(triple(iIri, DCTERMS_ID, lit(item.id)));
    triples.push(triple(iIri, `${PS}sourceId`, lit(item.sourceId)));
    triples.push(triple(iIri, `${PS}sourceType`, lit(item.sourceType)));
    triples.push(triple(iIri, `${PS}clinicalScope`, lit(item.clinicalScope)));
    addLocalized(triples, iIri, RDFS_LABEL, item.title);
    addLocalized(triples, iIri, DCTERMS_TITLE, item.title);
    addLocalized(triples, iIri, DCTERMS_DESC, item.summary);
    (item.clinicalTakeaways ?? []).forEach((t, idx) => {
      const tIri = iri(`${base}#item/${encodeURIComponent(item.id)}/takeaway/${idx}`);
      triples.push(triple(iIri, `${PS}clinicalTakeaway`, tIri));
      addLocalized(triples, tIri, RDFS_LABEL, t);
    });
    for (const cond of item.conditions ?? []) {
      triples.push(triple(iIri, `${PS}conditionTag`, lit(cond)));
    }
    for (const med of item.medications ?? []) {
      triples.push(triple(iIri, `${PS}medicationInn`, lit(med)));
    }
    for (const protoId of item.relatedProtocolIds ?? []) {
      triples.push(triple(iIri, `${PS}relatedProtocolId`, lit(protoId)));
      triples.push(triple(iIri, `${PS}relatesToProtocol`, iri(`https://pharmasoins.ca/ka/protocol/${encodeURIComponent(protoId)}`)));
    }
    for (const billingId of item.relatedBillingActIds ?? []) {
      triples.push(triple(iIri, `${PS}relatedBillingActId`, lit(billingId)));
      triples.push(triple(iIri, `${PS}relatesToBillingAct`, iri(`https://pharmasoins.ca/ka/billing/${encodeURIComponent(billingScheduleId)}#act/${encodeURIComponent(billingId)}`)));
    }
    triples.push(triple(iIri, `${PS}publishedDate`, lit(item.publishedDate)));
    triples.push(triple(iIri, `${PS}retrievedAt`, lit(item.retrievedAt)));
    triples.push(triple(iIri, `${PS}ttlDays`, typedLit(item.ttlDays, XSD_INTEGER)));
    triples.push(triple(iIri, `${PS}licence`, lit(item.licence)));
    if (item.sourceQuote) triples.push(triple(iIri, `${PS}sourceQuote`, lit(item.sourceQuote)));

    (item.citations ?? []).forEach((c, cIdx) => {
      const cIri = iri(`${base}#item/${encodeURIComponent(item.id)}/citation/${encodeURIComponent(c.id || `c${cIdx}`)}`);
      triples.push(triple(iIri, `${PS}hasCitation`, cIri));
      triples.push(triple(cIri, RDF_TYPE, iri(`${PS}PrimaryCitation`)));
      triples.push(triple(cIri, `${PS}authority`, lit(c.authority)));
      triples.push(triple(cIri, DCTERMS_TITLE, lit(c.title)));
      triples.push(triple(cIri, `${PS}sourceDocument`, iri(c.url)));
      triples.push(triple(cIri, PROV_PRIMARY, iri(c.url)));
      triples.push(triple(cIri, `${PS}publishedDate`, lit(c.publishedDate)));
      if (c.pmid) triples.push(triple(cIri, `${PS}pmid`, lit(c.pmid)));
      if (c.doi) triples.push(triple(cIri, `${PS}doi`, lit(c.doi)));
    });
  }

  return triples;
}

/**
 * Compile one validated Bill 67 / chronic drug reference catalog into deterministic N-Triples lines.
 */
export function compileDrugReferencesToTriples(doc, { billingScheduleId = 'quebec-pharmacy-fee-schedule' } = {}) {
  const check = validateDrugReferenceCatalog(doc);
  if (!check.ok) {
    throw new Error(`Drug reference catalog "${doc?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const base = `https://pharmasoins.ca/ka/drug-ref/${encodeURIComponent(doc.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(doc));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}DrugReferenceCatalog`)));
  triples.push(triple(root, DCTERMS_ID, lit(doc.id)));
  addLocalized(triples, root, RDFS_LABEL, doc.title);
  addLocalized(triples, root, DCTERMS_TITLE, doc.title);
  addLocalized(triples, root, DCTERMS_DESC, doc.description);
  addLocalized(triples, root, `${PS}disclaimer`, doc.disclaimer);
  triples.push(triple(root, `${PS}jurisdiction`, lit(doc.jurisdiction)));
  triples.push(triple(root, DCTERMS_DATE, lit(doc.effectiveDate)));
  triples.push(triple(root, `${PS}verificationStatus`, lit(doc.verificationStatus)));
  triples.push(triple(root, `${PS}curationLabel`, lit(doc.provenance.curationMode)));
  triples.push(triple(root, `${PS}humanVerification`, lit(doc.provenance.humanVerification)));
  triples.push(triple(root, `${PS}cleanRoomBasis`, lit(doc.provenance.cleanRoomBasis)));
  triples.push(triple(root, `${PS}lastReviewedAt`, lit(doc.provenance.lastReviewedAt)));
  triples.push(triple(root, `${PS}sourceAuthority`, lit(doc.provenance.sourceAuthority)));
  triples.push(triple(root, `${PS}drugRefSha256`, lit(digest)));

  for (const entry of doc.entries ?? []) {
    const dIri = iri(`${base}#drug/${encodeURIComponent(entry.id)}`);
    triples.push(triple(root, `${PS}hasDrugReference`, dIri));
    triples.push(triple(dIri, RDF_TYPE, iri(`${PS}DrugReferenceEntry`)));
    triples.push(triple(dIri, DCTERMS_ID, lit(entry.id)));
    addLocalized(triples, dIri, RDFS_LABEL, entry.inn);
    addLocalized(triples, dIri, `${PS}inn`, entry.inn);
    addLocalized(triples, dIri, `${PS}therapeuticClass`, entry.therapeuticClass);
    for (const scope of entry.bill67Scope ?? []) {
      triples.push(triple(dIri, `${PS}bill67Scope`, lit(scope)));
    }
    for (const din of entry.dpdSampleDins ?? []) {
      triples.push(triple(dIri, `${PS}dpdDin`, lit(din)));
    }
    if (entry.boxedWarnings) {
      addLocalized(triples, dIri, `${PS}boxedWarnings`, entry.boxedWarnings);
    }
    (entry.contraindications ?? []).forEach((ci, idx) => {
      const ciIri = iri(`${base}#drug/${encodeURIComponent(entry.id)}/ci/${idx}`);
      triples.push(triple(dIri, `${PS}contraindication`, ciIri));
      addLocalized(triples, ciIri, RDFS_LABEL, ci);
    });
    if (entry.renalHepaticDosing) {
      addLocalized(triples, dIri, `${PS}renalHepaticDosing`, entry.renalHepaticDosing);
    }
    (entry.keyInteractions ?? []).forEach((ki, idx) => {
      const kiIri = iri(`${base}#drug/${encodeURIComponent(entry.id)}/interaction/${idx}`);
      triples.push(triple(dIri, `${PS}keyInteraction`, kiIri));
      addLocalized(triples, kiIri, RDFS_LABEL, ki);
    });
    if (entry.pregnancyLactation) {
      addLocalized(triples, dIri, `${PS}pregnancyLactation`, entry.pregnancyLactation);
    }
    if (entry.sourceQuote) {
      triples.push(triple(dIri, `${PS}sourceQuote`, lit(entry.sourceQuote)));
    }
    for (const protoId of entry.relatedProtocolIds ?? []) {
      triples.push(triple(dIri, `${PS}relatedProtocolId`, lit(protoId)));
      triples.push(triple(dIri, `${PS}relatesToProtocol`, iri(`https://pharmasoins.ca/ka/protocol/${encodeURIComponent(protoId)}`)));
    }
    for (const billingId of entry.relatedBillingActIds ?? []) {
      triples.push(triple(dIri, `${PS}relatedBillingActId`, lit(billingId)));
      triples.push(triple(dIri, `${PS}relatesToBillingAct`, iri(`https://pharmasoins.ca/ka/billing/${encodeURIComponent(billingScheduleId)}#act/${encodeURIComponent(billingId)}`)));
    }
    triples.push(triple(dIri, `${PS}retrievedAt`, lit(entry.retrievedAt)));

    (entry.citations ?? []).forEach((c, cIdx) => {
      const cIri = iri(`${base}#drug/${encodeURIComponent(entry.id)}/citation/${encodeURIComponent(c.id || `c${cIdx}`)}`);
      triples.push(triple(dIri, `${PS}hasCitation`, cIri));
      triples.push(triple(cIri, RDF_TYPE, iri(`${PS}PrimaryCitation`)));
      triples.push(triple(cIri, `${PS}authority`, lit(c.authority)));
      triples.push(triple(cIri, DCTERMS_TITLE, lit(c.title)));
      triples.push(triple(cIri, `${PS}sourceDocument`, iri(c.url)));
      triples.push(triple(cIri, PROV_PRIMARY, iri(c.url)));
      triples.push(triple(cIri, `${PS}publishedDate`, lit(c.publishedDate)));
      if (c.sourceJurisdiction) triples.push(triple(cIri, `${PS}sourceJurisdiction`, lit(c.sourceJurisdiction)));
    });
  }

  return triples;
}

/**
 * Compile one validated country travel-health reference catalog into deterministic N-Triples lines.
 */
export function compileTravelDestinationsToTriples(doc, { billingScheduleId = 'quebec-pharmacy-fee-schedule' } = {}) {
  const check = validateTravelDestinationCatalog(doc);
  if (!check.ok) {
    throw new Error(`Travel destination catalog "${doc?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const base = `https://pharmasoins.ca/ka/travel-dest/${encodeURIComponent(doc.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(doc));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}TravelDestinationCatalog`)));
  triples.push(triple(root, DCTERMS_ID, lit(doc.id)));
  addLocalized(triples, root, RDFS_LABEL, doc.title);
  addLocalized(triples, root, DCTERMS_TITLE, doc.title);
  addLocalized(triples, root, DCTERMS_DESC, doc.description);
  addLocalized(triples, root, `${PS}disclaimer`, doc.disclaimer);
  triples.push(triple(root, `${PS}jurisdiction`, lit(doc.jurisdiction)));
  triples.push(triple(root, DCTERMS_DATE, lit(doc.effectiveDate)));
  triples.push(triple(root, `${PS}verificationStatus`, lit(doc.verificationStatus)));
  triples.push(triple(root, `${PS}curationLabel`, lit(doc.provenance.curationMode)));
  triples.push(triple(root, `${PS}humanVerification`, lit(doc.provenance.humanVerification)));
  triples.push(triple(root, `${PS}cleanRoomBasis`, lit(doc.provenance.cleanRoomBasis)));
  triples.push(triple(root, `${PS}lastReviewedAt`, lit(doc.provenance.lastReviewedAt)));
  triples.push(triple(root, `${PS}sourceAuthority`, lit(doc.provenance.sourceAuthority)));
  triples.push(triple(root, `${PS}travelDestSha256`, lit(digest)));

  for (const dest of doc.destinations ?? []) {
    const dIri = iri(`${base}#dest/${encodeURIComponent(dest.id)}`);
    triples.push(triple(root, `${PS}hasTravelDestination`, dIri));
    triples.push(triple(dIri, RDF_TYPE, iri(`${PS}TravelDestination`)));
    triples.push(triple(dIri, DCTERMS_ID, lit(dest.id)));
    triples.push(triple(dIri, `${PS}iso2`, lit(dest.iso2)));
    addLocalized(triples, dIri, RDFS_LABEL, dest.name);
    addLocalized(triples, dIri, `${PS}countryName`, dest.name);
    triples.push(triple(dIri, `${PS}region`, lit(dest.region)));
    triples.push(triple(dIri, `${PS}popularQuebecDestination`, typedLit(Boolean(dest.popularQuebecDestination), XSD_BOOLEAN)));
    triples.push(triple(dIri, `${PS}malariaRisk`, lit(dest.malariaRisk)));
    triples.push(triple(dIri, `${PS}travelersDiarrheaRisk`, lit(dest.travelersDiarrheaRisk)));
    triples.push(triple(dIri, `${PS}retrievedAt`, lit(dest.retrievedAt)));
    triples.push(triple(dIri, `${PS}ttlDays`, typedLit(dest.ttlDays, XSD_INTEGER)));

    for (const v of dest.recommendedVaccines ?? []) {
      triples.push(triple(dIri, `${PS}recommendedVaccine`, lit(v)));
    }
    for (const v of dest.requiredVaccines ?? []) {
      triples.push(triple(dIri, `${PS}requiredVaccine`, lit(v)));
    }
    for (const r of dest.vectorBorneRisks ?? []) {
      triples.push(triple(dIri, `${PS}vectorBorneRisk`, lit(r)));
    }
    if (dest.yellowFeverRequirement) {
      addLocalized(triples, dIri, `${PS}yellowFeverRequirement`, dest.yellowFeverRequirement);
    }
    if (dest.malariaProphylaxisGuidance) {
      addLocalized(triples, dIri, `${PS}malariaProphylaxisGuidance`, dest.malariaProphylaxisGuidance);
    }
    if (dest.altitudeRisk) {
      addLocalized(triples, dIri, `${PS}altitudeRisk`, dest.altitudeRisk);
    }
    (dest.keyClinicalNotes ?? []).forEach((note, idx) => {
      const nIri = iri(`${base}#dest/${encodeURIComponent(dest.id)}/note/${idx}`);
      triples.push(triple(dIri, `${PS}clinicalNote`, nIri));
      addLocalized(triples, nIri, RDFS_LABEL, note);
    });
    for (const protoId of dest.relatedProtocolIds ?? []) {
      triples.push(triple(dIri, `${PS}relatedProtocolId`, lit(protoId)));
      triples.push(triple(dIri, `${PS}relatesToProtocol`, iri(`https://pharmasoins.ca/ka/protocol/${encodeURIComponent(protoId)}`)));
    }
    for (const billingId of dest.relatedBillingActIds ?? []) {
      triples.push(triple(dIri, `${PS}relatedBillingActId`, lit(billingId)));
      triples.push(triple(dIri, `${PS}relatesToBillingAct`, iri(`https://pharmasoins.ca/ka/billing/${encodeURIComponent(billingScheduleId)}#act/${encodeURIComponent(billingId)}`)));
    }
    if (dest.sourceQuote) {
      triples.push(triple(dIri, `${PS}sourceQuote`, lit(dest.sourceQuote)));
    }
    (dest.citations ?? []).forEach((c, cIdx) => {
      const cIri = iri(`${base}#dest/${encodeURIComponent(dest.id)}/citation/${encodeURIComponent(c.id || `c${cIdx}`)}`);
      triples.push(triple(dIri, `${PS}hasCitation`, cIri));
      triples.push(triple(cIri, RDF_TYPE, iri(`${PS}PrimaryCitation`)));
      triples.push(triple(cIri, `${PS}authority`, lit(c.authority)));
      triples.push(triple(cIri, DCTERMS_TITLE, lit(c.title)));
      triples.push(triple(cIri, `${PS}sourceDocument`, iri(c.url)));
      triples.push(triple(cIri, PROV_PRIMARY, iri(c.url)));
      triples.push(triple(cIri, `${PS}publishedDate`, lit(c.publishedDate)));
      if (c.sourceJurisdiction) triples.push(triple(cIri, `${PS}sourceJurisdiction`, lit(c.sourceJurisdiction)));
    });
  }

  return triples;
}

/**
 * Compile one validated MSSS PIQ vaccine and immunoglobulin catalog into deterministic N-Triples lines.
 */
export function compilePiqVaccinesToTriples(doc, { billingScheduleId = 'quebec-pharmacy-fee-schedule' } = {}) {
  const check = validatePiqVaccineCatalog(doc);
  if (!check.ok) {
    throw new Error(`PIQ vaccine catalog "${doc?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const base = `https://pharmasoins.ca/ka/piq-vaccines/${encodeURIComponent(doc.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(doc));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}PiqVaccineCatalog`)));
  triples.push(triple(root, DCTERMS_ID, lit(doc.id)));
  addLocalized(triples, root, RDFS_LABEL, doc.title);
  addLocalized(triples, root, DCTERMS_TITLE, doc.title);
  addLocalized(triples, root, DCTERMS_DESC, doc.description);
  addLocalized(triples, root, `${PS}disclaimer`, doc.disclaimer);
  triples.push(triple(root, `${PS}jurisdiction`, lit(doc.jurisdiction)));
  triples.push(triple(root, DCTERMS_DATE, lit(doc.effectiveDate)));
  triples.push(triple(root, `${PS}verificationStatus`, lit(doc.verificationStatus)));
  triples.push(triple(root, `${PS}curationLabel`, lit(doc.provenance.curationMode)));
  triples.push(triple(root, `${PS}humanVerification`, lit(doc.provenance.humanVerification)));
  triples.push(triple(root, `${PS}cleanRoomBasis`, lit(doc.provenance.cleanRoomBasis)));
  triples.push(triple(root, `${PS}lastReviewedAt`, lit(doc.provenance.lastReviewedAt)));
  triples.push(triple(root, `${PS}sourceAuthority`, lit(doc.provenance.sourceAuthority)));
  triples.push(triple(root, `${PS}piqVaccineSha256`, lit(digest)));

  for (const vac of doc.vaccines ?? []) {
    const vIri = iri(`${base}#vaccine/${encodeURIComponent(vac.id)}`);
    triples.push(triple(root, `${PS}hasPiqVaccine`, vIri));
    triples.push(triple(vIri, RDF_TYPE, iri(`${PS}PiqVaccine`)));
    triples.push(triple(vIri, DCTERMS_ID, lit(vac.id)));
    triples.push(triple(vIri, `${PS}piqCode`, lit(vac.piqCode)));
    addLocalized(triples, vIri, RDFS_LABEL, vac.name);
    addLocalized(triples, vIri, `${PS}vaccineName`, vac.name);
    triples.push(triple(vIri, `${PS}category`, lit(vac.category)));
    triples.push(triple(vIri, `${PS}vaccineType`, lit(vac.vaccineType)));
    triples.push(triple(vIri, `${PS}availableInCanada`, typedLit(Boolean(vac.availableInCanada), XSD_BOOLEAN)));
    triples.push(triple(vIri, `${PS}hasFreeProgram`, typedLit(Boolean(vac.coverageSummary.hasFree), XSD_BOOLEAN)));
    triples.push(triple(vIri, `${PS}hasRecommendedProgram`, typedLit(Boolean(vac.coverageSummary.hasRecommended), XSD_BOOLEAN)));
    triples.push(triple(vIri, `${PS}hasAuthorizedOnly`, typedLit(Boolean(vac.coverageSummary.hasAuthorized), XSD_BOOLEAN)));
    addLocalized(triples, vIri, `${PS}coverageSummary`, vac.coverageSummary.summary);
    if (vac.piqUpdatedDate) {
      triples.push(triple(vIri, `${PS}piqUpdatedDate`, lit(vac.piqUpdatedDate)));
    }
    triples.push(triple(vIri, `${PS}retrievedAt`, lit(vac.retrievedAt)));
    triples.push(triple(vIri, `${PS}ttlDays`, typedLit(vac.ttlDays, XSD_INTEGER)));
    if (vac.sourceQuote) {
      triples.push(triple(vIri, `${PS}sourceQuote`, lit(vac.sourceQuote)));
    }

    for (const brand of vac.commercialNames ?? []) {
      triples.push(triple(vIri, `${PS}commercialName`, lit(brand)));
    }

    const distinctCodes = new Set();
    (vac.indications ?? []).forEach((ind, idx) => {
      if (ind.code && !distinctCodes.has(ind.code)) {
        distinctCodes.add(ind.code);
        triples.push(triple(vIri, `${PS}coverageCode`, lit(ind.code)));
      }
      const iIri = iri(`${base}#vaccine/${encodeURIComponent(vac.id)}/indication/${idx}`);
      triples.push(triple(vIri, `${PS}hasIndication`, iIri));
      triples.push(triple(iIri, RDF_TYPE, iri(`${PS}PiqIndication`)));
      triples.push(triple(iIri, `${PS}coverageCode`, lit(ind.code)));
      addLocalized(triples, iIri, `${PS}population`, ind.population);
      addLocalized(triples, iIri, `${PS}criteria`, ind.criteria);
    });

    (vac.dosingSchedules ?? []).forEach((ds, idx) => {
      const dsIri = iri(`${base}#vaccine/${encodeURIComponent(vac.id)}/dosing/${idx}`);
      triples.push(triple(vIri, `${PS}hasDosingSchedule`, dsIri));
      triples.push(triple(dsIri, RDF_TYPE, iri(`${PS}PiqDosingSchedule`)));
      addLocalized(triples, dsIri, `${PS}population`, ds.population);
      triples.push(triple(dsIri, `${PS}doses`, lit(ds.doses)));
      triples.push(triple(dsIri, `${PS}route`, lit(ds.route)));
      addLocalized(triples, dsIri, `${PS}schedule`, ds.schedule);
      if (ds.minimumIntervals) {
        addLocalized(triples, dsIri, `${PS}minimumIntervals`, ds.minimumIntervals);
      }
      if (ds.booster) {
        addLocalized(triples, dsIri, `${PS}booster`, ds.booster);
      }
    });

    (vac.contraindications ?? []).forEach((ci, idx) => {
      const ciIri = iri(`${base}#vaccine/${encodeURIComponent(vac.id)}/ci/${idx}`);
      triples.push(triple(vIri, `${PS}contraindication`, ciIri));
      addLocalized(triples, ciIri, RDFS_LABEL, ci);
    });

    (vac.precautions ?? []).forEach((prec, idx) => {
      const pIri = iri(`${base}#vaccine/${encodeURIComponent(vac.id)}/precaution/${idx}`);
      triples.push(triple(vIri, `${PS}precaution`, pIri));
      addLocalized(triples, pIri, RDFS_LABEL, prec);
    });

    if (vac.interchangeability) {
      addLocalized(triples, vIri, `${PS}interchangeability`, vac.interchangeability);
    }
    if (vac.pregnancyLactation) {
      addLocalized(triples, vIri, `${PS}pregnancyLactation`, vac.pregnancyLactation);
    }

    for (const protoId of vac.relatedProtocolIds ?? []) {
      triples.push(triple(vIri, `${PS}relatedProtocolId`, lit(protoId)));
      triples.push(triple(vIri, `${PS}relatesToProtocol`, iri(`https://pharmasoins.ca/ka/protocol/${encodeURIComponent(protoId)}`)));
    }
    for (const billingId of vac.relatedBillingActIds ?? []) {
      triples.push(triple(vIri, `${PS}relatedBillingActId`, lit(billingId)));
      triples.push(triple(vIri, `${PS}relatesToBillingAct`, iri(`https://pharmasoins.ca/ka/billing/${encodeURIComponent(billingScheduleId)}#act/${encodeURIComponent(billingId)}`)));
    }

    (vac.citations ?? []).forEach((c, cIdx) => {
      const cIri = iri(`${base}#vaccine/${encodeURIComponent(vac.id)}/citation/${encodeURIComponent(c.id || `c${cIdx}`)}`);
      triples.push(triple(vIri, `${PS}hasCitation`, cIri));
      triples.push(triple(cIri, RDF_TYPE, iri(`${PS}PrimaryCitation`)));
      triples.push(triple(cIri, `${PS}authority`, lit(c.authority)));
      triples.push(triple(cIri, DCTERMS_TITLE, lit(c.title)));
      triples.push(triple(cIri, `${PS}sourceDocument`, iri(c.url)));
      triples.push(triple(cIri, PROV_PRIMARY, iri(c.url)));
      triples.push(triple(cIri, `${PS}publishedDate`, lit(c.publishedDate)));
      if (c.sourceJurisdiction) triples.push(triple(cIri, `${PS}sourceJurisdiction`, lit(c.sourceJurisdiction)));
    });
  }

  return triples;
}

/**
 * Compile one validated practice-notes pack into deterministic N-Triples lines for the `practice-notes` sub-graph.
 */
export function compilePracticeNotesToTriples(pack) {
  const check = validatePracticeNotesPack(pack);
  if (!check.ok) {
    throw new Error(`Practice notes pack "${pack?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const subGraphName = pack.subGraphName || PRACTICE_NOTES_SUBGRAPH_NAME;
  const base = `https://pharmasoins.ca/ka/practice-notes/${encodeURIComponent(pack.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(pack));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}PracticeNotesPack`)));
  triples.push(triple(root, DCTERMS_ID, lit(pack.id)));
  addLocalized(triples, root, RDFS_LABEL, pack.title);
  addLocalized(triples, root, DCTERMS_TITLE, pack.title);
  addLocalized(triples, root, DCTERMS_DESC, pack.description);
  triples.push(triple(root, DCTERMS_DATE, lit(pack.effectiveDate)));
  triples.push(triple(root, `${PS}schemaVersion`, lit(pack.schemaVersion)));
  triples.push(triple(root, `${PS}subGraphName`, lit(subGraphName)));
  triples.push(triple(root, `${PS}evidenceTier`, lit(pack.evidenceTier)));
  triples.push(triple(root, `${PS}verificationStatus`, lit(pack.verificationStatus)));
  triples.push(triple(root, `${PS}curationMode`, lit(pack.provenance.curationMode)));
  addLocalized(triples, root, `${PS}disclaimer`, pack.disclaimer);
  triples.push(triple(root, `${PS}practiceNotesSha256`, lit(digest)));

  for (const note of pack.notes ?? []) {
    const nIri = iri(`${base}#note/${encodeURIComponent(note.id)}`);
    triples.push(triple(root, `${PS}hasPracticeNote`, nIri));
    triples.push(triple(nIri, RDF_TYPE, iri(`${PS}PracticeNote`)));
    triples.push(triple(nIri, DCTERMS_ID, lit(note.id)));
    addLocalized(triples, nIri, RDFS_LABEL, note.title);
    addLocalized(triples, nIri, DCTERMS_TITLE, note.title);
    triples.push(triple(nIri, `${PS}packId`, lit(pack.id)));
    triples.push(triple(nIri, `${PS}subGraphName`, lit(subGraphName)));
    triples.push(triple(nIri, `${PS}topic`, lit(note.topic)));
    triples.push(triple(nIri, `${PS}observedDate`, lit(note.observedDate)));
    triples.push(triple(nIri, `${PS}consensusLevel`, lit(note.consensusLevel)));
    triples.push(triple(nIri, `${PS}claimabilitySignal`, lit(note.claimabilitySignal)));
    triples.push(triple(nIri, `${PS}officialRuleAlignment`, lit(note.officialRuleAlignment)));
    triples.push(triple(nIri, `${PS}evidenceTier`, lit(pack.evidenceTier)));
    triples.push(triple(nIri, `${PS}verificationStatus`, lit(pack.verificationStatus)));
    triples.push(triple(nIri, `${PS}curationMode`, lit(pack.provenance.curationMode)));

    addLocalized(triples, nIri, `${PS}scenario`, note.scenario);
    addLocalized(triples, nIri, `${PS}practicalTakeaway`, note.practicalTakeaway);
    addLocalized(triples, nIri, `${PS}officialCrossCheck`, note.officialCrossCheck);

    for (const caveat of note.caveats ?? []) {
      addLocalized(triples, nIri, `${PS}caveat`, caveat);
    }
    for (const rule of note.billingRules ?? []) {
      triples.push(triple(nIri, `${PS}billingRule`, lit(rule)));
    }
    for (const actId of note.relatedBillingActIds ?? []) {
      triples.push(triple(nIri, `${PS}relatedBillingActId`, lit(actId)));
    }
    for (const actId of note.relatedActivityIds ?? []) {
      triples.push(triple(nIri, `${PS}relatedActivityId`, lit(actId)));
    }
    for (const dtId of note.relatedDecisionTreeIds ?? []) {
      triples.push(triple(nIri, `${PS}relatedDecisionTreeId`, lit(dtId)));
    }
    for (const protoId of note.relatedProtocolIds ?? []) {
      triples.push(triple(nIri, `${PS}relatedProtocolId`, lit(protoId)));
    }
    for (const guideId of note.relatedGuidelineIds ?? []) {
      triples.push(triple(nIri, `${PS}relatedGuidelineId`, lit(guideId)));
    }
    for (const cond of note.conditions ?? []) {
      triples.push(triple(nIri, `${PS}condition`, lit(cond)));
    }
    for (const med of note.medications ?? []) {
      triples.push(triple(nIri, `${PS}medicationInn`, lit(med)));
    }
    for (const kw of note.keywords ?? []) {
      triples.push(triple(nIri, `${PS}keyword`, lit(kw)));
    }
  }

  return triples;
}

/**
 * Compile one validated Quebec SI laboratory interval catalog into deterministic N-Triples lines.
 */
export function compileLabIntervalsToTriples(doc) {
  const check = validateLabIntervalCatalog(doc);
  if (!check.ok) {
    throw new Error(`Lab interval catalog "${doc?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const base = `https://pharmasoins.ca/ka/lab-intervals/${encodeURIComponent(doc.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(doc));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}LabIntervalCatalog`)));
  triples.push(triple(root, DCTERMS_ID, lit(doc.id)));
  addLocalized(triples, root, RDFS_LABEL, doc.title);
  addLocalized(triples, root, DCTERMS_TITLE, doc.title);
  addLocalized(triples, root, DCTERMS_DESC, doc.description);
  addLocalized(triples, root, `${PS}disclaimer`, doc.disclaimer);
  triples.push(triple(root, `${PS}jurisdiction`, lit(doc.jurisdiction)));
  triples.push(triple(root, DCTERMS_DATE, lit(doc.effectiveDate)));
  triples.push(triple(root, `${PS}verificationStatus`, lit(doc.verificationStatus)));
  triples.push(triple(root, `${PS}curationLabel`, lit(doc.provenance.curationMode)));
  triples.push(triple(root, `${PS}humanVerification`, lit(doc.provenance.humanVerification)));
  triples.push(triple(root, `${PS}cleanRoomBasis`, lit(doc.provenance.cleanRoomBasis)));
  triples.push(triple(root, `${PS}lastReviewedAt`, lit(doc.provenance.lastReviewedAt)));
  triples.push(triple(root, `${PS}sourceAuthority`, lit(doc.provenance.sourceAuthority)));
  triples.push(triple(root, `${PS}labIntervalSha256`, lit(digest)));

  for (const entry of doc.intervals ?? []) {
    const lIri = iri(`${base}#lab/${encodeURIComponent(entry.id)}`);
    triples.push(triple(root, `${PS}hasLabInterval`, lIri));
    triples.push(triple(lIri, RDF_TYPE, iri(`${PS}LabInterval`)));
    triples.push(triple(lIri, DCTERMS_ID, lit(entry.id)));
    triples.push(triple(lIri, `${PS}analyteCode`, lit(entry.analyteCode)));
    triples.push(triple(lIri, `${PS}panel`, lit(entry.panel)));
    triples.push(triple(lIri, `${PS}category`, lit(entry.category)));
    addLocalized(triples, lIri, RDFS_LABEL, entry.name);
    addLocalized(triples, lIri, `${PS}analyteName`, entry.name);
    for (const alias of entry.aliases ?? []) {
      triples.push(triple(lIri, `${PS}alias`, lit(alias)));
    }
    triples.push(triple(lIri, `${PS}siUnit`, lit(entry.siUnit ?? '')));
    if (entry.conventionalUnit) {
      triples.push(triple(lIri, `${PS}conventionalUnit`, lit(entry.conventionalUnit)));
    }
    if (entry.conversionToConventional) {
      triples.push(triple(lIri, `${PS}conversionFactor`, typedLit(entry.conversionToConventional.factor, XSD_DECIMAL)));
      addLocalized(triples, lIri, `${PS}conversionFormula`, entry.conversionToConventional.formula);
    }

    (entry.referenceRanges ?? []).forEach((rng, rIdx) => {
      const rIri = iri(`${base}#lab/${encodeURIComponent(entry.id)}/range/${rIdx}`);
      triples.push(triple(lIri, `${PS}hasReferenceRange`, rIri));
      triples.push(triple(rIri, RDF_TYPE, iri(`${PS}LabReferenceRange`)));
      addLocalized(triples, rIri, `${PS}population`, rng.population);
      triples.push(triple(rIri, `${PS}sex`, lit(rng.sex)));
      if (typeof rng.low === 'number' && Number.isFinite(rng.low)) {
        triples.push(triple(rIri, `${PS}lowValue`, typedLit(rng.low, XSD_DECIMAL)));
      }
      if (typeof rng.high === 'number' && Number.isFinite(rng.high)) {
        triples.push(triple(rIri, `${PS}highValue`, typedLit(rng.high, XSD_DECIMAL)));
      }
      if (rng.note) {
        addLocalized(triples, rIri, `${PS}note`, rng.note);
      }
    });

    if (entry.criticalThresholds) {
      if (typeof entry.criticalThresholds.low === 'number' && Number.isFinite(entry.criticalThresholds.low)) {
        triples.push(triple(lIri, `${PS}criticalLow`, typedLit(entry.criticalThresholds.low, XSD_DECIMAL)));
      }
      if (typeof entry.criticalThresholds.high === 'number' && Number.isFinite(entry.criticalThresholds.high)) {
        triples.push(triple(lIri, `${PS}criticalHigh`, typedLit(entry.criticalThresholds.high, XSD_DECIMAL)));
      }
      addLocalized(triples, lIri, `${PS}criticalAction`, entry.criticalThresholds.action);
    }

    if (entry.clinicalSignificance?.low) {
      addLocalized(triples, lIri, `${PS}clinicalSignificanceLow`, entry.clinicalSignificance.low);
    }
    if (entry.clinicalSignificance?.high) {
      addLocalized(triples, lIri, `${PS}clinicalSignificanceHigh`, entry.clinicalSignificance.high);
    }
    addLocalized(triples, lIri, `${PS}pharmacistRole`, entry.clinicalSignificance.pharmacistRole);

    if (entry.samplingNotes) {
      addLocalized(triples, lIri, `${PS}samplingNotes`, entry.samplingNotes);
    }
    for (const med of entry.relatedMedications ?? []) {
      triples.push(triple(lIri, `${PS}relatedMedication`, lit(med)));
    }
    for (const protoId of entry.relatedProtocolIds ?? []) {
      triples.push(triple(lIri, `${PS}relatedProtocolId`, lit(protoId)));
      triples.push(triple(lIri, `${PS}relatesToProtocol`, iri(`https://pharmasoins.ca/ka/protocol/${encodeURIComponent(protoId)}`)));
    }

    triples.push(triple(lIri, `${PS}retrievedAt`, lit(entry.retrievedAt)));
    triples.push(triple(lIri, `${PS}ttlDays`, typedLit(entry.ttlDays, XSD_INTEGER)));

    (entry.citations ?? []).forEach((c, cIdx) => {
      const cIri = iri(`${base}#lab/${encodeURIComponent(entry.id)}/citation/${encodeURIComponent(c.id || `c${cIdx}`)}`);
      triples.push(triple(lIri, `${PS}hasCitation`, cIri));
      triples.push(triple(cIri, RDF_TYPE, iri(`${PS}Citation`)));
      triples.push(triple(cIri, `${PS}authority`, lit(c.authority)));
      triples.push(triple(cIri, DCTERMS_TITLE, lit(c.title)));
      triples.push(triple(cIri, `${PS}sourceDocument`, iri(c.url)));
      triples.push(triple(cIri, PROV_PRIMARY, iri(c.url)));
      triples.push(triple(cIri, `${PS}publishedDate`, lit(c.publishedDate)));
    });
  }

  return triples;
}

/**
 * Compile one validated Health Canada OGL-Canada v2.0 safety-alerts catalog into deterministic N-Triples lines.
 */
export function compileSafetyAlertsToTriples(doc) {
  const check = validateSafetyAlertCatalog(doc);
  if (!check.ok) {
    throw new Error(`Safety alerts catalog "${doc?.id || 'unknown'}" failed validation: ${check.errors.join('; ')}`);
  }

  const base = `https://pharmasoins.ca/ka/safety-alerts/${encodeURIComponent(doc.id)}`;
  const root = iri(base);
  const digest = sha256(JSON.stringify(doc));
  const triples = [];

  triples.push(triple(root, RDF_TYPE, iri(`${PS}SafetyAlertCatalog`)));
  triples.push(triple(root, DCTERMS_ID, lit(doc.id)));
  addLocalized(triples, root, RDFS_LABEL, doc.title);
  addLocalized(triples, root, DCTERMS_TITLE, doc.title);
  addLocalized(triples, root, DCTERMS_DESC, doc.description);
  addLocalized(triples, root, `${PS}disclaimer`, doc.disclaimer);
  triples.push(triple(root, `${PS}jurisdiction`, lit(doc.jurisdiction)));
  triples.push(triple(root, DCTERMS_DATE, lit(doc.effectiveDate)));
  triples.push(triple(root, `${PS}retrievedAt`, lit(doc.retrievedAt)));
  triples.push(triple(root, `${PS}verificationStatus`, lit(doc.verificationStatus)));
  triples.push(triple(root, `${PS}curationLabel`, lit(doc.provenance.curationMode)));
  triples.push(triple(root, `${PS}humanVerification`, lit(doc.provenance.humanVerification)));
  triples.push(triple(root, `${PS}sourceId`, lit(doc.provenance.sourceId)));
  triples.push(triple(root, `${PS}sourceDocument`, iri(doc.provenance.sourceUrl)));
  triples.push(triple(root, `${PS}licenceTag`, lit(doc.licence.spdxOrTag)));
  triples.push(triple(root, `${PS}safetyAlertSha256`, lit(digest)));

  for (const alert of doc.alerts ?? []) {
    const aIri = iri(`${base}#alert/${encodeURIComponent(alert.id)}`);
    triples.push(triple(root, `${PS}hasSafetyAlert`, aIri));
    triples.push(triple(aIri, RDF_TYPE, iri(`${PS}SafetyAlert`)));
    triples.push(triple(aIri, DCTERMS_ID, lit(alert.id)));
    triples.push(triple(aIri, `${PS}recallNid`, lit(alert.nid)));
    triples.push(triple(aIri, `${PS}publishedDate`, lit(alert.publishedAt)));
    triples.push(triple(aIri, `${PS}alertStatus`, lit(alert.status)));
    triples.push(triple(aIri, `${PS}category`, lit(alert.category)));
    triples.push(triple(aIri, `${PS}rawCategory`, lit(alert.rawCategory)));
    triples.push(triple(aIri, `${PS}recallClass`, lit(alert.recallClass)));
    triples.push(triple(aIri, DCTERMS_TITLE, lit(alert.title)));
    triples.push(triple(aIri, RDFS_LABEL, lit(alert.title)));
    triples.push(triple(aIri, `${PS}productName`, lit(alert.product)));
    triples.push(triple(aIri, `${PS}recallIssue`, lit(alert.issue)));
    triples.push(triple(aIri, `${PS}actionSummary`, lit(alert.actionSummary)));
    triples.push(triple(aIri, `${PS}authority`, lit(alert.organization)));
    triples.push(triple(aIri, `${PS}sourceDocument`, iri(alert.url)));
    triples.push(triple(aIri, PROV_PRIMARY, iri(alert.url)));
    for (const inn of alert.matchedInns ?? []) {
      triples.push(triple(aIri, `${PS}matchedInn`, lit(inn)));
    }
    for (const din of alert.dins ?? []) {
      triples.push(triple(aIri, `${PS}din`, lit(din)));
    }
    triples.push(triple(aIri, `${PS}retrievedAt`, lit(alert.retrievedAt)));
    triples.push(triple(aIri, `${PS}ttlDays`, typedLit(alert.ttlDays, XSD_INTEGER)));
  }

  return triples;
}

export function compileAll({
  root = ROOT,
  outDir = DEFAULT_OUT_DIR,
  compileCatalog = false,
  dpdRecords = null,
  onlyIds = null,
  compileDecisionTrees = false,
  onlyDecisionTrees = false,
  compileGuidelines = false,
  onlyGuidelines = false,
  compileBilling = false,
  onlyBilling = false,
  compileActivities = false,
  onlyActivities = false,
  compileEvidence = false,
  onlyEvidence = false,
  compileDrugRefs = false,
  onlyDrugRefs = false,
  compileTravelDests = false,
  onlyTravelDests = false,
  compilePiqVaccines = false,
  onlyPiqVaccines = false,
  compilePracticeNotes = false,
  onlyPracticeNotes = false,
  compileLabIntervals = false,
  onlyLabIntervals = false,
  compileSafetyAlerts = false,
  onlySafetyAlerts = false,
} = {}) {
  const condDir = path.join(root, 'protocols', 'conditions');
  const guideDir = path.join(root, 'protocols', 'guidelines');
  const catalogPath = path.join(root, 'protocols', 'references-catalog.json');
  const catalog = fs.existsSync(catalogPath) ? JSON.parse(fs.readFileSync(catalogPath, 'utf8')) : { references: [] };
  const catalogMap = new Map((catalog.references ?? []).map((r) => [r.id, r]));

  fs.mkdirSync(outDir, { recursive: true });
  const onlySet = Array.isArray(onlyIds) && onlyIds.length > 0 ? new Set(onlyIds) : null;
  const assets = [];

  const exclusiveOnly = Boolean(onlyDecisionTrees || onlyGuidelines || onlyBilling || onlyActivities || onlyEvidence || onlyDrugRefs || onlyTravelDests || onlyPiqVaccines || onlyPracticeNotes || onlyLabIntervals || onlySafetyAlerts);

  if (!exclusiveOnly && fs.existsSync(condDir)) {
    const files = fs.readdirSync(condDir)
      .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
      .sort();

    for (const file of files) {
      const protocol = JSON.parse(fs.readFileSync(path.join(condDir, file), 'utf8'));
      if (onlySet && !onlySet.has(protocol.id)) continue;
      const triples = compileProtocolToTriples(protocol, { catalogMap });
      const kaName = `protocol-${protocol.id}`;
      const ntPath = path.join(outDir, `${kaName}.nt`);
      const content = `${triples.join('\n')}\n`;
      fs.writeFileSync(ntPath, content, 'utf8');
      assets.push({
        kaName,
        protocolId: protocol.id,
        protocolSha256: sha256(JSON.stringify(protocol)),
        sha256: sha256(content),
        tripleCount: triples.length,
        ntPath,
      });
    }
  }

  if (compileDecisionTrees || onlyDecisionTrees) {
    for (const tree of Object.values(PL67_DECISION_TREES)) {
      if (onlySet && !onlySet.has(tree.id)) continue;
      const triples = compileDecisionTreeToTriples(tree);
      const kaName = `decision-tree-${tree.id}`;
      const ntPath = path.join(outDir, `${kaName}.nt`);
      const content = `${triples.join('\n')}\n`;
      fs.writeFileSync(ntPath, content, 'utf8');
      assets.push({
        kaName,
        protocolId: tree.id,
        protocolSha256: sha256(JSON.stringify({ tree, meta: TREE_BI_METADATA[tree.id] })),
        sha256: sha256(content),
        tripleCount: triples.length,
        ntPath,
      });
    }
    if (!onlySet || onlySet.has('pl67-reference-lists')) {
      const triples = compileBillingReferenceListsToTriples();
      const kaName = 'decision-tree-pl67-reference-lists';
      const ntPath = path.join(outDir, `${kaName}.nt`);
      const content = `${triples.join('\n')}\n`;
      fs.writeFileSync(ntPath, content, 'utf8');
      const refPayload = {
        LISTE_6_2_4_1_EXCLUSIONS,
        REGLE_30_NAMED_OTC_EXCEPTIONS,
        REGLE_31_NAMED_OTC_EXCEPTIONS,
        REGLE_32_TARGETED_CHRONIC_FIELDS,
        PL67_SCOPE_CRITERIA,
        COVERAGE_REGIMES,
        PL67_BILLING_PRINCIPLES,
      };
      assets.push({
        kaName,
        protocolId: 'pl67-reference-lists',
        protocolSha256: sha256(JSON.stringify(refPayload)),
        sha256: sha256(content),
        tripleCount: triples.length,
        ntPath,
      });
    }
  }

  if ((compileGuidelines || onlyGuidelines) && !onlyBilling && !onlyActivities && !onlyDecisionTrees && !onlyEvidence && !onlyDrugRefs && !onlyTravelDests && !onlyPiqVaccines && !onlyPracticeNotes && !onlyLabIntervals && !onlySafetyAlerts && fs.existsSync(guideDir)) {
    const files = fs.readdirSync(guideDir)
      .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
      .sort();

    for (const file of files) {
      const guideline = JSON.parse(fs.readFileSync(path.join(guideDir, file), 'utf8'));
      if (onlySet && !onlySet.has(guideline.id)) continue;
      const triples = compileGuidelineToTriples(guideline, { catalogMap });
      const kaName = `guideline-${guideline.id}`;
      const ntPath = path.join(outDir, `${kaName}.nt`);
      const content = `${triples.join('\n')}\n`;
      fs.writeFileSync(ntPath, content, 'utf8');
      assets.push({
        kaName,
        protocolId: guideline.id,
        protocolSha256: sha256(JSON.stringify(guideline)),
        sha256: sha256(content),
        tripleCount: triples.length,
        ntPath,
      });
    }
  }

  if ((compileBilling || onlyBilling) && !onlyGuidelines && !onlyActivities && !onlyDecisionTrees && !onlyEvidence && !onlyDrugRefs && !onlyTravelDests && !onlyPiqVaccines && !onlyPracticeNotes && !onlyLabIntervals && !onlySafetyAlerts) {
    const billingDir = path.join(root, 'protocols', 'billing');
    if (fs.existsSync(billingDir)) {
      const files = fs.readdirSync(billingDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
        .sort();
      for (const file of files) {
        const schedule = JSON.parse(fs.readFileSync(path.join(billingDir, file), 'utf8'));
        if (onlySet && !onlySet.has(schedule.id)) continue;
        const triples = compileBillingScheduleToTriples(schedule);
        const kaName = `billing-${schedule.id}`;
        const ntPath = path.join(outDir, `${kaName}.nt`);
        const content = `${triples.join('\n')}\n`;
        fs.writeFileSync(ntPath, content, 'utf8');
        assets.push({
          kaName,
          protocolId: schedule.id,
          protocolSha256: sha256(JSON.stringify(schedule)),
          sha256: sha256(content),
          tripleCount: triples.length,
          ntPath,
        });
      }
    }
  }

  if ((compileActivities || onlyActivities) && !onlyBilling && !onlyGuidelines && !onlyDecisionTrees && !onlyEvidence && !onlyDrugRefs && !onlyTravelDests && !onlyPiqVaccines && !onlyPracticeNotes && !onlyLabIntervals && !onlySafetyAlerts) {
    const activitiesDir = path.join(root, 'protocols', 'activities');
    if (fs.existsSync(activitiesDir)) {
      const files = fs.readdirSync(activitiesDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
        .sort();
      for (const file of files) {
        const doc = JSON.parse(fs.readFileSync(path.join(activitiesDir, file), 'utf8'));
        if (onlySet && !onlySet.has(doc.id)) continue;
        const triples = compileActivitiesToTriples(doc);
        const kaName = `activities-${doc.id}`;
        const ntPath = path.join(outDir, `${kaName}.nt`);
        const content = `${triples.join('\n')}\n`;
        fs.writeFileSync(ntPath, content, 'utf8');
        assets.push({
          kaName,
          protocolId: doc.id,
          protocolSha256: sha256(JSON.stringify(doc)),
          sha256: sha256(content),
          tripleCount: triples.length,
          ntPath,
        });
      }
    }
  }

  if ((compileEvidence || onlyEvidence) && !onlyBilling && !onlyGuidelines && !onlyActivities && !onlyDecisionTrees && !onlyDrugRefs && !onlyTravelDests && !onlyPiqVaccines && !onlyPracticeNotes && !onlyLabIntervals && !onlySafetyAlerts) {
    const evDir = path.join(root, 'protocols', 'clinical-evidence');
    if (fs.existsSync(evDir)) {
      const files = fs.readdirSync(evDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
        .sort();
      for (const file of files) {
        const pack = JSON.parse(fs.readFileSync(path.join(evDir, file), 'utf8'));
        if (onlySet && !onlySet.has(pack.id)) continue;
        const triples = compileClinicalEvidenceToTriples(pack);
        const kaName = `evidence-${pack.id}`;
        const ntPath = path.join(outDir, `${kaName}.nt`);
        const content = `${triples.join('\n')}\n`;
        fs.writeFileSync(ntPath, content, 'utf8');
        assets.push({
          kaName,
          protocolId: pack.id,
          protocolSha256: sha256(JSON.stringify(pack)),
          sha256: sha256(content),
          tripleCount: triples.length,
          ntPath,
        });
      }
    }
  }

  if ((compileDrugRefs || onlyDrugRefs) && !onlyBilling && !onlyGuidelines && !onlyActivities && !onlyDecisionTrees && !onlyEvidence && !onlyTravelDests && !onlyPiqVaccines && !onlyPracticeNotes && !onlyLabIntervals && !onlySafetyAlerts) {
    const drDir = path.join(root, 'protocols', 'drug-references');
    if (fs.existsSync(drDir)) {
      const files = fs.readdirSync(drDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
        .sort();
      for (const file of files) {
        const doc = JSON.parse(fs.readFileSync(path.join(drDir, file), 'utf8'));
        if (onlySet && !onlySet.has(doc.id)) continue;
        const triples = compileDrugReferencesToTriples(doc);
        const kaName = `drugref-${doc.id}`;
        const ntPath = path.join(outDir, `${kaName}.nt`);
        const content = `${triples.join('\n')}\n`;
        fs.writeFileSync(ntPath, content, 'utf8');
        assets.push({
          kaName,
          protocolId: doc.id,
          protocolSha256: sha256(JSON.stringify(doc)),
          sha256: sha256(content),
          tripleCount: triples.length,
          ntPath,
        });
      }
    }
  }

  if ((compileTravelDests || onlyTravelDests) && !onlyBilling && !onlyGuidelines && !onlyActivities && !onlyDecisionTrees && !onlyEvidence && !onlyDrugRefs && !onlyPiqVaccines && !onlyPracticeNotes && !onlyLabIntervals && !onlySafetyAlerts) {
    const tdDir = path.join(root, 'protocols', 'travel-destinations');
    if (fs.existsSync(tdDir)) {
      const files = fs.readdirSync(tdDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
        .sort();
      for (const file of files) {
        const doc = JSON.parse(fs.readFileSync(path.join(tdDir, file), 'utf8'));
        if (onlySet && !onlySet.has(doc.id)) continue;
        const triples = compileTravelDestinationsToTriples(doc);
        const kaName = `travel-dest-${doc.id}`;
        const ntPath = path.join(outDir, `${kaName}.nt`);
        const content = `${triples.join('\n')}\n`;
        fs.writeFileSync(ntPath, content, 'utf8');
        assets.push({
          kaName,
          protocolId: doc.id,
          protocolSha256: sha256(JSON.stringify(doc)),
          sha256: sha256(content),
          tripleCount: triples.length,
          ntPath,
        });
      }
    }
  }

  if ((compilePiqVaccines || onlyPiqVaccines) && !onlyBilling && !onlyGuidelines && !onlyActivities && !onlyDecisionTrees && !onlyEvidence && !onlyDrugRefs && !onlyTravelDests && !onlyPracticeNotes && !onlyLabIntervals && !onlySafetyAlerts) {
    const pvDir = path.join(root, 'protocols', 'piq-vaccines');
    if (fs.existsSync(pvDir)) {
      const files = fs.readdirSync(pvDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
        .sort();
      for (const file of files) {
        const doc = JSON.parse(fs.readFileSync(path.join(pvDir, file), 'utf8'));
        if (onlySet && !onlySet.has(doc.id)) continue;
        const triples = compilePiqVaccinesToTriples(doc);
        const kaName = `piq-vaccines-${doc.id}`;
        const ntPath = path.join(outDir, `${kaName}.nt`);
        const content = `${triples.join('\n')}\n`;
        fs.writeFileSync(ntPath, content, 'utf8');
        assets.push({
          kaName,
          protocolId: doc.id,
          protocolSha256: sha256(JSON.stringify(doc)),
          sha256: sha256(content),
          tripleCount: triples.length,
          ntPath,
        });
      }
    }
  }

  if ((compilePracticeNotes || onlyPracticeNotes) && !onlyBilling && !onlyGuidelines && !onlyActivities && !onlyDecisionTrees && !onlyEvidence && !onlyDrugRefs && !onlyTravelDests && !onlyPiqVaccines && !onlyLabIntervals && !onlySafetyAlerts) {
    const pnDir = path.join(root, 'protocols', 'practice-notes');
    if (fs.existsSync(pnDir)) {
      const files = fs.readdirSync(pnDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
        .sort();
      for (const file of files) {
        const doc = JSON.parse(fs.readFileSync(path.join(pnDir, file), 'utf8'));
        if (onlySet && !onlySet.has(doc.id)) continue;
        const triples = compilePracticeNotesToTriples(doc);
        const kaName = `practice-notes-${doc.id}`;
        const ntPath = path.join(outDir, `${kaName}.nt`);
        const content = `${triples.join('\n')}\n`;
        fs.writeFileSync(ntPath, content, 'utf8');
        assets.push({
          kaName,
          protocolId: doc.id,
          subGraphName: doc.subGraphName || PRACTICE_NOTES_SUBGRAPH_NAME,
          protocolSha256: sha256(JSON.stringify(doc)),
          sha256: sha256(content),
          tripleCount: triples.length,
          ntPath,
        });
      }
    }
  }

  if ((compileLabIntervals || onlyLabIntervals) && !onlyBilling && !onlyGuidelines && !onlyActivities && !onlyDecisionTrees && !onlyEvidence && !onlyDrugRefs && !onlyTravelDests && !onlyPiqVaccines && !onlyPracticeNotes && !onlySafetyAlerts) {
    const liDir = path.join(root, 'protocols', 'lab-intervals');
    if (fs.existsSync(liDir)) {
      const files = fs.readdirSync(liDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
        .sort();
      for (const file of files) {
        const doc = JSON.parse(fs.readFileSync(path.join(liDir, file), 'utf8'));
        if (onlySet && !onlySet.has(doc.id)) continue;
        const triples = compileLabIntervalsToTriples(doc);
        const kaName = `lab-intervals-${doc.id}`;
        const ntPath = path.join(outDir, `${kaName}.nt`);
        const content = `${triples.join('\n')}\n`;
        fs.writeFileSync(ntPath, content, 'utf8');
        assets.push({
          kaName,
          protocolId: doc.id,
          protocolSha256: sha256(JSON.stringify(doc)),
          sha256: sha256(content),
          tripleCount: triples.length,
          ntPath,
        });
      }
    }
  }

  if ((compileSafetyAlerts || onlySafetyAlerts) && !onlyBilling && !onlyGuidelines && !onlyActivities && !onlyDecisionTrees && !onlyEvidence && !onlyDrugRefs && !onlyTravelDests && !onlyPiqVaccines && !onlyPracticeNotes && !onlyLabIntervals) {
    const saDir = path.join(root, 'protocols', 'safety-alerts');
    if (fs.existsSync(saDir)) {
      const files = fs.readdirSync(saDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
        .sort();
      for (const file of files) {
        const doc = JSON.parse(fs.readFileSync(path.join(saDir, file), 'utf8'));
        if (onlySet && !onlySet.has(doc.id)) continue;
        const triples = compileSafetyAlertsToTriples(doc);
        const kaName = `safety-alerts-${doc.id}`;
        const ntPath = path.join(outDir, `${kaName}.nt`);
        const content = `${triples.join('\n')}\n`;
        fs.writeFileSync(ntPath, content, 'utf8');
        assets.push({
          kaName,
          protocolId: doc.id,
          protocolSha256: sha256(JSON.stringify(doc)),
          sha256: sha256(content),
          tripleCount: triples.length,
          ntPath,
        });
      }
    }
  }

  if (!exclusiveOnly && compileCatalog && (!onlySet || onlySet.has('pharmasoins-references-catalog'))) {
    const triples = compileCatalogToTriples(catalog);
    const kaName = 'pharmasoins-references-catalog';
    const ntPath = path.join(outDir, `${kaName}.nt`);
    const content = `${triples.join('\n')}\n`;
    fs.writeFileSync(ntPath, content, 'utf8');
    assets.push({
      kaName,
      protocolId: null,
      sha256: sha256(content),
      tripleCount: triples.length,
      ntPath,
    });
  }

  if (!exclusiveOnly && Array.isArray(dpdRecords) && dpdRecords.length > 0 && (!onlySet || onlySet.has('pharmasoins-dpd-products'))) {
    const triples = compileDpdProductsToTriples(dpdRecords);
    const kaName = 'pharmasoins-dpd-products';
    const ntPath = path.join(outDir, `${kaName}.nt`);
    const content = `${triples.join('\n')}\n`;
    fs.writeFileSync(ntPath, content, 'utf8');
    assets.push({
      kaName,
      protocolId: null,
      sha256: sha256(content),
      tripleCount: triples.length,
      ntPath,
    });
  }

  return {
    outDir,
    assetCount: assets.length,
    totalTriples: assets.reduce((sum, a) => sum + a.tripleCount, 0),
    assets,
  };
}

const SAFE_SSH_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;
const SAFE_KA_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,140}$/i;
const SAFE_SUBGRAPH_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function runRemoteBash(host, scriptText) {
  return execFileSync('ssh', ['-o', 'BatchMode=yes', '--', host, 'bash', '-s'], {
    input: String(scriptText).replace(/\r\n/g, '\n'),
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

/**
 * Push compiled `.nt` KAs to a remote DKG node via SSH (`create --share` or update when hash changed).
 */
export function pushCompiledAssetsOverSsh(assets, { host, graphId, forceUpdate = false } = {}) {
  if (!host || !graphId) throw new Error('pushCompiledAssetsOverSsh requires host and graphId');
  if (typeof host !== 'string' || !SAFE_SSH_HOST_RE.test(host)) {
    throw new Error('Invalid SSH host');
  }
  const safeGraphId = pharmasoinsGraphId({ PHARMASOINS_DKG_GRAPH_ID: String(graphId) });
  for (const asset of assets ?? []) {
    if (typeof asset?.kaName !== 'string' || !SAFE_KA_NAME_RE.test(asset.kaName)) {
      throw new Error(`Invalid KA name: ${String(asset?.kaName ?? '')}`);
    }
    if (asset?.subGraphName !== undefined && asset?.subGraphName !== null) {
      if (typeof asset.subGraphName !== 'string' || !SAFE_SUBGRAPH_RE.test(asset.subGraphName)) {
        throw new Error(`Invalid subGraphName: ${String(asset.subGraphName)}`);
      }
    }
  }
  const distinctSubGraphs = [...new Set((assets ?? []).map((a) => a.subGraphName).filter(Boolean))];
  const stageDir = `/tmp/pharmasoins-ka-staging-${Date.now()}`;
  const results = [];

  runRemoteBash(host, `mkdir -p '${stageDir}'`);
  try {
    for (const sg of distinctSubGraphs) {
      runRemoteBash(host, `dkg context-graph create-sub-graph '${safeGraphId}' '${sg}' >/dev/null 2>&1 || true`);
    }

    const hashQuerySparql = `SELECT ?id ?hash WHERE { VALUES ?hashPred { <${PS}protocolSha256> <${PS}decisionTreeSha256> <${PS}guidelineSha256> <${PS}billingScheduleSha256> <${PS}activitiesSha256> <${PS}evidenceSha256> <${PS}drugRefSha256> <${PS}travelDestSha256> <${PS}piqVaccineSha256> <${PS}practiceNotesSha256> <${PS}labIntervalSha256> <${PS}safetyAlertSha256> } ?s ?hashPred ?hash . OPTIONAL { ?s <http://purl.org/dc/terms/identifier> ?id } }`;
    const existingOutput = assets.some((a) => !a.subGraphName)
      ? runRemoteBash(
          host,
          `dkg query '${safeGraphId}' --include-shared-memory -q '${hashQuerySparql}' 2>/dev/null || true`,
        )
      : '';

    const parseHashLines = (raw) => {
      const map = new Map();
      for (const line of String(raw || '').split(/\r?\n/)) {
        const m = /^(\S+)\s+([a-f0-9]{64})\s*$/.exec(line.trim());
        if (m) {
          if (!map.has(m[1])) map.set(m[1], new Set());
          map.get(m[1]).add(m[2]);
        }
      }
      return map;
    };
    const existingProtocolHashes = parseHashLines(existingOutput);

    const existingSubGraphHashes = new Map();
    for (const sg of distinctSubGraphs) {
      const sgScript = `
node - <<'EOF' 2>/dev/null || true
const fs = require("node:fs");
let tok = "";
for (const line of (fs.existsSync("/root/aipharmagent-cg/.env") ? fs.readFileSync("/root/aipharmagent-cg/.env", "utf8").split(/\\r?\\n/) : [])) {
  const m = /^DKG_API_TOKEN=(.+)$/.exec(line.trim());
  if (m) tok = m[1].replace(/^["']|["']$/g, "");
}
if (!tok && fs.existsSync("/root/.dkg/auth.token")) tok = fs.readFileSync("/root/.dkg/auth.token", "utf8").trim();
(async () => {
  if (!tok) return;
  const res = await fetch("http://127.0.0.1:9200/api/query", {
    method: "POST",
    headers: { authorization: "Bearer " + tok, "content-type": "application/json" },
    body: JSON.stringify({
      sparql: ${JSON.stringify(hashQuerySparql)},
      contextGraphId: ${JSON.stringify(safeGraphId)},
      view: "shared-working-memory",
      subGraphName: ${JSON.stringify(sg)}
    })
  });
  if (!res.ok) return;
  const data = await res.json();
  const rows = data?.result?.bindings ?? data?.results?.bindings ?? [];
  for (const r of rows) {
    const clean = (v) => String(v?.value ?? v ?? "").replace(/^"|"$/g, "");
    const id = clean(r.id);
    const hash = clean(r.hash);
    if (id && hash) console.log(id + " " + hash);
  }
})().catch(() => {});
EOF
`;
      const sgOutput = runRemoteBash(host, sgScript);
      existingSubGraphHashes.set(sg, parseHashLines(sgOutput));
    }

    for (const asset of assets) {
      const remoteNt = `${stageDir}/${asset.kaName}.nt`;
      const ntB64 = Buffer.from(fs.readFileSync(asset.ntPath, 'utf8'), 'utf8').toString('base64');
      const hashSource = asset.subGraphName
        ? (existingSubGraphHashes.get(asset.subGraphName) ?? new Map())
        : existingProtocolHashes;
      const remoteHashes = asset.protocolId ? hashSource.get(asset.protocolId) : null;
      const shouldUpdate = Boolean(
        forceUpdate
        || (asset.protocolId && asset.protocolSha256 && (!remoteHashes || remoteHashes.size !== 1 || !remoteHashes.has(asset.protocolSha256))),
      );
      const sgFlag = asset.subGraphName ? ` --sub-graph-name '${asset.subGraphName}'` : '';
      const remoteScript = `
set -e
echo '${ntB64}' | base64 -d > '${remoteNt}'
if dkg ka history '${asset.kaName}' -c '${safeGraphId}'${sgFlag} >/dev/null 2>&1; then
  if [ '${shouldUpdate ? '1' : '0'}' = '1' ]; then
    dkg ka pull-from '${asset.kaName}' -c '${safeGraphId}'${sgFlag} --layer swm --on-conflict replace >/dev/null 2>&1 || true
    dkg ka discard '${asset.kaName}' -c '${safeGraphId}'${sgFlag} >/dev/null 2>&1 || true
    dkg ka create '${asset.kaName}' -c '${safeGraphId}'${sgFlag} -f '${remoteNt}' --format ntriples --share >/dev/null
    echo "UPDATED ${asset.kaName}"
  else
    echo "EXISTS_SKIPPED ${asset.kaName}"
  fi
else
  dkg ka create '${asset.kaName}' -c '${safeGraphId}'${sgFlag} -f '${remoteNt}' --format ntriples --share >/dev/null
  echo "CREATED_SHARED ${asset.kaName}"
fi
`;
      const out = runRemoteBash(host, remoteScript).trim();
      results.push({ kaName: asset.kaName, tripleCount: asset.tripleCount, status: out });
    }
  } finally {
    try {
      runRemoteBash(host, `rm -rf '${stageDir}'`);
    } catch {
      // Ignore cleanup failures
    }
  }
  return results;
}

function parseCliArgs(argv) {
  const opts = {
    compileCatalog: false,
    dpdJsonPath: null,
    pushSsh: null,
    graphId: null,
    forceUpdate: false,
    onlyIds: null,
    compileDecisionTrees: false,
    onlyDecisionTrees: false,
    compileGuidelines: false,
    onlyGuidelines: false,
    compileBilling: false,
    onlyBilling: false,
    compileActivities: false,
    onlyActivities: false,
    compileEvidence: false,
    onlyEvidence: false,
    compileDrugRefs: false,
    onlyDrugRefs: false,
    compileTravelDests: false,
    onlyTravelDests: false,
    compilePiqVaccines: false,
    onlyPiqVaccines: false,
    compilePracticeNotes: false,
    onlyPracticeNotes: false,
    compileLabIntervals: false,
    onlyLabIntervals: false,
    compileSafetyAlerts: false,
    onlySafetyAlerts: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--compile-catalog') opts.compileCatalog = true;
    else if (arg === '--compile-decision-trees') opts.compileDecisionTrees = true;
    else if (arg === '--only-decision-trees') opts.onlyDecisionTrees = true;
    else if (arg === '--compile-guidelines') opts.compileGuidelines = true;
    else if (arg === '--only-guidelines') opts.onlyGuidelines = true;
    else if (arg === '--compile-billing') opts.compileBilling = true;
    else if (arg === '--only-billing') opts.onlyBilling = true;
    else if (arg === '--compile-activities') opts.compileActivities = true;
    else if (arg === '--only-activities') opts.onlyActivities = true;
    else if (arg === '--compile-evidence') opts.compileEvidence = true;
    else if (arg === '--only-evidence') opts.onlyEvidence = true;
    else if (arg === '--compile-drug-refs') opts.compileDrugRefs = true;
    else if (arg === '--only-drug-refs') opts.onlyDrugRefs = true;
    else if (arg === '--compile-travel-dests') opts.compileTravelDests = true;
    else if (arg === '--only-travel-dests') opts.onlyTravelDests = true;
    else if (arg === '--compile-piq-vaccines') opts.compilePiqVaccines = true;
    else if (arg === '--only-piq-vaccines') opts.onlyPiqVaccines = true;
    else if (arg === '--compile-practice-notes') opts.compilePracticeNotes = true;
    else if (arg === '--only-practice-notes') opts.onlyPracticeNotes = true;
    else if (arg === '--compile-lab-intervals') opts.compileLabIntervals = true;
    else if (arg === '--only-lab-intervals') opts.onlyLabIntervals = true;
    else if (arg === '--compile-safety-alerts') opts.compileSafetyAlerts = true;
    else if (arg === '--only-safety-alerts') opts.onlySafetyAlerts = true;
    else if (arg === '--dpd-json' && argv[i + 1]) opts.dpdJsonPath = argv[++i];
    else if (arg === '--push-ssh' && argv[i + 1]) opts.pushSsh = argv[++i];
    else if (arg === '--graph' && argv[i + 1]) opts.graphId = argv[++i];
    else if (arg === '--force-update') opts.forceUpdate = true;
    else if (arg === '--only' && argv[i + 1]) opts.onlyIds = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  const dpdRecords = opts.dpdJsonPath ? JSON.parse(fs.readFileSync(opts.dpdJsonPath, 'utf8')) : null;
  const compiled = compileAll({
    compileCatalog: opts.compileCatalog,
    dpdRecords,
    onlyIds: opts.onlyIds,
    compileDecisionTrees: opts.compileDecisionTrees,
    onlyDecisionTrees: opts.onlyDecisionTrees,
    compileGuidelines: opts.compileGuidelines,
    onlyGuidelines: opts.onlyGuidelines,
    compileBilling: opts.compileBilling,
    onlyBilling: opts.onlyBilling,
    compileActivities: opts.compileActivities,
    onlyActivities: opts.onlyActivities,
    compileEvidence: opts.compileEvidence,
    onlyEvidence: opts.onlyEvidence,
    compileDrugRefs: opts.compileDrugRefs,
    onlyDrugRefs: opts.onlyDrugRefs,
    compileTravelDests: opts.compileTravelDests,
    onlyTravelDests: opts.onlyTravelDests,
    compilePiqVaccines: opts.compilePiqVaccines,
    onlyPiqVaccines: opts.onlyPiqVaccines,
    compilePracticeNotes: opts.compilePracticeNotes,
    onlyPracticeNotes: opts.onlyPracticeNotes,
    compileLabIntervals: opts.compileLabIntervals,
    onlyLabIntervals: opts.onlyLabIntervals,
    compileSafetyAlerts: opts.compileSafetyAlerts,
    onlySafetyAlerts: opts.onlySafetyAlerts,
  });
  let pushResults = null;
  if (opts.pushSsh) {
    if (!opts.graphId) throw new Error('--graph <contextGraphId> is required with --push-ssh');
    pushResults = pushCompiledAssetsOverSsh(compiled.assets, {
      host: opts.pushSsh,
      graphId: opts.graphId,
      forceUpdate: opts.forceUpdate,
    });
  }
  console.log(JSON.stringify({
    ok: true,
    assetCount: compiled.assetCount,
    totalTriples: compiled.totalTriples,
    assets: compiled.assets.map(({ kaName, protocolId, tripleCount }) => ({ kaName, protocolId, tripleCount })),
    pushResults,
  }, null, 2));
}
