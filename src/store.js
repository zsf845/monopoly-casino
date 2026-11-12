'use strict';

/**
 * 对局快照的落盘 / 读盘 —— 让服务端重启（发版、崩溃）不打断正在进行的对局。
 *
 * 【存在哪里】默认**写在项目目录之外**（`$HOME/.monopoly-state`），并额外往项目下的
 * `data/` 写一份。两个原因：
 *   1. 发版会把项目目录整个上传覆盖，写在里面的文件有可能跟着被抹掉 —— 而快照存在的
 *      唯一意义就是「扛过一次发版」，写在会被覆盖的地方等于白写。
 *   2. 托管环境重启进程时，到底是「同一个容器换进程」还是「换一个干净的容器」，我们
 *      无法确知，HOME 和 app 目录哪个能活下来都说不准。两处都写、读盘时挑 savedAt
 *      更新的那一份，任一处能活就够用。
 *
 * `MP_SNAP_DIR` 可以指定唯一目录（测试用，保证确定性）。
 *
 * 【为什么不能放 public/】快照里含未发完的牌堆顺序、各家的暗牌 —— 放 public 会被当
 * 静态资源直接 serve 出去，等于把底牌摊在桌上。所以落盘目录一律在 public 之外。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = 'rooms.json';
const PROJECT_ROOT = path.join(__dirname, '..');

const DEBUG = process.env.MP_SNAP_DEBUG === '1';

/** 落盘目录列表（第一个是主目录）。MP_SNAP_DIR 指定时只用它（可用逗号给多个，测试用）。 */
function dirs() {
  if (process.env.MP_SNAP_DIR) {
    return process.env.MP_SNAP_DIR.split(',').filter(Boolean).map((d) => path.resolve(d.trim()));
  }
  return [
    path.join(os.homedir(), '.monopoly-state'),
    path.join(PROJECT_ROOT, 'data'),
  ];
}

function fileAt(dir) {
  return path.join(dir, FILE);
}

/** 原子写：先写 .tmp 再 rename，避免读盘时读到写了一半的 JSON */
function writeAtomic(file, text) {
  const tmp = file + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err && err.code !== 'ENOENT') console.error('[snapshot] 读盘失败', file, err.message);
    return null;
  }
}

/**
 * 落盘。payload 里含「活对象的引用」，所以这里**同步** stringify —— 必须在这一刻定格，
 * 否则之后发生的状态变化会渗进这份快照里（见 engine.toSnapshot 的注释）。
 * @returns {{ok:boolean, bytes:number, dirs:string[]}}
 */
function save(payload) {
  payload.v = payload.v || 1;
  payload.savedAt = Date.now();
  const text = JSON.stringify(payload);
  const ok = [];
  for (const dir of dirs()) {
    try {
      writeAtomic(fileAt(dir), text);
      ok.push(dir);
    } catch (err) {
      console.error('[snapshot] 落盘失败', dir, err.message);
    }
  }
  if (DEBUG) console.log(`[snapshot] saved ${text.length}B -> ${ok.join(', ') || '(none)'}`);
  return { ok: ok.length > 0, bytes: text.length, dirs: ok };
}

/**
 * 读盘：所有目录都读一遍，挑 savedAt 最新的那份完整快照。
 * @param {number} version 期望的结构版本；对不上直接丢弃（宁可重开一局，也别带着半套字段跑）
 * @returns {{savedAt:number, rooms:object[], from:string}|null}
 */
function load(version) {
  let best = null;
  for (const dir of dirs()) {
    const data = readJSON(fileAt(dir));
    if (!data || !Array.isArray(data.rooms)) continue;
    if (version != null && data.v !== version) {
      console.error(`[snapshot] 结构版本不匹配（文件 v${data.v} ≠ 代码 v${version}），整份丢弃`);
      continue;
    }
    if (!best || (data.savedAt || 0) > (best.savedAt || 0)) {
      best = { savedAt: data.savedAt || 0, rooms: data.rooms, from: fileAt(dir) };
    }
  }
  if (DEBUG && best) console.log(`[snapshot] loaded ${best.rooms.length} rooms from ${best.from}`);
  return best;
}

/** 给 /healthz 看的自检信息：文件在哪、多新 */
function info() {
  const out = dirs().map((dir) => {
    const f = fileAt(dir);
    try {
      const st = fs.statSync(f);
      return { dir, bytes: st.size, ageMs: Date.now() - st.mtimeMs };
    } catch (err) {
      return { dir, bytes: 0, ageMs: null };
    }
  });
  return out;
}

function clear() {
  for (const dir of dirs()) {
    try { fs.unlinkSync(fileAt(dir)); } catch (err) { /* 本来就没有 */ }
  }
}

module.exports = { save, load, info, clear, dirs, FILE };
