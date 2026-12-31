'use strict';

/* =========================================================
   わくわく厳選メモ
   データはブラウザの localStorage に保存し、JSON で書き出し・読み込みできる。
   ========================================================= */

const STORE_KEY = 'wakuwaku-memo:v1';
const THEME_KEY = 'wakuwaku-memo:theme';
// 表示の好みと最終書き出し日は、本体データ（STORE_KEY）とは別のキーに保存する。
// 本体データの形式・キーは従来どおりなので、既存のメモはそのまま引き継がれる。
const UI_KEY = 'wakuwaku-memo:ui-v1';
const EXPORT_KEY = 'wakuwaku-memo:lastExport';
const BOND_SCOPES = ['race', 'hit', 'type'];
const HISTORY_MAX = 5000; // 完了の記録を残す最大件数（古いものから消える）

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ---------- 状態 ---------- */

function defaultState() {
  return { version: 1, settings: { slotCount: 3, hiddenFruits: [] }, characters: [], customFruits: [], bank: [], accounts: [], history: [] };
}

function emptyPlan() {
  return { fruitId: '', target: '', current: '', status: 'todo' };
}

const gradeOk = (g) => (DATA.grades.includes(g) ? g : '');

function cleanPlan(pl) {
  return {
    fruitId: String(pl?.fruitId ?? ''),
    target: gradeOk(pl?.target),
    current: gradeOk(pl?.current),
    status: DATA.statuses.some((x) => x.id === pl?.status) ? pl.status : 'todo'
  };
}

// 読み込んだデータの欠けを補い、壊れた値を取り除く
function normalize(raw) {
  const s = defaultState();
  if (!raw || typeof raw !== 'object') return s;
  const slotCount = Number(raw.settings?.slotCount);
  s.settings.slotCount = slotCount === 4 ? 4 : 3;
  // ほしい実の選択肢に出さない実
  s.settings.hiddenFruits = (Array.isArray(raw.settings?.hiddenFruits) ? raw.settings.hiddenFruits : [])
    .filter((id) => typeof id === 'string').slice(0, 200);

  // メイン以外のアカウント（サブ垢など）。キャラやバンクの実が accountId で参照する（空はメイン）
  s.accounts = (Array.isArray(raw.accounts) ? raw.accounts : [])
    .filter((a) => a && typeof a === 'object' && a.id)
    .map((a) => ({
      id: String(a.id),
      name: String(a.name ?? '').slice(0, 20) || '名前なし',
      memo: String(a.memo ?? '').slice(0, 500)
    }));
  const accountIds = new Set(s.accounts.map((a) => a.id));
  const accountOk = (id) => (accountIds.has(id) ? id : '');

  s.characters = (Array.isArray(raw.characters) ? raw.characters : [])
    .filter((c) => c && typeof c === 'object' && c.id)
    .map((c) => ({
      id: String(c.id),
      name: String(c.name ?? '').slice(0, 40) || '名前なし',
      race: String(c.race ?? '').slice(0, 20),
      // 種族・撃種・戦型はメモ用。空欄でもよい
      hit: DATA.hits.includes(c.hit) ? c.hit : '',
      type: DATA.types.includes(c.type) ? c.type : '',
      memo: String(c.memo ?? '').slice(0, 300),
      accountId: accountOk(c.accountId),
      priority: !!c.priority,
      element: DATA.elements.includes(c.element) ? c.element : '', // 属性
      count: Math.min(99, Math.max(1, Math.floor(Number(c.count)) || 1)), // 持っている数
      done: !!c.done, // 厳選完了
      doneAt: Number(c.doneAt) || 0,
      // 後回し（今すぐ厳選しなくていいキャラ）。厳選完了のキャラは後回しにしない
      later: !!c.later && !c.done,
      laterAt: Number(c.laterAt) || 0,
      // キャラで狙う実
      plans: (Array.isArray(c.plans) ? c.plans : []).slice(0, 4).map(cleanPlan)
    }));

  s.customFruits = (Array.isArray(raw.customFruits) ? raw.customFruits : [])
    .filter((f) => f && typeof f === 'object' && f.id)
    .map((f) => ({
      id: String(f.id),
      name: String(f.name ?? '').slice(0, 30) || '名前なしの実',
      short: String(f.short ?? f.name ?? '').slice(0, 30) || '名前なしの実',
      scope: DATA.scopes[f.scope] ? f.scope : 'self',
      attack: !!f.attack,
      desc: String(f.desc ?? '').slice(0, 80),
      custom: true
    }));

  const charIds = new Set(s.characters.map((c) => c.id));

  // 旧版のパーティの枠で狙っていた実は、キャラの狙う実へまとめて引き継ぐ（パーティ機能は廃止）
  const charMap = new Map(s.characters.map((c) => [c.id, c]));
  for (const p of (Array.isArray(raw.parties) ? raw.parties : [])) {
    for (const m of (Array.isArray(p?.members) ? p.members : [])) {
      const c = charMap.get(m?.charId);
      if (!c) continue;
      for (const pl of (Array.isArray(m.plans) ? m.plans : []).map(cleanPlan)) {
        if (!pl.fruitId || c.plans.filter((x) => x.fruitId).length >= 4) continue;
        if (c.plans.some((x) => x.fruitId === pl.fruitId)) continue;
        c.plans = c.plans.filter((x) => x.fruitId).concat(pl);
      }
    }
  }

  // わくわくバンクに入れている実
  s.bank = (Array.isArray(raw.bank) ? raw.bank : [])
    .filter((b) => b && typeof b === 'object' && b.fruitId && gradeOk(b.grade))
    .map((b) => ({
      id: String(b.id || uid()),
      fruitId: String(b.fruitId),
      grade: b.grade,
      count: Math.min(99, Math.max(1, Math.floor(Number(b.count)) || 1)),
      memo: String(b.memo ?? '').slice(0, 60),
      accountId: accountOk(b.accountId)
    }));

  // 完了にした実の記録（週ごとの進捗グラフに使う）。1件 = 実を1つ完了にしたこと
  if (Array.isArray(raw.history)) {
    s.history = raw.history
      .filter((h) => h && typeof h === 'object' && h.fruitId)
      .map((h) => ({
        at: Math.max(0, Number(h.at) || 0), // 0 は「記録を始める前の完了で、日付が分からない」
        charId: String(h.charId ?? ''),
        fruitId: String(h.fruitId),
        accountId: accountOk(h.accountId)
      }));
  } else {
    // 記録の項目がない古いデータは、今完了している実から作る。
    // 厳選完了のキャラはその完了日、それ以外は日付が分からないので 0 にする
    for (const c of s.characters) {
      for (const pl of c.plans) {
        if (!pl.fruitId || pl.status !== 'done') continue;
        s.history.push({ at: c.done && c.doneAt ? c.doneAt : 0, charId: c.id, fruitId: pl.fruitId, accountId: c.accountId });
      }
    }
  }
  s.history.sort((x, y) => x.at - y.at);
  if (s.history.length > HISTORY_MAX) s.history = s.history.slice(-HISTORY_MAX);
  return s;
}

function loadState() {
  try {
    const text = localStorage.getItem(STORE_KEY);
    return text ? normalize(JSON.parse(text)) : defaultState();
  } catch (e) {
    return defaultState();
  }
}

let state = loadState();
let saveTimer = null;

/* ---------- 完了の記録 ----------
   保存のたびに「完了している実」の数を前回と比べ、増えた分を記録に足す。
   どの操作（✓ 完了にする・状態の変更・厳選完了・バンクから移す）でも同じように残る。
   取り消し・読み込み・別タブの変更などで state ごと入れ替わったときは、比べ直さずに基準だけ取り直す
   （入れ替わった state には、その時点の記録が入っているため）。 */

let doneBase = null; // { ref: 比べた state, counts: Map<キャラID\n実ID, 完了数> }

function doneCounts(s) {
  const m = new Map();
  for (const c of s.characters) {
    for (const p of c.plans) {
      if (!p.fruitId || p.status !== 'done') continue;
      const k = `${c.id}\n${p.fruitId}`;
      m.set(k, (m.get(k) || 0) + 1);
    }
  }
  return m;
}

function latestHistoryIndex(charId, fruitId) {
  for (let i = state.history.length - 1; i >= 0; i--) {
    const h = state.history[i];
    if (h.charId === charId && h.fruitId === fruitId) return i;
  }
  return -1;
}

// state が丸ごと入れ替わっていたら、比べる基準を取り直す（描画のたびにも確かめる）
function ensureHistoryBase() {
  if (doneBase && doneBase.ref === state) return false;
  doneBase = { ref: state, counts: doneCounts(state) };
  return true;
}

function syncHistory() {
  if (ensureHistoryBase()) return;
  const now = doneCounts(state);
  const prev = doneBase.counts;
  const t = Date.now();
  const added = [];   // 新しく完了になった [charId, fruitId]
  const removed = []; // 実を外した・キャラを消したなどで、完了の実がなくなった [charId, fruitId]
  for (const [k, n] of now) {
    const [charId, fruitId] = k.split('\n');
    for (let i = (prev.get(k) || 0); i < n; i++) added.push([charId, fruitId]);
  }
  for (const [k, n] of prev) {
    const [charId, fruitId] = k.split('\n');
    const lost = n - (now.get(k) || 0);
    if (lost <= 0) continue;
    const c = charById(charId);
    const stillPlanned = c && c.plans.some((p) => p.fruitId === fruitId && p.status !== 'done');
    for (let i = 0; i < lost; i++) {
      if (stillPlanned) {
        // 完了から別の状態に戻した（付け間違いの直し）なら、いちばん新しい記録を消す
        const at = latestHistoryIndex(charId, fruitId);
        if (at >= 0) state.history.splice(at, 1);
      } else {
        removed.push([charId, fruitId]);
      }
    }
  }
  for (const [charId, fruitId] of added) {
    // 完了の実を別の実に付け替えた場合は、記録の実を付け替えるだけにする（二重に数えない）
    const swap = removed.findIndex(([cid]) => cid === charId);
    if (swap >= 0) {
      const [, oldFruit] = removed.splice(swap, 1)[0];
      const at = latestHistoryIndex(charId, oldFruit);
      if (at >= 0) { state.history[at].fruitId = fruitId; continue; }
    }
    const c = charById(charId);
    state.history.push({ at: t, charId, fruitId, accountId: c ? c.accountId : '' });
  }
  // 実を外した・キャラを消した場合は、完了した事実として記録を残す
  if (state.history.length > HISTORY_MAX) state.history = state.history.slice(-HISTORY_MAX);
  doneBase.counts = now;
}
syncHistory(); // 読み込んだ時点を基準にする

/* ---------- 表示だけの状態（本体データには入れない） ---------- */

let charQuery = '';   // キャラ画面の検索文字
let charSort = 'smart'; // smart | name | remaining | near
let charFruit = '';
let charFruitMore = false; // 実のチップを全部出すか（狭い画面で数が多いときだけ使う）
const FRUIT_CHIP_LIMIT = 8; // 狭い画面で最初に出すチップの数   // キャラ画面の実の絞り込み（'' = すべて。選んだ実が未完了で残っているキャラだけを出す）
let bankQuery = '';   // バンクの実の検索文字
let addOpen = null;   // キャラ追加フォームの開閉（null = キャラが0体なら開く）

// 表示設定（本体データとは別のキーに保存する）
function loadUi() {
  try { const o = JSON.parse(localStorage.getItem(UI_KEY) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; }
}
function saveUi(patch) {
  try { localStorage.setItem(UI_KEY, JSON.stringify({ ...loadUi(), ...patch })); } catch (e) { /* 保存できなくても表示は切り替える */ }
}
let uiCompact = loadUi().compact === true;
function setUiCompact(v) {
  uiCompact = v;
  saveUi({ compact: v });
}
// キャラ画面の「厳選完了」一覧を閉じているか
let uiDoneFolded = loadUi().doneFolded === true;
function setUiDoneFolded(v) {
  uiDoneFolded = v;
  saveUi({ doneFolded: v });
}
// キャラ画面の「わくわくバンク」を開いているか（初期は閉じる）
let uiBankOpen = loadUi().bankOpen === true;
function setUiBankOpen(v) {
  uiBankOpen = v;
  saveUi({ bankOpen: v });
}
// キャラ画面の「後回し」を開いているか（初期は閉じる）
let uiLaterOpen = loadUi().laterOpen === true;
function setUiLaterOpen(v) {
  uiLaterOpen = v;
  saveUi({ laterOpen: v });
}
let bankScrollPending = false; // 描画後にバンクの位置までスクロールする
function lastExportAt() {
  try { return Number(localStorage.getItem(EXPORT_KEY)) || 0; } catch (e) { return 0; }
}
// キャラが3体以上いて、書き出しが一度もない／30日以上前のときだけ控えめに知らせる
function backupStale() {
  if (state.characters.length < 3) return false;
  const t = lastExportAt();
  return !t || (Date.now() - t) > 30 * 24 * 60 * 60 * 1000;
}

function writeNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (e) {
    toast('保存できませんでした。「データ」からファイルに書き出してください');
  }
}

function save() {
  syncHistory();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeNow, 150);
}

// 画面を閉じる・アプリを切り替える直前に、保存待ちの分を書き込む
window.addEventListener('pagehide', () => { if (saveTimer) writeNow(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && saveTimer) writeNow();
});

/* ---------- 参照ヘルパー ---------- */

const allFruits = () => DATA.fruits.concat(state.customFruits);
const fruitById = (id) => allFruits().find((f) => f.id === id) || null;
const charById = (id) => (id ? state.characters.find((c) => c.id === id) || null : null);
const normType = (t) => String(t || '').replace(/^超/, '');
const gradeRank = (g) => {
  const i = DATA.grades.indexOf(g);
  return i < 0 ? 999 : i;
};
const accountById = (id) => (id ? state.accounts.find((a) => a.id === id) || null : null);
const accountName = (id) => accountById(id)?.name || 'メイン';
const accountChoices = () => [{ value: '', label: 'メイン' }]
  .concat(state.accounts.map((a) => ({ value: a.id, label: a.name })));
const MAX_CHAR_PLANS = 4;
const statusLabel = (id) => DATA.statuses.find((s) => s.id === id)?.label || id;

function attrOf(c, scope) {
  if (!c) return '';
  if (scope === 'race') return c.race;
  if (scope === 'hit') return c.hit;
  if (scope === 'type') return normType(c.type);
  return '';
}

/* ---------- わくわくバンク：移せば厳選完了になるものを探す ---------- */

// キャラごとの狙う実を順にたどる。ref は { char, k }
function forEachPlan(fn) {
  for (const c of state.characters) c.plans.forEach((p, k) => fn(c, p, { char: c, k }));
}

// キャラの残り（未完了）の実を、すべてバンクの実で埋められるときだけ、移す組み合わせを返す。
// 目標の等級に届く実があればそのうち一番低いもの（良い実は取っておく）、なければ一番高いものを使う。
// 目標より低い等級でも移せる（厳選を終わらせるかどうかは本人が決める）。
function bankPlanFor(c) {
  if (c.done) return null;
  const rest = c.plans
    .map((p, k) => ({ p, k }))
    .filter(({ p }) => p.fruitId && p.status !== 'done' && fruitById(p.fruitId));
  if (!rest.length) return null;
  const pool = state.bank.filter((b) => b.accountId === c.accountId);
  const left = new Map(pool.map((b) => [b.id, b.count]));
  const picks = [];
  for (const { p, k } of rest) {
    const cands = pool.filter((b) => b.fruitId === p.fruitId && left.get(b.id) > 0);
    if (!cands.length) return null;
    const meets = cands
      .filter((b) => p.target && gradeRank(b.grade) <= gradeRank(p.target))
      .sort((x, y) => gradeRank(y.grade) - gradeRank(x.grade));
    const entry = meets[0] || [...cands].sort((x, y) => gradeRank(x.grade) - gradeRank(y.grade))[0];
    left.set(entry.id, left.get(entry.id) - 1);
    picks.push({ k, p, entry, below: !!p.target && gradeRank(entry.grade) > gradeRank(p.target) });
  }
  return picks;
}

// バンクに同じ実が（等級を問わず）あれば、その中で一番高い等級を返す
function bankBest(c, fruitId) {
  const list = state.bank.filter((b) => b.fruitId === fruitId && b.accountId === c.accountId);
  if (!list.length) return '';
  return list.sort((x, y) => gradeRank(x.grade) - gradeRank(y.grade))[0].grade;
}

const pickText = (x) => {
  const f = fruitById(x.p.fruitId);
  return `${f ? f.short : '実'}：${x.entry.grade}${x.below ? `（目標 ${x.p.target} より下）` : ''}`;
};

// バンクから実を移して、そのキャラの厳選を完了にする
async function moveAllFromBank(c) {
  const picks = bankPlanFor(c);
  if (!picks) return;
  const ok = await ask({
    title: `${c.name}にバンクの実を移しますか？`,
    text: `${picks.map(pickText).join('\n')}\n\n移すと、このキャラは厳選完了になります。`,
    ok: '移して完了にする'
  });
  if (!ok || !charById(c.id)) return;
  const now = bankPlanFor(c); // 確認中に変わっていないか、もう一度組み立てる
  if (!now) return;
  const before = JSON.stringify(state);
  for (const { p, entry } of now) {
    p.current = entry.grade;
    p.status = 'done';
    entry.count -= 1;
  }
  state.bank = state.bank.filter((b) => b.count > 0);
  c.plans = c.plans.filter((p) => p.fruitId);
  c.done = true;
  c.doneAt = Date.now();
  c.later = false;
  save();
  render();
  toast(`${c.name}にバンクの実を${now.length}つ移して、厳選完了にしました`, () => {
    state = normalize(JSON.parse(before));
    save();
    render();
  });
}

/* ---------- 表示部品 ---------- */


let raceOpen = ''; // 種族の候補を開いているキャラ

// タップするたびに切り替わるボタン。属性→撃種→戦型→超→種族→持っている数
function options(list, selected, placeholder) {
  const head = placeholder !== undefined ? `<option value="">${esc(placeholder)}</option>` : '';
  return head + list.map((o) => {
    const value = typeof o === 'string' ? o : o.value;
    const label = typeof o === 'string' ? o : o.label;
    return `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`;
  }).join('');
}

const FRUIT_GROUPS = [
  ['同族の絆', (f) => f.scope === 'race' && !f.custom],
  ['撃種の絆', (f) => f.scope === 'hit' && !f.custom],
  ['戦型の絆', (f) => f.scope === 'type' && !f.custom],
  ['自分のみに効く実', (f) => f.scope === 'self' && !f.custom],
  ['クエスト全体に効く実', (f) => f.scope === 'quest' && !f.custom],
  ['自分で追加した実', (f) => f.custom]
];

// 絆の実のうち、加速・加命・加速命（攻撃力が上がらないもの）
const SPEED_HP_IDS = DATA.fruits.filter((f) => /-(spd|hp|spdhp)$/.test(f.id)).map((f) => f.id);
const isHiddenFruit = (id) => state.settings.hiddenFruits.includes(id);

// 選択肢。非表示にした実は出さない（ただし、すでに選んでいる実は残す）
function fruitOptions(selected, placeholder = '— 狙う実を選ぶ —') {
  const fruits = allFruits().filter((f) => f.id === selected || !isHiddenFruit(f.id));
  let html = `<option value="">${esc(placeholder)}</option>`;
  for (const [label, test] of FRUIT_GROUPS) {
    const list = fruits.filter(test);
    if (!list.length) continue;
    html += `<optgroup label="${esc(label)}">`
      + list.map((f) => `<option value="${esc(f.id)}"${f.id === selected ? ' selected' : ''}>${esc(f.short)}</option>`).join('')
      + '</optgroup>';
  }
  return html;
}

// 狙う実1つ分の入力欄。bind は select に付ける data 属性（どの枠かを表す）
function planRow(p, k, bind, fk, badge = '', notes = '', extra = '') {
  const f = p.fruitId ? fruitById(p.fruitId) : null;
  return `
    <div class="plan status-${esc(p.status)}${f ? '' : ' is-empty'}">
      <div class="plan-top">
        <span class="plan-no">${k + 1}</span>
        <select class="plan-fruit" data-plan="fruitId" ${bind} data-fk="${fk}-fruit" aria-label="${k + 1}つ目の実">${fruitOptions(p.fruitId)}</select>
        ${badge}
        ${extra}
      </div>
      ${f ? `
      <div class="plan-grid">
        <label><span>目標</span><select data-plan="target" ${bind} data-fk="${fk}-target">${options(DATA.grades, p.target, '未設定')}</select></label>
        <label><span>今</span><select data-plan="current" ${bind} data-fk="${fk}-current">${options(DATA.grades, p.current, 'なし')}</select></label>
        <label><span>状態</span><select data-plan="status" ${bind} data-fk="${fk}-status">${options(DATA.statuses.map((s) => ({ value: s.id, label: s.label })), p.status)}</select></label>
      </div>` : ''}
      ${notes}
    </div>`;
}

function scopeBadge(f) {
  if (!f) return '';
  if (f.scope === 'quest') return '<span class="badge quest">クエスト全体</span>';
  if (BOND_SCOPES.includes(f.scope)) return `<span class="badge bond">${DATA.scopes[f.scope]}</span>`;
  return '<span class="badge self">自分のみ</span>';
}

function emptyBox(text, actionHtml = '') {
  return `<div class="empty"><p>${text}</p>${actionHtml}</div>`;
}

/* ---------- キャラ画面の中の「わくわくバンク」（折りたたみ） ---------- */

// inAccount: キャラ画面で選んでいるアカウントのキャラ。バンクの実も同じアカウントに絞る
function bankSection(inAccount) {
  const acct = charFilter !== 'all' && (charFilter === '' || accountById(charFilter));
  const pool = acct ? state.bank.filter((b) => b.accountId === charFilter) : state.bank;
  const total = pool.reduce((n, b) => n + b.count, 0);
  const ready = inAccount.filter((c) => !c.done)
    .map((c) => ({ c, picks: bankPlanFor(c) }))
    .filter((x) => x.picks)
    .sort((x, y) => (y.c.priority - x.c.priority) || x.c.name.localeCompare(y.c.name, 'ja'));
  const bq = bankQuery.trim().toLowerCase();
  const open = uiBankOpen || !!bq;
  const filtered = pool.filter((b) => {
    if (!bq) return true;
    const f = fruitById(b.fruitId);
    return (f && (f.short.toLowerCase().includes(bq) || f.name.toLowerCase().includes(bq)))
      || b.grade.toLowerCase().includes(bq)
      || (b.memo || '').toLowerCase().includes(bq)
      || accountName(b.accountId).toLowerCase().includes(bq);
  });
  const list = filtered.map((b) => {
    const f = fruitById(b.fruitId);
    return `
      <li>
        <b>${esc(f ? f.short : '（消した実）')}</b>
        <span>${state.accounts.length && !acct ? `${esc(accountName(b.accountId))}・` : ''}${esc(b.grade)}・${b.count}個${b.memo ? `・${esc(b.memo)}` : ''}</span>
        <span class="fruit-actions">
          <button class="icon-btn" data-action="edit-bank" data-id="${esc(b.id)}" aria-label="編集">✎</button>
          <button class="icon-btn danger" data-action="delete-bank" data-id="${esc(b.id)}" aria-label="削除">×</button>
        </span>
      </li>`;
  }).join('');
  const meta = `実 ${total} 個${ready.length ? `・移せば完了 ${ready.length} 体` : ''}${acct && state.accounts.length ? `（${esc(accountName(charFilter))}）` : ''}`;

  return `
    <div class="card bank-card${open ? ' is-open' : ''}" id="bank-section">
      <div class="bank-card-head">
        <button type="button" class="done-fold bank-fold${open ? ' is-open' : ''}" data-action="bank-fold" aria-expanded="${open}" aria-controls="bank-body"${bq ? ' disabled' : ''}>
          <span class="done-fold-arrow" aria-hidden="true">▸</span>
          <span class="bank-fold-text"><b>わくわくバンク</b><small>${meta}</small></span>
        </button>
        <button type="button" class="btn primary bank-add" data-action="new-bank">＋ 実を登録</button>
      </div>
      ${open ? `
      <div id="bank-body" class="bank-body">
        ${ready.length ? `
        <h4 class="bank-sub">移せば厳選完了</h4>
        <ul class="bank-ready">${ready.map(({ c, picks }) => `
          <li>
            <div class="bank-ready-main">
              <a class="plain" href="#/char/${esc(c.id)}"><b>${esc(c.name)}</b></a>
              ${c.accountId && !acct ? `<span class="badge account">${esc(accountName(c.accountId))}</span>` : ''}
              <span class="bank-ready-picks">${picks.map((x) => `<span${x.below ? ' class="below"' : ''}>${esc(pickText(x))}</span>`).join('、')}</span>
            </div>
            <button type="button" class="btn bank-move" data-action="bank-complete" data-id="${esc(c.id)}">移して完了</button>
          </li>`).join('')}
        </ul>` : `<p class="muted small">${pool.length ? '残りの実をすべてバンクで埋められるキャラは、今はいません。' : 'バンクに入れている実を登録すると、移せば厳選が終わるキャラを探します。'}</p>`}
        ${pool.length ? `
        <h4 class="bank-sub">バンクに入っている実</h4>
        <div class="search-row bank-search">
          <input type="search" class="search-input" data-search="bank" data-fk="bank-search" value="${esc(bankQuery)}" placeholder="実の名前・等級・メモで検索" aria-label="バンクの実を検索">
          ${bankQuery ? '<button type="button" class="btn ghost search-clear" data-action="clear-search" data-k="bank">✕ クリア</button>' : ''}
        </div>
        ${bq ? `<p class="muted small">${filtered.length} / ${pool.length} 件を表示中</p>` : ''}
        ${list ? `<ul class="fruit-list">${list}</ul>` : '<p class="muted">検索に合う実はありません。</p>'}` : ''}
      </div>` : ''}
    </div>`;
}

/* ---------- 画面：キャラ（メイン：キャラ名と狙う実のメモ） ---------- */

let charFilter = 'all';

// 追加フォームの入力中の内容（再描画しても消えないように持っておく）
// 実は「まとめて選ぶ」シートで選んだものだけを rows に入れる（空の枠は作らない）
const newDraft = () => ({ name: '', rows: [], later: false });
let draft = newDraft();

function addForm() {
  const rows = draft.rows.map((r, n) => {
    const f = fruitById(r.fruitId);
    return `
    <div class="draft-row">
      <span class="draft-fruit"><b>${n + 1}</b>${esc(f ? f.short : '（消した実）')}</span>
      <select data-draft="target" data-n="${n}" aria-label="${esc(f ? f.short : '')}の目標の等級">${options(DATA.grades, r.target)}</select>
      <button type="button" class="icon-btn" data-action="draft-remove" data-n="${n}" aria-label="${esc(f ? f.short : 'この実')}を外す">×</button>
    </div>`;
  }).join('');
  return `
    <form class="add-char card" data-form="add-char" autocomplete="off">
      <div class="add-row">
        <input name="name" data-draft="name" value="${esc(draft.name)}" maxlength="40" placeholder="キャラ名" aria-label="キャラ名" required>
        <button class="btn primary" type="submit">追加</button>
      </div>
      ${rows ? `<div class="draft-rows">${rows}</div>` : ''}
      ${draft.rows.length < MAX_CHAR_PLANS
        ? `<button type="button" class="btn add-plan draft-pick" data-action="draft-pick">＋ ほしい実を選ぶ（まとめて選べます）</button>` : ''}
      <div class="draft-foot">
        <span class="muted small">${draft.rows.length ? `実 ${draft.rows.length} / ${MAX_CHAR_PLANS}` : '実はあとからでも追加できます'}</span>
        <label class="draft-later"><input type="checkbox" data-draft="later"${draft.later ? ' checked' : ''}>後回しで追加</label>
        <a class="draft-setting" href="#/fruits">一覧に出す実を選ぶ</a>
      </div>
    </form>`;
}

function starButton(c) {
  return `<button class="star${c.priority ? ' on' : ''}" data-action="toggle-priority" data-id="${esc(c.id)}"
    aria-pressed="${c.priority}" aria-label="${esc(c.name)}を優先にする" title="優先して厳選する">${c.priority ? '★' : '☆'}</button>`;
}

// キャラ単体で狙う実の入力欄（一覧と詳細の両方で使う）
function charPlans(c) {
  const rows = c.plans.map((p, k) => planRow(p, k, `data-char="${esc(c.id)}" data-k="${k}"`, `cplan-${c.id}-${k}`,
    scopeBadge(p.fruitId ? fruitById(p.fruitId) : null), '',
    `<button class="icon-btn" data-action="remove-cplan" data-id="${esc(c.id)}" data-k="${k}" aria-label="${k + 1}つ目の実を消す">×</button>`)).join('');
  return `
    ${rows ? `<div class="plans">${rows}</div>` : ''}
    ${c.plans.filter((p) => p.fruitId).length < MAX_CHAR_PLANS
      ? `<button class="btn add-plan" data-action="pick-cplan" data-id="${esc(c.id)}">＋ 狙う実を追加（まとめて選べます）</button>` : ''}`;
}

let charShow = 'all'; // 'all' | 'open'（未完了だけ）

// 狙う実1つ分の行（やること形式）
function fruitLine(c, ref, p, f) {
  const bind = `data-rchar="${esc(ref.char.id)}" data-k="${ref.k}"`;
  const qbind = bind;
  return `
    <li class="todo-row status-${esc(p.status)}${charFruit && p.fruitId === charFruit ? ' is-match' : ''}">
      <div class="todo-main">
        <b>${esc(f.short)}</b>
        ${p.status !== 'done' && bankBest(c, p.fruitId) ? `<span class="badge in-bank">バンクに${esc(bankBest(c, p.fruitId))}</span>` : ''}
        <button class="row-remove" data-action="remove-cplan" data-id="${esc(c.id)}" data-k="${ref.k}" aria-label="${esc(f.short)}を消す">×</button>
      </div>
      <div class="todo-sub">
        <span class="grade-edit">
          <select data-rk="current" ${bind} aria-label="今の等級">${options(DATA.grades, p.current, 'なし')}</select>
          <span aria-hidden="true">→</span>
          <select data-rk="target" ${bind} aria-label="目標の等級">${options(DATA.grades, p.target, '未設定')}</select>
        </span>
        <select data-rk="status" ${bind} aria-label="状態">${options(DATA.statuses.map((x) => ({ value: x.id, label: x.label })), p.status)}</select>
        ${p.status !== 'done' ? `<button type="button" class="quick-done" data-action="quick-done" ${qbind}>✓ 完了にする</button>` : ''}
      </div>
    </li>`;
}

// 残りの実がすべてバンクにあるときの案内とボタン
function bankBox(c) {
  const picks = bankPlanFor(c);
  if (!picks) return '';
  return `
    <div class="bank-box">
      <p><b>バンクの実を移せば厳選完了</b></p>
      <ul>${picks.map((x) => `<li${x.below ? ' class="below"' : ''}>${esc(pickText(x))}</li>`).join('')}</ul>
      <button class="btn primary" data-action="bank-complete" data-id="${esc(c.id)}">バンクから移して完了</button>
    </div>`;
}

// 厳選完了のキャラについている実（チップ）
function doneFruits(c) {
  const list = c.plans.filter((p) => p.fruitId && fruitById(p.fruitId));
  if (!list.length) return '<p class="muted small">実のメモはありません。</p>';
  return `<div class="wish-list">${list.map((p) =>
    `<span class="wish status-done">${esc(fruitById(p.fruitId).short)}${p.current ? `<small>${esc(p.current)}</small>` : ''}</span>`).join('')}</div>`;
}

// 後回しのキャラ（今すぐ厳選しなくていいキャラ）をまとめる折りたたみ。
// 厳選中の一覧からは外し、閉じていても件数と「＋ 登録」は見える。検索・実の絞り込み中は合うキャラがいれば開く
function laterSection(inAccount, laterAll, laterShown, q, pickedFruit) {
  if (!inAccount.some((c) => !c.done)) return '';
  const filtering = !!q || !!pickedFruit;
  const forced = filtering && laterShown.length > 0;
  const open = uiLaterOpen || forced;
  const list = filtering ? laterShown : laterAll;
  const meta = laterAll.length
    ? `${laterAll.length} 体${filtering ? `（${laterShown.length ? `${laterShown.length} 体が条件に合う` : '条件に合うキャラなし'}）` : ''}`
    : 'まだいません';
  const acct = charFilter !== 'all';
  const item = (c) => {
    const rest = c.plans.filter((p) => p.fruitId && p.status !== 'done' && fruitById(p.fruitId));
    return `
      <li class="later-item">
        <div class="later-main">
          <a class="plain" href="#/char/${esc(c.id)}"><b>${esc(c.name)}</b></a>
          ${c.accountId && !acct ? `<span class="badge account">${esc(accountName(c.accountId))}</span>` : ''}
          ${bankPlanFor(c) ? '<span class="badge in-bank">バンクで完了できます</span>' : ''}
          <span class="later-rest">${rest.length ? `残りの実 ${rest.length}` : c.plans.some((p) => p.fruitId) ? '残りの実なし' : '狙う実なし'}</span>
          ${rest.length ? `<div class="wish-list later-wish">${rest.map((p) =>
            `<span class="wish status-${esc(p.status)}${charFruit && p.fruitId === charFruit ? ' is-match' : ''}">${esc(fruitById(p.fruitId).short)}</span>`).join('')}</div>` : ''}
        </div>
        <div class="later-actions">
          <button type="button" class="btn later-back" data-action="later-off" data-id="${esc(c.id)}">通常に戻す</button>
          <button class="icon-btn danger" data-action="delete-char" data-id="${esc(c.id)}" aria-label="${esc(c.name)}を削除">🗑</button>
        </div>
      </li>`;
  };
  return `
    <div class="card bank-card later-card${open ? ' is-open' : ''}" id="later-section">
      <div class="bank-card-head">
        <button type="button" class="done-fold bank-fold${open ? ' is-open' : ''}" data-action="later-fold" aria-expanded="${open}" aria-controls="later-body"${forced ? ' disabled' : ''}>
          <span class="done-fold-arrow" aria-hidden="true">▸</span>
          <span class="bank-fold-text"><b>後回し</b><small>${meta}</small></span>
        </button>
        <button type="button" class="btn bank-add later-add" data-action="later-pick">＋ 登録</button>
      </div>
      ${open ? `
      <div id="later-body" class="bank-body">
        ${list.length ? `<ul class="later-list">${list.map(item).join('')}</ul>`
          : `<p class="muted small">今すぐ厳選しなくていいキャラをここに分けておけます。「＋ 登録」でまとめて選ぶか、各キャラの「後回し」ボタンで移せます。後回しのキャラは「厳選中」「残りの実」の数に入りません。</p>`}
      </div>` : ''}
    </div>`;
}

function viewChars() {
  if (charFilter !== 'all' && charFilter !== '' && !accountById(charFilter)) charFilter = 'all';
  const order = { doing: 0, todo: 1, compromise: 2, done: 3 };

  // キャラごとに狙う実を集める
  const rowsOf = new Map(state.characters.map((c) => [c.id, []]));
  forEachPlan((c, p, ref) => {
    const f = p.fruitId ? fruitById(p.fruitId) : null;
    if (!f) return;
    if (charShow === 'open' && p.status === 'done') return;
    rowsOf.get(c.id)?.push({ ref, p, f });
  });
  const inAccount = state.characters.filter((c) => charFilter === 'all' || c.accountId === charFilter);

  // ---- 実ごとの絞り込み（アカウント内の厳選中キャラで、未完了の実を数える） ----
  if (charFruit && !fruitById(charFruit)) charFruit = '';
  const fruitCounts = new Map();
  for (const c of inAccount) {
    if (c.done || c.later) continue;
    const seen = new Set();
    for (const p of c.plans) {
      if (!p.fruitId || p.status === 'done' || seen.has(p.fruitId) || !fruitById(p.fruitId)) continue;
      seen.add(p.fruitId);
      fruitCounts.set(p.fruitId, (fruitCounts.get(p.fruitId) || 0) + 1);
    }
  }
  if (charFruit && !fruitCounts.has(charFruit)) fruitCounts.set(charFruit, 0);
  const fruitIndex = (id) => { const i = allFruits().findIndex((f) => f.id === id); return i < 0 ? 999 : i; };
  const fruitChips = [...fruitCounts.entries()].sort((x, y) => (y[1] - x[1]) || (fruitIndex(x[0]) - fruitIndex(y[0])));
  // チップは折り返して並べる。広い画面では全部、狭い画面では多いときだけ先頭の数個にして「ほか」で開く
  const narrow = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 699px)').matches;
  const chipsFolded = narrow && fruitChips.length > FRUIT_CHIP_LIMIT + 1;
  let chipsShown = fruitChips;
  if (chipsFolded && !charFruitMore) {
    chipsShown = fruitChips.slice(0, FRUIT_CHIP_LIMIT);
    const sel = fruitChips.find(([id]) => id === charFruit);
    if (sel && !chipsShown.includes(sel)) chipsShown = chipsShown.concat([sel]); // 選んでいる実は必ず見せる
  }
  const chipsHidden = fruitChips.length - chipsShown.length;
  const fruitHas = (c) => !charFruit || (!c.done && c.plans.some((p) => p.fruitId === charFruit && p.status !== 'done'));
  const laterAll = inAccount.filter((c) => !c.done && c.later)
    .sort((x, y) => (y.laterAt - x.laterAt) || x.name.localeCompare(y.name, 'ja'));
  const pickedFruit = charFruit ? fruitById(charFruit) : null;

  // ---- 検索（キャラ名・実の名前） ----
  const q = charQuery.trim().toLowerCase();
  const matches = (c) => {
    if (!q) return true;
    if (c.name.toLowerCase().includes(q)) return true;
    return c.plans.some((p) => {
      const f = p.fruitId ? fruitById(p.fruitId) : null;
      return f && (f.short.toLowerCase().includes(q) || f.name.toLowerCase().includes(q));
    }) || (rowsOf.get(c.id) || []).some((r) => r.f.short.toLowerCase().includes(q) || r.f.name.toLowerCase().includes(q));
  };

  // ---- サマリー（検索前の、アカウント内の数字） ----
  // 後回しのキャラは「厳選中」「残りの実」に数えない（バンクで完了できるかは後回しでも数える）
  const openAll = inAccount.filter((c) => !c.done && !c.later);
  const remainCount = openAll.reduce((n, c) => n + (rowsOf.get(c.id) || []).filter((r) => r.p.status !== 'done').length, 0);
  const bankReady = inAccount.filter((c) => !c.done && bankPlanFor(c));
  const laterShown = laterAll.filter((c) => matches(c) && fruitHas(c));

  const doneCharsAll = inAccount.filter((c) => c.done).sort((x, y) => y.doneAt - x.doneAt);
  const doneChars = charFruit ? [] : doneCharsAll.filter(matches);
  const sortGroups = (list) => {
    const arr = [...list];
    if (charSort === 'name') arr.sort((x, y) => x.c.name.localeCompare(y.c.name, 'ja'));
    else if (charSort === 'remaining') arr.sort((x, y) =>
      (y.rows.filter((r) => r.p.status !== 'done').length - x.rows.filter((r) => r.p.status !== 'done').length)
      || x.c.name.localeCompare(y.c.name, 'ja'));
    else if (charSort === 'near') arr.sort((x, y) =>
      ((x.rows.filter((r) => r.p.status !== 'done').length || 99) - (y.rows.filter((r) => r.p.status !== 'done').length || 99))
      || x.c.name.localeCompare(y.c.name, 'ja'));
    return arr;
  };
  const groups = sortGroups(inAccount.filter((c) => !c.done && !c.later)
    .map((c) => ({ c, rows: (rowsOf.get(c.id) || []).sort((x, y) => order[x.p.status] - order[y.p.status]) }))
    .sort((x, y) => {
      const dx = x.rows.some((r) => r.p.status === 'doing') ? 0 : 1;
      const dy = y.rows.some((r) => r.p.status === 'doing') ? 0 : 1;
      return dx - dy || x.c.name.localeCompare(y.c.name, 'ja');
    })
    .filter((g) => matches(g.c) && fruitHas(g.c)));
  const prioritized = groups.filter((g) => g.c.priority);
  const others = groups.filter((g) => !g.c.priority);
  const nextUp = groups.filter((g) => g.c.priority || g.rows.some((r) => r.p.status === 'doing')).slice(0, 5);

  const card = ({ c, rows }) => uiCompact ? `
    <article class="card todo-card compact-card${c.priority ? ' is-priority' : ''}">
      <div class="todo-head">
        ${starButton(c)}
        <h3><a class="plain" href="#/char/${esc(c.id)}">${esc(c.name)}</a></h3>
        <span class="head-actions">
          <button class="icon-btn danger" data-action="delete-char" data-id="${esc(c.id)}" aria-label="${esc(c.name)}を削除">🗑</button>
        </span>
      </div>
      ${rows.length ? `<div class="wish-list">${rows.map((r) =>
        `<a class="wish status-${esc(r.p.status)}${charFruit && r.p.fruitId === charFruit ? ' is-match' : ''}" href="#/char/${esc(c.id)}">${esc(r.f.short)}<small>${esc(r.p.current || 'なし')} → ${esc(r.p.target || '未設定')}・${esc(statusLabel(r.p.status))}</small></a>`).join('')}</div>`
        : `<p class="muted small">${charShow === 'open' && c.plans.some((p) => p.fruitId) ? '未完了の実はありません。' : '狙う実はまだありません。タップで詳細を開けます。'}</p>`}
      ${bankPlanFor(c) ? '<p class="compact-bank">バンクの実を移せば厳選完了できます（詳細はタップ）</p>' : ''}
      <div class="card-actions">
        ${c.plans.filter((p) => p.fruitId).length < MAX_CHAR_PLANS
          ? `<button class="btn add-plan" data-action="pick-cplan" data-id="${esc(c.id)}">＋ 狙う実を追加</button>` : ''}
        <button class="btn ghost later-btn" data-action="later-on" data-id="${esc(c.id)}" title="今すぐ厳選しないキャラとして下にまとめる">後回し</button>
        <button class="btn done-btn" data-action="complete-char" data-id="${esc(c.id)}">✓ 厳選完了</button>
      </div>
    </article>` : `
    <article class="card todo-card${c.priority ? ' is-priority' : ''}">
      <div class="todo-head">
        ${starButton(c)}
        <h3><a class="plain" href="#/char/${esc(c.id)}">${esc(c.name)}</a></h3>
        <span class="head-actions">
          <button class="icon-btn danger" data-action="delete-char" data-id="${esc(c.id)}" aria-label="${esc(c.name)}を削除">🗑</button>
        </span>
      </div>
      ${rows.length ? `<ul class="todo-list">${rows.map((r) => fruitLine(c, r.ref, r.p, r.f)).join('')}</ul>`
        : `<p class="muted small">${charShow === 'open' && c.plans.some((p) => p.fruitId) ? '未完了の実はありません。' : '狙う実はまだありません。'}</p>`}
      ${bankBox(c)}
      <div class="card-actions">
        ${c.plans.filter((p) => p.fruitId).length < MAX_CHAR_PLANS
          ? `<button class="btn add-plan" data-action="pick-cplan" data-id="${esc(c.id)}">＋ 狙う実を追加</button>` : ''}
        <button class="btn ghost later-btn" data-action="later-on" data-id="${esc(c.id)}" title="今すぐ厳選しないキャラとして下にまとめる">後回し</button>
        <button class="btn done-btn" data-action="complete-char" data-id="${esc(c.id)}">✓ 厳選完了</button>
      </div>
    </article>`;

  // 厳選完了のキャラは、つけた実だけをまとめて小さく出す
  const doneCard = (c) => `
    <article class="card done-card">
      <div class="todo-head">
        <span class="done-mark" aria-hidden="true">✓</span>
        <h3><a class="plain" href="#/char/${esc(c.id)}">${esc(c.name)}</a></h3>
        <span class="head-actions">
          <button class="icon-btn danger" data-action="delete-char" data-id="${esc(c.id)}" aria-label="${esc(c.name)}を削除">🗑</button>
        </span>
      </div>
      ${doneFruits(c)}
      <div class="card-actions">
        <button class="btn ghost" data-action="reopen-char" data-id="${esc(c.id)}">厳選に戻す</button>
      </div>
    </article>`;

  const showAdd = addOpen === null ? state.characters.length === 0 : addOpen;
  const summary = state.characters.length ? `
      <div class="card summary-card">
        <div class="stats summary-stats">
          <div class="stat"><span>厳選中</span><b>${openAll.length}</b></div>
          <div class="stat"><span>残りの実</span><b>${remainCount}</b></div>
          <div class="stat${bankReady.length ? ' ok' : ''}"><span>バンクで完了可</span><b>${bankReady.length}</b></div>
        </div>
        ${progressLink()}
        ${nextUp.length ? `<p class="next-up">次にやる：${nextUp.map((g) => `<a href="#/char/${esc(g.c.id)}">${esc(g.c.name)}</a>`).join('・')}</p>` : ''}
        ${bankReady.length ? `<button type="button" class="btn summary-bank-btn" data-action="bank-show">バンクから移せるキャラが${bankReady.length}体います ›</button>` : ''}
        ${backupStale() ? `<div class="backup-banner"><span>しばらくバックアップしていません。大事なメモを守るため、書き出しをおすすめします。</span><button type="button" class="btn" data-action="export">書き出す</button></div>` : ''}
      </div>` : '';

  const toolbar = state.characters.length ? `
      <div class="toolbar">
        <div class="search-row">
          <input type="search" class="search-input" data-search="chars" data-fk="char-search" value="${esc(charQuery)}" placeholder="キャラ名・実の名前で検索" aria-label="キャラを検索">
          ${charQuery ? '<button type="button" class="btn ghost search-clear" data-action="clear-search" data-k="chars">✕ クリア</button>' : ''}
        </div>
        <div class="toolbar-row">
          <label class="sort-label">並び順
            <select class="sort-select" data-sort="chars" aria-label="並び順">
              ${options([
                { value: 'smart', label: 'おすすめ（厳選中→名前）' },
                { value: 'name', label: '名前順' },
                { value: 'remaining', label: '残りの実が多い順' },
                { value: 'near', label: '完了が近い順' }
              ], charSort)}
            </select>
          </label>
          <div class="seg" role="group" aria-label="表示の密度">
            <button class="${!uiCompact ? 'on' : ''}" data-action="density" data-value="normal">通常</button>
            <button class="${uiCompact ? 'on' : ''}" data-action="density" data-value="compact">コンパクト</button>
          </div>
        </div>
        ${fruitChips.length ? `
        <div class="fruit-filter" role="group" aria-label="残っている実で絞り込む">
          <span class="fruit-filter-label">残りの実</span>
          <button type="button" class="ff-chip${!charFruit ? ' on' : ''}" data-action="char-fruit" data-value="" aria-pressed="${!charFruit}">すべて</button>
          ${chipsShown.map(([id, n]) => `<button type="button" class="ff-chip${charFruit === id ? ' on' : ''}" data-action="char-fruit" data-value="${esc(id)}" aria-pressed="${charFruit === id}">${esc(fruitById(id).short)}<b>${n}</b></button>`).join('')}
          ${chipsHidden ? `<button type="button" class="ff-more" data-action="char-fruit-more" aria-expanded="false">ほか ${chipsHidden} 種 ▾</button>`
            : chipsFolded ? '<button type="button" class="ff-more" data-action="char-fruit-more" aria-expanded="true">たたむ ▴</button>' : ''}
        </div>` : ''}
        ${pickedFruit ? `<p class="muted small">「${esc(pickedFruit.short)}」がまだ残っているキャラ：${groups.length} 体${laterShown.length ? `（ほかに後回し ${laterShown.length} 体）` : ''}${q ? '（検索とあわせて絞り込み中）' : ''}</p>`
          : q ? `<p class="muted small">「${esc(charQuery)}」：厳選中 ${groups.length} 体${laterShown.length ? `・後回し ${laterShown.length} 体` : ''}・完了 ${doneChars.length} 体が見つかりました</p>` : ''}
      </div>` : '';

  return `
    <section>
      <div class="section-head">
        <h2>キャラ</h2>
        <div class="seg" role="group" aria-label="表示する実">
          <button class="${charShow === 'all' ? 'on' : ''}" data-action="char-show" data-value="all">すべて</button>
          <button class="${charShow === 'open' ? 'on' : ''}" data-action="char-show" data-value="open">未完了</button>
        </div>
      </div>
      ${summary}
      ${bankSection(inAccount)}
      ${showAdd ? `${addForm()}${state.characters.length ? '<button type="button" class="btn ghost add-close" data-action="toggle-add">追加フォームを閉じる</button>' : ''}`
        : '<button type="button" class="btn primary add-open-btn" data-action="toggle-add">＋ キャラを追加する</button>'}
      ${toolbar}
      ${state.accounts.length ? `
      <div class="seg wrap" role="group" aria-label="アカウントで絞り込む">
        ${[{ value: 'all', label: 'すべて' }].concat(accountChoices()).map((o) =>
          `<button class="${charFilter === o.value ? 'on' : ''}" data-action="char-filter" data-value="${esc(o.value)}">${esc(o.label)}</button>`).join('')}
      </div>` : ''}
      <div id="char-list-top"></div>
      ${groups.length ? `
        ${prioritized.length ? `<h3 class="group-title">★ 優先して厳選する</h3><div class="stack">${prioritized.map(card).join('')}</div>` : ''}
        ${others.length ? `${prioritized.length ? '<h3 class="group-title">そのほか</h3>' : '<p class="muted small hint">☆を押したキャラは「優先」として上にまとまります。</p>'}
          <div class="stack">${others.map(card).join('')}</div>` : ''}`
        : pickedFruit ? `<p class="muted">「${esc(pickedFruit.short)}」が残っているキャラはいません。<button type="button" class="btn ghost ff-reset" data-action="char-fruit" data-value="">絞り込みを外す</button></p>`
        : q ? '<p class="muted">検索に合う厳選中のキャラはいません。</p>'
        : laterAll.length ? '<p class="muted">いま厳選中のキャラはいません。後回しにしたキャラは下の「後回し」にあります。</p>'
        : doneCharsAll.length ? '<p class="muted">厳選中のキャラはいません。</p>'
        : state.characters.length
          ? '<p class="muted">このアカウントのキャラはまだいません。</p>'
          : emptyBox('キャラ名を入れて追加し、厳選したい実を選んでいきます。種族などの情報は要りません。')}

      ${laterSection(inAccount, laterAll, laterShown, q, pickedFruit)}

      ${doneChars.length ? (() => {
        // 検索中は、見つかった完了キャラが隠れないよう閉じていても開いて出す
        const open = !uiDoneFolded || !!q;
        return `
        <h3 class="group-title done-fold-title">
          <button type="button" class="done-fold${open ? ' is-open' : ''}" data-action="done-fold" aria-expanded="${open}" aria-controls="done-list"${q ? ' disabled' : ''}>
            <span class="done-fold-arrow" aria-hidden="true">▸</span>✓ 厳選完了（${doneChars.length}体）<span class="done-fold-hint">${q ? '検索中は開いて表示' : open ? 'たたむ' : 'ひらく'}</span>
          </button>
        </h3>
        ${open ? `<div class="stack" id="done-list">${doneChars.map(doneCard).join('')}</div>` : ''}`;
      })() : ''}

      <div class="card accounts-card">
        <div class="section-head tight">
          <h3 class="card-title">アカウント<small>サブ垢などを登録すると、キャラやバンクの実をアカウントごとに分けてメモできます（任意）。</small></h3>
          <button class="btn" data-action="new-account">＋ 追加</button>
        </div>
        ${state.accounts.length ? `<ul class="fruit-list">
          ${state.accounts.map((a) => {
            const n = state.characters.filter((c) => c.accountId === a.id).length;
            return `
            <li>
              <b>${esc(a.name)}</b>
              <span>キャラ ${n} 体</span>
              <span class="fruit-actions">
                <button class="icon-btn" data-action="edit-account" data-id="${esc(a.id)}" aria-label="${esc(a.name)}を編集">✎</button>
                <button class="icon-btn danger" data-action="delete-account" data-id="${esc(a.id)}" aria-label="${esc(a.name)}を削除">×</button>
              </span>
              ${a.memo ? `<p class="char-memo account-memo">${esc(a.memo)}</p>` : ''}
            </li>`;
          }).join('')}
        </ul>` : '<p class="muted">登録していないキャラやバンクの実は、すべて「メイン」として扱います。</p>'}
      </div>
    </section>`;
}

/* ---------- 画面：キャラ詳細 ---------- */

function viewChar(id) {
  const c = charById(id);
  if (!c) return emptyBox('このキャラは見つかりませんでした。', '<a class="btn" href="#/chars">キャラ一覧へ</a>');

  return `
    <section>
      <a class="back" href="#/chars">‹ キャラ一覧</a>
      <div class="card">
        <div class="char-card-head">
          ${starButton(c)}
          <input class="name-input" data-char-field="name" data-id="${esc(c.id)}" value="${esc(c.name)}" maxlength="40" aria-label="キャラ名">
        </div>
        ${c.later && !c.done ? '<p class="later-note">後回しにしているキャラです。キャラ一覧では下の「後回し」にまとめています。</p>' : ''}
        ${state.accounts.length ? `
        <label class="field">
          <span>アカウント</span>
          <select data-char-field="accountId" data-id="${esc(c.id)}">${options(accountChoices(), c.accountId)}</select>
        </label>` : ''}
      </div>

      <div class="card">
        <h3 class="card-title">目標の実<small>実や目標の等級を変えられます。</small></h3>
        ${charPlans(c)}
        ${bankBox(c)}
      </div>

      <div class="row-actions">
        ${c.done
          ? `<button class="btn" data-action="reopen-char" data-id="${esc(c.id)}">厳選に戻す</button>`
          : `<button class="btn done-btn" data-action="complete-char" data-id="${esc(c.id)}">✓ 厳選完了</button>
          ${c.later
            ? `<button class="btn later-back" data-action="later-off" data-id="${esc(c.id)}">後回しをやめて通常に戻す</button>`
            : `<button class="btn ghost later-btn" data-action="later-on" data-id="${esc(c.id)}">後回しにする</button>`}`}
        <button class="btn danger" data-action="delete-char" data-id="${esc(c.id)}">このキャラを削除する</button>
      </div>
    </section>`;
}

/* ---------- 画面：ほしい実の一覧に出す実を選ぶ ---------- */

function viewFruitPicker() {
  const fruits = allFruits();
  const shown = fruits.filter((f) => !isHiddenFruit(f.id)).length;
  const groups = FRUIT_GROUPS.map(([label, test]) => {
    const list = fruits.filter(test);
    if (!list.length) return '';
    const allOn = list.every((f) => !isHiddenFruit(f.id));
    return `
      <div class="card">
        <div class="section-head tight">
          <h3 class="card-title">${esc(label)}</h3>
          <button class="btn ghost" data-action="fruit-group" data-ids="${esc(list.map((f) => f.id).join(' '))}" data-value="${allOn ? 'hide' : 'show'}">${allOn ? 'すべて外す' : 'すべて出す'}</button>
        </div>
        <div class="pick-list">
          ${list.map((f) => `
            <label class="pick${isHiddenFruit(f.id) ? '' : ' on'}">
              <input type="checkbox" data-fruit-toggle="${esc(f.id)}"${isHiddenFruit(f.id) ? '' : ' checked'}>
              <span>${esc(f.short)}</span>
            </label>`).join('')}
        </div>
      </div>`;
  }).join('');
  const speedHidden = SPEED_HP_IDS.every(isHiddenFruit);

  return `
    <section>
      <a class="back" href="#/data">‹ データ</a>
      <h2>ほしい実の一覧に出す実</h2>
      <p class="muted lead">チェックを外した実は、ほしい実・バンクの実を選ぶ一覧に出なくなります。すでにメモしている実は消えません。今 ${shown} / ${fruits.length} 種類を表示中です。</p>
      <div class="row-actions pick-presets">
        <button class="btn${speedHidden ? '' : ' primary'}" data-action="fruit-preset" data-value="${speedHidden ? 'speed-show' : 'speed-hide'}">
          ${speedHidden ? '加速・加命・加速命を表示する' : '加速・加命・加速命を隠す'}</button>
        <button class="btn" data-action="fruit-preset" data-value="all">すべて表示する</button>
      </div>
      ${groups}
    </section>`;
}

/* ---------- 画面：進捗（週ごとの完了数） ---------- */

let progressWeeks = 12; // グラフに出す週の数（12 | 26）
const DAY = 24 * 60 * 60 * 1000;

// その日を含む週の月曜 0 時
function weekStart(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}
function addWeeks(t, n) {
  const d = new Date(t);
  d.setDate(d.getDate() + n * 7);
  return d.getTime();
}
const shortDate = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };

// アカウントで絞っているときは、そのアカウントのキャラの記録だけにする（消したキャラは記録したときのアカウント）
function historyInAccount() {
  if (charFilter === 'all') return state.history;
  return state.history.filter((h) => (charById(h.charId)?.accountId ?? h.accountId) === charFilter);
}

// 週ごとの完了数（古い順）。weeks 週ぶん、今週まで
function weeklyCounts(list, weeks) {
  const thisWeek = weekStart(Date.now());
  const starts = [];
  for (let i = weeks - 1; i >= 0; i--) starts.push(addWeeks(thisWeek, -i));
  const index = new Map(starts.map((t, i) => [t, i]));
  const counts = starts.map(() => 0);
  for (const h of list) {
    if (!h.at) continue;
    const i = index.get(weekStart(h.at));
    if (i !== undefined) counts[i] += 1;
  }
  return starts.map((t, i) => ({ start: t, count: counts[i] }));
}

// キャラ画面のサマリーに出す「今週の完了」
function progressLink() {
  const list = historyInAccount();
  const [last, cur] = weeklyCounts(list, 2);
  const total = list.length;
  return `
        <a class="progress-link" href="#/progress">
          <span class="progress-link-main">今週の完了<b>${cur.count}</b><small>個</small></span>
          <span class="progress-link-sub">${total ? `先週 ${last.count} 個・週ごとのグラフ` : 'ここに週ごとの完了数がたまります'}</span>
          <span aria-hidden="true" class="progress-link-arrow">›</span>
        </a>`;
}

function viewProgress() {
  if (charFilter !== 'all' && charFilter !== '' && !accountById(charFilter)) charFilter = 'all';
  const list = historyInAccount();
  const weeks = weeklyCounts(list, progressWeeks);
  const cur = weeks[weeks.length - 1];
  const prev = weeks[weeks.length - 2];
  const sum = weeks.reduce((n, w) => n + w.count, 0);
  const max = Math.max(1, ...weeks.map((w) => w.count));
  const undated = list.filter((h) => !h.at).length;
  const firstAt = list.find((h) => h.at)?.at || 0;
  // 記録を始めた週より前の週は「記録なし」として薄く出す（0 個と区別する）
  const firstWeek = firstAt ? weekStart(firstAt) : weekStart(Date.now());
  const labelEvery = progressWeeks > 12 ? 4 : 1;
  const diff = cur.count - prev.count;

  const bars = weeks.map((w, i) => {
    const isCur = i === weeks.length - 1;
    const before = w.start < firstWeek;
    const h = w.count ? Math.max(4, Math.round((w.count / max) * 100)) : 0;
    const showLabel = isCur || (weeks.length - 1 - i) % labelEvery === 0;
    return `
          <div class="pg-col${isCur ? ' is-current' : ''}${before ? ' is-before' : ''}" title="${shortDate(w.start)}〜の週：${w.count} 個">
            <span class="pg-num">${w.count || (before ? '' : '0')}</span>
            <span class="pg-bar-wrap"><span class="pg-bar" style="height:${h}%"></span></span>
            <span class="pg-label">${showLabel ? (isCur ? '今週' : shortDate(w.start)) : ''}</span>
          </div>`;
  }).join('');

  const recent = list.filter((h) => h.at).slice(-10).reverse();
  const recentHtml = recent.length ? `
      <div class="card">
        <h3 class="card-title">最近完了にした実</h3>
        <ul class="pg-recent">
          ${recent.map((h) => {
            const c = charById(h.charId);
            const f = fruitById(h.fruitId);
            const d = new Date(h.at);
            return `<li>
              <span class="pg-date">${d.getMonth() + 1}/${d.getDate()}</span>
              <span class="pg-what">${c ? `<a class="plain" href="#/char/${esc(c.id)}">${esc(c.name)}</a>` : '<span class="muted">（削除したキャラ）</span>'}</span>
              <span class="pg-fruit">${esc(f ? f.short : '（消した実）')}</span>
            </li>`;
          }).join('')}
        </ul>
      </div>` : '';

  return `
    <section>
      <a class="back" href="#/chars">‹ キャラ</a>
      <div class="section-head">
        <h2>週ごとの進捗</h2>
        <div class="seg" role="group" aria-label="グラフの期間">
          <button class="${progressWeeks === 12 ? 'on' : ''}" data-action="progress-weeks" data-value="12">12週</button>
          <button class="${progressWeeks === 26 ? 'on' : ''}" data-action="progress-weeks" data-value="26">半年</button>
        </div>
      </div>
      ${state.accounts.length ? `
      <div class="seg wrap" role="group" aria-label="アカウントで絞り込む">
        ${[{ value: 'all', label: 'すべて' }].concat(accountChoices()).map((o) =>
          `<button class="${charFilter === o.value ? 'on' : ''}" data-action="char-filter" data-value="${esc(o.value)}">${esc(o.label)}</button>`).join('')}
      </div>` : ''}
      <div class="stats progress-stats">
        <div class="stat"><span>今週</span><b>${cur.count}</b></div>
        <div class="stat"><span>先週</span><b>${prev.count}</b></div>
        <div class="stat"><span>${progressWeeks === 12 ? '12週' : '半年'}の合計</span><b>${sum}</b></div>
      </div>
      <div class="card">
        <h3 class="card-title">完了にした実の数（週ごと）<small>週は月曜はじまり。${cur.count || prev.count ? (diff > 0 ? `先週より ${diff} 個多いペースです。` : diff < 0 ? `先週は ${prev.count} 個でした。` : '先週と同じペースです。') : ''}</small></h3>
        <div class="pg-chart${progressWeeks > 12 ? ' is-dense' : ''}" role="img" aria-label="週ごとの完了数：${weeks.map((w) => `${shortDate(w.start)}の週 ${w.count}個`).join('、')}">
          ${bars}
        </div>
        ${list.some((h) => h.at) ? '' : '<p class="muted small">まだ記録がありません。実を「完了」にすると、その週の数に入ります。</p>'}
      </div>
      ${recentHtml}
      <div class="card">
        <h3 class="card-title">数え方</h3>
        <p class="muted">実を「完了」にした日（✓ 完了にする・状態の変更・厳選完了・バンクから移す）で数えます。完了を別の状態に戻すと、その記録も消えます。キャラを削除したり実を外したりしても、完了した記録は残ります。</p>
        ${undated ? `<p class="muted">記録を始める前から完了していた実が ${undated} 個あります。完了した日が分からないため、グラフには入れていません。</p>` : ''}
        <p class="muted small">記録はメモのデータと一緒に保存され、書き出したファイルにも入ります。</p>
      </div>
    </section>`;
}

/* ---------- 画面：ランク計算 ---------- */

// 入力した値は本体データとは別のキーに保存する（メモのデータ形式には影響しない）
const RANK_KEY = 'wakuwaku-memo:rank-v1';
const RANK_FIELDS = ['cur', 'left', 'target', 'runMin', 'runSec', 'exp', 'dayHour', 'dayMin'];
function loadRankInput() {
  try {
    const o = JSON.parse(localStorage.getItem(RANK_KEY) || '{}');
    const out = {};
    RANK_FIELDS.forEach((k) => { out[k] = o && typeof o[k] === 'string' ? o[k].slice(0, 12) : ''; });
    return out;
  } catch (e) {
    return Object.fromEntries(RANK_FIELDS.map((k) => [k, '']));
  }
}
let rankInput = loadRankInput();
let rankStart = ''; // 始める日（保存しない。空なら今日）
function saveRankInput() {
  try { localStorage.setItem(RANK_KEY, JSON.stringify(rankInput)); } catch (e) { /* 保存できなくても計算はできる */ }
}

const fmtNum = (n) => Math.round(n).toLocaleString('ja-JP');
// 数字の欄を読む（空・数字以外は null）。全角数字やカンマも受け付ける
function rankNum(v) {
  const s = String(v ?? '').replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[,，\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function fmtDuration(sec) {
  // 10分未満は秒まで出す（1ランクあたりの時間など、短い時間の目安用）
  if (sec < 600) {
    const t = Math.ceil(sec);
    const ss = t % 60;
    return Math.floor(t / 60) ? (ss ? `${Math.floor(t / 60)}分${ss}秒` : `${Math.floor(t / 60)}分`) : `${ss}秒`;
  }
  const m = Math.ceil(sec / 60);
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (!h) return `${mm}分`;
  return mm ? `${fmtNum(h)}時間${mm}分` : `${fmtNum(h)}時間`;
}
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtDay(d) {
  const w = '日月火水木金土'[d.getDay()];
  const y = d.getFullYear() !== new Date().getFullYear() ? `${d.getFullYear()}年` : '';
  return `${y}${d.getMonth() + 1}月${d.getDate()}日（${w}）`;
}

// 入力から計算する。{ errors, notes, ...結果 } を返す
function rankCalc(inp) {
  const R = RANK_DATA;
  const cur = rankNum(inp.cur);
  const target = rankNum(inp.target);
  const left = rankNum(inp.left);
  const exp = rankNum(inp.exp);
  const runSec = (rankNum(inp.runMin) || 0) * 60 + (rankNum(inp.runSec) || 0);
  const daySec = (rankNum(inp.dayHour) || 0) * 3600 + (rankNum(inp.dayMin) || 0) * 60;
  const out = { errors: [], notes: [] };

  if (cur === null || target === null) {
    out.errors.push('今のランクと目標ランクを入れると計算します。');
    return out;
  }
  if (!Number.isInteger(cur) || !Number.isInteger(target) || cur < 1 || target > R.MAX_RANK) {
    out.errors.push(`ランクは 1〜${R.MAX_RANK} の整数で入れてください。`);
    return out;
  }
  if (target <= cur) {
    out.errors.push('目標ランクは今のランクより大きくしてください。');
    return out;
  }
  const step = R.total(cur + 1) - R.total(cur); // 今のランクから次のランクまでに要る経験値
  let earned = 0; // 今のランクの中ですでにためた分
  if (left !== null) {
    if (left > step || left < 1) {
      out.errors.push(`「次のランクまで」はランク${cur}だと 1〜${fmtNum(step)} の間になります。数字を確かめてください。`);
      return out;
    }
    earned = step - left;
  }
  out.cur = cur;
  out.target = target;
  out.need = R.total(target) - R.total(cur) - earned;
  out.hasLeft = left !== null;

  if (!exp) {
    out.notes.push('1回で得られる経験値を入れると、周回数が出ます。');
    return out;
  }
  out.runs = Math.ceil(out.need / exp);
  // 1ランク上げるのに要る周回数。今のランクと目標の手前、途中で1ランクあたりの経験値が変わる所を出す
  const points = [cur];
  [999, 1500, 2000, 2500].forEach((b) => { if (b > cur && b < target - 1) points.push(b); });
  if (target - 1 > cur) points.push(target - 1);
  out.perRank = [];
  points.forEach((r) => {
    const e = R.total(r + 1) - R.total(r);
    const prev = out.perRank[out.perRank.length - 1];
    if (prev && prev.exp === e) return; // 同じ経験値の区間はまとめる
    out.perRank.push({ from: r, exp: e, runs: Math.ceil(e / exp) });
  });
  // 999より上は区間の中で1ランクあたりが同じなので「ランクA〜B」とまとめて見せる
  out.perRank.forEach((p, i) => {
    const end = i + 1 < out.perRank.length ? out.perRank[i + 1].from : target;
    p.label = p.from >= 999 && end - p.from > 1 ? `ランク${p.from}〜${end}` : `ランク${p.from} → ${p.from + 1}`;
  });
  if (!runSec) {
    out.notes.push('1周の所要時間を入れると、かかる時間が出ます。');
    return out;
  }
  out.totalSec = out.runs * runSec;
  out.perRank.forEach((p) => { p.sec = p.runs * runSec; });
  if (!daySec) {
    out.notes.push('1日に遊ぶ時間を入れると、終わる日の目安が出ます。');
    return out;
  }
  out.perDay = Math.floor(daySec / runSec);
  if (!out.perDay) {
    out.notes.push('1日に遊ぶ時間が1周の時間より短いので、終わる日を出せません。');
    return out;
  }
  out.days = Math.ceil(out.runs / out.perDay);
  const [y, m, d] = (rankStart || todayStr()).split('-').map(Number);
  out.finish = new Date(y, m - 1, d + out.days - 1);
  return out;
}

function rankResultHtml() {
  const r = rankCalc(rankInput);
  if (r.errors.length) return `<div class="card rank-result"><p class="muted">${esc(r.errors[0])}</p></div>`;
  const rows = [
    [`ランク${r.cur} → ${r.target}に必要な経験値`, `${fmtNum(r.need)}`],
  ];
  if (r.runs) rows.push(['必要な周回数', `${fmtNum(r.runs)} 周`]);
  if (r.totalSec) rows.push(['かかる時間（合計）', `約 ${fmtDuration(r.totalSec)}`]);
  if (r.perDay) rows.push(['1日にできる周回', `${fmtNum(r.perDay)} 周`]);
  const perRank = r.perRank && r.perRank.length ? `
        <div class="rank-per">
          <p class="rank-per-title">1ランク上げるのにかかる時間</p>
          <dl class="rank-rows">
            ${r.perRank.map((p) => `<div><dt>${esc(p.label)}<small>1ランク ${fmtNum(p.exp)}</small></dt><dd>${p.sec ? `約 ${esc(fmtDuration(p.sec))}<small>${fmtNum(p.runs)} 周</small>` : `${fmtNum(p.runs)} 周`}</dd></div>`).join('')}
          </dl>
          ${r.perRank.length > 1 ? '<p class="muted small">ランクが上がるほど1ランクに要る経験値が増えるので、今のランクと目標の手前（途中で大きく変わるランクがあればそこも）を出しています。</p>' : ''}
        </div>` : '';
  return `
      <div class="card rank-result">
        ${r.finish ? `
        <p class="rank-finish-label">毎日続けたら終わる日の目安</p>
        <p class="rank-finish"><b>${esc(fmtDay(r.finish))}</b><small>${r.days === 1 ? '始めた日のうちに終わります' : `${fmtNum(r.days)}日目`}</small></p>` : ''}
        <dl class="rank-rows">
          ${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
        </dl>
        ${perRank}
        ${r.notes.map((n) => `<p class="muted">${esc(n)}</p>`).join('')}
        ${r.hasLeft ? '' : '<p class="muted small">「次のランクまで」が空なので、今のランクになったばかりとして計算しています。</p>'}
      </div>`;
}

function rankField(key, label, attrs = '') {
  return `<label class="field"><span>${label}</span><input data-rank="${key}" data-fk="rank-${key}" type="number" inputmode="numeric" min="0" value="${esc(rankInput[key])}" ${attrs}></label>`;
}
function rankTimeField(label, k1, u1, k2, u2, max2) {
  return `
        <div class="field">
          <span>${label}</span>
          <div class="time-pair">
            <label><input data-rank="${k1}" data-fk="rank-${k1}" type="number" inputmode="numeric" min="0" value="${esc(rankInput[k1])}" aria-label="${label}（${u1}）"><span>${u1}</span></label>
            <label><input data-rank="${k2}" data-fk="rank-${k2}" type="number" inputmode="numeric" min="0" max="${max2}" value="${esc(rankInput[k2])}" aria-label="${label}（${u2}）"><span>${u2}</span></label>
          </div>
        </div>`;
}

function viewRank() {
  return `
    <section class="rank-view">
      <h2>ランク計算</h2>
      <p class="muted">目標のランクまで何周・何時間かかるか、毎日続けたらいつごろ終わるかの目安を出します。</p>
      <div class="card">
        <div class="field-row">
          ${rankField('cur', '今のランク', `max="${RANK_DATA.MAX_RANK - 1}" placeholder="例：250"`)}
          ${rankField('target', '目標ランク', `max="${RANK_DATA.MAX_RANK}" placeholder="例：300"`)}
        </div>
        ${rankField('left', '次のランクまでの経験値（任意）', 'placeholder="ランク画面の「次のランクまで」の数字"')}
        <div class="field-row">
          ${rankTimeField('1周の所要時間', 'runMin', '分', 'runSec', '秒', 59)}
          ${rankField('exp', '1回で得られる経験値', 'placeholder="例：120000"')}
        </div>
        <div class="field-row">
          ${rankTimeField('1日に遊ぶ時間', 'dayHour', '時間', 'dayMin', '分', 59)}
          <label class="field"><span>始める日</span><input data-rank-start type="date" value="${esc(rankStart || todayStr())}"></label>
        </div>
      </div>
      <div id="rankResult">${rankResultHtml()}</div>
      <div class="card">
        <h3 class="card-title">計算のしかた</h3>
        <p class="muted">必要な経験値を1回の経験値で割り、端数は1周に切り上げています。終わる日は、1日に遊ぶ時間で回れる周回数（1周に満たない残り時間は数えない）を毎日続けたときの日付で、始める日を1日目として数えます。</p>
        <p class="muted small">ランクごとの必要経験値は、ランク2000までは <a href="${esc(RANK_DATA.source)}" target="_blank" rel="noopener">Game8のランク表</a>、2001〜${RANK_DATA.MAX_RANK}は <a href="${esc(RANK_DATA.source2)}" target="_blank" rel="noopener">モンスト攻略のこの記事</a> の値に合わせています。入力した値はこの端末にだけ保存されます。</p>
      </div>
    </section>`;
}

function updateRankResult() {
  const box = document.getElementById('rankResult');
  if (box) box.innerHTML = rankResultHtml();
}

/* ---------- 画面：データ ---------- */

function viewData() {
  const used = (() => {
    try {
      return new Blob([localStorage.getItem(STORE_KEY) || '']).size;
    } catch (e) {
      return 0;
    }
  })();
  return `
    <section>
      <h2>データ</h2>
      <div class="card">
        <h3 class="card-title">表示</h3>
        <div class="seg" role="group" aria-label="テーマ">
          ${[['', '端末に合わせる'], ['light', 'ライト'], ['dark', 'ダーク']].map(([v, l]) =>
            `<button class="${themeSetting() === v ? 'on' : ''}" data-action="theme" data-value="${v}">${l}</button>`).join('')}
        </div>
      </div>
      <a class="card link-card" href="#/fruits">
        <span><b>ほしい実の一覧に出す実</b><small>${state.settings.hiddenFruits.length ? `${state.settings.hiddenFruits.length} 種類を非表示中` : 'すべて表示中'}</small></span>
        <span aria-hidden="true">›</span>
      </a>
      <div class="card">
        <h3 class="card-title">書き出し・読み込み</h3>
        <p>メモはこの端末のブラウザに自動で保存されています。機種変更やバックアップのときは、ファイルに書き出してから別の端末で読み込んでください。</p>
        <div class="row-actions">
          <button class="btn primary" data-action="export">ファイルに書き出す</button>
          <button class="btn" data-action="import">ファイルから読み込む</button>
        </div>
        <input type="file" id="importFile" accept="application/json,.json" hidden>
        ${lastExportAt() ? `<p class="muted">最終書き出し：${new Date(lastExportAt()).toLocaleDateString('ja-JP')}</p>` : (state.characters.length ? '<p class="muted">まだ書き出し（バックアップ）をしたことがありません。</p>' : '')}
        ${backupStale() ? '<p class="backup-note">しばらくバックアップしていません。上の「ファイルに書き出す」から保存しておくと安心です。</p>' : ''}
        <p class="muted">キャラ ${state.characters.length} 体・バンクの実 ${state.bank.length} 種類${state.accounts.length ? `・アカウント ${state.accounts.length} 個` : ''}・使用量 約 ${Math.ceil(used / 1024)} KB</p>
      </div>
      <div class="card">
        <h3 class="card-title">サイトを最新の状態にする</h3>
        <p>更新したはずの内容が反映されないときに押します。サイトのファイルを取り直して開き直します。メモのデータは消えません。</p>
        <button class="btn" data-action="refresh-site">最新の状態にする</button>
      </div>
      <div class="card">
        <h3 class="card-title">全部消す</h3>
        <p>この端末に保存したキャラ・バンク・アカウントをすべて消します。元に戻せないので、先に書き出しておくと安心です。</p>
        <button class="btn danger" data-action="reset">すべてのデータを消す</button>
      </div>
      <p class="muted small">ブラウザのサイトデータを消すとメモも消えます。ホーム画面に追加すると、電波がなくても開けます。</p>
    </section>`;
}

/* ---------- ルーティング ---------- */

function currentRoute() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [name, id] = hash.split('/');
  return { name: name || 'chars', id: id ? decodeURIComponent(id) : '' };
}

function render() {
  ensureHistoryBase(); // 別タブの変更・読み込みなどで入れ替わった直後の操作も取りこぼさない
  const { name, id } = currentRoute();
  const active = document.activeElement?.dataset?.fk;
  const scrollY = window.scrollY;
  const views = {
    char: () => viewChar(id),
    todo: viewChars,
    chars: viewChars,
    fruits: viewFruitPicker,
    progress: viewProgress,
    rank: viewRank,
    data: viewData
  };
  const app = $('#app');
  if (name === 'bank') {
    // バンクはキャラ画面にまとめた。古い #/bank はキャラ画面のバンクを開いて案内する
    setUiBankOpen(true);
    bankScrollPending = true;
    try { history.replaceState(null, '', '#/chars'); } catch (e) { /* 書き換えられなくても表示はできる */ }
  }
  app.innerHTML = (views[name] || viewChars)();

  const tab = { char: 'chars', todo: 'chars', fruits: 'data', bank: 'chars', progress: 'chars' }[name] || name;
  $$('.tabbar a').forEach((a) => {
    const on = a.dataset.tab === tab;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });

  if (active) {
    const el = app.querySelector(`[data-fk="${CSS.escape(active)}"]`);
    if (el) {
      el.focus({ preventScroll: true });
      // 検索欄などはカーソルを末尾に戻す（入力のたびに再描画しても続けられるように）
      if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && typeof el.setSelectionRange === 'function') {
        try { const n = el.value.length; el.setSelectionRange(n, n); } catch (e) { /* 種類によっては選べない */ }
      }
    }
  }
  // 操作のたびの再描画でスクロール位置が飛ばないように戻す（画面遷移時は hashchange 側が先頭へ戻す）
  if (scrollY) window.scrollTo(0, scrollY);
  // 実の絞り込みチップの横スクロール位置も戻す
}

let lastRoute = '';
window.addEventListener('hashchange', () => {
  const r = location.hash;
  render();
  if (r !== lastRoute) window.scrollTo(0, 0);
  lastRoute = location.hash; // #/bank は #/chars に書き換わる
  scrollToBankIfPending();
});

// 描画のあとでバンクの位置まで動かす（古い #/bank やサマリーのボタンから来たとき）
function scrollToBankIfPending() {
  if (!bankScrollPending) return;
  bankScrollPending = false;
  const el = document.getElementById('bank-section');
  if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

/* ---------- ダイアログ ---------- */

// 開くときと同じ経路（下へスライド）で閉じてから、dialog を閉じる
function closeSheet(dlg) {
  if (!dlg?.open || dlg.classList.contains('closing')) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    dlg.close();
    return;
  }
  dlg.classList.add('closing');
  const done = (e) => {
    if (e.target !== dlg) return;
    dlg.removeEventListener('animationend', done);
    dlg.classList.remove('closing');
    dlg.close();
  };
  dlg.addEventListener('animationend', done);
}

function openBankDialog(b) {
  const form = $('#bankForm');
  form.reset();
  $('#bankDialogTitle').textContent = b ? 'バンクの実を編集' : 'バンクに実を登録';
  form.elements.id.value = b?.id || '';
  form.elements.fruit.innerHTML = fruitOptions(b?.fruitId || '', '— 実を選ぶ —');
  form.elements.grade.innerHTML = options(DATA.grades, b?.grade || DATA.defaultTarget);
  form.elements.count.value = b?.count || 1;
  form.elements.memo.value = b?.memo || '';
  form.elements.account.innerHTML = options(accountChoices(), b?.accountId ?? defaultAccount());
  form.elements.account.closest('.field').hidden = !state.accounts.length;
  $('#bankDialog').showModal();
}

$('#bankForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const data = {
    fruitId: f.fruit.value,
    grade: f.grade.value,
    count: Math.min(99, Math.max(1, Math.floor(Number(f.count.value)) || 1)),
    memo: f.memo.value.trim(),
    accountId: accountById(f.account.value) ? f.account.value : ''
  };
  if (!data.fruitId || !DATA.grades.includes(data.grade)) return;
  const existing = state.bank.find((x) => x.id === f.id.value);
  if (existing) {
    Object.assign(existing, data);
  } else {
    const same = state.bank.find((x) => x.fruitId === data.fruitId && x.grade === data.grade
      && x.memo === data.memo && x.accountId === data.accountId);
    if (same) same.count = Math.min(99, same.count + data.count);
    else state.bank.push({ id: uid(), ...data });
  }
  save();
  closeSheet($('#bankDialog'));
  render();
  const n = state.characters.filter((c) => bankPlanFor(c)).length;
  toast(n ? `バンクから移せば厳選完了になるキャラが${n}体います` : 'バンクに登録しました');
});

// バンクへまとめて登録するときの等級（あとから ✎ で変えられる）
const BANK_GRADE = DATA.defaultTarget;

// 選んだ実を1つずつバンクへ入れる。同じ実・等級・メモ・アカウントのものがあれば個数を足す
function addToBank(fruitIds, accountId) {
  for (const fruitId of fruitIds) {
    if (!fruitById(fruitId)) continue;
    const same = state.bank.find((x) => x.fruitId === fruitId && x.grade === BANK_GRADE
      && x.memo === '' && x.accountId === accountId);
    if (same) same.count = Math.min(99, same.count + 1);
    else state.bank.push({ id: uid(), fruitId, grade: BANK_GRADE, count: 1, memo: '', accountId });
  }
  save();
  render();
  const n = state.characters.filter((c) => bankPlanFor(c)).length;
  toast(`バンクに実を${fruitIds.length}つ登録しました${n ? `。移せば厳選完了になるキャラが${n}体います` : ''}`);
}

// キャラ一覧をアカウントで絞り込んでいるときは、新しく登録するものもそのアカウントにする
const defaultAccount = () => (charFilter !== 'all' && accountById(charFilter) ? charFilter : '');

function openAccountDialog(a) {
  const form = $('#accountForm');
  form.reset();
  $('#accountDialogTitle').textContent = a ? 'アカウントを編集' : 'アカウントを追加';
  form.elements.id.value = a?.id || '';
  form.elements.name.value = a?.name || '';
  form.elements.memo.value = a?.memo || '';
  $('#accountDialog').showModal();
}

$('#accountForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const data = { name: f.name.value.trim(), memo: f.memo.value.trim() };
  if (!data.name) return;
  const existing = accountById(f.id.value);
  if (existing) Object.assign(existing, data);
  else state.accounts.push({ id: uid(), ...data });
  save();
  closeSheet($('#accountDialog'));
  render();
  toast(`${data.name}を保存しました`);
});

function themeSetting() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : '';
  } catch (e) {
    return '';
  }
}

/* ---------- ほしい実をまとめて選ぶシート ---------- */

let picker = null; // { picked: [], limit, exclude: Set, bank, onDone(fruitIds, target, accountId) }

// limit は選べる残りの数、exclude はすでに選んでいる実（一覧に出さない）。
// bank: true はわくわくバンクへの登録用（数の上限なし・等級は選ばせない・アカウントを選ぶ）
function openPicker({ limit, exclude = [], bank = false, onDone }) {
  if (limit <= 0) {
    toast(`実は${MAX_CHAR_PLANS}つまでです`);
    return;
  }
  picker = { picked: [], limit, exclude: new Set(exclude), bank, onDone };
  const form = $('#pickForm');
  form.elements.target.innerHTML = options(DATA.grades, DATA.defaultTarget);
  form.elements.target.closest('.field').hidden = bank;
  form.elements.account.innerHTML = options(accountChoices(), defaultAccount());
  form.elements.account.closest('.field').hidden = !bank || !state.accounts.length;
  $('#pickTitle').textContent = bank ? 'バンクに入れる実を選ぶ' : 'ほしい実をまとめて選ぶ';
  renderPicker();
  $('#pickDialog').showModal();
}

function renderPicker() {
  if (!picker) return;
  const fruits = allFruits().filter((f) => !isHiddenFruit(f.id) && !picker.exclude.has(f.id));
  const full = picker.picked.length >= picker.limit;
  $('#pickNote').textContent = picker.bank
    ? `まとめて選べます。等級は${BANK_GRADE.replace('特級', '')}で登録し、あとから ✎ で変えられます。`
    : `あと${picker.limit}つまで選べます。タップした順に追加します。`;
  $('#pickBody').innerHTML = FRUIT_GROUPS.map(([label, test]) => {
    const list = fruits.filter(test);
    if (!list.length) return '';
    // 絆の実は、加撃・加撃速・加命撃（攻撃力が上がる3つ）をまとめて選べる
    const attackers = list.filter((f) => f.attack && BOND_SCOPES.includes(f.scope));
    return `
      <div class="pick-group">
        <div class="pick-group-head">
          <h3>${esc(label)}</h3>
          ${attackers.length >= 2 ? `<button type="button" class="btn ghost pick-set" data-action="pick-set" data-ids="${esc(attackers.map((f) => f.id).join(' '))}">${attackers.every((f) => picker.picked.includes(f.id)) ? '加撃系を外す' : `加撃系${attackers.length}つ`}</button>` : ''}
        </div>
        <div class="pick-list">
          ${list.map((f) => {
            const n = picker.picked.indexOf(f.id);
            return `<button type="button" class="pick${n >= 0 ? ' on' : ''}" data-action="pick-toggle" data-id="${esc(f.id)}"
              aria-pressed="${n >= 0}"${n < 0 && full ? ' disabled' : ''}>${n >= 0 ? `<b>${n + 1}</b>` : ''}${esc(f.short)}</button>`;
          }).join('')}
        </div>
      </div>`;
  }).join('') || '<p class="muted">選べる実がありません。「データ → ほしい実の一覧に出す実」で表示する実を増やせます。</p>';
  const ok = $('#pickOk');
  ok.textContent = picker.bank
    ? (picker.picked.length ? `${picker.picked.length}つ登録する` : '登録する')
    : (picker.picked.length ? `${picker.picked.length}つ追加する` : '追加する');
  ok.disabled = !picker.picked.length;
}

function pickToggle(ids, on) {
  for (const id of ids) {
    const i = picker.picked.indexOf(id);
    if (on && i < 0 && picker.picked.length < picker.limit) picker.picked.push(id);
    if (!on && i >= 0) picker.picked.splice(i, 1);
  }
  renderPicker();
}

$('#pickForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!picker?.picked.length) return;
  const { picked, onDone } = picker;
  const target = e.target.elements.target.value;
  const account = e.target.elements.account.value;
  picker = null;
  closeSheet($('#pickDialog'));
  onDone(picked, target, accountById(account) ? account : '');
});

$('#pickDialog').addEventListener('close', () => { picker = null; });

// 空いている枠から順に埋め、足りなければ後ろに足す
function fillPlans(list, fruitIds, target, make) {
  for (const fruitId of fruitIds) {
    const empty = list.find((x) => !x.fruitId);
    if (empty) Object.assign(empty, make(fruitId, target));
    else list.push(make(fruitId, target));
  }
}

/* ---------- 後回し ---------- */

// キャラを後回しにする（on）／通常に戻す（off）。取り消せるようにする
function setLater(list, on) {
  const targets = list.filter((c) => c && !c.done && !!c.later !== on);
  if (!targets.length) return;
  const before = JSON.stringify(state);
  const t = Date.now();
  for (const c of targets) {
    c.later = on;
    c.laterAt = on ? t : 0;
  }
  save();
  render();
  const who = targets.length === 1 ? targets[0].name : `${targets.length}体`;
  toast(on ? `${who}を後回しにしました` : `${who}を通常に戻しました`, () => {
    state = normalize(JSON.parse(before));
    save();
    render();
  });
}

let laterPicker = null; // { picked: Set<キャラID>, query }

// 後回しにできるキャラ（絞り込み中のアカウントの、厳選中で後回しでないキャラ）
function laterCandidates() {
  return state.characters
    .filter((c) => !c.done && !c.later && (charFilter === 'all' || c.accountId === charFilter))
    .sort((x, y) => x.name.localeCompare(y.name, 'ja'));
}

function openLaterPicker() {
  laterPicker = { picked: new Set(), query: '' };
  const search = $('#laterSearch');
  search.value = '';
  search.hidden = laterCandidates().length <= 8;
  renderLaterPicker();
  $('#laterDialog').showModal();
}

function renderLaterPicker() {
  if (!laterPicker) return;
  const all = laterCandidates();
  const q = laterPicker.query.trim().toLowerCase();
  const list = q ? all.filter((c) => c.name.toLowerCase().includes(q)) : all;
  const rest = (c) => c.plans.filter((p) => p.fruitId && p.status !== 'done' && fruitById(p.fruitId)).length;
  $('#laterNote').textContent = all.length
    ? '今すぐ厳選しなくていいキャラをタップして選びます。後回しにしたキャラは、キャラ画面の下の「後回し」にまとまります。'
    : '後回しにできる厳選中のキャラがいません。';
  $('#laterBody').innerHTML = list.length
    ? list.map((c) => {
      const on = laterPicker.picked.has(c.id);
      return `<button type="button" class="pick later-pick${on ? ' on' : ''}" data-action="later-toggle" data-id="${esc(c.id)}" aria-pressed="${on}">${on ? '<b>✓</b>' : ''}${esc(c.name)}${state.accounts.length && charFilter === 'all' ? `<small>${esc(accountName(c.accountId))}</small>` : ''}<small>残り${rest(c)}</small></button>`;
    }).join('')
    : (all.length ? '<p class="muted">検索に合うキャラはいません。</p>' : '');
  // 選んだあとで検索を変えても、選んだキャラは数に入れる（いなくなったキャラは外す）
  for (const id of [...laterPicker.picked]) if (!all.some((c) => c.id === id)) laterPicker.picked.delete(id);
  const n = laterPicker.picked.size;
  const ok = $('#laterOk');
  ok.textContent = n ? `${n}体を後回しにする` : '後回しにする';
  ok.disabled = !n;
}

$('#laterSearch').addEventListener('input', (e) => {
  if (!laterPicker) return;
  laterPicker.query = e.target.value;
  renderLaterPicker();
});

$('#laterForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!laterPicker?.picked.size) return;
  const ids = [...laterPicker.picked];
  laterPicker = null;
  closeSheet($('#laterDialog'));
  setLater(ids.map(charById), true);
});

$('#laterDialog').addEventListener('close', () => { laterPicker = null; });

/* ---------- 画面内の確認・入力（confirm / prompt の代わり） ---------- */

let askResolve = null;

// 確認なら true/false、input を渡すと入力した文字列（やめたら false）を返す
function ask({ title, text = '', ok = 'OK', danger = false, input = null }) {
  if (askResolve) askResolve(false);
  const form = $('#askForm');
  form.reset();
  $('#askTitle').textContent = title;
  $('#askText').textContent = text;
  $('#askText').hidden = !text;
  $('#askInputField').hidden = !input;
  $('#askInputLabel').textContent = input || '';
  const okBtn = $('#askOk');
  okBtn.textContent = ok;
  okBtn.className = `btn ${danger ? 'danger-solid' : 'primary'}`;
  return new Promise((resolve) => {
    askResolve = resolve;
    $('#askDialog').showModal();
    if (input) setTimeout(() => form.elements.value.focus(), 50);
  });
}

$('#askForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = !$('#askInputField').hidden;
  const value = input ? e.target.elements.value.value.trim() : true;
  if (input && !value) return;
  const resolve = askResolve;
  askResolve = null;
  closeSheet($('#askDialog'));
  resolve?.(value);
});

// 「やめる」・背景タップ・Esc で閉じたときは false
$('#askDialog').addEventListener('close', () => {
  if (askResolve) {
    askResolve(false);
    askResolve = null;
  }
});

/* ---------- 操作 ---------- */

function setCharPlan(c, k, key, value) {
  if (!c.plans[k]) return;
  applyPlan(c.plans[k], key, value);
  save();
}

function setFruitsHidden(ids, hidden) {
  const set = new Set(state.settings.hiddenFruits);
  for (const id of ids) {
    if (hidden) set.add(id);
    else set.delete(id);
  }
  state.settings.hiddenFruits = [...set];
  save();
  render();
}

function completeChar(c) {
  c.done = true;
  c.doneAt = Date.now();
  c.later = false;
  // 目標に届いた扱いにする（今の等級が空・目標より下なら目標にそろえる）
  for (const p of c.plans) {
    if (!p.fruitId) continue;
    if (p.target && (!p.current || gradeRank(p.current) > gradeRank(p.target))) p.current = p.target;
    p.status = 'done';
  }
  c.plans = c.plans.filter((p) => p.fruitId);
}

function addChar(name, plans = [], later = false) {
  const c = {
    id: uid(), name: name.slice(0, 40), race: '', hit: '', type: '', memo: '', element: '', count: 1,
    accountId: defaultAccount(), priority: false, later: !!later, laterAt: later ? Date.now() : 0, plans
  };
  state.characters.push(c);
  save();
  return c;
}

function applyPlan(p, key, value) {
  if (key === 'fruitId') {
    p.fruitId = value;
    if (value && !p.target) p.target = DATA.defaultTarget;
    if (!value) Object.assign(p, emptyPlan());
  } else if (key === 'current') {
    p.current = value;
    // 目標に届いたら完了、届いていなければ厳選中にする
    if (value && p.target && gradeRank(value) <= gradeRank(p.target)) p.status = 'done';
    else if (value && p.status === 'todo') p.status = 'doing';
  } else {
    p[key] = value;
  }
}

const actions = {
  async 'delete-char'(el) {
    const c = charById(el.dataset.id);
    if (!c) return;
    const ok = await ask({
      title: `「${c.name}」を削除しますか？`,
      text: '狙う実のメモも消えます。',
      ok: '削除する',
      danger: true
    });
    if (!ok || !charById(c.id)) return;
    const before = JSON.stringify(state);
    state.characters = state.characters.filter((x) => x !== c);
    save();
    if (currentRoute().name === 'char') location.hash = '#/chars';
    else render();
    toast(`${c.name}を削除しました`, () => {
      state = normalize(JSON.parse(before));
      save();
      render();
    });
  },
  'fruit-group'(el) {
    setFruitsHidden(el.dataset.ids.split(' '), el.dataset.value === 'hide');
  },
  'fruit-preset'(el) {
    const v = el.dataset.value;
    if (v === 'all') setFruitsHidden(state.settings.hiddenFruits.slice(), false);
    else setFruitsHidden(SPEED_HP_IDS, v === 'speed-hide');
  },
  'draft-pick'() {
    draft.rows = draft.rows.filter((r) => r.fruitId);
    openPicker({
      limit: MAX_CHAR_PLANS - draft.rows.length,
      exclude: draft.rows.map((r) => r.fruitId),
      onDone(ids, target) {
        fillPlans(draft.rows, ids, target, (fruitId, t) => ({ fruitId, target: t }));
        draft.rows = draft.rows.slice(0, MAX_CHAR_PLANS);
        render();
      }
    });
  },
  'pick-cplan'(el) {
    const c = charById(el.dataset.id);
    if (!c) return;
    const used = c.plans.filter((p) => p.fruitId);
    openPicker({
      limit: MAX_CHAR_PLANS - used.length,
      exclude: used.map((p) => p.fruitId),
      onDone(ids, target) {
        if (!charById(c.id)) return;
        fillPlans(c.plans, ids, target, (fruitId, t) => ({ ...emptyPlan(), fruitId, target: t }));
        c.plans = c.plans.filter((p) => p.fruitId).concat(c.plans.filter((p) => !p.fruitId)).slice(0, MAX_CHAR_PLANS);
        save();
        render();
        toast(`${c.name}に実を${ids.length}つ追加しました`);
      }
    });
  },
  'pick-toggle'(el) {
    if (!picker) return;
    pickToggle([el.dataset.id], !picker.picked.includes(el.dataset.id));
  },
  'pick-set'(el) {
    if (!picker) return;
    const ids = el.dataset.ids.split(' ');
    const allOn = ids.every((id) => picker.picked.includes(id));
    if (!allOn && picker.picked.filter((id) => !ids.includes(id)).length + ids.length > picker.limit) {
      toast(`あと${picker.limit - picker.picked.length}つしか選べません`);
    }
    pickToggle(ids, !allOn);
  },
  'draft-remove'(el) {
    draft.rows.splice(Number(el.dataset.n), 1);
    render();
  },

  'race-open'(el) {
    raceOpen = raceOpen === el.dataset.id ? '' : el.dataset.id;
    render();
  },
  'set-race'(el) {
    const c = charById(el.dataset.id);
    if (!c) return;
    c.race = el.dataset.value;
    raceOpen = '';
    save();
    render();
  },
  async 'set-race-other'(el) {
    const c = charById(el.dataset.id);
    if (!c) return;
    const v = await ask({ title: '種族を入力', input: '種族', ok: '決める' });
    if (!v || !charById(c.id)) return;
    c.race = v.slice(0, 20);
    raceOpen = '';
    save();
    render();
  },
  'char-count'(el) {
    const c = charById(el.dataset.id);
    if (!c) return;
    c.count = Math.min(99, Math.max(1, c.count + Number(el.dataset.d)));
    save();
    render();
  },
  'complete-char'(el) {
    const c = charById(el.dataset.id);
    if (!c) return;
    const before = JSON.stringify(state);
    completeChar(c);
    save();
    render();
    toast(`${c.name}を厳選完了にしました`, () => {
      state = normalize(JSON.parse(before));
      save();
      render();
    });
  },
  'reopen-char'(el) {
    const c = charById(el.dataset.id);
    if (!c) return;
    c.done = false;
    save();
    render();
    toast(`${c.name}を厳選中に戻しました`);
  },
  'later-on'(el) {
    const c = charById(el.dataset.id);
    if (!c || c.done) return;
    setLater([c], true);
  },
  'later-off'(el) {
    const c = charById(el.dataset.id);
    if (!c) return;
    setLater([c], false);
  },
  'later-fold'() {
    setUiLaterOpen(!uiLaterOpen);
    render();
  },
  'later-pick'() {
    openLaterPicker();
  },
  'later-toggle'(el) {
    if (!laterPicker) return;
    const id = el.dataset.id;
    if (laterPicker.picked.has(id)) laterPicker.picked.delete(id);
    else laterPicker.picked.add(id);
    renderLaterPicker();
  },
  'toggle-priority'(el) {
    const c = charById(el.dataset.id);
    if (!c) return;
    c.priority = !c.priority;
    save();
    render();
  },
  'remove-cplan'(el) {
    const c = charById(el.dataset.id);
    const k = Number(el.dataset.k);
    if (!c || !c.plans[k]) return;
    const before = JSON.stringify(state);
    const removed = c.plans.splice(k, 1)[0];
    save();
    render();
    if (removed.fruitId) {
      toast('狙う実を消しました', () => {
        state = normalize(JSON.parse(before));
        save();
        render();
      });
    }
  },
  'new-bank'() {
    openPicker({ limit: Infinity, bank: true, onDone: (ids, _t, accountId) => addToBank(ids, accountId) });
  },
  'edit-bank'(el) {
    openBankDialog(state.bank.find((b) => b.id === el.dataset.id));
  },
  'delete-bank'(el) {
    const b = state.bank.find((x) => x.id === el.dataset.id);
    if (!b) return;
    const before = JSON.stringify(state);
    state.bank = state.bank.filter((x) => x !== b);
    save();
    render();
    toast('バンクの実を消しました', () => {
      state = normalize(JSON.parse(before));
      save();
      render();
    });
  },
  'bank-complete'(el) {
    const c = charById(el.dataset.id);
    if (c) moveAllFromBank(c);
  },
  theme(el) {
    const v = el.dataset.value;
    try {
      if (v) localStorage.setItem(THEME_KEY, v);
      else localStorage.removeItem(THEME_KEY);
    } catch (e) { /* 保存できなくても、この表示中だけは切り替える */ }
    if (v) document.documentElement.setAttribute('data-theme', v);
    else document.documentElement.removeAttribute('data-theme');
    render();
  },
  'new-account'() {
    openAccountDialog(null);
  },
  'edit-account'(el) {
    openAccountDialog(accountById(el.dataset.id));
  },
  async 'delete-account'(el) {
    const a = accountById(el.dataset.id);
    if (!a || !await ask({
      title: `「${a.name}」を削除しますか？`,
      text: 'このアカウントのキャラとバンクの実は「メイン」に移ります。',
      ok: '削除する',
      danger: true
    })) return;
    state.accounts = state.accounts.filter((x) => x !== a);
    for (const c of state.characters) if (c.accountId === a.id) c.accountId = '';
    for (const b of state.bank) if (b.accountId === a.id) b.accountId = '';
    if (charFilter === a.id) charFilter = 'all';
    save();
    render();
  },
  'char-filter'(el) {
    charFilter = el.dataset.value;
    render();
  },
  'progress-weeks'(el) {
    progressWeeks = el.dataset.value === '26' ? 26 : 12;
    render();
  },
  'char-fruit'(el) {
    const id = el.dataset.value || '';
    charFruit = charFruit === id ? '' : id;
    render();
    // 一覧の下の方で絞り込んだときは、結果の先頭が見える位置まで戻す
    const top = $('#char-list-top');
    if (top) {
      const bar = $('.toolbar');
      const y = top.getBoundingClientRect().top + window.scrollY - (bar ? bar.offsetHeight : 0) - 70;
      if (window.scrollY > y) window.scrollTo(0, Math.max(0, y));
    }
  },
  'char-fruit-more'() {
    charFruitMore = !charFruitMore;
    render();
  },
  'char-show'(el) {
    charShow = el.dataset.value === 'open' ? 'open' : 'all';
    render();
  },

  export() {
    const json = JSON.stringify({ ...state, exportedAt: new Date().toISOString() }, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `wakuwaku-memo-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.json`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(`${name} を書き出しました`);
    try { localStorage.setItem(EXPORT_KEY, String(Date.now())); } catch (e) { /* 記録できなくても書き出し自体は完了 */ }
  },
  import() {
    $('#importFile')?.click();
  },
  async reset() {
    if (!await ask({
      title: 'すべてのデータを消しますか？',
      text: '元に戻せません。先にファイルへ書き出しておくと安心です。',
      ok: 'すべて消す',
      danger: true
    })) return;
    state = defaultState();
    save();
    render();
    toast('データを消しました');
  },
  'quick-done'(el) {
    const c = charById(el.dataset.rchar);
    if (!c) return;
    const plan = c.plans[Number(el.dataset.k)];
    if (!plan || !plan.fruitId || plan.status === 'done') return;
    const before = JSON.stringify(state);
    if (plan.target && (!plan.current || gradeRank(plan.current) > gradeRank(plan.target))) plan.current = plan.target;
    plan.status = 'done';
    save();
    render();
    const f = fruitById(plan.fruitId);
    toast(`${f ? f.short : '実'}を完了にしました`, () => {
      state = normalize(JSON.parse(before));
      save();
      render();
    });
  },
  'toggle-add'() {
    const open = addOpen === null ? state.characters.length === 0 : addOpen;
    addOpen = !open;
    render();
    if (addOpen) $('[data-form="add-char"] input[name="name"]')?.focus();
  },
  'done-fold'() {
    setUiDoneFolded(!uiDoneFolded);
    render();
  },
  'bank-fold'() {
    setUiBankOpen(!uiBankOpen);
    render();
  },
  'bank-show'() {
    setUiBankOpen(true);
    bankScrollPending = true;
    render();
    scrollToBankIfPending();
  },
  density(el) {
    setUiCompact(el.dataset.value === 'compact');
    render();
  },
  'clear-search'(el) {
    if (el.dataset.k === 'chars') charQuery = '';
    else if (el.dataset.k === 'bank') bankQuery = '';
    render();
  },
  async 'refresh-site'(el) {
    el.disabled = true;
    el.textContent = '更新しています…';
    // 保存しているメモ（localStorage）には触れず、サイトのファイルのキャッシュだけを消して取り直す
    try {
      writeNow();
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update().catch(() => {});
      }
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch (e) { /* 失敗しても再読み込みはする */ }
    location.reload();
  },
  'close-dialog'(el) {
    closeSheet(el.closest('dialog'));
  }
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const fn = actions[el.dataset.action];
  if (fn) {
    e.preventDefault();
    fn(el);
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;

  if (el.dataset.sort === 'chars') {
    charSort = el.value;
    render();
    return;
  }

  if (el.id === 'importFile') {
    const file = el.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      let next;
      try {
        const raw = JSON.parse(String(reader.result));
        if (!Array.isArray(raw.characters)) throw new Error('format');
        next = normalize(raw);
      } catch (err) {
        toast('このファイルは読み込めませんでした');
        return;
      }
      if (!await ask({
        title: 'ファイルを読み込みますか？',
        text: `キャラ ${next.characters.length} 体を読み込みます。今のデータは置き換わります。`,
        ok: '読み込む'
      })) return;
      {
        state = next;
        save();
        render();
        toast('読み込みました');
      }
    };
    reader.readAsText(file);
    el.value = '';
    return;
  }

  if (el.dataset.fruitToggle) {
    setFruitsHidden([el.dataset.fruitToggle], !el.checked);
    return;
  }

  if (el.dataset.draft === 'later') {
    draft.later = el.checked;
    return;
  }
  if (el.dataset.draft && el.dataset.draft !== 'name') {
    const row = draft.rows[Number(el.dataset.n)];
    if (row) row[el.dataset.draft] = el.value;
    return;
  }

  if (el.dataset.plan && el.dataset.char) {
    const c = charById(el.dataset.char);
    if (!c) return;
    setCharPlan(c, Number(el.dataset.k), el.dataset.plan, el.value);
    render();
    return;
  }

  if (el.dataset.charField && el.tagName === 'SELECT') {
    const c = charById(el.dataset.id);
    if (!c) return;
    c[el.dataset.charField] = el.value;
    save();
    render();
    return;
  }

  // キャラ一覧の行（今・目標・状態）
  if (el.dataset.rk) {
    const c = charById(el.dataset.rchar);
    if (c) setCharPlan(c, Number(el.dataset.k), el.dataset.rk, el.value);
    render();
  }
});

// 検索欄への入力を検索条件へ反映して再描画する。
// ⚠️ 日本語入力（IME変換中）は絶対に再描画しないこと。変換中は input イベントが
// 変換の途中経過でも発火するため、ここで render() が #app を作り直すと入力欄の
// DOMごと消えて変換が強制確定され、ローマ字がそのまま残ってしまう
// （例: 「みかづき」と打つと「ｍいｋあｄうｋい」になる）。
// 変換が確定すると isComposing=false の input が改めて届くので、そこで反映すればよい。
function applySearchInput(el) {
  if (el.dataset.search === 'chars') charQuery = el.value;
  else if (el.dataset.search === 'bank') bankQuery = el.value;
  render();
}

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.search) {
    if (e.isComposing) return; // IME変換中は再描画しない（上記コメント参照）
    applySearchInput(el);
    return;
  }
  if (el.dataset.draft === 'name') {
    draft.name = el.value;
    return;
  }
  // ランク計算の入力（再描画せず、結果の欄だけ書き換える）
  if (el.dataset.rank) {
    rankInput[el.dataset.rank] = el.value.slice(0, 12);
    saveRankInput();
    updateRankResult();
    return;
  }
  if (el.dataset.rankStart !== undefined) {
    rankStart = el.value === todayStr() ? '' : el.value;
    updateRankResult();
    return;
  }
  // （この下の通常フィールドは入力中に再描画しないのでIMEは壊れない）
  if (el.dataset.charField && el.tagName !== 'SELECT') {
    const c = charById(el.dataset.id);
    if (!c) return;
    const v = el.dataset.charField === 'name' ? el.value.trim() : el.value;
    if (el.dataset.charField === 'name' && !v) return; // 名前は空にしない
    c[el.dataset.charField] = v;
    save();
    return;
  }
});

// 変換確定の保険：ブラウザによっては確定直後の input が isComposing=false で
// 届かない場合があるため、compositionend でも検索欄なら反映する。
// （通常は直後の input と二重に走るが、同じ値での再描画なので無害）
document.addEventListener('compositionend', (e) => {
  const el = e.target;
  if (el.dataset && el.dataset.search) applySearchInput(el);
});

// キャラを名前だけで追加する
document.addEventListener('submit', (e) => {
  if (e.target.dataset.form !== 'add-char') return;
  e.preventDefault();
  const name = e.target.elements.name.value.trim();
  if (!name) return;
  const picked = draft.rows.filter((r) => r.fruitId)
    .map((r) => ({ ...emptyPlan(), fruitId: r.fruitId, target: r.target }));
  const later = draft.later;
  const c = addChar(name, picked, later);
  draft = newDraft();
  render();
  $('[data-form="add-char"] input[name="name"]')?.focus();
  const tail = later ? '・後回し' : '';
  toast(picked.length ? `${c.name}を追加しました（実 ${picked.length} つ${tail}）` : `${c.name}を追加しました${later ? '（後回し）' : ''}`);
});

// ダイアログの外側（背景）をタップしたら閉じる
$$('dialog').forEach((dlg) => {
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) closeSheet(dlg);
  });
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeSheet(dlg);
  });
});

/* ---------- トースト・オフライン表示 ---------- */

let toastTimer = null;
function toast(text, undo) {
  const t = $('#toast');
  t.textContent = text;
  if (undo) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = '元に戻す';
    b.addEventListener('click', () => {
      undo();
      t.classList.remove('show');
    });
    t.append(b);
  }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), undo ? 5000 : 2400);
}

function updateOnline() {
  $('#offlineBadge').hidden = navigator.onLine;
}
window.addEventListener('online', updateOnline);
window.addEventListener('offline', updateOnline);

/* ---------- 初期化 ---------- */

function init() {
  $('#raceList').innerHTML = DATA.races.map((r) => `<option value="${esc(r)}"></option>`).join('');
  updateOnline();
  render();
  lastRoute = location.hash;
  scrollToBankIfPending();

  // 別タブで変更されたら読み直す
  window.addEventListener('storage', (e) => {
    if (e.key === STORE_KEY) {
      state = loadState();
      render();
    }
  });
}

init();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
