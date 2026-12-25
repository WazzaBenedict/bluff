/*
 * 遊戲規則本體：不碰畫面，只管狀態。瀏覽器和 Node 測試都載入這一支。
 *
 * 一局的流程（state.phase）：
 *   intro  公布題目、可換題
 *   deal   手機傳一圈，每人偷看自己的身分
 *   talk   輪流解釋
 *   pick   評審指認
 *   reveal 揭曉
 *   score  本回合後的排名
 *   final  全部回合結束
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Bluff = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MIN_PLAYERS = 3;
  var MAX_PLAYERS = 10;
  var POINTS = { judgeRight: 2, insiderBelieved: 1, blufferPicked: 2 };

  function shuffle(list, rnd) {
    var out = list.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rnd() * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }

  /* 沒玩過的題目排前面，玩過的墊在後面，真的不夠才會重複。 */
  function buildDeck(questions, cats, used, rnd) {
    var fresh = [], stale = [];
    questions.forEach(function (q) {
      if (cats.indexOf(q.c) === -1) return;
      (used.indexOf(q.id) === -1 ? fresh : stale).push(q.id);
    });
    return { deck: shuffle(fresh, rnd).concat(shuffle(stale, rnd)), fresh: fresh.length };
  }

  function newGame(opts) {
    var rnd = opts.rnd || Math.random;
    var names = opts.names;
    if (names.length < MIN_PLAYERS || names.length > MAX_PLAYERS) {
      throw new Error('玩家人數要在 ' + MIN_PLAYERS + ' 到 ' + MAX_PLAYERS + ' 人之間');
    }
    var built = buildDeck(opts.questions, opts.cats, opts.used || [], rnd);
    if (!built.deck.length) throw new Error('至少要選一個有題目的類別');

    var n = names.length;
    var first = Math.floor(rnd() * n);
    var judges = [];
    for (var lap = 0; lap < opts.laps; lap++) {
      for (var i = 0; i < n; i++) judges.push((first + i) % n);
    }
    var state = {
      v: 1,
      players: names.map(function (name) {
        return { name: name, score: 0, right: 0, fooled: 0, believed: 0, doubted: 0 };
      }),
      judges: judges,
      round: -1,
      timer: opts.timer || 0,
      cats: opts.cats.slice(),
      deck: built.deck,
      played: [],
      phase: 'intro',
      cur: null
    };
    startRound(state, rnd);
    return state;
  }

  function draw(state) {
    if (!state.deck.length) {
      // 換題換到整副牌見底：把這局出過的題目收回來重洗。
      state.deck = state.played.slice();
      state.played = [];
    }
    var id = state.deck.shift();
    state.played.push(id);
    return id;
  }

  function startRound(state, rnd) {
    rnd = rnd || Math.random;
    state.round += 1;
    var n = state.players.length;
    var judge = state.judges[state.round];
    var seats = [];
    for (var k = 1; k < n; k++) seats.push((judge + k) % n);
    // 內行人完全隨機，不做「輪流當」的平衡，否則評審可以用刪去法。
    var insider = seats[Math.floor(rnd() * seats.length)];
    var from = Math.floor(rnd() * seats.length);
    state.cur = {
      judge: judge,
      insider: insider,
      qid: draw(state),
      deal: seats,
      talk: seats.slice(from).concat(seats.slice(0, from)),
      dealt: 0,
      spoke: 0,
      pick: null,
      result: null
    };
    state.phase = 'intro';
    return state;
  }

  function swapQuestion(state) {
    if (state.phase !== 'intro') throw new Error('發牌之後不能換題');
    state.cur.qid = draw(state);
    return state;
  }

  function beginDeal(state) {
    if (state.phase !== 'intro') throw new Error('現在不能發牌');
    state.phase = 'deal';
    return state;
  }

  function dealTarget(state) {
    return state.phase === 'deal' ? state.cur.deal[state.cur.dealt] : null;
  }

  function roleOf(state, player) {
    if (player === state.cur.judge) return 'judge';
    return player === state.cur.insider ? 'insider' : 'bluffer';
  }

  function cardSeen(state) {
    if (state.phase !== 'deal') throw new Error('現在不是發牌階段');
    state.cur.dealt += 1;
    if (state.cur.dealt >= state.cur.deal.length) state.phase = 'talk';
    return state;
  }

  function nextSpeaker(state) {
    if (state.phase !== 'talk') throw new Error('現在不是發言階段');
    if (state.cur.spoke < state.cur.talk.length) state.cur.spoke += 1;
    return state;
  }

  function beginPick(state) {
    if (state.phase !== 'talk') throw new Error('現在不能指認');
    state.phase = 'pick';
    return state;
  }

  function pick(state, player) {
    if (state.phase !== 'pick') throw new Error('現在不能指認');
    var cur = state.cur;
    if (cur.deal.indexOf(player) === -1) throw new Error('只能指認這回合發言的人');
    var correct = player === cur.insider;
    var gains = [];
    if (correct) {
      gains.push({ player: cur.judge, points: POINTS.judgeRight, why: 'judgeRight' });
      gains.push({ player: cur.insider, points: POINTS.insiderBelieved, why: 'insiderBelieved' });
      state.players[cur.judge].right += 1;
      state.players[cur.insider].believed += 1;
    } else {
      gains.push({ player: player, points: POINTS.blufferPicked, why: 'blufferPicked' });
      state.players[player].fooled += 1;
      state.players[cur.insider].doubted += 1;
    }
    gains.forEach(function (g) { state.players[g.player].score += g.points; });
    cur.pick = player;
    cur.result = { correct: correct, gains: gains };
    state.phase = 'reveal';
    return state;
  }

  function showScore(state) {
    if (state.phase !== 'reveal') throw new Error('還沒揭曉');
    state.phase = 'score';
    return state;
  }

  function isLastRound(state) {
    return state.round >= state.judges.length - 1;
  }

  function advance(state, rnd) {
    if (state.phase !== 'score') throw new Error('先看完分數');
    if (isLastRound(state)) state.phase = 'final';
    else startRound(state, rnd);
    return state;
  }

  /* 依分數排序，同分同名次。 */
  function ranking(state) {
    var rows = state.players.map(function (p, i) {
      return { player: i, name: p.name, score: p.score };
    });
    rows.sort(function (a, b) { return b.score - a.score || a.player - b.player; });
    rows.forEach(function (row, i) {
      row.rank = i > 0 && rows[i - 1].score === row.score ? rows[i - 1].rank : i + 1;
    });
    return rows;
  }

  /* 結算時的三個小獎。沒有人拿到次數就不頒。 */
  function awards(state) {
    function top(key) {
      var best = 0;
      state.players.forEach(function (p) { if (p[key] > best) best = p[key]; });
      if (!best) return null;
      return {
        count: best,
        names: state.players.filter(function (p) { return p[key] === best; })
          .map(function (p) { return p.name; })
      };
    }
    return { fooled: top('fooled'), right: top('right'), doubted: top('doubted') };
  }

  return {
    MIN_PLAYERS: MIN_PLAYERS,
    MAX_PLAYERS: MAX_PLAYERS,
    POINTS: POINTS,
    shuffle: shuffle,
    buildDeck: buildDeck,
    newGame: newGame,
    swapQuestion: swapQuestion,
    beginDeal: beginDeal,
    dealTarget: dealTarget,
    roleOf: roleOf,
    cardSeen: cardSeen,
    nextSpeaker: nextSpeaker,
    beginPick: beginPick,
    pick: pick,
    showScore: showScore,
    isLastRound: isLastRound,
    advance: advance,
    ranking: ranking,
    awards: awards
  };
});
