const builderScheduler = (() => {
  const M = typeof builderModel !== 'undefined' ? builderModel : require('./builder-model.js');
  const H = typeof builderHistory !== 'undefined' ? builderHistory : require('./builder-history.js');
  // First/second encounters keep their old cost. From the third onward
  // concentrate the soft penalty on individuals repeatedly facing each other.
  // Forced two-woman mixed matchups retain the previous marginal cost.
  function rematchCost(prior, forcedMixed) {
    return prior + (forcedMixed || prior < 2 ? 0 : (prior - 1) * (prior + 3));
  }
  // Personal match-type balance. Within each gender, compare everyone's 혼복
  // count with their fair share of that gender's mixed slots (weighted by
  // their own number of games). For men the complement is 남복, for women 여복,
  // so one number captures the 남복/여복/혼복 mix. Zero means perfectly even.
  function typeImbalance(doc) {
    const rows = M.summary(doc).rows;
    let total = 0;
    for (const gender of ['male', 'female']) {
      const ids = doc.players.filter(id => doc.profiles[id].gender === gender && rows[id].games);
      const games = ids.reduce((n, id) => n + rows[id].games, 0);
      if (!games) continue;
      const share = ids.reduce((n, id) => n + rows[id].mixed, 0) / games;
      for (const id of ids) total += (rows[id].mixed - rows[id].games * share) ** 2;
    }
    return Math.round(total * 1000) / 1000;
  }
  // Courts within a round are interchangeable for pairings, so the floor
  // layout can be optimized exactly afterwards: at most 2^6 orientations.
  // Keeps the per-person move limit and returns the input when it is already best.
  function optimizeFloors(rounds, limit = 2) {
    const moves = order => {
      const last = {}, count = {};
      order.forEach(row => row.forEach((team, i) => team.forEach(id => {
        const floor = i < 2 ? 0 : 1;
        if (Object.hasOwn(last, id) && last[id] !== floor) count[id] = (count[id] || 0) + 1;
        last[id] = floor;
      })));
      const values = Object.values(count);
      return { total: values.reduce((a, b) => a + b, 0), max: values.reduce((a, b) => Math.max(a, b), 0) };
    };
    const active = rounds.map((row, r) => row.some(team => team.length) ? r : -1).filter(r => r >= 0);
    let best = rounds, bestMoves = moves(rounds);
    if (bestMoves.max > limit) bestMoves = { total: Infinity, max: Infinity };
    for (let mask = 1; mask < 1 << active.length; mask++) {
      const order = rounds.map(row => row);
      active.forEach((r, bit) => { if (mask & (1 << bit)) order[r] = [rounds[r][2], rounds[r][3], rounds[r][0], rounds[r][1]]; });
      const value = moves(order);
      if (value.max <= limit && value.total < bestMoves.total) { best = order; bestMoves = value; }
    }
    return best;
  }
  // A lower tuple is better: minimize opt-in unequal courts first, then
  // avoidable long runs, excess same-day opponent meetings, personal 남복/여복/혼복
  // balance, recent diversity, and floor changes.
  function quality(doc, history = H.analyze(doc, doc.history)) {
    let unevenDoubles = 0, longRuns = 0, forcedLongRuns = 0, floorChanges = 0, diversity = 0, opponentExcess = 0;
    const mixed = {}, partners = new Map(), opponents = new Map();
    const forcedMixedKey = M.forcedMixedOpponentKey(doc);
    for (const id of doc.players) {
      const plan = doc.floorPlan[id], window = M.effectiveWindow(doc, id);
      const runs = bits => [0, 1, 2, 3].reduce((n, r) => n + Number(bits.slice(r, r + 3).every(Boolean)), 0);
      const actual = runs(plan);
      let minimum = 6;
      for (let mask = 0; mask < 64; mask++) {
        const bits = Array.from({length: 6}, (_, r) => Number(!!(mask & (1 << r))));
        if (bits.reduce((a,b) => a+b, 0) !== doc.quotas[id] || bits.some((b,r) => b && (r < window.from || r >= window.to))) continue;
        if (doc.avoidConsecutiveRests && [0,1,2,3,4].some(r => r >= window.from && r+1 < window.to && !bits[r] && !bits[r+1])) continue;
        minimum = Math.min(minimum, runs(bits));
      }
      forcedLongRuns += Math.min(actual, minimum);
      longRuns += Math.max(0, actual - minimum);
      const floors = plan.filter(Boolean);
      floorChanges += floors.reduce((n,f,i) => n + Number(i > 0 && floors[i-1] !== f), 0);
    }
    for (const match of Object.values(doc.matches)) {
      if (M.type(match.teamA, match.teamB, doc.profiles, doc) === '잡복') unevenDoubles++;
      for (const pair of [match.teamA, match.teamB]) {
        const k = M.key(pair), prior = partners.get(k) || 0;
        diversity += (history.partner[k] || 0) * 8 + prior * 3;
        partners.set(k, prior + 1);
      }
      for (const a of match.teamA) for (const b of match.teamB) {
        const k = M.key([a,b]), prior = opponents.get(k) || 0;
        if (prior >= 2 && k !== forcedMixedKey) opponentExcess++;
        diversity += (history.opponent[k] || 0) * 4 + rematchCost(prior, k === forcedMixedKey);
        opponents.set(k, prior + 1);
      }
      if (M.type(match.teamA, match.teamB, doc.profiles) === '혼복') for (const id of [...match.teamA,...match.teamB]) {
        diversity += (history.mixed[id] || 0) * 2 + (mixed[id] || 0) * 0.5;
        mixed[id] = (mixed[id] || 0) + 1;
      }
    }
    return { unevenDoubles, avoidableLongRuns: longRuns, forcedLongRuns, opponentExcess, typeImbalance: typeImbalance(doc), historyDiversityCost: Math.round(diversity*1000)/1000, floorChanges };
  }
  function better(a, b) {
    if (!b) return true;
    if ((a.unevenDoubles || 0) !== (b.unevenDoubles || 0)) return (a.unevenDoubles || 0) < (b.unevenDoubles || 0);
    if (a.avoidableLongRuns !== b.avoidableLongRuns) return a.avoidableLongRuns < b.avoidableLongRuns;
    if ((a.opponentExcess || 0) !== (b.opponentExcess || 0)) return (a.opponentExcess || 0) < (b.opponentExcess || 0);
    // Older saved qualities have no typeImbalance; treat them as unknown, not as perfect.
    if (Number.isFinite(a.typeImbalance) && Number.isFinite(b.typeImbalance) && Math.abs(a.typeImbalance - b.typeImbalance) > 1e-9) return a.typeImbalance < b.typeImbalance;
    return a.historyDiversityCost < b.historyDiversityCost
      || (a.historyDiversityCost === b.historyDiversityCost && a.floorChanges < b.floorChanges);
  }
  function shuffle(list, random) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
  }
  function pairings(ids) {
    if (!ids.length) return [[]];
    const first = ids[0], out = [];
    for (let i = 1; i < ids.length; i++) {
      for (const tail of pairings(ids.slice(1).filter((_, j) => j !== i - 1))) out.push([[first, ids[i]], ...tail]);
    }
    return out;
  }
  function covers(ids, input, forcedPairs) {
    const out = [], seen = new Set();
    function legal(a, b) {
      const kind = M.type(a, b, input.profiles, input);
      if (!kind) return false;
      return true;
    }
    const forcedIds = new Set(forcedPairs.flat());
    for (const tail of pairings(ids.filter(id => !forcedIds.has(id)))) {
      const pairs = [...forcedPairs, ...tail];
      const groups = ids.length === 4 ? [[[0, 1]]] : [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];
      for (const groupsOfMatches of groups) {
        if (!groupsOfMatches.every(([a, b]) => legal(pairs[a], pairs[b]))) continue;
        const teams = groupsOfMatches.flatMap(([a, b]) => [pairs[a], pairs[b]]);
        const signature = teams.map(M.key).join('/');
        if (seen.has(signature)) continue;
        seen.add(signature);
        if (ids.length === 4) { out.push([...teams, [], []], [[], [], ...teams]); }
        else { out.push(teams, [...teams.slice(2), ...teams.slice(0, 2)]); }
      }
    }
    return out;
  }
  function capacityVectors(total, courts, random) {
    const out = [];
    function visit(row, remaining) {
      if (row.length === 6) { if (remaining === 0) out.push(row); return; }
      for (let n = 0; n <= courts; n++) {
        if (n <= remaining && remaining - n <= (5 - row.length) * courts) visit([...row, n], remaining - n);
      }
    }
    visit([], total);
    return shuffle(out, random);
  }
  function generate(raw, options = {}) {
    const input = M.validateInput(structuredClone(raw));
    const history = H.analyze(input, raw.history);
    const forcedMixedKey = M.forcedMixedOpponentKey(input);
    const random = options.random || Math.random, budget = options.budgetMs || 3500;
    const clock = options.clock || (() => Date.now()), deadline = clock() + budget;
    const ids = input.players, slots = ids.reduce((n, id) => n + input.quotas[id], 0);
    const targets = M.lockedTargets(input), limits = M.repeatLimits(input);
    const saturatedPairs = input.lockedPairs.filter(entry => entry.players.some(id => input.quotas[id] === targets.get(M.key(entry.players))));
    const coupledGroups = input.lockedPairs.map(entry => {
      const gender = input.profiles[entry.players[0]].gender;
      const pool = input.players.filter(id => input.profiles[id].gender === gender);
      return { ids: !input.allowFixedUnevenDoubles && input.profiles[entry.players[1]].gender === gender && pool.length === 4 ? pool : entry.players, count: targets.get(M.key(entry.players)) };
    });
    const vectors = capacityVectors(slots / 4, Math.min(2, Math.floor(ids.length / 4)), random);
    // Optional exact 혼복 count (남복/여복 follow from the quotas). Like history,
    // this steers generation only and is not part of the saved schedule.
    const mixedTarget = Number.isInteger(raw.mixedMatches) ? raw.mixedMatches : null;
    if (mixedTarget !== null && !M.typeMixes(input).some(mix => mix.mixed === mixedTarget)) throw Error('선택한 경기 종류 비율은 현재 참석자·경기 수로 만들 수 없어요. 비율을 다시 선택해 주세요.');
    // 혼복 courts possible in one round, from its number of players and women.
    const mixedRange = (size, women) => {
      const men = size - women;
      if (women % 2) return [0, 0];
      if (women % 4) return [1, 1];
      return [0, size === 8 && women === 4 && men === 4 ? 2 : 0];
    };
    let nodes = 0, timedOut = false;
    const coverCache = new Map();
    const getCovers = active => {
      const key = [...active].sort().join('/');
      if (!coverCache.has(key)) {
        const required = saturatedPairs.filter(entry => entry.players.some(id => input.quotas[id] === targets.get(M.key(entry.players)) && active.includes(id)));
        coverCache.set(key, required.some(entry => entry.players.some(id => !active.includes(id))) ? [] : covers([...active].sort(), input, required.map(entry => entry.players)));
      }
      return coverCache.get(key);
    };
    function arrange(activeRows) {
      const partnerCounts = new Map(), lastFloor = {}, moves = {}, mixed = {}, kinds = {}, opponents = new Map();
      const output = []; let arrangementNodes = 0, mixedCourts = 0;
      const ranges = activeRows.map(row => mixedRange(row.length, row.filter(id => input.profiles[id].gender === 'female').length));
      const later = r => ranges.slice(r).reduce(([lo, hi], [a, b]) => [lo + a, hi + b], [0, 0]);
      const reachable = (r, count) => { const [lo, hi] = later(r); return count + lo <= mixedTarget && mixedTarget <= count + hi; };
      if (mixedTarget !== null && !reachable(0, 0)) return null;
      function round(r) {
        if (clock() >= deadline) { timedOut = true; return null; }
        if (++arrangementNodes > 250) return null;
        if (r === 6) {
          if ([...targets].some(([pair, count]) => (partnerCounts.get(pair) || 0) !== count)) return null;
          return output.map(row => row.map(pair => [...pair]));
        }
        if (!activeRows[r].length) { output.push([[], [], [], []]); const found = round(r + 1); output.pop(); return found; }
        const candidates = [];
        for (const teams of getCovers(activeRows[r])) {
          let cost = random() * 6, uneven = 0, excess = 0, mixedNow = 0, valid = true;
          for (let floor = 0; floor < 2 && valid; floor++) {
            const a = teams[floor * 2], b = teams[floor * 2 + 1];
            if (!a.length) continue;
            const kind = M.type(a, b, input.profiles, input);
            if (kind === '잡복') uneven++;
            if (kind === '혼복') mixedNow++;
            for (const pair of [a, b]) {
              const previous = partnerCounts.get(M.key(pair)) || 0;
              if (previous && !input.allowPartnerRepeats && !(limits.has(M.key(pair)) && previous < limits.get(M.key(pair)))) { valid = false; break; }
              const wanted = targets.get(M.key(pair));
              if (wanted !== undefined && previous >= wanted) { valid = false; break; }
              cost += wanted !== undefined ? -40 : previous * 90;
              cost += (history.partner[M.key(pair)] || 0) * 20;
            }
            for (const id of [...a, ...b]) {
              const change = Object.hasOwn(lastFloor, id) && lastFloor[id] !== floor ? 1 : 0;
              if ((moves[id] || 0) + change > 2) { valid = false; break; }
              cost += change * 12;
              if (kind === '혼복') cost += (mixed[id] || 0) * 9 + (history.mixed[id] || 0) * 5;
              // Same-day type repeats (e.g. a fourth 여복 while 혼복 is still 0).
              else if (kind !== '잡복') cost += (kinds[id]?.[kind] || 0) * 9;
            }
            for (const p of a) for (const q of b) {
              const k = M.key([p,q]);
              const prior = opponents.get(k) || 0;
              if (prior >= 2 && k !== forcedMixedKey) excess++;
              cost += rematchCost(prior, k === forcedMixedKey) * 2 + (history.opponent[k] || 0) * 10;
            }
          }
          if (valid && mixedTarget !== null && !reachable(r + 1, mixedCourts + mixedNow)) valid = false;
          if (valid && input.lockedPairs.some(entry => {
            const k = M.key(entry.players), used = partnerCounts.get(k) || 0;
            const playsNow = teams.some(pair => pair.length && M.key(pair) === k) ? 1 : 0;
            const possibleLater = activeRows.slice(r + 1).filter(row => entry.players.every(id => row.includes(id))).length;
            return used + playsNow > targets.get(k) || used + playsNow + possibleLater < targets.get(k);
          })) valid = false;
          if (valid) candidates.push({ teams, cost, uneven, excess, mixedNow });
        }
        candidates.sort((a, b) => a.uneven - b.uneven || a.excess - b.excess || a.cost - b.cost);
        for (const { teams, mixedNow } of candidates.slice(0, 18)) {
          nodes++; mixedCourts += mixedNow;
          const before = { floor: { ...lastFloor }, moves: { ...moves }, mixed: { ...mixed }, kinds: structuredClone(kinds) };
          const changedPairs = [], changedOpponents = [];
          for (let floor = 0; floor < 2; floor++) {
            const a = teams[floor * 2], b = teams[floor * 2 + 1];
            if (!a.length) continue;
            const kind = M.type(a, b, input.profiles, input);
            for (const pair of [a, b]) { const k = M.key(pair); partnerCounts.set(k, (partnerCounts.get(k) || 0) + 1); changedPairs.push(k); }
            for (const id of [...a, ...b]) {
              moves[id] = (moves[id] || 0) + (Object.hasOwn(lastFloor, id) && lastFloor[id] !== floor ? 1 : 0);
              lastFloor[id] = floor;
              if (kind === '혼복') mixed[id] = (mixed[id] || 0) + 1;
              kinds[id] = { ...kinds[id], [kind]: (kinds[id]?.[kind] || 0) + 1 };
            }
            for (const p of a) for (const q of b) { const k = M.key([p, q]); opponents.set(k, (opponents.get(k) || 0) + 1); changedOpponents.push(k); }
          }
          output.push(teams);
          const found = round(r + 1);
          output.pop();
          if (found) return found;
          mixedCourts -= mixedNow;
          for (const object of [lastFloor, moves, mixed, kinds]) for (const k of Object.keys(object)) delete object[k];
          Object.assign(lastFloor, before.floor); Object.assign(moves, before.moves); Object.assign(mixed, before.mixed); Object.assign(kinds, before.kinds);
          for (const k of changedPairs) partnerCounts.set(k, partnerCounts.get(k) - 1);
          for (const k of changedOpponents) opponents.set(k, opponents.get(k) - 1);
          if (timedOut) return null;
        }
        return null;
      }
      return round(0);
    }
    const run = () => {
      for (const vector of shuffle(vectors, random)) {
        if (clock() >= deadline) { timedOut = true; break; }
        const capacities = vector.map(n => n * 4), patterns = {};
        for (const id of ids) {
          const window = M.effectiveWindow(input, id);
          const forced = window.to - window.from === input.quotas[id] || input.lockedPairs.some(entry => {
            if (!entry.players.includes(id) || targets.get(M.key(entry.players)) !== input.quotas[id]) return false;
            const peer = entry.players.find(p => p !== id), other = input.availability[peer];
            return Math.min(window.to, other.to) - Math.max(window.from, other.from) === input.quotas[id];
          });
          patterns[id] = [];
          for (let mask = 0; mask < 64; mask++) {
            const bits = Array.from({ length: 6 }, (_, r) => Number(!!(mask & (1 << r))));
            if (bits.reduce((a, b) => a + b, 0) !== input.quotas[id] || bits.some((value, r) => value && (r < window.from || r >= window.to || !capacities[r]))) continue;
            if (input.quotas[id] < 5 && !forced && [0, 1, 2].some(r => bits.slice(r, r + 4).every(Boolean))) continue;
            if (input.avoidConsecutiveRests && Array.from({ length: 5 }, (_, r) => r).some(r => r >= window.from && r + 1 < window.to && !bits[r] && !bits[r + 1])) continue;
            patterns[id].push(bits);
          }
        }
        if (ids.some(id => !patterns[id].length)) continue;
        const weight = id => coupledGroups.reduce((n, group) => n + (group.ids.includes(id) ? group.count : 0), 0);
        const ordered = shuffle(ids, random).sort((a, b) => patterns[a].length - patterns[b].length || weight(b) - weight(a));
        const active = Array.from({ length: 6 }, () => []), femaleCounts = Array(6).fill(0);
        let assignmentNodes = 0;
        function assign(index) {
          if (clock() >= deadline) { timedOut = true; return null; }
          if (++assignmentNodes > 12000) return null;
          if (index === ids.length) {
            if (active.some((row, r) => row.length !== capacities[r] || (!input.allowFixedUnevenDoubles && femaleCounts[r] % 2))) return null;
            return arrange(active);
          }
          const id = ordered[index], female = input.profiles[id].gender === 'female';
          // Explore lower-fatigue attendance patterns first; randomize ties
          // so repeated complete searches still compare different feasible draws.
          const burden = bits => [0,1,2,3].reduce((n,r) => n + Number(bits.slice(r,r+3).every(Boolean)), 0);
          const candidatePatterns = shuffle(patterns[id], random);
          if (result) candidatePatterns.sort((a,b) => burden(a)-burden(b));
          for (const pattern of candidatePatterns) {
            if (pattern.some((value, r) => active[r].length + value > capacities[r])) continue;
            for (let r = 0; r < 6; r++) if (pattern[r]) { active[r].push(id); femaleCounts[r] += Number(female); }
            const remaining = ordered.slice(index + 1);
            const pairPossible = coupledGroups.every(group => {
              if (!group.ids.every(p => ordered.slice(0, index + 1).includes(p))) return true;
              return active.filter(row => group.ids.every(p => row.includes(p))).length >= group.count;
            });
            const possible = pairPossible && active.every((row, r) => row.length + remaining.filter(p => patterns[p].some(bits => bits[r])).length >= capacities[r]);
            const found = possible ? assign(index + 1) : null;
            for (let r = 0; r < 6; r++) if (pattern[r]) { active[r].pop(); femaleCounts[r] -= Number(female); }
            if (found) return found;
            if (timedOut) return null;
          }
          return null;
        }
        const rounds = assign(0);
        if (rounds) return M.documentOf(input, optimizeFloors(rounds));
      }
      return null;
    };
    let result = null, bestQuality = null, candidates = 0;
    const maxCandidates = Math.max(1, Math.min(64, options.maxCandidates ?? (mixedTarget === null ? 24 : 64)));
    const seen = new Set();
    while (candidates < maxCandidates && clock() < deadline) {
      const candidate = run();
      if (candidate) {
        candidates++;
        const signature = JSON.stringify(candidate.matches);
        if (!seen.has(signature)) {
          seen.add(signature);
          const score = quality(candidate, history);
          if (better(score, bestQuality)) { result = candidate; bestQuality = score; }
        }
      }
      if (!vectors.length || timedOut) break;
    }
    if (!result && mixedTarget !== null) throw Error('선택한 경기 종류 비율로는 대진을 찾지 못했어요. 비율을 자동으로 바꾸거나 고정 페어·참석 시간·휴식 조건을 조정해 주세요.');
    if (!result) throw Error(timedOut ? '시간 안에 조건에 맞는 대진을 찾지 못했어요. 다시 만들거나 경기 수·휴식 조건을 조정해 주세요.' : '참석 시간·경기 수·성별 구성을 확인해 주세요. 이 조건으로 대진을 찾지 못했습니다.');
    result.searchNodes = nodes;
    result.quality = { ...bestQuality, candidates: seen.size, attemptedCandidates: candidates, timedOut,
      historyCoverage: history.coverage,
      note: '시간 제한 안에서 찾은 유효 대진을 비교했습니다. 연속 출전 최소치·전역 최적해를 보장하지 않습니다.' };
    return result;
  }
  return { generate, quality, better, typeImbalance, optimizeFloors };
})();
if (typeof module !== 'undefined') module.exports = builderScheduler;
