/* 畫面與操作。規則都在 game.js，這裡只負責把狀態畫出來、把點擊交給規則。 */
(function () {
  'use strict';

  var B = window.Bluff;
  var DATA = window.BLUFF_DATA;
  var root = document.getElementById('app');
  var themeMeta = document.querySelector('meta[name="theme-color"]');

  var QUESTIONS = {};
  DATA.questions.forEach(function (q) { QUESTIONS[q.id] = q; });
  var CATS = {};
  DATA.cats.forEach(function (c) { CATS[c.key] = c; });
  var ALL_CATS = DATA.cats.map(function (c) { return c.key; });

  var KEY = { game: 'bluff.game.v1', setup: 'bluff.setup.v1', used: 'bluff.used.v1' };
  var CARD_LOCK_MS = 5000;      // 身分卡至少要亮這麼久才能蓋，免得「看比較久的就是內行人」
  var TAP_GUARD_MS = 450;       // 換畫面後這段時間不收點擊，擋掉不小心的連點
  var TIMER_CHOICES = [0, 30, 45, 60];
  var LAP_CHOICES = [1, 2, 3];
  var NAME_MAX = 8;

  /* ───── 儲存：瀏覽器不給用就當作沒有，遊戲照樣能玩 ───── */

  var store = {
    get: function (key, fallback) {
      try {
        var raw = window.localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch (e) { return fallback; }
    },
    set: function (key, value) {
      try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 存不了就算了 */ }
    },
    del: function (key) {
      try { window.localStorage.removeItem(key); } catch (e) { /* 同上 */ }
    }
  };

  /* ───── 狀態 ───── */

  var view = 'home';            // home | setup | game
  var game = null;
  var setup = cleanSetup(store.get(KEY.setup, null));
  var ui = freshUi();
  var lastScreen = '';
  var guardUntil = 0;
  var ticker = null;
  var wakeLock = null;

  function freshUi() {
    return {
      sheet: null,              // rules | menu | scores | quit
      error: '',
      cardOpen: false,
      lockUntil: 0,
      tips: [],
      talking: false,
      timerEnd: 0,
      timeUp: false,
      choice: null
    };
  }

  function cleanSetup(saved) {
    var out = { names: ['', '', '', ''], laps: 1, timer: 0, cats: ALL_CATS.slice() };
    if (!saved || typeof saved !== 'object') return out;
    if (Array.isArray(saved.names)) {
      var names = saved.names.filter(function (n) { return typeof n === 'string'; })
        .map(function (n) { return n.slice(0, NAME_MAX); })
        .slice(0, B.MAX_PLAYERS);
      while (names.length < B.MIN_PLAYERS) names.push('');
      out.names = names;
    }
    if (LAP_CHOICES.indexOf(saved.laps) !== -1) out.laps = saved.laps;
    if (TIMER_CHOICES.indexOf(saved.timer) !== -1) out.timer = saved.timer;
    if (Array.isArray(saved.cats)) {
      var cats = saved.cats.filter(function (k) { return CATS[k]; });
      if (cats.length) out.cats = cats;
    }
    return out;
  }

  /* 存檔可能來自舊版題庫，題目對不上就不要硬接。 */
  function cleanGame(saved) {
    if (!saved || saved.v !== 1 || !saved.cur || !Array.isArray(saved.players)) return null;
    if (!QUESTIONS[saved.cur.qid]) return null;
    if (['intro', 'deal', 'talk', 'pick', 'reveal', 'score', 'final'].indexOf(saved.phase) === -1) return null;
    var n = saved.players.length;
    var cur = saved.cur;
    if (n < B.MIN_PLAYERS || !Array.isArray(saved.judges)) return null;
    if (!(saved.round >= 0 && saved.round < saved.judges.length)) return null;
    if (!Array.isArray(cur.deal) || !Array.isArray(cur.talk) || cur.deal.length !== n - 1 || cur.talk.length !== n - 1) return null;
    if (['reveal', 'score', 'final'].indexOf(saved.phase) !== -1 && !cur.result) return null;
    saved.deck = (saved.deck || []).filter(function (id) { return QUESTIONS[id]; });
    saved.played = (saved.played || []).filter(function (id) { return QUESTIONS[id]; });
    return saved;
  }

  function saveGame() {
    if (!game || game.phase === 'final') store.del(KEY.game);
    else store.set(KEY.game, game);
  }

  function markUsed(id) {
    var used = store.get(KEY.used, []);
    if (!Array.isArray(used)) used = [];
    if (used.indexOf(id) === -1) {
      used.push(id);
      store.set(KEY.used, used);
    }
  }

  /* ───── 小工具 ───── */

  function esc(text) {
    return String(text).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function nameOf(player) { return esc(game.players[player].name); }
  function judgeName() { return nameOf(game.cur.judge); }
  function question() { return QUESTIONS[game.cur.qid]; }

  /* 估這串字排成大字時，最寬的一行大概佔幾個全形字寬，交給 CSS 的 .fit 去縮放。
     六個字以內排一行，更長就當作折成兩行；英文單字不能從中間斷開。 */
  function units(text) {
    var total = 0, run = 0, longestRun = 0;
    String(text).split('').forEach(function (ch) {
      var code = ch.charCodeAt(0);
      if (code >= 0x2E80) { total += 1; run = 0; return; }
      if (ch === ' ') { total += 0.3; run = 0; return; }
      var w = 0.62;
      if ('MWmw'.indexOf(ch) !== -1) w = 1;
      else if (ch >= 'A' && ch <= 'Z') w = 0.74;
      else if ("iljtfr'.".indexOf(ch) !== -1) w = 0.42;
      total += w;
      run += w;
      if (run > longestRun) longestRun = run;
    });
    var widest = total <= 6 ? total : Math.max(longestRun, Math.ceil(total / 2));
    return Math.max(2, Math.round(widest * 10) / 10);
  }

  function buzz(pattern) {
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) { /* 不能震就算了 */ }
  }

  function keepAwake() {
    try {
      if (!navigator.wakeLock || wakeLock) return;
      navigator.wakeLock.request('screen').then(function (lock) {
        wakeLock = lock;
        lock.addEventListener('release', function () { wakeLock = null; });
      }).catch(function () { /* 省電模式之類的會拒絕 */ });
    } catch (e) { /* 不支援 */ }
  }

  function clock(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
  }

  function pickSome(list, count) {
    return B.shuffle(list, Math.random).slice(0, count);
  }

  /* ───── 畫面零件 ───── */

  function bar(label, withMenu) {
    return '<header class="bar"><span class="count">' + label + '</span>' +
      (withMenu ? '<button type="button" class="text-btn" data-act="menu">選單</button>' : '') +
      '</header>';
  }

  function roundLabel() {
    return '回合 ' + (game.round + 1) + '／' + game.judges.length;
  }

  function termCard(q, small) {
    return '<article class="term-card' + (small ? ' term-card-small' : '') + '">' +
      '<span class="label">' + esc(CATS[q.c].name) + '</span>' +
      '<h3 class="term fit" style="--u:' + units(q.q) + '">' + esc(q.q) + '</h3>' +
      (q.s ? '<p class="term-sub">' + esc(q.s) + '</p>' : '') +
      '</article>';
  }

  function big(text) {
    return '<h2 class="big fit" style="--u:' + units(text) + '">' + esc(text) + '</h2>';
  }

  /* 平手時一個名字一行，字級照最長的那個名字算。 */
  function bigLines(names) {
    if (names.length === 1) return big(names[0]);
    var widest = Math.max.apply(null, names.map(units));
    return '<h2 class="big big-multi fit" style="--u:' + widest + '">' + names.map(esc).join('<br>') + '</h2>';
  }

  function board(deltas) {
    return '<ol class="rows board">' + B.ranking(game).map(function (row) {
      var up = deltas && deltas[row.player];
      return '<li><span class="n">' + row.rank + '</span>' +
        '<span class="nm">' + esc(row.name) + '</span>' +
        '<span class="up">' + (up ? '+' + up : '') + '</span>' +
        '<span class="sc">' + row.score + '</span></li>';
    }).join('') + '</ol>';
  }

  /* ───── 首頁、設定 ───── */

  function homeScreen() {
    var saved = cleanGame(store.get(KEY.game, null));
    if (game && game.phase !== 'final') saved = game;
    return '<main class="screen home">' +
      '<h1 class="logo" aria-label="誰在唬爛？"><span class="logo-a">誰在</span>' +
      '<span class="logo-b">唬爛<i>？</i></span></h1>' +
      '<footer class="actions">' +
        (saved ? '<button type="button" class="btn btn-primary" data-act="resume">繼續上一局</button>' : '') +
        '<button type="button" class="btn' + (saved ? '' : ' btn-primary') + '" data-act="new">開新的一局</button>' +
        '<button type="button" class="btn" data-act="rules">怎麼玩</button>' +
      '</footer></main>';
  }

  function setupScreen() {
    var canRemove = setup.names.length > B.MIN_PLAYERS;
    var canAdd = setup.names.length < B.MAX_PLAYERS;

    var names = setup.names.map(function (name, i) {
      return '<li><input id="name-' + i + '" class="name-input" type="text" data-i="' + i + '"' +
        ' maxlength="' + NAME_MAX + '" autocomplete="off" autocapitalize="off" enterkeyhint="next"' +
        ' aria-label="玩家 ' + (i + 1) + '" placeholder="玩家 ' + (i + 1) + '" value="' + esc(name) + '">' +
        '<button type="button" class="x" data-act="remove" data-i="' + i + '" aria-label="拿掉玩家 ' + (i + 1) + '"' +
        (canRemove ? '' : ' disabled') + '>×</button></li>';
    }).join('');

    var laps = LAP_CHOICES.map(function (n) {
      return '<button type="button" id="laps-' + n + '" data-act="laps" data-v="' + n + '" aria-pressed="' +
        (setup.laps === n) + '">' + n + ' 次</button>';
    }).join('');

    var timers = TIMER_CHOICES.map(function (n) {
      return '<button type="button" id="timer-' + n + '" data-act="timer" data-v="' + n + '" aria-pressed="' +
        (setup.timer === n) + '">' + (n ? n + ' 秒' : '不限') + '</button>';
    }).join('');

    var cats = DATA.cats.map(function (c) {
      return '<button type="button" id="cat-' + c.key + '" data-act="cat" data-v="' + c.key + '" aria-pressed="' +
        (setup.cats.indexOf(c.key) !== -1) + '">' + esc(c.name) + '</button>';
    }).join('');

    return '<main class="screen setup">' +
      '<header class="bar"><div class="bar-left">' +
        '<button type="button" class="back" data-act="home" aria-label="回首頁">←</button><h2>開新的一局</h2></div></header>' +
      '<section class="field"><h3 class="label">玩家（照座位順序）</h3>' +
        '<ol class="names">' + names + '</ol>' +
        (canAdd ? '<button type="button" class="btn" data-act="add">＋ 加人</button>' : '') + '</section>' +
      '<section class="field"><h3 class="label">每人當幾次評審</h3><div class="seg">' + laps + '</div></section>' +
      '<section class="field"><h3 class="label">發言限時</h3><div class="seg">' + timers + '</div></section>' +
      '<section class="field"><h3 class="label">題目類別</h3><div class="cats">' + cats + '</div></section>' +
      '<footer class="actions">' +
        (ui.error ? '<p class="err" role="alert">' + esc(ui.error) + '</p>' : '') +
        '<button type="button" class="btn btn-primary" data-act="start">開始</button></footer></main>';
  }

  /* ───── 一回合的各個畫面 ───── */

  function introScreen() {
    return '<main class="screen intro">' + bar(roundLabel(), true) +
      '<div class="stage"><p class="eyebrow">評審</p>' + big(game.players[game.cur.judge].name) + '</div>' +
      termCard(question(), false) +
      '<footer class="actions">' +
        '<button type="button" class="btn btn-primary" data-act="deal">發身分卡</button>' +
        '<button type="button" class="btn" data-act="swap">換一題</button>' +
      '</footer></main>';
  }

  function handoffScreen() {
    var cur = game.cur;
    return '<main class="screen handoff">' +
      bar('身分卡 ' + (cur.dealt + 1) + '／' + cur.deal.length, false) +
      '<div class="stage stage-mid"><p class="eyebrow">交給</p>' + big(game.players[B.dealTarget(game)].name) + '</div>' +
      '<footer class="actions"><button type="button" class="btn btn-primary" data-act="open">翻開</button></footer></main>';
  }

  function cardScreen() {
    var target = B.dealTarget(game);
    var q = question();
    var insider = B.roleOf(game, target) === 'insider';
    var text = insider
      ? esc(q.a)
      : '自己掰。例如' + ui.tips.map(esc).join('、') + '。';
    return '<main class="screen card-screen">' + bar(nameOf(target), false) +
      '<article class="secret">' +
        '<h2 class="secret-role">' + (insider ? '內行人' : '唬爛仔') + '</h2>' +
        '<div class="secret-body"><h3 class="secret-term">' + esc(q.q) + '</h3>' +
        '<p class="secret-text">' + text + '</p></div></article>' +
      '<footer class="actions"><button type="button" class="btn btn-primary" id="seen-btn" data-act="seen" disabled>' +
        '蓋牌</button></footer></main>';
  }

  function talkScreen() {
    var cur = game.cur;
    var total = cur.talk.length;
    var allDone = cur.spoke >= total;
    var rows = cur.talk.map(function (player, i) {
      var cls = '', st = '';
      if (i < cur.spoke) cls = 'done';
      else if (i === cur.spoke && ui.talking) {
        cls = ui.timeUp ? 'now over' : 'now';
        if (game.timer) st = '<span id="clock">' + (ui.timeUp ? '時間到' : clock(ui.timerEnd - Date.now())) + '</span>';
      }
      return '<li class="' + cls + '"><span class="n">' + (i + 1) + '</span>' +
        '<span class="nm">' + nameOf(player) + '</span><span class="st">' + st + '</span></li>';
    }).join('');

    var main;
    if (allDone) {
      main = '<button type="button" class="btn btn-primary" data-act="toPick">評審指認</button>';
    } else if (!ui.talking) {
      main = '<button type="button" class="btn btn-primary" data-act="talkStart">' + nameOf(cur.talk[cur.spoke]) + ' 開始</button>';
    } else {
      main = '<button type="button" class="btn btn-primary" data-act="talkNext">' +
        (cur.spoke + 1 < total ? '換 ' + nameOf(cur.talk[cur.spoke + 1]) : '講完') + '</button>';
    }

    return '<main class="screen talk">' + bar(roundLabel(), true) + termCard(question(), true) +
      '<section class="field"><h3 class="label">發言順序' + (game.timer ? '（每人 ' + game.timer + ' 秒）' : '') + '</h3>' +
      '<ol class="rows speakers">' + rows + '</ol></section>' +
      '<footer class="actions">' + main +
        (allDone ? '' : '<button type="button" class="btn" data-act="toPick">直接指認</button>') +
      '</footer></main>';
  }

  function pickScreen() {
    var cur = game.cur;
    var choices = cur.talk.map(function (player) {
      return '<button type="button" class="choice" data-act="choose" data-p="' + player + '" aria-pressed="' +
        (ui.choice === player) + '">' + nameOf(player) + '</button>';
    }).join('');
    return '<main class="screen pick">' + bar(roundLabel(), true) +
      '<div class="stage"><p class="eyebrow">評審 ' + judgeName() + '</p><h2 class="ask">誰是內行人？</h2></div>' +
      '<div class="choices">' + choices + '</div>' +
      '<footer class="actions"><button type="button" class="btn btn-primary" data-act="confirm"' +
        (ui.choice === null ? ' disabled' : '') + '>確定</button></footer></main>';
  }

  function revealScreen() {
    var cur = game.cur;
    var q = question();
    var right = cur.result.correct;
    var gains = cur.result.gains.map(function (g) {
      return '<li>' + nameOf(g.player) + ' <span>+' + g.points + '</span></li>';
    }).join('');
    return '<main class="screen reveal">' + bar(roundLabel(), true) +
      '<div class="stage"><p class="eyebrow">' + judgeName() + ' 選了</p>' + big(game.players[cur.pick].name) +
        '<div class="stamp-row"><span class="stamp ' + (right ? 'stamp-insider' : 'stamp-bluffer') + '">' +
        (right ? '內行人' : '唬爛仔') + '</span></div></div>' +
      (right ? '' : '<p class="truth seq" style="--i:1">內行人是 <b>' + nameOf(cur.insider) + '</b></p>') +
      '<article class="term-card seq" style="--i:2"><span class="label">答案</span>' +
        '<h3 class="answer-term">' + esc(q.q) + '</h3><p class="answer">' + esc(q.a) + '</p></article>' +
      '<ul class="gains seq" style="--i:3">' + gains + '</ul>' +
      '<footer class="actions seq" style="--i:4"><button type="button" class="btn btn-primary" data-act="toScore">看分數</button></footer></main>';
  }

  function roundDeltas() {
    var deltas = {};
    game.cur.result.gains.forEach(function (g) { deltas[g.player] = g.points; });
    return deltas;
  }

  function scoreScreen() {
    return '<main class="screen score">' + bar(roundLabel(), true) +
      '<h2 class="headline">分數</h2>' + board(roundDeltas()) +
      '<footer class="actions"><button type="button" class="btn btn-primary" data-act="next">' +
        (B.isLastRound(game) ? '看結果' : '下一回合') + '</button></footer></main>';
  }

  function finalScreen() {
    var winners = B.ranking(game).filter(function (r) { return r.rank === 1; }).map(function (r) { return r.name; });
    var a = B.awards(game);
    var list = [];
    if (a.fooled) list.push(['最會唬爛', a.fooled]);
    if (a.right) list.push(['指認最準', a.right]);
    if (a.doubted) list.push(['說真話沒人信', a.doubted]);
    var awards = list.length ? '<ul class="rows awards">' + list.map(function (row) {
      return '<li><span class="nm">' + esc(row[1].names.join('、')) + '</span>' +
        '<span class="label">' + row[0] + ' ×' + row[1].count + '</span></li>';
    }).join('') + '</ul>' : '';
    return '<main class="screen final">' +
      '<div class="stage"><p class="eyebrow">' + (winners.length === 1 ? '冠軍' : '平手') + '</p>' + bigLines(winners) + '</div>' +
      board(null) + awards +
      '<footer class="actions">' +
        '<button type="button" class="btn btn-primary" data-act="again">再玩一局</button>' +
        '<button type="button" class="btn" data-act="leave">回首頁</button>' +
      '</footer></main>';
  }

  /* ───── 彈出面板 ───── */

  function sheetHtml() {
    var inner = '';
    if (ui.sheet === 'rules') {
      inner = '<h2 id="sheet-title">怎麼玩</h2><ol class="steps">' +
        '<li><p>每回合一個人當<b>評審</b>，全桌一起看題目。</p></li>' +
        '<li><p>手機傳一圈看身分卡。<b>內行人</b>看得到答案，<b>唬爛仔</b>自己掰。</p></li>' +
        '<li><p>輪流解釋題目，評審可以追問。</p></li>' +
        '<li><p>評審指認誰是內行人。</p></li></ol>' +
        '<div class="points">' +
        '<p>指認對：評審 +' + B.POINTS.judgeRight + '，內行人 +' + B.POINTS.insiderBelieved + '</p>' +
        '<p>指認錯：被選的唬爛仔 +' + B.POINTS.blufferPicked + '</p></div>' +
        '<div class="sheet-actions"><button type="button" class="btn btn-primary" data-act="close">關閉</button></div>';
    } else if (ui.sheet === 'menu') {
      inner = '<h2 id="sheet-title">選單</h2><div class="sheet-actions">' +
        '<button type="button" class="btn" data-act="scores">分數</button>' +
        '<button type="button" class="btn" data-act="rules">怎麼玩</button>' +
        '<button type="button" class="btn" data-act="askQuit">結束這一局</button>' +
        '<button type="button" class="btn btn-primary" data-act="close">回到遊戲</button></div>';
    } else if (ui.sheet === 'scores') {
      inner = '<h2 id="sheet-title">分數</h2>' + board(null) +
        '<div class="sheet-actions"><button type="button" class="btn btn-primary" data-act="close">回到遊戲</button></div>';
    } else if (ui.sheet === 'quit') {
      inner = '<h2 id="sheet-title">結束這一局？</h2>' +
        '<div class="sheet-actions"><button type="button" class="btn" data-act="quit">結束</button>' +
        '<button type="button" class="btn btn-primary" data-act="close">繼續玩</button></div>';
    }
    return '<div class="veil" data-act="veil"><section class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">' +
      inner + '</section></div>';
  }

  /* ───── 繪製 ───── */

  function render() {
    try {
      draw();
    } catch (error) {
      if (view !== 'game') throw error;
      // 存檔壞了或畫不出來：放棄這一局，至少讓人能開新局。
      game = null;
      store.del(KEY.game);
      ui = freshUi();
      view = 'home';
      draw();
    }
  }

  function draw() {
    var html, mode = 'public', screen = view;
    if (view === 'home') html = homeScreen();
    else if (view === 'setup') html = setupScreen();
    else {
      screen = game.phase + ':' + game.round;
      if (game.phase === 'intro') html = introScreen();
      else if (game.phase === 'deal') {
        mode = 'private';
        screen += ':' + game.cur.dealt + (ui.cardOpen ? ':open' : '');
        html = ui.cardOpen ? cardScreen() : handoffScreen();
      }
      else if (game.phase === 'talk') html = talkScreen();
      else if (game.phase === 'pick') html = pickScreen();
      else if (game.phase === 'reveal') html = revealScreen();
      else if (game.phase === 'score') html = scoreScreen();
      else html = finalScreen();
    }
    if (ui.sheet) html += sheetHtml();
    document.documentElement.setAttribute('data-mode', mode);
    if (themeMeta) themeMeta.setAttribute('content', mode === 'private' ? '#1A1633' : '#FFC81E');
    root.innerHTML = html;
    if (screen !== lastScreen) {
      window.scrollTo(0, 0);
      lastScreen = screen;
      guardUntil = Date.now() + TAP_GUARD_MS;
    }
    var now = root.querySelector('.speakers .now');
    if (now && now.scrollIntoView) now.scrollIntoView({ block: 'nearest' });
    tick();
    syncTicker();
  }

  /* 只更新會跳動的兩個地方：蓋牌倒數、發言倒數。 */
  function tick() {
    var now = Date.now();
    var seen = document.getElementById('seen-btn');
    if (seen) {
      var left = ui.lockUntil - now;
      if (left > 0) {
        seen.disabled = true;
        seen.textContent = '蓋牌（' + Math.ceil(left / 1000) + '）';
      } else {
        seen.disabled = false;
        seen.textContent = '蓋牌';
      }
    }
    if (game && view === 'game' && game.phase === 'talk' && ui.talking && game.timer && !ui.timeUp) {
      var remain = ui.timerEnd - now;
      if (remain <= 0) {
        ui.timeUp = true;
        buzz([200, 100, 200]);
        render();
        return;
      }
      var el = document.getElementById('clock');
      if (el) el.textContent = clock(remain);
    }
  }

  function syncTicker() {
    var need = view === 'game' && game && (
      (game.phase === 'deal' && ui.cardOpen && ui.lockUntil > Date.now()) ||
      (game.phase === 'talk' && ui.talking && game.timer && !ui.timeUp)
    );
    if (need && !ticker) ticker = window.setInterval(function () { tick(); syncTicker(); }, 200);
    if (!need && ticker) { window.clearInterval(ticker); ticker = null; }
  }

  /* ───── 操作 ───── */

  function playerNames() {
    return setup.names.map(function (name, i) { return name.trim() || '玩家 ' + (i + 1); });
  }

  function startGame() {
    var names = playerNames();
    var seen = Object.create(null);
    for (var i = 0; i < names.length; i++) {
      if (seen[names[i]]) {
        ui.error = '名字重複：' + names[i];
        return render();
      }
      seen[names[i]] = true;
    }
    if (!setup.cats.length) {
      ui.error = '至少選一類題目';
      return render();
    }
    var used = store.get(KEY.used, []);
    if (!Array.isArray(used)) used = [];
    var rounds = names.length * setup.laps;
    if (B.buildDeck(DATA.questions, setup.cats, used, Math.random).fresh < rounds) {
      used = [];                // 沒玩過的題目不夠一局，整個題庫重新輪
      store.set(KEY.used, used);
    }
    game = B.newGame({
      names: names, laps: setup.laps, timer: setup.timer, cats: setup.cats,
      questions: DATA.questions, used: used
    });
    markUsed(game.cur.qid);
    ui = freshUi();
    view = 'game';
    saveGame();
    keepAwake();
    render();
  }

  function startTalking() {
    ui.talking = true;
    ui.timeUp = false;
    ui.timerEnd = Date.now() + game.timer * 1000;
  }

  var actions = {
    home: function () { view = 'home'; ui.error = ''; },
    'new': function () { view = 'setup'; ui.error = ''; },
    resume: function () {
      if (!game || game.phase === 'final') game = cleanGame(store.get(KEY.game, null));
      if (!game) return;
      ui = freshUi();
      view = 'game';
      keepAwake();
    },
    rules: function () { ui.sheet = 'rules'; },
    menu: function () { ui.sheet = 'menu'; },
    scores: function () { ui.sheet = 'scores'; },
    askQuit: function () { ui.sheet = 'quit'; },
    close: function () { ui.sheet = null; },
    veil: function (el, event) {
      if (event.target !== el) return false;   // 點在面板裡面不算
      ui.sheet = null;
    },
    quit: function () {
      game = null;
      store.del(KEY.game);
      ui = freshUi();
      view = 'home';
    },

    add: function () {
      if (setup.names.length < B.MAX_PLAYERS) setup.names.push('');
      ui.error = '';
      store.set(KEY.setup, setup);
      return function () {
        var input = document.getElementById('name-' + (setup.names.length - 1));
        if (input) input.focus();
      };
    },
    remove: function (el) {
      if (setup.names.length > B.MIN_PLAYERS) setup.names.splice(Number(el.getAttribute('data-i')), 1);
      ui.error = '';
      store.set(KEY.setup, setup);
    },
    laps: function (el) { setup.laps = Number(el.getAttribute('data-v')); store.set(KEY.setup, setup); },
    timer: function (el) { setup.timer = Number(el.getAttribute('data-v')); store.set(KEY.setup, setup); },
    cat: function (el) {
      var key = el.getAttribute('data-v');
      var at = setup.cats.indexOf(key);
      if (at === -1) setup.cats = ALL_CATS.filter(function (k) { return k === key || setup.cats.indexOf(k) !== -1; });
      else setup.cats.splice(at, 1);
      ui.error = '';
      store.set(KEY.setup, setup);
    },
    start: function () { startGame(); return false; },

    swap: function () {
      B.swapQuestion(game);
      markUsed(game.cur.qid);
      saveGame();
    },
    deal: function () {
      B.beginDeal(game);
      ui.cardOpen = false;
      saveGame();
    },
    open: function () {
      ui.cardOpen = true;
      ui.lockUntil = Date.now() + CARD_LOCK_MS;
      ui.tips = pickSome(CATS[question().c].tips, 3);
    },
    seen: function () {
      if (Date.now() < ui.lockUntil) return false;
      ui.cardOpen = false;
      B.cardSeen(game);
      saveGame();
    },
    talkStart: function () { startTalking(); },
    talkNext: function () {
      B.nextSpeaker(game);
      if (game.cur.spoke < game.cur.talk.length) startTalking();
      else { ui.talking = false; ui.timeUp = false; }
      saveGame();
    },
    toPick: function () {
      B.beginPick(game);
      ui.talking = false;
      ui.choice = null;
      saveGame();
    },
    choose: function (el) { ui.choice = Number(el.getAttribute('data-p')); },
    confirm: function () {
      if (ui.choice === null) return false;
      B.pick(game, ui.choice);
      ui.choice = null;
      saveGame();
      buzz(game.cur.result.correct ? [60, 60, 60] : [300]);
    },
    toScore: function () { B.showScore(game); saveGame(); },
    next: function () {
      B.advance(game);
      if (game.phase !== 'final') markUsed(game.cur.qid);
      ui = freshUi();
      saveGame();
    },
    again: function () {
      setup.names = game.players.map(function (p) { return p.name; });
      startGame();
      return false;
    },
    leave: function () { game = null; ui = freshUi(); view = 'home'; }
  };

  root.addEventListener('click', function (event) {
    var el = event.target.closest('[data-act]');
    if (!el || el.disabled) return;
    if (Date.now() < guardUntil) return;
    var act = actions[el.getAttribute('data-act')];
    if (!act) return;
    var hadSheet = ui.sheet;
    var after = act(el, event);
    if (after === false) return;      // 這個動作自己畫過了，或什麼都沒變
    render();
    if (typeof after === 'function') after();
    if (ui.sheet && ui.sheet !== hadSheet) {
      var first = root.querySelector('.sheet .btn-primary');
      if (first) first.focus({ preventScroll: true });
    }
  });

  root.addEventListener('input', function (event) {
    var el = event.target;
    if (!el.classList || !el.classList.contains('name-input')) return;
    setup.names[Number(el.getAttribute('data-i'))] = el.value.slice(0, NAME_MAX);
    store.set(KEY.setup, setup);
  });

  root.addEventListener('keydown', function (event) {
    var el = event.target;
    if (event.key !== 'Enter' || !el.classList || !el.classList.contains('name-input')) return;
    event.preventDefault();
    var next = document.getElementById('name-' + (Number(el.getAttribute('data-i')) + 1));
    if (next) next.focus();
    else el.blur();
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && ui.sheet) { ui.sheet = null; render(); }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && view === 'game') keepAwake();
  });

  /* ───── 啟動 ───── */

  function boot(carried) {
    // 頁面被更新而重新載入時，把正在玩的那一局接回來。
    var kept = carried && cleanGame(carried.game);
    if (kept) {
      game = kept;
      view = 'game';
    } else if (carried && carried.view === 'setup') {
      setup = cleanSetup(carried.setup);
      view = 'setup';
    }
    render();
  }

  var hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(function () { return { view: view, game: game, setup: setup }; });
  if (hot && hot.ready) hot.ready(boot);
  else boot((hot && hot.data) || {});

  // 放在自己的網址上（例如 GitHub Pages）才裝離線快取；嵌在別人頁面裡就不裝。
  try {
    if ('serviceWorker' in navigator && window.top === window.self && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(function () { /* 裝不了也能玩 */ });
    }
  } catch (e) { /* 被沙箱擋掉就算了 */ }
})();
