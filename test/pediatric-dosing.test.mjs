import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

test('clinical dosing/conversion calculators are removed from Autres outils (documentation-only SaMD guardrail)', async () => {
  const source = await fs.readFile(new URL('../site/extra-tools-view.js', import.meta.url), 'utf8');
  for (const removedPattern of [
    /tools-tab-calculator/,
    /tools-pane-calculator/,
    /computePediatricDose/,
    /computePediatricAbxDose/,
    /PEDI_DOSE_CAPS/,
    /ABX_PED_DOSE_CAPS/,
    /tools-calc-type/,
    /pyrantel/,
    /warfarin/,
    /corticoid/,
    /opioid/,
  ]) {
    assert.doesNotMatch(source, removedPattern, `unexpected calculator symbol or UI remaining: ${removedPattern}`);
  }
  for (const operationalTab of ['tools-tab-transfer', 'tools-tab-dispill', 'tools-tab-timesheet']) {
    assert.match(source, new RegExp(operationalTab), `operational sub-tab missing: ${operationalTab}`);
  }
  assert.equal(source.includes('innerHTML'), false);
});
