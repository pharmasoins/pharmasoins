import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PROTOCOL_V2_SCHEMA_VERSION,
  validateClinicalProtocol,
  evaluateProtocolRedFlags,
  evaluateProtocolCalculators,
  evaluateProtocolDecisionTree,
} from '../clinical/shared/protocols.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONDITIONS_DIR = path.join(ROOT, 'protocols', 'conditions');
const CATALOG_PATH = path.join(ROOT, 'protocols', 'references-catalog.json');

const URGENT_OR_REFERRAL_OUTCOMES = new Set([
  'urgent-911',
  'refer-md-same-day',
  'refer-md-72h',
  'refer-optometrist-urgent',
  'refer-specialist',
]);

const THERAPY_INIT_OR_ADJUST = new Set(['initiate-therapy', 'adjust-therapy']);

function loadV2Protocols() {
  const files = fs.readdirSync(CONDITIONS_DIR).filter((f) => f.endsWith('.json')).sort();
  return files
    .map((file) => ({
      file,
      protocol: JSON.parse(fs.readFileSync(path.join(CONDITIONS_DIR, file), 'utf8')),
    }))
    .filter(({ protocol }) => protocol.schemaVersion === PROTOCOL_V2_SCHEMA_VERSION);
}

const V2_PROTOCOLS = loadV2Protocols();
const REFERENCES_CATALOG = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));

function matchesLeafCondition(when, answer) {
  if (answer === undefined || answer === null || answer === '') return false;
  if (typeof answer === 'number' && !Number.isFinite(answer)) return false;
  if (when.equals !== undefined && answer !== when.equals) return false;
  if (Array.isArray(when.in) && !when.in.includes(answer)) return false;
  if (when.includes !== undefined && (!Array.isArray(answer) || !answer.includes(when.includes))) return false;
  if (typeof when.gte === 'number' && (typeof answer !== 'number' || !Number.isFinite(answer) || answer < when.gte)) return false;
  if (typeof when.lte === 'number' && (typeof answer !== 'number' || !Number.isFinite(answer) || answer > when.lte)) return false;
  return true;
}

function getCandidateValues(question, relatedWhens = []) {
  if (!question) return [];
  if (question.type === 'boolean') return [false, true];
  if (question.type === 'single-select') return (question.options ?? []).map((o) => o.value);
  if (question.type === 'multi-select') {
    const vals = (question.options ?? []).map((o) => o.value);
    return [[], ...vals.map((v) => [v]), vals];
  }
  if (question.type === 'number') {
    const nums = new Set([0, 1, 2, 3, 5, 10, 18, 20, 30, 50, 75, 100]);
    for (const w of relatedWhens) {
      if (typeof w.equals === 'number') nums.add(w.equals);
      if (typeof w.gte === 'number') {
        nums.add(w.gte);
        nums.add(w.gte - 0.1);
        nums.add(w.gte + 0.1);
      }
      if (typeof w.lte === 'number') {
        nums.add(w.lte);
        nums.add(w.lte - 0.1);
        nums.add(w.lte + 0.1);
      }
    }
    const sorted = [...nums].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      nums.add((sorted[i] + sorted[i + 1]) / 2);
    }
    return [...nums];
  }
  return ['synthetic-text'];
}

function getCalculatorChoices(protocol, calc, qPredsMap = new Map()) {
  const byQ = new Map();
  for (const item of calc.items ?? []) {
    if (!byQ.has(item.questionId)) byQ.set(item.questionId, []);
    byQ.get(item.questionId).push(item);
  }
  const groups = [];
  for (const [qId, items] of byQ.entries()) {
    const q = (protocol.intakeQuestions ?? []).find((entry) => entry.id === qId);
    const qPreds = qPredsMap.get(qId) ?? [];
    let candidates = getCandidateValues(q, [...items.map((i) => i.when), ...qPreds]);
    if (qPreds.length > 0) {
      candidates = candidates.filter((v) => qPreds.every((p) => matchesLeafCondition(p, v)));
    }
    const deltaMap = new Map();
    if (qPreds.length === 0) deltaMap.set(0, undefined);
    for (const val of candidates) {
      let delta = 0;
      for (const item of items) {
        if (matchesLeafCondition(item.when, val)) delta += item.points;
      }
      if (!deltaMap.has(delta) || deltaMap.get(delta) === undefined) {
        deltaMap.set(delta, val);
      }
    }
    const options = [...deltaMap.entries()]
      .map(([delta, value]) => ({ delta, value }))
      .sort((a, b) => a.delta - b.delta);
    groups.push({ qId, options });
  }
  return groups;
}

function computeCalculatorScoreRange(protocol, calc) {
  const groups = getCalculatorChoices(protocol, calc);
  let minScore = 0;
  let maxScore = 0;
  const minAnswers = {};
  const maxAnswers = {};
  for (const { qId, options } of groups) {
    const low = options[0];
    const high = options[options.length - 1];
    minScore += low.delta;
    maxScore += high.delta;
    if (low.value !== undefined) minAnswers[qId] = low.value;
    if (high.value !== undefined) maxAnswers[qId] = high.value;
  }
  return { minScore, maxScore, minAnswers, maxAnswers };
}

function solveCalculatorTarget(protocol, calc, targetPred, qPredsMap = new Map()) {
  const groups = getCalculatorChoices(protocol, calc, qPredsMap);
  const matchesTarget = (score) => {
    if (targetPred.equals !== undefined && score !== targetPred.equals) return false;
    if (typeof targetPred.gte === 'number' && score < targetPred.gte) return false;
    if (typeof targetPred.lte === 'number' && score > targetPred.lte) return false;
    return true;
  };
  const seen = new Set();
  const assignment = {};
  const preferHighFirst = typeof targetPred.gte === 'number'
    && targetPred.lte === undefined
    && targetPred.equals === undefined;

  function dfs(idx, score) {
    if (idx === groups.length) return matchesTarget(score);
    const key = `${idx}:${score}`;
    if (seen.has(key)) return false;
    const { qId, options } = groups[idx];
    const ordered = preferHighFirst ? [...options].sort((a, b) => b.delta - a.delta) : options;
    for (const opt of ordered) {
      if (dfs(idx + 1, score + opt.delta)) {
        if (opt.value !== undefined) assignment[qId] = opt.value;
        return true;
      }
    }
    seen.add(key);
    return false;
  }

  return dfs(0, 0) ? assignment : null;
}

function pickValueForQuestionPreds(question, preds) {
  if (preds.length === 1) {
    const p = preds[0];
    if (p.equals !== undefined) return p.equals;
    if (Array.isArray(p.in) && p.in.length > 0) {
      const optSet = new Set((question?.options ?? []).map((o) => o.value));
      return p.in.find((v) => optSet.size === 0 || optSet.has(v)) ?? p.in[0];
    }
    if (p.includes !== undefined) return [p.includes];
    if (typeof p.gte === 'number' && typeof p.lte === 'number') return (p.gte + p.lte) / 2;
    if (typeof p.gte === 'number') return p.gte;
    if (typeof p.lte === 'number') return p.lte;
  }
  const hit = getCandidateValues(question, preds).find((v) => preds.every((p) => matchesLeafCondition(p, v)));
  if (hit !== undefined) return hit;
  if (preds.every((p) => p.includes !== undefined)) {
    return [...new Set(preds.map((p) => p.includes))];
  }
  return undefined;
}

function collectLeafPredicates(protocol, whenClause, acc = []) {
  if (!whenClause || whenClause.fallback === true) return acc;
  if (Array.isArray(whenClause.all) || Array.isArray(whenClause.any)) {
    for (const sub of whenClause.all ?? []) collectLeafPredicates(protocol, sub, acc);
    if (Array.isArray(whenClause.any) && whenClause.any.length > 0) {
      const preferred = whenClause.any.find((p) => !p.redFlagSeverity) ?? whenClause.any[0];
      collectLeafPredicates(protocol, preferred, acc);
    }
    return acc;
  }
  if (whenClause.redFlagSeverity) {
    const rf = (protocol.redFlags ?? []).find((item) => item.severity === whenClause.redFlagSeverity);
    if (rf?.when) collectLeafPredicates(protocol, rf.when, acc);
    return acc;
  }
  acc.push(whenClause);
  return acc;
}

/**
 * Deterministically synthesize a minimal answers object satisfying a protocol `when` clause.
 */
export function synthesizeMatchingAnswers(protocol, whenClause) {
  if (!whenClause || whenClause.fallback === true) return {};

  const leaves = collectLeafPredicates(protocol, whenClause);
  const qPredsMap = new Map();
  const calcBoundsMap = new Map();

  for (const leaf of leaves) {
    if (leaf.questionId) {
      if (!qPredsMap.has(leaf.questionId)) qPredsMap.set(leaf.questionId, []);
      qPredsMap.get(leaf.questionId).push(leaf);
    } else if (leaf.calculatorId) {
      const cur = calcBoundsMap.get(leaf.calculatorId) ?? {};
      if (leaf.equals !== undefined) cur.equals = leaf.equals;
      if (typeof leaf.gte === 'number') cur.gte = cur.gte === undefined ? leaf.gte : Math.max(cur.gte, leaf.gte);
      if (typeof leaf.lte === 'number') cur.lte = cur.lte === undefined ? leaf.lte : Math.min(cur.lte, leaf.lte);
      calcBoundsMap.set(leaf.calculatorId, cur);
    }
  }

  const answers = {};
  for (const [calcId, bounds] of calcBoundsMap.entries()) {
    const calc = (protocol.clinicalCalculators ?? []).find((c) => c.id === calcId);
    if (calc) {
      const solved = solveCalculatorTarget(protocol, calc, bounds, qPredsMap);
      if (solved) Object.assign(answers, solved);
    }
  }
  for (const [qId, qPreds] of qPredsMap.entries()) {
    if (!Object.hasOwn(answers, qId)) {
      const q = (protocol.intakeQuestions ?? []).find((entry) => entry.id === qId);
      const value = pickValueForQuestionPreds(q, qPreds);
      if (value !== undefined) answers[qId] = value;
    }
  }
  return answers;
}

test('all 67 v2 protocols match exact wave counts, schema validity, 911/811 routing, and community-proposed unverified status', () => {
  assert.equal(V2_PROTOCOLS.length, 67);

  const counts = {};
  for (const { file, protocol } of V2_PROTOCOLS) {
    counts[protocol.framework] = (counts[protocol.framework] ?? 0) + 1;

    const validation = validateClinicalProtocol(protocol);
    assert.equal(validation.ok, true, `${file}: ${validation.errors.join('; ')}`);
    assert.equal(protocol.emergencyRouting?.emergencyNumber, '911', `${file}: emergencyNumber must be 911`);
    assert.equal(protocol.emergencyRouting?.infoSanteNumber, '811', `${file}: infoSanteNumber must be 811`);
    assert.equal(protocol.verificationStatus, 'community-proposed', `${file}: verificationStatus`);
    assert.equal(protocol.provenance?.humanVerification, 'unverified', `${file}: provenance.humanVerification`);
  }

  assert.deepEqual(counts, {
    PL67: 10,
    'chronic-adjustment': 21,
    PL31: 9,
    PL41: 27,
  });
});

test('empty {} answers never evaluate to initiate-therapy or adjust-therapy on any of the 55 protocols', () => {
  for (const { file, protocol } of V2_PROTOCOLS) {
    const result = evaluateProtocolDecisionTree(protocol, {});
    assert.deepEqual(result.redFlags, [], `${file}: empty answers should trigger zero redFlags`);
    assert.equal(
      THERAPY_INIT_OR_ADJUST.has(result.primaryDecision?.outcome),
      false,
      `${file}: empty answers resolved to ${result.primaryDecision?.outcome}`,
    );
  }
});

test('synthesizeMatchingAnswers triggers every urgent-911 red flag and routes decisionTree to urgent/referral (and exercises all 448 decision branches)', () => {
  let urgent911Tested = 0;
  let branchesTested = 0;

  for (const { file, protocol } of V2_PROTOCOLS) {
    const urgentFlags = (protocol.redFlags ?? []).filter((rf) => rf.severity === 'urgent-911');
    assert.ok(urgentFlags.length >= 1, `${file}: expected at least one urgent-911 red flag`);

    for (const rf of urgentFlags) {
      urgent911Tested += 1;
      const answers = synthesizeMatchingAnswers(protocol, rf.when);
      const fired = evaluateProtocolRedFlags(protocol, answers);
      assert.ok(
        fired.some((hit) => hit.code === rf.code && hit.severity === 'urgent-911'),
        `${file} (${rf.code}): synthesized answers ${JSON.stringify(answers)} did not fire urgent-911 red flag`,
      );

      const dt = evaluateProtocolDecisionTree(protocol, answers);
      assert.ok(dt.primaryDecision, `${file} (${rf.code}): missing primaryDecision`);
      assert.equal(
        THERAPY_INIT_OR_REFERRAL_CHECK(dt.primaryDecision.outcome),
        true,
        `${file} (${rf.code}): unexpected outcome ${dt.primaryDecision.outcome}`,
      );
    }

    for (const node of protocol.decisionTree ?? []) {
      branchesTested += 1;
      const answers = synthesizeMatchingAnswers(protocol, node.when);
      const dt = evaluateProtocolDecisionTree(protocol, answers);
      assert.ok(
        dt.matchedDecisions.some((d) => d.id === node.id),
        `${file} (${node.id}): synthesized answers ${JSON.stringify(answers)} did not match branch`,
      );
    }
  }

  assert.ok(urgent911Tested >= 55);
  assert.ok(branchesTested >= 400);
});

function THERAPY_INIT_OR_REFERRAL_CHECK(outcome) {
  return !THERAPY_INIT_OR_ADJUST.has(outcome) && URGENT_OR_REFERRAL_OUTCOMES.has(outcome);
}

test('all clinicalCalculators compute finite non-NaN scores across empty/min/max inputs and map cleanly to bands', () => {
  let calculatorCount = 0;

  for (const { file, protocol } of V2_PROTOCOLS) {
    for (const calc of protocol.clinicalCalculators ?? []) {
      calculatorCount += 1;
      const { minScore, maxScore, minAnswers, maxAnswers } = computeCalculatorScoreRange(protocol, calc);

      const emptyRes = evaluateProtocolCalculators(protocol, {})[calc.id];
      const minRes = evaluateProtocolCalculators(protocol, minAnswers)[calc.id];
      const maxRes = evaluateProtocolCalculators(protocol, maxAnswers)[calc.id];

      for (const [label, res] of [['empty', emptyRes], ['min', minRes], ['max', maxRes]]) {
        assert.equal(typeof res.score, 'number', `${file} ${calc.id} (${label}): score must be number`);
        assert.equal(Number.isFinite(res.score) && !Number.isNaN(res.score), true, `${file} ${calc.id} (${label}): non-finite score`);
      }
      assert.equal(minRes.score, minScore, `${file} ${calc.id}: min score mismatch`);
      assert.equal(maxRes.score, maxScore, `${file} ${calc.id}: max score mismatch`);

      if (Array.isArray(calc.bands) && calc.bands.length > 0) {
        const sorted = [...calc.bands].sort((a, b) => a.minScore - b.minScore);
        const lowCap = sorted[0].minScore;
        const highCap = sorted[sorted.length - 1].maxScore;

        // Verify contiguous, non-overlapping coverage across [lowCap..highCap].
        for (let s = lowCap; s <= highCap; s += 1) {
          const hits = sorted.filter((b) => s >= b.minScore && s <= b.maxScore);
          assert.equal(hits.length, 1, `${file} ${calc.id}: score ${s} matched ${hits.length} bands`);
        }

        // Verify empty & min inputs map cleanly when inside band bounds.
        if (emptyRes.score >= lowCap && emptyRes.score <= highCap) {
          assert.ok(emptyRes.band, `${file} ${calc.id}: empty score ${emptyRes.score} failed to map to a band`);
        }
        if (minRes.score >= lowCap && minRes.score <= highCap) {
          assert.ok(minRes.band, `${file} ${calc.id}: min score ${minRes.score} failed to map to a band`);
        }
        // When max-triggering input stays inside the highest declared band cap, it must map cleanly.
        if (maxRes.score >= lowCap && maxRes.score <= highCap) {
          assert.ok(maxRes.band, `${file} ${calc.id}: max score ${maxRes.score} failed to map to a band`);
        }

        // Every declared band intersecting [minScore, maxScore] must be reachable via synthesized answers.
        for (const band of sorted) {
          const lo = Math.max(band.minScore, minScore);
          const hi = Math.min(band.maxScore, maxScore);
          if (lo <= hi) {
            const bandAns = solveCalculatorTarget(protocol, calc, { gte: lo, lte: hi });
            assert.ok(bandAns, `${file} ${calc.id}: band ${band.id} [${lo}..${hi}] unreachable`);
            const bandEval = evaluateProtocolCalculators(protocol, bandAns)[calc.id];
            assert.equal(bandEval.band?.id, band.id, `${file} ${calc.id}: expected band ${band.id}`);
          }
        }
      }
    }
  }

  assert.ok(calculatorCount >= 30);
});

test('all 55 v2 protocols have zero broken externalCatalogRefs and zero semantic mismatches', () => {
  const catalogIds = new Set((REFERENCES_CATALOG.references ?? []).map((entry) => entry.id));
  assert.ok(catalogIds.size > 0);

  for (const { file, protocol } of V2_PROTOCOLS) {
    for (const refId of protocol.externalCatalogRefs ?? []) {
      assert.equal(catalogIds.has(refId), true, `${file}: broken externalCatalogRef "${refId}"`);
    }

    const qMap = new Map((protocol.intakeQuestions ?? []).map((q) => [q.id, q]));
    const calcMap = new Map((protocol.clinicalCalculators ?? []).map((c) => [c.id, c]));

    const checkQuestionPred = (pred, loc) => {
      if (!pred?.questionId) return;
      const q = qMap.get(pred.questionId);
      assert.ok(q, `${file} ${loc}: unknown questionId "${pred.questionId}"`);

      if (q.type === 'boolean') {
        if (pred.equals !== undefined) {
          assert.equal(typeof pred.equals, 'boolean', `${file} ${loc}: boolean equals mismatch`);
        }
        if (pred.in !== undefined) {
          assert.ok(
            Array.isArray(pred.in) && pred.in.length > 0 && pred.in.every((v) => typeof v === 'boolean'),
            `${file} ${loc}: boolean in mismatch`,
          );
        }
        assert.equal(pred.includes, undefined, `${file} ${loc}: boolean cannot use includes`);
        assert.equal(pred.gte, undefined, `${file} ${loc}: boolean cannot use gte`);
        assert.equal(pred.lte, undefined, `${file} ${loc}: boolean cannot use lte`);
      } else if (q.type === 'single-select' || q.type === 'multi-select') {
        const optValues = new Set((q.options ?? []).map((o) => o.value));
        if (pred.equals !== undefined) {
          assert.equal(optValues.has(pred.equals), true, `${file} ${loc}: unknown option "${pred.equals}"`);
        }
        if (pred.includes !== undefined) {
          assert.equal(q.type, 'multi-select', `${file} ${loc}: includes requires multi-select`);
          assert.equal(optValues.has(pred.includes), true, `${file} ${loc}: unknown option "${pred.includes}"`);
        }
        if (pred.in !== undefined) {
          assert.ok(
            Array.isArray(pred.in) && pred.in.length > 0 && pred.in.some((v) => optValues.has(v)),
            `${file} ${loc}: no selectable option in ${JSON.stringify(pred.in)}`,
          );
        }
        assert.equal(pred.gte, undefined, `${file} ${loc}: select cannot use gte`);
        assert.equal(pred.lte, undefined, `${file} ${loc}: select cannot use lte`);
      } else if (q.type === 'number') {
        if (pred.equals !== undefined) {
          assert.equal(typeof pred.equals === 'number' && Number.isFinite(pred.equals), true, `${file} ${loc}: numeric equals`);
        }
        if (pred.in !== undefined) {
          assert.ok(
            Array.isArray(pred.in) && pred.in.length > 0 && pred.in.every((v) => typeof v === 'number' && Number.isFinite(v)),
            `${file} ${loc}: numeric in`,
          );
        }
        if (typeof pred.gte === 'number' && typeof pred.lte === 'number') {
          assert.ok(pred.gte <= pred.lte, `${file} ${loc}: gte > lte`);
        }
        assert.equal(pred.includes, undefined, `${file} ${loc}: number cannot use includes`);
      }
    };

    const checkCalculatorPred = (pred, loc) => {
      if (!pred?.calculatorId) return;
      const calc = calcMap.get(pred.calculatorId);
      assert.ok(calc, `${file} ${loc}: unknown calculatorId "${pred.calculatorId}"`);
      const { minScore, maxScore } = computeCalculatorScoreRange(protocol, calc);

      if (typeof pred.gte === 'number') {
        assert.ok(
          pred.gte >= minScore && pred.gte <= maxScore,
          `${file} ${loc}: calculator gte ${pred.gte} outside [${minScore}..${maxScore}]`,
        );
      }
      if (typeof pred.lte === 'number') {
        assert.ok(
          pred.lte >= minScore && pred.lte <= maxScore,
          `${file} ${loc}: calculator lte ${pred.lte} outside [${minScore}..${maxScore}]`,
        );
      }
      if (typeof pred.equals === 'number') {
        assert.ok(
          pred.equals >= minScore && pred.equals <= maxScore,
          `${file} ${loc}: calculator equals ${pred.equals} outside [${minScore}..${maxScore}]`,
        );
      }
      const reachable = solveCalculatorTarget(protocol, calc, pred);
      assert.ok(reachable, `${file} ${loc}: calculator target ${JSON.stringify(pred)} not achievable`);
    };

    (protocol.redFlags ?? []).forEach((rf, i) => checkQuestionPred(rf.when, `redFlags[${i}]`));
    (protocol.clinicalCalculators ?? []).forEach((calc, ci) => {
      (calc.items ?? []).forEach((item, ii) => checkQuestionPred(item.when, `clinicalCalculators[${ci}].items[${ii}]`));
    });
    (protocol.decisionTree ?? []).forEach((node, ni) => {
      for (const branchKey of ['all', 'any']) {
        (node.when?.[branchKey] ?? []).forEach((pred, pi) => {
          const loc = `decisionTree[${ni}].${branchKey}[${pi}]`;
          checkQuestionPred(pred, loc);
          checkCalculatorPred(pred, loc);
        });
      }
    });
  }
});
