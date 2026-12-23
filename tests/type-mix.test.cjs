const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/builder-model.js');
const S = require('../src/builder-scheduler.js');

function input(men = 6, women = 6, overrides = {}) {
  const players = Array.from({ length: men + women }, (_, i) => 'guest-2026-12-26-' + String(i + 1).padStart(2, '0'));
  const profiles = Object.fromEntries(players.map((id, i) => [id, { name: '선수' + (i + 1), gender: i < men ? 'male' : 'female', memberType: 'guest' }]));
  const availability = Object.fromEntries(players.map(id => [id, { from: 0, to: 6 }]));
  return { date: '2026-12-26', membershipPeriod: 'nov-2026-jan-2027', theme: 'club', players, profiles, fixedPlayerIds: [],
    quotas: Object.fromEntries(players.map(id => [id, 4])), availability, lockedPairs: [], allowPartnerRepeats: false, avoidConsecutiveRests: true, ...overrides };
}
const text = mixes => mixes.map(mix => [mix.men, mix.mixed, mix.women].join('/'));

test('only splits that use every personal quota are offered', () => {
  assert.deepEqual(text(M.typeMixes(input())), ['6/0/6', '5/2/5', '4/4/4', '3/6/3', '2/8/2', '1/10/1', '0/12/0']);
  // 5 men / 7 women: 20 and 28 slots.
  assert.deepEqual(text(M.typeMixes(input(5, 7))), ['5/0/7', '4/2/6', '3/4/5', '2/6/4', '1/8/3', '0/10/2']);
  assert.deepEqual(M.typeMixes(input(6, 6, { allowFixedUnevenDoubles: true })), []);
});

test('chosen split is met exactly with early leavers and locked pairs', () => {
  const data = input();
  data.availability[data.players[2]].to = 5; data.availability[data.players[8]].to = 5;
  data.lockedPairs = [{ players: [data.players[0], data.players[6]], games: 1 }];
  for (const mixed of [2, 4, 8]) {
    const doc = S.generate({ ...data, mixedMatches: mixed }, { budgetMs: 8000, maxCandidates: 3 });
    M.validateDocument(doc);
    assert.equal(M.summary(doc).types['혼복'], mixed);
    assert.equal(M.summary(doc).types['남복'], (24 - mixed * 2) / 4);
    // Generation-only setting: the saved schedule keeps its existing fields.
    assert.equal(Object.hasOwn(doc, 'mixedMatches'), false);
  }
});

test('automatic stays available and impossible choices are explained', () => {
  M.validateDocument(S.generate({ ...input(), mixedMatches: null }, { budgetMs: 8000, maxCandidates: 1 }));
  assert.throws(() => S.generate({ ...input(), mixedMatches: 3 }), /경기 종류 비율/);
  // A locked mixed pair cannot be honoured when no 혼복 is requested.
  const data = input(); data.lockedPairs = [{ players: [data.players[0], data.players[6]], games: 1 }];
  assert.throws(() => S.generate({ ...data, mixedMatches: 0 }, { budgetMs: 1500 }), /경기 종류 비율/);
});
