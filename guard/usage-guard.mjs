#!/usr/bin/env node
// usage-guard：Claude 方案用量到 90% 先收尾、95% 強制停。
//
// 模式（由 run.sh 傳入）：
//   statusline  狀態列指令。把 stdin 的 rate_limits 存到快取檔，再交給 claudemeter（或原本的狀態列）顯示。
//   post        PostToolUse hook。用量 >= 收尾門檻時提醒 Claude 先 commit、更新 NOTES.md 再停；>= 強制門檻時結束這一輪。
//   prompt      UserPromptSubmit hook。用量 >= 收尾門檻時不開始新的一輪（排程任務也一樣）。
//   install     把腳本複製到 ~/.claude/usage-guard/bin，並寫入 ~/.claude/settings.json（先備份）。
//   uninstall   從 settings.json 移除，並還原原本的狀態列。
//   status      印出目前快取的讀數與設定。
//
// 只用 Node 內建模組（fs、os、path、child_process），不裝任何套件。
// 讀不到或讀數過舊時一律放行，避免誤停。

import { spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOME = process.env.USAGE_GUARD_HOME || homedir();
const CLAUDE_DIR = join(HOME, ".claude");
const DIR = join(CLAUDE_DIR, "usage-guard");
const BIN_DIR = join(DIR, "bin");
const CACHE_FILE = join(DIR, "cache.json");
const STATE_FILE = join(DIR, "state.json");
const CHAIN_FILE = join(DIR, "chain.json");
const OFF_FILE = join(DIR, "off");
const FOUND_FILE = join(DIR, "claudemeter-path.json");
const SETTINGS_FILE = settingsPath();

const WARN_AT = num(process.env.USAGE_GUARD_WARN, 90);
const STOP_AT = num(process.env.USAGE_GUARD_STOP, 95);
const MAX_AGE_MS = num(process.env.USAGE_GUARD_MAX_AGE_MIN, 15) * 60_000;
const REMIND_EVERY = num(process.env.USAGE_GUARD_REMIND_EVERY, 10);
const OVERRIDE_TAG = "#不管用量";
const MARK = "usage-guard/bin/run.sh";
const LABELS = { five_hour: "5 小時", seven_day: "每週" };
const WINDOW_HOURS = { five_hour: 5, seven_day: 168 };
const SAMPLE_EVERY_MS = 5 * 60_000;
const SAMPLE_KEEP_MS = 48 * 3600_000;


const mode = process.argv[2] ?? "status";

try {
  switch (mode) {
    case "statusline": await statusline(); break;
    case "post": post(await readStdinJson()); break;
    case "prompt": prompt(await readStdinJson()); break;
    case "pace": console.log(paceLine(process.argv[3])); break;
    case "install": install(); break;
    case "uninstall": uninstall(); break;
    default: printStatus();
  }
} catch (error) {
  // hook 出錯時放行，不讓工作因為這支腳本卡住。
  if (process.env.USAGE_GUARD_DEBUG === "1") console.error(error);
  if (mode === "install" || mode === "uninstall") {
    console.error(`usage-guard: ${error.message}`);
    process.exit(1);
  }
  if (mode === "statusline") process.stdout.write("usage-guard: 讀取失敗\n");
  process.exit(0);
}

// ---------- 狀態列 ----------

async function statusline() {
  const raw = await readStdin();
  let payload = null;
  try { payload = JSON.parse(raw); } catch { payload = null; }
  const limits = payload?.rate_limits;
  if (limits && (limits.five_hour || limits.seven_day)) {
    const cache = { t: Date.now() };
    for (const kind of ["five_hour", "seven_day"]) {
      const w = limits[kind];
      if (w && typeof w.used_percentage === "number") {
        cache[kind] = { used_percentage: w.used_percentage, resets_at: typeof w.resets_at === "number" ? w.resets_at : null };
      }
    }
    cache.samples = nextSamples(readJson(CACHE_FILE)?.samples, cache);
    writeJsonAtomic(CACHE_FILE, cache);
  }
  const shown = runChain(raw);
  if (shown) process.stdout.write(shown.endsWith("\n") ? shown : `${shown}\n`);
  else process.stdout.write(`${ownLine(readJson(CACHE_FILE))}\n`);
}

function runChain(raw) {
  // 先直接用同一個 node 跑 claudemeter 的 statusline.mjs（不經過 bash，Windows 上比較穩）；
  // 找不到時再跑安裝前原本的狀態列指令。
  const runs = [];
  const found = findClaudemeter();
  if (found) runs.push([process.execPath, [found]]);
  const chain = readJson(CHAIN_FILE);
  if (chain?.command && !chain.command.includes(MARK)) runs.push(["bash", ["-c", chain.command]]);
  for (const [cmd, args] of runs) {
    const r = spawnSync(cmd, args, { input: raw, encoding: "utf8", timeout: 5000, env: process.env });
    if (r.status === 0 && r.stdout && r.stdout.trim()) return r.stdout;
  }
  return "";
}

// claudemeter 的安裝路徑會隨版本變：記住找到的位置，不見了或超過一小時就重找最新的 scripts/statusline.mjs。
function findClaudemeter() {
  const remembered = readJson(FOUND_FILE);
  if (remembered?.file && existsSync(remembered.file) && Date.now() - remembered.checked < 3600_000) return remembered.file;
  const file = searchClaudemeter();
  writeJsonAtomic(FOUND_FILE, { file, checked: Date.now() });
  return file;
}

function searchClaudemeter() {
  const root = join(CLAUDE_DIR, "plugins");
  if (!existsSync(root)) return null;
  let best = null;
  const walk = (dir, depth) => {
    if (depth > 7) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === "node_modules" || e.name === ".git") continue;
      const p = join(dir, e.name);
      if (e.name === "scripts") {
        const file = join(p, "statusline.mjs");
        const manifest = readJson(join(dir, ".claude-plugin", "plugin.json"));
        if (manifest?.name === "claudemeter" && existsSync(file)) {
          const m = statSync(file).mtimeMs;
          if (!best || m > best.m) best = { file, m };
        }
        continue;
      }
      walk(p, depth + 1);
    }
  };
  walk(root, 0);
  return best?.file ?? null;
}

function ownLine(cache) {
  const parts = [];
  for (const kind of ["five_hour", "seven_day"]) {
    const w = cache?.[kind];
    if (w) parts.push(`${LABELS[kind]} ${Math.round(w.used_percentage)}%`);
  }
  return parts.length ? parts.join(" · ") : "usage-guard: 尚無用量讀數";
}

// ---------- hooks ----------

// 目前最高的那一項（已過重置時間的視為 0）。讀數過舊回傳 null。
function currentLevel(now = Date.now()) {
  if (existsSync(OFF_FILE) || process.env.USAGE_GUARD_OFF === "1") return null;
  const cache = readJson(CACHE_FILE);
  if (!cache || typeof cache.t !== "number" || now - cache.t > MAX_AGE_MS) return null;
  let top = null;
  for (const kind of ["five_hour", "seven_day"]) {
    const w = cache[kind];
    if (!w || typeof w.used_percentage !== "number") continue;
    if (typeof w.resets_at === "number" && w.resets_at * 1000 <= now) continue;
    if (!top || w.used_percentage > top.pct) top = { kind, pct: w.used_percentage, resets_at: w.resets_at };
  }
  return top;
}

function describe(level) {
  const when = level.resets_at ? `，${formatReset(level.resets_at)} 重置` : "";
  return `${LABELS[level.kind]}用量已到 ${Math.round(level.pct)}%${when}`;
}

function post(input) {
  const level = currentLevel();
  if (!level || level.pct < WARN_AT) return;
  const head = describe(level);

  if (level.pct >= STOP_AT) {
    emit({
      continue: false,
      stopReason: `${head}，已自動暫停。重置後再請 Claude 接著做。`,
    });
    return;
  }

  // 收尾提醒：每個工作階段、每個重置週期先提醒一次，之後每隔幾次工具呼叫再提醒。
  const state = readJson(STATE_FILE) ?? {};
  const key = `${input?.session_id ?? "?"}|${level.kind}|${level.resets_at ?? ""}`;
  const entry = state[key] ?? { calls: 0, warned: false };
  entry.calls += 1;
  const due = !entry.warned || entry.calls % REMIND_EVERY === 0;
  entry.warned = true;
  state[key] = entry;
  pruneState(state);
  writeJsonAtomic(STATE_FILE, state);
  if (!due) return;

  emit({
    systemMessage: `usage-guard：${head}，請 Claude 收尾後暫停。`,
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext:
        `【用量收尾】${head}（收尾門檻 ${WARN_AT}%，${STOP_AT}% 會強制結束）。` +
        "請不要開始新的工作，現在依序：1) 在本機 git commit 目前的進度（不要 push，除非使用者另有指示）；" +
        "2) 在 NOTES.md 寫下做到哪、下一步是什麼；3) 停下來，用一兩句繁體中文回報已存檔與重置時間。",
    },
  });
}

function prompt(input) {
  const text = typeof input?.prompt === "string" ? input.prompt : "";
  if (text.includes(OVERRIDE_TAG)) return;
  const level = currentLevel();
  if (!level) return;
  if (level.pct < WARN_AT) {
    emit({
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext:
          `【開工前配速】${paceLine()}` +
          " 開始分析或較大的工作前，先估這次大約用掉每週額度幾 %，" +
          `可用 \`bash "$HOME/.claude/${MARK}" pace <預估%>\` 算判斷；` +
          "超過每天可用量就先停下，提議縮小範圍，並用一行繁體中文回報判斷。小問答不用估。",
      },
    });
    return;
  }
  emit({
    decision: "block",
    reason: `${describe(level)}，這一輪先不開始。真的要做，請在訊息裡加上「${OVERRIDE_TAG}」。`,
  });
}

// ---------- 配速 ----------


function nextSamples(prev, cache) {
  const list = Array.isArray(prev) ? prev.filter((x) => cache.t - x.t < SAMPLE_KEEP_MS) : [];
  const sample = {
    t: cache.t,
    fh: cache.five_hour?.used_percentage ?? null, fr: cache.five_hour?.resets_at ?? null,
    wk: cache.seven_day?.used_percentage ?? null, wr: cache.seven_day?.resets_at ?? null,
  };
  // 每 5 分鐘最多記一筆（重置週期換了就馬上記），最新的值本來就在 cache 裡。
  const last = list[list.length - 1];
  if (!last || cache.t - last.t >= SAMPLE_EVERY_MS || last.fr !== sample.fr || last.wr !== sample.wr) list.push(sample);
  return list.slice(-700);
}

// 每小時用掉幾 %：優先用最近 lookback 小時內同一個重置週期的取樣，取樣太短就用整個週期的平均。
function burnPerHour(cache, kind, now, lookbackH) {
  const w = cache[kind];
  if (!w) return null;
  const key = kind === "five_hour" ? ["fh", "fr"] : ["wk", "wr"];
  const same = (cache.samples ?? []).filter((x) => x[key[1]] === w.resets_at && typeof x[key[0]] === "number" && now - x.t <= lookbackH * 3600_000);
  if (same.length) {
    const first = same[0];
    const spanH = (now - first.t) / 3600_000;
    if (spanH >= 0.25) return { rate: Math.max(0, (w.used_percentage - first[key[0]]) / spanH), basis: "recent" };
  }
  if (typeof w.resets_at === "number") {
    const elapsedH = WINDOW_HOURS[kind] - (w.resets_at * 1000 - now) / 3600_000;
    if (elapsedH > 0.25) return { rate: w.used_percentage / elapsedH, basis: "average" };
  }
  return null;
}

function hoursText(h) {
  if (h >= 48) return `${Math.floor(h / 24)} 天 ${Math.round(h % 24)} 小時`;
  if (h >= 1) return `${h.toFixed(1)} 小時`;
  return `${Math.max(1, Math.round(h * 60))} 分鐘`;
}

// 一行配速與停損判斷。estimate：這次工作預估用掉每週額度幾 %（可省略）。
function paceLine(estimateArg, now = Date.now()) {
  if (existsSync(OFF_FILE) || process.env.USAGE_GUARD_OFF === "1") return "usage-guard 已關閉。";
  const cache = readJson(CACHE_FILE);
  if (!cache || typeof cache.t !== "number" || now - cache.t > MAX_AGE_MS) return "沒有最近的用量讀數，無法精算；請先對話一輪讓狀態列更新。";
  const wk = cache.seven_day;
  const fh = cache.five_hour;
  const parts = [];
  let verdict = "寬裕，照常做。";
  let dailyBudget = null;
  let headroom = null;

  if (wk && !(typeof wk.resets_at === "number" && wk.resets_at * 1000 <= now)) {
    headroom = Math.max(0, WARN_AT - wk.used_percentage);
    const leftH = typeof wk.resets_at === "number" ? Math.max(1 / 60, (wk.resets_at * 1000 - now) / 3600_000) : null;
    let text = `每週 ${round1(wk.used_percentage)}%（到 ${WARN_AT}% 還剩 ${round1(headroom)}%）`;
    if (leftH) {
      dailyBudget = headroom / Math.max(leftH / 24, 1 / 24);
      text += `，${hoursText(leftH)}後重置（${formatReset(wk.resets_at)}），平均每天可用 ${round1(dailyBudget)}%`;
    }
    const burn = burnPerHour(cache, "seven_day", now, 3);
    if (burn && burn.rate > 0 && headroom > 0) {
      const toWarn = headroom / burn.rate;
      const pace = leftH && toWarn >= leftH ? `照這速度重置前到不了 ${WARN_AT}%` : `照這速度約 ${hoursText(toWarn)}後到 ${WARN_AT}%`;
      text += `；${burn.basis === "recent" ? "最近" : "本週平均"}每小時用 ${round1(burn.rate)}%，${pace}`;
      if (leftH && toWarn < leftH) {
        verdict = toWarn < 24 ? "停損：照目前速度撐不到重置，只做必要的小事，大工作先停。" : "偏緊：照目前速度撐不到重置，先估用量再做。";
      }
    }
    if (dailyBudget !== null && dailyBudget < 5 && verdict.startsWith("寬裕")) verdict = "偏緊：每天可用量不多，先估用量再做。";
    parts.push(text);
  }

  if (fh && !(typeof fh.resets_at === "number" && fh.resets_at * 1000 <= now)) {
    const head5 = Math.max(0, WARN_AT - fh.used_percentage);
    let text = `5 小時 ${round1(fh.used_percentage)}%`;
    const burn = burnPerHour(cache, "five_hour", now, 1);
    const leftH = typeof fh.resets_at === "number" ? (fh.resets_at * 1000 - now) / 3600_000 : null;
    if (burn && burn.rate > 0 && head5 > 0) {
      const toWarn = head5 / burn.rate;
      text += leftH && toWarn >= leftH ? `，照目前速度重置前到不了 ${WARN_AT}%` : `，約 ${hoursText(toWarn)}後到 ${WARN_AT}%`;
      if (leftH && toWarn < leftH && toWarn < 1 && verdict.startsWith("寬裕")) verdict = "偏緊：5 小時額度快到了，先做小事或等重置。";
    }
    if (fh.resets_at) text += `（${formatReset(fh.resets_at)} 重置）`;
    parts.push(text);
  }

  const level = currentLevel(now);
  if (level && level.pct >= WARN_AT) verdict = `停：${describe(level)}。`;

  const est = Number(estimateArg);
  if (estimateArg !== undefined && Number.isFinite(est) && est > 0 && headroom !== null && !verdict.startsWith("停：")) {
    if (est > headroom) verdict = `停：這次預估 ${round1(est)}% 超過剩下的 ${round1(headroom)}%，先縮小範圍或等重置。`;
    else if (dailyBudget !== null && est > dailyBudget) verdict = `縮小範圍：這次預估 ${round1(est)}% 超過今天可用的 ${round1(dailyBudget)}%。`;
    else verdict = `可做：這次預估 ${round1(est)}%，在今天可用的 ${dailyBudget !== null ? round1(dailyBudget) : "?"}% 以內。` + (verdict.startsWith("停損") ? "但整體已在停損區，做完就停。" : "");
  }
  return `${parts.join("；")}。判斷：${verdict}`;
}

function round1(n) { return Math.round(n * 10) / 10; }

// ---------- 安裝 ----------

function install() {
  const here = dirname(fileURLToPath(import.meta.url));
  mkdirSync(BIN_DIR, { recursive: true });
  for (const f of ["run.sh", "usage-guard.mjs"]) {
    const src = join(here, f);
    const dst = join(BIN_DIR, f);
    if (resolve(src) !== resolve(dst)) copyFileSync(src, dst);
  }

  const settings = readSettings();
  backupSettings();
  const command = (m) => `bash "$HOME/.claude/${MARK}" ${m}`;

  const current = settings.statusLine;
  if (current && typeof current.command === "string" && !current.command.includes(MARK)) {
    writeJsonAtomic(CHAIN_FILE, current);
  }
  settings.statusLine = { type: "command", command: command("statusline"), padding: 0, refreshInterval: 10 };

  settings.hooks = settings.hooks ?? {};
  addHook(settings.hooks, "PostToolUse", { matcher: "*", hooks: [{ type: "command", command: command("post"), timeout: 10 }] });
  addHook(settings.hooks, "UserPromptSubmit", { hooks: [{ type: "command", command: command("prompt"), timeout: 10 }] });

  writeSettings(settings);
  console.log(`usage-guard 已安裝：${BIN_DIR}\n設定已寫入 ${SETTINGS_FILE}（原檔備份在同資料夾 .usage-guard-backup）。`);
}

function uninstall() {
  const settings = readSettings();
  backupSettings();
  const chain = readJson(CHAIN_FILE);
  if (settings.statusLine?.command?.includes(MARK)) {
    if (chain) settings.statusLine = chain;
    else delete settings.statusLine;
  }
  for (const event of ["PostToolUse", "UserPromptSubmit"]) {
    const list = settings.hooks?.[event];
    if (!Array.isArray(list)) continue;
    const kept = list.filter((g) => !JSON.stringify(g).includes(MARK));
    if (kept.length) settings.hooks[event] = kept;
    else delete settings.hooks[event];
  }
  if (settings.hooks && Object.keys(settings.hooks).length === 0) delete settings.hooks;
  writeSettings(settings);
  console.log("usage-guard 已從設定移除，原本的狀態列已還原。腳本與讀數留在 ~/.claude/usage-guard，可手動刪除。");
}

function addHook(hooks, event, group) {
  const list = Array.isArray(hooks[event]) ? hooks[event] : [];
  hooks[event] = list.filter((g) => !JSON.stringify(g).includes(MARK)).concat(group);
}

function printStatus() {
  const cache = readJson(CACHE_FILE);
  const level = currentLevel();
  const age = cache?.t ? Math.round((Date.now() - cache.t) / 60000) : null;
  console.log(JSON.stringify({
    cache, ageMinutes: age, level, warnAt: WARN_AT, stopAt: STOP_AT,
    off: existsSync(OFF_FILE), claudemeter: searchClaudemeter(), settings: SETTINGS_FILE,
  }, null, 2));
}

// ---------- 工具 ----------

function emit(obj) { process.stdout.write(`${JSON.stringify(obj)}\n`); }

function num(v, d) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; }

function formatReset(epochSec) {
  // 以台北時間顯示（使用者所在時區）。
  const d = new Date(epochSec * 1000 + 8 * 3600_000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function pruneState(state) {
  const keys = Object.keys(state);
  if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete state[k];
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

async function readStdinJson() {
  try { return JSON.parse(await readStdin()); } catch { return null; }
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  try { renameSync(tmp, file); } catch { writeFileSync(file, JSON.stringify(value)); rmSync(tmp, { force: true }); }
}

function settingsPath() {
  const file = join(CLAUDE_DIR, "settings.json");
  try { return existsSync(file) ? realpathSync(file) : file; } catch { return file; }
}

function readSettings() {
  if (!existsSync(SETTINGS_FILE)) return {};
  const raw = readFileSync(SETTINGS_FILE, "utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

function backupSettings() {
  if (existsSync(SETTINGS_FILE)) copyFileSync(SETTINGS_FILE, `${SETTINGS_FILE}.usage-guard-backup`);
}

function writeSettings(settings) {
  mkdirSync(dirname(SETTINGS_FILE), { recursive: true });
  writeFileSync(SETTINGS_FILE, `${JSON.stringify(settings, null, 2)}\n`);
}
