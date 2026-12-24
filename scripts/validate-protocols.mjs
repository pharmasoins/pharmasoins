// Validates all committed community clinical protocol files and the RAMQ catalog.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateClinicalProtocol, validateRamqCodeCatalog } from '../clinical/shared/protocols.mjs';
import { validateClinicalGuideline } from '../clinical/shared/guidelines.mjs';
import { validateBillingSchedule } from '../clinical/shared/billing.mjs';
import { validateProfessionalActivities } from '../clinical/shared/activities.mjs';
import { validateClinicalEvidencePack } from '../clinical/shared/clinical-evidence.mjs';
import { validateDrugReferenceCatalog } from '../clinical/shared/drug-references.mjs';
import { validateDrugInteractionCatalog } from '../clinical/shared/drug-interactions.mjs';
import { validateLactationPregnancyCatalog } from '../clinical/shared/lactation-pregnancy.mjs';
import { validatePediatricDosingCatalog } from '../clinical/shared/pediatric-dosing.mjs';
import { validateRenalHepaticDosingCatalog } from '../clinical/shared/renal-hepatic-dosing.mjs';
import { validateCounterMatrixCatalog } from '../clinical/shared/counter-matrices.mjs';
import { validateTravelDestinationCatalog } from '../clinical/shared/travel-destinations.mjs';
import { validatePiqVaccineCatalog } from '../clinical/shared/piq-vaccines.mjs';
import { validatePracticeNotesPack } from '../clinical/shared/practice-notes.mjs';
import { validateLabIntervalCatalog } from '../clinical/shared/lab-intervals.mjs';
import { validateLabRequisitionCatalog } from '../clinical/shared/lab-requisitions.mjs';
import { validateSafetyAlertCatalog } from '../clinical/shared/safety-alerts.mjs';
import { validateSourceRegistry } from '../clinical/shared/source-registry.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * Validate all protocol condition JSON files, clinical guidelines, and protocols/ramq-codes.json under root.
 */
export function validateAllProtocols({ root = ROOT } = {}) {
  const condDir = path.join(root, 'protocols', 'conditions');
  const guideDir = path.join(root, 'protocols', 'guidelines');
  const billingDir = path.join(root, 'protocols', 'billing');
  const activitiesDir = path.join(root, 'protocols', 'activities');
  const evidenceDir = path.join(root, 'protocols', 'clinical-evidence');
  const drugRefDir = path.join(root, 'protocols', 'drug-references');
  const drugInteractionsDir = path.join(root, 'protocols', 'drug-interactions');
  const lactationPregnancyDir = path.join(root, 'protocols', 'lactation-pregnancy');
  const pediatricDosingDir = path.join(root, 'protocols', 'pediatric-dosing');
  const renalHepaticDosingDir = path.join(root, 'protocols', 'renal-hepatic-dosing');
  const counterMatricesDir = path.join(root, 'protocols', 'counter-matrices');
  const travelDestDir = path.join(root, 'protocols', 'travel-destinations');
  const piqVacDir = path.join(root, 'protocols', 'piq-vaccines');
  const practiceNotesDir = path.join(root, 'protocols', 'practice-notes');
  const labIntervalsDir = path.join(root, 'protocols', 'lab-intervals');
  const labRequisitionsDir = path.join(root, 'protocols', 'lab-requisitions');
  const safetyAlertsDir = path.join(root, 'protocols', 'safety-alerts');
  const sourceRegistryPath = path.join(root, 'protocols', 'sources', 'registry.json');
  const ramqPath = path.join(root, 'protocols', 'ramq-codes.json');
  const report = { ok: true, conditionFiles: 0, guidelineFiles: 0, billingSchedules: 0, activityDocs: 0, evidencePacks: 0, drugReferenceDocs: 0, drugInteractionDocs: 0, lactationPregnancyDocs: 0, pediatricDosingDocs: 0, renalHepaticDosingDocs: 0, counterMatrixDocs: 0, travelDestinationDocs: 0, piqVaccineDocs: 0, practiceNotePacks: 0, labIntervalDocs: 0, labRequisitionDocs: 0, safetyAlertDocs: 0, sourceRegistryEntries: 0, ramqCodes: 0, errors: [] };

  if (fs.existsSync(condDir)) {
    const files = fs.readdirSync(condDir).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      report.conditionFiles += 1;
      const full = path.join(condDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateClinicalProtocol(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/conditions/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/conditions/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(guideDir)) {
    const files = fs.readdirSync(guideDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.guidelineFiles += 1;
      const full = path.join(guideDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateClinicalGuideline(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/guidelines/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/guidelines/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(billingDir)) {
    const files = fs.readdirSync(billingDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.billingSchedules += 1;
      const full = path.join(billingDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateBillingSchedule(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/billing/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/billing/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(activitiesDir)) {
    const files = fs.readdirSync(activitiesDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.activityDocs += 1;
      const full = path.join(activitiesDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateProfessionalActivities(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/activities/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/activities/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(evidenceDir)) {
    const files = fs.readdirSync(evidenceDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.evidencePacks += 1;
      const full = path.join(evidenceDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateClinicalEvidencePack(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/clinical-evidence/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/clinical-evidence/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(drugRefDir)) {
    const files = fs.readdirSync(drugRefDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.drugReferenceDocs += 1;
      const full = path.join(drugRefDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateDrugReferenceCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/drug-references/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/drug-references/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(drugInteractionsDir)) {
    const files = fs.readdirSync(drugInteractionsDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.drugInteractionDocs += 1;
      const full = path.join(drugInteractionsDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateDrugInteractionCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/drug-interactions/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/drug-interactions/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(lactationPregnancyDir)) {
    const files = fs.readdirSync(lactationPregnancyDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.lactationPregnancyDocs += 1;
      const full = path.join(lactationPregnancyDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateLactationPregnancyCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/lactation-pregnancy/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/lactation-pregnancy/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(pediatricDosingDir)) {
    const files = fs.readdirSync(pediatricDosingDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.pediatricDosingDocs += 1;
      const full = path.join(pediatricDosingDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validatePediatricDosingCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/pediatric-dosing/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/pediatric-dosing/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(renalHepaticDosingDir)) {
    const files = fs.readdirSync(renalHepaticDosingDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.renalHepaticDosingDocs += 1;
      const full = path.join(renalHepaticDosingDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateRenalHepaticDosingCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/renal-hepatic-dosing/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/renal-hepatic-dosing/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(counterMatricesDir)) {
    const files = fs.readdirSync(counterMatricesDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.counterMatrixDocs += 1;
      const full = path.join(counterMatricesDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateCounterMatrixCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/counter-matrices/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/counter-matrices/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(travelDestDir)) {
    const files = fs.readdirSync(travelDestDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.travelDestinationDocs += 1;
      const full = path.join(travelDestDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateTravelDestinationCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/travel-destinations/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/travel-destinations/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(piqVacDir)) {
    const files = fs.readdirSync(piqVacDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.piqVaccineDocs += 1;
      const full = path.join(piqVacDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validatePiqVaccineCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/piq-vaccines/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/piq-vaccines/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(practiceNotesDir)) {
    const files = fs.readdirSync(practiceNotesDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.practiceNotePacks += 1;
      const full = path.join(practiceNotesDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validatePracticeNotesPack(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/practice-notes/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/practice-notes/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(labIntervalsDir)) {
    const files = fs.readdirSync(labIntervalsDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.labIntervalDocs += 1;
      const full = path.join(labIntervalsDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateLabIntervalCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/lab-intervals/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/lab-intervals/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(labRequisitionsDir)) {
    const files = fs.readdirSync(labRequisitionsDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.labRequisitionDocs += 1;
      const full = path.join(labRequisitionsDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateLabRequisitionCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/lab-requisitions/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/lab-requisitions/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(safetyAlertsDir)) {
    const files = fs.readdirSync(safetyAlertsDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort();
    for (const file of files) {
      report.safetyAlertDocs += 1;
      const full = path.join(safetyAlertsDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const res = validateSafetyAlertCatalog(parsed);
        if (!res.ok) {
          report.ok = false;
          report.errors.push({ file: `protocols/safety-alerts/${file}`, errors: res.errors });
        }
      } catch (err) {
        report.ok = false;
        report.errors.push({ file: `protocols/safety-alerts/${file}`, errors: [err.message] });
      }
    }
  }

  if (fs.existsSync(ramqPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(ramqPath, 'utf8'));
      const res = validateRamqCodeCatalog(parsed);
      report.ramqCodes = Array.isArray(parsed.codes) ? parsed.codes.length : 0;
      if (!res.ok) {
        report.ok = false;
        report.errors.push({ file: 'protocols/ramq-codes.json', errors: res.errors });
      }
    } catch (err) {
      report.ok = false;
      report.errors.push({ file: 'protocols/ramq-codes.json', errors: [err.message] });
    }
  } else {
    report.ok = false;
    report.errors.push({ file: 'protocols/ramq-codes.json', errors: ['Missing RAMQ catalog'] });
  }

  if (fs.existsSync(sourceRegistryPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(sourceRegistryPath, 'utf8'));
      const res = validateSourceRegistry(parsed);
      report.sourceRegistryEntries = Array.isArray(parsed.sources) ? parsed.sources.length : 0;
      if (!res.ok) {
        report.ok = false;
        report.errors.push({ file: 'protocols/sources/registry.json', errors: res.errors });
      }
    } catch (err) {
      report.ok = false;
      report.errors.push({ file: 'protocols/sources/registry.json', errors: [err.message] });
    }
  } else {
    report.ok = false;
    report.errors.push({ file: 'protocols/sources/registry.json', errors: ['Missing source registry'] });
  }

  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = validateAllProtocols();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exitCode = 1;
}
