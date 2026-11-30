import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GRADE_UP, PITY, ESCAPE, POOL_TOTALS, RESET_BATCH,
  batchPatterns, batchPityPhase, buildEngine, solveEngine, runMC, campaignStats,
} from '../potential-engine.mjs';

const close = (actual, expected, tol = 1e-10) => assert.ok(
  Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`,
);
const stat = (id, min, price, name = 'STR') => ({ id, kind: 'stat', stat: name, min, price });
const config = (overrides = {}) => ({
  part: 'heart', level: 200, targetsU: [], targetsL: [],
  fee: 3, miracle: false, costs: { epic: 2, unique: 3, legend: 5 },
  itemPrice: 7, floorPrice: 100, autoExclude: false, resetBatch: RESET_BATCH, ...overrides,
});
const N = PITY.unique + 1;
const sorted = (patterns) => patterns.map(({ ups, carry, p }) => [ups, carry, p]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
// Truncated geometric P(first grade-up on reset t), with the guaranteed reset after cap failures.
const firstUp = (p, cap, start) => {
  const out = [];
  for (let t = 1; t <= cap - start + 1; t++) out.push(t === cap - start + 1 ? (1 - p) ** (t - 1) : (1 - p) ** (t - 1) * p);
  return out;
};

test('a triple reset judges pity on every reset and restarts the counter after a grade-up', () => {
  const p = .3;
  // Counter 107: the first reset is guaranteed, the other two start again from 0.
  const at107 = sorted(batchPatterns(107, p, 107));
  const expected107 = [[1, 2, (1 - p) ** 2], [2, 0, (1 - p) * p], [2, 1, p * (1 - p)], [3, 0, p * p]];
  assert.equal(at107.length, expected107.length);
  at107.forEach((row, i) => { assert.deepEqual(row.slice(0, 2), expected107[i].slice(0, 2)); close(row[2], expected107[i][2]); });
  // Counter 106: a failure reaches 107, so the second reset is guaranteed.
  const at106 = sorted(batchPatterns(106, p, 107));
  const expected106 = [[1, 1, (1 - p) * (1 - p)], [1, 2, p * (1 - p) ** 2], [2, 0, (1 - p) * p + p * (1 - p) * p], [2, 1, p * p * (1 - p)], [3, 0, p ** 3]];
  assert.equal(at106.length, expected106.length);
  at106.forEach((row, i) => { assert.deepEqual(row.slice(0, 2), expected106[i].slice(0, 2)); close(row[2], expected106[i][2]); });
  for (const counter of [0, 40, 41, 42]) close(batchPatterns(counter, p, 42).reduce((s, x) => s + x.p, 0), 1);
});

test('batched pity phases match the per-reset truncated geometric wait and carry the trailing resets', () => {
  for (const [p, cap] of [[GRADE_UP.epic, PITY.epic], [GRADE_UP.unique * 2, PITY.unique], [.4, 7]]) {
    for (const start of [0, 1, 2]) {
      const dist = firstUp(p, cap, start);
      // A single reset per batch reproduces the existing expected reset count.
      close(batchPityPhase(p, cap, start, 1).batches, dist.reduce((s, q, i) => s + q * (i + 1), 0));
      // Three resets per batch: the batch containing the first grade-up finishes its remaining
      // resets at the old grade; later grade-ups restart the carried counter again.
      const expected = new Map(); let batches = 0;
      dist.forEach((q, i) => {
        const t = i + 1, left = 3 * Math.ceil(t / 3) - t;
        batches += q * Math.ceil(t / 3);
        const tails = left === 0 ? [[1, 0, 1]] : left === 1 ? [[2, 0, p], [1, 1, 1 - p]]
          : [[3, 0, p * p], [2, 1, p * (1 - p)], [2, 0, (1 - p) * p], [1, 2, (1 - p) ** 2]];
        for (const [ups, carry, w] of tails) expected.set(`${ups}:${carry}`, (expected.get(`${ups}:${carry}`) || 0) + q * w);
      });
      const phase = batchPityPhase(p, cap, start);
      close(phase.batches, batches);
      assert.equal(phase.outcomes.length, expected.size);
      for (const o of phase.outcomes) close(o.p, expected.get(`${o.ups}:${o.carry}`));
    }
  }
  close(buildEngine(config()).epicRolls, 3 * batchPityPhase(GRADE_UP.epic, PITY.epic, 0).batches);
});

test('triple Legendary resets stop on the best of three and wait for any target in a batch', () => {
  const cfg = config({ targetsL: [stat('str36', 36, 1000)], floorPrice: 0 });
  const eng = buildEngine(cfg);
  const q = (12 / POOL_TOTALS.heart.legend) ** 3 * ESCAPE.line2 * ESCAPE.line3;
  const Q = 1 - (1 - q) ** 3;
  assert.equal(eng.legMode, 'B');
  close(eng.legend.Q, Q);
  close(eng.legend.cont.legend, 3 / Q);
  // Epic and Unique batches, then the u Legendary results of the grade-up batch each
  // carry a target with probability q before whole Legendary batches begin.
  const epic = batchPityPhase(eng.pE, PITY.epic, 0), unique = batchPityPhase(eng.pL, PITY.unique, 0);
  const wait = unique.outcomes.reduce((s, o) => s + o.p * (1 - q) ** o.ups * 3 / Q, 0);
  const round = eng.round(0);
  close(round.resets, 3 * epic.batches + 3 * unique.batches + wait);
  close(round.cost, 3 * epic.batches * 2 + 3 * unique.batches * 3 + wait * 5);
  close(round.rev, 970);
  const next = eng.roundDist(0);
  close(next.reduce((s, p) => s + p, 0), 1);
  for (const o of unique.outcomes) assert.ok(next[o.carry] > 0, 'trailing Unique resets carry into the next stack');
});

test('a Unique sale beside a Legendary grade-up is chosen only when it is worth the Legendary value', () => {
  // No Legendary target: a Legendary result is worth the floor price. At stack 107 the
  // first Unique reset is guaranteed, and the other two resets stay at Unique.
  for (const [unique, floor, keepsUnique] of [[500, 100, true], [50, 100, false]]) {
    const cfg = config({ targetsU: [stat('u12', 12, unique)], floorPrice: floor });
    const eng = buildEngine(cfg);
    assert.equal(eng.legMode, 'A');
    const qu = eng.uSt.q, pL = eng.pL, sell = unique * .97, fv = floor * .97;
    assert.ok(qu > 0 && qu < 1);
    const any = 1 - (1 - (1 - pL) * qu) ** 2;
    const uniqueRev = keepsUnique ? any * sell + (1 - any) * fv : fv;
    const epic = batchPityPhase(eng.pE, PITY.epic, 0);
    let rev = 0, cost = 3 * epic.batches * 2, resets = 3 * epic.batches;
    for (const o of epic.outcomes) {
      const sale = 1 - (1 - qu) ** o.ups;
      rev += o.p * (sale * sell + (1 - sale) * uniqueRev);
      cost += o.p * (1 - sale) * 3 * 3; resets += o.p * (1 - sale) * 3;
    }
    const round = eng.round(107);
    close(round.rev, rev); close(round.cost, cost); close(round.resets, resets);
    // The stack after the grade-up counts the Unique resets after the last grade-up.
    const next = eng.roundDist(107), stay = epic.outcomes.reduce((s, o) => s + o.p * (1 - (1 - qu) ** o.ups), 0);
    const carry = [pL, (1 - pL) * pL, (1 - pL) ** 2];
    for (let c = 0; c < 3; c++) {
      const mass = [0, 1, 2].reduce((s, e) => s + next[e * N + c], 0);
      close(mass, (1 - stay) * carry[c]);
    }
    close([0, 1, 2].reduce((s, e) => s + next[e * N + 107], 0), stay);
  }
});

test('triple-reset steady values are stationary for the carried Epic counter and Unique stack', () => {
  const eng = buildEngine(config({ targetsU: [stat('u12', 12, 500)], targetsL: [stat('str24', 24, 1000)] }));
  let pi = new Array(3 * N).fill(0); pi[0] = 1;
  for (let i = 0; i < 1500; i++) {
    const next = new Array(3 * N).fill(0);
    pi.forEach((m, s) => { if (m) eng.roundDist(s % N, Math.floor(s / N)).forEach((p, k) => { next[k] += m * p; }); });
    pi = next.map((x, s) => (x + pi[s]) / 2);
  }
  for (const metric of ['rev', 'cost', 'resets', 'profit'])
    close(eng.steady[metric], pi.reduce((sum, m, s) => sum + m * eng.round(s % N, Math.floor(s / N))[metric], 0), 1e-8);
});

test('triple-reset simulation is deterministic and agrees with the analytic round, steady and campaign values', () => {
  const cases = [
    config({ targetsU: [stat('u12', 12, 500)], targetsL: [stat('str24', 24, 1000)] }),
    config({ targetsU: [stat('u12', 12, 500)], targetsL: [stat('str24', 24, 1000), stat('str30', 30, 3000)], autoExclude: true }),
    config({ targetsU: [stat('u12', 12, 500)], targetsL: [stat('str24', 24, 200)], autoExclude: true }),
    config({ targetsU: [stat('u12', 12, 120)], floorPrice: 100 }),
    config({ targetsL: [stat('str36', 36, 1e6)], floorPrice: 0, prime: { on: true, cost: 10, fixedKey: 'STR' } }),
  ];
  assert.deepEqual(cases.map(cfg => solveEngine(cfg).legMode), ['B', 'B', 'C', 'A', 'P']);
  for (const cfg of cases) {
    const eng = solveEngine(cfg);
    for (const mode of ['independent', 'chain', 'campaign']) {
      const sampled = runMC(eng, cfg, 50, 20000, mode);
      assert.deepEqual(sampled, runMC(eng, cfg, 50, 20000, mode));
      assert.ok(sampled.p10 <= sampled.p50 && sampled.p50 <= sampled.p90);
      assert.equal(Object.values(sampled.tidCount).reduce((s, n) => s + n, 0), sampled.compRounds);
      const exact = mode === 'independent' ? eng.round(50) : mode === 'chain' ? eng.steady : campaignStats(eng, 50, cfg.itemPrice);
      close(sampled.avgResets, exact.resets, .035);
      close(sampled.avgProfit, exact.profit, .04);
      if (mode === 'campaign') close(sampled.avgRounds, exact.rounds, .035);
    }
  }
});

test('single resets keep the existing engine and invalid batch inputs fail explicitly', () => {
  const single = config({ targetsU: [stat('u12', 12, 500)], resetBatch: 1 });
  const { resetBatch, ...legacy } = single;
  const a = solveEngine(single), b = solveEngine(legacy);
  assert.equal(a.batch, 1);
  assert.deepEqual(a.steady, b.steady);
  assert.deepEqual(a.roundDist(30), b.roundDist(30));
  for (const bad of [0, 2, 4, '3', null]) assert.throws(() => solveEngine(config({ resetBatch: bad })), RangeError);
  const eng = buildEngine(config());
  for (const e of [-1, 3, .5]) {
    assert.throws(() => eng.round(0, e), RangeError);
    assert.throws(() => eng.roundDist(0, e), RangeError);
  }
  const alwaysSell = buildEngine(config({ targetsU: [stat('always', 0, 100)] }));
  assert.throws(() => campaignStats(alwaysSell, 1, 7), /종료되지/);
  assert.throws(() => runMC(alwaysSell, config(), 0, 10, 'campaign'), /종료되지/);
  assert.throws(() => runMC(eng, config(), 0, 10, 'independent', { maxRounds: 5 }), /예산/);
});
