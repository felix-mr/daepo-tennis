const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/builder-model.js');
const S = require('../src/builder-scheduler.js');

function seed(n) { return () => ((n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296); }
// 5 men, 7 women, one mixed locked pair: the shape where one woman used to get 0 혼복 / 4 여복.
function input() {
  const genders = ['male', 'male', 'male', 'male', 'male', 'female', 'female', 'female', 'female', 'female', 'female', 'female'];
  const players = genders.map((_, i) => 'guest-2026-12-12-' + String(i + 1).padStart(2, '0'));
  const profiles = Object.fromEntries(players.map((id, i) => [id, { name: '선수' + (i + 1), gender: genders[i], memberType: 'guest' }]));
  const availability = Object.fromEntries(players.map(id => [id, { from: 0, to: 6 }]));
  availability[players[1]].to = 5; availability[players[4]].to = 5; availability[players[6]].to = 5; availability[players[7]].from = 1;
  return { date: '2026-12-12', membershipPeriod: 'nov-2026-jan-2027', theme: 'club', players, profiles, fixedPlayerIds: [],
    quotas: Object.fromEntries(players.map(id => [id, 4])), availability,
    lockedPairs: [{ players: [players[1], players[6]], games: 2 }], allowPartnerRepeats: false, avoidConsecutiveRests: true };
}
const roundsOf = doc => Array.from({ length: 6 }, (_, r) => [1, 2].flatMap(f => {
  const m = doc.matches['r' + (r + 1) + '-f' + f];
  return m ? [m.teamA, m.teamB] : [[], []];
}));
const moves = rounds => {
  const last = {}, count = {};
  rounds.forEach(row => row.forEach((team, i) => team.forEach(id => {
    const floor = i < 2 ? 0 : 1;
    if (id in last && last[id] !== floor) count[id] = (count[id] || 0) + 1;
    last[id] = floor;
  })));
  return Object.values(count);
};

test('type imbalance is zero for an even mix and grows when one player is skewed', () => {
  const doc = S.generate(input(), { random: seed(5), budgetMs: 4000, maxCandidates: 4 });
  M.validateDocument(doc);
  assert.equal(doc.quality.typeImbalance, S.typeImbalance(doc));
  const people = { m1: 'male', m2: 'male', a: 'female', b: 'female', w1: 'female', w2: 'female' };
  const make = list => ({ players: Object.keys(people), profiles: Object.fromEntries(Object.entries(people).map(([id, gender]) => [id, { gender }])),
    availability: Object.fromEntries(Object.keys(people).map(id => [id, { from: 0, to: 6 }])),
    matches: Object.fromEntries(list.map(([A, B], i) => ['r' + (i + 1) + '-f1', { round: i + 1, floor: 1, teamA: A, teamB: B }])) });
  // Every woman plays exactly one 혼복: perfectly even.
  assert.equal(S.typeImbalance(make([[['a', 'm1'], ['w1', 'm2']], [['b', 'm1'], ['w2', 'm2']]])), 0);
  // a and b get 혼복+여복, w1/w2 only 여복: share 1/3, (1-2/3)²·2 + (0-1/3)²·2 = 4/9.
  assert.equal(S.typeImbalance(make([[['a', 'm1'], ['b', 'm2']], [['a', 'b'], ['w1', 'w2']]])), 0.444);
});

test('better prefers a more even 남복/여복/혼복 mix only after earlier priorities tie', () => {
  const base = { unevenDoubles: 0, avoidableLongRuns: 0, opponentExcess: 0, historyDiversityCost: 10, floorChanges: 5 };
  assert.ok(S.better({ ...base, typeImbalance: 1, historyDiversityCost: 50 }, { ...base, typeImbalance: 3 }));
  assert.ok(!S.better({ ...base, typeImbalance: 0, avoidableLongRuns: 1 }, { ...base, typeImbalance: 9 }));
  // Saved previews from before this field existed still compare on the remaining keys.
  assert.ok(S.better({ ...base, historyDiversityCost: 9 }, { ...base, typeImbalance: 0 }));
});

test('floor optimization keeps every matchup, respects the move limit and never adds moves', () => {
  for (const n of [2, 9, 21]) {
    const doc = S.generate(input(), { random: seed(n), budgetMs: 4000, maxCandidates: 1 });
    const rounds = roundsOf(doc);
    // Scramble court order, then let the optimizer recover a layout.
    const scrambled = rounds.map((row, r) => r % 2 ? [row[2], row[3], row[0], row[1]] : row);
    const best = S.optimizeFloors(scrambled);
    const total = list => moves(list).reduce((a, b) => a + b, 0);
    assert.ok(Math.max(0, ...moves(rounds)) <= 2);
    assert.ok(Math.max(0, ...moves(best)) <= 2);
    assert.ok(total(best) <= total(rounds));
    assert.ok(total(S.optimizeFloors(rounds)) <= total(rounds));
    best.forEach((row, r) => assert.deepEqual(new Set(row.map(team => M.key(team))), new Set(rounds[r].map(team => M.key(team)))));
  }
});

test('generated drafts for the 5M/7W shape stay valid with the new balance term', () => {
  for (const n of [1, 4]) {
    const doc = S.generate(input(), { random: seed(n), budgetMs: 4000, maxCandidates: 12 });
    M.validateDocument(doc);
    assert.ok(Number.isFinite(doc.quality.typeImbalance));
  }
});
