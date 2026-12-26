'use strict';

/* =========================================================
   地产大亨 · 客户端
   ========================================================= */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const HOP_MS = 165;
const AVATARS = ['🐼', '🦊', '🐯', '🐰', '🐨', '🐵', '🦁', '🐸', '🦢', '🀄️', '🐷', '🛵', '🎱', '🍎'];
// 与服务端 engine.js 保持一致：避开红/绿（红=旅馆、绿=房屋）
const COLORS = ['#6366f1', '#3b82f6', '#06b6d4', '#f59e0b', '#a855f7', '#d946ef', '#ec4899', '#94a3b8'];
const TOMATO_COST = 1;       // 与服务端 TOMATO_COST 保持一致：丢一颗番茄的花费（钱进银行）
const TOMATO_BULK = 10;      // 与服务端 TOMATO_BULK 保持一致：「🍅×10」一次连丢几颗
const TOMATO_COOLDOWN_MS = 1500;       // 单颗丢完的解禁时间（与服务端一致）
const TOMATO_BULK_COOLDOWN_MS = 8000;  // 连丢一整串之后的解禁时间（与服务端一致）
const ROSE_COST = 2;         // 与服务端 ROSE_COST 保持一致：送一朵玫瑰的花费（钱转给对方）
const ROSE_BULK = 10;        // 与服务端 ROSE_BULK 保持一致：「🌹×10」一次送几朵
const ROSE_COOLDOWN_MS = 1500;         // 单朵送完的解禁时间（与番茄各自独立）
const ROSE_BULK_COOLDOWN_MS = 8000;    // 连送一整束之后的解禁时间

/* ---------------------------------------------------------
   私密链接的「入场券」：?sharecode=xxx
   私密应用（*.app.workbuddy.host）就是个 403 门禁：
     · 裸域名 / 只带 ?room=xxx  → 403（连 HTML 都不给）
     · 带 ?sharecode=<应用码>   → 200，并下发 __wb_rsc cookie（30 天）
     · 无 cookie 时连 app.js / style.css 都是 403
   所以凡是要「交到别人手上」的 URL，都必须把 sharecode 一起带上。
   房主自己靠 cookie 就能进，很容易在地址栏看不到这个参数 —— 这里用
   localStorage 兜一层，记住第一次见到的应用码。
   --------------------------------------------------------- */
const SHARE_KEY = 'mpg_share';        // 兜底：记住本应用的分享码

/** 取出网关参数；地址栏里没有（靠 cookie 进来 / 从收藏夹打开）就用记住的补上 */
function gateParams() {
  const p = new URLSearchParams(location.search);
  const code = p.get('sharecode');
  if (code) {
    try { localStorage.setItem(SHARE_KEY, code); } catch (e) { /* 隐私模式忽略 */ }
  } else {
    let saved = '';
    try { saved = localStorage.getItem(SHARE_KEY) || ''; } catch (e) { /* ignore */ }
    if (saved) p.set('sharecode', saved);
  }
  return p;
}

/** 邀请链接：保留 sharecode 等网关参数，只把房间号换成当前的 */
function shareUrl(rid) {
  const p = gateParams();
  p.delete('room');                   // 房间号以当前为准，避免旧值残留
  if (rid) p.set('room', rid);
  const qs = p.toString();
  return `${location.origin}${location.pathname}${qs ? '?' + qs : ''}`;
}

/** 回首页：同样要留住网关参数，否则退房/退出后一刷新就是 403 */
function goLobby() {
  const p = gateParams();
  p.delete('room');
  const qs = p.toString();
  const url = location.pathname + (qs ? '?' + qs : '');
  if (url === location.pathname + location.search) location.reload();  // 地址没变也得重新载入
  else location.href = url;
}

/* socket.io 的握手与轮询 URL 也带上 sharecode：网关在没有 cookie 时对子请求
   一律 403，光靠浏览器 cookie 有极小概率赶不上首次握手。不带 sharecode 的
   公开链接行为完全不变（不传 query）。 */
const SOCK_OPTS = { reconnectionDelay: 600, reconnectionDelayMax: 4000 };
const SHARE_CODE = gateParams().get('sharecode') || '';
if (SHARE_CODE) SOCK_OPTS.query = { sharecode: SHARE_CODE };
const socket = io(SOCK_OPTS);

let BOARD = [];
let GROUPS = {};
let S = null;            // 服务器权威状态
let myId = null;
let myToken = localStorage.getItem('mpg_token') || null;
// 上次所在的房间号：切后台被系统回收、刷新页面、重开浏览器后，靠它自动回到牌桌
let roomId = localStorage.getItem('mpg_room') || null;
let joinedOnce = false;
let everConnected = false;      // 区分「页面刚加载就自动回房」和「网络断了又接上」
let resuming = false;           // 回房请求进行中，避免 connect / visibilitychange 重复发
let joinedSocketId = null;      // 已经在这条 socket 连接上回过房（换个 id 就得重新 join）
let soundOn = localStorage.getItem('mpg_sound') !== '0';
let bankOpen = false;     // 🏦 银行面板开着吗（状态刷新时用它决定要不要重绘）
let bankDraft = null;     // 银行输入框草稿，重绘时不丢玩家已经填的数字
let bankTab = 'bank';     // 银行面板当前看的是哪一档：'bank'（银行贷款）/ 'shark'（🦈 高利贷）
let sharkDraft = null;    // 🦈 高利贷输入框草稿

const tileEls = [];
const tokenEls = {};
const buildEls = [];      // 🏠 建筑标记（画在地块色带里），按地块索引缓存
const lmkEls = [];        // 🏛 地标牌（画在棋盘内侧、紧贴地块），按地块索引缓存
const vpos = {};          // 视觉位置（用于动画）
const animating = new Set();
let boardBuilt = false;
let chatUnread = 0;
let activeTab = 'log';

/* =========================================================
   小工具
   ========================================================= */
const fmt = (n) => '¥' + Number(n || 0).toLocaleString('zh-CN');
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};

/* =========================================================
   ⏱ 服务端时钟校准
   ---------------------------------------------------------
   所有倒计时都是「服务端绝对 deadline − 现在」。如果「现在」用本机的 Date.now()，
   一旦手机 / 电脑的系统时间比服务器快或慢几秒，这个差值就会**原样**跑到屏幕上：
   10 秒的入座窗显示成 12、13 秒，60 秒的回合显示成 63、62 秒（ceil 让边界再多吃一秒）。

   服务端每帧 state 都带 `now`，收到时记下 `state.now − 本机到达时刻`：
     · 本机慢 k 秒 → state.now 比本机大 k，这条差值 ≈ k + 单向网络延迟
     · 单向延迟永远 ≥ 0，所以**取近 60 秒内的最大值**就等于「延迟最小的那次」≈ 真实钟差
   校准后 `srvNow() = Date.now() + srvSkew`，直接可用服务端的 deadline 相减。
   冷启动没样本时 srvSkew = 0，退化成原来的行为（不会更差）。

   ⛔ 只给倒计时用。丢番茄 / 送玫瑰的冷却、动画、音效那些是本机自己的计时，
      走 Date.now() 才对，别一起换掉。
   ========================================================= */
const SRV_SKEW_WINDOW_MS = 25000;   // 只信最近 25 秒的样本（手机被系统校时后旧样本要尽快作废）
// 钟被**往回调**（自动对时 / 手动改时间 / 时区跳变）时，「取最大值」会抱着旧样本不放，得推倒重来。
// 单向延迟抖动一般不到 1 秒，所以「连续 3 帧都比现值低 1.5 秒以上」判为钟变了、不是网络慢。
// （反向 —— 钟变慢 —— 不需要这个：取最大值天然会挑到新的、更大的样本。）
const SRV_SKEW_RESET_MS = 1500;
const SRV_SKEW_RESET_N = 3;
let srvSkew = 0;
let srvSkewSamples = [];            // [{ at, skew }]，按时间顺序进
let srvSkewLowStreak = 0;
/** 收到 state 时调用：state.now 是服务端「发这一帧」的时刻 */
function noteServerClock(state, arrivedAt) {
  if (!state || typeof state.now !== 'number' || !Number.isFinite(state.now)) return;
  const skew = state.now - arrivedAt;
  if (srvSkew !== 0 && skew < srvSkew - SRV_SKEW_RESET_MS) {
    if (++srvSkewLowStreak >= SRV_SKEW_RESET_N) { srvSkewSamples = []; srvSkewLowStreak = 0; }
  } else {
    srvSkewLowStreak = 0;
  }
  srvSkewSamples.push({ at: arrivedAt, skew });
  const cut = arrivedAt - SRV_SKEW_WINDOW_MS;
  while (srvSkewSamples.length && srvSkewSamples[0].at < cut) srvSkewSamples.shift();
  let best = -Infinity;
  for (const s of srvSkewSamples) if (s.skew > best) best = s.skew;
  srvSkew = best === -Infinity ? 0 : best;
}
// 📱 手机切回前台 = 很可能刚被系统校过时（尤其iOS 锁屏期间）：
//    旧样本一律作废，下一帧 state 直接按新钟重算，别让「少 2 秒」撑满整个样本窗口。
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  srvSkewSamples = [];
  srvSkewLowStreak = 0;
});
/** 服务端时钟的「现在」 */
function srvNow() { return Date.now() + srvSkew; }/** deadline → 剩余毫秒（按服务端时钟） */
function leftMs(deadline) { return Math.max(0, (deadline || 0) - srvNow()); }
/**
 * deadline → 屏幕上的秒数，并**封顶到总时长**。
 * 封顶是最后一道保险：就算钟差估偏了、或者服务端多给了几毫秒，10 秒的窗口也绝不会冒出 11、12。
 */
function secLeft(deadline, totalMs) {
  const sec = Math.ceil(leftMs(deadline) / 1000);
  if (!totalMs) return sec;
  return Math.min(sec, Math.ceil(totalMs / 1000));
}

function toast(text, kind = '', ms = 2200) {
  const t = el('div', 'toast ' + kind, text);
  $('#toasts').appendChild(t);
  setTimeout(() => {
    t.classList.add('fadeout');
    setTimeout(() => t.remove(), 320);
  }, ms);
}

/* ---- 音效（WebAudio 合成，无外部资源） ---- */
let actx = null;
function beep(freq, dur = 0.09, type = 'sine', gain = 0.05) {
  if (!soundOn) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator();
    const g = actx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, actx.currentTime);
    g.gain.setValueAtTime(gain, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + dur);
    o.connect(g).connect(actx.destination);
    o.start();
    o.stop(actx.currentTime + dur);
  } catch (e) { /* ignore */ }
}
const sfx = {
  dice: () => { beep(320, 0.06, 'square', 0.04); setTimeout(() => beep(480, 0.07, 'square', 0.04), 110); },
  hop: () => beep(680, 0.045, 'triangle', 0.028),
  coin: () => { beep(880, 0.07, 'sine', 0.05); setTimeout(() => beep(1320, 0.1, 'sine', 0.04), 70); },
  pay: () => { beep(420, 0.09, 'sawtooth', 0.035); setTimeout(() => beep(300, 0.12, 'sawtooth', 0.03), 90); },
  buy: () => { [523, 659, 784].forEach((f, i) => setTimeout(() => beep(f, 0.12, 'sine', 0.045), i * 80)); },
  build: () => { [392, 523, 659, 880].forEach((f, i) => setTimeout(() => beep(f, 0.13, 'triangle', 0.05), i * 70)); },
  bad: () => { beep(200, 0.18, 'sawtooth', 0.045); },
  notice: () => { [660, 990].forEach((f, i) => setTimeout(() => beep(f, 0.1, 'triangle', 0.042), i * 95)); },
  win: () => { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => beep(f, 0.22, 'sine', 0.05), i * 130)); },
  /** 🍅 番茄砸中：白噪声「啪」+ 一下低频闷响（纯合成，不带音频文件）；vol 用于连丢时把音量压下来 */
  splat: (vol = 1) => {
    if (!soundOn) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const dur = 0.22;
      const buf = actx.createBuffer(1, Math.floor(actx.sampleRate * dur), actx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3.2);
      const src = actx.createBufferSource();
      src.buffer = buf;
      const bp = actx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 1100; bp.Q.value = 0.9;
      const g = actx.createGain();
      g.gain.setValueAtTime(0.13 * vol, actx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + dur);
      src.connect(bp).connect(g).connect(actx.destination);
      src.start();
    } catch (e) { /* ignore */ }
    beep(150, 0.09, 'sine', 0.09 * vol);
  },
  /** 🌹 送花命中：一串清脆的上行「叮咚」（纯合成）；vol 用于连送时压低 */
  petal: (vol = 1) => { [1046.5, 1318.5, 1568].forEach((f, i) => setTimeout(() => beep(f, 0.14, 'sine', 0.04 * vol), i * 85)); },
  /**
   * 🎆 烟花爆裂：一声「咻——啪」。
   * 前半是上行的滑音（升空），后半是白噪声的短促爆裂（炸开）——
   * 全程纯 WebAudio 合成，不带任何音频文件。`vol` 用来把连发的音量压下来。
   */
  firework: (vol = 1) => {
    if (!soundOn) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const t0 = actx.currentTime;
      // 升空滑音
      const o = actx.createOscillator();
      const g = actx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(280, t0);
      o.frequency.exponentialRampToValueAtTime(1250, t0 + 0.3);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.032 * vol, t0 + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.34);
      o.connect(g).connect(actx.destination);
      o.start(t0); o.stop(t0 + 0.36);
      // 爆裂（白噪声 + 带通）
      const dur = 0.34;
      const buf = actx.createBuffer(1, Math.floor(actx.sampleRate * dur), actx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 2.6);
      const src = actx.createBufferSource();
      src.buffer = buf;
      const bp = actx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 1500; bp.Q.value = 0.7;
      const g2 = actx.createGain();
      g2.gain.setValueAtTime(0.0001, t0 + 0.3);
      g2.gain.exponentialRampToValueAtTime(0.06 * vol, t0 + 0.34);
      g2.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.64);
      src.connect(bp).connect(g2).connect(actx.destination);
      src.start(t0 + 0.3); src.stop(t0 + 0.66);
      beep(120, 0.12, 'sine', 0.03 * vol);
    } catch (e) { /* ignore */ }
  }
};

/* =========================================================
   大厅
   ========================================================= */
let pickedAvatar = AVATARS[Math.floor(Math.random() * AVATARS.length)];

function initLobby() {
  const picker = $('#avatarPick');
  picker.innerHTML = '';
  AVATARS.forEach((a, i) => {
    const b = el('button', a === pickedAvatar ? 'on' : '', a);
    b.onclick = () => {
      pickedAvatar = a;
      $$('#avatarPick button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      beep(600, 0.05, 'sine', 0.03);
    };
    picker.appendChild(b);
  });

  $('#nameInput').value = localStorage.getItem('mpg_name') || '';
  const urlRoom = new URLSearchParams(location.search).get('room');
  if (urlRoom) $('#codeInput').value = urlRoom.toUpperCase();
  updateResumeBtn();
}

/* =========================================================
   上一局存档 / 自动回房
   以前只有「页面没关、socket 自己重连上」才回得去：一旦切到后台被系统回收、
   或者手动刷新了页面，roomId 和 token 只存在内存里，回来就只剩一个首页，
   连牌桌的门都找不到。现在把房间号也存进 localStorage，并给首页一个入口。
   ========================================================= */

function rememberRoom(rid) {
  if (!rid) return;
  roomId = rid;
  try { localStorage.setItem('mpg_room', String(rid)); } catch (e) { /* 隐私模式下忽略 */ }
  updateResumeBtn();
}

function forgetRoom() {
  roomId = null;
  try { localStorage.removeItem('mpg_room'); } catch (e) { /* ignore */ }
  updateResumeBtn();
}

/** 首页「继续上一局」按钮：只有手里确实存着一局时才露面 */
function updateResumeBtn() {
  const btn = $('#btnResume');
  if (!btn) return;
  const rid = roomId || localStorage.getItem('mpg_room');
  btn.classList.toggle('hidden', !rid);
  const sub = $('#resumeSub');
  if (sub && rid) sub.textContent = `房间 ${rid} · 回到刚才的牌桌，不用重新加入`;
}

/** 本地是不是正停在一局对局里（不是停在大厅）—— 用来判断「房间没了」要不要把人请出来 */
function inLiveGame() {
  return !!S && !!S.phase && S.phase !== 'lobby';
}

/**
 * 我在这局是观战者吗？
 * 服务端把观战者的 id 也当 `playerId` 下发（见 joined 事件），所以 `myId` 有值、但**不在 players 里**：
 * 所有 `players.find(id === myId)` 自然落空 → 「能不能操作」天然是 false（服务端也会拒）。
 * 这里只用来决定「哪些按钮要藏、文案怎么写」。
 */
function isWatcher() {
  return !!(S && Array.isArray(S.spectators) && S.spectators.some((s) => s.id === myId));
}

/**
 * 「这一局已经不在服务器上了」的专用弹窗。
 *
 * 为什么会走到这里：服务端重启过（发版 / 崩溃），而这个房间没能从快照里恢复（或者这局早就散了）。
 * 以前这里只弹一条 toast 就完事，界面还停在旧棋盘上 —— 倒计时不动、点什么服务端都「查无此房」，
 * 玩家看到的完全是「卡死」，只能自己刷新页面。现在明确告诉他发生了什么、下一步点哪里。
 */
function showRoomLostModal() {
  const rid = roomId || '—';
  openModal(`
    <h3 class="mc-title">🔌 这一局已经不在服务器上了</h3>
    <p class="mc-sub">房间 <b>${esc(String(rid))}</b> 已失效 —— 服务端刚重启过，这一局没能接回来。</p>
    <p class="mc-sub">继续停在这里的话，界面上点什么都不会有反应。</p>
    <div class="mc-actions" style="margin-top:14px">
      <button class="btn btn-primary" onclick="location.replace(location.pathname)">回首页重开一局</button>
    </div>
  `, { locked: true });
}

/** 有存档就自动回到原来的房间；房间已散场则清掉存档，免得首页挂着一条回不去的入口 */
function tryResumeRoom(firstLoad) {
  // 服务端只认最近一次 bind 的 socketId，所以【换了一条连接就必须重新 join 一次】，
  // 不能因为「内存里还留着 S」就以为已经在牌桌上（那正是切后台回来收不到状态的原因）
  if (resuming || !socket.connected) return;
  if (joinedSocketId && joinedSocketId === socket.id) return;
  const rid = roomId || localStorage.getItem('mpg_room');
  const tk = myToken || localStorage.getItem('mpg_token');
  if (!rid || !tk) return;
  resuming = true;
  socket.emit('room:join', { roomId: rid, token: tk, name: myName(), emoji: pickedAvatar }, (res) => {
    resuming = false;
    if (res && !res.error) {
      joinedSocketId = socket.id;
      // restored：服务端刚重启过（多半是发版），这一局是从快照接回来的 → 说明白，别让人以为掉线了
      if (res.restored) return toast('服务端刚更新过，这一局已经自动接回来了', 'good');
      return toast(firstLoad ? '已回到上一局' : '已重新连接', 'good');
    }
    forgetRoom();
    // 房间没了，而我们本地还停在一局里 → 必须把人从那张冻结的旧棋盘里请出来
    if (inLiveGame()) return showRoomLostModal();
    if (!firstLoad) toast('原来的房间已经结束了', 'bad');
  });
}

/**
 * 自愈：重新 join 一次，把自己从「服务端认为我掉线」里接回来。
 *
 * 触发条件很苛刻（见 socket.on('state') 里那处调用）：**服务端说我已经掉线，可我这条连接
 * 还在收状态推送** —— 这本身就自相矛盾，只可能是旧连接的 disconnect 晚到（弱网重连 / 切后台 /
 * 同 token 多开）在服务端把状态打脏了。
 * 后端的 `isCurrentSocket` 守卫修好之后理论上不会再触发，这里留一道兜底：
 * 免得玩家卡在「界面上显示自己掉线、游乐场等功能全点不动」，只能自己刷新页面。
 */
let reasserting = false;
let lastReassertAt = 0;
function reassertConnection() {
  if (reasserting || !socket.connected) return;
  const rid = roomId || localStorage.getItem('mpg_room');
  const tk = myToken || localStorage.getItem('mpg_token');
  if (!rid || !tk) return;
  const now = Date.now();
  if (now - lastReassertAt < 5000) return;     // 最多 5 秒一次，别把服务端打爆
  lastReassertAt = now;
  reasserting = true;
  socket.emit('room:join', { roomId: rid, token: tk, name: myName(), emoji: pickedAvatar }, (res) => {
    reasserting = false;
    if (res && !res.error) {
      joinedSocketId = socket.id;
      toast('已重新接上，操作恢复正常', 'good');
    }
  });
}

function myName() {
  const v = ($('#nameInput').value || '').trim();
  return v || '玩家' + Math.floor(Math.random() * 900 + 100);
}

$('#btnCreate').onclick = () => {
  localStorage.setItem('mpg_name', myName());
  socket.emit('room:create', { name: myName(), emoji: pickedAvatar, token: myToken }, (res) => {
    if (res && res.error) return toast(res.error, 'bad');
    afterEnter(res);
  });
};

$('#btnJoin').onclick = () => {
  const code = ($('#codeInput').value || '').trim().toUpperCase();
  if (code.length < 4) return toast('请输入 4 位房间号', 'bad');
  localStorage.setItem('mpg_name', myName());
  socket.emit('room:join', { roomId: code, name: myName(), emoji: pickedAvatar, token: myToken }, (res) => {
    if (res && res.error) return toast(res.error, 'bad');
    afterEnter(res);
  });
};

/**
 * 👀 进房之后再选择观战：坐下的人一键退到观战席，**座位立刻让出来**（别人能补进来）。
 * 想再打就点大厅的「🪑 入座参战」，来回切换不会产生新身份（token 不变）。
 */
$('#btnSpectate').onclick = () => {
  const btn = $('#btnSpectate');
  if (btn.disabled) return;
  btn.disabled = true;
  socket.emit('room:spectate', (res) => {
    btn.disabled = false;
    if (res && res.error) return toast(res.error, 'bad');
    toast('👀 已退到观战席，只看不打', 'good');
  });
};

$('#codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnJoin').click(); });
$('#nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnCreate').click(); });

function afterEnter(res) {
  if (!res) return;
  myToken = res.token;
  localStorage.setItem('mpg_token', myToken);
  roomId = res.roomId;
  joinedOnce = true;
  rememberRoom(res.roomId);
  $('#lobbyHome').classList.add('hidden');
  $('#lobbyRoom').classList.remove('hidden');
  beep(700, 0.09, 'sine', 0.04);
  // 坐不进去（满员 / 已开局）时服务端会把我们安排到观战席：说清楚为什么，
  // 不然玩家会以为自己「加入」了却动不了。
  if (res.spectator && res.fallback) toast(`${res.fallback}，先给你安排在观战席`, 'bad');
}

/* 首页「继续上一局」：手动回到存档里的牌桌（自动回房失败时的兜底入口） */
$('#btnResume').onclick = () => {
  const rid = roomId || localStorage.getItem('mpg_room');
  const tk = myToken || localStorage.getItem('mpg_token');
  if (!rid || !tk) return toast('没有可以继续的对局', 'bad');
  if (!socket.connected) socket.connect();
  localStorage.setItem('mpg_name', myName());
  socket.emit('room:join', { roomId: rid, token: tk, name: myName(), emoji: pickedAvatar }, (res) => {
    if (res && res.error) { forgetRoom(); return inLiveGame() ? showRoomLostModal() : toast(res.error, 'bad'); }
    afterEnter(res);
  });
};

$('#btnCopyCode').onclick = () => {
  const url = shareUrl(roomId);
  navigator.clipboard?.writeText(url).then(
    () => toast('已复制邀请链接，发给朋友吧', 'good'),
    () => toast('房间号：' + roomId, 'gold')
  );
};

$('#btnLeaveRoom').onclick = () => {
  forgetRoom();                       // 先清存档再跳走，否则刷新后会被自动拉回房间
  socket.emit('room:leave');
  goLobby();
};

$('#btnReady').onclick = () => {
  const me = S && S.players.find((p) => p.id === myId);
  socket.emit('player:ready', !(me && me.ready));
};

$('#btnStart').onclick = () => socket.emit('game:start');

// 🪑 一键入座：观战 → 参战。服务端会重新下发 joined（新 playerId），
// myId 跟着换，观战视角自动变成玩家视角 —— 这里只负责点一下 + 给个反馈。
$('#btnSit').onclick = () => {
  const btn = $('#btnSit');
  if (btn.disabled) return;
  btn.disabled = true;                       // 防连点：双击不会坐出两个身份来
  socket.emit('room:sit', (res) => {
    btn.disabled = false;
    if (res && res.error) return toast(res.error, 'bad');
    beep(660, 0.1, 'sine', 0.05);
    toast('🪑 已入座，现在可以一起玩了', 'good');
  });
};
$('#btnAddBot').onclick = () => {
  socket.emit('room:addBot');
  beep(520, 0.08, 'sine', 0.04);
};

// 人机难度（大厅二选一）：房主能点，其他人只读
$('#diffPick').querySelectorAll('[data-diff]').forEach((b) => {
  b.onclick = () => {
    if (!S || S.hostId !== myId) return;
    socket.emit('room:difficulty', b.dataset.diff);
    beep(460, 0.06, 'sine', 0.03);
  };
});
$('#btnQuit').onclick = () => {
  if (confirm('确定要退出本局吗？')) {
    forgetRoom();                     // 主动退出 = 不用再回来，存档一并清掉
    socket.emit('room:leave');
    goLobby();
  }
};

$('#btnSound').onclick = () => {
  soundOn = !soundOn;
  localStorage.setItem('mpg_sound', soundOn ? '1' : '0');
  $('#btnSound').textContent = soundOn ? '🔊' : '🔇';
};
$('#btnSound').textContent = soundOn ? '🔊' : '🔇';

$('#btnHelp').onclick = showRules;
/* =========================================================
   3D 棋盘视图（S1：只读渲染）—— 顶栏 🌐 与 2D 棋盘二选一。
   渲染层是 board3d/view3d.js（与独立观战页共用同一份代码）；
   这里只做：懒加载、挂载、把服务端快照喂给它。所有操作
   仍然走 2D 动作栏 / 弹窗，3D 不 emit 任何指令。
   ========================================================= */
let V3 = null;              // view3d 模块（懒加载后缓存）
let v3Loading = null;       // 并发加载去重
let board3dOn = false;      // 当前是否 3D 视图
/* 镜头跟随（v2.14）：只活在本次会话里，不写 localStorage ——
   用户明确要求状态机制一律显式 opt-in，别记忆上次的开关。 */
let camFollow = true;
{
  const cb = $('#btnCam');
  if (cb) {
    cb.classList.toggle('active', camFollow);
    cb.onclick = () => {
      camFollow = !camFollow;
      cb.classList.toggle('active', camFollow);
      cb.title = camFollow ? '镜头跟随：开（自动看向行动玩家）' : '镜头跟随：关（固定全景）';
      if (V3) V3.B3D.setFollow(camFollow);
    };
  }
}

function loadScriptOnce(src) {
  return new Promise((res, rej) => {
    const hit = [...document.querySelectorAll('script')].some((x) => x.src.endsWith(src));
    if (hit) return res();
    const el = document.createElement('script');
    el.src = src; el.onload = res; el.onerror = () => rej(new Error('加载失败 ' + src));
    document.head.appendChild(el);
  });
}

async function ensure3D() {
  if (V3) return V3;
  if (!v3Loading) {
    v3Loading = (async () => {
      await loadScriptOnce('/board3d/model-contract.js?v=35');     // 引擎依赖契约（globalThis.MP3DModels）
      V3 = await import('/board3d/view3d.js?v=33');
      V3.B3D.mount(document.getElementById('board3dView'), board3dOn);
      V3.B3D.setMe(myId);        // 镜头只服务本地玩家：别人回合不切视角
      /* 3D 里点地块 → 直接走 2D 的 clickTile：买地 / 盖房 / 抵押 / 游乐场进桌
         全套逻辑都在这一个函数里（含 CASINO_TILE 的牌桌特例），一行都不用重写。
         引擎只负责「点到了第几格」，指令仍然全部由 2D 侧 emit —— 3D 保持只读。 */
      V3.B3D.onTileClick = (i) => clickTile(i);
      return V3;
    })().catch((e) => { v3Loading = null; throw e; });
  }
  return v3Loading;
}

async function setBoard3D(on) {
  const btn = $('#btnBoard3D');
  btn.classList.toggle('active', on);
  document.getElementById('board').classList.toggle('hidden', on);
  document.getElementById('board3dView').classList.toggle('hidden', !on);
  $('#btnCam').classList.toggle('hidden', !on);
  board3dOn = on;
  if (!on) {
    if (V3) { V3.B3D.setVisible(false); V3.B3D.setFollow(false); }
    return;
  }
  try {
    const mod = await ensure3D();
    if (!board3dOn) return;
    mod.B3D.setMe(myId);                 // myId 可能比模块晚到，每次进场都补一次
    mod.B3D.setFollow(camFollow);        // 先开跟随再喂 state，进场那一下就会看向当前玩家
    if (S && S.phase && S.phase !== 'lobby') { mod.B3D.setState(S); mod.B3D.syncDice(S); }
    mod.B3D.setVisible(true);
    mod.B3D.resize();
  } catch (e) {
    toast('3D 视图加载失败：' + (e.message || e), 'warn');
    setBoard3D(false);
  }
}

$('#btnBoard3D').onclick = () => setBoard3D(!board3dOn);

$('#btnItems').onclick = () => openItems();
$('#btnMarket').onclick = () => openMarket();
$('#btnBank').onclick = () => openBank();
if ($('#btnBackTable')) $('#btnBackTable').onclick = () => backToTable();
$('#btnAuto').onclick = () => toggleAuto();
if ($('#btnGM')) $('#btnGM').onclick = () => openGM();

/* ---- 大厅内的玩家列表 ---- */
function renderLobby() {
  if (!S) return;
  $('#roomCode').textContent = S.id;
  const alive = S.players.filter((p) => !p.left);
  $('#roomCount').textContent = alive.length;
  const list = $('#roomPlayers');
  list.innerHTML = '';
  alive.forEach((p) => {
    const row = el('div', 'room-player' + (p.isBot ? ' is-bot' : ''));
    row.innerHTML = `
      <div class="rp-av" style="box-shadow:0 0 0 2px ${p.color}">${p.emoji}</div>
      <div class="rp-name">${esc(p.name)}${p.id === myId ? ' <span class="muted">(你)</span>' : ''}</div>
      ${p.isBot ? '<span class="rp-tag bot">🤖 人机</span>' : ''}
      ${p.isHost ? '<span class="rp-tag host">房主</span>' : ''}
      ${p.isBot ? '' : (p.ready ? '<span class="rp-tag ready">已准备</span>' : '<span class="rp-tag">未准备</span>')}
      ${p.id !== myId && S.hostId === myId ? `<button class="mini-btn danger" data-kick="${p.id}">${p.isBot ? '移除' : '踢出'}</button>` : ''}
    `;
    list.appendChild(row);
  });
  list.querySelectorAll('[data-kick]').forEach((b) => {
    b.onclick = () => socket.emit('player:kick', b.dataset.kick);
  });

  const count = alive.length;
  const bots = alive.filter((p) => p.isBot).length;
  const humans = count - bots;
  const me = S.players.find((p) => p.id === myId);
  const isHost = S.hostId === myId;
  const watching = isWatcher();
  const full = count >= S.maxPlayers;
  $('#btnStart').classList.toggle('hidden', !isHost);
  $('#btnReady').classList.toggle('hidden', isHost || watching);   // 👀 观战者没有「准备」这回事
  $('#btnAddBot').classList.toggle('hidden', !isHost);
  $('#btnAddBot').disabled = full;
  $('#btnStart').disabled = count < 2;

  // 🪑 一键入座：观战者 + 大厅 + 有空位时亮起来。对局中不显示（座位已经参与结算了）
  const sitBtn = $('#btnSit');
  if (sitBtn) {
    sitBtn.classList.toggle('hidden', !(watching && S.phase === 'lobby'));
    sitBtn.disabled = full;
    sitBtn.textContent = full ? '🪑 玩家席已满，只能观战' : '🪑 入座参战';
  }

  // 👀 反过来：已经坐着的人，大厅里可以退到观战席让出座位（对局中不行）
  const specBtn = $('#btnSpectate');
  if (specBtn) specBtn.classList.toggle('hidden', watching || S.phase !== 'lobby');

  // 👀 观战席：一行小字 + 名字，不占座位、不算 8 人上限
  renderSpectators();

  // 人机难度：大厅里所有人都看得到，只有房主能改（观战者只读）
  const diff = S.difficulty === 'casual' ? 'casual' : 'standard';
  const diffPick = $('#diffPick');
  diffPick.classList.remove('hidden');
  diffPick.classList.toggle('readonly', !isHost);
  diffPick.querySelectorAll('[data-diff]').forEach((b) => {
    b.classList.toggle('on', b.dataset.diff === diff);
    b.disabled = !isHost;
  });
  $('#diffHint').textContent = diff === 'casual'
    ? '人机让着玩：不抢地、买地与盖房都看心情'
    : '人机会抢关键地、会加盖';
  $('#btnReady').textContent = me && me.ready ? '取消准备' : '准备';

  if (watching) {
    const free = S.maxPlayers - count;
    if (S.phase !== 'lobby') {
      $('#roomHint').textContent = '👀 这局已经在进行中 —— 全程只看不打，回大厅后就能入座';
    } else if (free > 0) {
      $('#roomHint').textContent = `👀 你正在观战 —— 还有 ${free} 个空位，点「入座参战」就能一起玩`;
    } else {
      $('#roomHint').textContent = '👀 玩家席已经满了（8 人），这局只能旁观';
    }
  } else if (isHost) {
    if (count < 2) {
      $('#roomHint').innerHTML = humans === 1
        ? '一个人也能玩 —— 点「+ 添加人机」马上开局'
        : '至少需要 2 名玩家才能开始';
    } else {
      $('#roomHint').textContent = `人齐了，随时可以开始（真人 ${humans} · 人机 ${bots}）`;
    }
  } else {
    $('#roomHint').textContent = '等待房主开始游戏';
  }
  $('#readyHint').textContent = `${count}/8 人在房间`;
}

/** 👀 大厅观战席：没人就整块隐藏（不让空标题占地方） */
function renderSpectators() {
  const box = $('#roomSpectators');
  if (!box) return;
  const list = (S && S.spectators) || [];
  box.classList.toggle('hidden', list.length === 0);
  if (!list.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<span class="rs-head">👀 观战 ${list.length}</span>`
    + list.map((s) => `<span class="rs-chip${s.id === myId ? ' me' : ''}">${s.emoji} ${esc(s.name)}</span>`).join('');
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* =========================================================
   棋盘渲染
   ========================================================= */
function gridPos(i) {
  if (i <= 10) return { row: 11, col: 11 - i };
  if (i <= 20) return { row: 21 - i, col: 1 };
  if (i <= 30) return { row: 1, col: i - 19 };
  return { row: i - 29, col: 11 };
}

/** 该格在棋盘的哪条边上（决定色带朝向） */
function sideOf(i) {
  if (i <= 9) return 'bottom';
  if (i <= 19) return 'left';
  if (i <= 29) return 'top';
  return 'right';
}

const TILE_META = {
  go: { icon: '🏁', corner: true },
  jail: { icon: '🔒', corner: true },
  parking: { icon: '🎡', corner: true },
  gotojail: { icon: '🚔', corner: true },
  tax: { icon: '🧾' },
  chance: { icon: '🎴', special: true },
  chest: { icon: '📦', special: true },
  railroad: { icon: '🚄' },
  utility: { icon: '💡' }
};

/** 🎡 游乐场格：左上角第 20 格（牌桌开着时点它可以直接进桌，见 enterCasino） */
const CASINO_TILE = 20;

/* ---- 建筑等级 / 租金（与服务端 board.js 的 rent 表一致） ---- */
const LEVEL_NAME = ['无建筑', '1 栋房', '2 栋房', '3 栋房', '4 栋房', '旅馆'];
const MAX_LEVEL = 5;

/* 🚄 铁路 / ⚡ 公用事业（与服务端 src/board.js **同口径**，改一边必须改另一边）
 * 铁路每条 0~3 级扩能（每级 ¥200），公用每家 0~3 级扩容（每级 ¥150），每级 +100%；
 * 两者的地标封顶 2 层（地产无上限）。等级同样存在 cell.houses。 */
const RAILROAD_RENT = [0, 50, 100, 200, 400];
const UTILITY_MULT = [0, 15, 40];
const RAIL_UPGRADE_MAX = 3;
const RAIL_UPGRADE_COST = 200;
const UTIL_UPGRADE_MAX = 3;
const UTIL_UPGRADE_COST = 150;
const RAIL_LANDMARK_MAX = 2;
const RAIL_LEVEL_NAME = ['未扩能', '1 级', '2 级', '3 级'];

/** 该地块的等级上限：地产 5（4 房 + 旅馆），铁路 / 公用事业 3（扩能 / 扩容） */
const maxLevelOf = (t) => (!t ? 0
  : t.type === 'railroad' ? RAIL_UPGRADE_MAX
  : t.type === 'utility' ? UTIL_UPGRADE_MAX : 5);

/** 等级文案：地产「1 栋房 / 旅馆」，铁路/公用「1 级 / 未扩能」 */
function levelLabel(t, lv) {
  const n = Math.max(0, Math.min(Number(lv) || 0, maxLevelOf(t)));
  return t && t.type === 'property' ? LEVEL_NAME[n] : (RAIL_LEVEL_NAME[n] || '');
}

/** 🚄 铁路 / ⚡ 公用事业的地标层数上限（地产无上限，只受服务端防溢出约束） */
const landmarkCapOf = (t) => (t && t.type === 'property' ? Infinity : RAIL_LANDMARK_MAX);

/** 该地块盖一级的单价（铁路扩能 / 公用扩容 / 地产建房） */
const buildCostOf = (t) => (!t ? 0
  : t.type === 'railroad' ? RAIL_UPGRADE_COST
  : t.type === 'utility' ? UTIL_UPGRADE_COST
  : (GROUPS[t.group] ? GROUPS[t.group].houseCost : 0));

/** 是不是「地皮」（可盖房）/「设施」（可扩能）—— 两类都支持加盖面板 */
const canBuildOn = (t) => !!t && (t.type === 'property' || t.type === 'railroad' || t.type === 'utility');

/** 某玩家名下同类资产数量（铁路 4 条 / 公用 2 家） */
function ownedCount(type, ownerId) {
  if (!ownerId) return 0;
  return BOARD.filter((x) => x.type === type && (S.board[x.i] || {}).owner === ownerId).length;
}

/** 某地块当前的过路费：地产集齐整组所有档位翻倍；铁路/公用按持有数取档 × 扩能等级 */
function rentAt(tile, cell, ownerId, diceSum = 7) {
  if (!tile || !cell) return 0;
  const lv = Math.max(0, Math.min(cell.houses || 0, maxLevelOf(tile)));
  const lm = lmFactor(cell);
  if (tile.type === 'railroad') {
    const base = RAILROAD_RENT[Math.min(ownedCount('railroad', ownerId), RAILROAD_RENT.length - 1)] || 0;
    return base * (1 + lv) * lm;
  }
  if (tile.type === 'utility') {
    const base = UTILITY_MULT[Math.min(ownedCount('utility', ownerId), UTILITY_MULT.length - 1)] || 0;
    return base * (1 + lv) * lm * diceSum;
  }
  if (!tile.rent) return 0;
  return tile.rent[lv] * lm * (ownsWholeGroup(tile, ownerId) ? 2 : 1);
}

/** 🏛 地标倍数：每层 ×2（与服务端 board.js rentOf 同口径，渲染和数据必须一致） */
function lmFactor(cell) {
  const lv = Math.max(0, Math.floor(Number(cell && cell.landmark) || 0));
  return lv > 0 ? 2 ** lv : 1;
}

/** 🏛 角标上的倍数文案：×2 / ×8 / ×1024 → ×1k（格子太小，10 位数字会溢出） */
function lmLabel(cell) {
  const m = lmFactor(cell);
  return '×' + (m >= 10000 ? Math.round(m / 1000) + 'k' : m);
}

/** 这个街区的全部地块是否都归 ownerId 所有（无主 / 没传 owner 一律 false） */
function ownsWholeGroup(tile, ownerId) {
  if (!tile || !tile.group || !ownerId) return false;
  return BOARD.filter((t) => t.group === tile.group).every((t) => (S.board[t.i] || {}).owner === ownerId);
}

function buildBoard() {  const wrap = $('#tiles');
  wrap.innerHTML = '';
  tileEls.length = 0;

  BOARD.forEach((t) => {
    const { row, col } = gridPos(t.i);
    const meta = TILE_META[t.type] || {};
    const e = el('div', 'tile' + (meta.corner ? ' corner' : '') + (meta.special ? ' special' : ''));
    e.style.gridRow = row;
    e.style.gridColumn = col;
    e.dataset.i = t.i;
    if (!meta.corner) e.dataset.side = sideOf(t.i);

    let inner = '';
    const band = (bg) => `<div class="t-band" style="background:${bg}"></div>`;
    // 4 字及以上的名字在窄屏格子里会自动缩小字号
    const nm = (s) => `<div class="t-name${String(s).length >= 4 ? ' long' : ''}">${s}</div>`;

    if (t.type === 'property') {
      inner += band(t.color);
      inner += `<div class="t-body">${nm(t.short)}<div class="t-price">${t.price}</div></div>`;
    } else if (t.type === 'railroad') {
      inner += band('linear-gradient(90deg,#475569,#94a3b8)');
      inner += `<div class="t-body">${nm(t.short)}<div class="t-price">${t.price}</div></div>`;
    } else if (t.type === 'utility') {
      inner += band('linear-gradient(90deg,#0ea5e9,#67e8f9)');
      inner += `<div class="t-body">${nm(t.short)}<div class="t-price">${t.price}</div></div>`;
    } else if (t.type === 'tax') {
      inner += `<div class="t-body"><div class="t-icon">${meta.icon}</div>${nm(t.short)}<div class="t-price">-${t.amount}</div></div>`;
    } else if (meta.corner) {
      inner += `<div class="t-body"><div class="t-icon">${meta.icon}</div>${nm(t.short)}</div>`;
    } else {
      inner += `<div class="t-body"><div class="t-icon">${meta.icon}</div>${nm(t.short)}</div>`;
    }
    e.innerHTML = inner;
    e.onclick = () => clickTile(t.i);
    wrap.appendChild(e);
    tileEls[t.i] = e;
  });
  boardBuilt = true;
  requestAnimationFrame(() => { positionTokens(); positionLandmarks(); });
}

function updateBoard() {
  if (!boardBuilt || !S) return;
  S.board.forEach((cell, i) => {
    const e = tileEls[i];
    if (!e) return;
    const owner = cell.owner ? S.players.find((p) => p.id === cell.owner) : null;
    if (owner) {
      e.classList.add('owned');
      e.style.setProperty('--oc', owner.color);
    } else {
      e.classList.remove('owned');
      e.style.removeProperty('--oc');
    }
    e.classList.toggle('mortgaged', !!cell.mortgaged);
    e.classList.toggle('listed', !!listingOf(i));

    // 建筑：回到地皮的色带（色块）里 —— 底/顶边横着排、左/右边竖着排，
    // 4 栋房正好铺满一格，旅馆一栋大的。⛔ 别塞 emoji（色带只有一条窄带）。
    const lmk = Math.max(0, Math.floor(Number(cell.landmark) || 0));
    let bd = buildEls[i];
    if (cell.houses > 0) {
      if (!bd) {
        bd = el('div', 'houses');
        e.appendChild(bd);
        buildEls[i] = bd;
      }
      const t = BOARD[i];
      if (t.type === 'property') {
        // 地产：4 栋房排成一排 / 旅馆一栋大的
        const hotel = cell.houses >= 5;
        bd.classList.toggle('hotel', hotel);
        bd.classList.remove('fac');
        const want = hotel ? 1 : cell.houses;
        if (bd.children.length !== want || (bd.dataset.k || '') !== (hotel ? 'h' : 'n' + want)) {
          bd.dataset.k = hotel ? 'h' : 'n' + want;
          bd.innerHTML = Array.from({ length: want }, () => `<i class="${hotel ? 'ht' : ''}"></i>`).join('');
        }
      } else {
        // 🚄 铁路扩能 / ⚡ 公用扩容：一个图标 + 等级数字（色带里只放得下这一种写法）
        const label = `${t.type === 'railroad' ? '🚄' : '⚡'}${cell.houses}`;
        bd.classList.add('fac');
        bd.classList.remove('hotel');
        if (bd.dataset.k !== label) {
          bd.dataset.k = label;
          bd.innerHTML = `<i>${label}</i>`;
        }
      }
    } else if (bd) {
      bd.remove();
      delete buildEls[i];
    }
    // 🏛 地标牌：「🏛×N」金色小牌，画在棋盘内侧、紧贴地块（不再占格子的色带）
    let le = lmkEls[i];
    if (lmk > 0) {
      if (!le) {
        le = el('div', 'lmk');
        $('#lmkLayer').appendChild(le);
        lmkEls[i] = le;
      }
      const txt = `🏛${lmLabel(cell)}`;
      if (le.textContent !== txt) le.textContent = txt;
      le.title = `地标 ${lmk} 层：这块地的过路费 ×${lmFactor(cell)}`;
    } else if (le) {
      le.remove();
      delete lmkEls[i];
    }
    e.classList.toggle('hasLandmark', lmk > 0);
  });
  positionLandmarks();

  // 高亮当前待处理的地块（购买 / 加盖）
  $$('#tiles .tile.hl').forEach((x) => x.classList.remove('hl'));
  if (S.pending && (S.pending.type === 'buy' || S.pending.type === 'build') && S.pending.playerId === myId) {
    tileEls[S.pending.tile]?.classList.add('hl');
  }

  // 🎡 牌桌开着 → 左上角游乐场格给个呼吸光：提醒「现在点得进去」（回牌桌的兜底入口）
  const casinoTile = tileEls[CASINO_TILE];
  if (casinoTile) casinoTile.classList.toggle('casino-live', casinoLive());
}

/** 🏛 把地标牌摆到「棋盘内侧、紧贴地块」的位置。
 *  这些牌子不属于格子 DOM —— 格子有 overflow:hidden，飘不出格子边缘；
 *  所以统一画在 #lmkLayer 上，按地块的 bounding rect 反推坐标。
 *  朝向跟着地块走：底边挂在色带上沿、顶边挂在色带下沿（横放居中）；
 *  左边挂在色带右侧、右边挂在色带左侧（垂直居中）—— 沿边自然排成一行/一列。
 *
 *  ⚠️ 拐角会擦边（窄屏实测 390px：拐角格 39px、边格高 45.7px，横边牌底沿与竖边牌顶沿
 *  重合 1.3px）。所以排完再走一遍「实测矩形退让」：竖边牌沿边方向让、同排相邻牌沿排列方向让，
 *  保证 ≥1.5px 间隙。用实测 rect 而不是估算尺寸，才能适配任意屏宽 + 任意牌宽（🏛×16 更宽）。 */
const LMK_GAP = 1.5;           // 牌与牌之间至少留的间隙（px）
function positionLandmarks() {
  if (!S || !boardBuilt) return;
  const boardRect = $('#board').getBoundingClientRect();
  const items = [];
  lmkEls.forEach((e, i) => {
    const tile = tileEls[i];
    if (!e || !tile) return;
    const r = tile.getBoundingClientRect();
    let x = r.left - boardRect.left + r.width / 2;
    let y = r.top - boardRect.top + r.height / 2;
    let tx = '-50%', ty = '-50%';
    const side = tile.dataset.side;
    if (side === 'bottom') { y = r.top - boardRect.top - 2; ty = '-100%'; }
    else if (side === 'top') { y = r.bottom - boardRect.top + 2; ty = '0'; }
    else if (side === 'left') { x = r.right - boardRect.left + 2; tx = '0'; }
    else if (side === 'right') { x = r.left - boardRect.left - 2; tx = '-100%'; }
    const it = { e, x, y, tx, ty, vert: side === 'left' || side === 'right' };
    e._lm = it;
    e.style.transform = `translate(${x}px, ${y}px) translate(${tx}, ${ty})`;
    items.push(it);
  });
  // 碰撞退让：每轮只挪一块再重量，最多 8 轮（四个拐角各可能撞一次，4 轮起步）
  for (let pass = 0; pass < 8; pass++) {
    const rects = items.map((it) => it.e.getBoundingClientRect());
    let moved = false;
    outer: for (let a = 0; a < items.length; a++) {
      for (let b = a + 1; b < items.length; b++) {
        const ra = rects[a], rb = rects[b];
        const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (ox <= 0 || oy <= 0) continue;
        const A = items[a], B = items[b];
        // 混搭时让竖边那块（沿边让，保持与色带的贴合）；都竖边沿 y、都横边沿 x
        const byY = A.vert !== B.vert ? true : A.vert;
        const t = A.vert !== B.vert ? (A.vert ? A : B) : B;
        const o = t === A ? B : A;
        const rt = t.e.getBoundingClientRect(), ro = o.e.getBoundingClientRect();
        if (byY) {
          const dir = (rt.top + rt.height / 2) <= (ro.top + ro.height / 2) ? -1 : 1;
          t.y += dir * (oy + LMK_GAP);
        } else {
          const dir = (rt.left + rt.width / 2) <= (ro.left + ro.width / 2) ? -1 : 1;
          t.x += dir * (ox + LMK_GAP);
        }
        t.e.style.transform = `translate(${t.x}px, ${t.y}px) translate(${t.tx}, ${t.ty})`;
        moved = true;
        break outer;
      }
    }
    if (!moved) break;
  }
}

/* ---- 棋子 ---- */
function syncTokens() {
  if (!S) return;
  S.players.forEach((p) => {
    if (p.left || p.bankrupt) {
      if (tokenEls[p.id]) { tokenEls[p.id].style.display = 'none'; }
      return;
    }
    let e = tokenEls[p.id];
    if (!e) {
      e = el('div', 'token', p.emoji);
      e.dataset.pid = p.id;
      $('#tokenLayer').appendChild(e);
      tokenEls[p.id] = e;
    }
    e.style.display = '';
    e.textContent = p.emoji;
    e.style.setProperty('--tc', p.color);
    e.classList.toggle('jailed', p.jail);
    if (!animating.has(p.id)) vpos[p.id] = p.pos;
  });
  const cur = S.players[S.turnIndex];
  Object.entries(tokenEls).forEach(([pid, e]) => {
    e.classList.toggle('turn', !!cur && cur.id === pid && S.phase === 'playing');
  });
  positionTokens();
  positionLandmarks();
}

function positionTokens() {
  if (!S || !boardBuilt) return;
  const boardRect = $('#board').getBoundingClientRect();
  const byTile = {};
  S.players.forEach((p) => {
    if (p.left || p.bankrupt) return;
    const idx = vpos[p.id] != null ? vpos[p.id] : p.pos;
    (byTile[idx] = byTile[idx] || []).push(p);
  });

  Object.entries(byTile).forEach(([tileIdx, list]) => {
    const tile = tileEls[tileIdx];
    if (!tile) return;
    const r = tile.getBoundingClientRect();
    const cx = r.left - boardRect.left + r.width / 2;
    const cy = r.top - boardRect.top + r.height / 2;
    const n = list.length;
    const cols = n <= 1 ? 1 : 2;
    const rows = Math.ceil(n / cols);
    const off = Math.min(10, r.width * 0.24);
    list.forEach((p, k) => {
      const e = tokenEls[p.id];
      if (!e) return;
      const col = k % cols;
      const row = Math.floor(k / cols);
      const dx = (col - (cols - 1) / 2) * off * 2;
      const dy = (row - (rows - 1) / 2) * off * 2;
      e.style.transform = `translate(${cx + dx}px, ${cy + dy}px)`;
    });
  });
}

async function animateMove(playerId, path, teleport, stepMs) {
  animating.add(playerId);
  const e = tokenEls[playerId];
  if (e) e.classList.add('moving');
  if (teleport) {
    vpos[playerId] = path[path.length - 1];
    positionTokens();
    await sleep(340);
  } else {
    for (const idx of path) {
      vpos[playerId] = idx;
      positionTokens();
      sfx.hop();
      await sleep(Number.isFinite(stepMs) && stepMs > 0 ? stepMs : HOP_MS);
    }
  }
  if (e) e.classList.remove('moving');
  positionTokens();
  animating.delete(playerId);
}

/* =========================================================
   玩家面板
   ========================================================= */
function renderPlayers() {
  if (!S) return;
  const max = Math.max(1, ...S.players.map((p) => p.money));
  const list = $('#playersList');
  list.innerHTML = '';

  S.players.forEach((p, idx) => {
    const cur = idx === S.turnIndex && S.phase === 'playing';
    const card = el('div', 'pcard' + (cur ? ' active' : '') + (p.bankrupt ? ' bankrupt' : '') + (!p.connected ? ' offline' : ''));
    const props = S.board.map((c, i) => ({ c, i })).filter((x) => x.c.owner === p.id);

    const chips = props.map(({ c, i }) => {
      const t = BOARD[i];
      let badge = '';
      let hcls = '';
      if (t.type === 'property') {
        if (c.houses === 5) { badge = ' 🏨'; hcls = ' has-hotel'; }
        else if (c.houses > 0) { badge = ' ' + '🏠'.repeat(c.houses); hcls = ' has-house'; }
      } else if (c.houses > 0) {
        // 🚄 铁路扩能 / ⚡ 公用扩容：图标 + 等级数字，与棋盘中央的标记同口径
        badge = ` ${t.type === 'railroad' ? '🚄' : '⚡'}${c.houses}`;
        hcls = ' has-house';
      }
      return `<div class="prop-chip${c.mortgaged ? ' mort' : ''}${hcls}" style="--pc:${t.color || '#64748b'}" title="${t.short}">${t.short}${badge}</div>`;
    }).join('');

    // 窄屏用 emoji 角标替代一整排标签，卡片才能压到一行高
    const marks = [
      p.isBot ? '🤖' : (p.auto && !p.bankrupt ? '🛡' : ''),
      p.jail ? '🔒' : '',
      p.loan ? '🏦' : '',
      (!p.isBot && !p.auto && !p.connected && !p.left) ? '💤' : ''
    ].filter(Boolean).join('');

    card.innerHTML = `
      <div class="pc-head">
        <div class="pc-av-wrap">
          <div class="pc-av" style="box-shadow:0 0 0 2px ${p.color}">${p.emoji}</div>
          <i class="pc-seat" title="座次（第 ${idx + 1} 个行动）">${idx + 1}</i>
        </div>
        <div class="pc-name">
          <b><i class="pc-marks">${marks}</i>${esc(p.name)}${p.id === myId ? ' ·你' : ''}</b>
          <span>总资产 ${fmt(p.netWorth)}</span>
        </div>
        <div class="pc-money">${p.bankrupt ? '出局' : fmt(p.money)}</div>
      </div>
      <div class="pc-bar"><i style="width:${p.bankrupt ? 0 : Math.max(4, (p.money / max) * 100)}%;background:linear-gradient(90deg,${p.color},${p.color}aa)"></i></div>
      ${props.length ? `<div class="pc-props">${chips}</div>` : '<div class="pc-props empty">暂无地产</div>'}
      <div class="pc-tags">
        ${cur ? '<span class="tag" style="background:rgba(245,196,81,.2);color:#f5c451">行动中</span>' : ''}
        ${p.isBot ? '<span class="tag bot">🤖 人机</span>' : ''}
        ${p.jail ? `<span class="tag jail">监狱 ${p.jailTurns}/3</span>` : ''}
        ${p.loan ? `<span class="tag loan" title="银行贷款，还清前不能再借">🏦 欠 ${fmt(p.loan.amount)}</span>` : ''}
        ${p.shark ? `<span class="tag shark" title="高利贷，2 个回合内必须还清">🦈 欠 ${fmt(p.shark.amount)}</span>` : ''}
        ${p.isHost ? '<span class="tag">房主</span>' : ''}
        ${!p.isBot && p.auto && !p.bankrupt ? '<span class="tag managed">🛡 托管中</span>' : ''}
        ${!p.isBot && !p.connected && !p.left ? '<span class="tag jail">💤 掉线</span>' : ''}
      </div>
    `;
    card.title = '查看资产明细 · 点开可以在里面向 TA 发起 🤝 私下交易';
    card.dataset.pid = p.id;                    // 丢番茄时靠它找到「被砸的是哪张卡」
    card.onclick = () => openPlayerInfo(p.id);
    list.appendChild(card);
  });

  /* 👀 观战席：直接接在玩家卡后面，整张卡压灰 + 👀 角标（用户口径：别占顶栏那一排）。
     不占座次、不算总资产、不可点开 —— 观战者没有资产面板，点开了也是空的。 */
  (S.spectators || []).forEach((s) => {
    const card = el('div', 'pcard watching' + (s.id === myId ? ' me' : ''));
    card.innerHTML = `
      <div class="pc-head">
        <div class="pc-av-wrap">
          <div class="pc-av" style="box-shadow:0 0 0 2px ${s.color || '#94a3b8'}">${s.emoji || '👀'}</div>
          <i class="pc-seat pc-seat-watch" title="观战中">👀</i>
        </div>
        <div class="pc-name">
          <b>${esc(s.name)}${s.id === myId ? ' ·你' : ''}</b>
          <span>观战中 · 只看不打</span>
        </div>
        <div class="pc-money pc-watch-tag">👀 观战</div>
      </div>
    `;
    list.appendChild(card);
  });

  // 卡条横向溢出时才提示可滑动
  requestAnimationFrame(() => {
    const pl = $('#playersList');
    if (pl) $('#playersPanel').classList.toggle('scrollable', pl.scrollWidth > pl.clientWidth + 2);
  });
}

/* ---- 单个玩家的资产明细（手机上点玩家卡弹出） ---- */
/* =========================================================
   资产：抵押 / 赎回 / 拆房（玩家信息面板里操作）
   ========================================================= */

/** 抵押能拿到多少：地皮原价的半价 */
const mortgageValue = (t) => Math.floor(t.price / 2);
/**
 * 赎回要付多少：半价 + 10% 手续费（防止「随手抵押、回头原价赎回」变成无息贷款）。
 * 用整数运算：`price * 0.55` 在 price=100 时会因浮点误差算出 56，正确值是 55。
 */
const redeemCost = (t) => Math.ceil((t.price * 11) / 20);
/** 拆一级回收多少：建筑费（铁路扩能 / 公用扩容同理）的一半 */
const demolishRefund = (t) => Math.floor(buildCostOf(t) / 2);

/** 等级徽章（列表 / 气泡 / 弹窗通用）：地产 🏨 / 🏠×N，铁路 🚄N，公用 ⚡N */
function levelBadge(t, cell) {
  const n = (cell && cell.houses) || 0;
  if (n <= 0) return '';
  if (!t || t.type === 'property') return n === 5 ? ' 🏨' : ' ' + '🏠'.repeat(n);
  return ` ${t.type === 'railroad' ? '🚄' : '⚡'}${n}`;
}

/** 只有「自己的面板 + 自己的回合 + 对局进行中」才允许动资产；
 *  例外：坐在 21 点牌桌上的人要临时凑赌本，无论轮不轮到他都放行（与服务端 canManageAssets 对齐） */
function canManageAssets(p) {
  if (!S || !p || S.phase !== 'playing' || p.bankrupt) return false;
  if (p.id !== myId) return false;
  const cur = S.players[S.turnIndex];
  if (cur && cur.id === myId && !cur.bankrupt) return true;
  const g = S.pending;
  return !!(g && g.type === 'gamble' && (g.seats || []).some((s) => s.playerId === myId));
}

/**
 * 🎫 游乐场车票能不能用（与服务端 useParkTicket 的守卫一一对应，只用于交互提示）。
 * 口径：自己回合 + 还没掷骰 + 没有未处理待办 + 不在监狱。返回 null 表示现在能点。
 */
function parkTicketBlockReason(p) {
  if (!S || !p) return '对局还没开始';
  if (S.phase !== 'playing') return '对局还没开始';
  if (p.bankrupt) return '已出局';
  if (p.id !== myId) return '只能用自己的车票';
  const cur = S.players[S.turnIndex];
  if (!cur || cur.id !== myId) return `还没轮到你（等 ${cur ? cur.name : '别人'} 走完）`;
  if (p.jail) return '在监狱里用不了';
  if (S.pending) return '先把当前待办处理完';
  if (S.dice[0]) return '本回合已经掷过骰子了 —— 下一回合掷骰前再用';
  return null;
}

/** 与服务端 mortgage() 的守卫保持一致，仅用于交互提示 */
function mortgageBlockReason(idx) {
  const t = BOARD[idx], cell = S.board[idx];
  if (!t || !cell || cell.mortgaged) return '已抵押';
  if (cell.houses > 0) return t.type === 'property' ? '先拆掉这块地上的建筑' : '先拆掉这块地上的扩能';
  // 只看自己名下同街区的地：别人在同一街区的楼不该挡着你抵押
  if (t.group && BOARD.filter((x) => x.group === t.group).some((x) => x.i !== idx && (S.board[x.i] || {}).owner === myId && (S.board[x.i] || {}).houses > 0)) {
    return '你在同街区还有带建筑的地，先拆完';
  }
  return null;
}

/** 与服务端 sellHouse() 的守卫保持一致，仅用于交互提示（已取消同街区均衡限制） */
function demolishBlockReason(idx) {
  const t = BOARD[idx], cell = S.board[idx];
  if (!t || !cell || !canBuildOn(t) || cell.houses <= 0) return '没有可拆的建筑';
  return null;
}

function openPlayerInfo(id) {
  if (!S) return;
  openModalLive(() => playerInfoHtml(id));
  if (tomatoCdLeft() > 0 || roseCdLeft() > 0) startGiftTicker();   // 🍅/🌹 冷却中：让按钮上的秒数实时走
}

/** 🎫 用一张游乐场车票：先关面板（好看清棋子一路走到游乐场），再让服务端开桌 */
function useParkTicket() {
  socket.emit('park:use');
  closeModal();
}
window.useParkTicket = useParkTicket;

function playerInfoHtml(id) {
  if (!S) return '';
  const p = S.players.find((x) => x.id === id);
  if (!p) return '<p class="mc-sub">玩家已离开房间</p>';

  const props = S.board.map((c, i) => ({ c, i })).filter((x) => x.c.owner === p.id);
  const canManage = canManageAssets(p);
  const tickets = p.parkTickets || 0;
  const landmarks = p.landmarkCards || 0;
  const tkList = ticketListingOf(p.id);      // 🎫 这个人挂着的车票（冻结的那张不在 tickets 里）
  const lmkList = landmarkListingOf(p.id);   // 🏛 这个人挂着的凭证
  const bagCount = tickets + landmarks + (tkList ? 1 : 0) + (lmkList ? 1 : 0);
  const groups = {};
  props.forEach(({ c, i }) => {
    const t = BOARD[i];
    const key = t.group || (t.type === 'railroad' ? '_rr' : '_ut');
    const label = t.group ? GROUPS[t.group].label : (t.type === 'railroad' ? '铁路' : '公用事业');
    const color = t.group ? GROUPS[t.group].color : '#64748b';
    (groups[key] = groups[key] || { label, color, items: [] }).items.push({ c, t, i });
  });

  const rows = Object.values(groups).map((g) => {
    const items = g.items.map(({ c, t, i }) => {
      const badge = levelBadge(t, c);
      const lmTag = (c.landmark || 0) > 0 ? ` 🏛${lmLabel(c)}` : '';
      const listed = !!listingOf(i);
      const clickable = canManage || listed;      // 别人挂出来的地也能点开，直接在详情里买下
      const cls = `pi-prop${c.mortgaged ? ' mort' : ''}${clickable ? ' can' : ''}${listed ? ' listed' : ''}`;
      const style = `border-left-color:${g.color}`;
      const body = `${esc(t.short)}${badge}${lmTag}${listed ? ' 🏷' : ''}`;
      return clickable
        ? `<button type="button" class="${cls}" style="${style}" onclick="openAssetManage('${p.id}',${i})">${body}</button>`
        : `<span class="${cls}" style="${style}">${body}</span>`;
    }).join('');
    return `<div class="pi-group">
      <div class="pi-glabel"><i style="background:${g.color}"></i>${g.label}<span>${g.items.length} 块</span></div>
      <div class="pi-list">${items}</div>
    </div>`;
  }).join('');

  const status = [
    p.isBot ? '🤖 人机' : '',
    p.isHost ? '房主' : '',
    p.jail ? `🔒 监狱 ${p.jailTurns}/3` : '',
    p.bankrupt ? '💀 已出局' : '',
    (!p.isBot && !p.connected && !p.left) ? '💤 托管中' : ''
  ].filter(Boolean).join(' · ') || '正常';

  // 变现参考：拆光建筑再全抵押，最多能拿到多少
  const cashable = props.reduce((sum, { c, i }) => {
    const t = BOARD[i];
    let v = 0;
    if (canBuildOn(t)) v += demolishRefund(t) * c.houses;
    if (!c.mortgaged) v += mortgageValue(t);
    return sum + v;
  }, 0);
  const mortgagedCount = props.filter((x) => x.c.mortgaged).length;
  // 🎒 道具（2026-10-21 用户口径）：主界面玩家卡底部放不下，统一挪到个人信息面板 ——
  //    就在「地皮」下面，别人的道具也在这里看（只读，不能替别人使用 / 挂牌）。
  const itemChips = [
    tickets ? `<span class="pi-item">🎫 车票 ×${tickets}</span>` : '',
    landmarks ? `<span class="pi-item">🏛 地标凭证 ×${landmarks}</span>` : '',
    (p.jailCards || 0) > 0 ? `<span class="pi-item">🎟 出狱卡 ×${p.jailCards}</span>` : '',
    tkList ? '<span class="pi-item listed" title="正在市场挂牌出售">🎫 1 张挂牌中</span>' : '',
    lmkList ? '<span class="pi-item listed" title="正在市场挂牌出售">🏛 1 张凭证挂牌中</span>' : ''
  ].filter(Boolean);
  const bagHtml = `<div class="pi-group pi-bag">
      <div class="pi-glabel"><i style="background:#f5c451"></i>🎒 道具${itemChips.length ? `<span>${bagCount} 件</span>` : ''}</div>
      <div class="pi-list">${itemChips.join('') || '<span class="pi-empty">没有道具</span>'}</div>
    </div>`;


  // 冷却期间按钮上直接显示剩余秒数（首帧在这里给，之后由 paintGiftBtns 的 ticker 实时走）。
  // 两套冷却**各自独立**：丢完番茄不影响送玫瑰，反之亦然。
  const me = S.players.find((x) => x.id === myId);
  const canGift = p.id !== myId && !p.bankrupt && !p.left && !!me && !me.bankrupt;
  const giftBtn = (kind, n) => {
    const G = GIFTS[kind];
    const cost = G.cost * n;
    const label = n > 1 ? `${G.emoji}×${n}` : G.emoji;
    const cd = G.cdFn();
    const cooling = cd > 0;
    const sec = (cd / 1000).toFixed(1) + 's';
    const poor = !!me && me.money < cost;
    const txt = cooling ? `${label} ${sec}` : `${label} ¥${cost}`;
    const tip = cooling ? `${sec} 后才能再${G.act}`
      : poor ? `现金不足 ¥${cost}`
        : n > 1 ? G.many(cost, n) : G.one(cost);
    return `<button class="btn ${G.cls} sm" data-gift="${kind}" data-n="${n}" data-cost="${cost}"${(cooling || poor) ? ' disabled' : ''} onclick="${G.fn}('${p.id}', ${n})" title="${tip}">${txt}</button>`;
  };
  const giftBtns = !canGift ? '' : `<div class="pi-gifts">${giftBtn('tomato', 1)}${giftBtn('rose', 1)}${giftBtn('tomato', TOMATO_BULK)}${giftBtn('rose', ROSE_BULK)}</div>`;

  return `
    <div class="pi-head">
      <div class="pi-av" style="box-shadow:0 0 0 2.5px ${p.color}">${p.emoji}</div>
      <div style="flex:1; min-width:0">
        <h3 class="mc-title" style="margin:0 0 3px">${esc(p.name)}${p.id === myId ? ' <span class="muted">(你)</span>' : ''}</h3>
        <p class="mc-sub" style="margin:0">${status}</p>
      </div>
      ${giftBtns}
    </div>
    <div class="mc-rows" style="margin:14px 0 12px">
      <div class="mc-row"><span>现金</span><b>${fmt(p.money)}</b></div>
      <div class="mc-row"><span>总资产</span><b>${fmt(p.netWorth)}</b></div>
      ${p.loan ? `<div class="mc-row"><span>🏦 银行贷款（已从总资产扣除）</span><b class="bad">-${fmt(p.loan.amount)}</b></div>` : ''}
      ${p.shark ? `<div class="mc-row"><span>🦈 高利贷（已从总资产扣除）</span><b class="bad">-${fmt(p.shark.amount)}</b></div>` : ''}
      <div class="mc-row"><span>持有地产</span><b>${props.length} 块${mortgagedCount ? ` · 抵押中 ${mortgagedCount}` : ''}</b></div>
      ${canManage && props.length ? `<div class="mc-row"><span>全部变现可得</span><b class="up">${fmt(cashable)}</b></div>` : ''}
    </div>
    ${canManage && props.length ? '<p class="mc-sub pi-tip">👆 点任意一块地，就能<b>抵押换钱</b>、<b>赎回</b>、<b>拆房</b>、<b>出售（一口价 / 拍卖）</b>或<b>🏛 立地标</b></p>' : ''}
    ${!canManage && props.some((x) => listingOf(x.i)) ? '<p class="mc-sub pi-tip">🏷 带此标记的地正在挂牌出售，点开可以直接买下</p>' : ''}
    ${props.length ? `<div class="pi-groups">${rows}</div>` : '<p class="mc-sub">还没有任何地产</p>'}
    <div style="margin-top:9px">${bagHtml}</div>
    ${p.id === myId && bagCount > 0
      ? `<p class="mc-sub pi-tip" style="margin-top:8px">👆 车票 / 凭证在下方<b>道具栏</b>里使用或挂牌</p>`
      : ''}
    <div class="mc-actions" style="margin-top:16px">
      ${p.id === myId && !p.bankrupt
        ? `<button class="btn btn-primary" onclick="openItems()" title="车票与地标凭证：使用 / 挂牌出售">🎒 道具栏${bagCount ? ` · ${bagCount}` : ''}</button>`
        : ''}
      ${p.id === myId && !p.bankrupt ? '<button class="btn btn-blue" onclick="openBank()">🏦 银行</button>' : ''}
      ${(p.id !== myId && !p.bankrupt && !p.left && !p.isBot && S.phase === 'playing' && !isWatcher())
        ? `<button class="btn btn-good" onclick="openTradeInvite('${p.id}')" title="${tradingWith(p.id) ? '回到刚才的交易窗（交易还有效）' : '私下交易：双方各自上架，双方都锁定后成交'}">🤝 ${tradingWith(p.id) ? '返回交易窗' : '私下交易'}</button>`
        : ''}
      <button class="btn btn-primary" onclick="closeModal()">知道了</button>
    </div>
  `;
}

/* =========================================================
   🤝 私下交易（2026-10-20）
   点别人卡片上的 🤝 → 对方 15 秒邀请窗 → 双栏交易窗 → 两人各自 🔒 → 服务端**原子**结算。
   · 前端只发意图（trade:invite / set / lock / cancel），清单永远以服务端回推的视图为准；
   · 交易窗**不设倒计时**，时间压力来自回合：提示「你的回合还剩多少」，回合结束整单作废；
   · ⛔ 清单不进 state（state 是整房间广播，放进去「私下」就没了）→ 所以这边必须自己存
     tradeView；重连 / 重新打开靠 trade:sync 让服务端补推一份。
   ========================================================= */
let tradeView = null;         // 服务端权威视图（带 me 字段，前端据此分「我的 / 对方的」）
let tradeWinOpen = false;     // 交易窗是否开着
let tradeAskOut = null;       // 我发出去、还没回音的邀请
let tradeForceOpen = false;   // 玩家主动点了 🤝 申请 sync：回来的 trade:open 允许顶掉当前面板
let trCashTimer = null;       // 现金输入的 debounce 句柄
let trTurnTick = null;        // 「你的回合还剩 N 秒」的刷新器

const tradeMySide = () => (tradeView ? tradeView.sides[tradeView.me] : null);
const tradeOtherId = () => (!tradeView ? null : tradeView.aId === tradeView.me ? tradeView.bId : tradeView.aId);
const tradeOtherSide = () => (!tradeView ? null : tradeView.sides[tradeOtherId()]);
const tradeMe = () => (S ? S.players.find((p) => p.id === myId) : null);

/** 本地准入判断（与服务端 tradeBlockReason 同一套口径，只为了点下去立刻有反馈） */
function tradeBlockReasonLocal(p) {
  if (!S || S.phase !== 'playing') return '对局还没开始';
  if (!p) return '玩家不存在';
  if (p.bankrupt) return '已出局';
  if (p.left) return '已离开房间';
  if (p.isBot) return '人机不参与私下交易';
  if (!p.connected) return '掉线中';
  const g = S.pending;
  if (g && (g.type === 'gamble' || g.type === 'poker')) return '在牌桌上，回棋盘再交易';
  if (g && g.playerId === p.id) return '先把当前待办处理完';
  return null;
}

/**
 * 我正在和这个人谈交易吗？
 * 🤝 的入口只有一处 —— 玩家详情弹窗底部那颗按钮（卡片上不放按钮，会挤宽卡片）。
 * 没在谈 → 「🤝 私下交易」；正在谈 → 「🤝 返回交易窗」。
 */
function tradingWith(pid) {
  return !!(S && S.trade && (S.trade.aId === pid || S.trade.bId === pid));
}
window.tradingWith = tradingWith;

/** 点「🤝」：发起邀请；如果本来就在交易里，则只是把窗口重新打开 */
function openTradeInvite(pid) {
  if (!S) return;
  if (S.trade && (S.trade.aId === myId || S.trade.bId === myId)) {
    if (tradeView) { openTradeWindow(true); return; }
    tradeForceOpen = true;                // 玩家主动点的 🤝 → 补推回来时允许顶掉当前面板
    socket.emit('trade:sync');            // 服务端补推 trade:open
    return;
  }
  const me = tradeMe();
  const to = S.players.find((x) => x.id === pid);
  if (!me || !to) return;
  if (me.id === to.id) return toast('不能和自己交易', 'bad');
  const why = tradeBlockReasonLocal(me) || tradeBlockReasonLocal(to);
  if (why) return toast(`现在不能交易：${why}`, 'bad');
  if (tradeAskOut) return toast('已经发过一条邀请，等对方回应', 'bad');
  // ⛔ 先把详情弹窗关掉：TA 一点接受，trade:open 才能直接把交易窗顶上来。
  //    留着弹窗的话「不硬顶别人的面板」那条守卫会把它拦在半路，玩家会以为点了没反应。
  closeModal();
  socket.emit('trade:invite', pid);
  toast(`🤝 已向 ${to.name} 发出交易邀请（15 秒内回应）`, 'good');
}
window.openTradeInvite = openTradeInvite;

/* ---- 15 秒邀请卡（走顶部公告层：不打断对方正在看的面板） ---- */
function showTradeInvite(info) {
  if (!info || !S || S.phase !== 'playing') return;
  closeNotice('TRADE');
  const card = el('div', 'ln-card tr-invite');
  card.innerHTML = `
    <span class="ln-band" style="background:${info.fromColor || '#f5c451'}"></span>
    <div class="ln-top"><span class="ln-tag">🤝 交易邀请</span><span class="tr-sec"><b data-trinv>15.0</b>s</span></div>
    <div class="ln-name">${info.fromEmoji || '👤'} ${esc(info.fromName || '')} 想和你交易</div>
    <div class="ln-sub">接受后开双栏交易窗：各自上架，<b>双方都锁定</b>才成交</div>
    <div class="ln-acts">
      <button class="btn btn-ghost tr-no">拒绝</button>
      <button class="btn btn-good tr-yes">接受</button>
    </div>
  `;
  const n = { key: 'TRADE', kind: 'trade', info, el: card, timer: null };
  card.querySelector('.tr-yes').onclick = () => {
    closeNotice('TRADE');
    tradeForceOpen = true;      // 点了接受就是要进交易窗 —— 允许顶掉当前面板
    socket.emit('trade:reply', true);
  };
  card.querySelector('.tr-no').onclick = () => { closeNotice('TRADE'); socket.emit('trade:reply', false); };
  pushNotice(n);

  const invTotal = info.ms || 15000;
  const endAt = info.endAt || (srvNow() + invTotal);
  const tick = () => {
    const b = card.querySelector('[data-trinv]');
    if (!b) return;                                   // 卡被关掉了 → 收工
    const left = Math.min(invTotal, leftMs(endAt));    // ⏱ 封顶：钟差再大也不会显示成 15.3
    b.textContent = (left / 1000).toFixed(1);
    if (left <= 0) return;                            // 到点由服务端的 trade:inviteEnd 收摊
    n.timer = setTimeout(tick, 100);
  };
  tick();
}

/* ---- 交易窗 ---- */
function tradeShellHtml() {
  return `
    <div class="tr-head">
      <h3 class="mc-title" style="margin:0">🤝 私下交易</h3>
      <button class="tr-x" id="trX" title="先收起来（交易不取消）—— 到 TA 的玩家详情里点「🤝 返回交易窗」可以再打开">✕</button>
    </div>
    <div class="tr-timer">
      <span class="tr-timer-txt" id="trTimerTxt">--</span>
      <span class="tr-timer-bar"><i id="trTimerFill"></i></span>
      <button class="tr-ext" id="trExt" title="把当前回合的倒计时往后推，可以反复点">延时</button>
    </div>
    <p class="mc-sub" style="margin:0">各自上架 → 各自 🔒 → 两边都锁住即成交<span class="tr-turn" id="trTurnTip"></span></p>
    <div class="tr-cols">
      <section class="tr-col" id="trMine">
        <div class="tr-col-head"><b>我上架</b><span class="tr-lock" id="trMyLockTag"></span></div>
        <label class="tr-cash-row"><span>现金</span><input id="trCash" class="tr-cash" type="number" min="0" step="10" value="0"></label>
        <div class="tr-sec-label">地块 <span id="trMineCount"></span></div>
        <div class="tr-chips" id="trMineChips"></div>
        <div class="tr-sec-label">道具</div>
        <div class="tr-items" id="trMineItems"></div>
      </section>
      <section class="tr-col theirs" id="trTheirs"></section>
    </div>
    <div class="tr-foot" id="trFoot"></div>
    <div class="mc-actions tr-acts">
      <button class="btn btn-ghost" id="trCancle">取消交易</button>
      <button class="btn btn-good" id="trLock">🔒 锁定</button>
    </div>
  `;
}

function openTradeWindow(force) {
  if (!tradeView) return;
  const card = $('#modalCard');
  // 有别的面板正开着（买地 / 加盖 / 欠款 / 牌桌）：被动收到 trade:open 时别硬顶掉，
  // 那些面板背后都挂着待办，顶掉了玩家就找不回按钮了。主动点 🤝 才允许强制切换。
  if (!force && !$('#modal').classList.contains('hidden') && !card.classList.contains('trade-modal')) {
    toast('🤝 交易已开始 —— 关掉当前面板后点对方卡片上的 🤝 进入', 'gold');
    return;
  }
  card.className = 'modal-card trade-modal';
  card.innerHTML = tradeShellHtml();
  $('#modal').classList.remove('hidden');
  $('#modal').onclick = null;                        // 点遮罩不关（关窗 ≠ 取消，但别让误触顺手关掉）
  liveModal = null; bankOpen = false;
  tradeWinOpen = true;

  const ci = $('#trCash');
  ci.addEventListener('input', () => trCashInput(ci.value));
  $('#trLock').onclick = () => trLockToggle();
  $('#trCancle').onclick = () => socket.emit('trade:cancel');
  $('#trX').onclick = () => closeTradeWindow();
  $('#trExt').onclick = () => socket.emit('turn:extend');   // 给自己争取时间（只有当前回合的人能延）

  paintTradeWindow();
  startTradeTurnTicker();
}

/** 关窗（不取消交易）：交易还活着，可以点卡片上的 🤝 再打开 */
function closeTradeWindow() {
  tradeWinOpen = false;
  stopTradeTurnTicker();
  if (trCashTimer) { clearTimeout(trCashTimer); trCashTimer = null; }
  // ⛔ 只有卡片里装的还是交易窗时才关：交易窗可能已被买地 / 欠款面板顶掉，
  //    这时候再 closeModal() 会把别人的待办面板一起关掉（按钮就找不回来了）。
  if ($('#modalCard').classList.contains('trade-modal')) closeModal();
}

function trTileChip(idx, selected, editable) {
  const t = BOARD[idx];
  const cell = (S && S.board[idx]) || {};
  if (!t) return '';
  const lv = t.type === 'property'
    ? (cell.houses === 5 ? ' 🏨' : '🏠'.repeat(cell.houses || 0))
    : (cell.houses ? ` ${t.type === 'railroad' ? '🚄' : '⚡'}${cell.houses}` : '');
  const lmk = cell.landmark ? ` 🏛${cell.landmark}` : '';
  const mort = cell.mortgaged ? ' ·抵押中' : '';
  const color = t.group ? GROUPS[t.group].color : '#64748b';
  const cls = `tr-chip${selected ? ' on' : ''}${editable ? '' : ' ro'}`;
  const style = `border-left-color:${color}`;
  const body = `${esc(t.short || t.name)}${lv}${lmk}${mort}`;
  return editable
    ? `<button type="button" class="${cls}" style="${style}" onclick="trToggleTile(${idx})">${body}</button>`
    : `<span class="${cls}" style="${style}">${body}</span>`;
}

function trItemsHtml(p, side, editable) {
  const rows = [
    ['tickets', '🎫', '车票', p.parkTickets || 0, side.tickets || 0],
    ['landmarks', '🏛', '地标凭证', p.landmarkCards || 0, side.landmarks || 0],
    ['jailCards', '🎟', '出狱卡', p.jailCards || 0, side.jailCards || 0],
  ].filter(([, , , have, n]) => editable ? have > 0 : n > 0);
  if (!rows.length) return `<p class="tr-empty">${editable ? '没有可上架的道具' : '没有道具'}</p>`;
  return rows.map(([key, icon, label, have, n]) => `
    <div class="tr-item">
      <span class="tr-item-label">${icon} ${label}</span>
      ${editable
        ? `<span class="tr-step">
             <button type="button"${n <= 0 ? ' disabled' : ''} onclick="trStepItem('${key}',-1)">−</button>
             <b>${n}</b>
             <button type="button"${n >= have ? ' disabled' : ''} onclick="trStepItem('${key}',1)">＋</button>
           </span>`
        : `<b class="tr-item-n">×${n}</b>`}
    </div>`).join('');
}

function trTheirColHtml() {
  const pid = tradeOtherId();
  const o = tradeOtherSide();
  const p = (tradeView && tradeView.players[pid]) || {};
  const chips = o.tiles.length
    ? `<div class="tr-chips">${o.tiles.map((i) => trTileChip(i, true, false)).join('')}</div>`
    : '<p class="tr-empty">还没上架任何东西</p>';
  return `<div class="tr-col-head"><b>${p.emoji || '👤'} ${esc(p.name || '')} 上架</b>
      <span class="tr-lock${o.locked ? ' on' : ''}">${o.locked ? '🔒 已锁定' : ''}</span></div>
    <div class="tr-cash-row static"><span>现金</span><b>${o.cash ? fmt(o.cash) : '—'}</b></div>
    <div class="tr-sec-label">地块 ${o.tiles.length ? `<span>${o.tiles.length} 块</span>` : ''}</div>
    ${chips}
    <div class="tr-sec-label">道具</div>
    <div class="tr-items">${trItemsHtml(p, o, false)}</div>`;
}

function trFootHtml() {
  const me = tradeView.me;
  const otherId = tradeOtherId();
  const vMine = tradeView.values[me] || 0;
  const vOther = tradeView.values[otherId] || 0;
  const diff = vOther - vMine;
  const cls = diff > 0 ? 'up' : diff < 0 ? 'bad' : '';
  const txt = diff === 0 ? '两边作价持平' : diff > 0 ? `你赚 ${fmt(diff)}` : `你亏 ${fmt(-diff)}`;
  const s = tradeMySide(), o = tradeOtherSide();
  const hint = (s.locked && o.locked) ? '正在结算…'
    : o.locked ? '对方已锁定 —— 你锁定即成交'
      : s.locked ? '已锁定，等对方锁定（对方改清单会让你解锁）'
        : '两边都锁定后立刻成交';
  return `<div class="tr-vs">
      <div class="tr-vs-side"><span>你给出</span><b>${fmt(vMine)}</b></div>
      <div class="tr-vs-mid ${cls}">${txt}</div>
      <div class="tr-vs-side"><span>你收到</span><b>${fmt(vOther)}</b></div>
    </div>
    <p class="tr-hint">${hint}　·　🏛 地标随易主拆除　·　🎫 车票最多 3 张</p>`;
}

/** 局部刷新：只换「对方栏 / 我的芯片 / 页脚」，现金输入框原地保留（重绘会吞掉焦点） */
function paintTradeWindow() {
  // ⛔ S 缺席时不画 —— 但调用链不能因此断掉：重连场景下服务端补推的 trade:open
  //    会早于 state 恢复到达（手机锁屏 → 断线 → 重连），窗先建好，state 一到由
  //    socket.on('state') 里的兜底重绘把按钮 / 锁定态刷到最新。
  if (!tradeView || !tradeWinOpen || !S) return;
  // 窗口被别的面板顶掉了（DOM 里已经没有交易窗节点）→ 收摊，别对着空气写 textContent
  if (!$('#trMineChips')) { tradeWinOpen = false; stopTradeTurnTicker(); return; }
  const s = tradeMySide();
  const o = tradeOtherSide();
  if (!s || !o) return;
  const me = tradeMe() || { money: 0, parkTickets: 0, landmarkCards: 0, jailCards: 0 };

  $('#trMyLockTag').textContent = s.locked ? '🔒 已锁定' : '';
  $('#trMyLockTag').className = 'tr-lock' + (s.locked ? ' on' : '');
  // 🔒 锁定态卡片：变灰 + 边框高亮，一眼看出「这半边已经定死、不能再动」
  $('#trMine').classList.toggle('locked', !!s.locked);
  $('#trTheirs').classList.toggle('locked', !!o.locked);
  $('#trMineCount').textContent = s.tiles.length ? `${s.tiles.length} 块` : '';
  const mine = S.board.map((c, i) => ({ c, i })).filter((x) => x.c.owner === myId);
  $('#trMineChips').innerHTML = mine.length
    ? mine.map(({ i }) => trTileChip(i, s.tiles.indexOf(i) >= 0, !s.locked)).join('')
    : '<p class="tr-empty">你还没有地产</p>';
  $('#trMineItems').innerHTML = trItemsHtml(me, s, !s.locked);
  $('#trTheirs').innerHTML = trTheirColHtml();

  const ci = $('#trCash');
  if (ci) {
    ci.max = Math.max(0, me.money);
    if (document.activeElement !== ci) ci.value = s.cash;
    ci.disabled = !!s.locked;
  }
  const lk = $('#trLock');
  if (lk) {
    lk.textContent = s.locked ? '🔓 解锁' : '🔒 锁定';
    lk.className = 'btn ' + (s.locked ? 'btn-ghost' : 'btn-good');
  }
  $('#trFoot').innerHTML = trFootHtml();
}

/** 把「我这一栏」整体发给服务端（每次点击都发全量，服务端做权威裁剪，天然幂等） */
function trPushSide(patch = {}) {
  const s = tradeMySide();
  if (!s || s.locked) return;
  socket.emit('trade:set', {
    cash: 'cash' in patch ? patch.cash : s.cash,
    tiles: 'tiles' in patch ? patch.tiles : s.tiles,
    tickets: 'tickets' in patch ? patch.tickets : s.tickets,
    landmarks: 'landmarks' in patch ? patch.landmarks : s.landmarks,
    jailCards: 'jailCards' in patch ? patch.jailCards : s.jailCards,
  });
  Object.assign(s, patch);       // 本地先回显，服务端回来的视图会覆盖
  paintTradeWindow();
}

function trToggleTile(idx) {
  const s = tradeMySide();
  if (!s || s.locked) return;
  const tiles = s.tiles.slice();
  const at = tiles.indexOf(idx);
  if (at >= 0) tiles.splice(at, 1); else tiles.push(idx);
  trPushSide({ tiles });
}
function trStepItem(key, delta) {
  const s = tradeMySide();
  const me = tradeMe();
  if (!s || s.locked || !me) return;
  const cap = key === 'tickets' ? (me.parkTickets || 0)
    : key === 'landmarks' ? (me.landmarkCards || 0) : (me.jailCards || 0);
  const next = Math.max(0, Math.min(cap, (s[key] || 0) + delta));
  trPushSide({ [key]: next });
}
function trCashInput(v) {
  if (trCashTimer) clearTimeout(trCashTimer);
  trCashTimer = setTimeout(() => {
    trCashTimer = null;
    trPushSide({ cash: Math.max(0, Math.floor(Number(v) || 0)) });
  }, 400);
}
function trLockToggle() {
  const s = tradeMySide();
  if (!s) return;
  socket.emit('trade:lock', !s.locked);
}
window.trToggleTile = trToggleTile;
window.trStepItem = trStepItem;

/**
 * 交易窗**没有自己的倒计时** —— 这条进度条画的是「当前回合还剩多久」，
 * 时间压力全部来自回合：谁的回合结束，交易就作废（别人的回合切换不算）。
 * 只有**当前回合是我**时才给「延时」按钮，因为 turn:extend 只作用于回合本人。
 */
function startTradeTurnTicker() {
  stopTradeTurnTicker();
  trTurnTick = setInterval(() => {
    const bar = $('#trTimerFill');
    if (!bar) { stopTradeTurnTicker(); return; }        // 窗口被收起来了
    const txt = $('#trTimerTxt');
    const tip = $('#trTurnTip');
    const ext = $('#trExt');
    const cur = S && S.players[S.turnIndex];
    const dl = S && S.turnDeadline;
    const mine = !!(cur && cur.id === myId);
    const partner = !!(cur && tradingWith(cur.id));

    if (!mine && !partner) {
      // 第三方（甚至机器人）的回合：他结束回合不会打断交易，所以这儿没有倒计时可言
      bar.style.width = '100%';
      bar.classList.remove('low');
      if (txt) txt.textContent = '无倒计时';
      if (tip) tip.innerHTML = cur ? ` · 现在是 <b>${esc(cur.name)}</b> 的回合，TA 结束回合不会打断交易` : '';
      if (ext) { ext.disabled = true; ext.title = '只有当前回合的人能延时'; }
      return;
    }

    // ⚠️ 是我 / 对手的回合，但没有 turnDeadline —— 只可能是他托管、是机器人或已掉线，
    //    服务端不给这种人挂倒计时（isManual 为假），改由 AI 代打他的回合。
    //    ⛔ 这种情况交易**照样会随他回合结束而作废**，绝不能提示「不会打断」。
    if (!dl) {
      bar.style.width = '100%';
      bar.classList.add('low');
      if (txt) txt.textContent = mine ? '你的回合 · 托管代打' : `${esc(cur.name)} 托管代打`;
      if (tip) {
        tip.innerHTML = `<b>${mine ? '你' : esc(cur.name)}</b> 的回合由 AI 代打，没有倒计时 —— 回合随时结束，交易会被取消`;
      }
      if (ext) { ext.disabled = true; ext.title = '托管 / 机器人回合没有倒计时，无法延时'; }
      return;
    }
    const total = S.turnMs || 60000;
    const left = Math.min(total, leftMs(dl));          // ⏱ 走服务端时钟 + 封顶到总时长
    bar.style.width = Math.max(0, Math.min(100, (left / total) * 100)) + '%';
    bar.classList.toggle('low', left <= 15000);
    if (txt) txt.textContent = `${mine ? '你的回合' : esc(cur.name) + '的回合'} ${Math.ceil(left / 1000)}s`;
    if (tip) {
      tip.innerHTML = mine
        ? ' · <b>你的回合结束交易自动取消</b>'
        : ` · <b>${esc(cur.name)}</b> 结束回合后交易自动取消`;
    }
    if (ext) {
      ext.disabled = !mine;
      ext.title = mine
        ? `把本回合倒计时往后推 ${Math.round((S.turnExtendMs || 30000) / 1000)} 秒，可以反复点`
        : '只有当前回合的人能延时';
    }
  }, 250);
}
function stopTradeTurnTicker() { if (trTurnTick) { clearInterval(trTurnTick); trTurnTick = null; } }

/* =========================================================
   🍅 丢番茄 / 🌹 送玫瑰（扣钱与入账都在服务端，这里只发指令 + 播动画）
   —— 番茄是**纯消费**（¥1，钱进银行）；玫瑰是**送礼**（¥2，钱全额转给被送的人）。
   冷却以服务端为准（随 state 下发 tomatoCd / roseCd），本地各记一个「解禁时刻」，
   面板开着时把剩余秒数实时画到按钮上 —— 不然玩家会以为按钮坏了（点了没反应）。
   两套冷却**各自独立**，互不牵制。
   ========================================================= */
let tomatoReadyAt = 0;                                  // 番茄的本地解禁时刻（服务端下发换算 + 每次丢完立刻设）
let roseReadyAt = 0;                                    // 玫瑰的本地解禁时刻
let giftTick = null;                                    // 按钮上倒计时的刷新器（两组共用一个）
const tomatoCdLeft = () => Math.max(0, tomatoReadyAt - Date.now());
const roseCdLeft = () => Math.max(0, roseReadyAt - Date.now());

/** 礼物元数据：价格 / 每档数量 / 冷却 / 按钮样式 / 文案 —— 两套只差这几个字段 */
const GIFTS = {
  tomato: {
    emoji: '🍅', cls: 'btn-tomato', fn: 'throwTomato', act: '丢番茄',
    cost: TOMATO_COST, bulk: TOMATO_BULK, cdFn: tomatoCdLeft,
    one: (c) => `花 ¥${c} 朝他丢一颗番茄`,
    many: (c, n) => `花 ¥${c} 连丢 ${n} 颗番茄`,
  },
  rose: {
    emoji: '🌹', cls: 'btn-rose', fn: 'throwRose', act: '送玫瑰',
    cost: ROSE_COST, bulk: ROSE_BULK, cdFn: roseCdLeft,
    one: (c) => `花 ¥${c} 送他一朵玫瑰`,
    many: (c, n) => `花 ¥${c} 连送 ${n} 朵玫瑰`,
  },
};

/** 把剩余秒数画到面板右上角那四颗按钮上；冷却走完就恢复成「🍅 ¥1 / 🌹 ¥2 / …×10」 */
function paintGiftBtns() {
  const btns = [...document.querySelectorAll('#modalCard .pi-gifts .btn')];
  if (!btns.length) return false;                       // 面板关了 / 当前不是别人的面板
  const me = S && S.players.find((x) => x.id === myId);
  btns.forEach((b) => {
    const G = GIFTS[b.dataset.gift];
    if (!G) return;
    const n = Number(b.dataset.n) || 1;
    const cost = Number(b.dataset.cost) || G.cost * n;
    const label = n > 1 ? `${G.emoji}×${n}` : G.emoji;
    const cd = G.cdFn();
    if (cd > 0) {                                       // 冷却中：按钮变倒计时 + 置灰
      const sec = (cd / 1000).toFixed(1) + 's';
      b.textContent = `${label} ${sec}`;
      b.disabled = true;
      b.title = `${sec} 后才能再${G.act}`;
    } else {
      const poor = !!me && me.money < cost;
      b.textContent = `${label} ¥${cost}`;
      b.disabled = poor;
      b.title = poor ? `现金不足 ¥${cost}` : n > 1 ? G.many(cost, n) : G.one(cost);
    }
  });
  return true;
}

function startGiftTicker() {
  if (giftTick) return;
  giftTick = setInterval(() => {
    // 面板关了 / 两组冷却都走完 → 收工
    if (!paintGiftBtns() || (tomatoCdLeft() <= 0 && roseCdLeft() <= 0)) stopGiftTicker();
  }, 100);
}
function stopGiftTicker() { if (giftTick) { clearInterval(giftTick); giftTick = null; } }

/**
 * 右上角礼物按钮点下来：先关面板（好看清东西飞过去），再让服务端扣钱广播。
 * 本地先按自己的解禁时刻拦一道（服务端也会拦，这里只是为了反馈更快）。
 */
function sendGift(kind, id, count) {
  if (!S) return false;
  const G = GIFTS[kind];
  const me = S.players.find((x) => x.id === myId);
  const to = S.players.find((x) => x.id === id);
  if (!G || !me || !to || me.id === to.id) return false;
  const n = count >= G.bulk ? G.bulk : 1;             // 和服务端一致：只认 1 或 10
  const cost = n * G.cost;
  if (me.money < cost) { toast(`现金不足 ¥${cost}，${kind === 'rose' ? '送不起' : '丢不起'}`, 'bad'); return false; }
  const cd = G.cdFn();
  if (cd > 0) { toast(`${G.emoji} 还在冷却，${(cd / 1000).toFixed(1)} 秒后才能再${G.act}`, 'bad'); return false; }
  if (kind === 'rose') roseReadyAt = Date.now() + (n > 1 ? ROSE_BULK_COOLDOWN_MS : ROSE_COOLDOWN_MS);
  else tomatoReadyAt = Date.now() + (n > 1 ? TOMATO_BULK_COOLDOWN_MS : TOMATO_COOLDOWN_MS);
  closeModal();
  socket.emit(kind === 'rose' ? 'player:rose' : 'player:tomato', id, n);
  return true;
}

function throwTomato(id, count = 1) { return sendGift('tomato', id, count); }
function throwRose(id, count = 1) { return sendGift('rose', id, count); }

/** 玩家列表里某人的那张卡 */
function pcardEl(id) {
  const list = $('#playersList');
  if (!list) return null;
  return [...list.querySelectorAll('.pcard')].find((c) => c.dataset.pid === id) || null;
}

/** 目标卡片的视口矩形；不在 DOM 或已被滑出屏幕（手机端玩家条可横滑）时返回 null */
function visibleCardRect(id) {
  const c = pcardEl(id);
  if (!c) return null;
  const r = c.getBoundingClientRect();
  if (!r.width || r.right < 0 || r.left > innerWidth || r.bottom < 0 || r.top > innerHeight) return null;
  return r;
}

/** 卡中心的视口坐标；不可见时返回 null，交给降级处理 */
function cardCenter(id) {
  const r = visibleCardRect(id);
  return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
}

/** 🍅 击中特效：红色汁液炸开 */
function splatAt(pos) {
  const layer = $('#fxLayer');
  if (!layer) return;
  const s = el('div', 'tomato-splat');
  s.style.left = pos.x + 'px';
  s.style.top = pos.y + 'px';
  let inner = '';
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + Math.random() * 0.6;
    const rr = 24 + Math.random() * 30;
    inner += `<i style="--dx:${(Math.cos(a) * rr).toFixed(1)}px;--dy:${(Math.sin(a) * rr).toFixed(1)}px;--delay:${Math.round(Math.random() * 60)}ms"></i>`;
  }
  s.innerHTML = inner;
  layer.appendChild(s);
  setTimeout(() => s.remove(), 900);
}

/**
 * 一件礼物（🍅 番茄 / 🌹 玫瑰）沿抛物线从起点飞到落点。
 * 🍅 落地炸开 + 目标卡抖一下（砸人的爽感）；🌹 只是**干净落地** —— 玫瑰是「送」不是「砸」，
 * 不炸开也不抖卡，收尾由 roseRing() 围一圈完成。
 * `batch > 1` 表示这是连发里的其中一个：起落点各加一点抖动、字号有点大小差，
 * 免得 10 个完全重叠成一个；音效同时压低，否则十连会糊成一团噪音。
 */
async function flyGift(layer, start, hit, toId, batch, kind) {
  const rose = kind === 'rose';
  const jitter = batch > 1 ? 18 : 0;            // 连发时起点散开一点
  const sx = start.x + (Math.random() - 0.5) * jitter;
  const sy = start.y + (Math.random() - 0.5) * jitter;
  const hx = hit.x + (Math.random() - 0.5) * (batch > 1 ? 36 : 0);
  const hy = hit.y + (Math.random() - 0.5) * (batch > 1 ? 24 : 0);

  const fly = el('div', rose ? 'rose' : 'tomato', rose ? '🌹' : '🍅');
  fly.style.left = sx + 'px';
  fly.style.top = sy + 'px';
  if (batch > 1) fly.style.fontSize = (23 + Math.random() * 9).toFixed(0) + 'px';
  layer.appendChild(fly);

  const dx = hx - sx;
  const dy = hy - sy;
  const arc = Math.max(60, Math.min(170, Math.abs(dx) * 0.35 + 50));   // 抛物线拱高
  const anim = fly.animate([
    { transform: 'translate(-50%,-50%) scale(.55) rotate(0deg)' },
    { transform: `translate(calc(-50% + ${dx / 2}px), calc(-50% + ${dy / 2 - arc}px)) scale(1.2) rotate(300deg)`, offset: 0.55 },
    { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(.9) rotate(700deg)` }
  ], { duration: 480, easing: 'cubic-bezier(.35,.05,.85,.5)' });

  await new Promise((r) => { anim.onfinish = r; setTimeout(r, 900); });
  fly.remove();
  if (rose) return;                          // 🌹 落地就走：不炸开、不抖卡，交给 roseRing 围圈
  splatAt({ x: hx, y: hy });
  sfx.splat(batch > 1 ? 0.55 : 1);           // fx 是广播的 → 全房间都听得到
  const card = pcardEl(toId);
  if (card) {
    card.classList.remove('hit');
    void card.offsetWidth;                   // 重置一下，连丢时每一颗都抖得出来
    card.classList.add('hit');
    setTimeout(() => card.classList.remove('hit'), 560);
  }
}

/**
 * 🌹 玫瑰圈：花朵落地后，一圈玫瑰环绕目标卡片绽放（用户要的「画一个 🌹 圈」）。
 * 不炸开、不抖卡 —— 玫瑰是「送」不是「砸」；卡片只点一层淡粉高亮（rose-glow，不做位移）。
 *
 * 形状是**正圆**，花朵**等角分布**（圆上等角 = 等弧长 = 相邻花心间距全等）。
 * 半径 = 卡片半对角线 + PAD：这是「包住整张卡片、且任何方向都不压卡」的最小正圆 ——
 * 于是四角留白最小（正好 = PAD）、左右次之、上下最大（卡片是宽扁的横条，这是一定会有的代价）。
 *
 * ⚠️ 别改回 2026-10-06 那版「贴着卡边的圆角矩形」：它是按**直角矩形周长**等分取点、再把角上的点
 * 投影到圆弧上，结果点被挤到角里、接缝处留个大洞 —— 桌面实测相邻间距 6.9 ~ 99.3px（差 14.4 倍）、
 * 手机 16.1 ~ 67.9px（差 4.2 倍），屏幕上就是「一圈花疏密不匀」。用户 2026-10-07 拍板改成正圆。
 * 卡片滑出视口时降级成屏幕中央的固定圆（同样等角，不偏心）。
 */
function roseRing(toId) {
  const layer = $('#fxLayer');
  if (!layer) return;
  const card = pcardEl(toId);
  const r = visibleCardRect(toId);
  const cx = r ? r.left + r.width / 2 : innerWidth / 2;
  const cy = r ? r.top + r.height / 2 : innerHeight / 2;
  const w = r ? r.width : 190, h = r ? r.height : 96;
  const PAD = 16;                                        // 四角（最窄方向）花心离卡边多远；花本身还有十几像素半径
  const R = Math.hypot(w / 2, h / 2) + PAD;               // 外接圆 + 留白 = 不压卡的最小正圆
  const n = Math.max(8, Math.min(20, Math.round((2 * Math.PI * R) / 48)));   // 太疏不像圈、太密糊成一片

  const ring = el('div', 'rose-ring');
  ring.style.left = cx + 'px';
  ring.style.top = cy + 'px';
  let html = '';
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2;        // 从正上方起、顺时针一圈；等角 → 等间距
    const x = Math.cos(a) * R, y = Math.sin(a) * R;
    html += `<span style="--x:${x.toFixed(1)}px;--y:${y.toFixed(1)}px;--d:${i * 40}ms">🌹</span>`;
  }
  ring.innerHTML = html;
  layer.appendChild(ring);
  sfx.petal(1);                                          // 圈成型时响一声「叮咚」（fx 是广播的）
  setTimeout(() => ring.remove(), 2800);

  if (card) {                                            // 卡片只点亮一层淡粉，不做位移/抖动
    card.classList.remove('rose-glow');
    void card.offsetWidth;
    card.classList.add('rose-glow');
    setTimeout(() => card.classList.remove('rose-glow'), 1300);
  }
}

/**
 * 礼物从送出方那张卡飞向目标的卡；count > 1 时一个接一个连着发（间隔 130ms）。
 * 起/终点任一不在视口里就落到屏幕中央 —— 至少音效和战报还在。
 * 🌹 会等最后一朵落地再围圈（不然花还没到就开始摆圈，很出戏）。
 */
async function giftAnim(fromId, toId, count, kind) {
  const layer = $('#fxLayer');
  if (!layer) return;
  const start = cardCenter(fromId) || { x: innerWidth / 2, y: innerHeight - 70 };
  const hit = cardCenter(toId) || { x: innerWidth / 2, y: innerHeight / 2 };
  const bulk = kind === 'rose' ? ROSE_BULK : TOMATO_BULK;
  const n = Math.max(1, Math.min(bulk, (count | 0) || 1));

  if (n === 1) {
    await flyGift(layer, start, hit, toId, 1, kind);
  } else {
    let last = null;
    for (let i = 0; i < n; i++) {
      last = flyGift(layer, start, hit, toId, n, kind);  // 不 await：让几朵在空中叠着飞，更像一捧送过去
      if (i < n - 1) await new Promise((r) => setTimeout(r, 130));
    }
    await last;                                          // 等最后一朵落地
  }
  if (kind === 'rose') roseRing(toId);
}

const throwTomatoAnim = (fromId, toId, count = 1) => giftAnim(fromId, toId, count, 'tomato');
const throwRoseAnim = (fromId, toId, count = 1) => giftAnim(fromId, toId, count, 'rose');

/** 单块地的资产管理页 */
function openAssetManage(playerId, idx) {
  openModalLive(() => assetManageHtml(playerId, idx));
}

function assetManageHtml(playerId, idx) {
  if (!S) return '';
  const p = S.players.find((x) => x.id === playerId);
  const t = BOARD[idx];
  const cell = S.board[idx];
  if (!p || !t || !cell) return '<p class="mc-sub">数据已变化，请重新打开</p>';

  // 挂牌期间被别人买走 → 这一页的产权前提已经不成立
  if (cell.owner !== playerId) {
    const now = S.players.find((x) => x.id === cell.owner);
    return `<h3 class="mc-title">${esc(t.name)}</h3>
      <p class="mc-sub">这块地已经易主${now ? `，现在属于 ${now.emoji} ${esc(now.name)}` : ''}。</p>
      <div class="mc-actions" style="margin-top:16px">
        <button class="btn btn-primary" onclick="closeModal()">关闭</button>
      </div>`;
  }

  const canManage = canManageAssets(p);
  const lv = cell.houses;
  const isProp = t.type === 'property';
  const buildable = canBuildOn(t);                 // 地产 / 铁路 / 公用事业都能「盖一级」
  const label = t.group ? GROUPS[t.group].label : (t.type === 'railroad' ? '铁路' : '公用事业');
  const color = t.group ? GROUPS[t.group].color : '#64748b';
  // 街区进度 + 整组加成：过路费必须走 rentAt（集齐整组后所有档位都是双倍），
  // 以前这里直接取 t.rent[lv]，会少掉加成，看着就像「集齐了也没翻倍」。
  const groupMem = isProp ? BOARD.filter((x) => x.group === t.group) : [];
  const groupOwned = groupMem.filter((x) => (S.board[x.i] || {}).owner === cell.owner).length;
  const groupFull = !!cell.owner && groupMem.length > 0 && groupOwned === groupMem.length;
  const rentNow = buildable ? rentAt(t, cell, cell.owner) : null;
  const lmk = Math.max(0, Math.floor(Number(cell.landmark) || 0));
  const myCards = (S.players.find((x) => x.id === myId) || {}).landmarkCards || 0;

  const rowsHtml = [
    `<div class="mc-row"><span>${isProp ? '所属街区' : '类型'}</span><b>${label}</b></div>`,
    isProp ? `<div class="mc-row"><span>街区进度</span><b>${groupOwned}/${groupMem.length}${groupFull ? '　<span class="up">已集齐</span>' : ''}</b></div>` : '',
    buildable ? `<div class="mc-row"><span>当前等级</span><b>${levelLabel(t, lv)}${buildable && lv >= maxLevelOf(t) ? '　<span class="up">已封顶</span>' : ''}</b></div>` : '',
    buildable
      ? `<div class="mc-row"><span>当前过路费</span><b>${fmt(rentNow)}${t.type === 'utility' ? '（按 7 点估，实际 × 骰子点数和）' : ''}</b></div>`
      : '',
    lmk > 0
      ? `<div class="mc-row"><span>🏛 地标</span><b class="up">${lmk} 层 · 过路费 ×${lmFactor(cell)}${t.type === 'property' ? '' : `　（上限 ${RAIL_LANDMARK_MAX} 层）`}</b></div>`
      : '',
    groupFull
      ? `<div class="mc-row"><span>街区加成</span><b class="up">整组在手 · 所有档位过路费 ×2</b></div>`
      : '',
    `<div class="mc-row muted-row"><span>地皮原价</span><b>${fmt(t.price)}</b></div>`,
    `<div class="mc-row${cell.mortgaged ? '' : ' muted-row'}"><span>抵押可得（半价）</span><b>${fmt(mortgageValue(t))}</b></div>`,
    `<div class="mc-row${cell.mortgaged ? '' : ' muted-row'}"><span>赎回需付（半价 +10%）</span><b>${fmt(redeemCost(t))}</b></div>`
  ].filter(Boolean).join('');

  // 🔨 拍卖中的地一律不许再改资产（抵押 / 拆房 / 立地标）—— 它随时可能易主，改了就说不清
  const aucNow = auctionOf('deed', idx);
  const aucWhy = aucNow
    ? (aucNow.leaderId ? '这块地正在拍卖且已有人出价，等落槌再操作' : '这块地正在拍卖中，先撤拍再操作')
    : null;
  const acts = [];
  if (canManage) {
    if (buildable && cell.houses > 0) {
      acts.push(actBtn(`🔨 拆一级 +${fmt(demolishRefund(t))}`, 'btn-ghost', `mgSell('${p.id}',${idx})`, aucWhy || demolishBlockReason(idx)));
    }
    if (!cell.mortgaged) {
      acts.push(actBtn(`🏦 抵押 +${fmt(mortgageValue(t))}`, 'btn-good', `mgMortgage('${p.id}',${idx})`, aucWhy || mortgageBlockReason(idx)));
    } else {
      const cost = redeemCost(t);
      const why = p.money < cost ? `现金不足（还差 ${fmt(cost - p.money)}）` : null;
      acts.push(actBtn(`↩ 赎回 -${fmt(cost)}`, 'btn-blue', `mgUnmortgage('${p.id}',${idx})`, why));
    }
    // 🏛 立地标：自己回合、自有、未抵押、有凭证。地产无上限；铁路 / 公用封顶 2 层。
    if (buildable) {
      const nextMult = lmFactor(cell) * 2;
      const cap = landmarkCapOf(t);
      const why = p.id !== myId ? null
        : aucWhy ? aucWhy
        : !myCards ? '没有地标凭证（机会卡「地标凭证」抽到后自动进背包）'
          : cell.mortgaged ? '抵押中的地块要先赎回，才能立地标'
            : lmk >= cap ? `${t.type === 'property' ? '这块地' : t.type === 'railroad' ? '铁路' : '公用事业'}的地标最多 ${cap} 层（×${2 ** cap}）`
              : null;
      acts.push(actBtn(
        `🏛 立地标 ×${nextMult < 10000 ? nextMult : Math.round(nextMult / 1000) + 'k'}`,
        'btn-blue', `openLandmarkConfirm(${idx},'asset')`, why
      ));
    }
  }

  const state1 = cell.mortgaged ? '<b class="am-mort">抵押中</b>（这块地收不到过路费）' : (lv === 0 ? '正常，未抵押' : `正常，${levelLabel(t, lv)}`);

  /* ---- 交易市场：卖家挂牌区 / 买家买入区 ---- */
  const listing = listingOf(idx);
  const auc = auctionOf('deed', idx);
  const isMine = cell.owner === myId;
  let sellHtml = '';
  if (auc) {
    // 🔨 拍卖中：卖家看着价格涨，买家直接在这儿就能出一手
    const mine = auc.sellerId === myId;
    const me = S.players.find((x) => x.id === myId);
    const leader = auc.leaderId ? S.players.find((x) => x.id === auc.leaderId) : null;
    const floor = auctionFloor(auc);
    const canBid = !!me && !me.bankrupt && S.phase === 'playing' && !mine
      && auc.leaderId !== myId && me.money >= floor;
    sellHtml = `<div class="am-sell">
      <div class="am-sell-head">🔨 正在拍卖</div>
      <div class="am-sell-now">${auc.leaderId ? '最高出价' : '起拍'} <b>${fmt(auc.price)}</b>
        <span class="mk-tag ${auc.leaderId ? 'up' : 'same'}">${auc.leaderId ? (leader ? esc(leader.name) : '—') : '还没人出价'}</span></div>
      <p class="am-note">${mine ? '落槌后钱直接到账；已经有人出价就不能撤拍了。' : '限时竞价、价高者得 —— 落槌那一刻才扣钱。'}</p>
      <div class="am-act">
        ${mine
          ? `<button class="btn btn-ghost"${auc.leaderId ? ' disabled title="已经有人出价，不能撤拍"' : ''} onclick="mgAuctionCancel()">撤回拍卖</button>`
          : `<button class="btn btn-good"${canBid ? '' : ' disabled'} onclick="mgAuctionBid()">出价 ${fmt(floor)}</button>`}
        <button class="btn btn-blue" onclick="openMarket()">去拍卖场</button>
      </div>
      ${!mine && canBid ? `<span class="am-why ok">你的现金 ${fmt(me.money)}，出价后剩 ${fmt(me.money - floor)}</span>` : ''}
    </div>`;
  } else if (isMine && canManage) {
    if (listing) {
      const vs = priceVsBase(listing.price, t.price);
      sellHtml = `<div class="am-sell">
        <div class="am-sell-head">🏷 正在挂牌出售</div>
        <div class="am-sell-now">标价 <b>${fmt(listing.price)}</b><span class="mk-tag ${vs.cls}">${vs.text}</span></div>
        <p class="am-note">${vs.human}随时可能被买走，不用等你的回合。</p>
        <div class="am-act">
          <button class="btn btn-ghost" onclick="mgListCancel(${idx})">撤下挂牌</button>
          <button class="btn btn-blue" onclick="openListingForm('${p.id}',${idx})">修改标价</button>
        </div>
      </div>`;
    } else {
      const why = cell.mortgaged ? '抵押中的地产要先赎回才能出售'
        : (buildable && lv > 0) ? '先把这块地上的建筑 / 扩能拆完才能出售' : null;
      sellHtml = `<div class="am-sell">
        <div class="am-sell-head">🏷 挂牌出售</div>
        <p class="am-note">自己定价挂出去，随时可能被买走。<b>人机只按不高于原价收购。</b></p>
        <div class="am-act">
          <button class="btn btn-good"${why ? ' disabled' : ''} onclick="openSellForm('deed',${idx})">💰 出售</button>
        </div>
        ${why ? `<span class="am-why">${why}</span>` : ''}
      </div>`;
    }
  } else if (listing && listing.sellerId === cell.owner) {
    const vs = priceVsBase(listing.price, t.price);
    if (isMine) {
      sellHtml = `<div class="am-sell">
        <div class="am-sell-head">🏷 正在挂牌出售</div>
        <div class="am-sell-now">标价 <b>${fmt(listing.price)}</b><span class="mk-tag ${vs.cls}">${vs.text}</span></div>
        <p class="am-note">卖家可随时撤单或改价。</p>
      </div>`;
    } else {
      const me = S.players.find((x) => x.id === myId);
      const rich = !!me && me.money >= listing.price;
      const sale = !!me && !me.bankrupt && S.phase === 'playing';
      sellHtml = `<div class="am-sell">
        <div class="am-sell-head">🏷 正在挂牌出售</div>
        <div class="am-sell-now">标价 <b>${fmt(listing.price)}</b><span class="mk-tag ${vs.cls}">${vs.text}</span></div>
        <div class="am-act">
          <button class="btn btn-good"${rich && sale ? '' : ' disabled'} onclick="mgListBuy(${idx})">买下这块地</button>
        </div>
        ${!sale ? '<span class="am-why">对局已结束</span>'
          : rich ? '<span class="am-why ok">你的现金 ' + fmt(me.money) + '，买下后剩 ' + fmt(me.money - listing.price) + '</span>'
          : `<span class="am-why">现金不足（还差 ${fmt(listing.price - me.money)}）</span>`}
      </div>`;
    }
  }

  return `
    <div class="am-head">
      <div class="am-band" style="background:${color}"></div>
      <div style="min-width:0">
        <h3 class="mc-title" style="margin:0 0 3px">${esc(t.name)}</h3>
        <p class="mc-sub" style="margin:0">${esc(p.name)} 的资产 · ${state1}</p>
      </div>
    </div>
    <div class="mc-rows" style="margin:14px 0 0">${rowsHtml}</div>
    ${sellHtml}
    ${canManage
      ? `<div class="am-acts">${acts.join('')}</div>
         <p class="am-note">
           · <b>抵押</b>拿半价，赎回付半价 +10%。<br>
           · <b>拆房</b>每级回收一半建筑费；拆掉的房子要再停到这块地才能重建。<br>
           · <b>🏛 地标</b>每层让这块地的过路费 <b>×2</b>${t.type === 'property' ? '，无层数上限' : `，最多 ${RAIL_LANDMARK_MAX} 层`}；<b>加盖会把地标拆掉</b>（层数清零），所以先把等级拉满再立最划算。<br>
           · 抵押中收不到过路费；有建筑的格子要先拆完才能抵押。
         </p>`
      : `<p class="am-note">${isMine ? '只有轮到自己回合时，才能操作自己的资产。' : '这是其他玩家的资产，无法直接操作。'}</p>`}
    <div class="mc-actions" style="margin-top:16px">
      <button class="btn btn-ghost" onclick="openPlayerInfo('${p.id}')">← 返回资产列表</button>
      <button class="btn btn-primary" onclick="closeModal()">关闭</button>
    </div>
  `;
}

/** 生成一个资产操作按钮；why 非空时按钮禁用并把原因写在下面（手机上 hover 提示看不到） */
function actBtn(text, kind, onclick, why) {
  return `<div class="am-act">
    <button class="btn ${kind}"${why ? ' disabled' : ''} onclick="${onclick}">${text}</button>
    ${why ? `<span class="am-why">${why}</span>` : ''}
  </div>`;
}

function mgSell(playerId, idx) { socket.emit('sellHouse', idx); }
function mgMortgage(playerId, idx) { socket.emit('mortgage', idx); }
/** 🏛 立地标：服务端校验（自己回合 / 自有 / 未抵押 / 有凭证），这里只发指令 */
function mgLandmark(playerId, idx) { socket.emit('landmark:use', idx); }
window.mgLandmark = mgLandmark;

/**
 * 🏛 立地标前的确认框。
 * 一次点击就永久改租金、还烧掉一张稀缺凭证，而且「立完之后再盖房」会把地标整片拆掉、
 * 得从零一层层重立 —— 这个后果必须在扣掉凭证**之前**说清楚，不能点一下就过去。
 * @param {number} idx  地块下标
 * @param {string} back 'items' = 回到道具栏，'asset' = 回到地块详情，空 = 直接关
 */
function openLandmarkConfirm(idx, back) {
  const me = S && S.players.find((p) => p.id === myId);
  const cell = S && S.board[idx];
  const t = BOARD[idx];
  if (!me || !cell || !t) return;
  const cards = me.landmarkCards || 0;
  const lmkNow = Math.max(0, Math.floor(Number(cell.landmark) || 0));
  const cap = landmarkCapOf(t);
  const isProp = t.type === 'property';
  const why = !canManageAssets(me) ? '只能在自己回合立地标'
    : cell.owner !== myId ? '这不是你的地'
      : !canBuildOn(t) ? '这个格子不能立地标'
        : cell.mortgaged ? '抵押中的地块要先赎回，才能立地标'
          : cards <= 0 ? '没有地标凭证（踩「机会」格有机会抽到）'
            : lmkNow >= cap ? `地标最多 ${cap} 层（×${2 ** cap}）`
              : null;
  if (why) return toast(why, 'bad');

  const lv = Math.max(0, Math.min(cell.houses || 0, maxLevelOf(t)));
  const now = rentAt(t, cell, myId);
  const next = now * 2;
  const full = ownsWholeGroup(t, myId);
  const maxed = lv >= maxLevelOf(t);      // 地产 = 旅馆，铁路/公用 = 3 级
  openModal(`
    <h3 class="mc-title">🏛 立地标 · ${esc(t.name)}</h3>
    <p class="mc-sub">消耗 <b>1 张</b>地标凭证，把这块地的过路费 <b>永久 ×2</b>${isProp ? '（可反复叠加，无上限）' : `（铁路 / 公用事业最多 ${RAIL_LANDMARK_MAX} 层）`}</p>
    <div class="mc-rows">
      <div class="mc-row"><span>当前档位</span><b>${levelLabel(t, lv)}${full ? '　已集齐整组' : ''}</b></div>
      <div class="mc-row"><span>当前过路费</span><b>${fmt(now)}${lmkNow ? `　🏛 ${lmkNow} 层（×${lmFactor(cell)}）` : ''}</b></div>
      <div class="mc-row mc-row-next"><span>立完这一层</span><b>${fmt(next)}（×${lmFactor(cell) * 2}）</b></div>
      <div class="mc-row"><span>凭证库存</span><b>${cards} 张　→　立完剩 ${cards - 1} 张</b></div>
    </div>
    <p class="it-warn">⚠️ <b>立完地标之后再升级，就得从零开始。</b>
      这块地一旦升级（${isProp ? '加 1 栋房、或把 4 栋升成旅馆都算' : '扩能 / 扩容 1 级'}），${lmkNow > 0 ? `现有 <b>${lmkNow} 层</b>` : '立好的'}地标会被<b>全部拆掉</b>，
      过路费直接跌回裸租金，想再要只能重新拿凭证一层层立。</p>
    <p class="am-note">${maxed
      ? `这块地已经${isProp ? '是旅馆' : '扩到 3 级'}，档位封顶 —— 立完就不会再有升级把地标拆掉。`
      : `建议：<b>先把等级拉满再立地标</b>。现在还是「${levelLabel(t, lv)}」，立完再升级等于白扔一张凭证。`}</p>
    <div class="mc-actions" style="margin-top:16px">
      <button class="btn btn-primary" onclick="mgLandmarkConfirm(${idx},'${back || ''}')">确认立地标（-1 张）</button>
      <button class="btn btn-ghost" onclick="lmkBack('${back || ''}',${idx})">取消</button>
    </div>
  `);
}
window.openLandmarkConfirm = openLandmarkConfirm;

/** 确认后回到来源面板（道具栏 / 地块详情）：数字会跟着刷新，方便继续叠加 */
function mgLandmarkConfirm(idx, back) {
  socket.emit('landmark:use', idx);
  lmkBack(back, idx);
}
window.mgLandmarkConfirm = mgLandmarkConfirm;

/** 取消 / 确认后的回跳：items = 道具栏，asset = 地块详情，其它 = 关掉弹窗 */
function lmkBack(back, idx) {
  if (back === 'items') return openItems();
  if (back === 'asset' && idx != null) return openAssetManage(myId, idx);
  closeModal();
}
window.lmkBack = lmkBack;
function mgUnmortgage(playerId, idx) { socket.emit('unmortgage', idx); }
window.openPlayerInfo = openPlayerInfo;
window.openAssetManage = openAssetManage;
window.mgSell = mgSell;
window.mgMortgage = mgMortgage;
window.mgUnmortgage = mgUnmortgage;

/* =========================================================
   操作栏
   ========================================================= */

/** 回合倒计时：服务端下发绝对 deadline，前端只负责显示剩余时间 */
let turnTicker = null;
function stopTurnTicker() {
  if (turnTicker) { clearInterval(turnTicker); turnTicker = null; }
}
function startTurnTicker() {
  stopTurnTicker();
  if (!S || !S.turnDeadline) return;
  const total = S.turnMs || 60000;
  const deadline = S.turnDeadline;
  const tick = () => {
    const fill = document.getElementById('turnTimerFill');
    const txt = document.getElementById('turnTimerText');
    if (!fill || !txt) { stopTurnTicker(); return; }   // 面板已消失
    const left = Math.min(total, leftMs(deadline));     // ⏱ 服务端时钟 + 封顶
    txt.textContent = `剩余 ${Math.ceil(left / 1000)} 秒`;
    fill.style.width = Math.max(0, Math.min(100, (left / total) * 100)) + '%';
    fill.classList.toggle('low', left <= 15000);
    if (left <= 0) stopTurnTicker();
  };
  turnTicker = setInterval(tick, 250);
  tick();
}

/** 回合里牌桌还开着吗：在座 / 回棋盘筹钱中 / 已离席都算 —— 只要 pending 还是牌桌，这张桌就还没散 */
function onGambleTable() {
  const g = S && S.pending;
  return !!(g && (g.type === 'gamble' || g.type === 'poker') && S.phase === 'playing');
}

/**
 * 「结束回合」在牌桌还开着时的二次确认。
 * 服务端 manualEndTurn() 会把牌桌 closeGambleTable() 收掉 —— 不可逆，所以先问一句；
 * 以前这里没有这句，玩家点完只看到战报里一行「收摊离开了游乐场」，根本不知道自己放弃了什么。
 */
function openEndTurnConfirm() {
  const mySeat = ((S.pending && S.pending.seats) || []).find((s) => s.playerId === myId);
  openModal(`
    <div class="cf-wrap">
      <h3 class="cf-title">⚠️ 结束回合 = 离开游乐场</h3>
      <div class="cf-text">
        你这回合踩中了游乐场，牌桌还开着${mySeat ? '（你还坐在桌边）' : '（你已经离席，但桌子还在）'}。<br>
        现在结束回合，<b>牌桌会直接收摊</b>，领奖窗口一起作废 —— 想再玩得重新踩到第 20 格。
      </div>
      <div class="mc-actions">
        <button class="btn btn-primary" onclick="closeModal()">回去玩</button>
        <button class="btn btn-ghost" onclick="doEndTurnNow()">就要结束回合</button>
      </div>
    </div>`, { cls: 'confirm' });
}
function doEndTurnNow() { closeModal(); if (board3dOn && V3) V3.B3D.camEndTurn(); socket.emit('turn:end'); }
window.openEndTurnConfirm = openEndTurnConfirm;
window.doEndTurnNow = doEndTurnNow;

function renderActionBar() {
  const bar = $('#actionBar');
  stopTurnTicker();
  if (!S) return;
  bar.innerHTML = '';
  const cur = S.players[S.turnIndex];
  const me = S.players.find((p) => p.id === myId);
  const myTurn = cur && cur.id === myId && S.phase === 'playing';
  bar.classList.toggle('myturn', !!myTurn);

  const msg = (html, cls = '') => {
    const d = el('div', 'ab-msg ' + cls, html);
    bar.appendChild(d);
    return d;
  };

  /* 回合工具栏：倒计时 + 延时 + 结束回合 —— 只要轮到我，就一直摆在操作栏里 */
  const extSec = Math.round((S.turnExtendMs || 30000) / 1000);
  const turnTools = (opts = {}) => {
    // 倒计时 + 延时：轮到我时服务端一定会下发 deadline
    if (S.turnDeadline) {
      const box = el('div', 'ab-turn');
      box.innerHTML =
        `<span class="ab-timer-txt" id="turnTimerText">剩余 -- 秒</span>` +
        `<span class="ab-timer-bar"><span id="turnTimerFill"></span></span>`;
      bar.appendChild(box);

      const ext = el('button', 'btn btn-blue ab-ext', '延时');
      ext.title = `把本回合倒计时往后推 ${extSec} 秒，可以反复点`;
      ext.onclick = () => socket.emit('turn:extend');
      bar.appendChild(ext);
      startTurnTicker();
    }

    if (opts.hideEnd) return;    // 欠款期间不给「结束回合」，先把账结清

    // 结束回合：必须掷过骰子才解禁（没掷就结束，等于白亏一个回合）
    const rolled = !!S.dice[0];
    const end = el('button', 'btn btn-primary', '结束回合');
    if (rolled) {
      end.title = '随时都能结束本回合';
    } else {
      end.disabled = true;
      end.title = '先掷一次骰子，才能结束回合';
    }
    // ⚠️ 牌桌还开着时，「结束回合」会顺手把游乐场一起收摊（服务端 manualEndTurn → closeGambleTable），
    //    所以这里改成二次确认，别让人在回棋盘筹钱的路上顺手点掉自己的牌桌。
    if (onGambleTable()) end.title = '⚠️ 会连游乐场牌桌一起收掉（再点会先问你一次）';
    end.onclick = () => {
      if (onGambleTable()) return openEndTurnConfirm();
      if (board3dOn && V3) V3.B3D.camEndTurn();   // 点了就收镜，不等服务端广播绕一圈
      socket.emit('turn:end');
    };
    bar.appendChild(end);
  };

  if (S.phase === 'ended') {
    const alive = S.players.filter((p) => !p.bankrupt && !p.left);
    msg(`🏆 本局结束${alive[0] ? '，赢家：<b>' + esc(alive[0].name) + '</b>' : ''}`);
    if (S.hostId === myId) {
      const b = el('button', 'btn btn-primary', '再来一局');
      b.onclick = () => socket.emit('game:restart');
      bar.appendChild(b);
    }
    return;
  }

  // 托管中：操作栏变成一张「AI 正在替你打」的牌子，随时可以接管
  if (me && me.auto && !me.bankrupt) {
    msg('🤖 <b>托管中</b>，AI 替你掷骰、买地、加盖', 'ab-auto');
    const b = el('button', 'btn btn-primary', '接管');
    b.onclick = () => socket.emit('auto', false);
    bar.appendChild(b);
    return;
  }

  if (S.busy) {
    msg('<span class="pulse-dot"></span> 结算中…');
    return;
  }

  // 👀 观战者：一根操作按钮都没有，只报「现在轮到谁」
  //（终局 / 结算中在上面已经先返回了，这里只剩「正在对局」这一种）
  if (isWatcher()) {
    msg(`👀 观战中 · 等待 <b>${esc(cur?.emoji || '')} ${esc(cur?.name || '')}</b> 行动`, 'ab-watch');
    return;
  }

  if (!myTurn) {
    const debt = S.pending && S.pending.type === 'debt';
    msg(`<span class="pulse-dot"></span> 等待 <b>${esc(cur?.emoji || '')} ${esc(cur?.name || '')}</b> ${debt ? '筹钱…' : '行动…'}`);
    if (debt) msg('<span class="muted">· ta 现金不足，正在抵押 / 卖地凑钱</span>');
    if (me && me.bankrupt) msg('<span class="muted">· 你已出局，可以观战</span>');
    return;
  }

  /* ---------------- 下面都是「我的回合」 ---------------- */

  // 现金不足付不起账 → 筹钱面板：抵押 / 拆房 / 挂牌都你自己点，付清前系统一根手指都不碰你的地
  if (S.pending && S.pending.type === 'debt') {
    const d = S.pending;
    const lack = Math.max(0, d.owe - me.money);
    // 抬头：优先用服务端给的 title（贷款到期 / 一张卡欠多人），否则按债主拼「欠 X」
    const who = d.title
      ? esc(d.title)
      : (d.ows.length === 1
        ? `欠 ${d.ows[0].toEmoji || ''} ${esc(d.ows[0].toName)}`
        : `欠 ${d.ows.map((o) => esc(o.toName)).join('、')}`);

    const box = el('div', 'ab-msg ab-debt');
    box.innerHTML =
      `<span class="ab-title">💸 现金不足 · ${who} <b class="ab-lack">${fmt(d.owe)}</b></span>` +
      `<span class="ab-meta">你有 <b>${fmt(me.money)}</b>　还差 <b class="ab-lack">${fmt(lack)}</b></span>`;
    bar.appendChild(box);

    // 名下地产：一块地一个筹码，点一下立刻变现（有房的拆一级、没房的可抵押）
    const mine = S.board.map((c, i) => ({ c, i })).filter((x) => x.c.owner === myId);
    if (mine.length) {
      const strip = el('div', 'ab-chips');
      mine.forEach(({ c, i }) => {
        const t = BOARD[i];
        let label, why, fire;
        if (c.houses > 0) {
          label = `🔨 ${t.short} +${fmt(demolishRefund(t))}`;
          why = demolishBlockReason(i);
          fire = () => socket.emit('sellHouse', i);
        } else if (!c.mortgaged) {
          label = `🏦 ${t.short} +${fmt(mortgageValue(t))}`;
          why = mortgageBlockReason(i);
          fire = () => socket.emit('mortgage', i);
        } else {
          label = `🏦 ${t.short} 已抵押`;
          why = '这块地已经押给银行了';
        }
        const chip = el('button', 'ab-chip' + (fire && !why ? '' : ' off'), label);
        if (fire && !why) chip.onclick = fire;
        else chip.title = why || '这块地暂时变不出钱';
        strip.appendChild(chip);
      });
      bar.appendChild(strip);
    } else {
      msg('<span class="muted">名下没有地产可动 —— 只能宣告破产了</span>');
    }

    const raise = el('button', 'btn btn-blue', '⚡ 一键凑钱');
    raise.title = '先抵押空置的地（🏛 有地标的地排最后）、不够再拆房，凑够欠款就停手';
    raise.onclick = () => socket.emit('debt:raise');
    bar.appendChild(raise);

    const sell = el('button', 'btn btn-ghost', '🏷 挂牌卖地');
    sell.title = '自己定价挂出去，人机按原价接、真人也能抢 —— 能拿全价，但地就没了';
    sell.onclick = () => openDebtListing();
    bar.appendChild(sell);

    // 🏦 银行的用武之地：先借一笔把账付掉，房子和街区就不用被拆散
    const minLoan = (S.bank || {}).min || 100;
    const owing = me.loan || me.shark || null;
    const loanBtn = el('button', 'btn btn-blue',
      owing ? `${me.shark ? '🦈' : '🏦'} 已欠 ${fmt(owing.amount)}` : '🏦 借款救急');
    if (owing) loanBtn.title = `还欠 ¥${owing.amount}，还清后才能再借（点开可还款）`;
    else if ((me.loanLimit || 0) < minLoan) {
      loanBtn.disabled = true;   // 银行看总资产，这时确实借不到 —— 但高利贷那条路还在，见右边的 🦈
      loanBtn.title = `银行要总资产 ≥ ¥${minLoan * 2}，暂时借不到`;
    } else loanBtn.title = `最多可借 ¥${me.loanLimit}（总资产的 ${Math.round(bankCfg().limitRatio * 100)}%），每回合末 +${bankPct()}%`;
    loanBtn.onclick = () => openBank('bank');
    bar.appendChild(loanBtn);

    // 🦈 高利贷：不看总资产 —— 正是「银行借不到」时那条应急通道，所以并排放
    const sharkBtn = el('button', 'btn btn-danger', '🦈 借高利贷');
    if (owing) {
      sharkBtn.disabled = true;
      sharkBtn.title = '两档只能欠一笔，先还清手上的';
    } else sharkBtn.title = `无抵押最多 ¥${sharkCfg().max}，当场 +${sharkPct()}%，${sharkCfg().terms} 个回合内强制还清`;
    sharkBtn.onclick = () => openBank('shark');
    bar.appendChild(sharkBtn);

    const pay = el('button', 'btn btn-good', lack > 0 ? `付清 · 还差 ${fmt(lack)}` : `✅ 付清 ${fmt(d.owe)}`);
    pay.disabled = lack > 0;
    pay.onclick = () => { sfx.buy(); socket.emit('debt:pay'); };
    bar.appendChild(pay);

    // 破产是重操作：第一下只「上膛」，第二下才真的发出
    let armed = false;
    const bk = el('button', 'btn btn-ghost ab-bankrupt', '💀 宣告破产');
    bk.title = '实在凑不齐才用；确认后立刻出局，名下地产全归债主';
    bk.onclick = () => {
      if (!armed) {
        armed = true;
        bk.classList.add('armed');
        bk.textContent = '再点一次确认破产';
        return;
      }
      socket.emit('debt:bankrupt');
    };
    bar.appendChild(bk);

    turnTools({ hideEnd: true });
    return;
  }

  // 落在无主地皮上 → 买下 / 放弃。买不起时也能看到面板：先抵押筹钱，回来再买
  if (S.pending && S.pending.type === 'buy') {
    const b = S.pending;
    const lack = b.price - me.money;
    const broke = lack > 0;
    msg(
      `<b>${esc(b.name)}</b> 售价 <b>${fmt(b.price)}</b>　你有 ${fmt(me.money)}` +
      (broke ? `　<b class="ab-lack">还差 ${fmt(lack)}</b>` : '')
    );
    const buy = el('button', 'btn btn-good', broke ? `买不起 · 差 ${fmt(lack)}` : `买下 ${fmt(b.price)}`);
    buy.disabled = broke;
    buy.onclick = () => { sfx.buy(); socket.emit('game:buy'); };
    bar.appendChild(buy);

    if (broke) {
      const raise = el('button', 'btn btn-blue', '🏦 抵押筹钱');
      raise.title = '打开自己的资产面板，把地皮抵押给银行换现金，回来就能买';
      raise.onclick = () => openPlayerInfo(myId);
      bar.appendChild(raise);
    } else {
      const pass = el('button', 'btn btn-ghost', '放弃');
      pass.onclick = () => socket.emit('game:pass');
      bar.appendChild(pass);
    }
    turnTools();
    return;
  }

  // 落在自己的地皮上 → 加盖（地产建房 / 铁路扩能 / 公用扩容）
  // 钱不够 / 同街区不均衡也照样弹这张面板：按钮置灰 + 写清差多少 + 给个抵押筹钱的入口。
  // 以前这两种情况是直接跳过回合的，玩家会以为「回到自己地皮没反应」是 bug。
  if (S.pending && S.pending.type === 'build') {
    const idx = S.pending.tile;
    const t = BOARD[idx];
    const cell = S.board[idx] || { houses: 0 };
    const lv = cell.houses;
    const isProp = t.type === 'property';
    const isRail = t.type === 'railroad';
    const cost = buildCostOf(t);
    // 集齐整组时所有档位翻倍，面板上的「过路费 A → B」必须跟着翻
    const fullGroup = ownsWholeGroup(t, myId);
    const rentNow = rentAt(t, cell, myId);
    // 加盖会把 🏛 地标拆掉（层数清零），所以「建完」那栏必须是不带地标的裸租金 —— 这点要显式提醒
    const rentNext = rentAt(t, { houses: lv + 1, landmark: 0 }, myId);
    const lostLmk = Math.max(0, Math.floor(Number(cell.landmark) || 0));
    const nextName = !isProp ? (isRail ? '扩能' : '扩容') : (lv + 1 === 5 ? '旅馆' : '房子');
    const unitName = isProp ? '栋' : '次';
    const icon = isProp ? '🏗' : (isRail ? '🚄' : '⚡');
    const btnWord = !isProp ? (isRail ? '扩能' : '扩容') : (lv === 4 ? '升级旅馆' : '加盖房子');

    const reason = S.pending.reason || null;
    const lack = cost - me.money;
    const short = Math.max(0, lack);        // 「还差」永远不显示负数：余额够时这行压根不该出现
    // 能不能盖只认现金。reason 是服务端**每次下发状态时按当前盘面重算**的（syncBuildPanel），
    // 这里再按余额兜一次底 —— 按钮绝不能比「余额」更悲观，否则就会出现
    // 「余额 ¥276、花费 ¥200，却写着还差 ¥-76 且灰着点不动」这种看着像算错账的画面。
    const broke = short > 0;
    const balance = reason === 'balance';
    // 面板弹出后这块地又被抵押 / 易主 → 服务端标 'moot'，这次加盖机会已经没意义了
    const moot = reason === 'moot';
    // 不均衡时替玩家算出「该先给哪一块盖」，光说「要均衡」没人知道点哪
    let firstShort = null;
    if (balance && t.group) {
      const members = BOARD.filter((x) => x.group === t.group).map((x) => x.i);
      const hs = members.map((i) => ((S.board[i] || {}).houses) || 0);
      const minH = Math.min(...hs);
      const pick = members[hs.indexOf(minH)];
      if (pick != null && pick !== idx) firstShort = BOARD[pick].short;
    }

    const left = Math.max(0, ((S.pending && S.pending.max) || 2) - ((S.pending && S.pending.used) || 0));
    const box = el('div', 'ab-msg ab-build');
    box.innerHTML =
      `<span class="ab-title">${icon} <b>${esc(t.name)}</b> ${nextName === '房子' || nextName === '旅馆' ? '加盖' + nextName : nextName}</span>` +
      `<span class="ab-meta">${levelLabel(t, lv)} → <b>${levelLabel(t, lv + 1)}</b></span>` +
      `<span class="ab-meta">过路费 ${fmt(rentNow)} → <b class="up">${fmt(rentNext)}</b>${!isProp && !isRail ? '（按 7 点估）' : ''}</span>` +
      `<span class="ab-meta">花费 <b>${fmt(cost)}</b>　余额 ${fmt(me.money)}` +
        (broke ? `　<b class="ab-lack">还差 ${fmt(short)}</b>` : '') + `</span>` +
      `<span class="ab-meta ab-limit">本次还可盖 ${left} ${unitName}</span>` +
      (lostLmk > 0
        ? `<span class="ab-meta ab-lack">🏛 这块地立了 ${lostLmk} 层地标（现在 ×${lmFactor(cell)}），升级会把地标全部拆掉、要从零重新立 —— 建完只剩裸租金</span>`
        : '') +
      (moot
        ? `<span class="ab-meta ab-lack">「${esc(t.name)}」已经不能加盖了（被抵押 / 已易主），这次机会作废</span>`
        : balance
        ? `<span class="ab-meta ab-lack">同街区要均衡推进${firstShort ? `：先给「${esc(firstShort)}」加盖` : ''}</span>`
        : '');
    bar.appendChild(box);

    // 面板弹出后地又被押了出去 / 易主：留着「加盖」按钮只会点一次弹一次报错，干脆只给个收尾按钮
    if (moot) {
      const done = el('button', 'btn btn-ghost', '知道了');
      done.onclick = () => socket.emit('passBuild');
      bar.appendChild(done);
      turnTools();
      return;
    }

    const b = el('button', 'btn btn-good',
      broke ? `盖不起 · 差 ${fmt(short)}` : `${btnWord} ${fmt(cost)}`);
    b.disabled = broke || balance;
    b.onclick = () => { sfx.build(); socket.emit('build', idx); };
    bar.appendChild(b);

    if (broke) {
      const raise = el('button', 'btn btn-blue', '🏦 抵押筹钱');
      raise.title = '打开自己的资产面板，把地皮抵押给银行换现金，回来再点加盖';
      raise.onclick = () => openPlayerInfo(myId);
      bar.appendChild(raise);
    }

    const pass = el('button', 'btn btn-ghost', balance ? '知道了' : '不建了');
    pass.onclick = () => socket.emit('passBuild');
    bar.appendChild(pass);
    turnTools();
    return;
  }

  if (S.pending && S.pending.type === 'jail') {
    msg('🔒 你在监狱中，选择出狱方式');
    if (me.jailCards > 0) {
      const b = el('button', 'btn btn-ghost', `使用出狱卡 ×${me.jailCards}`);
      b.onclick = () => socket.emit('jail:card');
      bar.appendChild(b);
    }
    const pay = el('button', 'btn btn-blue', `缴纳保释金 ${fmt(50)}`);
    pay.disabled = me.money < 50;
    pay.onclick = () => socket.emit('jail:pay');
    bar.appendChild(pay);
    const roll = el('button', 'btn btn-primary', '掷骰求双');
    roll.onclick = () => socket.emit('jail:roll');
    bar.appendChild(roll);
    turnTools();
    return;
  }

  // 🎡 牌桌还开着（在座 / 回棋盘筹钱中 / 已离席）→ 先把这条摆在操作栏里，
  //    免得「结束回合」被顺手点掉、把整张桌子一起带走。
  if (onGambleTable()) {
    const isPoker = S.pending.type === 'poker';
    const mySeat = ((S.pending && S.pending.seats) || []).find((s) => s.playerId === myId);
    const icon = isPoker ? '♠' : '🎡';
    msg(
      `${icon} <b>${isPoker ? '德州扑克' : '21 点'}牌桌还开着</b> —— 点右下角「${mySeat ? `${icon} 回牌桌` : `${icon} 加入牌桌`}」${mySeat ? '接着玩' : '坐回去'}　` +
      '<span class="muted">（结束回合 = 收摊，会先问你一次）</span>',
      'ab-gamble'
    );
  }

  const canExtra = !!S.canRollAgain;
  const rolled = !!S.dice[0];
  // ⚖️ 座次补偿：只在本局「还没掷过第一次骰」时有值（0 = 先手，必定不是双数）
  const boost = !rolled && me && me.firstRollBoost != null ? me.firstRollBoost : null;
  // 一回合只掷一次：掷过骰子又没掷出双数 → 本回合不能再掷，按钮必须置灰，
  // 亮着会让人以为还能再掷一次（掷了也会被服务端静默丢弃）。
  const roll = el('button', 'roll-btn', canExtra ? '🎲 再掷一次' : rolled ? '🎲 本回合已掷' : '🎲 掷骰子');
  if (rolled && !canExtra) {
    roll.disabled = true;
    roll.title = '本回合已经掷过骰子了，只有掷出双数才能再掷一次';
  } else if (boost != null) {
    roll.title = `出发位补偿：本局第一次掷骰出双数的概率 ${boost}%`;
  }
  roll.onclick = () => {
    if (S.dice[0]) {
      $('#die1').classList.add('empty');
      $('#die2').classList.add('empty');
    }
    socket.emit('game:roll');
  };
  bar.appendChild(roll);
  msg(
    '<span class="muted">' +
    (rolled
      ? (canExtra
        ? '掷出双数，可以再掷一次；也可以直接点「结束回合」'
        : '本回合已掷过，只有掷出双数才能再掷一次；做完别的事点「结束回合」')
      : '轮到你了 · 掷骰前进（重复走到自己的地皮才能加盖，一次最多 2 栋）') +
    (boost != null
      ? `<br>⚖️ 出发位补偿：本局首掷出双数的概率 <b class="up">${boost}%</b>${boost > 0 ? '（掷出双数可再走一次）' : '（先手位，首掷不会出双数）'}`
      : '') +
    '</span>'
  );
  turnTools();
}

/* =========================================================
   战报 / 聊天
   ========================================================= */
function renderLog() {
  if (!S) return;
  const pane = $('#logList');
  const atBottom = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 40;
  pane.innerHTML = S.logs.map((l) => {
    const t = new Date(l.t).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
    return `<div class="log-item ${l.kind}"><span class="lt">${t}</span>${esc(l.text)}</div>`;
  }).join('');
  if (atBottom) pane.scrollTop = pane.scrollHeight;
}

function renderChat() {
  if (!S) return;
  const pane = $('#chatList');
  const atBottom = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 40;
  pane.innerHTML = S.chats.map((c) => `
    <div class="chat-item${c.id === myId ? ' mine' : ''}${c.watch ? ' watch' : ''}">
      <span class="cn" style="color:${c.color}">${c.watch ? '👀 ' : ''}${c.emoji} ${esc(c.name)}</span>${esc(c.text)}
    </div>`).join('');
  if (atBottom) pane.scrollTop = pane.scrollHeight;
}

function switchTab(name) {
  activeTab = name;
  $$('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  $('#logPane').classList.toggle('hidden', name !== 'log');
  $('#chatPane').classList.toggle('hidden', name !== 'chat');
  if (name === 'chat') {
    chatUnread = 0;
    $('#chatDot').classList.add('hidden');
    updateFeedDot();
    renderChat();
  }
}
$$('.tab').forEach((t) => { t.onclick = () => switchTab(t.dataset.tab); });

/* ---- 战报 / 聊天抽屉（窄屏用，把这块挪出布局流给棋盘腾地方） ---- */
const isNarrow = () => window.matchMedia('(max-width: 1024px)').matches;
const feedOpen = () => $('#sidePanel').classList.contains('open');

function updateFeedDot() {
  $('#feedDot').classList.toggle('hidden', chatUnread === 0);
}
function openFeed() {
  $('#sidePanel').classList.add('open');
  $('#drawerMask').classList.remove('hidden');
  requestAnimationFrame(() => { renderLog(); if (activeTab === 'chat') renderChat(); });
}
function closeFeed() {
  $('#sidePanel').classList.remove('open');
  $('#drawerMask').classList.add('hidden');
}
$('#btnFeed').onclick = () => {
  if (!isNarrow()) return;          // 宽屏侧栏本来就常驻，不需要抽屉
  if (feedOpen()) return closeFeed();
  if (chatUnread > 0) switchTab('chat');
  openFeed();
  beep(640, 0.05, 'sine', 0.03);
};
$('#btnCloseFeed').onclick = closeFeed;
$('#drawerMask').onclick = closeFeed;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && feedOpen()) closeFeed(); });

$('#chatForm').onsubmit = (e) => {
  e.preventDefault();
  const v = $('#chatInput').value.trim();
  if (!v) return;
  socket.emit('chat', v);
  $('#chatInput').value = '';
};

/* =========================================================
   骰子
   ========================================================= */
const PIP_MAP = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

function initDice() {
  ['#die1', '#die2'].forEach((s) => {
    const d = $(s);
    d.innerHTML = Array.from({ length: 9 }, () => '<i></i>').join('');
    d.classList.add('empty');
  });
}

function setDie(sel, val) {
  const d = $(sel);
  d.classList.remove('empty', 'rolling');
  const pips = PIP_MAP[val] || [];
  [...d.children].forEach((c, i) => c.classList.toggle('on', pips.includes(i)));
}

async function rollDiceAnim(values) {
  sfx.dice();
  ['#die1', '#die2'].forEach((s) => {
    const d = $(s);
    d.classList.remove('empty');
    d.classList.add('rolling');
    const i = Math.floor(Math.random() * 6) + 1;
    const pips = PIP_MAP[i];
    [...d.children].forEach((c, k) => c.classList.toggle('on', pips.includes(k)));
  });
  await sleep(520);
  setDie('#die1', values[0]);
  setDie('#die2', values[1]);
  const d1 = $('#die1'), d2 = $('#die2');
  d1.classList.remove('rolling'); d2.classList.remove('rolling');
}

/* =========================================================
   飘字 / 卡牌 / 弹窗
   ========================================================= */
function floatMoney(playerId, amount) {
  /* ⚠ 3D 视图下 #board 是 display:none，2D 棋子的 getBoundingClientRect() 全是 0 ——
     旧代码直接把飘字定到 (0,0)，实测 +¥800 落在屏幕左上角 (-22,10)。
     所以先问渲染层要棋子的真实屏幕坐标（相机投影），拿不到再退回 2D 的 DOM 位置。 */
  let x = 0, y = 0, ok = false;
  if (board3dOn && V3 && V3.B3D && V3.B3D.tokenScreen) {
    const s = V3.B3D.tokenScreen(playerId);
    if (s && s.visible) { x = s.x; y = s.y; ok = true; }
  }
  if (!ok) {
    const e = tokenEls[playerId];
    if (!e) return;
    const r = e.getBoundingClientRect();
    if (!r.width && !r.height) return;   // 棋子被藏起来了（出局 / 未渲染）→ 宁可不飘，也别堆在左上角
    x = r.left + r.width / 2; y = r.top;
  }
  const f = el('div', 'float-money ' + (amount >= 0 ? 'plus' : 'minus'), '');
  f.textContent = (amount >= 0 ? '+' : '−') + '¥' + Math.abs(amount).toLocaleString('zh-CN');
  f.style.left = x + 'px';
  f.style.top = y + 'px';
  $('#fxLayer').appendChild(f);
  setTimeout(() => f.remove(), 1600);
}

async function showCardPopup(deck, text) {
  const isChance = deck === 'chance';
  const pop = el('div', 'card-popup');
  pop.innerHTML = `
    <div class="cp-deck">${isChance ? 'CHANCE' : 'COMMUNITY CHEST'}</div>
    <div class="cp-icon">${isChance ? '🎴' : '📦'}</div>
    <div class="cp-title">${isChance ? '机会' : '命运'}</div>
    <div class="cp-text">${esc(text)}</div>
  `;
  document.body.appendChild(pop);
  beep(isChance ? 760 : 620, 0.16, 'sine', 0.045);
  await sleep(1400);
  pop.classList.add('out');
  setTimeout(() => pop.remove(), 360);
}

/* 当前弹窗的「重绘函数」：收到新 state 后自动重画内容。
   抵押 / 拆房这类操作往往要连着点好几下，靠关掉重开会很难用。 */
let liveModal = null;

function openModal(html, opts = {}) {
  const card = $('#modalCard');
  card.className = 'modal-card' + (opts.wide ? ' wide' : '') + (opts.cls ? ' ' + opts.cls : '');
  card.innerHTML = html;
  $('#modal').classList.remove('hidden');
  // locked：点遮罩不关闭（坐在 21 点牌桌上的人是必办待办，别让点空白溜走把回合卡住）
  $('#modal').onclick = opts.locked ? null : (e) => {
    if (e.target.id !== 'modal') return;
    if (opts.onClose) opts.onClose();
    closeModal();
  };
  liveModal = null;                       // 普通弹窗不跟随刷新（由 openModalLive 再挂上）
  bankOpen = false;                       // 有别的弹窗顶上来 → 银行面板算关掉了
  return card;
}
function closeModal() { $('#modal').classList.add('hidden'); liveModal = null; bankOpen = false; stopGiftTicker(); stopFireworks(); stopPickTicker(); stopJoinTicker(); stopAucTicker(); stopTradeTurnTicker(); tradeWinOpen = false; }

/** 打开一个会跟着 state 自动重绘的弹窗 */
function openModalLive(render, opts = {}) {
  openModal(render(), opts);
  liveModal = { render };
  // ⚠️ 首次打开也要挂倒计时：以前只有 refreshLiveModal 里挂，导致「关掉市场再点开」
  //    时没有 state 刷新 → ticker 不启动 → 倒计时停在「—」。元素不在时 ticker 会自己停。
  startAucTicker();
}
function refreshLiveModal() {
  if (!liveModal) return false;
  if ($('#modal').classList.contains('hidden')) { liveModal = null; return false; }
  const active = document.activeElement;
  if (active && active.id === 'bjAmount') { if (gambleOpen) startBjTicker(); return false; }  // 正在输注额，别把数字吞掉
  if (active && active.id === 'pkRaiseInput') return false;   // 正在输入德州加注额，别把数字吞掉
  if (active && String(active.id || '').indexOf('gm') === 0) return false;                     // 🎛 GM 台正在填东西，别打断
  $('#modalCard').innerHTML = liveModal.render();
  if (gambleOpen) startBjTicker();   // 重绘换掉了计时条元素，要重新挂上
  if (casinoKind === 'poker') startPokerTicker();
  startAucTicker();                  // 🔨 拍卖倒计时同理（元素不在就自己停）
  return true;
}

/* =========================================================
   🏦 银行（常驻按钮）：贷款 / 还款
   规则全部由服务端算（金额、上限、到期日都以 S.players[].loan 为准），
   前端只负责把「借多少 → 到期要还多少」提前摆给玩家看。
   ========================================================= */

const BANK_FALLBACK = {
  min: 100, rate: 1.15, terms: 5, limitRatio: 0.5,
  shark: { min: 100, max: 1000, rate: 1.4, terms: 2 },
};

const bankCfg = () => (S && S.bank) || BANK_FALLBACK;
/** 🦈 高利贷那一档的配置（服务端下发，缺了就用兜底） */
const sharkCfg = () => bankCfg().shark || BANK_FALLBACK.shark;
const bankMe = () => (S ? S.players.find((p) => p.id === myId) : null);
/** 计息 n 次后的欠款 —— 与引擎同一套算法（向上取整），别用整数除法省事 */
const bankAfter = (amount, n) => Math.ceil(amount * Math.pow(bankCfg().rate, n));
const bankPct = () => Math.round((bankCfg().rate - 1) * 100);
const sharkPct = () => Math.round((sharkCfg().rate - 1) * 100);
/** 🦈 高利贷应还额：一次性费率，**不按回合复利**（与 engine.borrowShark 对齐） */
const sharkDue = (principal) => Math.ceil(principal * sharkCfg().rate);

/** 顶栏银行角标：自己有欠款就亮一个点 */
function renderBankDot() {
  const me = bankMe();
  const loan = me ? (me.loan || me.shark || null) : null;   // 🦈 两档任一有欠款都亮灯
  const dot = $('#bankDot');
  if (dot) dot.classList.toggle('hidden', !loan);
  const btn = $('#btnBank');
  if (btn) {
    btn.title = loan
      ? `${me.shark && !me.loan ? '🦈 高利贷' : '🏦 银行'} · 欠款 ${fmt(loan.amount)}`
      : '银行';
  }
}

/** tab 可指定打开哪一档；不传就自动停在「有欠款的那一档」，都没有则停在银行 */
function openBank(tab) {
  if (!S) return;
  const me = bankMe();
  bankTab = tab || (me && me.shark && !me.loan ? 'shark' : 'bank');
  bankDraft = null;
  sharkDraft = null;
  openModal(bankHtml());
  bankOpen = true;          // 必须在 openModal 之后（openModal 会把标记清掉）
}

/** 服务端推送新状态时刷新面板；用户正在输入就先别动，免得把数字吞掉 */
function refreshBankIfOpen() {
  if (!bankOpen) return;
  const card = $('#modalCard');
  if (!card || $('#modal').classList.contains('hidden')) { bankOpen = false; return; }
  const active = document.activeElement;
  if (active && (active.id === 'bankAmount' || active.id === 'sharkAmount')) return;
  card.innerHTML = bankHtml();
}

/** 「借 X 会变成什么」的预览，输入时实时更新 */
function bankPreviewHtml(v) {
  const B = bankCfg();
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < B.min) {
    return `<span class="muted">单笔最低 ${fmt(B.min)}</span>`;
  }
  const mult = Math.pow(B.rate, B.terms);
  return `到期需还 <b class="bad">${fmt(Math.ceil(n * mult))}</b>` +
    `（第 1 回合末 ${fmt(bankAfter(n, 1))} · ${mult.toFixed(2)} 倍）`;
}

/** 🦈 高利贷的预览：40% 是「一次性」的，所以只报「到手多少 / 到期还多少」 */
function sharkPreviewHtml(v) {
  const SH = sharkCfg();
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < SH.min) {
    return `<span class="muted">单笔最低 ${fmt(SH.min)}</span>`;
  }
  const due = sharkDue(n);
  return `到手 <b>${fmt(n)}</b>，${SH.terms} 个回合内需还 <b class="bad">${fmt(due)}</b>` +
    `（利息 ${fmt(due - n)} · 一次性 ${sharkPct()}%，提前还也不减）`;
}

window.setBankDraft = (v) => {
  bankDraft = v;
  const out = document.getElementById('bankPreview');
  if (out) out.innerHTML = bankPreviewHtml(v);
};

/** 快捷档位：同时改草稿和输入框，预览跟着刷新 */
window.pickBankAmount = (v) => {
  const inp = document.getElementById('bankAmount');
  if (inp) inp.value = v;
  window.setBankDraft(v);
};

window.setSharkDraft = (v) => {
  sharkDraft = v;
  const out = document.getElementById('sharkPreview');
  if (out) out.innerHTML = sharkPreviewHtml(v);
};

window.pickSharkAmount = (v) => {
  const inp = document.getElementById('sharkAmount');
  if (inp) inp.value = v;
  window.setSharkDraft(v);
};

/** 切换 🏦 银行贷款 / 🦈 高利贷（只重绘卡内容，模态框不关） */
window.pickBankTab = (t) => {
  bankTab = t === 'shark' ? 'shark' : 'bank';
  const card = $('#modalCard');
  if (card) card.innerHTML = bankHtml();
};

function bankBorrow() {
  const raw = bankDraft != null && bankDraft !== ''
    ? bankDraft
    : (($('#bankAmount') || {}).value);
  const v = Math.floor(Number(raw));
  if (!Number.isFinite(v) || v <= 0) return toast('先填一个借款金额', 'bad');
  if (sfx && sfx.buy) sfx.buy();
  socket.emit('bank:loan', v);
}

function bankRepay() {
  bankDraft = null;
  if (sfx && sfx.coin) sfx.coin();
  socket.emit('bank:repay');
}

function sharkBorrow() {
  const raw = sharkDraft != null && sharkDraft !== ''
    ? sharkDraft
    : (($('#sharkAmount') || {}).value);
  const v = Math.floor(Number(raw));
  if (!Number.isFinite(v) || v <= 0) return toast('先填一个借款金额', 'bad');
  if (sfx && sfx.buy) sfx.buy();
  socket.emit('bank:shark', v);
}

function sharkRepay() {
  sharkDraft = null;
  if (sfx && sfx.coin) sfx.coin();
  socket.emit('shark:repay');
}
window.bankBorrow = bankBorrow;
window.bankRepay = bankRepay;
window.sharkBorrow = sharkBorrow;
window.sharkRepay = sharkRepay;

function bankHtml() {
  if (!S) return '';
  const B = bankCfg();
  const me = bankMe();
  if (!me) return '<p class="mc-sub">数据已变化，请重新打开</p>';

  const tabs = `
    <div class="ab-chips" style="margin:12px 0 0">
      <button type="button" class="ab-chip${bankTab === 'bank' ? ' on' : ''}" onclick="pickBankTab('bank')">🏦 银行贷款</button>
      <button type="button" class="ab-chip${bankTab === 'shark' ? ' on' : ''}" onclick="pickBankTab('shark')">🦈 高利贷</button>
    </div>`;
  const head = `
    <h3 class="mc-title" style="margin:0 0 5px">${bankTab === 'shark' ? '🦈 高利贷' : '🏦 银行'}</h3>
    <p class="mc-sub" style="margin:0">🎯 <b>同时只能欠一笔</b> —— 把手上那笔还清，才能再借（银行 / 高利贷都一样）。</p>
    ${tabs}`;

  if (me.bankrupt) {
    return `${head}
      <p class="mc-sub" style="margin-top:12px">你已经出局了，银行不再受理。</p>
      <div class="mc-actions"><button class="btn btn-primary" onclick="closeModal()">知道了</button></div>`;
  }

  // 🦈 高利贷那一档：整套换成另一个面板（两条产品线只共用这个 modal 外壳）
  if (bankTab === 'shark') return `${head}${sharkHtml(me)}`;

  /* ---- 有欠款：只显示账单 + 还款 ---- */
  const loan = me.loan;
  if (loan) {
    const left = Math.max(0, B.terms - loan.terms);
    const due = bankAfter(loan.amount, left);
    const lack = Math.max(0, loan.amount - me.money);
    const urgent = left <= 1;
    return `${head}
      <div class="mc-rows" style="margin:14px 0 12px">
        <div class="mc-row"><span>本金</span><b>${fmt(loan.principal)}</b></div>
        <div class="mc-row mc-row-debt"><span>当前欠款</span><b class="bad">${fmt(loan.amount)}</b></div>
        <div class="mc-row"><span>已计息</span><b>${loan.terms}/${B.terms} 次</b></div>
        <div class="mc-row"><span>再来一个回合末</span><b class="bad">${fmt(bankAfter(loan.amount, 1))}</b></div>
        <div class="mc-row${urgent ? ' mc-row-debt' : ''}">
          <span>到期需还 · 还剩 ${left} 回合</span><b class="bad">${fmt(due)}</b>
        </div>
        <div class="mc-row"><span>你手上的现金</span><b>${fmt(me.money)}</b></div>
      </div>
      <p class="mc-sub">${urgent
        ? '⏰ 下一次回合结束就是强制结清日：届时现金不够，会弹<b>筹钱面板</b>交给你自己抵押 / 拆房 / 挂牌；<b>实在凑不齐才破产</b>（名下地产收归银行、不会转给对手）。'
        : `提前还清没有罚息，随时都能还 —— 每多撑一个回合就多 ${bankPct()}%，越早还越便宜。`}</p>
      <div class="mc-actions">
        <button class="btn btn-good" onclick="bankRepay()"${lack > 0 ? ' disabled' : ''}>
          ${lack > 0 ? `还清 · 还差 ${fmt(lack)}` : `✅ 还清 ${fmt(loan.amount)}`}
        </button>
        <button class="btn btn-ghost" onclick="closeModal()">稍后再说</button>
      </div>`;
  }

  /* ---- 欠着高利贷：两档互斥，先还了再来 ---- */
  if (me.shark) {
    return `${head}
      <div class="mc-rows" style="margin:14px 0 12px">
        <div class="mc-row"><span>你的总资产</span><b>${fmt(me.netWorth)}</b></div>
        <div class="mc-row mc-row-debt"><span>🦈 未结清高利贷</span><b class="bad">${fmt(me.shark.amount)}</b></div>
      </div>
      <p class="mc-sub">你已经欠着高利贷了 —— <b>两档只能欠一笔</b>。先把它还掉，才能再到银行借。</p>
      <div class="mc-actions">
        <button class="btn btn-blue" onclick="pickBankTab('shark')">🦈 去看高利贷</button>
        <button class="btn btn-ghost" onclick="closeModal()">知道了</button>
      </div>`;
  }

  /* ---- 无欠款：借款表单 ---- */
  const limit = me.loanLimit || 0;
  const canBorrow = limit >= B.min;
  const draft = bankDraft != null && bankDraft !== '' && Number.isFinite(Math.floor(Number(bankDraft)))
    ? Math.max(B.min, Math.min(limit, Math.floor(Number(bankDraft))))
    : limit;

  const quick = [];
  const addQuick = (label, val) => {
    const v = Math.floor(val);
    if (v >= B.min && v <= limit && !quick.some((q) => q.v === v)) quick.push({ label, v });
  };
  addQuick(`借满 ${fmt(limit)}`, limit);
  addQuick(`一半 ${fmt(limit / 2)}`, limit / 2);
  addQuick(`最低 ${fmt(B.min)}`, B.min);

  return `${head}
    <div class="mc-rows" style="margin:14px 0 12px">
      <div class="mc-row"><span>你的总资产</span><b>${fmt(me.netWorth)}</b></div>
      <div class="mc-row"><span>可借区间</span><b>${canBorrow ? `${fmt(B.min)} ~ ${fmt(limit)}` : '——'}</b></div>
      <div class="mc-row"><span>上限算法</span><b>总资产 × ${Math.round(B.limitRatio * 100)}%</b></div>
      <div class="mc-row"><span>利息</span><b class="bad">每回合末 +${bankPct()}%（复利）</b></div>
    </div>
    ${canBorrow ? `
      <div class="field" style="margin-bottom:10px">
        <label>借多少？</label>
        <input id="bankAmount" type="number" min="${B.min}" max="${limit}" step="50"
               value="${draft}" oninput="setBankDraft(this.value)" />
      </div>
      <div class="ab-chips" style="margin-bottom:10px">
        ${quick.map((q) => `<button type="button" class="ab-chip" onclick="pickBankAmount(${q.v})">${q.label}</button>`).join('')}
      </div>
      <p class="mc-sub" id="bankPreview">${bankPreviewHtml(draft)}</p>
      <p class="mc-sub">⚠️ 到期时现金不够，会弹<b>筹钱面板</b>让你自己筹（抵押 / 拆房 / 挂牌）；实在凑不齐才破产。</p>
      <div class="mc-actions">
        <button class="btn btn-blue" onclick="bankBorrow()">🏦 借入</button>
        <button class="btn btn-ghost" onclick="closeModal()">先不借</button>
      </div>
    ` : `
      <p class="mc-sub">总资产还太少（可借上限要至少 ${fmt(B.min)}），银行暂时借不到。</p>
      <p class="mc-sub">💡 但<b>高利贷不看总资产</b> —— 切到「🦈 高利贷」还能借到 ${fmt(sharkCfg().max)}。</p>
      <div class="mc-actions">
        <button class="btn btn-blue" onclick="pickBankTab('shark')">🦈 看看高利贷</button>
        <button class="btn btn-ghost" onclick="closeModal()">知道了</button>
      </div>
    `}`;
}

/**
 * 🦈 高利贷面板（银行 modal 的第二档）。
 * 与银行贷款的差别就三条：**无抵押**（额度固定 ¥max，净资产 0 也能借）、
 * **利息一次性**（借出那一刻就按 40% 落定，提前还不减）、**2 个回合强制结清**。
 */
function sharkHtml(me) {
  const SH = sharkCfg();
  const s = me.shark;

  /* ---- 有欠款：账单 + 还款 ---- */
  if (s) {
    const left = Math.max(0, SH.terms - s.terms);
    const lack = Math.max(0, s.amount - me.money);
    const urgent = left <= 1;
    return `
      <div class="mc-rows" style="margin:14px 0 12px">
        <div class="mc-row"><span>本金</span><b>${fmt(s.principal)}</b></div>
        <div class="mc-row"><span>一次性利息</span><b class="bad">+${fmt(s.amount - s.principal)}（${sharkPct()}%）</b></div>
        <div class="mc-row mc-row-debt"><span>当前欠款</span><b class="bad">${fmt(s.amount)}</b></div>
        <div class="mc-row"><span>已过回合</span><b>${s.terms}/${SH.terms}</b></div>
        <div class="mc-row${urgent ? ' mc-row-debt' : ''}">
          <span>强制结清 · 还剩 ${left} 个回合</span><b class="bad">${fmt(s.amount)}</b>
        </div>
        <div class="mc-row"><span>你手上的现金</span><b>${fmt(me.money)}</b></div>
      </div>
      <p class="mc-sub">${urgent
        ? '⏰ 下一次回合结束就是强制结清日：届时现金不够，会弹<b>筹钱面板</b>交给你自己抵押 / 拆房 / 挂牌；<b>实在凑不齐才破产</b>。'
        : `这 ${sharkPct()}% 是<b>借出时就固定</b>的，提前还也<b>不减</b> —— 早还只是早点了结。欠着它期间，银行那档也借不了。`}</p>
      <div class="mc-actions">
        <button class="btn btn-good" onclick="sharkRepay()"${lack > 0 ? ' disabled' : ''}>
          ${lack > 0 ? `还清 · 还差 ${fmt(lack)}` : `✅ 还清 ${fmt(s.amount)}`}
        </button>
        <button class="btn btn-ghost" onclick="closeModal()">稍后再说</button>
      </div>`;
  }

  /* ---- 欠着银行贷款：两档互斥 ---- */
  if (me.loan) {
    return `
      <div class="mc-rows" style="margin:14px 0 12px">
        <div class="mc-row"><span>你的总资产</span><b>${fmt(me.netWorth)}</b></div>
        <div class="mc-row mc-row-debt"><span>🏦 未结清银行贷款</span><b class="bad">${fmt(me.loan.amount)}</b></div>
      </div>
      <p class="mc-sub">你已经欠着银行贷款了 —— <b>两档只能欠一笔</b>。先把它还掉，才能借高利贷。</p>
      <div class="mc-actions">
        <button class="btn btn-blue" onclick="pickBankTab('bank')">🏦 去看银行贷款</button>
        <button class="btn btn-ghost" onclick="closeModal()">知道了</button>
      </div>`;
  }

  /* ---- 无欠款：借款表单 ---- */
  const limit = me.sharkLimit || 0;
  const canBorrow = limit >= SH.min;
  const draft = sharkDraft != null && sharkDraft !== '' && Number.isFinite(Math.floor(Number(sharkDraft)))
    ? Math.max(SH.min, Math.min(limit, Math.floor(Number(sharkDraft))))
    : limit;

  const quick = [];
  const addQuick = (label, val) => {
    const v = Math.floor(val);
    if (v >= SH.min && v <= limit && !quick.some((q) => q.v === v)) quick.push({ label, v });
  };
  addQuick(`借满 ${fmt(limit)}`, limit);
  addQuick(`一半 ${fmt(limit / 2)}`, limit / 2);
  addQuick(`最低 ${fmt(SH.min)}`, SH.min);

  return `
    <div class="mc-rows" style="margin:14px 0 12px">
      <div class="mc-row"><span>你的总资产</span><b>${fmt(me.netWorth)}</b></div>
      <div class="mc-row"><span>抵押要求</span><b class="up">无 · 没钱也能借</b></div>
      <div class="mc-row"><span>可借区间</span><b>${canBorrow ? `${fmt(SH.min)} ~ ${fmt(limit)}` : '——'}</b></div>
      <div class="mc-row"><span>代价</span><b class="bad">当场 +${sharkPct()}% · ${SH.terms} 个回合内必须还清</b></div>
    </div>
    ${canBorrow ? `
      <div class="field" style="margin-bottom:10px">
        <label>借多少？</label>
        <input id="sharkAmount" type="number" min="${SH.min}" max="${limit}" step="50"
               value="${draft}" oninput="setSharkDraft(this.value)" />
      </div>
      <div class="ab-chips" style="margin-bottom:10px">
        ${quick.map((q) => `<button type="button" class="ab-chip" onclick="pickSharkAmount(${q.v})">${q.label}</button>`).join('')}
      </div>
      <p class="mc-sub" id="sharkPreview">${sharkPreviewHtml(draft)}</p>
      <p class="mc-sub">⚠️ 利息<b>借出时就落定</b>，提前还也不减；${SH.terms} 个回合后到期，届时现金不够会弹<b>筹钱面板</b>让你自己筹，实在凑不齐就<b>破产</b>。</p>
      <div class="mc-actions">
        <button class="btn btn-blue" onclick="sharkBorrow()">🦈 借入</button>
        <button class="btn btn-ghost" onclick="closeModal()">先不借</button>
      </div>
    ` : `
      <p class="mc-sub">你现在借不了，先把手上的欠款还清。</p>
      <div class="mc-actions"><button class="btn btn-primary" onclick="closeModal()">知道了</button></div>
    `}`;
}

/* =========================================================
   交易市场（卖家自定义标价的一口价挂牌）
   ========================================================= */

/** 某块地上的挂牌（没有则 null） */
function listingOf(idx) {
  return S && S.listings ? S.listings.find((l) => l.tile === idx) : null;
}

/** 🎫 某个卖家的车票挂牌（没有则 null）—— 每个卖家同时最多一条 */
function ticketListingOf(sellerId) {
  return S && S.ticketListings ? S.ticketListings.find((l) => l.sellerId === sellerId) : null;
}

/** 🏛 某个卖家的地标凭证挂牌（没有则 null）—— 同样每个卖家最多一条 */
function landmarkListingOf(sellerId) {
  return S && S.landmarkListings ? S.landmarkListings.find((l) => l.sellerId === sellerId) : null;
}

/** 🎫 道具标价相对参考价的位置：与地块标签同一套配色 */
function ticketVsBase(price, base, label = '折算价') {
  const d = price - base;
  return {
    d,
    cls: d > 0 ? 'up' : d < 0 ? 'down' : 'same',
    text: d > 0 ? `高于${label} ¥${d}` : d < 0 ? `低于${label} ¥${-d}` : `等于${label}`,
  };
}

/** 标价相对原价的位置，用来决定标签颜色和「人机会不会接」的提示 */
function priceVsBase(price, base) {
  const d = price - base;
  return {
    d,
    cls: d > 0 ? 'up' : d < 0 ? 'down' : 'same',
    text: d > 0 ? `高于原价 ¥${d}` : d < 0 ? `低于原价 ¥${-d}` : '等于原价',
    human: d > 0 ? '标价高于原价，人机不会收购，只能等真人玩家接手。'
      : d === 0 ? '正好与原价持平，人机会按原价收购。'
      : `比原价便宜 ¥${-d}，人机会来抢。`
  };
}

/** 顶栏托管按钮：托管中高亮 + 呼吸点 */
function renderAutoBtn() {
  const btn = $('#btnAuto');
  if (!btn) return;
  const me = S && S.players.find((p) => p.id === myId);
  const on = !!(me && me.auto && !me.bankrupt);
  btn.classList.toggle('on', on);
  btn.title = on ? '托管中 · 点一下接管' : '一键托管：交给 AI 替你打';
  btn.innerHTML = on ? '🤖<span class="auto-ping"></span>' : '🤖';
}

function toggleAuto() {
  const me = S && S.players.find((p) => p.id === myId);
  if (!me || me.bankrupt || me.left) return;
  socket.emit('auto', !me.auto);
}

/**
 * 👀 观战视角：藏掉一切「只有玩家才有意义」的入口（道具 / 银行 / 托管）。
 * 服务端本来就会拒掉这些指令（`withRoom` 的角色守卫），这里纯粹是为了别让人点了个寂寞。
 * ⚠️ 例外：🎛 GM 调试台**观战者也要能用**（用户 2026-10-21 口径），别再加回这个列表。
 */
function syncWatchMode() {
  const w = isWatcher();
  $('#game').classList.toggle('watching', w);
  // 🎛 GM 调试台不藏：观战者也要能用（用户 2026-10-21 口径）。
  //    它本来就只在 ?gm=1 时可见（html.gm-off 会藏掉），跟参不参战无关。
  for (const sel of ['#btnItems', '#btnBank', '#btnAuto']) {
    const b = $(sel);
    if (b) b.classList.toggle('hidden', w);
  }
  const q = $('#btnQuit');
  if (q) q.textContent = w ? '离开观战' : '退出';
}

/** 顶栏市场角标：有人在卖就亮一个点（地皮 + 车票 + 地标凭证一起算） */
function renderMarketDot() {
  const nLand = S && S.listings ? S.listings.length : 0;
  const nTk = S && S.ticketListings ? S.ticketListings.length : 0;
  const nLk = S && S.landmarkListings ? S.landmarkListings.length : 0;
  const n = nLand + nTk + nLk + (S && S.auction ? 1 : 0);   // 🔨 拍卖也算「有东西在卖」
  const dot = $('#marketDot');
  if (dot) dot.classList.toggle('hidden', n === 0);
  const btn = $('#btnMarket');
  if (btn) btn.title = n ? `交易市场 · ${n} 项在售` : '交易市场';
}

function openMarket() {
  if (!S) return;
  openModalLive(() => marketHtml(), { wide: true });
}

function marketHtml() {
  if (!S) return '';
  const list = (S.listings || []).slice().sort((a, b) => a.price - b.price);
  const me = S.players.find((p) => p.id === myId);

  const rows = list.map((l) => {
    const t = BOARD[l.tile];
    const seller = S.players.find((p) => p.id === l.sellerId);
    if (!t || !seller) return '';
    const cell = S.board[l.tile] || { houses: 0 };
    const vs = priceVsBase(l.price, t.price);
    const mine = l.sellerId === myId;
    const rich = !!me && me.money >= l.price;
    const color = t.color || (t.group ? GROUPS[t.group].color : '#64748b');
    const badge = levelBadge(t, cell);
    return `<div class="mk-row">
      <div class="mk-band" style="background:${color}"></div>
      <div class="mk-main">
        <div class="mk-name">${esc(t.name)}${badge}</div>
        <div class="mk-sub">卖家 ${seller.emoji} ${esc(seller.name)}${mine ? '（你）' : ''} · 原价 ${fmt(t.price)}</div>
      </div>
      <div class="mk-price"><b>${fmt(l.price)}</b><span class="mk-tag ${vs.cls}">${vs.text}</span></div>
      <div class="mk-act">${
        mine
          ? `<button class="btn btn-ghost" onclick="mgListCancel(${l.tile})">撤下</button>`
          : `<button class="btn btn-good"${rich ? '' : ' disabled'} onclick="mgListBuy(${l.tile})">买下</button>`
      }</div>
    </div>`;
  }).join('');

  // 🎫 车票挂牌区（与地产分开成列，因为车票是「按张卖」的库存道具）
  const maxTk = S.parkTicketMax || 3;
  const tbase = S.parkTicketCash || 100;
  const tlist = (S.ticketListings || []).slice().sort((a, b) => a.price - b.price);
  const trows = tlist.map((l) => {
    const seller = S.players.find((p) => p.id === l.sellerId);
    if (!seller) return '';
    const mine = l.sellerId === myId;
    const rich = !!me && me.money >= l.price;
    const full = !!me && (me.parkTickets || 0) >= maxTk;
    const vs = ticketVsBase(l.price, l.base || tbase);
    return `<div class="mk-row">
      <div class="mk-band" style="background:#f5c451"></div>
      <div class="mk-main">
        <div class="mk-name">🎫 游乐场车票</div>
        <div class="mk-sub">卖家 ${seller.emoji} ${esc(seller.name)}${mine ? '（你）' : ''} · 折算价 ${fmt(l.base || tbase)}</div>
      </div>
      <div class="mk-price"><b>${fmt(l.price)}</b><span class="mk-tag ${vs.cls}">${vs.text}</span></div>
      <div class="mk-act">${
        mine
          ? '<button class="btn btn-ghost" onclick="mgTicketCancel()">撤下</button>'
          : full
            ? `<button class="btn btn-good" disabled title="你的车票已满 ${maxTk} 张，先别买了">车票已满</button>`
            : `<button class="btn btn-good"${rich ? '' : ' disabled'} onclick="mgTicketBuy('${l.sellerId}')">买下</button>`
      }</div>
    </div>`;
  }).join('');

  // 🏛 地标凭证挂牌区（同样是库存道具，按张卖）
  const lbase = S.landmarkCash || 800;
  const llist = (S.landmarkListings || []).slice().sort((a, b) => a.price - b.price);
  const lrows = llist.map((l) => {
    const seller = S.players.find((p) => p.id === l.sellerId);
    if (!seller) return '';
    const mine = l.sellerId === myId;
    const rich = !!me && me.money >= l.price;
    const vs = ticketVsBase(l.price, l.base || lbase, '参考价');
    return `<div class="mk-row">
      <div class="mk-band" style="background:#a78bfa"></div>
      <div class="mk-main">
        <div class="mk-name">🏛 地标凭证</div>
        <div class="mk-sub">卖家 ${seller.emoji} ${esc(seller.name)}${mine ? '（你）' : ''} · 参考价 ${fmt(l.base || lbase)}</div>
      </div>
      <div class="mk-price"><b>${fmt(l.price)}</b><span class="mk-tag ${vs.cls}">${vs.text}</span></div>
      <div class="mk-act">${
        mine
          ? '<button class="btn btn-ghost" onclick="mgLandmarkCancel()">撤下</button>'
          : `<button class="btn btn-good"${rich ? '' : ' disabled'} onclick="mgLandmarkBuy('${l.sellerId}')">买下</button>`
      }</div>
    </div>`;
  }).join('');

  return `
    <h3 class="mc-title">🏷 交易市场</h3>
    <p class="mc-sub">所有人正在出售的资产 · 一口价点「买下」立刻成交，拍卖限时竞价</p>
    ${isWatcher() ? '<p class="mc-sub mk-watch">👀 观战中只能看 —— 买卖都要有座位。</p>' : ''}
    ${auctionHtml()}
    ${list.length ? `<div class="mk-list">${rows}</div>` : '<p class="mc-sub mk-empty">现在还没有任何人在出售地产</p>'}
    <div class="mk-sec">🎫 车票</div>
    ${tlist.length ? `<div class="mk-list">${trows}</div>` : '<p class="mc-sub mk-empty">现在还没有人在出售车票</p>'}
    <div class="mk-sec">🏛 地标凭证</div>
    ${llist.length ? `<div class="mk-list">${lrows}</div>` : '<p class="mc-sub mk-empty">现在还没有人在出售地标凭证</p>'}
    <p class="am-note" style="margin-top:12px">
      · 卖家自己定价，谁先点「买下」谁得，<b>不用等自己回合</b>。<br>
      · 地产：<b>人机只按不高于原价收购</b>；只有无建筑、无抵押的地能挂牌。<br>
      · 车票 / 地标凭证：<b>人机不收购</b>，只在真人之间转手；车票满 ${maxTk} 张时买不了，凭证没有上限。<br>
      · 🔨 拍卖全场同时只开一场，出价不限回合；<b>人机只拍地皮、且不会超过原价</b>。
    </p>
    <p class="mc-sub">想卖：点开<b>自己</b>的地 / <b>🎒 道具栏</b> →「💰 出售」→ 选 🏷 一口价 或 🔨 拍卖。</p>
    <div class="mc-actions" style="margin-top:16px">
      <button class="btn btn-primary" onclick="closeModal()">关闭</button>
    </div>
  `;
}

/**
 * 挂单设价。这里刻意用普通弹窗而不是跟随刷新的弹窗：
 * 别人一行动就会触发 state 重绘，输入框会被 innerHTML 冲掉。
 */
function openListingForm(playerId, idx) {
  const t = BOARD[idx];
  const cell = S.board[idx];
  if (!t || !cell) return;
  const listing = listingOf(idx);
  const start = listing ? listing.price : t.price;
  openModal(`
    <h3 class="mc-title">🏷 ${listing ? '修改标价' : '挂牌出售'}</h3>
    <p class="mc-sub">${esc(t.name)} · 地皮原价 ${fmt(t.price)}</p>
    <div class="lp-box">
      <label class="lp-label">你打算卖多少钱？</label>
      <div class="lp-input-row">
        <span class="lp-yen">¥</span>
        <input id="lpPrice" type="number" inputmode="numeric" min="1" max="99999" value="${start}" data-base="${t.price}" />
      </div>
      <div class="lp-quick">
        <button type="button" class="mini-btn" onclick="lpSet(${t.price})">原价 ${fmt(t.price)}</button>
        <button type="button" class="mini-btn" onclick="lpSet(${Math.round(t.price * 0.8)})">8 折</button>
        <button type="button" class="mini-btn" onclick="lpSet(${Math.round(t.price * 0.5)})">半价</button>
        <button type="button" class="mini-btn" onclick="lpSet(${Math.round(t.price * 1.5)})">加价 50%</button>
      </div>
      <p class="am-note lp-note" id="lpNote"></p>
    </div>
    <div class="mc-actions" style="margin-top:16px">
      <button class="btn btn-primary" onclick="lpConfirm(${idx})">${listing ? '更新标价' : '确认挂牌'}</button>
      <button class="btn btn-ghost" onclick="closeModal()">取消</button>
    </div>
  `);
  lpNote();
  const input = $('#lpPrice');
  if (input) {
    input.oninput = () => lpNote();
    input.focus();
    input.select && input.select();
  }
}

/** 输入过程中的实时提示：这个价人机会不会接 */
function lpNote() {
  const input = $('#lpPrice');
  const note = $('#lpNote');
  if (!input || !note) return;
  const base = Number(input.dataset.base) || 0;
  const v = Math.round(Number(input.value));
  if (!Number.isFinite(v) || v <= 0) {
    note.textContent = '标价要大于 0';
    note.className = 'am-note lp-note bad';
    return;
  }
  if (v > 99999) {
    note.textContent = '标价最高 ¥99999';
    note.className = 'am-note lp-note bad';
    return;
  }
  const vs = priceVsBase(v, base);
  note.textContent = vs.human;
  note.className = 'am-note lp-note ' + (vs.d > 0 ? 'warn' : 'good');
}

function lpSet(v) {
  const input = $('#lpPrice');
  if (!input) return;
  input.value = v;
  lpNote();
}

function lpConfirm(idx) {
  const input = $('#lpPrice');
  if (!input) return;
  const v = Math.round(Number(input.value));
  if (!Number.isFinite(v) || v <= 0) return toast('标价要大于 0', 'bad');
  if (v > 99999) return toast('标价最高 ¥99999', 'bad');
  socket.emit('listing:create', { idx, price: v });
  closeModal();
}

function mgListBuy(idx) { socket.emit('listing:buy', idx); }
function mgListCancel(idx) { socket.emit('listing:cancel', idx); }

/* =========================================================
   🔨 拍卖场：限时竞价、价高者得（与 🏷 一口价挂牌并列第二条出手通道）
   服务端下发绝对 deadline，前端只负责画剩余时间 —— 与回合 / 牌桌倒计时同一套机制。
   ========================================================= */

/** 当前拍卖（没有则 null） */
function auctionNow() { return S && S.auction ? S.auction : null; }

/** 这件东西是不是正在拍：deed 传 idx，道具传卖家 id */
function auctionOf(kind, key) {
  const a = auctionNow();
  if (!a || a.kind !== kind) return null;
  return (kind === 'deed' ? a.tile === key : a.sellerId === key) ? a : null;
}

/** 下一次出价的最低金额：没人出价 = 起拍价，有人出价 = 当前价 + 一档 */
function auctionFloor(a) { return a ? (a.leaderId ? a.price + (a.step || 10) : a.start) : 0; }

/** 拍卖品名字（已转义） */
function auctionName(a) {
  if (!a) return '';
  if (a.kind === 'deed') return BOARD[a.tile] ? esc(BOARD[a.tile].name) : '';
  return a.kind === 'ticket' ? '游乐场车票 🎫' : '地标凭证 🏛';
}

/** 拍卖品色带颜色（与一口价列表同一套配色） */
function auctionColor(a) {
  if (!a) return '#64748b';
  if (a.kind === 'ticket') return '#f5c451';
  if (a.kind === 'landmark') return '#a78bfa';
  const t = BOARD[a.tile];
  if (!t) return '#64748b';
  return t.color || (t.group && GROUPS[t.group] ? GROUPS[t.group].color : '#64748b');
}

/** 🔨 拍卖场区块（交易市场顶部置顶 —— 有时效性，不能淹没在一口价列表里） */
function auctionHtml() {
  const a = auctionNow();
  if (!a) {
    return `<div class="mk-sec">🔨 拍卖场</div>
      <p class="mc-sub mk-empty">现在没有正在进行的拍卖 —— 点开自己的地或 🎒 道具栏 →「💰 出售」→ 选「🔨 拍卖」</p>`;
  }
  const me = S.players.find((p) => p.id === myId);
  const seller = S.players.find((p) => p.id === a.sellerId);
  const leader = a.leaderId ? S.players.find((p) => p.id === a.leaderId) : null;
  const mine = a.sellerId === myId;
  const floor = auctionFloor(a);
  const canBid = !!me && !me.bankrupt && S.phase === 'playing' && !mine && a.leaderId !== myId && me.money >= floor;
  const why = !me ? '' : mine ? '这是你开的拍'
    : a.leaderId === myId ? '你已是最高出价者'
    : me.money < floor ? `现金不足，还差 ${fmt(floor - me.money)}`
    : '';
  const base = a.kind === 'deed' ? (BOARD[a.tile] ? BOARD[a.tile].price : 0) : (a.base || 0);
  const vs = a.kind === 'deed'
    ? priceVsBase(a.price, base)
    : ticketVsBase(a.price, base, a.kind === 'ticket' ? '折算价' : '参考价');
  const badge = a.kind === 'deed' ? levelBadge(BOARD[a.tile], S.board[a.tile] || { houses: 0 }) : '';
  const full = a.kind === 'ticket' && !!me && (me.parkTickets || 0) >= (S.parkTicketMax || 3);
  return `<div class="mk-sec">🔨 拍卖场 · 进行中</div>
    <div class="auc-box">
      <div class="mk-row">
        <div class="mk-band" style="background:${auctionColor(a)}"></div>
        <div class="mk-main">
          <div class="mk-name">${auctionName(a)}${badge}</div>
          <div class="mk-sub">卖家 ${seller ? seller.emoji + ' ' + esc(seller.name) : '—'}${mine ? '（你）' : ''} · 起拍 ${fmt(a.start)}${base ? ` · ${a.kind === 'deed' ? '原价' : '参考价'} ${fmt(base)}` : ''}</div>
        </div>
        <div class="mk-price"><b>${fmt(a.price)}</b><span class="mk-tag ${vs.cls}">${vs.text}</span></div>
      </div>
      <div class="auc-now">
        <span class="auc-lab">${a.leaderId ? '最高出价' : '还没人出价'}</span>
        ${a.leaderId ? `<span class="auc-lead">${leader ? leader.emoji + ' ' + esc(leader.name) : '—'}${a.leaderId === myId ? '（你）' : ''}</span>` : `<span class="auc-lead dim">起拍 ${fmt(a.start)}</span>`}
      </div>
      <div class="auc-timer">
        <div class="auc-bar"><i id="aucFill"></i></div>
        <span class="auc-sec" id="aucTxt">—</span>
      </div>
      ${a.endAt == null
        ? `<span class="am-why">⏳ 等第一口价才起表 · ${Math.round((S.auctionNoBidMs || 60000) / 1000)} 秒内没人出价就自动撤回</span>`
        : `<span class="am-why">每次加价都把倒计时重置回 ${Math.round((S.auctionBidMs || 20000) / 1000)} 秒（最多 ${Math.round((S.auctionHardMs || 180000) / 60000)} 分钟必落槌）</span>`}
      <div class="auc-acts">
        ${mine
          ? `<button class="btn btn-ghost" onclick="mgAuctionCancel()"${a.leaderId ? ' disabled title="已经有人出价，不能撤拍"' : ''}>撤拍</button>`
          : full
            ? `<button class="btn btn-good" disabled title="你的车票已满 ${S.parkTicketMax || 3} 张，拍下也拿不了">车票已满</button>`
            : `<button class="btn btn-good"${canBid ? '' : ' disabled'} onclick="mgAuctionBid()">出价 ${fmt(floor)}</button>
               <button class="btn btn-blue"${canBid ? '' : ' disabled'} onclick="openAuctionBidForm()">自定义</button>`}
      </div>
      ${why ? `<span class="am-why">${why}</span>` : (canBid && !mine ? `<span class="am-why ok">你的现金 ${fmt(me.money)}，出价后剩 ${fmt(me.money - floor)}</span>` : '')}
    </div>`;
}

/* 拍卖倒计时：live 弹窗每次重绘都会换掉 DOM，所以在 refreshLiveModal 里重新挂 */
let aucTicker = null;
function stopAucTicker() { if (aucTicker) { clearInterval(aucTicker); aucTicker = null; } }
function startAucTicker() {
  stopAucTicker();
  const a = auctionNow();
  if (!a) return;
  const tick = () => {
    const cur = auctionNow();                       // 每次重读：落槌后 S.auction 会变 null
    const fill = document.getElementById('aucFill');
    const txt = document.getElementById('aucTxt');
    if (!cur || !fill || !txt) { stopAucTicker(); return; }
    // 还没人出价 → 走的是「自动撤拍」的 deadline；出过价 → 走落槌 deadline + 当前窗口
    const noBid = cur.endAt == null;
    const total = noBid ? (S.auctionNoBidMs || 60000) : (cur.window || S.auctionBidMs || 20000);
    const dl = noBid ? cur.noBidEndAt : cur.endAt;
    const left = Math.min(total, leftMs(dl));       // ⏱ 服务端时钟 + 封顶到当前窗口
    txt.textContent = noBid ? `${Math.ceil(left / 1000)} 秒后撤回` : `${Math.ceil(left / 1000)} 秒`;
    fill.style.width = Math.max(0, Math.min(100, (left / total) * 100)) + '%';
    fill.classList.toggle('low', left <= (noBid ? 15000 : 8000));
    if (left <= 0) stopAucTicker();
  };
  aucTicker = setInterval(tick, 250);
  tick();
}

function mgAuctionBid() {
  const a = auctionNow();
  if (!a) return;
  socket.emit('auction:bid', auctionFloor(a));
}
function mgAuctionCancel() { socket.emit('auction:cancel'); }

/** 自定义出价：普通弹窗（live 弹窗的重绘会把输入框冲掉） */
function openAuctionBidForm() {
  const a = auctionNow();
  if (!a) return;
  const me = S.players.find((p) => p.id === myId);
  const floor = auctionFloor(a);
  openModal(`
    <h3 class="mc-title">🔨 出价</h3>
    <p class="mc-sub">${auctionName(a)} · 当前 ${a.leaderId ? fmt(a.price) : '还没人出价'} · 最低 ${fmt(floor)}</p>
    <div class="lp-box">
      <label class="lp-label">你出多少？</label>
      <div class="lp-input-row">
        <span class="lp-yen">¥</span>
        <input id="aucPrice" type="number" inputmode="numeric" min="${floor}" max="99999" value="${floor}" />
      </div>
      <div class="lp-quick">
        <button type="button" class="mini-btn" onclick="aucSet(${floor})">最低 ${fmt(floor)}</button>
        <button type="button" class="mini-btn" onclick="aucSet(${floor + (a.step || 10)})">加一档 ${fmt(floor + (a.step || 10))}</button>
        <button type="button" class="mini-btn" onclick="aucSet(${floor + (a.step || 10) * 3})">加三档 ${fmt(floor + (a.step || 10) * 3)}</button>
      </div>
      <p class="am-note lp-note" id="aucNote"></p>
    </div>
    <div class="mc-actions" style="margin-top:16px">
      <button class="btn btn-primary" onclick="aucConfirm()">确认出价</button>
      <button class="btn btn-ghost" onclick="closeModal()">取消</button>
    </div>
    ${me ? `<p class="am-note">你的现金 ${fmt(me.money)}${me.money < floor ? ' —— 不够出这一手' : ''}</p>` : ''}
  `);
  aucNote();
  const input = document.getElementById('aucPrice');
  if (input) {
    input.oninput = () => aucNote();
    input.focus();
    input.select && input.select();
  }
}

function aucSet(v) {
  const input = document.getElementById('aucPrice');
  if (input) { input.value = v; aucNote(); }
}

function aucNote() {
  const input = document.getElementById('aucPrice');
  const note = document.getElementById('aucNote');
  if (!input || !note) return;
  const a = auctionNow();
  const floor = a ? auctionFloor(a) : 0;
  const v = Math.round(Number(input.value));
  const me = S ? S.players.find((p) => p.id === myId) : null;
  if (!Number.isFinite(v) || v <= 0) { note.textContent = '出价要大于 0'; note.className = 'am-note lp-note bad'; return; }
  if (v < floor) { note.textContent = `不能低于最低出价 ${fmt(floor)}`; note.className = 'am-note lp-note bad'; return; }
  if (v > 99999) { note.textContent = '出价最高 ¥99999'; note.className = 'am-note lp-note bad'; return; }
  if (me && v > me.money) { note.textContent = `你的现金只有 ${fmt(me.money)}`; note.className = 'am-note lp-note bad'; return; }
  note.textContent = `落槌时才扣钱 —— 出价后还剩 ${fmt((me ? me.money : 0) - v)}`;
  note.className = 'am-note lp-note good';
}

function aucConfirm() {
  const input = document.getElementById('aucPrice');
  if (!input) return;
  const v = Math.round(Number(input.value));
  const a = auctionNow();
  if (!a) return closeModal();
  if (!Number.isFinite(v) || v < auctionFloor(a)) return toast('出价不能低于最低出价', 'bad');
  socket.emit('auction:bid', v);
  closeModal();
  openMarket();                                   // 回到市场，等着看别人有没有顶回来
}

/* =========================================================
   💰 出售：一口价挂牌 / 限时拍卖 —— 同一个弹窗里二选一
   两通道对同一物品互斥，服务端会挡；这里只负责把「卖多少」这件事收在一个输入框里。
   拍卖模式下的价格 = **起拍价**（也就是保留价，没人出价就流拍）。
   ========================================================= */
let sellMode = 'fixed';         // 'fixed' = 一口价挂牌，'auction' = 拍卖

/**
 * @param {string} kind 'deed' | 'ticket' | 'landmark'
 * @param {number|null} idx 只有 deed 用
 * @param {string} back 关闭后回到哪：'items' = 道具栏
 */
function openSellForm(kind, idx, back) {
  if (!S) return;
  const me = S.players.find((p) => p.id === myId);
  if (!me) return;
  const isDeed = kind === 'deed';
  const t = isDeed ? BOARD[idx] : null;
  const cell = isDeed ? S.board[idx] : null;
  if (isDeed && (!t || !cell)) return;

  const listing = isDeed ? listingOf(idx) : kind === 'ticket' ? ticketListingOf(myId) : landmarkListingOf(myId);
  const auc = isDeed ? auctionOf('deed', idx) : auctionOf(kind, myId);
  if (listing || auc) return toast('这件东西已经在出售中了', 'bad');
  if (!canManageAssets(me)) return toast('只能在自己回合出售', 'bad');

  const base = isDeed ? t.price : kind === 'ticket' ? (S.parkTicketCash || 100) : (S.landmarkCash || 800);
  const stock = kind === 'ticket' ? (me.parkTickets || 0) : kind === 'landmark' ? (me.landmarkCards || 0) : 0;
  if (!isDeed && stock <= 0) return toast(kind === 'ticket' ? '你没有可出售的车票' : '你没有可出售的凭证', 'bad');
  if (isDeed && cell.mortgaged) return toast('抵押中的地产要先赎回才能出售', 'bad');
  if (isDeed && canBuildOn(t) && cell.houses > 0) return toast('先把建筑拆完才能出售', 'bad');
  if (auctionNow()) return toast('已经有一场拍卖在进行中，等它落槌', 'bad');

  sellMode = 'fixed';
  const label = isDeed ? esc(t.name) : kind === 'ticket' ? '游乐场车票 🎫' : '地标凭证 🏛';
  openModal(`
    <h3 class="mc-title">💰 出售${isDeed ? '' : '道具'}</h3>
    <p class="mc-sub">${label}${isDeed ? ` · 原价 ${fmt(t.price)}` : ` · 参考价 ${fmt(base)}`}${isDeed ? '' : ` · 你手里 ${stock} 张`}</p>
    <div class="sl-mode">
      <button type="button" class="sl-tab on" id="slFixed" onclick="slSwitch('fixed')">🏷 一口价<span>定价挂出，谁先点谁得</span></button>
      <button type="button" class="sl-tab" id="slAuc" onclick="slSwitch('auction')">🔨 拍卖<span>限时竞价，价高者得</span></button>
    </div>
    <div class="lp-box">
      <label class="lp-label" id="slLabel">你打算卖多少钱？</label>
      <div class="lp-input-row">
        <span class="lp-yen">¥</span>
        <input id="slPrice" type="number" inputmode="numeric" min="1" max="99999" value="${base}" data-base="${base}" />
      </div>
      <div class="lp-quick" id="slQuick"></div>
      <p class="am-note lp-note" id="slNote"></p>
    </div>
    <p class="am-note" id="slTip"></p>
    <div class="mc-actions" style="margin-top:16px">
      <button class="btn btn-primary" id="slOk" onclick="slConfirm('${kind}',${isDeed ? idx : 'null'},${back ? `'${back}'` : 'null'})">确认挂牌</button>
      <button class="btn btn-ghost" onclick="${back === 'items' ? 'openItems()' : 'closeModal()'}">取消</button>
    </div>
  `);
  slRender(base);
  const input = document.getElementById('slPrice');
  if (input) {
    input.oninput = () => slNote();
    input.focus();
    input.select && input.select();
  }
}

/** 模式切换：改文案、改按钮、改快捷价 */
function slSwitch(mode) {
  sellMode = mode;
  const f = document.getElementById('slFixed');
  const a = document.getElementById('slAuc');
  if (f) f.classList.toggle('on', mode === 'fixed');
  if (a) a.classList.toggle('on', mode === 'auction');
  const input = document.getElementById('slPrice');
  const base = Number(input && input.dataset ? input.dataset.base : 0) || 0;
  slRender(base);
}

function slRender(base) {
  const label = document.getElementById('slLabel');
  const ok = document.getElementById('slOk');
  const tip = document.getElementById('slTip');
  if (label) label.textContent = sellMode === 'fixed' ? '你打算卖多少钱？' : '起拍价定多少？（没人出价就流拍）';
  if (ok) ok.textContent = sellMode === 'fixed' ? '确认挂牌' : '开始拍卖';
  if (tip) {
    tip.textContent = sellMode === 'fixed'
      ? '🏷 一口价：挂出去随时可能被买走，人机会按不高于原价收购。'
      : '🔨 拍卖：先挂着等第一口价（60 秒内无人出价自动撤回）；每次出价后 20 秒倒计时，最多 3 分钟必落槌。';
  }
  const quick = document.getElementById('slQuick');
  if (quick) {
    const v = [0.5, 0.8, 1, 1.5].map((k) => Math.max(1, Math.round(base * k)));
    const txt = ['半价', '8 折', '原价', '加价 50%'];
    quick.innerHTML = v.map((x, i) => `<button type="button" class="mini-btn" onclick="slSet(${x})">${txt[i]} ${fmt(x)}</button>`).join('');
  }
  slNote();
}

function slSet(v) {
  const input = document.getElementById('slPrice');
  if (input) { input.value = v; slNote(); }
}

function slNote() {
  const input = document.getElementById('slPrice');
  const note = document.getElementById('slNote');
  if (!input || !note) return;
  const base = Number(input.dataset.base) || 0;
  const v = Math.round(Number(input.value));
  if (!Number.isFinite(v) || v <= 0) { note.textContent = '价格要大于 0'; note.className = 'am-note lp-note bad'; return; }
  if (v > 99999) { note.textContent = '价格最高 ¥99999'; note.className = 'am-note lp-note bad'; return; }
  if (sellMode === 'fixed') {
    const vs = priceVsBase(v, base);
    note.textContent = vs.human;
    note.className = 'am-note lp-note ' + (vs.d > 0 ? 'warn' : 'good');
  } else {
    const d = v - base;
    note.textContent = `起拍 ${fmt(v)}：${d > 0 ? `高于参考价 ¥${d}，可能没人接` : d < 0 ? `低于参考价 ¥${-d}，容易引来竞价` : '与参考价持平'} · 无人出价就流拍`;
    note.className = 'am-note lp-note ' + (d > 0 ? 'warn' : 'good');
  }
}

function slConfirm(kind, idx, back) {
  const input = document.getElementById('slPrice');
  if (!input) return;
  const v = Math.round(Number(input.value));
  if (!Number.isFinite(v) || v <= 0) return toast('价格要大于 0', 'bad');
  if (v > 99999) return toast('价格最高 ¥99999', 'bad');
  if (sellMode === 'fixed') {
    if (kind === 'deed') socket.emit('listing:create', { idx, price: v });
    else if (kind === 'ticket') socket.emit('ticket:list', v);
    else socket.emit('landmark:list', v);
    if (back === 'items') openItems();
    else closeModal();
    return;
  }
  socket.emit('auction:start', { kind, idx, start: v });
  closeModal();
  openMarket();                                   // 开完拍直接进拍卖场盯着
}

/* ---- 🎫 车票挂牌：定价 → 挂单 / 撤下 / 买下 -------------------------------
   车票是库存道具，不是地块：挂出即从手里冻结 1 张，撤单或挂单失效原样归还；
   每个卖家同时最多一条（改价 = 覆盖）；标价无上限（用户 2026-10-15 拍板）。
   定价框刻意用**普通弹窗**（不跟随刷新）—— 跟随刷新会把输入框冲掉。
   ------------------------------------------------------------------------ */

/** 打开车票定价框 */
function openTicketListingForm() {
  if (!S) return;
  const me = S.players.find((p) => p.id === myId);
  if (!me) return;
  const tickets = me.parkTickets || 0;
  const listing = ticketListingOf(myId);
  if (!canManageAssets(me)) return toast('只能在自己回合挂牌出售车票', 'bad');
  if (!listing && tickets <= 0) return toast('你没有可出售的游乐场车票', 'bad');
  const base = S.parkTicketCash || 100;
  const start = listing ? listing.price : base;
  openModal(`
    <h3 class="mc-title">🎫 ${listing ? '修改标价' : '挂牌出售车票'}</h3>
    <p class="mc-sub">游乐场车票 · 折算价 ${fmt(base)} · 你手里还有 ${tickets} 张可用</p>
    <div class="lp-box">
      <label class="lp-label">你打算卖多少钱？</label>
      <div class="lp-input-row">
        <span class="lp-yen">¥</span>
        <input id="tkPrice" type="number" inputmode="numeric" min="1" value="${start}" data-base="${base}" />
      </div>
      <div class="lp-quick">
        <button type="button" class="mini-btn" onclick="tkSet(${base})">折算价 ${fmt(base)}</button>
        <button type="button" class="mini-btn" onclick="tkSet(${Math.round(base * 1.5)})">加价 50%</button>
        <button type="button" class="mini-btn" onclick="tkSet(${base * 2})">翻倍</button>
        <button type="button" class="mini-btn" onclick="tkSet(${Math.max(1, Math.round(base * 0.5))})">半价</button>
      </div>
      <p class="am-note lp-note" id="tkNote"></p>
    </div>
    <div class="mc-actions" style="margin-top:16px">
      <button class="btn btn-primary" onclick="tkConfirm()">${listing ? '更新标价' : '确认挂牌'}</button>
      <button class="btn btn-ghost" onclick="openItems()">返回道具栏</button>
    </div>
  `);
  tkNote();
  const input = $('#tkPrice');
  if (input) {
    input.oninput = () => tkNote();
    input.focus();
    input.select && input.select();
  }
}
window.openTicketListingForm = openTicketListingForm;

/** 输入过程中的实时提示（车票标价无上限，只提示相对折算价的高低） */
function tkNote() {
  const input = $('#tkPrice');
  const note = $('#tkNote');
  if (!input || !note) return;
  const base = Number(input.dataset.base) || 100;
  const v = Math.round(Number(input.value));
  if (!Number.isFinite(v) || v <= 0) {
    note.textContent = '标价要大于 0';
    note.className = 'am-note lp-note bad';
    return;
  }
  const d = v - base;
  note.textContent = d > 0
    ? `比折算价高 ¥${d} —— 标价无上限，只要有人愿意接就能成交`
    : d === 0 ? '正好等于折算价，最容易出手'
      : `比折算价便宜 ¥${-d}`;
  note.className = 'am-note lp-note ' + (d > 0 ? 'warn' : 'good');
}

function tkSet(v) {
  const input = $('#tkPrice');
  if (!input) return;
  input.value = v;
  tkNote();
}
window.tkSet = tkSet;

function tkConfirm() {
  const input = $('#tkPrice');
  if (!input) return;
  const v = Math.round(Number(input.value));
  if (!Number.isFinite(v) || v <= 0) return toast('标价要大于 0', 'bad');
  socket.emit('ticket:list', v);
  openItems();                     // 回到道具栏，等 state 回来后 live 重绘成「已挂牌」
}
window.tkConfirm = tkConfirm;

function mgTicketBuy(sellerId) { socket.emit('ticket:buy', sellerId); }
function mgTicketCancel() { socket.emit('ticket:cancel'); }
window.mgTicketBuy = mgTicketBuy;
window.mgTicketCancel = mgTicketCancel;

/* ---- 🏛 地标凭证挂牌：与车票同一套流程（挂出冻结 1 张、改价覆盖、撤单归还） ----
   标价无上限（凭证能让一块地永久 ×2，值多少由买卖双方自己判断）。
   定价框同样用**普通弹窗**，不用跟随刷新的弹窗。
   -------------------------------------------------------------------------- */

function openLandmarkListingForm() {
  if (!S) return;
  const me = S.players.find((p) => p.id === myId);
  if (!me) return;
  const cards = me.landmarkCards || 0;
  const listing = landmarkListingOf(myId);
  if (!canManageAssets(me)) return toast('只能在自己回合挂牌出售地标凭证', 'bad');
  if (!listing && cards <= 0) return toast('你没有可出售的地标凭证', 'bad');
  const base = S.landmarkCash || 800;
  const start = listing ? listing.price : base;
  openModal(`
    <h3 class="mc-title">🏛 ${listing ? '修改标价' : '挂牌出售地标凭证'}</h3>
    <p class="mc-sub">地标凭证 · 参考价 ${fmt(base)} · 你手里还有 ${cards} 张可用</p>
    <div class="lp-box">
      <label class="lp-label">你打算卖多少钱？</label>
      <div class="lp-input-row">
        <span class="lp-yen">¥</span>
        <input id="lkPrice" type="number" inputmode="numeric" min="1" value="${start}" data-base="${base}" />
      </div>
      <div class="lp-quick">
        <button type="button" class="mini-btn" onclick="lkSet(${base})">参考价 ${fmt(base)}</button>
        <button type="button" class="mini-btn" onclick="lkSet(${Math.round(base * 1.5)})">加价 50%</button>
        <button type="button" class="mini-btn" onclick="lkSet(${base * 2})">翻倍</button>
        <button type="button" class="mini-btn" onclick="lkSet(${Math.max(1, Math.round(base * 0.5))})">半价</button>
      </div>
      <p class="am-note lp-note" id="lkNote"></p>
    </div>
    <div class="mc-actions" style="margin-top:16px">
      <button class="btn btn-primary" onclick="lkConfirm()">${listing ? '更新标价' : '确认挂牌'}</button>
      <button class="btn btn-ghost" onclick="openItems()">返回道具栏</button>
    </div>
  `);
  lkNote();
  const input = $('#lkPrice');
  if (input) {
    input.oninput = () => lkNote();
    input.focus();
    input.select && input.select();
  }
}
window.openLandmarkListingForm = openLandmarkListingForm;

function lkNote() {
  const input = $('#lkPrice');
  const note = $('#lkNote');
  if (!input || !note) return;
  const base = Number(input.dataset.base) || 800;
  const v = Math.round(Number(input.value));
  if (!Number.isFinite(v) || v <= 0) {
    note.textContent = '标价要大于 0';
    note.className = 'am-note lp-note bad';
    return;
  }
  const d = v - base;
  note.textContent = d > 0
    ? `比参考价高 ¥${d} —— 标价无上限，愿意接的人自然会买`
    : d === 0 ? '正好等于参考价'
      : `比参考价便宜 ¥${-d}`;
  note.className = 'am-note lp-note ' + (d > 0 ? 'warn' : 'good');
}
window.lkNote = lkNote;

function lkSet(v) {
  const input = $('#lkPrice');
  if (!input) return;
  input.value = v;
  lkNote();
}
window.lkSet = lkSet;

function lkConfirm() {
  const input = $('#lkPrice');
  if (!input) return;
  const v = Math.round(Number(input.value));
  if (!Number.isFinite(v) || v <= 0) return toast('标价要大于 0', 'bad');
  socket.emit('landmark:list', v);
  openItems();                     // 回到道具栏，等 state 回来后 live 重绘成「已挂牌」
}
window.lkConfirm = lkConfirm;

function mgLandmarkBuy(sellerId) { socket.emit('landmark:buy', sellerId); }
function mgLandmarkCancel() { socket.emit('landmark:cancel'); }
window.mgLandmarkBuy = mgLandmarkBuy;
window.mgLandmarkCancel = mgLandmarkCancel;

/* =========================================================
   🎒 道具栏：车票 + 地标凭证的唯一操作入口
   —— 打开位置从「个人信息面板里的车票按钮」搬到这里（2026-10-18 用户要求）。
   两样东西都能**在里面直接使用**，也都能**挂牌出售 / 改价 / 撤回**。
   弹窗跟随 state 刷新（挂牌定价另有普通弹窗，输入框不会被冲掉）。
   ========================================================= */

function openItems() {
  if (!S) return;
  openModalLive(() => itemsHtml());
}
window.openItems = openItems;

function itemsHtml() {
  const me = S.players.find((p) => p.id === myId);
  if (!me) return '<p class="mc-sub">玩家已离开房间</p>';

  const canManage = canManageAssets(me);
  const tickets = me.parkTickets || 0;
  const cards = me.landmarkCards || 0;
  const maxTk = S.parkTicketMax || 3;
  const tBase = S.parkTicketCash || 100;
  const lBase = S.landmarkCash || 800;
  const tList = ticketListingOf(myId);        // 挂牌中 = 冻结 1 张，不在库存里
  const lList = landmarkListingOf(myId);
  const tAuc = auctionOf('ticket', myId);     // 🔨 拍卖中 = 同样冻结 1 张
  const lAuc = auctionOf('landmark', myId);
  const tkWhy = tickets > 0 ? parkTicketBlockReason(me) : '没有车票';
  // 🏛 可立地标的地块：自有 + 未抵押 + 有 rent 表（地皮；铁路 / 公用事业不算）
  const lmkTiles = S.board.map((c, i) => ({ c, i }))
    .filter((x) => x.c.owner === myId && canBuildOn(BOARD[x.i]) && !x.c.mortgaged
      && (x.c.landmark || 0) < landmarkCapOf(BOARD[x.i]));

  const ticketSec = `
    <div class="it-sec">
      <div class="it-head">
        <span class="it-ico">🎫</span>
        <div class="it-txt">
          <div class="it-name">游乐场车票 <b>×${tickets + (tList ? 1 : 0) + (tAuc ? 1 : 0)}</b></div>
          <div class="it-sub">上限 ${maxTk} 张 · 折算价 ${fmt(tBase)} · 掷骰前使用，直接把你送进游乐场</div>
        </div>
      </div>
      <div class="it-acts">
        ${tickets > 0 ? `<button class="btn btn-blue btn-sm" onclick="useParkTicket()"${tkWhy ? ' disabled' : ''} title="${esc(tkWhy || '立刻去游乐场（21 点 / 德州扑克任选）')}">🎡 立刻去游乐场</button>` : ''}
        ${tList
          ? `<button class="btn btn-good btn-sm"${canManage ? '' : ' disabled'} title="${canManage ? '修改这张的标价' : '只能在自己回合改价'}" onclick="openTicketListingForm()">✎ 改价 ${fmt(tList.price)}</button>
             <button class="btn btn-ghost btn-sm" onclick="mgTicketCancel()">↩ 撤回挂牌</button>`
          : tAuc
            ? `<button class="btn btn-ghost btn-sm"${tAuc.leaderId ? ' disabled title="已经有人出价，不能撤拍"' : ''} onclick="mgAuctionCancel()">撤回拍卖</button>`
            : `<button class="btn btn-good btn-sm"${(canManage && tickets > 0) ? '' : ' disabled'} title="${canManage ? (tickets > 0 ? '一口价挂出或开一场拍卖，成交后钱直接到账' : '没有可出售的车票') : '只能在自己回合出售'}" onclick="openSellForm('ticket',null,'items')">💰 出售</button>`}
      </div>
      ${tAuc
        ? `<p class="am-note good">🔨 拍卖中 · ${tAuc.leaderId ? `最高出价 ${fmt(tAuc.price)}` : `起拍 ${fmt(tAuc.start)}，还没人出价`} —— 冻结 1 张等落槌</p>`
        : tList
        ? `<p class="am-note good">已挂牌 ${fmt(tList.price)} —— 冻结 1 张在货架上，随时可撤回</p>`
        : (tickets > 0 ? `<p class="am-note">${tkWhy ? `现在还不能用：${esc(tkWhy)}` : '本回合还没掷骰，现在就能用'}</p>` : '')}
    </div>`;

  const tileBtns = lmkTiles.map(({ c, i }) => {
    const t = BOARD[i];
    const now = rentAt(t, c, myId);
    const lmk = c.landmark || 0;
    const badge = levelBadge(t, c);
    const clickable = canManage && cards > 0;
    return `<button class="it-tile"${clickable ? '' : ' disabled'} onclick="openLandmarkConfirm(${i},'items')" title="${clickable ? `立一层地标：过路费 ${fmt(now)} → ${fmt(now * 2)}（立完再盖房，地标要从零重立）` : '只能在自己回合、且有凭证时使用'}">
      <span class="it-tile-top"><b>${esc(t.short)}</b>${badge}${lmk > 0 ? `<em>🏛${lmk}</em>` : ''}</span>
      <span class="it-tile-rent">${fmt(now)}<i>→</i><b>${fmt(now * 2)}</b></span>
    </button>`;
  }).join('');

  const lmkSec = `
    <div class="it-sec">
      <div class="it-head">
        <span class="it-ico">🏛</span>
        <div class="it-txt">
          <div class="it-name">地标凭证 <b>×${cards + (lList ? 1 : 0) + (lAuc ? 1 : 0)}</b></div>
          <div class="it-sub">每张让一块自有地皮的过路费 <b>×2</b>，可反复叠加、无上限 · <b>立完再盖房，地标要从零重立</b></div>
        </div>
      </div>
      ${cards > 0
        ? (lmkTiles.length
          ? `<p class="it-label">点一块地 → <b>确认后</b>才立一层（选谁就是谁，不用踩到那块地）</p>
             <p class="it-warn sm">⚠️ 立完地标再盖房，这块地的地标会全部拆掉，得从零重立 —— 想省凭证就先盖满旅馆再立。</p>
             <div class="it-tiles">${tileBtns}</div>`
          : '<p class="am-note">你手上没有可立地标的地块 —— 需要自有、未抵押的地皮（铁路和公用事业不行）</p>')
        : '<p class="am-note">还没有凭证 —— 踩「机会」格有机会抽到（与车票等概率）</p>'}
      <div class="it-acts">
        ${lList
          ? `<button class="btn btn-good btn-sm"${canManage ? '' : ' disabled'} title="${canManage ? '修改这张的标价' : '只能在自己回合改价'}" onclick="openLandmarkListingForm()">✎ 改价 ${fmt(lList.price)}</button>
             <button class="btn btn-ghost btn-sm" onclick="mgLandmarkCancel()">↩ 撤回挂牌</button>`
          : lAuc
            ? `<button class="btn btn-ghost btn-sm"${lAuc.leaderId ? ' disabled title="已经有人出价，不能撤拍"' : ''} onclick="mgAuctionCancel()">撤回拍卖</button>`
            : `<button class="btn btn-good btn-sm"${(canManage && cards > 0) ? '' : ' disabled'} title="${canManage ? (cards > 0 ? '一口价挂出或开一场拍卖，成交后钱直接到账' : '没有可出售的凭证') : '只能在自己回合出售'}" onclick="openSellForm('landmark',null,'items')">💰 出售</button>`}
      </div>
      ${lAuc
        ? `<p class="am-note good">🔨 拍卖中 · ${lAuc.leaderId ? `最高出价 ${fmt(lAuc.price)}` : `起拍 ${fmt(lAuc.start)}，还没人出价`} —— 冻结 1 张等落槌</p>`
        : lList ? `<p class="am-note good">已挂牌 ${fmt(lList.price)} —— 冻结 1 张在货架上，随时可撤回</p>` : ''}
    </div>`;

  const empty = !tickets && !cards && !tList && !lList && !tAuc && !lAuc;

  return `
    <h3 class="mc-title">🎒 道具栏</h3>
    <p class="mc-sub">车票与地标凭证都在这里<b>使用</b>或<b>挂牌出售</b>；挂牌 = 先冻一张在货架上，谁先买谁得</p>
    ${empty ? '<p class="mc-sub">现在还没有道具 —— 踩「机会」格有机会抽到车票和地标凭证</p>' : ''}
    <div class="it-wrap">${ticketSec}${lmkSec}</div>
    <p class="am-note">· 车票：<b>自己回合、掷骰前</b>才能用；挂牌与撤单不限回合（挂单限自己回合）。<br>· 地标凭证：<b>自己回合任意时刻</b>都能用，选一块自有且未抵押的地皮、<b>点确认后</b>才生效，每张 ×2 可叠加；<b>立完再盖房 = 地标全部拆掉、要从零重新立</b>，建议先盖满旅馆再立。<br>· 💰 出售分两种：🏷 <b>一口价</b>定价挂出、谁先点谁得；🔨 <b>拍卖</b>限时竞价、价高者得（没人出价就流拍，东西原样退回）。</p>
    <div class="mc-actions" style="margin-top:16px">
      <button class="btn btn-primary" onclick="closeModal()">关闭</button>
    </div>
  `;
}

/** 筹钱面板里的「挂牌卖地」：只有一块可挂就直接开定价框，多块先让你挑一块 */
function openDebtListing() {
  if (!S) return;
  const list = S.board.map((c, i) => ({ c, i })).filter((x) => (
    x.c.owner === myId && !x.c.mortgaged &&
    !(canBuildOn(BOARD[x.i]) && x.c.houses > 0)
  ));
  if (!list.length) return toast('没有可挂牌的地：得先把建筑 / 扩能拆完、并把抵押的赎回', 'bad');
  if (list.length === 1) return openListingForm(myId, list[0].i);
  openModal(`
    <h3 class="mc-title">🏷 挂牌卖地</h3>
    <p class="mc-sub">挑一块挂出去。<b>人机只按不高于原价收购</b>，定太高容易砸手里。</p>
    <div class="debt-list">
      ${list.map(({ i }) => {
        const t = BOARD[i];
        return `<button class="debt-row" onclick="debtListPick(${i})">` +
          `<span class="dr-name">${esc(t.name)}</span>` +
          `<span class="dr-val">原价 ${fmt(t.price)}</span>` +
        `</button>`;
      }).join('')}
    </div>
    <div class="mc-actions" style="margin-top:16px">
      <button class="btn btn-ghost" onclick="closeModal()">取消</button>
    </div>
  `);
}
window.openDebtListing = openDebtListing;
window.debtListPick = (idx) => openListingForm(myId, Number(idx));

/* ---- 顶部气泡（挂牌公告 + 操作气泡）----------------------------------------
   两类信息从同一个顶部队列滑入、自动飘走，都不遮棋盘、不夺焦点：
   1. 挂牌公告（别人挂地）：8 秒，带「买下」按钮，最多并存 2 张，改价 = 换新卡；
      卖家不收到自己的公告，免得刚点完挂牌又被自己提醒一次。
   2. 操作气泡（买地 / 抵押 / 赎回 / 加盖 / 拆除）：5 秒，纯播报，最多并存 3 张。
   ------------------------------------------------------------------------ */
const NOTICE_MS = 8000;      // 挂牌公告停留多久
const ACTION_MS = 5000;      // 操作气泡停留多久（比挂牌稍微短一点）
const NOTICE_MAX = 2;        // 同时最多几张挂牌公告
const ACTION_MAX = 3;        // 同时最多几张操作气泡
const notices = [];          // { key, kind:'listing'|'action', info, el, timer }

function closeNotice(key) {
  const i = notices.findIndex((n) => n.key === key);
  if (i < 0) return;
  const [n] = notices.splice(i, 1);
  clearTimeout(n.timer);
  n.el.classList.add('out');
  setTimeout(() => n.el.remove(), 280);
  syncNoticeLayer();
}

function clearNotices() {
  notices.splice(0).forEach((n) => { clearTimeout(n.timer); n.el.remove(); });
  syncNoticeLayer();
}

/** 塞进顶部队列：同一类超过上限就把最老的那张挤掉 */
function pushNotice(n) {
  notices.push(n);
  $('#listingNotices').appendChild(n.el);
  const same = (k) => notices.filter((x) => x.kind === k);
  const cap = n.kind === 'listing' ? NOTICE_MAX : n.kind === 'trade' ? 1 : ACTION_MAX;
  while (same(n.kind).length > cap) closeNotice(same(n.kind)[0].key);
  syncNoticeLayer();
}

function syncNoticeLayer() {
  const box = $('#listingNotices');
  if (!box) return;
  box.classList.toggle('hidden', notices.length === 0);
  document.body.classList.toggle('has-notice', notices.length > 0);
  // 量一下公告区实际高度，让 toast 队列整体让位（offsetHeight 不受滑入动画的 transform 影响）
  const h = notices.length ? box.offsetHeight + 8 : 0;
  document.body.style.setProperty('--notice-h', h + 'px');
}

/** 买下按钮的可用态要跟着最新 state 走：别人一行动，我的现金可能就变了 */
function paintNoticeBuy(n) {
  const b = n.el.querySelector('.ln-buy');
  if (!b) return;
  const me = S && S.players.find((p) => p.id === myId);
  const have = me ? me.money : 0;
  const price = n.info.price;
  const isTicket = n.info.kind === 'ticket';
  const isLmk = n.info.kind === 'landmark';
  const maxTk = (S && S.parkTicketMax) || 3;
  // 🎫 车票：自己满仓时先卡住 —— 买了也放不下，会被折算掉（凭证没有上限，不用查）
  if (isTicket && me && (me.parkTickets || 0) >= maxTk) {
    b.disabled = true;
    b.textContent = `车票已满 ${maxTk} 张`;
    b.title = `你的车票已满 ${maxTk} 张，先别买了`;
    return;
  }
  if (have >= price) {
    b.disabled = false;
    b.textContent = `买下 ${fmt(price)}`;
    b.title = isTicket ? '立刻按标价买下这张车票' : isLmk ? '立刻按标价买下这张地标凭证' : '立刻按标价买下这块地';
  } else {
    b.disabled = true;
    b.textContent = `还差 ${fmt(price - have)}`;
    b.title = `现金不足，还差 ${fmt(price - have)}`;
  }
}

function refreshNotices() { notices.forEach(paintNoticeBuy); }

function showListingNotice(info) {
  if (!info || !S || info.sellerId === myId) return;      // 自己挂的不用提醒自己
  if (S.phase !== 'playing' || !$('#game') || $('#game').classList.contains('hidden')) return;

  const isTicket = info.kind === 'ticket';
  const isLmk = info.kind === 'landmark';
  let key, name, color, vs;
  if (isTicket) {
    key = 'T' + info.sellerId;                            // 每个卖家一条车票挂牌 → 用卖家 id 做 key
    name = '游乐场车票 🎫';
    color = '#f5c451';
    vs = ticketVsBase(info.price, info.base || S.parkTicketCash || 100);
  } else if (isLmk) {
    key = 'K' + info.sellerId;
    name = '地标凭证 🏛';
    color = '#a78bfa';
    vs = ticketVsBase(info.price, info.base || S.landmarkCash || 800, '参考价');
  } else {
    const t = BOARD[info.tile];
    if (!t) return;
    key = 'L' + info.tile;
    name = t.name;
    color = t.color || (t.group ? GROUPS[t.group].color : '#64748b');
    vs = priceVsBase(info.price, info.base);
  }

  closeNotice(key);                                        // 改价：换新卡，重新计时
  const card = el('div', 'ln-card');
  card.innerHTML = `
    <span class="ln-band" style="background:${color}"></span>
    <div class="ln-top"><span class="ln-tag">${isTicket ? '🎫' : isLmk ? '🏛' : '🏷'} 有人挂牌出售</span>${info.again ? '<span class="ln-again">改了价</span>' : ''}</div>
    <div class="ln-name">${esc(name)}</div>
    <div class="ln-sub">${info.sellerEmoji || '👤'} ${esc(info.sellerName)} · 标价 <b>${fmt(info.price)}</b></div>
    <div class="ln-vs mk-tag ${vs.cls}">${vs.text}</div>
    <div class="ln-acts">
      <button class="btn btn-ghost ln-go">看看市场</button>
      <button class="btn btn-good ln-buy"></button>
    </div>
    <button class="ln-x" aria-label="关闭">✕</button>
  `;

  const n = { key, kind: 'listing', info, el: card, timer: setTimeout(() => closeNotice(key), NOTICE_MS) };
  card.querySelector('.ln-go').onclick = () => { closeNotice(key); openMarket(); };
  card.querySelector('.ln-buy').onclick = () => {
    if (isTicket) socket.emit('ticket:buy', info.sellerId);
    else if (isLmk) socket.emit('landmark:buy', info.sellerId);
    else socket.emit('listing:buy', info.tile);
    closeNotice(key);
  };
  card.querySelector('.ln-x').onclick = () => closeNotice(key);

  paintNoticeBuy(n);
  pushNotice(n);
  sfx.notice();
}

/* ---- 操作气泡 --------------------------------------------------------------
   全房间都能看到「谁把哪块地怎么了、谁出事了」，比翻战报直观；5 秒后自己飘走。
   两种形态共用同一个队列：
   - 地块卡：事件挂在一块地上（买地 / 收租 / 缴税 / 集齐街区…）→ 左侧地块色带，点开那块地；
   - 玩家卡：事件只跟人有关（进监狱 / 出狱 / 破产 / 变卖）→ 左侧玩家色带，点开他的资产。
   ------------------------------------------------------------------------ */
const DEED_STYLE = {
  buy: { tag: '🏠 买下地皮', cls: 'an-buy' },
  trade: { tag: '🤝 成交买地', cls: 'an-trade' },
  auction: { tag: '🔨 开拍拍卖', cls: 'an-auction' },
  auctionDone: { tag: '🔨 落槌成交', cls: 'an-trade' },
  mortgage: { tag: '🏦 抵押地产', cls: 'an-mortgage' },
  redeem: { tag: '🔓 赎回地产', cls: 'an-redeem' },
  build: { tag: '🏗 加盖建筑', cls: 'an-build' },
  landmark: { tag: '🏛 立地标', cls: 'an-build' },
  demolish: { tag: '🔨 拆除建筑', cls: 'an-demolish' },
  rent: { tag: '💰 支付租金', cls: 'an-rent' },
  tax: { tag: '🧾 缴纳税款', cls: 'an-tax' },
  jackpot: { tag: '🅿️ 摸空奖池', cls: 'an-jackpot' },
  gambleWin: { tag: '🏆 本把赢家', cls: 'an-gamble' },
  gambleLose: { tag: '💸 本把输了', cls: 'an-gamble' },
  monopoly: { tag: '👑 集齐街区', cls: 'an-monopoly' },
  jail: { tag: '🚔 送进监狱', cls: 'an-jail' },
  jailout: { tag: '🎉 重获自由', cls: 'an-jailout' },
  bankrupt: { tag: '💀 破产出局', cls: 'an-bankrupt' },
  liquidate: { tag: '⚠️ 变卖资产', cls: 'an-liquidate' },
  loan: { tag: '🏦 银行贷款', cls: 'an-mortgage' },
  loanInterest: { tag: '📈 贷款计息', cls: 'an-tax' },
  loanRepaid: { tag: '✅ 还清贷款', cls: 'an-redeem' },
  loanDue: { tag: '⏰ 贷款到期', cls: 'an-tax' },
  shark: { tag: '🦈 借高利贷', cls: 'an-shark' },
  sharkTick: { tag: '⏳ 高利贷催收', cls: 'an-shark' },
  sharkRepaid: { tag: '✅ 还清高利贷', cls: 'an-redeem' },
  sharkDue: { tag: '⏰ 高利贷到期', cls: 'an-shark' },
};

/* 进监狱的三种由头 */
const JAIL_WHY = {
  tile: '走到「去监狱」格，被直接押进牢里',
  triple: '连掷三次双数，被押进监狱',
  card: '命运卡抽中「进监狱」',
};

let deedSeq = 0;

/**
 * 🔨 开拍公告点一下 → 直接进交易市场（拍卖区就在弹窗最顶部）。
 * ⚠️ 先关掉这张公告卡：公告层 z-index 78 高于弹窗的 60，不关会正好压在
 *    市场顶部把拍卖区挡上 5 秒（跟挂牌公告「看看市场」按钮同一套做法）。
 * ⚠️ #modalCard 自己就是滚动容器，innerHTML 换内容时 scrollTop 会保留，
 *    不显式归零时可能停在上一次（比如地块详情）滚到的位置，第一眼看不到拍卖区。
 */
function gotoAuctionMarket(key) {
  if (key) closeNotice(key);
  openMarket();
  const card = $('#modalCard');
  if (card) card.scrollTop = 0;
}

function showActionNotice(n) {
  if (!n || !S) return;
  if (n.tile != null && !BOARD[n.tile]) return;
  if (S.phase !== 'playing' || !$('#game') || $('#game').classList.contains('hidden')) return;

  const st = DEED_STYLE[n.kind] || { tag: '📣 动态', cls: 'an-info' };
  const mine = n.playerId === myId;
  const who = `${n.emoji || '👤'} <b>${mine ? '你' : esc(n.name)}</b>`;
  const lv = (v) => LEVEL_NAME[Math.max(0, Math.min(5, v))] || '';

  let tag = st.tag;
  let sub = '';
  if (n.kind === 'buy') {
    sub = `花费 <b>${fmt(n.amount)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'trade') {
    sub = `<b>${fmt(n.amount)}</b> 从 ${n.sellerEmoji || '👤'} ${esc(n.sellerName || '')} 手上买下　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'auction') {
    // 道具拍卖没有地块，渲染成玩家卡，物品名放在副标题里
    if (n.auctionKind !== 'deed') tag = '🔨 拍卖道具';
    const what = n.tile == null ? `${esc(n.item || '道具')} · ` : '';
    sub = `${what}起拍 <b>${fmt(n.start)}</b>　${n.noBidSec || 60} 秒内没人出价自动撤回　点这张卡进拍卖场出价`;
  } else if (n.kind === 'auctionDone') {
    if (n.auctionKind !== 'deed') tag = '🔨 道具落槌';
    const what = n.tile == null ? `${esc(n.item || '道具')} · ` : '';
    sub = `${what}<b>${fmt(n.amount)}</b> 从 ${n.sellerEmoji || '👤'} ${esc(n.sellerName || '')} 手上拍下` +
      (n.passed ? '　（前几位现金不足，顺延成交）' : '') + `　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'mortgage') {
    sub = `抵押换现金 <b>+${fmt(n.amount)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'redeem') {
    sub = `赎回支付 <b>-${fmt(n.amount)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'loan') {
    sub = `借入 <b>+${fmt(n.amount)}</b>　${n.terms} 回合后需还 <b>${fmt(n.due)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'loanInterest') {
    sub = `计息 <b>+${fmt(n.amount)}</b>（第 ${n.terms}/${n.termsMax} 次）　现欠 <b>${fmt(n.owe)}</b>`;
  } else if (n.kind === 'loanRepaid') {
    sub = `还清 <b>-${fmt(n.amount)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'loanDue') {
    sub = `需偿还 <b>${fmt(n.amount)}</b>　现金不够可以抵押 / 拆房 / 挂牌筹钱`;
  } else if (n.kind === 'shark') {
    sub = `借入 <b>+${fmt(n.amount)}</b>　一次性利息 <b>+${fmt(n.fee)}</b>　${n.terms} 个回合内需还 <b>${fmt(n.due)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'sharkTick') {
    sub = `还剩 <b>${n.left}</b> 个回合　需还 <b>${fmt(n.owe)}</b>　（第 ${n.terms}/${n.termsMax} 个回合末）`;
  } else if (n.kind === 'sharkRepaid') {
    sub = `还清 <b>-${fmt(n.amount)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'sharkDue') {
    sub = `需偿还 <b>${fmt(n.amount)}</b>　现金不够可以抵押 / 拆房 / 挂牌筹钱`;
  } else if (n.kind === 'build') {
    // 铁路扩能 / 公用扩容与地产加盖共用一个通知类型，靠 tileType 区分文案
    const isProp = !n.tileType || n.tileType === 'property';
    if (!isProp) tag = n.tileType === 'railroad' ? '🚄 铁路扩能' : '⚡ 公用扩容';
    else if (n.hotel) tag = '🏨 升级旅馆';
    const lvName = isProp ? lv : (v) => RAIL_LEVEL_NAME[Math.max(0, Math.min(RAIL_UPGRADE_MAX, v))] || '';
    sub = `${lvName(n.levelFrom)} → <b>${lvName(n.levelTo)}</b>　花费 <b>${fmt(n.amount)}</b>` +
      (n.rentTo ? `　过路费 ${fmt(n.rentFrom)} → <b>${fmt(n.rentTo)}</b>` : '');
  } else if (n.kind === 'landmark') {
    sub = `第 <b>${n.level}</b> 层 · 过路费 <b>×${n.mult}</b> ⇒ <b>${fmt(n.rent)}</b>　剩 ${n.left} 张凭证`;
  } else if (n.kind === 'demolish') {
    const isProp = !n.tileType || n.tileType === 'property';
    const lvName = isProp ? lv : (v) => RAIL_LEVEL_NAME[Math.max(0, Math.min(RAIL_UPGRADE_MAX, v))] || '';
    sub = `${lvName(n.levelFrom)} → <b>${lvName(n.levelTo)}</b>　回收 <b>+${fmt(n.amount)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'rent') {
    sub = `这块地是 ${n.ownerEmoji || '👤'} ${esc(n.ownerName || '')} 的　` +
      `付出 <b>-${fmt(n.amount)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'tax') {
    sub = `${esc(n.taxName || '税款')} <b>-${fmt(n.amount)}</b>　已进游乐场奖池　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'jackpot') {
    sub = `摸空整个奖池 <b>+${fmt(n.amount)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'gambleWin') {
    // 🏆 全房间只有这一张：这把谁赢了多少（自己赢也是这一张，不再另发）
    if (n.mode === 'void') {
      tag = '🎡 全场爆牌';
      sub = `庄家也爆（${n.value} 点）· 注金各自退回，谁都不赔`;
    } else if (n.mode === 'tied') {
      sub = `并列最大 <b>${n.value}</b> 点 · 整池 ${fmt(n.pool)} 由 ${n.count} 家平分（各 <b>${fmt(n.share)}</b>）`;
    } else if (n.mode === 'dealer') {
      sub = `<b>${n.value}</b> 点 · 通吃整池 ${fmt(n.pool)}　玩家注金进奖池（现 ${fmt(n.pot)}）`;
    } else {
      if (n.blackjack) tag = '🏆 黑杰克通吃';
      sub = `<b>${n.value}</b> 点 · 通吃整池 ${fmt(n.pool)}` +
        `　净赢 <b>+${fmt(n.profit)}</b>　余额 ${fmt(n.money)}`;
    }
  } else if (n.kind === 'gambleLose') {
    // 💸 定向卡：只发给输家本人，说清这把输了多少（别人收不到）
    const rank = n.tied
      ? `最大并列 ${n.bestValue} 点`
      : (n.byDealer ? `最大是庄家 ${n.bestValue} 点` : `最大 ${n.bestValue} 点`);
    sub = `下注 ${fmt(n.stake)} · <b>${n.value}</b> 点${n.bust ? '（爆牌）' : ''} · ${rank}` +
      ` · 输 <b>${fmt(n.lost)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'monopoly') {
    sub = `集齐「<b>${esc(n.group || '')}</b>」整条街区　所有档位过路费翻倍（含旅馆）`;
  } else if (n.kind === 'jail') {
    sub = JAIL_WHY[n.reason] || JAIL_WHY.tile;
  } else if (n.kind === 'jailout') {
    if (n.how === 'double') sub = `掷出双数成功出狱，前进 ${n.steps || 0} 格`;
    else if (n.how === 'forced') sub = `关满三回合，强制缴纳保释金 <b>${fmt(n.amount)}</b>　余额 ${fmt(n.money)}`;
    else if (n.how === 'card') sub = '使用免费出狱卡，走出监狱';
    else sub = `缴纳保释金 <b>${fmt(n.amount)}</b>　余额 ${fmt(n.money)}`;
  } else if (n.kind === 'bankrupt') {
    sub = n.toName
      ? `资产全部转给 ${n.toEmoji || '👤'} <b>${esc(n.toName)}</b>　余款 ${fmt(n.cash)}`
      : `名下资产收归银行　余款 ${fmt(n.cash)}`;
    if (n.liquidated) sub += `　（已变卖 ${n.liquidated} 处仍未还清）`;
  } else if (n.kind === 'liquidate') {
    sub = `变卖 <b>${n.count}</b> 处资产筹得 <b>${fmt(n.gain)}</b>　余额 ${fmt(n.money)}`;
  }

  const key = 'A' + (++deedSeq);
  const playerCard = n.tile == null;
  // 🔨 开拍公告：点一下必须直达拍卖场 —— 以前跟普通地块卡一样走 openTileInfo，
  //    玩家点了跳出来的是「地块信息」，根本看不到出价按钮（2026-10-19 用户反馈）。
  //    道具拍卖 tile 为 null 走玩家卡分支，同样要跳市场，否则会打开卖家资产。
  const toAuction = n.kind === 'auction';
  const card = el('div', 'ln-card an-card ' + st.cls + (playerCard ? ' an-player' : ''));

  if (playerCard) {
    card.title = toAuction ? '点一下去拍卖场出价' : '点一下看这位玩家的资产';
    card.innerHTML = `
      <span class="ln-band" style="background:${n.color || '#64748b'}"></span>
      <div class="ln-top"><span class="ln-tag">${tag}</span></div>
      <div class="ln-name an-pname">${who}</div>
      <div class="ln-sub">${sub}</div>
      <button class="ln-x" aria-label="关闭">✕</button>
    `;
    card.onclick = (e) => {
      if (e.target.classList.contains('ln-x')) return;
      if (toAuction) gotoAuctionMarket(key); else openPlayerInfo(n.playerId);
    };
  } else {
    card.title = toAuction ? '点一下去拍卖场出价' : '点一下看这块地';
    card.innerHTML = `
      <span class="ln-band"${n.groupColor ? ` style="background:${n.groupColor}"` : ''}></span>
      <div class="ln-top"><span class="ln-tag">${tag}</span><span class="an-who">${who}</span></div>
      <div class="ln-name">${esc(n.tileName || BOARD[n.tile].name)}</div>
      <div class="ln-sub">${sub}</div>
      <button class="ln-x" aria-label="关闭">✕</button>
    `;
    card.onclick = (e) => {
      if (e.target.classList.contains('ln-x')) return;
      if (toAuction) gotoAuctionMarket(key); else openTileInfo(n.tile);
    };
  }
  card.querySelector('.ln-x').onclick = () => closeNotice(key);

  pushNotice({ key, kind: 'action', info: n, el: card, timer: setTimeout(() => closeNotice(key), ACTION_MS) });
}

window.openMarket = openMarket;
window.openListingForm = openListingForm;
window.lpSet = lpSet;
window.lpNote = lpNote;
window.lpConfirm = lpConfirm;
window.mgListBuy = mgListBuy;
window.mgListCancel = mgListCancel;
window.renderAutoBtn = renderAutoBtn;
window.toggleAuto = toggleAuto;

/* =========================================================
   🎡 游乐场 · 21 点（黑杰克）
   逻辑全部在服务端（发牌 / 结算 / 奖池），前端只负责渲染牌面与按钮。
   ========================================================= */

/** 一手牌点数（与服务端 blackjack.js 同一套规则） */
function bjValue(cards) {
  let t = 0, a = 0;
  for (const c of cards || []) {
    if (c.r === 'A') { a++; t += 11; }
    else if (c.r === 'K' || c.r === 'Q' || c.r === 'J' || c.r === '10') t += 10;
    else t += Number(c.r) || 0;
  }
  while (t > 21 && a > 0) { t -= 10; a--; }
  return t;
}

function bjCard(c, hidden) {
  if (hidden) return '<div class="bj-card back"></div>';
  const red = c.s === '♥' || c.s === '♦';
  return `<div class="bj-card${red ? ' red' : ''}"><span class="bj-r">${c.r}</span><span class="bj-s">${c.s}</span></div>`;
}

/* 牌桌倒计时：与回合倒计时同一套机制 —— 服务端下发绝对 deadline，前端只显示剩余时间 */
/**
 * 🪑 入座窗口归零：只把「入座倒计时」那一块换成「等待 N 位玩家下注」。
 * 为什么需要这条：ticker 每 250ms 只刷秒数，整屏重绘要等服务端推 state，
 * 万一那一刻焦点在注额输入框（refreshLiveModal 会让路），按钮就会僵在「入座倒计时 0 秒」。
 * 这里直接改按钮 + 说明行，不动输入框。
 */
function flipSeatUi(g) {
  const idle = (g.seats || []).filter((s) => s.stake == null && !s.sitOut);
  const ms = Math.round((g.ms || 90000) / 1000);
  const names = idle.map((s) => seatName(s.playerId)).join('、');
  const hint = document.querySelector('[data-seathint]');
  if (hint) {
    hint.innerHTML = idle.length
      ? `正在<b>等待 ${esc(names)} 下注</b> —— 全员下注后可开牌，${ms} 秒到点自动开（没下注的留座观战）`
      : `${(g.seats || []).filter((s) => s.stake != null && !s.sitOut).length} 家已跟注 —— 可以开牌了`;
  }
  const btn = document.querySelector('[data-seatbtn]');
  if (!btn) return;
  if (idle.length) {
    btn.className = 'btn btn-ghost';
    btn.disabled = true;
    btn.textContent = `等待 ${idle.length} 位玩家下注`;
    btn.title = `${names} 还没下注 —— 全员下注后才能开牌`;
    btn.onclick = null;
  } else {
    btn.className = 'btn btn-primary';
    btn.disabled = false;
    btn.textContent = '开牌';
    btn.title = '';
    btn.onclick = () => bjDeal();
  }
}

let bjTicker = null;
let bjSeatFlip = null;      // 已经为「哪把的入座窗口」做过归零重绘（防止每 250ms 反复重绘）
function stopBjTicker() { if (bjTicker) { clearInterval(bjTicker); bjTicker = null; } }
function startBjTicker() {
  stopBjTicker();
  const g = S && S.pending;
  if (!g || g.type !== 'gamble' || !g.deadline) return;
  const total = g.ms || 90000;
  // 🪑 这一把的入座窗口还没走完 → 记下 key，走完那一刻要重绘一次
  const seatKey = g.seatUntil ? `${g.tid}:${g.round || 0}` : null;
  const tick = () => {
    const fill = document.getElementById('bjTimerFill');
    const txt = document.getElementById('bjTimerText');
    if (!fill || !txt) { stopBjTicker(); return; }
    const now = srvNow();                                // ⏱ 服务端时钟
    const left = Math.min(total, Math.max(0, g.deadline - now));
    // 🪑 入座窗口**归零的那一刻**：把「入座倒计时」整块换成「等待 N 位玩家下注」。
    //    ⛔ 不能只把秒数刷到 0 就完事 —— 那样按钮会一直挂着「入座倒计时 0 秒」，
    //       要等服务端下一次推 state 才变，玩家会以为卡住了（2026-10-20 用户反馈）。
    //    这里不依赖那次推送：到点自己重绘一次；重绘只换文案，不改判定。
    if (seatKey && bjSeatFlip !== seatKey && g.seatUntil && now >= g.seatUntil) {
      bjSeatFlip = seatKey;
      // 整屏重绘优先（文案/座位/按钮一起更新）；焦点正卡在注额输入框时 refreshLiveModal 会让路，
      // 那就只换「倒计时那块」—— 无论如何，0 秒的灰按钮不能在屏上多留一帧。
      if (!(gambleOpen && refreshLiveModal())) flipSeatUi(g);
      return;
    }
    // 🪑 入座倒计时的实时秒数：按钮上和说明行里可能同时有两处，统一刷新
    if (g.seatUntil) {
      // ⏱ 封顶到入座窗口标称时长（S.gambleSeatMs=10s）：钟差再离谱也不会冒出 12、13 秒
      const sec = String(secLeft(g.seatUntil, S.gambleSeatMs || 10000));
      document.querySelectorAll('[data-seatleft]').forEach((el) => { el.textContent = sec; });
    }
    txt.textContent = `${Math.ceil(left / 1000)} 秒`;
    fill.style.width = Math.max(0, Math.min(100, (left / total) * 100)) + '%';
    fill.classList.toggle('low', left <= 10000);
    if (left <= 0) stopBjTicker();
  };
  bjTicker = setInterval(tick, 250);
  tick();
}

const bjResultText = (r) => ({ win: '赢了', blackjack: '黑杰克赢', push: '打平', lose: '输了', void: '退回本金' }[r] || '');
// 带符号金额：负数写成「−¥100」，别让 fmt 输出「¥-100」（负号夹在币种后面很难看）
const bjSigned = (v) => (v < 0 ? `−${fmt(-v)}` : `+${fmt(v)}`);

/** 座位玩家名（座位数据里只有 id） */
function seatName(playerId) {
  const p = S && S.players.find((x) => x.id === playerId);
  return p ? p.name : '有人';
}

/** 一排牌：明牌按牌面画，暗牌统一画牌背（🂠 半暗牌：别人只有首张 + 若干牌背） */
function bjCast(shown, hiddenN) {
  let html = (shown || []).map((c) => bjCard(c)).join('');
  for (let i = 0; i < (hiddenN || 0); i++) html += bjCard(null, true);
  return html;
}

/** 一个座位的牌面；🂠 半暗牌：自己的牌全亮，别人的牌只亮首张，点数要等服务端揭开才给 */
function bjSeatRow(g, s) {
  const p = S.players.find((x) => x.id === s.playerId);
  if (!p) return '';
  const mine = s.playerId === myId;
  const shown = s.hand || [];
  const hiddenN = s.hiddenCount || 0;
  const count = s.handCount || (shown.length + hiddenN);
  // 服务端只对「自己 / 已爆牌 / 已结算」的人下发真点数，其余一律 null —— 不要在前端自己算，
  // 手里只有首张牌，算出来的是假点数。
  const v = (typeof s.value === 'number') ? s.value : null;
  const watch = !!p.jail;                  // 🔒 监狱观战座：坐着看，不参战
  // 🂡 本人手里的天然黑杰克（两张 21）：服务端已自动停牌，标一下让玩家知道不是 bug
  const myBJ = mine && !s.result && !s.bust && count === 2 && v === 21;
  let foot;
  if (g.phase === 'bet') {
    const stakeTxt = watch ? '🔒 观战（监狱中，不能下注）'
      : (s.stake != null ? `已跟注 ${fmt(s.stake)}`
        : (s.sitOut ? '本把旁观（没押）'
          : (g.stake == null && s.playerId === g.ownerId ? '待定注（桌主）' : '待跟注')));
    foot = s.away ? `${stakeTxt} · 💰 回棋盘筹钱中` : stakeTxt;
  }
  else if (watch) foot = '🔒 观战（监狱中，本把未参战）';
  else if (s.sitOut) foot = '本把观战（没下注）';
  else if (s.result) {
    // 打平走中性色（钱数常为 ¥0，染成绿/红都会误导），文案沿用已有的 push:'打平'
    const cls = s.result === 'push' ? 'mid' : (s.profit >= 0 ? 'pos' : 'neg');
    // 爆牌的座位在结算时也要报金额：原来走的是 bust 分支，只显示「25 点 · 爆牌」，
    // 反而看不到自己这一把亏了多少（别的输家都显示「输了 −¥200」）
    const label = (s.bust && s.result !== 'void') ? '爆牌' : bjResultText(s.result);
    // 🂠 结算必须**报点数**：以前这里只有「赢了 +¥200」，谁也看不出自己是 19 比 20 输的
    // 还是 18 比 21 输的（用户 2026-10-19 反馈「看不到其他人是几点」）。
    foot = `${v == null ? '' : `${v} 点 · `}${label}　<span class="${cls}">${bjSigned(s.profit)}</span>`;
  }
  else if (s.bust) foot = `${v == null ? '' : `${v} 点 · `}爆牌`;
  // 🂡 天然黑杰克：服务端会自动停牌（不用玩家点），本人这里说清楚「为什么已经停了」——
  //    对手那边服务端**不会**下发 stood（否则牌一发下来就停 = 一眼看出是黑杰克）。
  else if (myBJ) foot = `21 点 · 黑杰克（自动停牌）`;
  else if (v != null) foot = `${v} 点 · ${s.stood ? '已停牌' : '要牌中'}`;
  else foot = `${count} 张牌 · ${s.stood ? '已停牌' : '要牌中'}`;
  const isWin = s.result === 'win' || s.result === 'blackjack';
  const isPush = s.result === 'push';        // 并列最大：不打皇冠，挂个中性「打平」标
  const isBust = !!s.bust && !s.sitOut;      // 爆牌出局：牌照旧全亮，但要有「这是出局」的视觉标记
  return `
    <div class="bj-seat${mine ? ' mine' : ''}${s.away ? ' away' : ''}${s.sitOut ? ' out' : ''}${isBust ? ' bust' : ''}${isWin ? ' win' : ''}${isPush ? ' push' : ''}">
      <div class="bj-seat-head">
        <span class="bj-who">${p.emoji} ${esc(p.name)}${mine ? ' <span class="bj-tag">我</span>' : ''}${s.playerId === g.ownerId ? ' <span class="bj-tag host">桌主</span>' : ''}${isBust ? ' <span class="bj-tag bust">爆</span>' : ''}${isWin ? ' <span class="bj-tag crown">最大</span>' : ''}${isPush ? ' <span class="bj-tag push">打平</span>' : ''}${myBJ ? ' <span class="bj-tag">🂡 黑杰克</span>' : ''}${watch ? ' <span class="bj-tag watch">🔒 观战</span>' : ''}</span>
        <span class="bj-stake">${s.stake == null ? '—' : fmt(s.stake)}</span>
      </div>
      <div class="bj-row">${s.sitOut ? `<span class="bj-none">${watch ? '🔒 监狱观战中' : '👀 本把观战中'}</span>` : (bjCast(shown, hiddenN) || '<span class="bj-none">未发牌</span>')}</div>
      <div class="bj-seat-foot">${foot}</div>
    </div>`;
}

/**
 * 庄家那一条：他也是普通对手 —— 注额与全桌统一注额相同（**钱由银行出**），
 * 两张起手、16 点以下必补、17 点（含）停牌。第二张牌在要牌阶段盖着。
 * 🂠 现在连牌面都只由服务端发「第一张」：`g.dealer` 是已公开的牌，`g.dealerCount` 是总张数。
 */
function bjDealerRow(g) {
  const hand = g.dealer || [];
  const count = (typeof g.dealerCount === 'number') ? g.dealerCount : hand.length;
  const hiddenN = Math.max(0, count - hand.length);
  const v = (typeof g.dealerValue === 'number') ? g.dealerValue : null;
  const upValue = hand.length ? bjValue(hand.slice(0, 1)) : 0;
  const stake = g.stake || 0;
  let foot;
  if (g.phase === 'bet') foot = stake ? `注 ${fmt(stake)}（银行出）` : '等桌主定注再陪打';
  else if (g.phase === 'play') foot = v != null
    ? `${v} 点 · 暗牌未翻`
    : `${count} 张牌 · 明牌 ${upValue} 点`;
  else if (g.dealerResult === 'void') foot = `${v} 点 · 全场爆牌，注金退回`;
  else if (g.dealerResult === 'push') foot = `${v} 点 · 与玩家并列最大，分得 ${fmt(g.dealerTake || 0)}`;
  else if (g.dealerResult === 'win') foot = `<span class="pos">${v} 点 · 通吃 ${fmt(g.dealerTake || 0)}</span>`;
  else foot = `${v} 点 · 被玩家通吃`;
  const win = g.phase === 'result' && g.dealerResult === 'win';
  return `
    <div class="bj-seat dealer${win ? ' win' : ''}">
      <div class="bj-seat-head">
        <span class="bj-who">🏦 庄家 <span class="bj-tag host">银行</span>${win ? ' <span class="bj-tag crown">最大</span>' : ''}</span>
        <span class="bj-stake">${stake ? fmt(stake) : '—'}</span>
      </div>
      <div class="bj-row">${bjCast(hand, hiddenN) || '<span class="bj-none">未发牌</span>'}</div>
      <div class="bj-seat-foot">${foot}</div>
    </div>`;
}

function gambleHtml() {
  const g = S && S.pending;
  if (!g || g.type !== 'gamble') return '';
  const me = S.players.find((p) => p.id === myId) || null;
  // 👀 观战者：myId 是观战席 id，players 里查不到人。以前这里直接 return '' →
  //    观战者看到的是一个**空白弹窗**（「牌桌看不到」的根因）。现在给一份零资产占位，
  //    照常渲染牌桌，只在操作区把按钮换成「关闭」。服务端本来也不会给观战者发暗牌。
  const watching = !me;
  const meV = me || { money: 0, casino: { wins: 0, open: false }, jail: false };
  const seat = (g.seats || []).find((s) => s.playerId === myId) || null;
  const seated = !!seat;
  const isOwner = seat && seat.playerId === g.ownerId;
  const limit = Math.max(0, Math.floor(meV.money));   // 上限 = 当前现金，实时
  const minBet = g.minBet || 50;
  const uni = (g.stake == null ? null : g.stake);     // 本桌统一注额（null = 这一把还没人定）
  const lastStake = (g.lastStake == null ? null : g.lastStake);  // 上一把的注额：每把重定，拿它给桌主预填
  const broke = limit < minBet;                      // 现金凑不出下限 → 只能旁观筹钱
  const phaseName = g.phase === 'bet' ? '下注' : g.phase === 'play' ? '比点' : '结算';
  // 还没表态的座位（没跟注也没弃权）—— 有人挂在这儿，桌主就不能提前开牌
  const idle = g.phase === 'bet' ? (g.seats || []).filter((s) => s.stake == null && !s.sitOut) : [];
  // 🪑 入座倒计时（2026-10-20）：21 点靠「下注入座」，牌桌刚摆好这 10 秒谁都不能开牌 ——
  //    桌主要是能马上开，就等于把还没看到牌桌的人排除在外。
  const seatMs = S.gambleSeatMs || 10000;
  const seatLeft = leftMs(g.seatUntil);
  // ⏱ 入座秒数封顶到标称时长（10 秒）—— 钟差 / ceil 余量都别让它冒出 11、12
  const seatSecTxt = secLeft(g.seatUntil, S.gambleSeatMs || 10000);
  const seatOpen = g.phase === 'bet' && seatLeft > 0;
  const idleNames = idle.map((s) => seatName(s.playerId)).join('、');
  // 参战座位（已跟注）
  const readyCount = (g.seats || []).filter((s) => s.stake != null && !s.sitOut).length;
  const called = !!seat && seat.stake != null;
  // 本把底池 = 参战座位注金 + 庄家那份（银行出）
  const stakeTotal = (g.seats || []).filter((s) => s.stake != null && !s.sitOut).reduce((n, s) => n + (s.stake || 0), 0) + (uni || 0);
  const jp = (S.jackpot || { wins: 2, rounds: 3 });
  const myProg = meV.casino || { wins: 0, open: false };
  // 🔒 监狱里：能入座观战，但下注 / 跟注 / 加价一律不给（服务端也拦）
  const jailed = !!meV.jail;
  // 「离席」在两种身份下是两件事（2026-10-16 用户口径）：
  //   桌主点它 = **解散本场**，整桌一起收摊 → 文案直接叫「散场」；
  //   其他人点它 = 让出座位，下注阶段随时能再点「加入牌桌」坐回来。
  // 已下注的人一律不给 —— 注金已经扣了，中途退等于白花。
  const leaveBtn = (called) => called
    ? `<button class="btn btn-ghost" disabled title="你已经下注了，这一把得打完（想退桌等这把结算之后）">${isOwner ? '散场' : '离席'}</button>`
    : `<button class="btn btn-ghost" onclick="bjLeave()" title="${isOwner
        ? '解散本场：整桌一起收摊，其他人也一起结束'
        : '让出座位 —— 下注阶段随时能再点「加入牌桌」坐回来'}">${isOwner ? '散场' : '离席'}</button>`;

  let actions = '';
  if (g.phase === 'bet') {
    if (seated && jailed) {
      // 监狱观战座：整块下注 UI 全部收起，只留「离席 / 关闭」
      actions = `
        <div class="bj-watch">🔒 你在监狱里 —— 本桌只能观战，不能下注 / 跟注 / 加注</div>
        <div class="mc-actions">
          ${leaveBtn(false)}
          <button class="btn btn-ghost" onclick="bjClose()">关闭</button>
        </div>`;
    } else if (seated) {
      const chips = [minBet, minBet * 2, 100, 500, limit].filter((v, i, a) => v >= minBet && v <= limit && a.indexOf(v) === i);
      const ownerName = seatName(g.ownerId);
      // 定注权只归踩中游乐场的那个人（桌主）：**每一把都由他重新定**，还没定下来时别人的
      // 输入框 + 按钮一律灰掉，等桌主定完这一把的注额再「跟注」或「加价」。（服务端也拦，这里只是别让人白点。）
      const lockBet = uni == null && !isOwner;
      // 💸 现金跟不起本桌注额（别人加价加高了 / 自己中途花掉了钱）：输入框和「加价」一律灰掉，
      // 只留「回棋盘筹钱」和「本把旁观」。服务端 gambleBet 也会直接拒绝，这里只是别让人白点。
      const tooPoor = uni != null && limit < uni;
      // 「本把旁观」只在**别人把注额定下来了、自己还没跟上**时给：下过注就得把这一把打完
      const canPass = !seat.sitOut && seat.stake == null && uni != null;
      // 输入框预填：自己已表态就填自己的，否则填本把统一注额；桌主在定注时预填**上一把**的数额。
      // ⚠️ 预填值不能超过现金 —— 以前直接填 uni，跟不起的人一按「加价」就变成透支跟注。
      const prefill = seat.stake != null
        ? seat.stake
        : (uni != null
          ? Math.min(uni, limit)
          : (isOwner && lastStake ? Math.min(lastStake, limit) : ''));
      // 🎯 「加注到」的开关（2026-10-21 用户口径）：跟注有专门的「跟注」按钮，
      //    这颗按钮只负责**把全桌注额抬上去** —— 输入额没有超过当前注额就一直是灰的，
      //    只有「自己想加注」时才点得动。以前只要不比注额低就能点，点下去等于跟注，语义很含糊。
      const raiseLocked = uni != null && !(Math.floor(Number(prefill)) > uni);
      const betLocked = broke || lockBet || tooPoor;
      const betBtnLocked = betLocked || raiseLocked;
      // 操作区下方那行说明，按当前处境挑一句最贴切的（只留当下该做什么）
      let betHint;
      if (lockBet) {
        betHint = `等 <b>${esc(ownerName)}</b> 定这一把的注额 —— 定完就能跟注`
          + (broke ? `；现金只剩 ${fmt(limit)}，先点「回棋盘筹钱」凑够 <b>${fmt(minBet)}</b>` : '');
      } else if (called) {
        // 下过注的人先报自己的状态：中途花了钱（现金掉到注额以下）也得先看得见
        betHint = `已跟注 <b>${fmt(seat.stake)}</b>`
          + (seat.stake > limit
            ? `，但现金只剩 <b>${fmt(limit)}</b> —— 开牌时会被转成观战，快去筹钱`
            : ' —— 想抬注就把上面的数字改大，再点「加注到」（下过注，这一把不能旁观、也不能离席）');
      } else if (broke) {
        betHint = `现金只剩 ${fmt(limit)}，凑够 <b>${fmt(minBet)}</b> 才能下注 —— 点「回棋盘筹钱」抵押 / 拆房 / 挂牌 / 贷款都行`;
      } else if (tooPoor) {
        betHint = `本桌注额 <b>${fmt(uni)}</b>，你的现金只剩 <b>${fmt(limit)}</b> —— 跟不起就没法参战：`
          + `点「💰 回棋盘筹钱」（抵押 / 拆房 / 挂牌 / 贷款都行），或者点「本把旁观」`;
      } else if (seat.sitOut) {
        betHint = `本把观战中 —— 点「跟注 <b>${fmt(uni)}</b>」可回牌局`;
      } else if (uni == null) {
        betHint = `你是桌主 —— <b>这一把的注额由你定</b>（下限 ${fmt(minBet)}，上限 ${fmt(limit)} = 现金）`
          + (lastStake ? `；上把 <b>${fmt(lastStake)}</b> 已填好，沿用就点「定注」` : '');
      } else {
        betHint = `点「跟注 <b>${fmt(uni)}</b>」参战；想抬注就改数字点「加注到」；不押点「本把旁观」`;
      }
      actions = `
        <div class="bj-quick">本桌统一注额：<b>${uni == null
            ? (isOwner ? '这一把还没定 —— 你来定' : `这一把还没定 —— 等 ${esc(ownerName)} 定`)
            : fmt(uni)}</b>${uni == null
            ? (isOwner ? `　下限 ${fmt(minBet)} / 上限 ${fmt(limit)}` : '')
            : (tooPoor ? '　全场一致；你现金不够，先筹钱或本把旁观' : '　全场一致；跟注点「跟注」，加注就把上面的数字改大')}</div>
        <div class="bj-betrow">
          <input id="bjAmount" class="bj-input" type="number" inputmode="numeric" min="${minBet}" max="${limit}"
                 value="${prefill}" oninput="bjRaiseCheck()"
                 placeholder="${uni == null ? minBet : Math.min(uni, limit)}"${betLocked ? ' disabled' : ''}>
          <button id="bjBetBtn" class="btn btn-blue" onclick="bjBet()"${betBtnLocked ? ' disabled' : ''}>${uni == null ? '定注' : '加注到'}</button>
          ${(uni != null && !called && !tooPoor)
            ? `<button class="btn btn-primary" onclick="bjCall()">跟注 ${fmt(uni)}</button>`
            : ''}
        </div>
        ${betLocked ? '' : `<div class="bj-chips">
          ${chips.map((v) => `<button class="bj-chip" onclick="bjSetAmount(${v})">${fmt(v)}</button>`).join('')}
        </div>`}
        <div class="bj-quick">${betHint}<br>
          <span data-seathint>${seatOpen
            ? `🪑 <b>入座倒计时 <span data-seatleft>${seatSecTxt}</span> 秒</b> —— 这 ${Math.round(seatMs / 1000)} 秒<b>谁都不能开牌</b>，先跟注入座（走完之后：全员表态可提前开，${Math.round((g.ms || 90000) / 1000)} 秒到点自动开）`
            : idle.length
              ? `正在<b>等待 ${idleNames} 下注</b> —— 全员下注后可开牌，${Math.round((g.ms || 90000) / 1000)} 秒到点自动开（没下注的留座观战）`
              : `${readyCount} 家已跟注 —— 可以开牌了`}</span>
          <br>庄家陪打（同注额，银行出）：<b>全场点数最大者通吃，同点平分</b></div>
        <div class="mc-actions">
          ${isOwner
            ? (seatOpen
              ? `<button data-seatbtn class="btn btn-ghost btn-wait" disabled title="入座倒计时走完才能开牌 —— 谁都不能提前，也不能延时">⏳ 入座倒计时 <b data-seatleft>${seatSecTxt}</b> 秒</button>`
              : idle.length
                ? `<button data-seatbtn class="btn btn-ghost" disabled title="${esc(idleNames)} 还没下注 —— 全员下注后才能开牌">等待 ${idle.length} 位玩家下注</button>`
                : '<button data-seatbtn class="btn btn-primary" onclick="bjDeal()">开牌</button>')
            : ''}
          ${canPass ? '<button class="btn btn-ghost" onclick="bjPass()">本把旁观</button>' : ''}
          <button class="btn btn-blue" onclick="bjAway()">💰 回棋盘筹钱</button>
          ${leaveBtn(called)}
        </div>`;
    } else if (jailed) {
      // 🔒 监狱里还没座位：给一颗「入座观战」—— 坐进去只能看，下注 UI 不会出现
      actions = `
        <div class="mc-actions">
          <button class="btn btn-blue" onclick="bjJoin()">🔒 入座观战</button>
          <button class="btn btn-ghost" onclick="bjClose()">关闭</button>
        </div>
        <div class="bj-quick">🔒 你在监狱里 —— 可以坐下<b>观战</b>，但<b>不能下注 / 跟注 / 加注</b>（本局不参与）</div>`;
    } else {
      actions = `
        <div class="mc-actions">
          <button class="btn btn-primary" onclick="bjJoin()">加入牌桌</button>
          <button class="btn btn-ghost" onclick="bjClose()">关闭</button>
        </div>
        <div class="bj-quick">发牌后就进不去了 —— 想玩趁现在；入座跟注到本桌注额
          （${uni == null ? `下限 ${fmt(minBet)}，等桌主定` : `当前 <b>${fmt(uni)}</b>`}），
          <b>全场（含庄家）最大者通吃、同点平分</b>${seatOpen
            ? `<br>🪑 <b>入座倒计时 <span data-seatleft>${seatSecTxt}</span> 秒</b> —— 走完就能开牌了，趁现在点「加入牌桌」`
            : ''}
          <br>🂠 半暗牌：自己看自己的整手，对手只亮首张 + 张数，结算才全翻</div>`;
    }
  } else if (g.phase === 'play') {
    if (seat && jailed) {
      // 比点阶段：监狱观战座也只能看（离席：没下注，随时能走）
      actions = `<div class="bj-watch">🔒 你在监狱里 —— 只能观战，本把不参与</div>
        <div class="mc-actions">
          ${leaveBtn(false)}
          <button class="btn btn-ghost" onclick="bjClose()">关闭</button>
        </div>`;
    } else if (seat && seat.sitOut) {
      actions = `<div class="mc-actions"><button class="btn btn-ghost" onclick="bjClose()">关闭</button></div>
                 <div class="bj-quick">本把没下注，旁观中 —— 下一把可重押</div>`;
    } else if (seat && !seat.stood && !seat.bust) {
      actions = `<div class="mc-actions">
        <button class="btn btn-blue" onclick="bjHit()">要牌</button>
        <button class="btn btn-primary" onclick="bjStand()">停牌</button>
      </div>`;
    } else if (seat) {
      actions = `<div class="bj-quick">已停牌，等其他人……</div>`;
    } else {
      // 本把已经开牌、你不在座位上（自己离席 / 被摘座）→ 这一把只能看，下一把定注时能坐回来
      actions = `<div class="mc-actions"><button class="btn btn-ghost" onclick="bjClose()">关闭</button></div>
                 <div class="bj-quick">${g.round + 1 >= g.maxRounds
                   ? '本把开牌时你不在座位上 —— 这是本轮最后一把，打完就收摊'
                   : '本把开牌时你不在座位上 —— 下一把重新定注时可以再点「加入牌桌」坐回来'}</div>`;
    }
  } else {
    // 结算阶段：第 g.round 把刚打完（本桌最多 g.maxRounds 把），等桌主决定要不要再来一把
    const left = g.maxRounds - g.round;
    if (isOwner) {
      actions = `<div class="mc-actions">
        ${left > 0 ? '<button class="btn btn-primary" onclick="bjNext()">再来一把</button>' : ''}
        <button class="btn btn-ghost" onclick="bjCloseTable()">散场</button>
      </div>`;
    } else {
      // 非桌主：主按钮是「关闭窗口」（只收起面板、不退座位），「离席」降到次要位置并写清后果。
      // 以前这里唯一的按钮就是「离席」—— 玩家想关掉窗口只能点它，等于被逼着退出牌桌。
      const canLeave = !!seat && left > 0;
      actions = `<div class="mc-actions">
        <button class="btn btn-primary" onclick="bjClose()">关闭窗口</button>
        ${canLeave ? '<button class="btn btn-ghost" onclick="bjLeave()" title="让出座位：下一把不再带你（本把赢的照拿）">离席（退出下一把）</button>' : ''}
      </div>
      <div class="bj-quick">${!seat
        ? '你不在牌桌上 —— 关掉就行'
        : jailed
          ? '🔒 你在监狱里 —— 只能观战，本局不参与（下一把也还是观战）'
          : seat.sitOut
            ? '本把没下注，没输没赢 —— 下一把可重押'
            : '等桌主决定 —— 想接着玩就等着，别点「离席」（那是退桌）'}</div>`;
    }
  }

  // 👀 观战者：牌桌照常看，但所有会下注 / 要牌的按钮一律不给（服务端也会拦）。
  //    放在最后统一覆盖，省得在上面每个 phase 分支里各写一遍。
  if (watching) {
    actions = `<div class="mc-actions"><button class="btn btn-ghost" onclick="bjClose()">关闭</button></div>
      <div class="bj-quick">👀 你正在观战 —— 只能看，不能入座 / 下注 / 要牌（坐下打的人自己看自己的牌）</div>`;
  }

  // 结算横幅：把「等桌主决定 / 本轮已打完」摆在最显眼处，别让人顺手点了离席
  let notice = '';
  if (g.phase === 'result') {
    const left = g.maxRounds - g.round;
    const hostName = seatName(g.ownerId);
    if (left > 0) {
      notice = isOwner
        ? `<div class="bj-notice host">🎬 第 ${g.round}/${g.maxRounds} 把结束 —— 你来决定：<b>再来一把</b>（还剩 ${left} 把）或 <b>散场</b>；下一把注额还由你定</div>`
        : `<div class="bj-notice">🎬 第 ${g.round}/${g.maxRounds} 把结束 —— 等 <b>${esc(hostName)}</b> 决定要不要再来一把（还剩 ${left} 把）· 想接着玩别点「离席」</div>`;
    } else {
      notice = `<div class="bj-notice">🏁 本轮 ${g.maxRounds} 把已全部打完 —— 等 <b>${esc(hostName)}</b> 散场</div>`;
    }
  }

  return `
    <div class="bj-wrap">
      <h3 class="bj-title">🎡 游乐场 · 21 点</h3>
      <div class="bj-meta">
        第 ${Math.min(g.round + 1, g.maxRounds)} / ${g.maxRounds} 把 · ${phaseName}阶段
        　·　<span id="bjTimerText">--</span>
      </div>
      <div class="bj-timerrow">
        <div class="bj-timer"><span id="bjTimerFill"></span></div>
        ${seated && g.phase === 'bet' && !jailed
          ? `<button class="bj-extend" onclick="bjExtend()" title="下注倒计时 +${Math.round((S.gambleExtendMs || 30000) / 1000)} 秒（可反复点）">延时</button>`
          : ''}
      </div>
      <div class="bj-dealer">
        <div class="bj-label">${g.phase === 'bet' ? '待下注' : (g.phase === 'play' ? '本把底池' : '上把底池')}</div>
        <div class="bj-pot-num">${fmt(stakeTotal)}</div>
        <div class="bj-none">注金合计${uni ? ` · 含庄家 ${fmt(uni)}（银行出）` : ''} · 全场最大者通吃</div>
      </div>
      <div class="bj-seats">
        ${bjDealerRow(g)}
        ${(g.seats || []).map((s) => bjSeatRow(g, s)).join('')}
      </div>
      <div class="bj-meta">🎡 奖池 ${fmt(S.pot)}　·　${watching ? '👀 观战中' : `我的现金 ${fmt(meV.money)}`}</div>
      <div class="bj-meta">${myProg.open
        ? `领奖：本次踩中已赢 <b>${myProg.wins}/${jp.wins}</b> 把 · 本桌赢够 ${jp.wins} 把领走全部奖池（最多 ${jp.rounds} 把）`
        : `领奖：本次还没踩中游乐场 —— 踩中后从 0 重新数，赢 ${jp.wins} 把领走全部奖池`}
        <span class="bj-none">（通吃 / 黑杰克 / 打平 都算一把；只有踩中的人有资格领）</span></div>
      ${notice}
      ${actions}
    </div>`;
}

function bjJoin() { gambleLeft = false; socket.emit('gamble:join'); }
function bjDeal() { socket.emit('gamble:deal'); }
function bjHit() { socket.emit('gamble:hit'); }
function bjStand() { socket.emit('gamble:stand'); }
function bjNext() { socket.emit('gamble:next'); }
/**
 * 离席（服务端规矩，2026-10-16 用户口径）：
 * - **桌主点它 = 解散本场**，整桌一起收摊（按钮文案直接叫「散场」）；
 * - 其他人点它 = 让出座位 —— 下注阶段随时能再点「加入牌桌」坐回来。
 * 前端这里顺手收起面板、把回桌的口子留好（gambleLeft → 右下角浮标常驻），
 * 免得出现「手滑点一下就再也找不到回牌桌的入口」。
 */
function bjLeave() {
  gambleLeft = true;                 // 这一场是我自己离席的 → 浮标常驻，随时能坐回去
  gambleDismissed = true;            // 收起面板（别让「加入牌桌」立刻弹回来糊脸），改由浮标常驻
  gambleOpen = false;
  stopBjTicker();
  closeModal();
  socket.emit('gamble:leave');
  renderBackTableFab();
}
function bjCloseTable() { socket.emit('gamble:close'); }
/** 下注阶段延时：全桌共享一条倒计时，在座的谁点都给大家 +30 秒（服务端校验） */
function bjExtend() { socket.emit('gamble:extend'); }
function bjSetAmount(v) {
  const inp = document.getElementById('bjAmount');
  if (inp) { inp.value = v; inp.focus(); bjRaiseCheck(); }
}
/**
 * 「加注到」按钮的实时开关：**只有输入额 > 本桌当前注额**时才亮。
 * · 跟注走专门的「跟注 ¥X」按钮，这颗按钮只干「把全桌注额抬上去」这一件事；
 * · 所以填了个跟注数（或者干脆没填 / 填小了）就该是灰的 —— 以前它能点，
 *   点下去实际上是跟注，玩家分不清「跟注」和「加注到」的区别（2026-10-21 用户口径）；
 * · 只改 disabled，绝不重绘弹窗 —— 重绘会把输入框里的数字和焦点一起冲掉。
 * 「定注」阶段（uni == null，桌主定这一把的注额）不归这里管，交给服务端夹下限。
 */
function bjRaiseCheck() {
  const g = S && S.pending;
  const inp = document.getElementById('bjAmount');
  const btn = document.getElementById('bjBetBtn');
  if (!g || g.type !== 'gamble' || g.phase !== 'bet' || !inp || !btn) return;
  if (inp.disabled) return;          // 整块下注 UI 被锁（没定注 / 跟不起 / 监狱）→ 不许被解锁
  const uni = (g.stake == null ? null : g.stake);
  if (uni == null) return;
  const v = Math.floor(Number(inp.value));
  const ok = Number.isFinite(v) && v > uni;
  btn.disabled = !ok;
  btn.title = ok
    ? `把全桌注额抬到 ¥${v} —— 其他人要重新跟注`
    : `加注要把数量填到超过当前注额 ¥${uni}；只想跟注就点旁边的「跟注」`;
}
/** 跟注：把注额跟到本桌统一注额（全桌必须一致） */
function bjCall() {
  const g = S && S.pending;
  if (g && g.type === 'gamble' && g.stake != null) socket.emit('gamble:bet', g.stake);
}
/** 本把旁观（不押）：也是给「跟不起加价」的人一条明路，否则桌主永远开不了牌 */
function bjPass() { socket.emit('gamble:pass'); }
function bjBet() {
  const inp = document.getElementById('bjAmount');
  const v = inp ? Number(inp.value) : 0;
  socket.emit('gamble:bet', Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
}
function bjClose() { gambleDismissed = true; gambleOpen = false; stopBjTicker(); closeModal(); renderBackTableFab(); }

/**
 * 「回棋盘筹钱」：把 21 点弹窗收起来，回主界面去抵押 / 拆房 / 挂牌 / 贷款。
 * 倒计时统一：不另开窗口，浮标上显示的就是当前下注倒计时（90 秒一条线）；
 * 筹钱动作（抵押 / 拆房 / 挂牌 / 贷款）**不会**让这条倒计时重新计时 ——
 * 服务端只在开桌 / 下一把各挂一次，前端只是照 deadline 画，所以显示不会跳。
 * 这不是「离席」——离席是把座位让出去，这一步是临时走开。
 */
function bjAway() {
  socket.emit('gamble:away', true);
  gambleAway = true;
  gambleOpen = false;
  stopBjTicker();
  closeModal();
  toast('💰 回棋盘筹钱：抵押 / 拆房 / 挂牌在「玩家资产」，贷款点顶栏 🏦。筹好点右下角「🎡 回牌桌」', 'gold');
  renderBackTableFab();
}

/** 从主界面回到牌桌 */
function backToTable() {
  // ♠ pick 阶段（桌主正在定买入）：浮标回来的就是定买入界面，不是选择界面
  if (S && S.pending && S.pending.type === 'pick') {
    if (S.pending.ownerId === myId && pickPoker) {
      pickAway = false;
      casinoKind = 'pick';
      closeModal();
      openPokerBuyIn();
      renderBackTableFab();
    }
    return;
  }
  if (!(S && S.pending && S.pending.type === 'gamble')) {
    // ♠ 德州牌桌：点浮标 = 把面板顶回来（前端已无「回棋盘筹钱」入口，
    // 这里仍发一次 away=false 只是清服务端可能残留的标记）。
    if (S && S.pending && S.pending.type === 'poker') {
      socket.emit('poker:away', false);
      pokerDismissed = false;
      casinoKind = null;
      closeModal();
      maybePoker();
      renderBackTableFab();
    }
    return;
  }
  socket.emit('gamble:away', false);
  gambleAway = false;
  gambleDismissed = false;
  closeModal();
  gambleOpen = false;
  maybeGamble();
  renderBackTableFab();
}

/**
 * 🎡 进游乐场：从棋盘左上角那格进来（2026-10-19）
 * 只有踩中游乐场的人会自动弹牌桌；其他人一旦把弹窗关掉、或点过「回棋盘筹钱」，
 * 右下角浮标在「没座位 + 主动关过」时是不显示的 —— 那就彻底回不来了。
 * 所以这里做常驻兜底：**一律把 dismissed / away 状态复位并把牌桌面板顶回来**，
 * 服务端那边也顺手解除 away（在座的座位一直留着，回来接着打）。
 */
function enterCasino() {
  const g = S && S.pending;
  if (!g || S.phase !== 'playing') return false;
  if (g.type === 'gamble') {
    socket.emit('gamble:away', false);
    gambleAway = false;
    gambleDismissed = false;
    closeModal();
    gambleOpen = false;
    maybeGamble();
    renderBackTableFab();
    return true;
  }
  if (g.type === 'poker') {
    socket.emit('poker:away', false);   // 清服务端可能残留的 away 标记（前端已无 away 入口）
    pokerDismissed = false;
    closeModal();
    casinoKind = null;
    maybePoker();
    renderBackTableFab();
    return true;
  }
  return false;      // 挑项目那一步还没成型：桌主自己由 maybePick 弹，别人看说明弹窗就够了
}
/* =========================================================
   🎡 游乐场 · 选项目  /  ♠ 德州扑克（前端）
   规则、发牌、结算全在服务端；这里只画牌面、摆按钮。
   ⚠️ 这两个弹窗都是 openModalLive（跟随 state 重绘）——**里面不能放输入框**，
      加注一律用快捷档位按钮，输入框会被下一次重绘冲掉（项目既有约定）。
   ========================================================= */

/** 当前弹窗属于哪种游乐场内容：'pick' | 'gamble' | 'poker' | null */
let casinoKind = null;
/** 选项目窗口「回棋盘筹钱」：期间不自动把选项目面板顶回来，回桌点左上角 🎡 游乐场格 / 右下角浮标 */
let pickAway = false;
/** 桌主在 pick 阶段已经点过「德州扑克」（正在定买入）：此后点游乐场格/浮标都直接回定买入，不再回选择界面 */
let pickPoker = false;
let pokerDismissed = false;
let pokerTicker = null;
/** 入座倒计时归零那一下只翻一次（key = 桌号:手号），别每 250ms 重绘一遍 */
let pkSeatFlip = null;
/** 玩家正在拖的「加注到多少」（本轮最终要投的总额）：弹窗重绘时靠它恢复滑块，不会被刷回默认值 */
let pkBetDraft = null;

function stopPokerTicker() { if (pokerTicker) { clearInterval(pokerTicker); pokerTicker = null; } }

function startPokerTicker() {
  stopPokerTicker();
  const g = S && S.pending;
  if (!g || g.type !== 'poker' || !g.deadline) return;
  const total = g.ms || 25000;
  const tick = () => {
    const fill = document.getElementById('pkTimerFill');
    const txt = document.getElementById('pkTimerText');
    if (!fill || !txt) { stopPokerTicker(); return; }
    const left = Math.min(total, leftMs(g.deadline));   // ⏱ 服务端时钟 + 封顶
    txt.textContent = `${Math.ceil(left / 1000)} 秒`;
    fill.style.width = Math.max(0, Math.min(100, (left / total) * 100)) + '%';
    fill.classList.toggle('low', left <= 8000);
    // 🎬 开局等待阶段：桌主按钮上挂两个数字 ——
    //    [data-pkseat] = 入座窗口（10 秒硬线，不可提前）；[data-pkleft] = 真实开手时刻（有人在定买入时会顺延）
    document.querySelectorAll('[data-pkleft]').forEach((el) => {
      el.textContent = String(Math.ceil(left / 1000));
    });
    if (g.seatUntil) {
      const seatSec = String(secLeft(g.seatUntil, (S.poker && S.poker.seatMs) || 10000));
      document.querySelectorAll('[data-pkseat]').forEach((el) => { el.textContent = seatSec; });
    }
    // 💰 「继续入座 · 剩 N 秒」按钮上的买入窗剩余（去筹钱回来的人看这个；窗口可延时，不封顶）
    if (g.buyInPending && g.buyInPending[myId]) {
      const buySec = String(Math.ceil(leftMs(g.buyInPending[myId]) / 1000));
      document.querySelectorAll('[data-pkbuy]').forEach((el) => { el.textContent = buySec; });
    }
    // 🎬 确认窗倒计时（说明行里的数字；到点服务端会推 state 发牌 / 回结算，无需前端翻转）
    if (g.phase === 'confirm' && g.confirmUntil) {
      const cSec = String(secLeft(g.confirmUntil, (S.poker && S.poker.confirmMs) || 10000));
      document.querySelectorAll('[data-pkconfirm]').forEach((el) => { el.textContent = cSec; });
    }
    // 🎬 入座倒计时归零：解锁桌主的「♠ 开始第 1 手」（别人的入座不受这 10 秒限制，无需翻）
    const flipKey = g.seatUntil ? `${g.tid || 0}:${g.handNo || 0}` : null;
    if (flipKey && pkSeatFlip !== flipKey && g.phase === 'ready' && srvNow() >= g.seatUntil) {
      pkSeatFlip = flipKey;
      if (!refreshLiveModal()) flipPokerStartUi();
      return;   // 重绘换掉了计时条元素，这一拍到此为止（refreshLiveModal 会自己重挂 ticker）
    }
    if (left <= 0) stopPokerTicker();
  };
  pokerTicker = setInterval(tick, 250);
  tick();
}

function pickCasino(kind) {
  // 德扑要先定买入上限 —— 走普通 openModal（openModalLive 会跟着 state 重绘，输入框会被冲掉）
  if (kind === 'poker') return openPokerBuyIn();
  socket.emit('casino:pick', 'blackjack');
}
window.pickCasino = pickCasino;

/** 开德扑桌前让桌主定「本桌买入上限」：全桌都不得超过它，系统上限按轮次分档 */
function openPokerBuyIn() {
  const g = S && S.pending;
  if (!g || g.type !== 'pick') return;
  // 记住「已经选了德扑」：之后无论点左上角游乐场格还是右下角浮标，都直接回这个定买入界面，
  // 不再让人在 21 点 / 德扑的选择页和定买入之间来回绕（2026-10-19 用户反馈）。
  pickPoker = true;
  casinoKind = 'pick';        // 让 maybePick 知道「pick 弹窗已经在屏幕上」，别拿选择面板把它顶掉
  const me = (S.players || []).find((x) => x.id === myId) || {};
  const money = Math.max(0, me.money || 0);
  const sysCap = g.pokerSysCap;                       // null = 第 21 轮起，无上限
  const maxCap = sysCap == null ? money : Math.min(sysCap, money);
  const prefill = Math.min(maxCap, sysCap == null ? 1000 : sysCap);
  const chips = [100, 300, 500, 1000, 2000, 3000].filter((v) => v <= maxCap);
  // 💰 桌主买入下限 = 5BB：别人的买入上限 = 你实付额，你只买 ¥30 全桌就都只能 ¥30（服务端也拦）
  const minHostBuy = (S.poker && S.poker.minBuyIn) || 100;
  const tooPoor = money < minHostBuy;
  openModal(`
    <div class="bj-wrap">
      <h3 class="bj-title">♠ 开一张德州扑克桌</h3>
      <div class="bj-meta">小盲 ${fmt(g.sb || 10)} / 大盲 ${fmt(g.bb || 20)}　每桌 3 手　·　<span id="pkBuyTimerText">--</span></div>
      <div class="bj-timerrow">
        <div class="bj-timer"><span id="pkBuyTimerFill"></span></div>
        <button class="bj-extend" onclick="pkExtend()" title="选项目窗口 +30 秒（可反复点）—— 不延时的话倒计时走完会自动开成 21 点">延时</button>
      </div>
      <div class="bj-quick">${sysCap == null
        ? '⚠️ 第 21 轮起系统不设上限 —— <b>留空即无上限</b>，全押可能一手归零'
        : `本轮系统上限 <b>${fmt(sysCap)}</b> —— 你定的买入不得超过它`}</div>
      <div class="bj-betrow">
        <input id="pkBuyIn" class="bj-input" type="number" inputmode="numeric" min="${minHostBuy}" max="${maxCap}"
               value="${prefill}" placeholder="${sysCap == null ? '留空 = 无上限' : fmt(maxCap)}"${tooPoor ? ' disabled' : ''}>
        <button class="btn btn-blue" onclick="pkConfirmBuyIn()"${tooPoor ? ' disabled' : ''}>开桌</button>
      </div>
      ${tooPoor ? `<div class="bj-quick">💰 现金 ${fmt(money)} 不足 <b>${fmt(minHostBuy)}</b>（5BB）—— 开不了德扑桌；
        点下面「回棋盘筹钱」抵押 / 拆房 / 挂牌凑够再来（不筹的话倒计时到点会自动开 21 点）</div>` : ''}
      ${chips.length ? `<div class="bj-chips">
        ${chips.map((v) => `<button class="bj-chip" onclick="pkSetBuyIn(${v})">${fmt(v)}</button>`).join('')}
      </div>` : ''}
      <div class="bj-quick">买入 = 带上桌的钱，<b>全桌都不得超过这个数</b>。<br>
        输光不补码 —— 但身上的钱还在，照常收租 / 盖房 / 抵押。</div>
      <div class="mc-actions">
        <button class="btn btn-blue" onclick="pkBuyInAway()"
          title="收起这个窗口去抵押 / 拆房 / 挂牌 / 贷款；选项目的倒计时会继续（顺便帮你续 30 秒），回来点右下角「♠ 回牌桌」浮标或左上角 🎡 游乐场格">💰 回棋盘筹钱</button>
      </div>
    </div>`, { locked: true });   // 🔒 点空白不关闭：误触会丢掉填了一半的买入，要离开只能按「回棋盘筹钱」
  startPickTicker();    // 普通弹窗不跟随重绘 → 自己挂 ticker，延时后 state 推送更新 S，ticker 动态读新 deadline
}

/** 定买入窗口的「回棋盘筹钱」：窗口收起、牌桌与倒计时都留着，回来点右下角浮标 / 左上角 🎡 游乐场格 */
function pkBuyInAway() {
  pickAway = true;
  casinoKind = null;
  socket.emit('poker:extend');    // 回棋盘筹钱要时间：顺手把选项目窗口续 30 秒
  closeModal();
  renderBackTableFab();           // 右下角浮标（♠ 回牌桌 + 倒计时）—— 对齐 21 点/德扑的筹钱手势
  toast('💰 回棋盘筹钱 —— 牌桌还留着（倒计时继续），回来点右下角「♠ 回牌桌」', 'gold');
}

function pkSetBuyIn(v) { const el = document.getElementById('pkBuyIn'); if (el) el.value = v; }

/** 定买入弹窗的倒计时条：普通弹窗不跟随重绘，ticker 动态读 S.pending（延时后 state 推送更新 S，这里就跟着走） */
let pickTicker = null;
function stopPickTicker() { if (pickTicker) { clearInterval(pickTicker); pickTicker = null; } }
function startPickTicker() {
  stopPickTicker();
  const tick = () => {
    const fill = document.getElementById('pkBuyTimerFill');
    const txt = document.getElementById('pkBuyTimerText');
    if (!fill || !txt) { stopPickTicker(); return; }      // 弹窗被顶掉/关掉 → 自动停
    const g = S && S.pending;
    if (!g || g.type !== 'pick' || !g.deadline) { stopPickTicker(); return; }
    const total = Math.max(1, g.ms || 30000);
    const left = Math.min(total, leftMs(g.deadline));    // ⏱ 服务端时钟 + 封顶
    fill.style.width = Math.max(0, Math.min(100, (left / total) * 100)) + '%';
    fill.classList.toggle('low', left <= 8000);
    txt.textContent = `${Math.ceil(left / 1000)} 秒`;
  };
  pickTicker = setInterval(tick, 250);
  tick();
}
function pkConfirmBuyIn() {
  const el = document.getElementById('pkBuyIn');
  const raw = el ? String(el.value).trim() : '';
  const minHostBuy = (S && S.poker && S.poker.minBuyIn) || 100;
  socket.emit('casino:pick', 'poker', raw === '' ? null : Math.max(minHostBuy, Math.floor(Number(raw) || 0)));
}
window.pkSetBuyIn = pkSetBuyIn;
window.pkConfirmBuyIn = pkConfirmBuyIn;

/** 选项目弹窗：踩中游乐场的人挑 21 点还是德州 */
function pickHtml() {
  const g = S && S.pending;
  if (!g || g.type !== 'pick') return '';
  const mine = g.ownerId === myId;
  const pot = S ? S.pot : 0;
  return `
    <div class="bj-wrap">
      <h3 class="bj-title">🎡 游乐场 · 挑个项目</h3>
      <div class="bj-meta">当前奖池 <b>${fmt(pot)}</b> · 每桌 3 局，赢 <b>2</b> 局领走全部奖池</div>
      ${mine ? `
        <div class="pk-pick">
          <button class="pk-pick-card" onclick="pickCasino('blackjack')">
            <span class="pk-pick-ico">🎡</span>
            <b>21 点</b>
            <span class="pk-pick-sub">庄家陪打 · 全场比点数<br>¥50 起押</span>
          </button>
          <button class="pk-pick-card" onclick="pickCasino('poker')">
            <span class="pk-pick-ico">♠</span>
            <b>德州扑克</b>
            <span class="pk-pick-sub">小盲 ${fmt(g.sb || 10)} / 大盲 ${fmt(g.bb || 20)}<br>桌主定买入，全桌不得超过</span>
          </button>
        </div>
        <div class="bj-quick">没选的话，倒计时结束自动开 21 点</div>`
      : `<div class="bj-quick">等 <b>${esc(seatName(g.ownerId))}</b> 挑项目……
         <button class="bj-extend" onclick="pkExtend()" title="选项目窗口 +30 秒（可反复点）">延时</button></div>`}
    </div>`;
}

function pkAct(a) { socket.emit('poker:' + a); }
function pkRaise(to) { socket.emit('poker:raise', Math.floor(Number(to) || 0)); }
function pkExtend() { socket.emit('poker:extend'); }
/** 输入加注额度：只记草稿，不触发弹窗重绘 */
function pkDraft(v) {
  const n = Number(v);
  pkBetDraft = Number.isFinite(n) ? Math.floor(n) : null;
}
/**
 * 提交加注额度。服务端还会校验一次，这里先按输入框的 min/max 夹好，
 * 免得把空值 / 越界值直接发过去只换来一句 toast。
 */
function pkRaiseDraft() {
  const el = document.getElementById('pkRaiseInput');
  if (!el) return;
  const min = Number(el.min) || 0;
  const max = Number(el.max) || 0;
  let v = Number(el.value);
  if (!Number.isFinite(v)) v = min;
  v = Math.max(min, Math.min(max, Math.floor(v)));
  socket.emit('poker:raise', v);
  pkBetDraft = null;
}
function pkNext() { socket.emit('poker:next'); }
/** 🎬 桌主「♠ 开始第 1 手」（2026-10-20 改版）：入座倒计时（10 秒）走完之后才可点；
 *  之前点了服务端只会回一句「还剩 N 秒」。 */
function pkBegin() { pokerDismissed = false; socket.emit('poker:begin'); }
/**
 * 🎬 入座倒计时归零那一刻：桌主的按钮从「⏳ 不可提前」换成可点的「♠ 开始第 1 手」。
 * 服务端这一拍**不会**推 state（兜底定时器挂在 seatUntil + POKER_START_WAIT_MS），
 * 所以必须由 ticker 自己翻，否则按钮要傻等到下一次 state 才亮。
 * ✅ 优先整屏重绘（hint 文案一起换）；重绘给输入框让路时就地改按钮，至少按钮得亮。
 */
function flipPokerStartUi() {
  const btn = document.querySelector('[data-pkstart]');
  if (!btn) return;
  btn.classList.remove('btn-ghost', 'btn-wait');
  btn.classList.add('btn-blue');
  btn.disabled = false;
  btn.removeAttribute('disabled');
  btn.setAttribute('onclick', 'pkBegin()');
  btn.removeAttribute('data-pkseat');
  btn.textContent = '♠ 开始第 1 手';
  btn.title = '点下去开 10 秒确认窗 —— 其他人各自选参战 / 观战，倒计时结束按各人状态发牌';
}
/** 🪙 别人点「入座」→ 先弹「定买入」窗（上限 = 桌主实付额），定完才真正坐下扣钱 */
let joinBuyOpen = false;        // 定买入窗开着（普通弹窗，别被 live 重绘顶掉）
let joinBuyUntil = 0;           // 本地倒计时终点（对齐服务端 POKER_BUYIN_MS）
let joinTicker = null;
function stopJoinTicker() { if (joinTicker) { clearInterval(joinTicker); joinTicker = null; } }
function startJoinTicker() {
  stopJoinTicker();
  // ⏳ 满格时长取「历史最大窗口」：点了延时窗口变长，进度条重新满格往前走，不会一上来就画半截
  const total = Math.max((S && S.poker && S.poker.buyInMs) || 20000, Math.max(0, leftMs(joinBuyUntil)));
  const tick = () => {
    const fill = document.getElementById('pkJoinTimerFill');
    const txt = document.getElementById('pkJoinTimerText');
    if (!fill || !txt) { stopJoinTicker(); return; }
    const left = leftMs(joinBuyUntil);                  // ⏱ 服务端时钟（joinBuyUntil 也按它算）
    fill.style.width = Math.max(0, Math.min(100, (left / total) * 100)) + '%';
    fill.classList.toggle('low', left <= 5000);
    txt.textContent = `${Math.ceil(left / 1000)} 秒`;
    if (left <= 0) {              // 到点没定 = 放弃入座（服务端同步清标记，一分钱不扣）
      stopJoinTicker();
      joinBuyOpen = false;
      closeModal();
    }
  };
  joinTicker = setInterval(tick, 250);
  tick();
}
/** 我的买入区间：下限 5BB，上限 = min(身上现金, 桌主实付额) */
function pkBuyRange() {
  const g = S && S.pending;
  const me = (S.players || []).find((x) => x.id === myId) || {};
  const cash = Math.max(0, Math.floor(me.money || 0));
  const minBuy = (S.poker && S.poker.minBuyIn) || 100;
  const hostBuyIn = g && g.hostBuyIn != null ? g.hostBuyIn : null;
  const maxBuy = Math.floor(Math.min(cash, hostBuyIn == null ? cash : hostBuyIn));
  // 🔁 离席时带走的筹码：回来时按这份额度默认买入（服务端 pokerView 只给本人这一份）
  const rejoinBuyIn = Math.floor((S && S.pending && S.pending.rejoinBuyIn) || 0);
  return { cash, minBuy, maxBuy, hostBuyIn, rejoinBuyIn };
}
/** 👀 监狱里只能观战：直接入座（不弹买入窗、不划钱，服务端强制挂观战席） */
function pkWatch() {
  pokerDismissed = false;
  socket.emit('poker:join');
}
function pkJoinOpen() {
  pokerDismissed = false;
  const g = S && S.pending;
  if (!g || g.type !== 'poker') return;
  const me = (S.players || []).find((x) => x.id === myId) || {};
  // 🔒 监狱里不弹买入窗（2026-10-19）：直接走「入座观战」
  if (me.jail) return pkWatch();
  const { cash, minBuy, maxBuy, hostBuyIn, rejoinBuyIn } = pkBuyRange();
  // 🔁 离席回来的人不算「迟到」：带着自己那份筹码接着打（2026-10-20 四改）
  const back = Math.min(rejoinBuyIn, maxBuy);
  // ⏳ 买入已截止就不该弹窗（2026-10-19 用户要求）：第 1 手一开始 / 打完都不再收新玩家，
  //    旧实现是先弹「入座·定买入」、填完才被服务端 toast 拒绝。离席回来的人例外。
  if (((g.handNo || 0) >= 1 && back <= 0) || (g.phase !== 'ready' && g.phase !== 'result' && g.phase !== 'confirm')) {
    return toast('这桌的买入已经截止 —— 要打等下一桌再来', 'warn');
  }
  const defBuy = back > 0 ? back : maxBuy;
  if (maxBuy < minBuy) {
    return toast(`💰 现金 ${fmt(cash)} 不够门槛 ${fmt(minBuy)}（5BB）—— 先回棋盘筹钱再来入座`, 'warn');
  }
  socket.emit('poker:buyin');          // 挂「正在定买入」标记（服务端据此让牌桌等他）
  joinBuyOpen = true;
  const buyMs = (S.poker && S.poker.buyInMs) || 20000;
  const extendMs = (S.poker && S.poker.extendMs) || 30000;   // 点一次「延时」加多少（与服务端同一常量）
  // 🪙 买入窗是**独立**的 20 秒（2026-10-20 用户要求）：不再被 10 秒入座窗口压短 ——
  //    服务端同一口径计时；钱不够点「回棋盘筹钱」+30 秒（发牌时刻跟着顺延）。
  //    💰 已经在买入流程里的人（回去筹钱后又回来）沿用服务端剩下的时间，不重新满格。
  const mineUntil = (g.buyInPending || {})[myId] || 0;
  // ⚠️ joinBuyUntil 统一按**服务端时钟**记（mineUntil 就是服务端的绝对时刻），别混用本机 Date.now()
  joinBuyUntil = mineUntil > srvNow() ? mineUntil : srvNow() + buyMs;
  const chips = [100, 200, 300, 500, 1000, 2000, 3000, maxBuy]
    .filter((v, i, a) => v >= minBuy && v <= maxBuy && a.indexOf(v) === i);
  openModal(`
    <div class="bj-wrap">
      <h3 class="bj-title">♠ ${back > 0 ? '回到牌桌 · 定买入' : '入座 · 定买入'}</h3>
      <div class="bj-meta">小盲 ${fmt(g.sb || 10)} / 大盲 ${fmt(g.bb || 20)}　·　桌主买入 ${hostBuyIn == null ? '无上限' : fmt(hostBuyIn)}</div>
      <div class="bj-timerrow">
        <div class="bj-timer"><span id="pkJoinTimerFill"></span></div>
        <span id="pkJoinTimerText" style="min-width:46px;text-align:right;font-size:12px;font-variant-numeric:tabular-nums;color:var(--color-text-secondary)">--</span>
        <button class="bj-extend" onclick="pkJoinExtend()" title="买入窗 +${Math.round(extendMs / 1000)} 秒（可反复点）—— 钱不够就靠它争取时间回棋盘抵押 / 拆房 / 挂牌筹钱，牌桌会等你">延时</button>
      </div>
      <div class="bj-quick">${back > 0 ? `接着你离席时带走的 <b>${fmt(back)}</b> 打（可以改）` : `买入 <b>${fmt(minBuy)}</b> ~ <b>${fmt(maxBuy)}</b> —— 买多少你自己定`}；
        上限 = 桌主买入 <b>${fmt(maxBuy)}</b>，填多了自动按上限算；<b>钱不够就点「延时」</b>回棋盘筹钱</div>
      <div class="bj-betrow">
        <input id="pkJoinBuyIn" class="bj-input" type="number" inputmode="numeric"
               min="${minBuy}" max="${maxBuy}" value="${defBuy}" oninput="pkJoinTip()">
        <button class="btn btn-blue" onclick="pkJoinConfirm()">入座</button>
      </div>
      <div class="bj-chips">${chips.map((v) => `<button class="bj-chip" onclick="pkJoinSet(${v})">${fmt(v)}</button>`).join('')}</div>
      <div class="bj-quick">买入 = 带上桌的钱，<b>输完不补码</b><br>
        <span id="pkJoinSplit">桌上 <b>${fmt(defBuy)}</b> · 身上留 <b>${fmt(Math.max(0, cash - defBuy))}</b></span></div>
      <div class="mc-actions">
        <button class="btn btn-blue" onclick="pkJoinAway()" title="收起面板回棋盘抵押 / 拆房 / 挂牌筹钱 —— 牌桌会等你，回来从浮标点「继续入座」确认（不点「延时」也能随时回来，只要买入窗还没到点）">💰 回棋盘筹钱</button>
        <button class="btn btn-ghost" onclick="pkJoinCancel()">👀 先看看（不入座）</button>
      </div>
    </div>`, { locked: true });
  startJoinTicker();
}
function pkJoinSet(v) {
  const el = document.getElementById('pkJoinBuyIn');
  if (el) el.value = v;
  pkJoinTip();
}
/** 输入框旁边实时算「桌上多少 / 身上留多少」——买多买少心里有数 */
function pkJoinTip() {
  const el = document.getElementById('pkJoinBuyIn');
  const tip = document.getElementById('pkJoinSplit');
  if (!el || !tip) return;
  const { cash, maxBuy } = pkBuyRange();
  let v = Math.floor(Number(el.value));
  if (!Number.isFinite(v)) v = 0;
  // 🪙 填超桌主买入 → 自动压到上限，输入框跟着回填（2026-10-20 四改，用户口径：自动调整，不报错）
  if (v > maxBuy) { v = maxBuy; el.value = String(maxBuy); }
  v = Math.max(0, Math.min(v, cash));
  tip.innerHTML = `桌上 <b>${fmt(v)}</b> · 身上留 <b>${fmt(Math.max(0, cash - v))}</b>`;
}
function pkJoinConfirm() {
  const el = document.getElementById('pkJoinBuyIn');
  const { minBuy, maxBuy } = pkBuyRange();
  const raw = el ? String(el.value).trim() : '';
  let v = raw === '' ? maxBuy : Math.floor(Number(raw));   // 留空 = 按上限买（和输入框默认值一致）
  if (!Number.isFinite(v)) v = maxBuy;
  v = Math.max(minBuy, Math.min(maxBuy, v));
  joinBuyOpen = false;
  stopJoinTicker();
  socket.emit('poker:join', v);
  closeModal();
}
function pkJoinCancel() {
  const wasOpen = joinBuyOpen;
  joinBuyOpen = false;
  stopJoinTicker();
  if (wasOpen) socket.emit('poker:buyin:cancel');   // 撤掉等待标记 → 开局回落到桌主兜底那条线
  closeModal();
}
/**
 * 🪙 买入窗延时：给自己 +30 秒回棋盘筹钱（服务端同一个 POKER_EXTEND_MS）。
 * 弹窗可以关掉去抵押 / 拆房 / 挂牌，**别点「先看看」**（那个是撤掉等待标记 = 放弃这次入座）；
 * 关掉弹窗后从右下角浮标 / 游乐场格回来还能继续确认买入。
 */
function pkJoinExtend() {
  const ext = (S && S.poker && S.poker.extendMs) || 30000;
  joinBuyUntil = Math.max(joinBuyUntil, srvNow()) + ext;
  socket.emit('poker:extend');
  startJoinTicker();
}
/**
 * 💰 回棋盘筹钱（**不放弃**这次入座）：买入窗 +30 秒后收起弹窗和牌桌面板，
 * 服务端那份买入标记保留 → 牌桌会等我回来确认；筹够了从右下角浮标回桌，
 * 点「♠ 继续入座 · 剩 N 秒」就能接着定。
 * ⚠️ 与「👀 先看看」的区别：那个会 emit poker:buyin:cancel（真放弃），这个不会。
 */
function pkJoinAway() {
  pkJoinExtend();
  joinBuyOpen = false;
  stopJoinTicker();
  pokerDismissed = true;
  casinoKind = null;
  stopPokerTicker();
  closeModal();
  renderBackTableFab();
  toast('💰 回棋盘抵押 / 拆房筹钱 —— 牌桌在等你，筹够了从右下角浮标点「继续入座」', 'gold');
}
/** 🔁 离席回来：带上离席时那份筹码一键回到牌桌（不弹买入窗、不用等 20 秒）
 *  额度 = min(离席时带回的, 身上现金, 桌主买入)；想换额度走「改额度」→ pkJoinOpen。 */
function pkRejoin() {
  const { maxBuy, rejoinBuyIn } = pkBuyRange();
  const back = Math.floor(Math.min(rejoinBuyIn, maxBuy));
  if (back <= 0) return pkJoinOpen();
  pokerDismissed = false;
  socket.emit('poker:join', back);
}
/** 老入口（旧 onclick / 历史代码）：直接走新的定买入流程 */
function pkJoin() { pkJoinOpen(); }
window.pkJoinOpen = pkJoinOpen; window.pkJoinSet = pkJoinSet; window.pkJoinTip = pkJoinTip;
window.pkRejoin = pkRejoin;
window.pkJoinConfirm = pkJoinConfirm; window.pkJoinCancel = pkJoinCancel;
window.pkJoinExtend = pkJoinExtend; window.pkJoinAway = pkJoinAway;
window.pkWatch = pkWatch;
/** 本手观战 / 参战（对标 21 点的「本把旁观」）：true = 这手不下注，false = 回到牌局（两手之间即时生效） */
function pkSitOut(on) { socket.emit('poker:sitout', !!on); }
/**
 * 🎬 确认窗表态（2026-10-20 改版）：on=true 参战 / false 观战 —— 点了即确认，窗口内可反复改。
 * 旧「♠ 下把参战」排队（poker:nextin）被它取代删除：参战表态统一发生在每手发牌前的确认窗里。
 */
function pkConfirm(on) { socket.emit('poker:confirm', on !== false); }
function pkCloseTable() { socket.emit('poker:close'); }
/**
 * 离席：和 21 点一样，收起面板并让右下角浮标常驻（那是坐回来的唯一入口）。
 * 桌主离席 = 整桌散场，由服务端决定。
 */
function pkLeave() {
  pokerDismissed = true;
  casinoKind = null;
  stopPokerTicker();
  closeModal();
  socket.emit('poker:leave');
  renderBackTableFab();
}
/** 👀 观战者收起牌桌窗口：只关窗，不发任何牌桌指令（浮标还能再点开） */
function pkClose() {
  pokerDismissed = true;
  casinoKind = null;
  stopPokerTicker();
  closeModal();
  renderBackTableFab();
}

// ⛔ 「回棋盘筹钱（pkAway）」已删除（2026-10-19 用户拍板）：
//    冻结买入后桌上的钱补不进来，牌桌期间棋盘回合也挂起，这个按钮唯一的效果是让人
//    「座位还在、盲注照投、轮到自己超时自动弃牌」——纯亏机会。要走就「离席」，或等这手打完。
//    服务端 pokerAway 接口保留（无前端入口），避免改动并行会话在改的 engine.js。
window.pkAct = pkAct; window.pkRaise = pkRaise; window.pkNext = pkNext;
window.pkJoin = pkJoin; window.pkCloseTable = pkCloseTable; window.pkLeave = pkLeave;
window.pkExtend = pkExtend; window.pkDraft = pkDraft; window.pkRaiseDraft = pkRaiseDraft;
window.pkSitOut = pkSitOut; window.pkBegin = pkBegin; window.pkConfirm = pkConfirm;

function pokerHtml() {
  const g = S && S.pending;
  if (!g || g.type !== 'poker') return '';
  const me = S.players.find((p) => p.id === myId) || null;
  // 本手观战的座位在 g.observers 里（不参与发牌），但人还坐在桌上
  const allSeats = (g.seats || []).concat(g.observers || []);
  const mySeat = allSeats.find((s) => s.playerId === myId) || null;
  const actor = g.seats[g.actor] || null;
  const myTurn = !!(mySeat && actor && actor.playerId === myId && g.phase === 'play' && !mySeat.folded && !mySeat.allIn);
  const toCall = mySeat ? Math.max(0, (g.currentBet || 0) - (mySeat.bet || 0)) : 0;
  // 🧊 冻结买入：能投的钱 = 桌上筹码（seat.stack），**不是**身上的现金
  const myStack = mySeat ? (mySeat.stack || 0) : 0;
  // 🧊 身上现金：只用于判断「能不能买入」和展示，**不参与牌桌下注**（本桌不许补码）
  const myCash = me ? me.money : 0;
  const minBuyIn = (S && S.poker && S.poker.minBuyIn) || 100;
  // 🔁 离席回来的人（2026-10-20 四改）：带着自己那份筹码，随时能重新坐下 —— 不算「买入截止」
  const rejoinBuyIn = Math.floor((S && S.pending && S.pending.rejoinBuyIn) || 0);
  const buyInClosed = (g.handNo || 0) >= 1 && rejoinBuyIn <= 0;   // ⏳ 第 1 手打完 → 买入截止（late reg）
  // 🔒 监狱里只能观战（2026-10-19 用户要求）：不能买入、不能参战
  const iJailed = !!(me && me.jail);
  // 🪙 本桌买入上限 = 桌主**实付**额（不是我填的 cap）：全桌筹码对等
  const hostBuyIn = g.hostBuyIn == null ? null : g.hostBuyIn;
  const myMaxBuy = Math.floor(Math.min(Math.max(0, myCash), hostBuyIn == null ? Math.max(0, myCash) : hostBuyIn));
  // 正在定买入的人（桌主按钮要灰着等他们，对齐 21 点「开牌（N 人未表态）」）
  const waiters = Object.keys(g.buyInPending || {}).filter((pid) => (g.buyInPending[pid] || 0) > srvNow());
  const waitNames = waiters.map((pid) => seatName(pid)).join('、');
  const pot = (g.pot || 0) + (g.seats || []).reduce((n, s) => n + (s.bet || 0), 0);
  const bb = g.bb || 20;
  const host = g.ownerId === myId;
  const hostName = seatName(g.ownerId);

  const board = Array.from({ length: 5 }, (_, i) => {
    const c = (g.board || [])[i];
    return c ? bjCard(c) : '<div class="bj-card empty"></div>';
  }).join('');

  const seats = allSeats.map((s) => {
    const p = s.isBot ? null : S.players.find((x) => x.id === s.playerId);
    const name = s.isBot ? (s.botName || '🤖 机器人') : (p ? `${p.emoji} ${p.name}` : '玩家');
    const mine = s.playerId === myId;
    // 观战座位不在 g.seats 里 → seatIdx = -1，按钮 / 盲注标记自然全部跳过
    const seatIdx = (g.seats || []).indexOf(s);
    const acting = seatIdx === g.actor && seatIdx >= 0 && g.phase === 'play';
    const tags = [];
    if (seatIdx === g.button && seatIdx >= 0) tags.push('<span class="pk-tag btn">D</span>');
    if (seatIdx === g.sbIdx && seatIdx >= 0) tags.push('<span class="pk-tag sb">SB</span>');
    if (seatIdx === g.bbIdx && seatIdx >= 0) tags.push('<span class="pk-tag bb">BB</span>');
    // 🤖 庄家不再单独打「庄」标签（2026-10-18 用户要求）：名字自带 🤖 前缀、筹码位写着「🏦 银行」，
    //    已经认得出来；而且德扑里 dealer 就叫「庄」，再多一个「庄」只会让人分不清谁是按钮位。
    // 系统挂的观战席（买不起 / 来晚 / 输光）和玩家自己点的「本手观战」分开标，别混为一谈
    // 🧊 冻结买入 + 不许补码：桌上筹码打完就是打完，回棋盘筹钱也补不进桌上了 ——
    //    这时别再写「等筹钱」，会让人以为筹到钱就能接着打。
    if (s.sitOut) {
      // 🔖 角标只在「为什么观战」有别的原因时才挂 —— 普通观战不挂：
      //    牌行里已经写着「👀 本把观战」，再挂个「观战」角标是重复。
      const outTxt = (s.stack || 0) < bb
        ? '输光'
        : (p && p.jail)
          ? '🔒 监狱'
          : (s.autoSitOut ? '未买入' : '');
      if (outTxt) tags.push(`<span class="pk-tag sitout">${outTxt}</span>`);
    }
    if (s.allIn) tags.push('<span class="pk-tag allin">全下</span>');
    const shownCards = (s.hole || []).map((c) => bjCard(c)).join('');
    const backs = Array.from({ length: s.hiddenCount || 0 }, () => '<div class="bj-card back"></div>').join('');
    // 🧊 冻结买入：桌上筹码就是 seat.stack（真人和庄家同一口径）。
    //    身上还剩多少现金是另一回事 —— 那笔钱照常在棋盘上收租 / 盖房 / 抵押。
    const stack = s.stack || 0;
    // 🏦 庄家不显示筹码：它的钱是银行出的，永远盖得住桌上筹码最多的人（见 engine.pokerBankroll）。
    //    挂个具体数字反而误导 —— 玩家会以为「它只有这么多，打赢了就能全拿走」。
    const stackTxt = s.isBot
      ? '<span class="pk-bank" title="庄家由银行出资，永远盖得住桌上筹码最多的人">🏦 银行</span>'
      : `<span title="桌上筹码 ${fmt(stack)}（输光不补码）">${fmt(stack)}</span>`;
    const showProfit = g.phase === 'result' && !g.voided && !s.sitOut && typeof s.profit === 'number';
    // 👀 观战座位**不发牌** → 牌行整块是空的，卡片看着像缺了一截。
    //    状态文字**放大居中**放进牌行，只有一种：「👀 本把观战」。
    //    （旧「♠ 下把参战」两态已删 —— 参战表态统一发生在每手发牌前的确认窗里。）
    //    ⛔ 别再细分「未买入 / 监狱观战 / 上一把遗留牌型」—— 那是复杂度的来源，
    //       具体原因看右上角角标（未买入 / 🔒 监狱 / 输光）就够。
    const sitOutTxt = '👀 本把观战';
    // 🎬 确认窗：每张卡片的脚注挂实时表态徽标（庄家永远参战）
    //    ⛔ **没有「未选」态**（2026-10-20 六改，用户口径）：一开窗人人都是已确认状态，
    //       徽标只反映此刻「参战 / 观战」，10 秒内点一下就变（桌主也能改）。
    const confirmBadge = g.phase === 'confirm' && !s.isBot
      ? (s.confirmLock
        ? '<span class="pk-cbadge lock">🔒 观战</span>'
        : `<span class="pk-cbadge ${s.confirmIn ? 'in' : 'out'}">${s.confirmIn ? '♠ 参战' : '👀 观战'}</span>`)
      : (g.phase === 'confirm' && s.isBot ? '<span class="pk-cbadge in">♠ 参战</span>' : '');
    return `
      <div class="pk-seat${mine ? ' mine' : ''}${acting ? ' acting' : ''}${s.folded ? ' out' : ''}${s.result === 'win' ? ' win' : ''}${s.sitOut ? ' sitout' : ''}${g.phase === 'confirm' ? ' confirming' : ''}">
        <div class="bj-seat-head">
          <span class="bj-who">${esc(name)}${mine ? ' <span class="bj-tag">我</span>' : ''}${tags.join('')}</span>
          <span class="bj-stake">${stackTxt}</span>
        </div>
        <div class="bj-row${s.sitOut ? ' pk-empty' : ''}">${s.sitOut
          ? `<span class="pk-sitout-txt">${sitOutTxt}</span>`
          : `${shownCards}${backs}`}</div>
        <div class="bj-seat-foot">
          ${confirmBadge}
          ${!s.sitOut && s.folded ? '<span class="bj-none">已弃牌</span>' : ''}
          ${s.away ? '<span class="bj-none">💰 回棋盘筹钱中</span>' : ''}
          ${s.handName && !s.sitOut ? `<span class="pk-hand">${esc(s.handName)}</span>` : ''}
          ${s.lastAction && !s.folded && !s.sitOut ? `<span class="pk-act">${esc(s.lastAction)}</span>` : ''}
          ${showProfit ? `<b class="pk-profit ${s.profit >= 0 ? 'pos' : 'neg'}">${s.profit >= 0 ? '+' : ''}${fmt(s.profit)}</b>` : ''}
        </div>
      </div>`;
  }).join('');

  // 「散场 / 离席」与 21 点同一口径（2026-10-18 用户要求 UI 对齐）：
  //   桌主点 = 解散本场，其他人点 = 让出座位；这一手已经投过筹码时不给走（服务端也拦）。
  //   ⚠️ mySeat 可能是 null（旁观 / 被下桌），这里必须容错，不然整个弹窗渲染会抛异常。
  // ⏱ 散场 / 离席时机（2026-10-19 用户要求）：只有「还没发牌(ready)」和「本手已结算(result)」
  //    能走；本手进行中一律灰掉 —— 无论自己有没有下注。服务端 pokerCanBreak 同一口径。
  const canLeave = g.phase === 'ready' || g.phase === 'result';
  const leaveLabel = host ? '散场' : '离席';
  const leaveBtn = !mySeat ? '' : (canLeave
    ? `<button class="btn btn-ghost" onclick="${host ? 'pkCloseTable()' : 'pkLeave()'}" title="${host
        ? '解散本场：整桌一起收摊，其他人也一起结束'
        : '让出座位 —— 两手之间还能再点「♠ 入座」坐回来'}">${leaveLabel}</button>`
    : `<button class="btn btn-ghost" disabled title="这一手还在进行 —— 打完这手、在结算窗口内才能${leaveLabel}">${leaveLabel}</button>`);

  const sb = g.sb || 10;
  // 🧊 冻结买入：能不能参战看**桌上筹码**，不是身上现金 ——
  //    身上的钱补不进桌上（本桌不许补码），拿现金判断会错误地放出「参战」按钮。
  const shortOfChips = myStack < (g.bb || 20);

  // ── 底部次要按钮（2026-10-18 用户要求：和 21 点完全同一套 `.mc-actions` + `.btn`
  //    样式与尺寸；原来那两颗 12.5px 的小胶囊字太小、和牌桌上的按钮也对不齐）──
  // 🎬 **参战 / 观战只在「确认窗」里表态**（2026-10-20 改版，用户拍板：对齐 21 点）：
  //    每手发牌前 10s，全员各自选「♠ 参战 / 👀 观战」，可反复改；
  //    ⛔ 不因全员表态提前发牌（三改：点错要留反悔余地）—— 倒计时走完按各人当时状态发牌。
  //    旧「♠ 下把参战」排队（nextIn）被它取代删除 —— 发牌瞬间全员状态都以窗内终态为准，
  //    开手与切换的竞态从根上消失。结算 / 等开局阶段不再出现「👀 本把观战」按钮。
  const inConfirm = g.phase === 'confirm';
  /** 👀 观战席说明文案：正常情况一句话，有原因（监狱 / 筹码打光）才补一句 */
  const sitOutHint = () => (iJailed
    ? '🔒 你在<b>监狱</b>里 —— 本把只能观战，出狱后才能参战'
    : shortOfChips
      ? `👀 本把观战 —— 桌上筹码不足大盲 ${fmt(g.bb || 20)}（本桌不许补码），这一桌你打不了了`
      : '👀 本把观战（不下注、不参与发牌）—— 确认窗里点「♠ 参战」回来');
  let toggleBtn = '';
  if (inConfirm && mySeat) {
    // 🎬 确认窗：一颗按钮「♠ 参战 / 👀 观战」切换（可反复改，倒计时结束才定局）。
    //    ✅ 桌主也有这颗按钮（2026-10-20 六改，用户口径）：开完窗自己想改也能改，服务端不再拒桌主。
    if (mySeat.confirmLock) {
      // 锁定（监狱 / 筹码不足）：服务端已强制观战，不给按钮
    } else {
      toggleBtn = `<button class="btn ${mySeat.confirmIn ? 'btn-ghost' : 'btn-blue'}" onclick="pkConfirm(${mySeat.confirmIn ? 'false' : 'true'})"
        title="${mySeat.confirmIn
          ? '这一手只看不打 —— 点一下切到「♠ 参战」；10 秒内可反复改，倒计时结束才定局'
          : '这一手你要打 —— 点一下切到「👀 观战」；10 秒内可反复改，倒计时结束才定局'}">
        ${mySeat.confirmIn ? '👀 观战' : '♠ 参战'}</button>`;
    }
  }
  // ⛔ 非确认窗时刻（结算 / 等开局 / 打牌中）一律不给参战 / 观战按钮 ——
  //    表态统一发生在确认窗里（2026-10-20 三改，用户口径）。
  // 🧊 冻结买入后不再有「回棋盘筹钱」入口（2026-10-19 用户拍板）：
  //    桌上是买入筹码，回棋盘筹到的钱补不进这桌（不许补码）；牌桌期间棋盘回合又是挂起的，
  //    真有事要走就点「离席」（退筹码让座）或等这手打完，不再提供这种「人离开但座位还在、
  //    盲注照投、轮到自己超时自动弃牌」的半吊子状态。
  const showLeave = !!mySeat && !(g.phase === 'result' && g.done);   // 打完三手时主按钮就是散场
  const bottomBar = `<div class="mc-actions pk-bar">${toggleBtn}${showLeave ? leaveBtn : ''}</div>`;

  let actions = '';
  if (g.phase === 'ready') {
    // 🎬 准备窗口（2026-10-18 用户要求，对齐 21 点「自己按下去才扣钱」）：
    //    桌摆好但**没投盲注**，桌主可以提前开始；其他人趁这段时间入座，窗口到点自动开手。
    //    ⏳ 延时按钮在顶部倒计时条右侧（2026-10-19 用户反馈：放底下找不到）。
    //    ⚠️ 秒数别写死在文案里 —— 这段只在 state 重绘时更新，会僵在某个数字上；
    //       实时秒数由顶部计时条 ticker 负责刷（按钮里的 [data-pkleft] 也归它刷）。
    if (host) {
      // ⛔ 入座倒计时（10 秒）里桌主**不能提前**开 —— 否则「马上开」就等于把还没来得及入座的人排除在外。
      // ✅ 2026-10-20 二次改版（用户口径）：这 10 秒**只锁「开始第 1 手」按钮**，走完就解锁，
      //    什么时候开由桌主决定；**别人的入座不受它限制**（桌主按开始之前随时能坐进来）。
      //    桌主一直不点 → POKER_START_WAIT_MS 兜底自动开手（ready 阶段回合计时是挂起的，没兜底会卡死）。
      const seatLeftMs = leftMs(g.seatUntil);
      const openLeftMs = leftMs(g.deadline);
      // ⏱ 入座秒数封顶到标称 10 秒：钟差修正后仍可能因 ceil / 毫秒余量冒出 11，直接掐死
      const seatSecTxt = secLeft(g.seatUntil, (S.poker && S.poker.seatMs) || 10000);
      actions = waiters.length
        ? `<div class="mc-actions"><button class="btn btn-ghost btn-wait" disabled title="TA 们正在定买入，牌桌等 TA 确认；TA 可以点「延时」回棋盘筹钱">⏳ 等 ${esc(waitNames)} 定买入 · <b data-pkleft>${Math.ceil(openLeftMs / 1000)}</b> 秒</button></div>
           <div class="bj-quick">牌桌在等 <b>${esc(waitNames)}</b> 确认买入 —— TA 们能点「延时」回棋盘筹钱，筹够了再确认（买入上限 ${hostBuyIn == null ? '无' : fmt(hostBuyIn)}）</div>`
        : seatLeftMs > 0
          ? `<div class="mc-actions"><button class="btn btn-ghost btn-wait" data-pkstart disabled title="入座倒计时走完才能开手 —— 这 10 秒是留给大家入座的">⏳ 入座倒计时 <b data-pkseat>${seatSecTxt}</b> 秒</button></div>
           <div class="bj-quick">这 ${seatSecTxt} 秒里不能开手 —— 走完就能点「开始第 1 手」，<b>等你开手的这段时间别人照样能入座</b>（买入上限 ${hostBuyIn == null ? '无' : fmt(hostBuyIn)}）</div>`
          : `<div class="mc-actions"><button class="btn btn-blue" data-pkstart onclick="pkBegin()" title="点下去开 10 秒确认窗 —— 其他人各自选参战 / 观战，倒计时结束按各人状态发牌">♠ 开始第 1 手</button></div>
           <div class="bj-quick">入座倒计时已经结束 —— 点「开始」开确认窗（你的状态随之定下，<b>其他人 10 秒内自由切换</b>；<b data-pkleft>${Math.ceil(openLeftMs / 1000)}</b> 秒不点就自动开窗）</div>`;
    } else if (mySeat) {
      actions = iJailed
        ? `<div class="bj-quick">🔒 已入座<b>观战</b> —— 你在监狱里，不能买入参战；等桌主开手过确认窗后发牌</div>`
        : `<div class="bj-quick">♠ 已入座 —— 等桌主点「开始第 1 手」开确认窗，<b>各自确认参战 / 观战</b>后发牌；开窗前别人还能入座</div>`;
    } else {
      actions = iJailed
        ? `<div class="mc-actions"><button class="btn btn-ghost" onclick="pkWatch()">👀 入座观战</button></div>
           <div class="bj-quick">🔒 你在<b>监狱</b>里 —— 只能观战，不能买入参战（出狱后再来买）</div>`
        : myCash >= minBuyIn
          ? `<div class="mc-actions"><button class="btn btn-blue" onclick="pkJoinOpen()">♠ 入座</button></div>
           <div class="bj-quick">桌主还没开第一手 —— <b>现在坐下就赶得上</b>，买入 <b>${fmt(minBuyIn)}</b> ~ <b>${fmt(myMaxBuy)}</b> 由你自己定（上限 = 桌主买入）</div>`
          : `<div class="bj-quick">💰 现金 ${fmt(myCash)} 不足 ${fmt(minBuyIn)}（5BB）—— 先回棋盘筹钱，再回来入座</div>`;
    }
  } else if (g.phase === 'result') {
    if (g.voided) {
      // 🌀 本手流局（2026-10-20 六改）：确认窗到点全员观战 → 不发牌、不扣盲注，本手直接作废。
      //    牌桌保留，桌主点「开始下一手」重新开窗（服务端 confirmHold 挡住自动开窗，防无限循环）。
      //    ⚠️ 2026-10-21：流局**也占一手**（一共三手就是三次开手）→ 落最后一手时直接散场。
      actions = `<div class="bj-quick">🌀 <b>本手流局</b> —— 大家都选了观战，这一手没发牌、一分钱没扣${g.done
        ? `；这也是本桌第 <b>${g.handNo}/${g.maxHands}</b> 手，牌桌到此结束`
        : `（记为第 <b>${g.handNo}/${g.maxHands}</b> 手）`}<br>${g.done
        ? (host ? '本桌手数已用完，点下面散场' : `等 <b>${esc(hostName)}</b> 散场`)
        : (host ? '想打就点下面的「开始下一手」' : `等 <b>${esc(hostName)}</b> 开下一手`)}</div>
        ${host ? `<div class="mc-actions">${g.done
          ? '<button class="btn btn-gold" onclick="pkCloseTable()">散场</button>'
          : '<button class="btn btn-blue" onclick="pkNext()" title="重新开 10 秒确认窗 —— 想打就把自己的状态切回「♠ 参战」">♠ 开始下一手</button>'}</div>` : ''}`;
    } else if (g.done) {
      actions = host
        ? `<div class="mc-actions"><button class="btn btn-gold" onclick="pkCloseTable()">散场</button></div>`
        : `<div class="bj-quick">本桌 ${g.maxHands} 手已打完 —— 等 <b>${esc(hostName)}</b> 散场</div>`;
    } else if (mySeat && mySeat.sitOut) {
      // 👀 观战中：桌主照样能开下一手（他只是不下注），其他人等桌主
      // 🧊 冻结买入 + 不许补码：桌上筹码打完就是打完，**回棋盘筹钱补不进桌上** ——
      //    所以这里不再写「筹到钱会自动坐回」，那句话在冻结买入后是假的。
      actions = `<div class="bj-quick">${sitOutHint()}</div>
        ${host ? `<div class="mc-actions"><button class="btn btn-blue" onclick="pkNext()" title="点下去先开 10 秒确认窗，倒计时结束按各人状态发牌">♠ 开始下一手</button></div>` : ''}`;
    } else if (shortOfChips) {
      actions = `<div class="bj-quick">⚠️ 你桌上只剩 <b>${fmt(myStack)}</b>，不够大盲 ${fmt(bb)} ——
          本桌不许补码，剩下的手数你只能旁观（座位留着）</div>
        ${host ? `<div class="mc-actions"><button class="btn btn-ghost" onclick="pkNext()" title="点下去先开确认窗；你会被锁定为观战">开始下一手（我旁观）</button></div>` : ''}`;
    } else {
      // 🪙 桌主开下一手前同样要等定买入的人
      actions = host
        ? (waiters.length
          ? `<div class="mc-actions"><button class="btn btn-ghost" disabled title="还有 ${waiters.length} 人在定买入">⏳ 等待 ${esc(waitNames)} 定买入…</button></div>`
          : `<div class="mc-actions"><button class="btn btn-blue" onclick="pkNext()" title="点下去先开 10 秒确认窗 —— 每人选「参战 / 观战」，可反复改；倒计时结束按各人状态发牌">♠ 开始下一手</button></div>`)
        : `<div class="bj-quick">这一手结束了 —— 等 <b>${esc(hostName)}</b> 开下一手；开了会先过确认窗，各自选好参战 / 观战，倒计时结束才发牌</div>`;
    }
  } else if (g.phase === 'confirm') {
    // 🎬 确认窗（2026-10-20 六改）：窗口永远走满 10s —— 不因全员表态提前发牌（点错要留反悔余地），
    //    到点按各人**当时**状态定参战 / 观战。**桌主也能改**（不再锁死），**没有「未选」态**。
    //    ⛔ 文案只讲人话：不摆「还有 N 人没选」这种计数。
    const cd = `<b data-pkconfirm>${secLeft(g.confirmUntil, (S.poker && S.poker.confirmMs) || 10000)}</b> 秒后开始`;
    const pick = mySeat && mySeat.confirmIn ? '♠ 参战' : '👀 观战';
    if (mySeat && mySeat.confirmLock) {
      actions = `<div class="bj-quick">🎬 这一手你只能观战 —— ${cd}<br>${sitOutHint()}</div>`;
    } else if (mySeat) {
      actions = `<div class="bj-quick">🎬 这一手打不打？—— ${cd}<br>你现在是「${pick}」，想改就点下面的按钮（10 秒内随便切）</div>`;
    } else {
      actions = `<div class="bj-quick">🎬 大家在选这一手打不打 —— ${cd}</div>`;
    }
  } else if (mySeat && mySeat.sitOut) {
    // 👀 观战中（本把已发牌）：卡片挂「👀 本把观战」；想参战等这手打完的确认窗
    actions = `<div class="bj-quick">${sitOutHint()}</div>`;
  } else if (!mySeat) {
    // ⏳ 第 1 手一开始/打完 = 买入截止：按钮直接置灰，不再弹「定买入」窗
    //    （旧实现照样给可点的「♠ 入座」，点下去弹窗、填完才被服务端告知只能观战）
    const joinBtn = `<div class="mc-actions"><button class="btn btn-blue" onclick="pkJoinOpen()">♠ 入座</button></div>`;
    const closedBtn = `<div class="mc-actions"><button class="btn btn-ghost" disabled title="买入已截止 —— 这桌第 ${g.handNo} 手已经开始，只能等下一桌">♠ 入座（已截止）</button></div>`;
    // 💰 去筹钱但**没放弃**这次入座：服务端还留着我的买入标记，牌桌在等我回来确认
    const buyLeftMs = leftMs((g.buyInPending || {})[myId]);
    const keepBtn = `<div class="mc-actions"><button class="btn btn-blue" onclick="pkJoinOpen()">♠ 继续入座 · 剩 <b data-pkbuy>${Math.ceil(buyLeftMs / 1000)}</b> 秒</button></div>
       <div class="bj-quick">你正在<b>筹钱</b>（买入窗还没关）—— 筹够了点上面继续确认买入；到点没确认就算这次不入座（一分钱不扣）</div>`;
    if (iJailed) {
      actions = `<div class="mc-actions"><button class="btn btn-ghost" onclick="pkWatch()">👀 入座观战</button></div>
         <div class="bj-quick">🔒 你在<b>监狱</b>里 —— 只能观战，不能买入参战（出狱后再来）</div>`;
    } else if (rejoinBuyIn > 0) {
      // 🔁 离席回来的入口：一键带上离席时那份筹码，直接接着打（不用再填买入）
      actions = `<div class="mc-actions">
          <button class="btn btn-blue" onclick="pkRejoin()" title="带上你离席时的筹码，直接回到牌桌接着打">♠ 回到牌桌 · 带 ${fmt(Math.min(rejoinBuyIn, myMaxBuy))}</button>
          <button class="btn btn-ghost" onclick="pkJoinOpen()" title="换个额度再坐 —— 上限仍是桌主买入">改额度</button>
        </div>
         <div class="bj-quick">你上次离席带走了 <b>${fmt(rejoinBuyIn)}</b> —— 点「回到牌桌」接着打，回来就赶第 ${(g.handNo || 0) + 1} 手</div>`;
    } else if (buyInClosed) {
      actions = `${closedBtn}
         <div class="bj-quick">这桌第 <b>${g.handNo}</b> 手已经开始 —— <b>买入已截止</b>，本桌不再接受新座位（下桌再来）</div>`;
    } else if (buyLeftMs > 0) {
      actions = keepBtn;
    } else if (myCash < minBuyIn) {
      actions = `<div class="bj-quick">💰 现金 ${fmt(myCash)} 不足 ${fmt(minBuyIn)}（5BB）—— 先回棋盘筹钱，再回来入座</div>`;
    } else {
      actions = `${joinBtn}
         <div class="bj-quick">现在坐下能赶上第 ${(g.handNo || 0) + 1} 手 —— 买入 <b>${fmt(minBuyIn)}</b> ~ <b>${fmt(myMaxBuy)}</b> 由你自己定（上限 = 桌主买入）</div>`;
    }
  } else if (mySeat.folded) {
    actions = `<div class="bj-quick">这一手你已弃牌 —— 等结算后自动进入下一手</div>`;
  } else if (mySeat.allIn) {
    actions = `<div class="bj-quick">已经全下 —— 看牌吧</div>`;
  } else if (!myTurn) {
    const waitName = actor ? (actor.isBot ? (actor.botName || '🤖 机器人') : seatName(actor.playerId)) : '';
    actions = `<div class="bj-quick">等 <b>${esc(waitName || '对手')}</b> 行动……</div>`;
  } else {
    const cap = (mySeat.bet || 0) + myStack;      // 本轮最多能投到的总额（含已投）
    const cur = g.currentBet || 0;
    const minTarget = cur + (g.minRaise || bb);
    const canRaise = minTarget <= cap;
    const raiseBtns = [];
    const seen = new Set();
    const push = (v, label) => {
      const to = Math.min(Math.floor(v), cap);
      if (to <= cur || seen.has(to)) return;
      seen.add(to);
      raiseBtns.push(`<button class="bj-chip" onclick="pkRaise(${to})">${label} ${fmt(to)}</button>`);
    };
    push(minTarget, '最小加注');
    // 档位按「加注到多少」算（= 当前注额 + 池子大小）；只保留最小加注与满池两档，
    // 其余额度交给下面的输入框自己填（2026-10-18 用户口径）
    push(cur + Math.round(pot + toCall), '满池');

    // 自定义额度：草稿存在全局 `pkBetDraft`，弹窗重绘时从它恢复 —— 输入到一半不会被刷掉
    let draft = pkBetDraft == null ? minTarget : Math.min(Math.max(pkBetDraft, minTarget), cap);
    if (canRaise) pkBetDraft = draft;
    const inputHtml = canRaise ? `
      <div class="pk-raise">
        <div class="pk-raise-head">
          <span>加注到</span>
          <span class="pk-raise-hint">${fmt(minTarget)} ~ ${fmt(cap)}</span>
        </div>
        <div class="bj-betrow">
          <input class="bj-input" id="pkRaiseInput" type="number" inputmode="numeric"
                 min="${minTarget}" max="${cap}" step="10" value="${draft}"
                 oninput="pkDraft(this.value)"
                 onkeydown="if(event.key==='Enter')pkRaiseDraft()">
        </div>
        <button class="pk-btn raise" onclick="pkRaiseDraft()">确认加注</button>
      </div>` : '';

    actions = `
      <div class="pk-actions">
        <div class="pk-act-row">
          <button class="pk-btn fold" onclick="pkAct('fold')"${toCall > 0 ? '' : ' disabled'}>弃牌</button>
          <button class="pk-btn check" onclick="pkAct('check')"${toCall > 0 ? ' disabled' : ''}>过牌</button>
          <button class="pk-btn call" onclick="pkAct('call')"${toCall > 0 ? '' : ' disabled'}>
            ${toCall > 0 ? `跟注 ${fmt(Math.min(toCall, myStack))}` : '跟注'}
          </button>
          <button class="pk-btn allin" onclick="pkAct('allin')">全下 ${fmt(myStack)}</button>
        </div>
        ${raiseBtns.length ? `<div class="bj-chips">${raiseBtns.join('')}</div>` : ''}
        ${inputHtml}
      </div>`;
  }

  // 👀 观战者（players 里查不到我）：牌桌照常看，但不给入座 / 下注按钮 ——
  //    前面那些分支是按「玩家」写的，观战者点下去只会被服务端 toast 拒。
  if (!me) {
    actions = `<div class="mc-actions"><button class="btn btn-ghost" onclick="pkClose()">关闭</button></div>
      <div class="bj-quick">👀 你正在观战 —— 只能看，不能入座 / 下注（底牌只有坐下打的人自己看得到）</div>`;
  }

  const left = Math.min(g.ms || 25000, leftMs(g.deadline));   // ⏱ 服务端时钟 + 封顶
  // 庄家这一手赢走的净额（已记进游乐场奖池）—— 结算时点明钱的去向
  const botPotIn = g.phase === 'result'
    ? (g.results || []).reduce((n, r) => n + (r.potIn || 0), 0)
    : 0;
  return `
    <div class="bj-wrap">
      <h3 class="bj-title">♠ 游乐场 · 德州扑克</h3>
      <div class="bj-meta">${g.phase === 'ready'
        ? `等待入座中 · 盲注 ${fmt(g.sb)} / ${fmt(g.bb)} · 奖池 ${fmt(S.pot)}`
        : `第 ${g.handNo}/${g.maxHands} 手 · 盲注 ${fmt(g.sb)} / ${fmt(g.bb)} · 奖池 ${fmt(S.pot)}`}</div>
      <div class="bj-meta">桌主已赢 <b>${g.ownerWins || 0}/${g.needWins}</b> 手${(g.ownerWins || 0) >= g.needWins ? ' · 已领奖' : ' · 赢满即可领奖池'} · ${me ? `我的现金 ${fmt(me.money)}` : '👀 观战中'}</div>
      <div class="bj-timerrow">
        <div class="bj-timer"><span id="pkTimerFill"></span></div>
        <span class="pk-timertext" id="pkTimerText">${Math.ceil(left / 1000)} 秒</span>
        ${myTurn
          ? `<button class="bj-extend" onclick="pkExtend()" title="本次行动时间 +30 秒（可反复点）">延时</button>`
          : (g.phase === 'ready' && g.buyInPending && g.buyInPending[myId]
            ? `<button class="bj-extend" onclick="pkExtend()" title="买入窗 +30 秒 —— 回棋盘抵押 / 拆房筹钱，牌桌会等你">延时</button>`
            : '')}
      </div>
      <div class="bj-dealer">
        <div class="bj-label">底池</div>
        <div class="bj-pot-num">${fmt(pot)}</div>
        ${botPotIn > 0 ? `<div class="pk-jackpot">🏦 庄家赢走的 ${fmt(botPotIn)} 已进游乐场奖池（现 ${fmt(S.pot)}）</div>` : ''}
        <div class="bj-row pk-board">${board}</div>
        ${g.runout && g.phase === 'result'
          ? `<div class="pk-runout">🃏 其他人都弃牌 —— 剩余 ${g.runout} 张公共牌已补发公示（不影响结果）</div>`
          : ''}
      </div>
      <div class="bj-seats pk-seats">${seats}</div>
      ${actions}
      ${bottomBar}
    </div>`;
}

/** 德州牌桌的调度：必办（轮到自己）时锁弹窗，否则允许关掉围观 */
function maybePoker() {
  const g = S && S.pending;
  const on = !!(g && g.type === 'poker' && S.phase === 'playing');
  // 🪙 自己正开着「入座定买入」窗（普通弹窗）：不能被 live 重绘顶掉；
  //    状态一变（自己已入座 / 已经发牌 / 桌子散了）就收掉窗口并把等待标记撤掉。
  if (joinBuyOpen) {
    const stillOk = on
      && !(g.seats || []).some((s) => s.playerId === myId)
      && g.phase !== 'play' && !g.done;
    if (!stillOk) {
      joinBuyOpen = false;
      stopJoinTicker();
      socket.emit('poker:buyin:cancel');   // 已经入座的人发这个没有副作用（标记早就清掉了）
      closeModal();
    } else {
      startPokerTicker();
      renderBackTableFab();
      return;
    }
  }
  if (!on) {
    if (casinoKind === 'poker') { casinoKind = null; stopPokerTicker(); closeModal(); }
    if (!g || (g.type !== 'poker' && g.type !== 'gamble' && g.type !== 'pick')) {
      pokerDismissed = false;
    }
    return;
  }
  const mySeat = (g.seats || []).find((s) => s.playerId === myId) || null;
  const actor = g.seats[g.actor] || null;
  const myTurn = !!(mySeat && actor && actor.playerId === myId && g.phase === 'play' && !mySeat.folded && !mySeat.allIn);
  if (myTurn) pokerDismissed = false;
  else pkBetDraft = null;      // 不轮到自己就别留着上一次的加注草稿（下一手会从最小加注重新起）
  if (pokerDismissed) { renderBackTableFab(); return; }
  if (casinoKind !== 'poker' || $('#modal').classList.contains('hidden')) {
    openModalLive(() => pokerHtml(), {
      cls: 'gamble',
      locked: myTurn,
      onClose: myTurn ? null : () => { pokerDismissed = true; },
    });
    casinoKind = 'poker';
  }
  startPokerTicker();
  renderBackTableFab();
}

/** 选项目弹窗的调度 */
let lastPickTid = null;
function maybePick() {
  const g = S && S.pending;
  const on = !!(g && g.type === 'pick' && S.phase === 'playing');
  if (!on) {
    lastPickTid = null;
    pickAway = false;
    pickPoker = false;                 // pick 结束（开桌了 / 超时自动开 21 点）→ 下次重新选
    if (casinoKind === 'pick') { casinoKind = null; closeModal(); }
    renderBackTableFab();
    return;
  }
  if (pickAway) { renderBackTableFab(); return; }   // 主动点了「回棋盘筹钱」：面板不顶回来，回来靠浮标 / 游乐场格
  if (g.ownerId !== myId) {
    // 别人在挑：提示一次就够（state 每次推送都 toast 会把屏幕刷满）
    if (lastPickTid !== g.tid) {
      lastPickTid = g.tid;
      toast(`🎡 ${seatName(g.ownerId)} 在游乐场挑项目`, 'gold');
    }
    return;
  }
  // 桌主已进入定买入（pickPoker）：别拿「选项目」面板把它顶掉 —— 定买入是普通弹窗，重绘会冲掉输入框
  if (pickPoker) {
    // 弹窗被别的详情窗顶掉又关掉了 → 自动恢复定买入（否则玩家会以为卡死）
    if (!pickAway && $('#modal').classList.contains('hidden')) openPokerBuyIn();
    renderBackTableFab();
    return;
  }
  if (casinoKind !== 'pick' || $('#modal').classList.contains('hidden')) {
    openModalLive(() => pickHtml(), { cls: 'gamble', locked: true });
    casinoKind = 'pick';
  }
}

window.backToTable = backToTable;

let gambleOpen = false;
/** 旁观者关掉过一次就不再反复弹（牌桌散场后重置）；坐在桌上的人躲不掉 —— 那是必办待办 */
let gambleDismissed = false;
/** 在座玩家临时回棋盘筹钱：期间不自动把弹窗顶回来，主界面留着「🎡 回牌桌」入口 */
let gambleAway = false;
/** 这一场是我自己点了「离席」：浮标要常驻（那是回桌的唯一入口），牌桌散场时复位 */
let gambleLeft = false;
let fabTimer = null;

/** 主界面右下角的「回牌桌」浮标：人不在牌桌上（筹钱 / 关掉围观 / 定买入时回棋盘）时才出现 */
function renderBackTableFab() {
  const btn = $('#btnBackTable');
  if (!btn) return;
  const g = S && S.pending;
  // 🃏 pick 阶段：桌主已经选了德扑、正在定买入，且他自己点了「回棋盘筹钱」→ 也给浮标（对齐 21 点）
  const isPick = !!(g && g.type === 'pick' && S.phase === 'playing'
    && pickPoker && g.ownerId === myId && pickAway);
  const kind = isPick ? 'pick'
    : (g && (g.type === 'gamble' || g.type === 'poker') ? g.type : null);
  const ongoing = !!kind && S.phase === 'playing';
  const modalUp = !$('#modal').classList.contains('hidden');
  const seat = ongoing && kind !== 'pick' ? (g.seats || []).find((s) => s.playerId === myId) : null;
  // 弹窗开着就不用浮标；旁观者说了「关闭」就尊重他；**自己点过「离席」的必须常驻** ——
  // 那时座位已经让出去了，浮标是唯一能坐回来的入口（2026-10-16）。
  const dismissed = kind === 'pick' ? false : (kind === 'poker' ? pokerDismissed : gambleDismissed);
  const modalOpenSame = (kind === 'poker' ? casinoKind === 'poker'
    : kind === 'pick' ? (casinoKind === 'pick' && modalUp)
      : gambleOpen) && modalUp;
  const show = kind === 'pick'
    ? (ongoing && pickAway && !modalUp)                       // pick：只有收起弹窗回棋盘时才挂浮标
    : (ongoing && !modalOpenSame && (!!seat || !dismissed || gambleLeft));
  btn.classList.toggle('hidden', !show);
  if (fabTimer) { clearInterval(fabTimer); fabTimer = null; }
  if (!show) return;
  const tick = () => {
    // ⚠️ pick 阶段的 deadline 会随延时变，必须每次重读 S.pending，不能闭包旧 g
    const cur = (S && S.pending) || g;
    const left = leftMs(cur.deadline);                  // ⏱ 服务端时钟
    const sec = cur.ms ? secLeft(cur.deadline, cur.ms) : Math.ceil(left / 1000);
    const tag = $('#backTableT');
    if (tag) tag.textContent = cur.deadline ? `${sec}s` : '';
    btn.classList.toggle('low', cur.deadline ? left <= 10000 : false);
    if (left <= 0) { clearInterval(fabTimer); fabTimer = null; }
  };
  const icon = kind === 'poker' || kind === 'pick' ? '♠' : '🎡';
  btn.title = kind === 'pick' ? '回到德州扑克定买入（倒计时仍在走）'
    : kind === 'poker' ? '回到德州扑克牌桌' : '回到 21 点牌桌';
  btn.innerHTML = `${(seat || kind === 'pick') ? `${icon} 回牌桌` : `${icon} 加入牌桌`} <b id="backTableT">--</b>`;
  fabTimer = setInterval(tick, 500);
  tick();
}
function maybeGamble() {
  const g = S && S.pending;
  const on = !!(g && g.type === 'gamble' && S.phase === 'playing');
  if (!on) {
    // ⚠️ 只有「当前弹窗确实是 21 点」才收掉它 —— 别把德州的弹窗一起关掉
    if (gambleOpen && casinoKind === 'gamble') { gambleOpen = false; stopBjTicker(); closeModal(); }
    gambleOpen = false;
    // 桌上有别的东西（德州 / 选项目）时不能复位：那些状态归它们自己管
    if (!g || (g.type !== 'poker' && g.type !== 'pick')) {
      gambleDismissed = false;
      gambleAway = false;                       // 牌桌散了 → 筹钱状态一并复位
      gambleLeft = false;                       // 离席状态同理
    }
    renderBackTableFab();
    return;
  }
  casinoKind = 'gamble';
  const mySeat = (g.seats || []).find((s) => s.playerId === myId) || null;
  // 必办待办只算「这一把真在玩的人」：本把没下注的座位只是旁观，允许他关掉不看。
  // ⚠️ 结算阶段一律不算必办：那时只有桌主需要决定「再来一把 / 散场」，
  //    把已下注的人锁在弹窗里，他就只剩「离席」一个能点的按钮 —— 一顺手就退了牌桌。
  const mustAct = !!mySeat && !mySeat.sitOut && g.phase !== 'result';
  if (mustAct && !gambleAway) gambleDismissed = false;
  // 在座玩家主动「回棋盘筹钱」→ 弹窗不顶回来，改由右下角浮标回桌
  if (gambleAway) { renderBackTableFab(); return; }
  if (gambleDismissed) { renderBackTableFab(); return; }
  if (!gambleOpen || $('#modal').classList.contains('hidden')) {
    openModalLive(() => gambleHtml(), {
      cls: 'gamble',
      locked: mustAct,                                  // 在玩的人点遮罩跑不掉
      onClose: mustAct ? null : () => { gambleDismissed = true; },
    });
    gambleOpen = true;
  }
  startBjTicker();
  renderBackTableFab();
}

/* =========================================================
   🎛 GM 调试台（GM 版专用）
   骰子点数 / 传送落点 / 21 点牌序。房间内任何人都能操作，
   传送一律作用于「当前回合玩家」。
   ========================================================= */
/** 读回当前输入框的值：面板跟着 state 重渲染时，别把玩家正在填的东西冲掉 */
function gmVal(id, fallback) {
  const e = document.getElementById(id);
  return e && e.value !== '' ? e.value : fallback;
}

/** 🎛 骰子设定的目标：'' = 所有人（下一个掷骰的人）；null = 还没选过（打开面板时默认选当前回合玩家） */
let gmDiceTarget = null;
function gmPickDiceTarget(id) { gmDiceTarget = id || ''; refreshLiveModal(); }

/** 🎒 道具发放的目标：null = 还没选过（打开面板时默认当前回合玩家） */
let gmItemTarget = null;
function gmPickItemTarget(id) { gmItemTarget = id || ''; refreshLiveModal(); }

/** 💰 加钱的目标：null = 还没选过（打开面板时默认当前回合玩家） */
let gmMoneyTarget = null;
function gmPickMoneyTarget(id) { gmMoneyTarget = id || ''; refreshLiveModal(); }

function gmHtml() {
  const g = (S && S.gm) || { dice: null, lock: false, byPlayer: {}, deckCount: 0, deckHead: [] };
  const byP = g.byPlayer || {};
  const cur = S && S.players && S.players[S.turnIndex];
  const others = S && S.players ? S.players.filter((p) => !p.left) : [];
  const selId = gmDiceTarget === null ? (cur ? cur.id : '') : gmDiceTarget;
  const selP = selId ? others.find((p) => p.id === selId) : null;
  const curOv = selP ? (byP[selP.id] || null) : (g.dice ? { d: g.dice, lock: !!g.lock } : null);
  const diceTxt = curOv && curOv.d
    ? `${curOv.d[0]} + ${curOv.d[1]}${curOv.lock ? '（锁定，每把都这样）' : '（下一把生效）'}`
    : '随机';
  // 当前所有生效中的覆盖，一眼看清「谁被设了什么」
  const setParts = [];
  if (g.dice) setParts.push(`全员 ${g.dice[0]}+${g.dice[1]}${g.lock ? '（锁）' : '（一次）'}`);
  Object.keys(byP).forEach((pid) => {
    const o = byP[pid];
    const pp = others.find((x) => x.id === pid);
    if (o && o.d) setParts.push(`${pp ? pp.name : pid} ${o.d[0]}+${o.d[1]}${o.lock ? '（锁）' : '（一次）'}`);
  });
  const setTxt = setParts.length ? setParts.join(' ｜ ') : '无';
  const targets = [
    `<button class="gm-chip${selId === '' ? ' on' : ''}" onclick="gmPickDiceTarget('')">所有人</button>`,
    ...others.map((p) => {
      const tags = [];
      if (cur && p.id === cur.id) tags.push('回合');
      if (p.isBot) tags.push('机器人');
      if (p.auto) tags.push('托管');
      if (p.bankrupt) tags.push('破产');
      const label = `${p.emoji || ''}${p.name}${tags.length ? '·' + tags.join('/') : ''}`;
      return `<button class="gm-chip${selId === p.id ? ' on' : ''}" onclick="gmPickDiceTarget('${p.id}')">${esc(label)}</button>`;
    }),
  ].join('');
  const deckLeft = g.deckCount ? `剩余 ${g.deckCount} 张：${(g.deckHead || []).join(' ')}` : '随机发牌';
  // 🎒 道具发放：目标默认当前回合玩家（发完立刻能开道具栏验）
  const itemSelId = gmItemTarget === null ? (cur ? cur.id : '') : gmItemTarget;
  const itemP = others.find((p) => p.id === itemSelId) || (cur && !cur.left ? cur : null);
  const itemChips = others.map((p) => {
    const tags = [];
    if (p.isBot) tags.push('机器人');
    if (p.bankrupt) tags.push('破产');
    const label = `${p.emoji || ''}${p.name}${tags.length ? '·' + tags.join('/') : ''}`;
    return `<button class="gm-chip${itemP && itemP.id === p.id ? ' on' : ''}" onclick="gmPickItemTarget('${p.id}')">${esc(label)}</button>`;
  }).join('');
  // 💰 加钱：目标同样默认当前回合玩家（选完填金额就能加）
  const moneySelId = gmMoneyTarget === null ? (cur ? cur.id : '') : gmMoneyTarget;
  const moneyP = others.find((p) => p.id === moneySelId) || (cur && !cur.left ? cur : null);
  const moneyChips = others.map((p) => {
    const tags = [];
    if (cur && p.id === cur.id) tags.push('回合');
    if (p.isBot) tags.push('机器人');
    if (p.bankrupt) tags.push('破产');
    const label = `${p.emoji || ''}${p.name}${tags.length ? '·' + tags.join('/') : ''}`;
    return `<button class="gm-chip${moneyP && moneyP.id === p.id ? ' on' : ''}" onclick="gmPickMoneyTarget('${p.id}')">${esc(label)}</button>`;
  }).join('');
  return `
    <div class="gm-wrap">
      <div class="gm-head">
        <button class="btn btn-ghost btn-sm gm-back" onclick="closeModal()">← 返回</button>
        <h3 class="gm-title">🎛 GM 调试台</h3>
      </div>
      <div class="gm-note">传送对象：<b>${esc(cur ? cur.name : '—')}</b>（当前回合玩家）</div>

      <div class="gm-sec">
        <div class="gm-h">① 骰子点数</div>
        <div class="gm-state">目标：<b>${selP ? esc(selP.name) : '所有人'}</b>${selP ? '' : '（下一个掷骰的人）'}</div>
        <div class="gm-chips">${targets}</div>
        <div class="gm-row">
          <input id="gmD1" class="gm-inp" type="number" min="1" max="6" value="${gmVal('gmD1', curOv && curOv.d ? curOv.d[0] : 3)}">
          <span class="gm-plus">+</span>
          <input id="gmD2" class="gm-inp" type="number" min="1" max="6" value="${gmVal('gmD2', curOv && curOv.d ? curOv.d[1] : 4)}">
          <button class="btn btn-blue" onclick="gmSetDice()">设定</button>
        </div>
        <label class="gm-check"><input id="gmLock" type="checkbox" ${curOv && curOv.lock ? 'checked' : ''}> 锁定（该目标每把都掷这个）</label>
        <div class="gm-state">当前：<b>${diceTxt}</b></div>
        <div class="gm-state">已设：${setTxt}</div>
        <button class="btn btn-ghost btn-sm" onclick="gmClearDice()">恢复随机</button>
      </div>

      <div class="gm-sec">
        <div class="gm-h">② 传送落点</div>
        <div class="gm-row">
          <input id="gmIdx" class="gm-inp wide" type="number" min="0" max="39" value="${gmVal('gmIdx', 20)}">
          <button class="btn btn-blue" onclick="gmTp()">传送</button>
        </div>
        <div class="gm-chips">
          <button class="gm-chip" onclick="gmTpTo(20)">🎡 游乐场</button>
          <button class="gm-chip" onclick="gmTpTo(0)">起点</button>
          <button class="gm-chip" onclick="gmTpTo(30)">入狱</button>
          <button class="gm-chip" onclick="gmTpTo(4)">所得税</button>
          <button class="gm-chip" onclick="gmTpTo(38)">奢侈税</button>
          <button class="gm-chip" onclick="gmTpTo(7)">机会</button>
          <button class="gm-chip" onclick="gmTpTo(2)">命运</button>
        </div>
      </div>

      <div class="gm-sec">
        <div class="gm-h">③ 21 点牌序</div>
        <div class="gm-state">发牌顺序：庄家 2 张 → 各座位 2 张 → 之后按要牌依次发</div>
        <input id="gmDeck" class="gm-inp wide" placeholder="如 A K 10 5（空格或逗号分隔）" value="${gmVal('gmDeck', '')}">
        <div class="gm-chips">
          <button class="gm-chip" onclick="gmDeckPreset('2 3 A K')">玩家黑杰克</button>
          <button class="gm-chip" onclick="gmDeckPreset('2 3 10 10 5')">玩家爆点</button>
          <button class="gm-chip" onclick="gmDeckPreset('6 6 10 9 8')">庄家补到爆</button>
          <button class="gm-chip" onclick="gmDeckPreset('7 7 9 9')">平局 16</button>
        </div>
        <div class="gm-row">
          <button class="btn btn-blue" onclick="gmSetDeck()">应用牌序</button>
          <button class="btn btn-ghost" onclick="gmClearDeck()">清空</button>
        </div>
        <div class="gm-state">${deckLeft}</div>
      </div>

      <div class="gm-sec">
        <div class="gm-h">④ 道具发放</div>
        <div class="gm-state">发给：<b>${itemP ? esc(itemP.name) : '—'}</b>${itemP ? '' : '（无可发对象）'}</div>
        <div class="gm-chips">${itemChips || '<span class="gm-state">房间里还没有其他玩家</span>'}</div>
        <div class="gm-row">
          <span class="gm-tag">🎫 车票</span>
          <button class="btn btn-blue btn-sm" onclick="gmItem('ticket', 1)">+1</button>
          <button class="btn btn-blue btn-sm" onclick="gmItem('ticket', 3)">+3</button>
          <button class="btn btn-ghost btn-sm" onclick="gmItem('ticket', -1)">−1</button>
        </div>
        <div class="gm-row">
          <span class="gm-tag">🏛 凭证</span>
          <button class="btn btn-blue btn-sm" onclick="gmItem('landmark', 1)">+1</button>
          <button class="btn btn-blue btn-sm" onclick="gmItem('landmark', 3)">+3</button>
          <button class="btn btn-ghost btn-sm" onclick="gmItem('landmark', -1)">−1</button>
        </div>
        <div class="gm-state">${itemP
          ? `现持有：🎫 <b>${itemP.parkTickets || 0}</b> 张 ｜ 🏛 <b>${itemP.landmarkCards || 0}</b> 张`
          : '现持有：—'}</div>
      </div>

      <div class="gm-sec">
        <div class="gm-h">⑤ 加钱</div>
        <div class="gm-state">加到：<b>${moneyP ? esc(moneyP.name) : '—'}</b>${moneyP ? `（现有 ${fmt(moneyP.money)}）` : '（无可加对象）'}</div>
        <div class="gm-chips">${moneyChips || '<span class="gm-state">房间里还没有玩家</span>'}</div>
        <div class="gm-row">
          <input id="gmMoney" class="gm-inp wide" type="number" min="0" step="100" placeholder="输入加钱数量，如 5000" value="${gmVal('gmMoney', '')}">
        </div>
        <div class="gm-chips">
          <button class="gm-chip" onclick="gmMoneyPreset(1000)">¥1,000</button>
          <button class="gm-chip" onclick="gmMoneyPreset(5000)">¥5,000</button>
          <button class="gm-chip" onclick="gmMoneyPreset(10000)">¥10,000</button>
          <button class="gm-chip" onclick="gmMoneyPreset(50000)">¥50,000</button>
        </div>
        <div class="gm-row">
          <button class="btn btn-primary" onclick="gmMoney(1)">＋ 加钱</button>
          <button class="btn btn-ghost" onclick="gmMoney(-1)">− 扣钱</button>
        </div>
      </div>

      <button class="btn btn-primary gm-back-bottom" onclick="closeModal()">返回游戏</button>
    </div>`;
}

function gmDiceTargetId() { return gmDiceTarget === null ? '' : gmDiceTarget; }
function gmSetDice() {
  const d1 = Number(document.getElementById('gmD1').value);
  const d2 = Number(document.getElementById('gmD2').value);
  const lock = !!(document.getElementById('gmLock') && document.getElementById('gmLock').checked);
  socket.emit('gm:dice', { d1, d2, lock, targetId: gmDiceTargetId() });
}
function gmClearDice() { socket.emit('gm:dice', { d1: null, d2: null, targetId: gmDiceTargetId() }); }
function gmTp() { socket.emit('gm:tp', Number(document.getElementById('gmIdx').value)); }
function gmTpTo(i) { socket.emit('gm:tp', i); }
function gmSetDeck() { socket.emit('gm:deck', document.getElementById('gmDeck').value); }
function gmClearDeck() { socket.emit('gm:deck', ''); }
function gmDeckPreset(v) { const e = document.getElementById('gmDeck'); if (e) e.value = v; }
/** 🎒 发道具：kind = 'ticket' | 'landmark'，count 正数发放、负数收回 */
function gmItem(kind, count) {
  const cur = S && S.players && S.players[S.turnIndex];
  const fallback = gmItemTarget === null ? (cur ? cur.id : '') : gmItemTarget;
  socket.emit('gm:item', { kind, count, targetId: fallback });
}

/** 💰 快捷金额：只填输入框，不直接加（避免误点一下就把钱加上去） */
function gmMoneyPreset(v) {
  const e = document.getElementById('gmMoney');
  if (e) e.value = String(v);
}

/** 💰 加钱 / 扣钱：sign = 1 加、-1 扣；金额取输入框，目标取选中的玩家 */
function gmMoney(sign) {
  const cur = S && S.players && S.players[S.turnIndex];
  const targetId = gmMoneyTarget === null ? (cur ? cur.id : '') : gmMoneyTarget;
  if (!targetId) return toast('先选一个加钱对象');
  const box = document.getElementById('gmMoney');
  const n = Math.trunc(Number(box ? box.value : 0)) || 0;
  if (n <= 0) return toast('先填要加的金额');
  socket.emit('gm:money', { amount: n * (sign < 0 ? -1 : 1), targetId });
}

function openGM() {
  if (!window.MP_GM) return;                                  // 🎛 未开启（需 ?gm=1）：调试台完全不可用
  if (!S || S.phase !== 'playing') { toast('开局之后才能用 GM 调试台'); return; }
  if (gmDiceTarget === null) {                                // 第一次打开：默认选中当前回合玩家
    const cur = S.players && S.players[S.turnIndex];
    gmDiceTarget = cur ? cur.id : '';
  }
  if (gmMoneyTarget === null) {                               // 💰 加钱同理，默认当前回合玩家
    const cur = S.players && S.players[S.turnIndex];
    gmMoneyTarget = cur ? cur.id : '';
  }
  openModalLive(() => gmHtml(), { cls: 'gm' });
}

/* ---- 地块详情 ---- */
/**
 * 点格子：左上角「游乐场」在牌桌开着时直接进桌，别的格子照旧看详情。
 * 牌桌没开（或桌主还在挑项目）时，游乐场格仍然是普通说明弹窗。
 */
function clickTile(i) {
  const g = S && S.pending;
  if (i === CASINO_TILE && g && S.phase === 'playing') {
    if (g.type === 'gamble' || g.type === 'poker') return enterCasino();
    if (g.type === 'pick') {
      // 🎡 选项目窗口：点游乐场格就该回到「当前那一步」
      //    · 桌主已经选了德扑（正在定买入）→ 直接回定买入，别再让他重选一遍玩法
      //    · 否则回 21 点 / 德扑的选择页
      pickAway = false;
      casinoKind = 'pick';
      if (pickPoker && g.ownerId === myId) {
        openPokerBuyIn();
        renderBackTableFab();
        return;
      }
      openModalLive(() => pickHtml(), { cls: 'gamble', locked: true });
      return;
    }
  }
  openTileInfo(i);
}
/** 🎡 牌桌还开着吗：21 点 / 德州都算（挑项目那一步还没成型，不算） */
function casinoLive() {
  const g = S && S.pending;
  return !!(g && (g.type === 'gamble' || g.type === 'poker') && S.phase === 'playing');
}

/** 🎡 游乐场格详情里的桌况（普通弹窗不跟随 state 重绘，所以只写静态信息、不画倒计时） */
function casinoTileRows() {
  const g = S && S.pending;
  if (!g || (g.type !== 'gamble' && g.type !== 'poker' && g.type !== 'pick') || S.phase !== 'playing') {
    return '<div class="mc-row muted-row"><span>牌桌</span><b>现在没开桌</b></div>';
  }
  const owner = S.players.find((p) => p.id === g.ownerId);
  const ownerTxt = owner ? owner.emoji + ' ' + esc(owner.name) : '有人';
  if (g.type === 'pick') {
    const doing = pickPoker && g.ownerId === myId ? '正在定买入…' : '正在挑项目…';
    return `<div class="mc-row"><span>牌桌</span><b class="up">${ownerTxt} ${doing}</b></div>`;
  }
  // 庄家（德州）占座但不算「人」；等筹钱的观战席（autoSitOut）也不算在座
  const live = (g.seats || []).filter((s) => !s.sitOut && !s.autoSitOut && !s.isBot).length;
  const kind = g.type === 'poker' ? '♠ 德州扑克' : '🎡 21 点';
  return `<div class="mc-row"><span>进行中</span><b class="up">${kind}　${live} 人在座</b></div>`
    + `<div class="mc-row muted-row"><span>开桌</span><b>${ownerTxt}</b></div>`;
}

function openTileInfo(i) {
  if (!S) return;
  const t = BOARD[i];
  const cell = S.board[i];
  const owner = cell.owner ? S.players.find((p) => p.id === cell.owner) : null;
  const isMine = owner && owner.id === myId;
  const myTurn = S.players[S.turnIndex] && S.players[S.turnIndex].id === myId;

  let head = '';
  let rows = '';

  const fullName = t.name || t.short;

  if (t.type === 'property' || t.type === 'railroad' || t.type === 'utility') {
    const isRail = t.type === 'railroad';
    const isProp = t.type === 'property';
    // 地产用房子/旅馆图标；铁路/公用事业用「图标 + 等级」（与棋盘上的标记同口径）
    const levelTag = isProp
      ? (cell.houses === 5 ? ' 🏨' : cell.houses > 0 ? ' ' + '🏠'.repeat(cell.houses) : '')
      : (cell.houses > 0 ? ` ${isRail ? '🚄' : '⚡'}${cell.houses}` : '');
    const subLine = isProp
      ? `${GROUPS[t.group].label} 街区 · 每级建筑 ${fmt(GROUPS[t.group].houseCost)}`
      : `${isRail ? '铁路' : '公用事业'} · ${isRail ? '扩能' : '扩容'}每级 ${fmt(buildCostOf(t))}（上限 ${maxLevelOf(t)} 级）`;
    head = `<div class="mc-band" style="background:${t.color}"></div>
      <h3 class="mc-title">${fullName}${levelTag}</h3>
      <p class="mc-sub">${subLine}</p>`;

    if (isProp) {
      const names = ['无建筑', '1 栋房', '2 栋房', '3 栋房', '4 栋房', '旅馆'];
      // 集齐整组后所有档位都翻倍：这张租金表要跟着翻，
      // 否则会和上面那行「当前过路费」自相矛盾，看起来就像「集齐了却没翻倍」
      const mem = BOARD.filter((x) => x.group === t.group);
      const owned = mem.filter((x) => (S.board[x.i] || {}).owner === cell.owner).length;
      const full = !!cell.owner && owned === mem.length;
      rows += `<div class="mc-row muted-row"><span>地价</span><b>${fmt(t.price)}</b></div>`;
      if (owner) {
        rows += `<div class="mc-row"><span>当前过路费</span><b class="up">${fmt(rentAt(t, cell, owner.id))}</b></div>`;
      }
      if ((cell.landmark || 0) > 0) {
        rows += `<div class="mc-row"><span>🏛 地标</span><b class="up">${cell.landmark} 层 · 过路费 ×${lmFactor(cell)}（下表是未计地标的裸租金）</b></div>`;
      }
      rows += `<div class="mc-row"><span>街区进度</span><b>${owned}/${mem.length}${full ? '　<span class="up">已集齐</span>' : ''}</b></div>`;
      // 和玩家信息面板里的同一行保持一致：集齐整组时，下面六档每一行都会标「整组 ×2」，
      // 这里必须有一句话解释那个 ×2 从哪来，否则玩家只看到一堆倍数、不知道原因
      if (full) {
        rows += `<div class="mc-row"><span>街区加成</span><b class="up">整组在手 · 所有档位过路费 ×2</b></div>`;
      }
      t.rent.forEach((r, k) => {
        const cls = k === cell.houses ? ' mc-row-now' : (k === cell.houses + 1 ? ' mc-row-next' : '');
        const tail = k === cell.houses ? '　← 当前' : (k === cell.houses + 1 ? '　← 建完' : '');
        const shown = full ? r * 2 : r;
        const tag = full ? '　整组 ×2' : '';
        rows += `<div class="mc-row${cls}"><span>${names[k]}${tag}${tail}</span><b>${fmt(shown)}</b></div>`;
      });
    } else {
      // 🚄 铁路 / ⚡ 公用事业：按「持有条数/家数」列档，数值已含本格扩能等级与地标倍数
      const maxLv = maxLevelOf(t);
      const lvNow = Math.max(0, Math.min(cell.houses || 0, maxLv));
      const cap = landmarkCapOf(t);
      const mine = owner ? ownedCount(t.type, owner.id) : 0;
      rows += `<div class="mc-row muted-row"><span>地价</span><b>${fmt(t.price)}</b></div>`;
      rows += `<div class="mc-row"><span>${isRail ? '扩能等级' : '扩容等级'}</span><b>${levelLabel(t, lvNow)}${lvNow >= maxLv ? '　<span class="up">已封顶</span>' : ''}</b></div>`;
      if (owner) {
        rows += `<div class="mc-row"><span>当前过路费</span><b class="up">${fmt(rentAt(t, cell, owner.id))}${isRail ? '' : '（按 7 点估）'}</b></div>`;
      }
      if ((cell.landmark || 0) > 0) {
        rows += `<div class="mc-row"><span>🏛 地标</span><b class="up">${cell.landmark} 层 · ×${lmFactor(cell)}（上限 ${cap} 层）</b></div>`;
      }
      const cnt = isRail ? RAILROAD_RENT.length - 1 : UTILITY_MULT.length - 1;
      for (let k = 1; k <= cnt; k++) {
        const base = isRail ? RAILROAD_RENT[k] : UTILITY_MULT[k];
        const val = base * (1 + lvNow) * lmFactor(cell);
        rows += `<div class="mc-row${mine === k ? ' mc-row-now' : ''}">
          <span>持有 ${k} ${isRail ? '条' : '家'}${mine === k ? '　← 当前' : ''}</span>
          <b>${isRail ? fmt(val) : `骰子 ×${val}　<span class="muted">（7 点 ${fmt(val * 7)}）</span>`}</b></div>`;
      }
      if (lvNow < maxLv) {
        rows += `<div class="mc-row mc-row-next"><span>${isRail ? '再扩能 1 级' : '再扩容 1 级'}（${fmt(buildCostOf(t))}）</span><b>过路费翻倍</b></div>`;
      }
    }
    rows += `<div class="mc-row"><span>持有人</span><b>${owner ? owner.emoji + ' ' + esc(owner.name) : '银行（可购买）'}</b></div>`;
    if (cell.mortgaged) rows += `<div class="mc-row"><span>状态</span><b style="color:#ffb3c0">已抵押</b></div>`;
  } else {
    const meta = TILE_META[t.type] || {};
    head = `<h3 class="mc-title">${meta.icon || ''} ${fullName}</h3>
      <p class="mc-sub">${t.desc || (t.type === 'tax' ? '需缴纳 ' + fmt(t.amount) : '')}</p>`;
    if (t.type === 'parking') rows = casinoTileRows();   // 🎡 桌况（普通弹窗不重绘，只放静态信息）
  }

  const card = openModal(`
    ${head}
    <div class="mc-rows">${rows}</div>
    <div class="mc-actions">
      <div id="tileActions" style="display:flex;gap:9px;flex-wrap:wrap;width:100%"></div>
      <button class="btn btn-ghost" onclick="closeModal()">关闭</button>
    </div>
  `);

  // 🎡 牌桌开着 → 详情里也给一颗「进游乐场」（棋盘点格子会直接进桌，这里是兜底入口）
  const act = card.querySelector('#tileActions');
  if (t.type === 'parking' && casinoLive()) {
    const b = el('button', 'btn btn-primary', S.pending.type === 'poker' ? '♠ 进游乐场' : '🎡 进游乐场');
    b.onclick = () => enterCasino();
    act.appendChild(b);
  }
  if (isMine && myTurn && S.phase === 'playing' && (t.type === 'property' || t.type === 'railroad' || t.type === 'utility')) {
    // 加盖不再从详情弹窗提供：只有重复走到自己的地皮时，操作栏才会给这一次机会
    if (canBuildOn(t) && cell.houses > 0) {
      const b = el('button', 'btn btn-ghost', `拆一级 +${fmt(demolishRefund(t))}`);
      b.onclick = () => { socket.emit('sellHouse', i); closeModal(); };
      act.appendChild(b);
    }
    if (!cell.mortgaged) {
      const b = el('button', 'btn btn-ghost', `抵押 +${fmt(mortgageValue(t))}`);
      b.onclick = () => { socket.emit('mortgage', i); closeModal(); };
      act.appendChild(b);
    } else {
      const b = el('button', 'btn btn-blue', `赎回 -${fmt(redeemCost(t))}`);
      b.onclick = () => { socket.emit('unmortgage', i); closeModal(); };
      act.appendChild(b);
    }
  }
}

window.closeModal = closeModal;

function showRules() {
  openModal(`
    <div class="rules-head">
      <h3 class="mc-title">📖 玩法说明</h3>
      <p class="mc-sub">上下滑动看全部 · 共 6 组</p>
    </div>
    <div class="rules-body">
      <section class="rule-sec">
        <h4 class="rule-sec-h">🎲 回合与掷骰</h4>
        <ol class="rule-list">
          <li>轮流掷骰前进：无主地可<b>买下</b>，别人的地要<b>付租</b>。</li>
          <li>掷出<b>双数</b>可再掷（连三次进监狱）；掷完非双数，掷骰键变灰。</li>
          <li>⚖️ <b>出发位补偿</b>：出发越晚，本局<b>第一次掷骰</b>出双数的概率越高（先手 0% → 末位 30%~90%，看人数），让最后出发的人也能抢到没被买走的地。每人只生效一次，开局战报里写着每位的确切概率。</li>
          <li>掷过骰才能点「<b>结束回合</b>」。</li>
          <li>回合 <b>60 秒</b>：超时系统代掷并交回合；不够点「<b>延时</b>」（+30 秒，可反复）。</li>
        </ol>
      </section>

      <section class="rule-sec">
        <h4 class="rule-sec-h">🏠 地产与建筑</h4>
        <ol class="rule-list">
          <li>经过或停在起点，都领 <b>¥200</b>。</li>
          <li><b>钱不够买地 / 盖房时</b>：可点「<b>🏦 抵押筹钱</b>」当场换现金。</li>
          <li>只有<b>重复走到自己的地</b>才能加盖，<b>一次落点最多 2 栋</b>；满 <b>4 栋</b>升级为<b>旅馆 🏨</b>；集齐街区后要<b>均衡推进</b>（先给楼少的盖）。</li>
          <li>集齐同街区（同色）全部地块 → 该街区<b>过路费 ×2</b>（含房子与旅馆）。</li>
          <li><b>🚄 铁路 / ⚡ 公用事业</b>同样能升级：重复走到自己的格子可<b>扩能 / 扩容</b>（铁道 ¥200 一级、公用 ¥150 一级，各 <b>3 级</b>封顶，每级收益 +100%）。铁路按<b>持有条数</b>取档（1 条 ¥50 → 4 条 ¥400），公用按<b>家数</b>（骰子 ×15 / ×40）。</li>
          <li>抵押拿<b>半价</b>、赎回付<b>半价 +10%</b>、拆房回收<b>一半</b>建筑费；抵押中收不到租，拆掉的房子要再停到这块地才能重建。</li>
        </ol>
      </section>

      <section class="rule-sec">
        <h4 class="rule-sec-h">💰 钱、卡片与监狱</h4>
        <ol class="rule-list">
          <li><b>机会 / 命运</b>抽卡；<b>所得税 / 奢侈税</b>进奖池。</li>
          <li><b>游乐场 🎡</b>：停在左上角开一张 <b>21 点</b>桌，<b>庄家陪打</b>（注额同全场、钱由银行出）—— <b>全场（含庄家）比点数，最大者通吃整池、同点平分</b>。注额<b>全桌统一</b>，点「跟注」跟上（上限 = 现金），<b>其他人也能入座</b>；牌桌开着时<b>点棋盘左上角「游乐场」格</b>随时能进桌（关掉过弹窗也回得来）。一桌最多 <b>3 把</b>，发牌后进不去。钱账：<b>庄家赢 → 玩家注金进奖池</b>；<b>玩家赢 → 分走整池，奖池不动</b>。<b>踩中这一桌赢够 2 把 → 当场领走全部奖池</b> —— 只有<b>踩中游乐场的那个人</b>有资格领，<b>通吃 / 黑杰克 / 打平</b>（并列最大）各算一把；他中途退桌这桌就作废，别人赢再多也拿不到。<b>在监狱里的玩家可以入座观战，但不能下注 / 跟注 / 加注</b>。</li>
          <li>两张<b>去游乐场</b>的牌：<b>机会</b>里抽到「<b>游乐场车票 🎫</b>」—— 轮到自己、掷骰前在<b>个人信息面板</b>使用，走去游乐场开桌（最多存 3 张，多的折 ¥100）；不想用的也能在信息面板<b>挂牌卖给别的玩家</b>（详见「交易市场」）。<b>命运</b>里抽到「<b>乘坐发财车，直达游乐场</b>」—— 抽到即开桌。</li>
          <li>进监狱：缴 <b>¥50</b> 保释、用<b>出狱卡</b>、或掷<b>双数</b>出狱；蹲满 3 回合强制缴保释金。在押期间收不到租。</li>
          <li>付不起账时<b>系统不碰你的地</b> —— 租金、税、卡片乃至<b>贷款到期</b>，都弹<b>筹钱面板</b>，自己抵押 / 拆房 / 挂牌凑够再点「<b>付清</b>」；欠款期间不能掷骰、不能结束回合，倒计时归零才代为变卖，还不清就<b>破产出局</b>（资产归债主）。</li>
          <li>活到最后的人就是<b>地产大亨</b>！</li>
        </ol>
      </section>

      <section class="rule-sec">
        <h4 class="rule-sec-h">🏷 交易市场</h4>
        <ol class="rule-list">
          <li>点<b>自己</b>的地 / <b>🎒 道具栏</b> →「<b>💰 出售</b>」，再选 <b>🏷 一口价</b> 或 <b>🔨 拍卖</b>。</li>
          <li><b>一口价</b>：自己定价、<b>先到先得</b>，<b>不用等自己回合</b>；卖家可随时撤单或改价。人机只按不高于原价收购；只有无建筑、无抵押的地能挂牌。</li>
          <li><b>🔨 拍卖</b>：挂出去先<b>等第一口价</b>（<b>60 秒</b>内没人出价自动撤回，不冷场），有人出价才<b>起表落槌</b>；<b>落槌那一刻才扣钱</b>（出价期间钱还能花）。</li>
          <li>倒计时：<b>每次出价（含第一口）都重置回 20 秒</b>（谁加价谁把落槌往后推）；从首口价算起<b>最多 3 分钟必落槌</b>。</li>
          <li>拍卖<b>全场同时只开一场</b>，出价<b>不限回合</b>；一直<b>没人出价</b>的话 <b>60 秒后自动撤回</b>，东西原样退回、<b>不扣任何费用</b>；<b>一旦有人出价，卖家就不能撤拍</b>。</li>
          <li>加价最少一档：<b>价格 &lt;¥100 加 ¥10 · &lt;¥500 加 ¥20 · &lt;¥1500 加 ¥50 · 再往上加 ¥100</b>。</li>
          <li>拍卖期间这块地<b>不能抵押 / 拆房 / 立地标</b>；成交后<b>地标随易主拆除</b>（与一口价成交同口径）。</li>
          <li><b>人机只拍地皮</b>，上限 = 原价 × 难度（休闲 65% / 标准 90%，能凑成整条街区再 ×1.3），<b>绝不超过原价</b>；<b>车票 / 地标凭证人机不参与</b>，只在真人之间转手。</li>
          <li>🎫 车票 / 🏛 地标凭证：挂出或开拍即<b>冻结 1 张</b>，撤单或流拍原样退回；车票满 3 张时拍不了也买不了。</li>
        </ol>
      </section>

      <section class="rule-sec">
        <h4 class="rule-sec-h">🤖 托管与人机</h4>
        <ol class="rule-list">
          <li>点顶栏 <b>🤖</b> 一键托管：AI 替你掷骰、买地、加盖、赎回；点「<b>接管</b>」或随手点一下即收回。</li>
          <li><b>掉线 / 切后台</b>给 <b>20 秒</b>缓冲，超时才临时接管；人回来立刻交回，倒计时也补回来。</li>
          <li>房间号记在本机：切后台、刷新、重开浏览器都自动回原局，也可点首页「<b>▶ 继续上一局</b>」。</li>
          <li>房主可在大厅「<b>＋ 添加人机</b>」并选<b>难度</b>：<b>休闲</b>不抢地、买地与盖房都看心情（陪新手玩）；<b>标准</b>会抢关键地、会加盖（性格分激进 / 均衡 / 保守）。一个人也能开局。</li>
        </ol>
      </section>
      <section class="rule-sec">
        <h4 class="rule-sec-h">🏦 贷款（两档，同时只能欠一笔）</h4>
        <ol class="rule-list">
          <li>点顶栏 <b>🏦 银行</b> 切换两档：<b>🏦 银行贷款</b>（要抵押）和 <b>🦈 高利贷</b>（不要抵押）。<b>同时只能欠一笔</b>，还清才能再借。</li>
          <li><b>🏦 银行贷款</b>：<b>¥100 起</b>，上限 = <b>总资产的 50%</b>；每当<b>自己的回合结束</b>，欠款 <b>×1.15</b>（+15% 复利），<b>满 5 回合强制结清</b>。提前还无罚息，越早越便宜。</li>
          <li><b>🦈 高利贷</b>：<b>不看总资产、不用抵押</b>，净资产为 0 也能借，<b>上限固定 ¥1000</b>；借出当场就欠 <b>本金 +40%</b>（一次性，提前还也不减），<b>2 个回合</b>内必须还清 —— 最快也最贵。</li>
          <li>两档到期时现金不够，都弹<b>筹钱面板</b>让你自己抵押 / 拆房 / 挂牌，实在凑不齐才<b>破产</b>（地产收归银行）。「总资产」都是<b>扣除欠款后</b>的数字。</li>
        </ol>
      </section>
    </div>
    <div class="mc-actions">
      <button class="btn btn-primary" onclick="closeModal()">知道了</button>
    </div>
  `, { wide: true, cls: 'rules' });
}

/* =========================================================
   Socket 事件
   ========================================================= */
socket.on('disconnect', (reason) => {
  if (reason === 'io client disconnect') return;   // 自己主动断开（退出房间 / 跳转）就别吵了
  if (S) toast('连接断了，正在自动重连…', 'bad');
});

socket.on('connect', () => {
  // 断线重连 / 页面被系统回收后重开：只要有存档就自动回到原来的牌桌
  const first = !everConnected;
  everConnected = true;
  joinedSocketId = null;      // 换了新连接，之前那次 join 已经不作数了
  tryResumeRoom(first);
});

// 从后台切回来时补一次连接检查：移动端在后台会冻结定时器，socket 可能还没发现自己断了
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (!socket.connected) { socket.connect(); return; }   // 连上后会触发 connect → 自动回房
  tryResumeRoom(false);                                  // 连着但还停在首页 → 再试一次回房
});

socket.on('meta', ({ board, groups }) => {
  BOARD = board;
  GROUPS = groups;
});

socket.on('joined', ({ roomId: rid, playerId, token }) => {
  myId = playerId;
  if (V3) V3.B3D.setMe(playerId);
  myToken = token;
  joinedOnce = true;
  joinedSocketId = socket.id;
  rememberRoom(rid);
  localStorage.setItem('mpg_token', token);
});

let lastAuto = false;      // 上一帧的托管状态，用来提示「已开启 / 已接管」

socket.on('state', (state) => {
  const arrivedAt = Date.now();
  noteServerClock(state, arrivedAt);   // ⏱ 先校时，再让后面所有倒计时用 srvNow()
  const prevPhase = S && S.phase;
  S = state;
  if (board3dOn && V3) { V3.B3D.setState(state); V3.B3D.syncDice(state); }   // 3D 视图开着就同步喂
  if (state.id) rememberRoom(state.id);      // 任何一次状态同步都顺手把房间号存档

  // 自愈：服务端把我标成掉线，可这条连接明明还活着（这条状态推送就是证据）——
  // 多半是旧连接的 disconnect 晚到，在服务端把状态打脏了。放最前面：大厅里也要救
  // （大厅的 prune() 会把「掉线 90 秒」的人从名单里踢掉）。见 reassertConnection 的注释。
  {
    const meSt = state.players.find((p) => p.id === myId);
    if (meSt && !meSt.connected && !meSt.left && joinedSocketId === socket.id) reassertConnection();
  }

  if (state.phase === 'lobby') {
    $('#game').classList.add('hidden');
    $('#lobby').classList.remove('hidden');
    $('#lobbyHome').classList.add('hidden');
    $('#lobbyRoom').classList.remove('hidden');
    renderLobby();
    return;
  }

  $('#lobby').classList.add('hidden');
  $('#game').classList.remove('hidden');
  syncWatchMode();                       // 👀 观战者：藏掉道具 / 银行 / 托管 / GM
  if (!boardBuilt) { buildBoard(); }
  requestAnimationFrame(() => { fitBoard(); positionTokens(); });
  syncTopbarVar();                       // 顶栏可能刚从隐藏变可见，量一次真实高度

  $('#tbRoom').textContent = '房间 ' + state.id;
  $('#tbRound').textContent = '第 ' + state.round + ' 轮';
  $('#potValue').textContent = fmt(state.pot);

  const cur = state.players[state.turnIndex];
  $('#centerSub').textContent = state.phase === 'playing'
    ? (cur ? `轮到 ${cur.emoji} ${cur.name}` : '')
    : '游戏结束';
  if (state.phase === 'ended') {
    const alive = state.players.filter((p) => !p.bankrupt && !p.left);
    if (alive[0]) $('#centerSub').textContent = `🏆 ${alive[0].name} 获胜`;
  }

  updateBoard();
  syncTokens();

  const meNow = state.players.find((p) => p.id === myId);
  // 🍅/🌹 冷却以服务端为准：把我的剩余冷却换算成本地解禁时刻（面板按钮上的倒计时靠它）
  if (meNow && typeof meNow.tomatoCd === 'number') tomatoReadyAt = Date.now() + meNow.tomatoCd;
  if (meNow && typeof meNow.roseCd === 'number') roseReadyAt = Date.now() + meNow.roseCd;
  const autoNow = !!(meNow && meNow.auto);
  if (autoNow !== lastAuto) {
    toast(autoNow ? '🤖 已开启托管，AI 会替你行动' : '🎮 已接管，恢复手动操作', autoNow ? 'gold' : 'good');
    lastAuto = autoNow;
  }

  renderPlayers();
  renderActionBar();
  maybePick();        // 踩中游乐场先选项目
  maybePoker();       // ♠ 德州扑克
  maybeGamble();      // 🎡 21 点
  renderMarketDot();
  renderBankDot();
  renderAutoBtn();
  renderLog();
  renderChat();
  refreshLiveModal();
  refreshBankIfOpen();
  refreshNotices();
  // 🤝 交易窗开着就随每次 state 刷一遍（幂等局部更新）：重连时服务端补推的 trade:open
  //    可能早于这条 state 到达（窗口先按旧视图建好），没有这一步的话「对方改了清单、
  //    我的锁定已被解除」这类变化永远刷不进按钮 —— 手机端见过按钮卡在灰色「解锁」不回绿。
  if (tradeWinOpen && tradeView && $('#trMineChips')) paintTradeWindow();

  if (state.phase !== 'playing') clearNotices();      // 终局 / 回大厅：挂牌公告一并清掉
  if (prevPhase === 'playing' && state.phase === 'ended') showWinner();
  if (prevPhase !== 'playing' && state.phase === 'playing') {
    toast('游戏开始，祝你好运！', 'gold');
    beep(880, 0.14, 'sine', 0.05);
  }
});

socket.on('log', (entry) => {
  if (entry.kind === 'good') sfx.coin();
  else if (entry.kind === 'bad') sfx.bad();
});

socket.on('chat', (msg) => {
  // 服务端不会为聊天单独推一次 state，所以本地先落一条，保证「自己发的立刻上屏、别人发的在聊天区可见时立刻上屏」
  if (S && Array.isArray(S.chats) && !S.chats.some((x) => x.t === msg.t && x.id === msg.id)) S.chats.push(msg);
  // 聊天区真的在眼前时才算已读
  const visible = activeTab === 'chat' && (!isNarrow() || feedOpen());
  if (msg.id === myId || visible) return renderChat();
  chatUnread++;
  $('#chatDot').classList.remove('hidden');
  updateFeedDot();
});

socket.on('toast', (text) => toast(text, 'bad'));

// 被房主请出房间：清掉本地存档并退回首页，别让人卡在一个「没有我」的大厅里
socket.on('kicked', () => {
  forgetRoom();
  toast('你已被房主请出房间', 'bad');
  setTimeout(() => { location.replace(location.pathname); }, 900);
});

// 👀 房间解散（玩家全走光 / 房间被回收）：观战席一并关闭。
// 不处理的话观战者会停在一张服务端已经不存在的棋盘上 —— 点什么都没反应，只能自己刷新。
socket.on('room:closed', ({ reason } = {}) => {
  forgetRoom();
  toast(reason || '房间已结束，观战席关闭', 'bad');
  setTimeout(() => { location.replace(location.pathname); }, 900);
});

// 有人挂牌出售（或改价）→ 顶部弹一条公告，谁能抢谁抢
socket.on('listing:new', (info) => showListingNotice(info));

// 有人买地 / 抵押 / 赎回 / 加盖 / 拆除 → 顶部弹一条操作气泡（5 秒自动飘走）
socket.on('notice', (n) => showActionNotice(n));

/* ---- 🤝 私下交易 ----
   邀请与交易内容都是**定向推送**（服务端只发给当事人那条连接），不经过 state：
   所以重连 / 重新点开交易，都得靠 trade:sync 让服务端补推一份。 */
socket.on('trade:invite', (info) => showTradeInvite(info));
socket.on('trade:inviteSent', (info) => { tradeAskOut = info || { toId: null }; });
socket.on('trade:inviteEnd', ({ reason } = {}) => {
  const hadAsk = !!tradeAskOut;
  tradeAskOut = null;
  closeNotice('TRADE');
  if (hadAsk && reason) toast(`🤝 ${reason}`, 'bad');     // 只提醒发起方，被邀请方自己知道点了什么
});
socket.on('trade:open', (v) => {
  if (!v) return;
  tradeAskOut = null;
  tradeView = v;
  const force = tradeForceOpen;
  tradeForceOpen = false;
  openTradeWindow(force);
});
socket.on('trade:update', (v) => {
  if (!v) return;
  tradeView = v;
  if (tradeWinOpen) paintTradeWindow();
  else toast('🤝 对方改了交易清单 —— 点开 TA 的玩家详情，用里面的「🤝 返回交易窗」回去', 'gold');
});
socket.on('trade:end', ({ ok, reason, text } = {}) => {
  const wasOpen = tradeWinOpen;
  tradeView = null;
  tradeAskOut = null;
  tradeForceOpen = false;
  if (wasOpen) closeTradeWindow();
  if (ok) { toast(text || '交易完成', 'good'); sfx.coin(); }
  else if (reason) toast(`🤝 ${reason}`, 'bad');
});

socket.on('game:start', () => {
  boardBuilt = false;
  tradeView = null; tradeAskOut = null; tradeWinOpen = false; tradeForceOpen = false; stopTradeTurnTicker();   // 🤝 新的一局没有遗留交易
  $('#tiles').innerHTML = '';
  $('#tokenLayer').innerHTML = '';
  $('#lmkLayer').innerHTML = '';
  Object.keys(tokenEls).forEach((k) => delete tokenEls[k]);
  buildEls.length = 0;
  lmkEls.length = 0;
  buildBoard();
  requestAnimationFrame(() => { positionTokens(); positionLandmarks(); });
  sfx.win();
});

socket.on('turn', ({ playerId }) => {
  const me = S && S.players.find((p) => p.id === myId);
  if (playerId === me?.id) beep(760, 0.12, 'sine', 0.05);
  Object.entries(tokenEls).forEach(([pid, e]) => e.classList.toggle('turn', pid === playerId));
});

socket.on('game:over', ({ id, name }) => {
  if (id === myId) sfx.win();
  setTimeout(showWinner, 400);
});

function showWinner() {
  if (!S) return;
  if (!$('#modal').classList.contains('hidden')) return; // 避免重复弹出
  const alive = S.players.filter((p) => !p.bankrupt && !p.left);
  const w = alive[0];
  if (!w) return;
  openModal(`
    <div class="winner-wrap">
      <div class="winner-emoji">${w.emoji}</div>
      <div class="winner-name">${esc(w.name)}</div>
      <p class="mc-sub">成为最后的地产大亨</p>
      <div class="mc-rows" style="text-align:left">
        <div class="mc-row"><span>最终资产</span><b>${fmt(w.netWorth)}</b></div>
        <div class="mc-row"><span>持有地产</span><b>${S.board.filter((c) => c.owner === w.id).length} 块</b></div>
      </div>
      <div class="mc-actions">
        ${S.hostId === myId ? '<button class="btn btn-primary" onclick="closeModal();window.__restart()">再来一局</button>' : ''}
        <button class="btn btn-ghost" onclick="closeModal()">关闭</button>
      </div>
    </div>
  `);
  startFireworks();          // 卡片已经可见 → 尺寸才量得准，烟花从这里开始放
}
window.__restart = () => socket.emit('game:restart');

/* =========================================================
   🎆 胜利烟花（全屏 Canvas）
   —— 只在「终局结算」时放：盖在赢家卡片之前（弹窗内最上层），
      火花从卡片之上炸开；canvas 不吃事件（pointer-events:none），按钮照样点得到。
      一次放 FW_MS 毫秒：开场三发齐射，之后约每 0.42s 一发；
      带拖尾升空 → 炸成球 → 受重力下坠 → 淡出。
   ========================================================= */
const FW_MS = 8000;                                    // 烟花总时长
const FW_COLORS = ['#ffd166', '#ff6b6b', '#4dd4ff', '#a78bfa', '#34d399', '#ff9ff3', '#fff3d0'];
let fw = null;                                         // 当前烟花的运行态（null = 没在放）

/** 停掉烟花并回收 canvas（关弹窗 / 重开一局 / 组件卸载都要调，否则会一直空转） */
function stopFireworks() {
  if (!fw) return;
  cancelAnimationFrame(fw.raf);
  window.removeEventListener('resize', fw.resize);
  if (fw.cv && fw.cv.parentNode) fw.cv.remove();
  if (fw.card) fw.card.classList.remove('fx-front');
  fw = null;
}

function startFireworks(duration = FW_MS) {
  stopFireworks();
  const modal = $('#modal');
  if (!modal || modal.classList.contains('hidden')) return;

  const cv = document.createElement('canvas');
  cv.className = 'fw-canvas';
  modal.appendChild(cv);                                // 插在卡片之后 + 自身 z-index 更高 → 烟花盖在结算卡片前面
  const card = $('#modalCard');
  if (card) card.classList.add('fx-front');             // 卡片仍留自己一层：内部滚动 / 吸底按钮依赖它

  const ctx = cv.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  let W = 0, H = 0;
  const resize = () => {
    W = cv.clientWidth || window.innerWidth;
    H = cv.clientHeight || window.innerHeight;
    cv.width = Math.max(1, Math.round(W * dpr));
    cv.height = Math.max(1, Math.round(H * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener('resize', resize);

  const rockets = [];     // 升空中的火箭
  const sparks = [];      // 炸开后的火花
  let raf = 0, last = 0, t0 = performance.now(), elapsed = 0, lastBurst = 0, lastSfx = 0;

  const launch = (n) => {
    for (let i = 0; i < n; i++) {
      rockets.push({
        x: W * (0.10 + Math.random() * 0.80),
        y: H + 10,
        vx: (Math.random() - 0.5) * 46,
        vy: -(H * (0.55 + Math.random() * 0.30)),
        target: H * (0.10 + Math.random() * 0.34),
        color: FW_COLORS[(Math.random() * FW_COLORS.length) | 0],
        trail: [],
      });
    }
  };

  const explode = (r) => {
    const n = 62 + ((Math.random() * 42) | 0);
    const spread = 100 + Math.random() * 140;
    const tone2 = Math.random() < 0.45 ? FW_COLORS[(Math.random() * FW_COLORS.length) | 0] : null;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.22;
      const sp = spread * (0.35 + Math.random() * 0.65);
      sparks.push({
        x: r.x, y: r.y,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 1, decay: 0.007 + Math.random() * 0.008,
        color: tone2 && i % 2 ? tone2 : r.color,
        size: 2 + Math.random() * 2,
      });
    }
    // 音效别跟得太密：距上次至少 220ms 才响一声，连发时自动降音量
    const now = performance.now();
    if (now - lastSfx > 220) { sfx.firework(now - lastSfx > 900 ? 1 : 0.6); lastSfx = now; }
  };

  const step = (now) => {
    if (!fw) return;
    const dt = Math.min(48, now - (last || now));
    last = now;
    elapsed = now - t0;

    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';

    // 排产：开场三发齐射，之后按节奏陆续来
    if (elapsed < duration - 1300 && now - lastBurst > 420 + Math.random() * 240) {
      lastBurst = now;
      launch(Math.random() < 0.22 ? 2 : 1);
    }
    if (elapsed < 620 && !rockets.length && !sparks.length) launch(3);

    // 火箭
    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i];
      r.x += (r.vx * dt) / 1000;
      r.y += (r.vy * dt) / 1000;
      r.vy += (260 * dt) / 1000;
      r.trail.push({ x: r.x, y: r.y });
      if (r.trail.length > 6) r.trail.shift();
      ctx.fillStyle = r.color;
      ctx.globalAlpha = 0.26;
      for (const t of r.trail) { ctx.beginPath(); ctx.arc(t.x, t.y, 1.3, 0, Math.PI * 2); ctx.fill(); }
      ctx.globalAlpha = 0.9;
      ctx.beginPath(); ctx.arc(r.x, r.y, 2.1, 0, Math.PI * 2); ctx.fill();
      if (r.y <= r.target || r.vy >= 0) { explode(r); rockets.splice(i, 1); }
    }

    // 火花
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.x += (s.vx * dt) / 1000;
      s.y += (s.vy * dt) / 1000;
      s.vy += (46 * dt) / 1000;                 // 重力
      s.vx *= 0.986; s.vy *= 0.986;             // 空气阻力
      s.life -= s.decay * (dt / 16.67);
      if (s.life <= 0) { sparks.splice(i, 1); continue; }
      // 外圈光晕 + 亮核两层：lighter 叠加下火花的「发光感」更足
      const al = Math.max(0, s.life);
      ctx.fillStyle = s.color;
      ctx.globalAlpha = al * 0.22;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size * (1.8 + s.life), 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = al * 0.98;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size * (0.5 + s.life * 0.7), 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    if (elapsed < duration || sparks.length || rockets.length) {
      fw.raf = requestAnimationFrame(step);
    } else {
      stopFireworks();
    }
  };

  fw = { cv, card, resize, raf: 0 };
  fw.raf = requestAnimationFrame((n) => { last = n; step(n); });
}

/* =========================================================
   特效事件
   ========================================================= */
socket.on('fx', async (p) => {
  /* 3D 视图跟 2D 吃同一条 fx 流（v2.9）：骰子/走格要和其它人同步，不能等 state。
     state 是整段结算完才发一次的，只靠它会让 3D 全程慢一拍、骰子和棋子挤在一起动。 */
  if (board3dOn && V3) { try { V3.B3D.applyFx(p); } catch (e) { /* 渲染层出错不影响 2D */ } }
  switch (p.type) {
    case 'dice':
      await rollDiceAnim(p.values);
      break;
    case 'move':
      await animateMove(p.playerId, p.path, p.teleport, p.stepMs);
      break;
    case 'money':
      floatMoney(p.playerId, p.amount);
      if (p.amount > 0) sfx.coin(); else sfx.pay();
      break;
    case 'bought':
      sfx.buy();
      break;
    case 'card':
      showCardPopup(p.deck, p.text);
      break;
    case 'extraRoll':
      toast('掷出双数，再掷一次！', 'gold');
      break;
    case 'bankrupt':
      toast('有玩家破产出局', 'bad');
      $('#board').classList.add('shake');
      setTimeout(() => $('#board').classList.remove('shake'), 520);
      break;
    case 'pot':
      $('#potValue').textContent = fmt(p.value);
      break;
    case 'toast':
      toast(p.text, p.kind || '');
      break;
    case 'shake':
      $('#board').classList.add('shake');
      setTimeout(() => $('#board').classList.remove('shake'), 520);
      break;
    case 'tomato':
      throwTomatoAnim(p.from, p.to, p.count);   // 不 await：番茄是表现层，别卡住后面的 fx
      break;
    case 'rose':
      throwRoseAnim(p.from, p.to, p.count);     // 同上：玫瑰也只是表现层
      break;
  }
});

/* =========================================================
   尺寸自适应
   ========================================================= */
function fitBoard() {
  const wrap = $('#boardWrap');
  const board = $('#board');
  if (!wrap || !board || $('#game').classList.contains('hidden')) return;
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (w <= 0 || h <= 0) return;
  const size = Math.floor(Math.min(w, h));
  board.style.width = size + 'px';
  board.style.height = size + 'px';
  requestAnimationFrame(() => { scaleTiles(); positionTokens(); positionLandmarks(); });
}

/** 地块文字跟着棋盘等比放大。
    原来 .tile 字号写死 9px：手机格子 39px、2K 屏格子 95px 都是 9px，大屏上名字细得看不见。
    这里量一个格子（#board 是 fr 网格，宽高定下来之后短边就是「窄边」）算出倍数写到
    #board 的 --tscale 上，CSS 里所有格子字号统一 calc(Npx * var(--tscale))。
    ⚠️ 基准 42 ≈ 手机端格子短边，倍数只放大不缩小（clamp 1~2.2），
    手机 / 矮横屏维持原样，只有棋盘铺得开的大屏才涨字号。 */
const TILE_TEXT_BASE = 42;
function scaleTiles() {
  const board = $('#board');
  const t = tileEls[1];                       // 底边地块：短边即格子窄边
  if (!board || !t) return;
  const side = Math.min(t.offsetWidth, t.offsetHeight);
  if (side <= 0) return;
  const k = Math.min(2.2, Math.max(1, side / TILE_TEXT_BASE));
  board.style.setProperty('--tscale', k.toFixed(3));
}

/** 顶栏高度会随断点变（窄屏换成「信息一行 + 按钮一行」，从 46px 涨到 68px）。
    挂牌公告与 toast 队列都贴在顶栏下方，得跟着实测值走，否则窄屏会撞进顶栏里。 */
function syncTopbarVar() {
  const bar = $('#topbar');
  if (!bar) return;
  const h = bar.offsetHeight;            // 大厅/未开局时为 0，此时保留默认值
  if (h > 0) document.body.style.setProperty('--tb-h', h + 'px');
}

window.addEventListener('resize', () => { fitBoard(); syncTopbarVar(); });
new ResizeObserver(() => fitBoard()).observe($('#boardWrap'));
new ResizeObserver(() => syncTopbarVar()).observe($('#topbar'));

/* =========================================================
   启动
   ========================================================= */
initLobby();
initDice();
fitBoard();
syncTopbarVar();
setTimeout(fitBoard, 120);
setTimeout(syncTopbarVar, 120);
// 极端情况：脚本跑起来时 socket 已经连着（页面从缓存直出）→ connect 事件早就过去了
if (socket.connected) { everConnected = true; tryResumeRoom(true); }
