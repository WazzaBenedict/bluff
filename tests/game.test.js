/* 執行：node --test tests/ */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../game.js');
const DATA = require('../questions.js');

/* 固定種子的亂數，測試才會每次一樣。 */
function seeded(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALL = DATA.cats.map((c) => c.key);
const NAMES = ['阿美', '小明', '小華', '大雄', '靜香', '胖虎', '小夫', '出木杉', '哆啦', '美環'];

function start(n, extra) {
  return B.newGame(Object.assign({
    names: NAMES.slice(0, n), laps: 1, timer: 0, cats: ALL,
    questions: DATA.questions, used: [], rnd: seeded(n * 7 + 1)
  }, extra));
}

/* 照正常流程把一回合走到指認之前。 */
function playToPick(state) {
  B.beginDeal(state);
  while (state.phase === 'deal') B.cardSeen(state);
  while (state.cur.spoke < state.cur.talk.length) B.nextSpeaker(state);
  B.beginPick(state);
}

test('題庫：格式正確、id 不重複、每類都夠玩', () => {
  const ids = new Set();
  const perCat = {};
  for (const q of DATA.questions) {
    assert.ok(/^[a-z]+\d+$/.test(q.id), `id 格式不對：${q.id}`);
    assert.ok(!ids.has(q.id), `id 重複：${q.id}`);
    ids.add(q.id);
    assert.ok(ALL.includes(q.c), `${q.id} 的類別不存在：${q.c}`);
    assert.ok(q.q && q.q.trim() === q.q, `${q.id} 題目是空的或前後有空白`);
    assert.ok(q.a && q.a.length >= 6, `${q.id} 答案太短`);
    assert.ok(q.a.length <= 80, `${q.id} 答案超過 80 字，內行人記不住（${q.a.length} 字）`);
    assert.ok(!/[“”"]/.test(q.a), `${q.id} 請用「」當引號`);
    perCat[q.c] = (perCat[q.c] || 0) + 1;
  }
  for (const cat of DATA.cats) {
    assert.ok(perCat[cat.key] >= 15, `${cat.name} 只有 ${perCat[cat.key] || 0} 題`);
    assert.ok(cat.tips.length >= 3, `${cat.name} 的瞎掰方向不到 3 個`);
  }
  assert.ok(DATA.questions.length >= 200, `題庫只有 ${DATA.questions.length} 題`);
});

test('題庫：題目本身不重複', () => {
  const seen = new Map();
  for (const q of DATA.questions) {
    assert.ok(!seen.has(q.q), `題目重複：${q.q}（${seen.get(q.q)} 和 ${q.id}）`);
    seen.set(q.q, q.id);
  }
});

test('開局：人數限制', () => {
  assert.throws(() => start(2));
  assert.throws(() => B.newGame({ names: new Array(11).fill('x'), laps: 1, cats: ALL, questions: DATA.questions }));
  assert.throws(() => start(4, { cats: [] }));
  assert.equal(start(3).players.length, 3);
  assert.equal(start(10).players.length, 10);
});

test('評審：每個人輪到的次數一樣，而且照座位順序', () => {
  for (let n = 3; n <= 10; n++) {
    for (const laps of [1, 2, 3]) {
      const state = start(n, { laps });
      assert.equal(state.judges.length, n * laps);
      const counts = new Array(n).fill(0);
      state.judges.forEach((j) => { counts[j] += 1; });
      assert.ok(counts.every((c) => c === laps));
      for (let i = 1; i < state.judges.length; i++) {
        assert.equal(state.judges[i], (state.judges[i - 1] + 1) % n);
      }
    }
  }
});

test('每回合：內行人只有一個、不是評審；發牌和發言都剛好涵蓋其他人', () => {
  for (let n = 3; n <= 10; n++) {
    const state = start(n, { laps: 2 });
    for (;;) {
      const cur = state.cur;
      const others = state.players.map((_, i) => i).filter((i) => i !== cur.judge);
      assert.deepEqual(cur.deal.slice().sort((a, b) => a - b), others);
      assert.deepEqual(cur.talk.slice().sort((a, b) => a - b), others);
      assert.ok(others.includes(cur.insider));
      const roles = state.players.map((_, i) => B.roleOf(state, i));
      assert.equal(roles.filter((r) => r === 'judge').length, 1);
      assert.equal(roles.filter((r) => r === 'insider').length, 1);
      assert.equal(roles.filter((r) => r === 'bluffer').length, n - 2);
      // 手機從評審的下一位開始，照座位順序傳
      cur.deal.forEach((p, k) => assert.equal(p, (cur.judge + 1 + k) % n));
      playToPick(state);
      B.pick(state, cur.talk[0]);
      B.showScore(state);
      if (B.isLastRound(state)) break;
      B.advance(state, seeded(state.round + 99));
    }
  }
});

test('計分：指認對，評審 +2、內行人 +1', () => {
  const state = start(5);
  const cur = state.cur;
  playToPick(state);
  B.pick(state, cur.insider);
  assert.equal(cur.result.correct, true);
  assert.equal(state.players[cur.judge].score, 2);
  assert.equal(state.players[cur.insider].score, 1);
  const total = state.players.reduce((sum, p) => sum + p.score, 0);
  assert.equal(total, 3);
  assert.equal(state.players[cur.judge].right, 1);
  assert.equal(state.players[cur.insider].believed, 1);
  assert.equal(state.phase, 'reveal');
});

test('計分：指認錯，只有被選中的唬爛仔 +2', () => {
  const state = start(5);
  const cur = state.cur;
  const bluffer = cur.deal.find((p) => p !== cur.insider);
  playToPick(state);
  B.pick(state, bluffer);
  assert.equal(cur.result.correct, false);
  state.players.forEach((p, i) => assert.equal(p.score, i === bluffer ? 2 : 0));
  assert.equal(state.players[bluffer].fooled, 1);
  assert.equal(state.players[cur.insider].doubted, 1);
});

test('流程：不能跳步驟，也不能指認評審', () => {
  const state = start(4);
  assert.throws(() => B.pick(state, state.cur.deal[0]));
  assert.throws(() => B.beginPick(state));
  assert.throws(() => B.cardSeen(state));
  B.beginDeal(state);
  assert.throws(() => B.swapQuestion(state), /不能換題/);
  assert.equal(B.dealTarget(state), state.cur.deal[0]);
  B.cardSeen(state);
  assert.equal(B.dealTarget(state), state.cur.deal[1]);
  while (state.phase === 'deal') B.cardSeen(state);
  assert.equal(state.phase, 'talk');
  assert.equal(B.dealTarget(state), null);
  B.beginPick(state);
  assert.throws(() => B.pick(state, state.cur.judge));
  assert.throws(() => B.advance(state));
  B.pick(state, state.cur.deal[0]);
  assert.throws(() => B.pick(state, state.cur.deal[0]));
  assert.throws(() => B.advance(state));
  B.showScore(state);
  B.advance(state);
  assert.equal(state.phase, 'intro');
  assert.equal(state.round, 1);
});

test('題目：一局內不重複，換題會拿到新的', () => {
  const state = start(10, { laps: 3 });
  const seen = new Set([state.cur.qid]);
  for (let i = 0; i < 20; i++) {
    B.swapQuestion(state);
    assert.ok(!seen.has(state.cur.qid), '換題拿到重複的題目');
    seen.add(state.cur.qid);
  }
  for (;;) {
    playToPick(state);
    B.pick(state, state.cur.talk[0]);
    B.showScore(state);
    if (B.isLastRound(state)) break;
    B.advance(state);
    assert.ok(!seen.has(state.cur.qid), '下一回合拿到重複的題目');
    seen.add(state.cur.qid);
  }
  B.advance(state);
  assert.equal(state.phase, 'final');
});

test('題目：只出選到的類別，玩過的排到最後', () => {
  const state = start(4, { cats: ['han'] });
  const byId = Object.fromEntries(DATA.questions.map((q) => [q.id, q]));
  assert.ok(state.deck.concat(state.played).every((id) => byId[id].c === 'han'));

  const han = DATA.questions.filter((q) => q.c === 'han').map((q) => q.id);
  const used = han.slice(0, han.length - 3);
  const built = B.buildDeck(DATA.questions, ['han'], used, seeded(5));
  assert.equal(built.fresh, 3);
  assert.equal(built.deck.length, han.length);
  assert.deepEqual(built.deck.slice(0, 3).sort(), han.slice(-3).sort());
});

test('題目：小題庫換到見底會重洗，不會壞掉', () => {
  const few = DATA.questions.slice(0, 3);
  const state = B.newGame({ names: NAMES.slice(0, 3), laps: 1, cats: ALL, questions: few, rnd: seeded(3) });
  for (let i = 0; i < 10; i++) {
    B.swapQuestion(state);
    assert.ok(few.some((q) => q.id === state.cur.qid));
  }
});

test('排名：同分同名次', () => {
  const state = start(4);
  [5, 3, 5, 0].forEach((score, i) => { state.players[i].score = score; });
  const rows = B.ranking(state);
  assert.deepEqual(rows.map((r) => r.rank), [1, 1, 3, 4]);
  assert.deepEqual(rows.map((r) => r.player), [0, 2, 1, 3]);
});

test('小獎：沒人達成就不頒，並列都列出來', () => {
  const state = start(4);
  assert.deepEqual(B.awards(state), { fooled: null, right: null, doubted: null });
  state.players[1].fooled = 2;
  state.players[3].fooled = 2;
  state.players[0].right = 1;
  const a = B.awards(state);
  assert.deepEqual(a.fooled, { count: 2, names: ['小明', '大雄'] });
  assert.deepEqual(a.right, { count: 1, names: ['阿美'] });
  assert.equal(a.doubted, null);
});

test('整局模擬：3 到 10 人各玩很多局，分數帳對得起來', () => {
  for (let n = 3; n <= 10; n++) {
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = seeded(n * 1000 + seed);
      const laps = 1 + (seed % 3);
      const state = B.newGame({ names: NAMES.slice(0, n), laps, timer: 0, cats: ALL, questions: DATA.questions, used: [], rnd });
      let expected = 0;
      let rounds = 0;
      while (state.phase !== 'final') {
        rounds += 1;
        if (rnd() < 0.3) B.swapQuestion(state);
        playToPick(state);
        const choice = state.cur.talk[Math.floor(rnd() * state.cur.talk.length)];
        B.pick(state, choice);
        expected += state.cur.result.correct ? 3 : 2;
        B.showScore(state);
        B.advance(state, rnd);
      }
      assert.equal(rounds, n * laps);
      assert.equal(state.players.reduce((sum, p) => sum + p.score, 0), expected);
      const tally = state.players.reduce((sum, p) => sum + p.right + p.fooled, 0);
      assert.equal(tally, rounds, '每回合剛好有一個人指認對或唬成功');
    }
  }
});

test('內行人是均勻隨機抽的，沒有偏向某個座位', () => {
  const n = 5;
  const counts = new Array(n).fill(0);
  let rounds = 0;
  const rnd = seeded(2026);
  for (let g = 0; g < 400; g++) {
    const state = B.newGame({ names: NAMES.slice(0, n), laps: 1, cats: ALL, questions: DATA.questions, used: [], rnd });
    for (;;) {
      counts[state.cur.insider] += 1;
      rounds += 1;
      playToPick(state);
      B.pick(state, state.cur.talk[0]);
      B.showScore(state);
      if (B.isLastRound(state)) break;
      B.advance(state, rnd);
    }
  }
  const expected = rounds / n;
  counts.forEach((c) => assert.ok(Math.abs(c - expected) < expected * 0.15, `偏差太大：${counts}`));
});

test('存檔：狀態是純 JSON，存下來再讀回去可以接著玩', () => {
  const state = start(4);
  B.beginDeal(state);
  B.cardSeen(state);
  const copy = JSON.parse(JSON.stringify(state));
  assert.deepEqual(copy, state);
  while (copy.phase === 'deal') B.cardSeen(copy);
  B.beginPick(copy);
  B.pick(copy, copy.cur.insider);
  assert.equal(copy.cur.result.correct, true);
});
