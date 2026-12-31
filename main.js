'use strict'
// Main process: transparent always-on-top pet window, tray menu, drag and settings.

const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen, powerMonitor, dialog } = require('electron')
// Transparent windows render as opaque white on some Windows GPU setups; software
// compositing keeps the alpha channel correct.
app.disableHardwareAcceleration()
const fs = require('node:fs')
const path = require('node:path')

if (process.versions && process.versions.electron && !global.__jiminaiCrashHooked) {
  global.__jiminaiCrashHooked = true
  const writeCrash = (kind, err) => {
    const text = `[${new Date().toISOString()}] ${kind}\n${err && err.stack ? err.stack : String(err)}\n\n`
    const targets = []
    if (process.env.PET_CRASH_LOG) targets.push(process.env.PET_CRASH_LOG)
    try { targets.push(path.join(app.getPath('userData'), 'pet-crash.log')) } catch { /* ignore */ }
    for (const file of targets) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.appendFileSync(file, text, 'utf8')
      } catch { /* ignore */ }
    }
    return text
  }
  process.on('uncaughtException', err => {
    const text = writeCrash('uncaughtException', err)
    try {
      if (dialog && typeof dialog.showErrorBox === 'function') {
        dialog.showErrorBox('基米奈桌宠主进程异常', text.slice(0, 1800))
      }
    } catch { /* ignore */ }
    try { app.exit(1) } catch { process.exit(1) }
  })
  process.on('unhandledRejection', reason => {
    writeCrash('unhandledRejection', reason)
  })
}
const { loadSkin, peekVariants, tuckVariant } = require('./lib/skin')
const geometry = require('./lib/window-layout')
const { clearZoneMarks } = require('./lib/package-hygiene')
const { PROXY_MODES, fetchAgyQuota } = require('./lib/agy-quota')
const {
  DEFAULT_PORT: AGENT_BRIDGE_DEFAULT_PORT,
  clampPort: clampAgentPort,
  agentWindowTargets,
  createAgentBridgeServer,
  normalizeHookEvent,
  detectAgents,
  installAgentHook,
  uninstallAgentHook,
  snippetForAgent,
} = require('./lib/agent-bridge')

const SKIN_ID = process.env.PET_SKIN || 'gemini'
const DEMO_STATES = [
  ['思考', 'working'],
  ['子代理', 'delegate'],
  ['需要确认', 'attention'],
  ['完成', 'done'],
  ['失败', 'failed'],
  ['打盹', 'sleep'],
  ['告别', 'bye'],
]

let win = null
let tray = null
let skin = null
let dragging = null
// `mode` replaced the old `workingMode` boolean; workingMode is still written for
// compatibility with an older pet-settings.json (and read as a migration in currentMode).
let settings = {
  skin: SKIN_ID,
  size: 100,
  skinSizes: {},             // per-skin independent size percentages, e.g. { gemini: 100, 'gemini-standard': 140 }
  x: null,
  y: null,
  tucked: null,
  brightness: 1,
  saturation: 1,
  tuckVisible: 0.75,
  mode: 'idle',
  workingMode: false,
  autoStart: false,
  // system-room coupling (see the "系统联动" section of the settings page)
  followIdle: true,          // 用系统空闲时长决定打盹 (no permission needed)
  idleSleepMinutes: 10,
  followApps: false,         // 跟随前台程序 (reads process names only, opt-in)
  appRules: null,            // { working: [exe...], relax: [exe...] }
  // tuck behaviour (see renderer/pet.js): while tucked the pet only shows its tuck drawing
  tuckLock: true,            // 贴边高优先级: play no actions at all while tucked
  tuckClock: false,          // 贴边时报时
  tuckClockMinutes: 15,      // how often (1-60)
  // rotation rhythm, in seconds: the average pause between two rotation drawings. The
  // renderer turns each one into a random window of ±35%, so 30 means "every 19.5-40.5 s".
  rotationIdle: 30,          // 待机 (5-180)
  rotationWorking: 6,        // 工作中 (2-60)
  rotationRelax: 15,         // 放松 (4-120)
  rotationHold: 4.5,         // 每个动作至少停留多久 (1-10, 0.5 步进)
  // Time-of-day greeting cadence across modes
  greetIntervalMinutes: 30,  // 每隔多少分钟主动说一次时段问候 (0 = 仅随待机池随机, 5-180)
  greetInAllModes: true,     // 工作 / 放松模式也自动生效时间问候
  // Antigravity (agy CLI) remaining quota monitor (opt-in; requires agy CLI on the machine)
  agyQuotaEnabled: false,
  agyQuotaMinutes: 10,       // refresh interval in minutes (1-60)
  agyQuotaLowThreshold: 20,  // bubble alert when lowest remaining <= N% (0 = disabled, max 50)
  agyCliPath: '',            // optional override path to agy.exe
  agyProxyMode: 'auto',      // 'auto' (Antigravity settings / system proxy) | 'custom' | 'direct'
  agyProxyUrl: '',           // custom proxy URL when agyProxyMode === 'custom'
  agyRequireProxy: true,     // anti-leak guard: refuse to call agy if no reachable proxy exists
  // Local Agent lifecycle bridge (127.0.0.1 only, opt-in; links Antigravity / Qoder / DeepSeek Harness / etc.)
  agentBridgeEnabled: false,
  agentBridgePort: AGENT_BRIDGE_DEFAULT_PORT,
  agentBridgeWorkBubbles: false,
  agentBridgeTuckNotify: true,
  agentBridgeToolPoses: true,
  agentBridgeAllowClock: false,
}

const MODES = ['idle', 'working', 'relax']

// The foreground program decides which rotation fits, so a name can also mean "away":
// 'idle' is used for games that the user does not want the pet to react to at all.
// Everything is matched case-insensitively against the process name without ".exe".
const DEFAULT_APP_RULES = {
  working: ['wps', 'wpp', 'et', 'winword', 'excel', 'powerpnt', 'onenote', 'outlook',
    'code', 'devenv', 'pycharm64', 'idea64', 'webstorm64', 'goland64', 'clion64', 'rider64',
    'sublime_text', 'notepad++', 'typora', 'obsidian', 'acrobat', 'acrord32', 'foxitreader',
    'origin64', 'origin', 'endnote', 'matlab', 'rstudio', 'zotero', 'mendeley', 'texstudio',
    'winedt', 'texworks', 'xmind', 'visio', 'project', 'navicat', 'ssms', 'mysqlworkbench',
    'termius', 'windows terminal', 'windowsterminal', 'wt', 'mobaxterm', 'xshell', 'putty',
    'sagemailer', 'xwechat', 'wechat', 'dingtalk', 'feishu', 'lark', 'zoom',
    // the apps this pet was built alongside
    '词元工坊', '次元工坊', 'tokenworks', 'dsh'],
  relax: ['steam', 'wegame', 'epicgameslauncher', 'battle.net', 'leagueclient', 'leagueclientux',
    'tslgame', 'valorant', 'cs2', 'gta5', 'minecraft', 'genshinimpact', 'yuanshen', 'starrail',
    'potplayermini64', 'vlc', 'mpc-hc64', 'mpc-be64', 'mpc-be', 'bilibili', '哔哩哔哩',
    'cloudmusic', 'qqmusic', 'spotify', 'kugou', 'foobar2000', 'iqiyi', 'qqlive', 'youku',
    'netflix', 'mpv', 'mpc-hc', 'hidemymail', 'streamlink', 'douyin', 'tiktok'],
}

/** The rotation the pet is running: 待机 / 工作中 / 放松. */
function currentMode() {
  const stored = typeof settings.mode === 'string' ? settings.mode : ''
  if (MODES.includes(stored)) return stored
  return settings.workingMode ? 'working' : 'idle'
}

function sendMode(extra) {
  if (!win) return
  const mode = currentMode()
  win.webContents.send('pet:state', { state: 'mode', mode, working: mode === 'working', ...(extra || {}) })
}

function sendSleep(asleep) {
  if (!win) return
  win.webContents.send('pet:state', { state: asleep ? 'sleep' : 'awake' })
}

function setMode(mode) {
  if (!MODES.includes(mode) || mode === currentMode()) return
  settings.mode = mode
  settings.workingMode = mode === 'working'
  // A manual mode change pauses foreground-app automation for 15 minutes so it does not
  // fight the user right after they pick a mode by hand.
  appManualHoldUntil = Date.now() + APP_MANUAL_HOLD_MS
  appCandidate = null
  saveSettings()
  sendMode({ manual: true })
  buildTray()          // the 模式 submenu carries radio marks
}

// ---------------------------------------------------------------- autostart
// The login item is (re)registered from the settings file, but read back from the OS so the
// checkbox shows what Windows really has. Re-asserting on every start keeps the entry
// pointing at the current location of this folder.
function loginItemDescriptor() {
  return {
    path: process.execPath,
    args: app.isPackaged ? [] : [__dirname],
  }
}

function loginItemEnabled() {
  try {
    return Boolean(app.getLoginItemSettings(loginItemDescriptor()).openAtLogin)
  } catch {
    return Boolean(settings.autoStart)
  }
}

function applyLoginItem(enabled) {
  const wanted = enabled === undefined ? Boolean(settings.autoStart) : Boolean(enabled)
  try {
    app.setLoginItemSettings({ ...loginItemDescriptor(), openAtLogin: wanted })
    settings.autoStart = wanted
  } catch (error) {
    console.warn('pet: cannot update the login item:', error.message)
  }
}

// ---------------------------------------------------------------- system-room coupling
// Two independent, opt-in-on-the-cheap sources make the pet follow what the user is doing.
//
// 1) idle time (no permission at all): `powerMonitor.getSystemIdleTime()` is the same number
//    Windows uses for the screensaver. When the machine has been untouched for N minutes the
//    pet naps; the first mouse move wakes it up again.
// 2) foreground program (reads the *process name* only, never window titles or file names):
//    a small PowerShell helper reports the foreground process, and the rules table maps it to
//    a rotation. This is a normal-user permission, but it *is* looking at other programs, so
//    it stays off until the user turns it on and explains exactly what it reads.

const IDLE_POLL_MS = 15000
const APP_POLL_MS = 3000
const APP_CONFIRM_MS = 8000        // a program must stay in front this long before switching
const APP_MANUAL_HOLD_MS = 15 * 60 * 1000

let idleTimer = null
let idleSleeping = false
let appWatcher = null
let appCandidate = null            // { mode, since }
let appManualHoldUntil = 0         // a manual mode change pauses the automatic one

function startIdleWatch() {
  stopIdleWatch()
  if (!settings.followIdle) { idleSleeping = false; return }
  idleTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return
    let idleSeconds = 0
    try {
      idleSeconds = powerMonitor.getSystemIdleTime()
    } catch {
      return
    }
    const limit = Math.max(1, Number(settings.idleSleepMinutes) || 10) * 60
    const agentBusy = Boolean(agentBridge && agentBridge.status().activeCount > 0)
    const asleep = idleSeconds >= limit && !agentBusy
    if (asleep === idleSleeping) return
    idleSleeping = asleep
    console.log('pet: system idle ' + idleSeconds + 's -> ' + (asleep ? 'napping' : 'awake'))
    sendSleep(asleep)
  }, IDLE_POLL_MS)
}

function stopIdleWatch() {
  if (idleTimer) clearInterval(idleTimer)
  idleTimer = null
}

/** Names are compared without ".exe" and in lower case, so the rules stay readable. */
function normalizeExe(name) {
  return String(name || '').trim().toLowerCase().replace(/\.exe$/, '')
}

function appRules() {
  const rules = settings.appRules && typeof settings.appRules === 'object' ? settings.appRules : DEFAULT_APP_RULES
  const clean = list => (Array.isArray(list) ? [...new Set(list.map(normalizeExe).filter(Boolean))] : [])
  return { working: clean(rules.working), relax: clean(rules.relax) }
}

function modeForApp(exe) {
  const name = normalizeExe(exe)
  if (!name) return null
  const rules = appRules()
  if (rules.relax.includes(name)) return 'relax'
  if (rules.working.includes(name)) return 'working'
  return null
}

// One long-lived PowerShell process instead of spawning one per poll: no console flash, no
// per-tick process creation. It only prints process names; the pet never asks for titles.
const APP_WATCH_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PetForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  public static extern bool QueryFullProcessImageName(IntPtr handle, uint flags, System.Text.StringBuilder name, ref uint size);
  public static string Name() {
    try {
      IntPtr h = GetForegroundWindow();
      if (h == IntPtr.Zero) return "";
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == 0) return "";
      IntPtr p = OpenProcess(0x1000, false, pid);
      if (p == IntPtr.Zero) return "";
      try {
        var sb = new System.Text.StringBuilder(1024);
        uint size = 1024;
        if (!QueryFullProcessImageName(p, 0, sb, ref size)) return "";
        return System.IO.Path.GetFileNameWithoutExtension(sb.ToString());
      } finally { CloseHandle(p); }
    } catch { return ""; }
  }
}
'@
while ($true) {
  Write-Output ([PetForeground]::Name())
  Start-Sleep -Milliseconds ${APP_POLL_MS}
}
`

function startAppWatch() {
  stopAppWatch()
  if (!settings.followApps) return
  let child
  try {
    const { spawn } = require('node:child_process')
    child = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-Command', APP_WATCH_SCRIPT],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (error) {
    console.warn('pet: cannot start the app watcher:', error.message)
    return
  }
  appWatcher = child
  let buffered = ''
  child.stdout.on('data', chunk => {
    buffered += chunk.toString('utf8')
    const lines = buffered.split(/\r?\n/)
    buffered = lines.pop() || ''
    for (const line of lines) considerForeground(line)
  })
  child.on('error', error => console.warn('pet: app watcher error:', error.message))
  child.on('exit', () => { appWatcher = null })
  console.log('pet: following the foreground program (process names only)')
}

function stopAppWatch() {
  if (appWatcher) {
    try { appWatcher.kill() } catch { /* already gone */ }
    appWatcher = null
  }
  appCandidate = null
}

// Switching on a single glance is jarring: the same program has to stay in front for
// APP_CONFIRM_MS, and a manual mode choice pauses the automation for 15 minutes.
function considerForeground(exe) {
  if (!settings.followApps) return
  // 贴边高优先级: while the pet hangs off the screen edge the edge owns its state. The
  // foreground program must not turn it into 「工作中/放松」 behind the border, otherwise the
  // pet comes back out already switched (and a settings save while tucked used to draw a
  // full-body working sprite into the narrow tucked window). The next sample after leaving
  // the edge runs this again, so automation resumes by itself.
  if (settings.tucked) { appCandidate = null; return }
  const mode = modeForApp(exe)
  if (!mode) { appCandidate = null; return }
  const now = Date.now()
  if (appManualHoldUntil > now) return
  if (!appCandidate || appCandidate.mode !== mode) {
    appCandidate = { mode, since: now }
    return
  }
  if (now - appCandidate.since < APP_CONFIRM_MS) return
  if (mode !== currentMode()) {
    console.log('pet: foreground ' + normalizeExe(exe) + ' -> mode ' + mode)
    applyAutomaticMode(mode)
  }
}

function applyAutomaticMode(mode) {
  if (!MODES.includes(mode) || mode === currentMode()) return
  // Belt and braces: nothing automatic may change the mode while tucked.
  if (settings.tucked) return
  settings.mode = mode
  settings.workingMode = mode === 'working'
  saveSettings()
  sendMode({ auto: true })
  buildTray()
}

// ---------------------------------------------------------------- Antigravity CLI quota monitor
// Opt-in (default off) so the pet remains strictly offline by default. When enabled, calls
// the official non-interactive `agy usage --json` command (consumes zero tokens).
const AGY_ALERT_COOLDOWN_MS = 60 * 60 * 1000
let agyQuotaTimer = null
let agyQuotaState = null
let agyQuotaBusy = false
let agyPendingAnnounce = false
let agyLowAlertActive = false
let agyLastAlertAt = 0

function agyQuotaMinutes() {
  return Math.min(60, Math.max(1, Math.round(Number(settings.agyQuotaMinutes) || 10)))
}

function agyQuotaThreshold() {
  const n = Number(settings.agyQuotaLowThreshold)
  if (!Number.isFinite(n)) return 20
  return Math.min(50, Math.max(0, Math.round(n)))
}

function announceAgyQuota(snapshot, asWarning) {
  if (!win || win.isDestroyed() || !snapshot) return
  if (asWarning) {
    let line = snapshot.compactSummary || snapshot.summary || '暂未获取到反重力额度'
    if (snapshot.ok && snapshot.lowestItem) {
      const item = snapshot.lowestItem
      const reset = item.resetText ? `（${item.resetText}）` : ''
      const isCat = skin && skin.id && skin.id.startsWith('gemini')
      const isDragon = skin && skin.id && skin.id.startsWith('white-dragon')
      line = isCat
        ? `反重力额度偏低啦：${item.label} 仅剩 ${item.percent}%${reset} 喵～`
        : (isDragon
          ? `反重力额度偏低：${item.label} 仅剩 ${item.percent}%${reset}，请留意星轨算力余量。`
          : `反重力额度偏低：${item.label} 仅剩 ${item.percent}%${reset}`)
    }
    win.webContents.send('pet:state', { state: 'attention', line })
    return
  }
  const text = snapshot.compactSummary || snapshot.summary || '暂未获取到反重力额度'
  win.webContents.send('pet:state', { state: 'bubble', line: text, ms: 6500, force: true, owner: 'quota' })
}

function sendAgyQueryingBubble() {
  if (!win || win.isDestroyed()) return
  win.webContents.send('pet:state', { state: 'bubble', line: '正在查询反重力额度…', ms: 32000, force: true, owner: 'quota' })
}

async function interactiveQueryAgyQuota() {
  sendAgyQueryingBubble()
  if (agyQuotaBusy) {
    // A background poll is already in flight; flag it so its result announces immediately.
    agyPendingAnnounce = true
    return agyQuotaState
  }
  return refreshAgyQuota({ announce: true })
}

function agyProxyMode() {
  return PROXY_MODES.includes(settings.agyProxyMode) ? settings.agyProxyMode : 'auto'
}

async function refreshAgyQuota(options = {}) {
  if (agyQuotaBusy && agyQuotaState) return agyQuotaState
  agyQuotaBusy = true
  try {
    const cliPath = options.cliPath !== undefined ? String(options.cliPath || '').trim() : settings.agyCliPath
    const proxyMode = PROXY_MODES.includes(options.proxyMode) ? options.proxyMode : agyProxyMode()
    const proxyUrl = options.proxyUrl !== undefined ? String(options.proxyUrl || '').trim() : String(settings.agyProxyUrl || '')
    const requireProxy = typeof options.requireProxy === 'boolean' ? options.requireProxy : (settings.agyRequireProxy !== false)
    const snapshot = await fetchAgyQuota({ cliPath, proxyMode, proxyUrl, requireProxy })
    agyQuotaState = snapshot
    if (tray) buildTray()
    const shouldAnnounce = Boolean(options.announce || agyPendingAnnounce)
    agyPendingAnnounce = false
    if (shouldAnnounce) {
      announceAgyQuota(snapshot, false)
    } else if (settings.agyQuotaEnabled && snapshot.ok && Number.isFinite(snapshot.lowestPercent)) {
      const threshold = agyQuotaThreshold()
      if (threshold > 0 && snapshot.lowestPercent <= threshold) {
        const now = Date.now()
        if (!agyLowAlertActive || (now - agyLastAlertAt >= AGY_ALERT_COOLDOWN_MS)) {
          agyLowAlertActive = true
          agyLastAlertAt = now
          announceAgyQuota(snapshot, true)
        }
      } else if (snapshot.lowestPercent > threshold + 5) {
        agyLowAlertActive = false
      }
    }
    return snapshot
  } catch (error) {
    const msg = '读取反重力额度失败：' + (error && error.message ? error.message : String(error))
    agyQuotaState = { ok: false, status: 'error', checkedAt: Date.now(), items: [], lowestPercent: null, lowestItem: null, credits: null, plan: '', summary: msg, error: msg }
    if (tray) buildTray()
    return agyQuotaState
  } finally {
    agyQuotaBusy = false
  }
}

function stopAgyQuotaWatch() {
  if (agyQuotaTimer) clearInterval(agyQuotaTimer)
  agyQuotaTimer = null
  agyLowAlertActive = false
}

function startAgyQuotaWatch() {
  stopAgyQuotaWatch()
  if (!settings.agyQuotaEnabled) return
  refreshAgyQuota({ announce: false }).catch(() => {})
  agyQuotaTimer = setInterval(() => {
    refreshAgyQuota({ announce: false }).catch(() => {})
  }, agyQuotaMinutes() * 60000)
}

function formatClockHHMM(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = n => String(n).padStart(2, '0')
  return pad(d.getHours()) + ':' + pad(d.getMinutes())
}

function agyTraySubmenu() {
  const items = []
  const st = agyQuotaState
  if (!st) {
    items.push({ label: '尚未查询（点中键或下方菜单立即查）', enabled: false })
  } else if (st.ok) {
    const route = st.proxyUrl ? `${st.proxyUrl}（${st.proxySource || '代理'}）` : (st.proxySource || '直连')
    const head = (st.plan ? st.plan + ' · ' : '') + '更新于 ' + formatClockHHMM(st.checkedAt)
    items.push({ label: head, enabled: false })
    items.push({ label: '出口路线：' + route, enabled: false })
    if (st.items && st.items.length) {
      for (const item of st.items.slice(0, 8)) {
        const tail = item.resetText ? `（${item.resetText}）` : ''
        items.push({ label: `${item.label}：${item.percent}%${tail}`, enabled: false })
      }
    }
    if (Number.isFinite(st.credits)) {
      items.push({ label: `AI Credits：${st.credits}`, enabled: false })
    }
    if ((!st.items || !st.items.length) && st.planSummary) {
      items.push({ label: st.planSummary, enabled: false })
    }
  } else {
    items.push({ label: st.error || '未能读取反重力额度', enabled: false })
  }
  items.push({ type: 'separator' })
  items.push({ label: '立即查询并气泡播报', click: () => { interactiveQueryAgyQuota().catch(() => {}) } })
  if (st) {
    items.push({ label: '气泡再报一次上次结果', click: () => announceAgyQuota(st, false) })
  }
  return items
}

// ---------------------------------------------------------------- local Agent lifecycle bridge
// Strictly opt-in and loopback-only (127.0.0.1). Receives official Hook payloads from
// Antigravity, Qoder, DeepSeek Harness (dsh / 词元工坊), Claude Code, Cursor, Gemini CLI,
// Codex, or any custom script, driving the pet's working (think/read/write/search/run/delegate),
// attention, done, and failed animations.
let agentBridge = null
let agentBridgeState = { running: false, port: AGENT_BRIDGE_DEFAULT_PORT, error: '', activeCount: 0, active: null, lastEvent: null }

function agentEnvPaths() {
  const env = { userData: app.getPath('userData') }
  if (process.env.PET_AGENT_TEST_HOME) env.homeDir = process.env.PET_AGENT_TEST_HOME
  if (process.env.PET_AGENT_TEST_APPDATA) env.appData = process.env.PET_AGENT_TEST_APPDATA
  return env
}

function agentBridgePort() {
  return clampAgentPort(settings.agentBridgePort, AGENT_BRIDGE_DEFAULT_PORT)
}

// ---------------------------------------------------------------- always-on-top Z-order guard
// On Windows 10/11, 'floating' is a lower topmost tier that easily slips behind the taskbar,
// floating popups, fullscreen exits, or Alt+Tab/Win+D. Using 'screen-saver' + relativeLevel 1
// plus a focus-safe periodic/event re-assert keeps the pet reliably on top without stealing focus.
const TOPMOST_LEVEL = 'screen-saver'
const TOPMOST_GUARD_MS = 3000
let topmostTimer = null
let contextMenuGraceUntil = 0
let contextMenuOpen = false
let settingsFocused = false
let settingsOpenedAt = 0
let agentJumpUntil = 0
let trayMenu = null
let settingsWin = null

function isAgentJumpActive() {
  return agentJumpUntil === Infinity || Date.now() < agentJumpUntil
}

// Keep the pet ALWAYS in the topmost band (NEVER call win.setAlwaysOnTop(false)!) so regular
// apps like Chrome/Antigravity can never bury the pet. Instead, when Settings is focused we
// elevate Settings above the pet (and pause pet.moveTop); when Settings blurs/closes we drop
// ONLY Settings back to normal Z-order while the pet stays on top of every regular window.
function isSettingsAbovePet() {
  if (!settingsWin || settingsWin.isDestroyed()) {
    settingsFocused = false
    return false
  }
  const minimized = typeof settingsWin.isMinimized === 'function' && settingsWin.isMinimized()
  const visible = typeof settingsWin.isVisible === 'function' ? settingsWin.isVisible() : true
  if (minimized || !visible) {
    settingsFocused = false
    return false
  }
  const focused = typeof settingsWin.isFocused === 'function' && settingsWin.isFocused()
  return Boolean(settingsFocused || focused)
}

function elevateSettingsAbovePet() {
  settingsFocused = true
  contextMenuGraceUntil = 0
  if (!settingsWin || settingsWin.isDestroyed()) return
  try {
    settingsWin.setAlwaysOnTop(true, TOPMOST_LEVEL, 2)
    if (typeof settingsWin.moveTop === 'function') settingsWin.moveTop()
  } catch { /* ignore */ }
}

function releaseSettingsAbovePet() {
  settingsFocused = false
  if (settingsWin && !settingsWin.isDestroyed()) {
    try { settingsWin.setAlwaysOnTop(false) } catch { /* ignore */ }
  }
  ensureTopmost(true)
}

function ensureTopmost(allowMoveTop = true) {
  if (!win || win.isDestroyed() || quitting) return
  if (isSettingsAbovePet()) return
  if (contextMenuOpen || Date.now() < contextMenuGraceUntil) return
  try {
    win.setAlwaysOnTop(true, TOPMOST_LEVEL, 1)
    if (allowMoveTop && typeof win.moveTop === 'function') {
      win.moveTop()
    }
  } catch { /* ignore */ }
}

function startTopmostWatch() {
  stopTopmostWatch()
  topmostTimer = setInterval(() => {
    if (!win || win.isDestroyed() || quitting) return
    // Recover cleanly if Win+D / Show Desktop minimized or buried the pet window.
    if (typeof win.isMinimized === 'function' && win.isMinimized()) {
      try { win.restore() } catch { /* ignore */ }
    }
    ensureTopmost(true)
  }, TOPMOST_GUARD_MS)
}

function stopTopmostWatch() {
  if (topmostTimer) clearInterval(topmostTimer)
  topmostTimer = null
}

function dispatchAgentState(ev) {
  if (!ev || !ev.phase) return
  if (agentBridge) agentBridgeState = agentBridge.status()
  if (!win || win.isDestroyed()) return
  if (ev.phase === 'attention' || ev.phase === 'done' || ev.phase === 'failed') {
    ensureTopmost(true)
  }
  const holdDuration = Number(ev.holdMs) || (ev.phase === 'failed' ? 5500 : (ev.phase === 'done' ? 4500 : 12000))
  if (ev.phase === 'attention') agentJumpUntil = Infinity
  else if (ev.phase === 'done' || ev.phase === 'failed') agentJumpUntil = Date.now() + holdDuration
  else if (ev.phase === 'working' || ev.phase === 'idle') agentJumpUntil = 0
  const pose = ev.phase === 'working' && settings.agentBridgeToolPoses === false ? 'think' : (ev.pose || ev.phase)
  const showBubble = ev.phase === 'attention' || ev.phase === 'done' || ev.phase === 'failed'
    ? true
    : (ev.phase === 'working' ? Boolean(settings.agentBridgeWorkBubbles) : false)
  win.webContents.send('pet:state', {
    state: 'agent',
    phase: ev.phase,
    pose,
    source: ev.source || 'custom',
    agent: ev.label || '',
    cwd: ev.cwd || '',
    line: ev.line || '',
    detail: ev.detail || '',
    scheduleSpan: ev.scheduleSpan || '',
    isScheduleWait: Boolean(ev.isScheduleWait),
    remainingTasks: Number(ev.remainingTasks) || 0,
    customLine: Boolean(ev.customLine),
    holdMs: ev.holdMs || 0,
    showBubble,
    tuckNotify: settings.agentBridgeTuckNotify !== false,
    allowClock: Boolean(settings.agentBridgeAllowClock),
  })
}

// Local-only Win32 window activation: brings the originating Agent's window (matching process
// name and, when multiple windows exist, preferring the project folder title from `cwd`) back
// to the foreground when the user clicks an attention / done / failed notification.
const FOCUS_AGENT_PS = `
$ErrorActionPreference = 'SilentlyContinue'
$raw = $env:PET_FOCUS_TARGET
if (-not $raw) { Write-Output 'NO_TARGET'; exit 0 }
$cfg = $raw | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class PetWindowFocus {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  public class WinInfo { public IntPtr Handle; public uint Pid; public string Title; }
  public static List<WinInfo> ListVisible() {
    var list = new List<WinInfo>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      int len = GetWindowTextLength(h);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(h, sb, sb.Capacity);
      uint pid; GetWindowThreadProcessId(h, out pid);
      list.Add(new WinInfo { Handle = h, Pid = pid, Title = sb.ToString() });
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static bool Activate(IntPtr hWnd) {
    if (hWnd == IntPtr.Zero) return false;
    if (IsIconic(hWnd)) ShowWindow(hWnd, 9);
    IntPtr fg = GetForegroundWindow();
    uint fgPid;
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
    uint curThread = GetCurrentThreadId();
    uint targetPid;
    uint targetThread = GetWindowThreadProcessId(hWnd, out targetPid);
    bool attachedFg = false, attachedTarget = false;
    try {
      if (fgThread != 0 && fgThread != curThread) attachedFg = AttachThreadInput(curThread, fgThread, true);
      if (targetThread != 0 && targetThread != curThread) attachedTarget = AttachThreadInput(curThread, targetThread, true);
      BringWindowToTop(hWnd);
      return SetForegroundWindow(hWnd);
    } finally {
      if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
      if (attachedFg) AttachThreadInput(curThread, fgThread, false);
    }
  }
}
'@
$procs = @{}
foreach ($p in (Get-Process)) { $procs[$p.Id] = $p.ProcessName }
$wantProcs = @()
if ($cfg.processes) { $wantProcs = @($cfg.processes | ForEach-Object { ([string]$_).ToLowerInvariant() }) }
$hints = @()
if ($cfg.titleHints) { $hints = @($cfg.titleHints | ForEach-Object { ([string]$_).ToLowerInvariant() }) }
$proj = if ($cfg.projectName) { ([string]$cfg.projectName).ToLowerInvariant() } else { '' }
$bestScore = 0
$bestWin = $null
$bestProc = ''
foreach ($w in [PetWindowFocus]::ListVisible()) {
  $pname = if ($procs.ContainsKey([int]$w.Pid)) { ([string]$procs[[int]$w.Pid]).ToLowerInvariant() } else { '' }
  if (-not $pname -or $pname -eq 'jiminaipet') { continue }
  $titleLower = $w.Title.ToLowerInvariant()
  $score = 0
  $idx = [Array]::IndexOf($wantProcs, $pname)
  if ($idx -ge 0) { $score += (120 - [Math]::Min($idx * 6, 48)) }
  foreach ($h in $hints) {
    if ($h -and $titleLower.Contains($h)) { $score += 35; break }
  }
  if ($proj -and $titleLower.Contains($proj)) { $score += 70 }
  if ($score -gt $bestScore) {
    $bestScore = $score
    $bestWin = $w
    $bestProc = $pname
  }
}
if ($bestWin -ne $null -and $bestScore -ge 35) {
  [void][PetWindowFocus]::Activate($bestWin.Handle)
  Write-Output ("OK:" + $bestProc)
} else {
  Write-Output 'NOT_FOUND'
}
`

function focusAgentWindow(source, cwd) {
  const targets = agentWindowTargets(source, cwd)
  if (process.env.PET_TEST_SKIP_FOCUS === '1') {
    return Promise.resolve({ ok: true, matched: targets.processes[0] || targets.source, targets })
  }
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, error: 'unsupported_platform', targets })
  }
  return new Promise(resolve => {
    try {
      const { execFile } = require('node:child_process')
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', FOCUS_AGENT_PS],
        {
          windowsHide: true,
          timeout: 3000,
          maxBuffer: 64 * 1024,
          env: { ...process.env, PET_FOCUS_TARGET: JSON.stringify(targets) },
        },
        (error, stdout) => {
          const out = String(stdout || '').trim()
          if (!error && out.startsWith('OK:')) {
            // Re-assert pet topmost without stealing focus back from the newly activated Agent window.
            setTimeout(() => ensureTopmost(false), 120)
            resolve({ ok: true, matched: out.slice(3), targets })
          } else {
            resolve({ ok: false, error: out || (error && error.message) || 'not_found', targets })
          }
        },
      )
    } catch (error) {
      resolve({ ok: false, error: error.message, targets })
    }
  })
}

async function stopAgentBridge() {
  if (agentBridge) {
    const prev = agentBridge
    agentBridge = null
    try { await prev.stop() } catch { /* ignore */ }
  }
  agentBridgeState = { running: false, port: agentBridgePort(), error: '', activeCount: 0, active: null, lastEvent: null }
}

async function startAgentBridge() {
  await stopAgentBridge()
  if (!settings.agentBridgeEnabled) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('pet:state', { state: 'agent', phase: 'idle' })
    }
    return agentBridgeState
  }
  const port = agentBridgePort()
  const instance = createAgentBridgeServer({
    port,
    onEmit: dispatchAgentState,
  })
  agentBridge = instance
  const started = await instance.start()
  agentBridgeState = instance.status()
  if (started.ok) {
    console.log('pet: agent bridge listening on 127.0.0.1:' + agentBridgeState.port)
  } else {
    console.warn('pet: agent bridge failed on port ' + port + ':', started.error)
  }
  return agentBridgeState
}

function agentBridgeSnapshot() {
  const status = agentBridge ? agentBridge.status() : { ...agentBridgeState, port: agentBridgePort() }
  return {
    ...status,
    agents: detectAgents(agentEnvPaths()),
  }
}

// Reveal ratio bounds. Below 0.5 the pet would be a sliver, and above `skin.tuck.max`
// the tuck drawing's own cut edge would step out from behind the screen border.
const TUCK_MIN = 0.5
const TUCK_MAX_DEFAULT = 0.75

function tuckUpper() {
  return (skin && skin.tuck && skin.tuck.max) || TUCK_MAX_DEFAULT
}

/** Clamp a reveal ratio into what this skin can actually show. */
function clampTuckVisible(value) {
  const next = Number(value)
  if (!Number.isFinite(next)) return TUCK_MAX_DEFAULT
  return Math.min(tuckUpper(), Math.max(TUCK_MIN, next))
}

function tuckRatio() {
  return clampTuckVisible(settings.tuckVisible)
}

// A skin may draw its tuck art for a narrower canvas than its current frame (the Q skin
// grew from 500 to 630 wide so the wide poses fit at full scale). `tuck.reference` is that
// original canvas width: scaling the reveal by reference/frame.width keeps the visible
// fraction of the character exactly as it was designed.
function tuckGeometryRatio() {
  const base = tuckRatio()
  const ref = skin && skin.tuck && skin.tuck.reference
  const frameWidth = skin && skin.frame && skin.frame.width
  if (!ref || !frameWidth) return base
  return base * (ref / frameWidth)
}

// Tuck drawings: a skin with a "tuck" block ships two of them and the reveal
// ratio decides which one shows (see tuckVariant() in lib/skin.js); skins
// without it fall back to the old random pick.
function pickPeekVariant(side, ratio) {
  if (process.env.PET_PEEK_VARIANT) return process.env.PET_PEEK_VARIANT
  const fixed = skin && skin.tuck ? tuckVariant(skin, side, ratio === undefined ? tuckRatio() : ratio) : null
  if (fixed) return fixed
  const pool = peekVariants(skin, side)
  return pool[Math.floor(Math.random() * pool.length)]
}

function visibleWindowSpan(side, explicitArea) {
  if (!win) return null
  const bounds = win.getBounds()
  const targetSide = side || settings.tucked
  const area = explicitArea || (targetSide ? displayForTucked(bounds, targetSide).workArea : displayFor(bounds, bounds).workArea)
  const minX = Math.max(0, area.x - bounds.x)
  const maxX = Math.min(bounds.width, area.x + area.width - bounds.x)
  if (maxX - minX < 20) return null
  return [Math.round(minX), Math.round(maxX)]
}

function tuckOffsetXFor(side, explicitArea) {
  if (!win || !skin) return 0
  const targetSide = side || settings.tucked
  if (!targetSide) return 0
  const layout = layoutFor(skin, settings.size)
  const bounds = win.getBounds()
  const area = explicitArea || displayForTucked(bounds, targetSide).workArea
  const target = geometry.tuckedWindowPosition(area, layout, targetSide, bounds.y, tuckGeometryRatio())
  return Number(target.petOffsetX) || 0
}

function sendPeekState(side, ratio, explicitArea) {
  if (!win) return
  win.webContents.send('pet:state', {
    state: 'peek',
    facing: side,
    variant: pickPeekVariant(side, ratio),
    ratio: tuckRatio(),
    offsetX: tuckOffsetXFor(side, explicitArea),
    visibleSpan: visibleWindowSpan(side, explicitArea),
  })
}

/** Tuck behaviour travels with the skin payload so a settings edit needs no restart. */
function tuckOptions() {
  return {
    lock: Boolean(settings.tuckLock),
    clock: Boolean(settings.tuckClock),
    clockMinutes: Math.min(60, Math.max(1, Math.round(Number(settings.tuckClockMinutes) || 15))),
  }
}

// ---------------------------------------------------------------- rotation rhythm
// The same "travels with the skin payload" trick as tuckOptions: a settings edit is applied
// without a restart. Values are in seconds; the renderer gets millisecond windows.
const ROTATION_JITTER = 0.35

function clampRotation(value, fallback, min, max) {
  const next = Number(value)
  if (!Number.isFinite(next)) return fallback
  return Math.min(max, Math.max(min, next))
}

function rotationSeconds() {
  return {
    idle: clampRotation(settings.rotationIdle, 30, 5, 180),
    working: clampRotation(settings.rotationWorking, 6, 2, 60),
    relax: clampRotation(settings.rotationRelax, 15, 4, 120),
    hold: clampRotation(settings.rotationHold, 4.5, 1, 10),
  }
}

/** A ±35% random window around the chosen average, in milliseconds. */
function jitterWindow(seconds) {
  return [Math.round(seconds * (1 - ROTATION_JITTER) * 1000), Math.round(seconds * (1 + ROTATION_JITTER) * 1000)]
}

function greetIntervalMinutes() {
  const n = Number(settings.greetIntervalMinutes)
  if (!Number.isFinite(n)) return 30
  if (n <= 0) return 0
  return Math.min(180, Math.max(5, Math.round(n)))
}

function paceOptions() {
  const next = rotationSeconds()
  const greetMins = greetIntervalMinutes()
  return {
    idleGap: jitterWindow(next.idle),
    workGap: jitterWindow(next.working),
    relaxGap: jitterWindow(next.relax),
    idleHold: jitterWindow(next.hold),
    greetIntervalMs: greetMins > 0 ? greetMins * 60000 : 0,
    greetInAllModes: settings.greetInAllModes !== false,
    agentAllowClock: Boolean(settings.agentBridgeAllowClock),
  }
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'pet-settings.json')
}

// User overrides live next to the settings file, not inside the skin package, so a skin
// update never throws away someone's custom lines.
function overridesPath() {
  return path.join(app.getPath('userData'), 'pet-overrides.json')
}

function readOverrides() {
  try {
    const raw = JSON.parse(fs.readFileSync(overridesPath(), 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function writeOverrides(next) {
  try {
    fs.mkdirSync(path.dirname(overridesPath()), { recursive: true })
    fs.writeFileSync(overridesPath(), JSON.stringify(next, null, 2))
  } catch (error) {
    console.warn('pet: cannot save overrides:', error.message)
  }
}

function cleanLines(list) {
  if (!Array.isArray(list)) return null
  const out = list
    .map(text => String(text == null ? '' : text).trim())
    .filter(text => text.length > 0 && text.length <= 120)
  return out.length ? out.slice(0, 8) : null
}

/** Keep only names this skin actually ships, in order, at most 16. Tuck drawings are not
 *  part of any rotation: they are half-body poses that only make sense behind a screen
 *  edge, so they are refused here even if someone hand-edits the overrides file. */
function cleanStatePool(list, animations) {
  if (!Array.isArray(list)) return null
  const out = []
  for (const name of list) {
    const key = String(name == null ? '' : name).trim()
    if (!key || !animations[key] || /^peek/i.test(key) || out.includes(key)) continue
    out.push(key)
    if (out.length >= 16) break
  }
  return out.length ? out : null
}

/** Rotation pools are per skin: the Q and the standard skin ship different poses. Older
 *  files stored a flat { idle, working, relax } block for whichever skin was active. */
function stateOverridesFor(ov, skinId) {
  const states = ov && ov.states
  if (!states || typeof states !== 'object') return null
  if (Array.isArray(states.idle) || Array.isArray(states.working) || Array.isArray(states.relax)) {
    return skinId === settings.skin ? states : null
  }
  const perSkin = states[skinId]
  return perSkin && typeof perSkin === 'object' ? perSkin : null
}

function perSkinMapFor(ov, bySkinKey, legacyKey, skinId) {
  if (!ov || typeof ov !== 'object') return null
  const bySkin = ov[bySkinKey]
  if (bySkin && typeof bySkin === 'object' && Object.prototype.hasOwnProperty.call(bySkin, skinId)) {
    const own = bySkin[skinId]
    return own && typeof own === 'object' ? own : null
  }
  // Legacy v1.0.0 flat overrides belong only to the original gemini skins so a new character
  // (like white-dragon) never inherits catgirl lines edited before per-skin line storage existed.
  if (ov[legacyKey] && typeof ov[legacyKey] === 'object' && /^gemini\b/.test(skinId)) {
    return ov[legacyKey]
  }
  return null
}

/** Merge the user's per-skin overrides into a freshly loaded skin. */
function applyOverrides(target) {
  const ov = readOverrides()
  const linesOv = perSkinMapFor(ov, 'linesBySkin', 'lines', target.id)
  if (linesOv) {
    for (const [key, value] of Object.entries(linesOv)) {
      const list = cleanLines(value)
      if (list) target.lines[key] = list
    }
  }
  // user-chosen rotation pools (待机 / 工作中 / 放松) from the settings page
  const pools = stateOverridesFor(ov, target.id)
  if (pools) {
    for (const mode of MODES) {
      const pool = cleanStatePool(pools[mode], target.animations)
      if (pool) target.states[mode] = pool
    }
  }
  const animOv = perSkinMapFor(ov, 'lineAnimationsBySkin', 'lineAnimations', target.id)
  target.lineAnimations = animOv || null
  // per-time-window lines (the greet* entries); matched by index, labels come from the skin
  const winOv = perSkinMapFor(ov, 'lineWindowsBySkin', 'lineWindows', target.id)
  if (winOv && target.lineWindows) {
    for (const [key, wins] of Object.entries(winOv)) {
      const base = target.lineWindows[key]
      if (!Array.isArray(base) || !Array.isArray(wins)) continue
      target.lineWindows[key] = base.map((win, index) => {
        const patch = wins[index]
        const list = patch && Array.isArray(patch.list) ? cleanLines(patch.list) : null
        return list ? { ...win, list } : win
      })
    }
  }
  return target
}

function readSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    if (raw && typeof raw === 'object') settings = { ...settings, ...raw }
  } catch {
    // First run or an unreadable file: defaults apply.
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true })
    fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2))
  } catch (error) {
    console.warn('pet: cannot save settings:', error.message)
  }
}

function loadSelectedSkin() {
  const candidates = [settings.skin, SKIN_ID, 'gemini']
  for (const id of candidates) {
    try {
      return applyOverrides(loadSkin(path.join(__dirname, 'skins', id)))
    } catch (error) {
      console.warn('pet: skin "' + id + '" rejected:', error.message)
    }
  }
  return null
}

function availableSkins() {
  const root = path.join(__dirname, 'skins')
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'skin.json')))
      .map(entry => {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(root, entry.name, 'skin.json'), 'utf8'))
          const label = meta && typeof meta.name === 'object' ? (meta.name.zh || meta.name['zh-CN'] || meta.name.en) : entry.name
          return { id: entry.name, label: label || entry.name }
        } catch {
          return { id: entry.name, label: entry.name }
        }
      })
  } catch {
    return []
  }
}

// What the renderer needs to know about a skin. Sent on first load and again on every
// skin switch, so switching never has to reload the whole page (that reload is what made
// the swap take 1-2 s and left the window at the old frame size, clipping the pet).
function skinPayload() {
  return {
    id: skin.id,
    name: skin.name,
    frame: skin.frame,
    animations: skin.animations,
    states: skin.states,
    schedule: skin.schedule,
    lines: skin.lines,
    lineWindows: skin.lineWindows || null,
    lineAnimations: skin.lineAnimations || null,
    badge: skin.badge,
  }
}

function clampSize(value, fallback = 100) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(300, Math.max(30, Math.round(n)))
}

function sizeForSkin(skinId) {
  if (settings.skinSizes && typeof settings.skinSizes === 'object' && Number.isFinite(Number(settings.skinSizes[skinId]))) {
    return clampSize(settings.skinSizes[skinId], clampSize(settings.size))
  }
  return clampSize(settings.size)
}

function setSizeForSkin(skinId, nextSize) {
  const clamped = clampSize(nextSize)
  if (!settings.skinSizes || typeof settings.skinSizes !== 'object') settings.skinSizes = {}
  settings.skinSizes[skinId] = clamped
  if (skinId === settings.skin) settings.size = clamped
  return clamped
}

function switchSkin(id) {
  // `id` comes from a renderer, so it must look like a skin id before it is joined to a
  // path (nothing stops '../../x' from being sent otherwise).
  if (!win || typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || id === settings.skin) return
  let next
  try {
    next = applyOverrides(loadSkin(path.join(__dirname, 'skins', id)))
  } catch (error) {
    console.warn('pet: cannot switch to "' + id + '":', error.message)
    return
  }
  // Remember the outgoing skin's size before switching so each skin keeps its own size.
  setSizeForSkin(settings.skin, settings.size)
  skin = next
  settings.skin = id
  settings.size = sizeForSkin(id)
  setSizeForSkin(id, settings.size)
  settings.tucked = null
  saveSettings()
  // Resize the window WITHOUT sending a separate pet:layout: the renderer must receive the
  // new frame geometry and the new images in the same message. Sending geometry first made
  // it draw the old skin's bitmap into the new pet rect for a moment, which is what made
  // the Q sprite look squashed inside the standard canvas.
  applySize(false)
  win.webContents.send('pet:skin', { skin: skinPayload(), layout: layoutFor(skin, settings.size), size: settings.size, look: look(), followIdle: Boolean(settings.followIdle), tuckOptions: tuckOptions(), pace: paceOptions(), announce: true })
  console.log('pet: skin switched to ' + id + ' frame ' + skin.frame.width + 'x' + skin.frame.height)
  buildTray()
}

function look() {
  return {
    brightness: Number(settings.brightness) || 1,
    saturation: Number(settings.saturation) || 1,
  }
}

function applyLook() {
  if (!win) return
  win.webContents.send('pet:look', look())
  saveSettings()
}

function adjustLook(key, delta) {
  const current = Number(settings[key]) || 1
  settings[key] = Math.min(1.5, Math.max(0.6, Math.round((current + delta) * 100) / 100))
  applyLook()
}

function layoutFor(currentSkin, sizePercent) {
  return geometry.layoutFor(currentSkin.frame, sizePercent, currentSkin.displayScale || 1)
}

function displayFor(position, windowSize) {
  return screen.getDisplayNearestPoint({ x: position.x + windowSize.width / 2, y: position.y + windowSize.height / 2 })
}

// When tucked against an interior multi-monitor seam (e.g. left edge of right monitor) at a
// deep reveal ratio (50%), the window's horizontal center can fall onto the adjacent monitor.
// Anchor the display lookup on the *visible* edge inside the host monitor instead.
function displayForTucked(bounds, side) {
  const cy = Math.round(bounds.y + bounds.height / 2)
  if (side === 'left') {
    return screen.getDisplayNearestPoint({ x: bounds.x + bounds.width - 1, y: cy })
  }
  if (side === 'right') {
    return screen.getDisplayNearestPoint({ x: bounds.x + 1, y: cy })
  }
  return displayFor(bounds, bounds)
}

function defaultPosition(windowSize) {
  const area = screen.getPrimaryDisplay().workArea
  return {
    x: area.x + area.width - windowSize.width - 32,
    y: area.y + area.height - windowSize.height - 30,
  }
}

function clampPosition(position, windowSize) {
  return geometry.clamp(position, windowSize, displayFor(position, windowSize).workArea)
}

function applyTuck(side, previous, explicitArea) {
  if (!win || !skin) return
  const layout = layoutFor(skin, settings.size)
  const bounds = win.getBounds()
  const area = explicitArea || (settings.tucked === side ? displayForTucked(bounds, side) : displayFor(bounds, layout.window)).workArea
  const [x, y] = win.getPosition()
  // Only record pre-tuck desktop coordinates when entering tuck from the desktop; adjusting
  // vertical position along the edge should not overwrite the remembered desktop prevX.
  if (!settings.tucked || !Number.isFinite(settings.prevX)) {
    const before = previous ? clampPosition(previous, layout.window) : clampPosition({ x, y }, layout.window)
    settings.prevX = before.x
    settings.prevY = before.y
  } else {
    settings.prevY = clampPosition({ x: settings.prevX, y }, layout.window).y
  }
  const target = geometry.tuckedWindowPosition(area, layout, side, y, tuckGeometryRatio())
  win.setBounds({ x: target.x, y: target.y, width: layout.window.width, height: layout.window.height })
  settings.x = target.x
  settings.y = target.y
  settings.tucked = side
  saveSettings()
  sendPeekState(side === 'left' ? 'left' : 'right', undefined, area)
  ensureTopmost(true)
}

function repositionTuck() {
  if (!win || !skin || !settings.tucked) return
  const layout = layoutFor(skin, settings.size)
  const area = displayForTucked(win.getBounds(), settings.tucked).workArea
  const target = geometry.tuckedWindowPosition(area, layout, settings.tucked, win.getPosition()[1], tuckGeometryRatio())
  win.setBounds({ x: target.x, y: target.y, width: layout.window.width, height: layout.window.height })
  settings.x = target.x
  settings.y = target.y
  saveSettings()
}

function removeTuck(keepY) {
  if (!win || !skin || !settings.tucked) return
  const layout = layoutFor(skin, settings.size)
  const area = displayForTucked(win.getBounds(), settings.tucked).workArea
  const y = keepY === undefined ? win.getPosition()[1] : keepY
  const restore = Number.isFinite(settings.prevX) && Number.isFinite(settings.prevY)
    ? { x: settings.prevX, y: settings.prevY }
    : geometry.untuckedWindowPosition(area, layout, settings.tucked, y)
  const position = clampPosition(restore, layout.window)
  win.setBounds({ x: position.x, y: position.y, width: layout.window.width, height: layout.window.height })
  settings.x = position.x
  settings.y = position.y
  settings.tucked = null
  saveSettings()
  // untucked:true is what lets the renderer drop the tuck pose; without it the tuck guard
  // would swallow this 'idle' and the pet could never come back out
  win.webContents.send('pet:state', { state: 'idle', untucked: true })
  ensureTopmost(true)
}

// `notify: false` skips the pet:layout message; callers that send pet:skin themselves use
// it, because pet:skin already carries the same layout and the renderer should apply the
// new geometry and the new drawing together.
function applySize(notify) {
  if (!win || !skin) return
  const layout = layoutFor(skin, settings.size)
  const current = win.getBounds()
  let target
  let tuckedArea = null
  if (settings.tucked) {
    tuckedArea = displayForTucked(current, settings.tucked).workArea
    target = geometry.tuckedWindowPosition(tuckedArea, layout, settings.tucked, current.y, tuckGeometryRatio())
  } else {
    target = { ...clampPosition({ x: current.x, y: current.y }, layout.window), tucked: null }
  }
  win.setBounds({ x: target.x, y: target.y, width: layout.window.width, height: layout.window.height })
  settings.x = target.x
  settings.y = target.y
  saveSettings()
  if (notify !== false) {
    win.webContents.send('pet:layout', { layout, frame: skin.frame, size: settings.size })
    if (settings.tucked) sendPeekState(settings.tucked, undefined, tuckedArea)
  }
}

function resizeBy(delta) {
  const next = clampSize(Math.round(settings.size) + delta)
  if (next === settings.size) return
  setSizeForSkin(settings.skin, next)
  applySize()
}

function createWindow() {
  skin = loadSelectedSkin()
  if (!skin) {
    console.error('pet: no usable skin found under skins/')
    app.quit()
    return
  }
  settings.size = sizeForSkin(skin.id)
  const layout = layoutFor(skin, settings.size)
  const remembered = settings.x === null ? null : { x: settings.x, y: settings.y }
  let position
  if (settings.tucked && remembered) {
    const area = displayForTucked({ x: remembered.x, y: remembered.y, width: layout.window.width, height: layout.window.height }, settings.tucked).workArea
    position = geometry.tuckedWindowPosition(area, layout, settings.tucked, remembered.y, tuckGeometryRatio())
  } else {
    position = clampPosition(remembered ?? defaultPosition(layout.window), layout.window)
  }
  win = new BrowserWindow({
    x: position.x,
    y: position.y,
    width: layout.window.width,
    height: layout.window.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    title: '基米奈桌宠',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
  win.setAlwaysOnTop(true, TOPMOST_LEVEL, 1)
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setIgnoreMouseEvents(true, { forward: true })
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
  win.once('ready-to-show', () => {
    win.show()
    ensureTopmost(true)
    console.log('pet: window bounds ' + JSON.stringify(win.getBounds()) + ' size ' + settings.size)
    console.log('pet: visible=' + win.isVisible() + ' opacity=' + win.getOpacity() + ' onTop=' + win.isAlwaysOnTop())
  })
  win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    console.log('[renderer:' + level + '] ' + message + ' (' + sourceId + ':' + line + ')')
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('pet: renderer gone:', JSON.stringify(details))
  })
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('pet:init', {
      skin: skinPayload(),
      layout: layoutFor(skin, settings.size),
      size: settings.size,
      look: look(),
      followIdle: Boolean(settings.followIdle),
      tuckOptions: tuckOptions(),
      pace: paceOptions(),
    })
    if (currentMode() !== 'idle') sendMode({ startup: true })
    if (settings.tucked) {
      sendPeekState(settings.tucked)
    }
  })
  win.on('show', () => ensureTopmost(true))
  win.on('restore', () => ensureTopmost(true))
  win.on('closed', () => {
    stopTopmostWatch()
    win = null
  })
  win.on('blur', () => {
    if (dragging) endDrag(false)
    // Re-assert Z-order right after losing focus so Windows doesn't drop us behind
    // newly activated windows or floating overlays.
    setTimeout(() => ensureTopmost(true), 80)
  })
}

function startDrag(point) {
  if (!win) return
  if (dragging) clearInterval(dragging.timer)
  contextMenuOpen = false
  contextMenuGraceUntil = 0
  // Keep mouse events active for the entire drag gesture so a queued ignore-mouse(true)
  // cannot turn the window click-through mid-drag.
  win.setIgnoreMouseEvents(false)
  const [x, y] = win.getPosition()
  dragging = {
    offsetX: x - point.x,
    offsetY: y - point.y,
    startX: x,
    startY: y,
    tuckOffsetX: settings.tucked ? tuckOffsetXFor(settings.tucked) : 0,
    last: screen.getCursorScreenPoint(),
    moved: false,
    untuckedDuringDrag: false,
    releasedAt: Date.now(),
    timer: setInterval(tickDrag, 16),
  }
}

// A press is followed by a cursor poll instead of pointer moves: the window follows the
// cursor, so the cursor keeps the same position inside it and Chromium stops sending
// pointermove. Two different "the button is gone" heuristics are needed because a release
// we never hear about looks exactly like a press the user is holding still.
const RELEASE_LEFT_WINDOW_MS = 350   // cursor is no longer over us: that release went elsewhere
const RELEASE_STILL_MS = 5000        // safety net for a lost release while still hovering

function cursorOverWindow(point) {
  if (!win) return false
  const bounds = win.getBounds()
  return point.x >= bounds.x && point.x < bounds.x + bounds.width &&
    point.y >= bounds.y && point.y < bounds.y + bounds.height
}

function tickDrag() {
  if (!dragging || !win) return
  const point = screen.getCursorScreenPoint()
  if (point.x !== dragging.last.x || point.y !== dragging.last.y) {
    dragging.moved = true
    dragging.last = point
    dragging.releasedAt = Date.now()
    const nextX = Math.round(point.x + dragging.offsetX)
    const nextY = Math.round(point.y + dragging.offsetY)
    win.setPosition(nextX, nextY)
    // As soon as a tucked pet is actually dragged (>= 5px, ruling out a plain click),
    // switch immediately from the half-body peek drawing to the full-body dangling drag
    // pose instead of making the user drag half a body out of the edge first.
    if (settings.tucked && !dragging.untuckedDuringDrag) {
      const dist = Math.abs(nextX - dragging.startX) + Math.abs(nextY - dragging.startY)
      if (dist >= 5) {
        dragging.untuckedDuringDrag = true
        // Compensate the renderer's tuckOffsetX returning to 0 so the pet slides smoothly
        // out from under the cursor with zero horizontal jump.
        if (dragging.tuckOffsetX) {
          dragging.offsetX += dragging.tuckOffsetX
          dragging.tuckOffsetX = 0
          win.setPosition(Math.round(point.x + dragging.offsetX), Math.round(point.y + dragging.offsetY))
        }
        win.webContents.send('pet:state', { state: 'drag', untucked: true })
      }
    }
    return
  }
  const still = Date.now() - dragging.releasedAt
  if (still > RELEASE_STILL_MS) {
    endDrag(false)
    return
  }
  // Do NOT end the drag while the cursor is still over the pet: holding the button still
  // before starting to move is normal, and ending there made "press, think, then drag"
  // a no-op.
  if (still > RELEASE_LEFT_WINDOW_MS && !cursorOverWindow(point)) endDrag(false)
}

function endDrag(clicked) {
  if (!dragging) return
  clearInterval(dragging.timer)
  const moved = dragging.moved
  const pendingTuckOffsetX = dragging.tuckOffsetX || 0
  const origin = Number.isFinite(dragging.startX) ? { x: dragging.startX, y: dragging.startY } : null
  dragging = null
  if (!win) return
  if (!moved) {
    // Nothing was dragged. A click says hello; a cancel (window lost focus, pointer
    // released off-window) must leave the position and the tucked flag alone — clamping
    // here used to yank a tucked pet back onto the screen and drop `settings.tucked`.
    if (!clicked) {
      // Still inform the renderer that drag ended so a missed pointerup never leaves it stuck in drag pose.
      win.webContents.send('pet:state', { state: 'drag-end', untucked: false })
      return
    }
    if (settings.tucked && !isAgentJumpActive()) removeTuck()
    win.webContents.send('pet:interact')
    return
  }
  const [x, y] = win.getPosition()
  const effectiveX = x + pendingTuckOffsetX
  const layout = layoutFor(skin, settings.size)
  const area = displayFor({ x: effectiveX, y }, layout.window).workArea
  const side = geometry.shouldTuck(area, layout, { x: effectiveX, y })
  if (side) {
    applyTuck(side, origin, area)
    return
  }
  const position = clampPosition({ x: effectiveX, y }, layout.window)
  if (position.x !== x || position.y !== y) win.setPosition(position.x, position.y)
  // Dragging the pet out of the edge ends the tuck — and the renderer has to be told, or its
  // tuck guard keeps swallowing the plain 'idle' it sends on pointer-up and the pet stays
  // stuck in the half-body peek pose (the same rule as removeTuck / 显示宠物 / 重置位置).
  const wasTucked = Boolean(settings.tucked)
  settings.x = position.x
  settings.y = position.y
  settings.tucked = null
  saveSettings()
  if (wasTucked) win.webContents.send('pet:state', { state: 'idle', untucked: true })
  else win.webContents.send('pet:state', { state: 'drag-end', untucked: false })
  ensureTopmost(true)
}

function buildTray() {
  const icon = path.join(__dirname, 'assets', 'tray.png')
  // Reuse the existing Tray instance instead of destroying/recreating it on every update:
  // destroying and recreating resets the icon back into Windows 11's hidden overflow tray.
  if (!tray || (typeof tray.isDestroyed === 'function' && tray.isDestroyed())) {
    tray = new Tray(fs.existsSync(icon) ? nativeImage.createFromPath(icon) : nativeImage.createEmpty())
    tray.on('click', () => {
      contextMenuOpen = false
      contextMenuGraceUntil = 0
      if (win) { win.showInactive(); ensureTopmost(true) }
    })
  }
  const tipQuota = settings.agyQuotaEnabled && agyQuotaState && agyQuotaState.ok && Number.isFinite(agyQuotaState.lowestPercent)
    ? ` · 反重力最低 ${agyQuotaState.lowestPercent}%`
    : ''
  tray.setToolTip('基米奈桌宠' + tipQuota)
  const menu = Menu.buildFromTemplate([
    { label: '显示宠物', click: () => {
      if (!win) return
      const layout = layoutFor(skin, settings.size)
      const [x, y] = win.getPosition()
      const position = clampPosition({ x, y }, layout.window)
      win.setBounds({ x: position.x, y: position.y, width: layout.window.width, height: layout.window.height })
      win.showInactive()
      ensureTopmost(true)
      // bringing her back on screen also ends the tuck, otherwise the next resize would
      // immediately snap her against the edge again
      settings.tucked = null
      settings.x = position.x
      settings.y = position.y
      saveSettings()
      win.webContents.send('pet:state', { state: 'idle', untucked: true })
    } },
    { type: 'separator' },
    { label: '形象', submenu: availableSkins().map(item => ({
      label: item.label,
      type: 'radio',
      checked: settings.skin === item.id,
      click: () => switchSkin(item.id),
    })) },
    { label: '大小', submenu: [
      { label: '放大 10%', click: () => resizeBy(10) },
      { label: '缩小 10%', click: () => resizeBy(-10) },
      { type: 'separator' },
      ...[50, 100, 150, 200].map(size => ({
        label: size + '%',
        type: 'radio',
        checked: Math.round(settings.size) === size,
        click: () => {
          setSizeForSkin(settings.skin, size)
          applySize()
        },
      })),
    ] },
    { label: '取消贴边', click: () => win && removeTuck() },
    { label: '贴边露出', submenu: [50, 55, 60, 65, 70, 75].map(percent => ({
      label: percent + '%',
      type: 'radio',
      checked: Math.round(tuckRatio() * 100) === percent,
      click: () => {
        settings.tuckVisible = percent / 100
        saveSettings()
        repositionTuck()
        // Crossing the switch ratio swaps the tuck drawing, which the renderer
        // plays as a short dip-and-fade transition.
        if (settings.tucked) sendPeekState(settings.tucked)
      },
    })) },
    { label: '查询反重力额度', click: () => { interactiveQueryAgyQuota().catch(() => {}) } },
    { label: '反重力额度详情', submenu: agyTraySubmenu() },
    { label: '模式', submenu: [
      ['待机', 'idle'],
      ['工作中', 'working'],
      ['放松', 'relax'],
    ].map(([label, mode]) => ({
      label,
      type: 'radio',
      checked: currentMode() === mode,
      click: () => setMode(mode),
    })) },
    { label: '演示状态', submenu: (() => {
      const enabled = (readOverrides().quickMenu || {}).demoStates
      const upgraded = Array.isArray(enabled) && enabled.length >= 6 && enabled.includes('idle') && !enabled.includes('delegate')
        ? [...enabled, 'delegate']
        : enabled
      const list = Array.isArray(upgraded) && upgraded.length
        ? DEMO_STATES.filter(([, state]) => upgraded.includes(state))
        : DEMO_STATES
      return (list.length ? list : DEMO_STATES).map(([label, state]) => ({
        label,
        click: () => win && win.webContents.send('pet:state', { state }),
      }))
    })() },
    { label: '设置…', click: () => createSettingsWindow() },
    { type: 'separator' },
    { label: '重置位置', click: () => {
      if (!win) return
      const wasTucked = Boolean(settings.tucked)
      settings.tucked = null
      const layout = layoutFor(skin, settings.size)
      const position = defaultPosition(layout.window)
      win.setBounds({ ...position, width: layout.window.width, height: layout.window.height })
      settings.x = position.x
      settings.y = position.y
      saveSettings()
      // same reason as in endDrag: resetting the position while tucked must also end the
      // renderer's tuck pose, otherwise it keeps drawing the peek drawing in the middle
      if (wasTucked) win.webContents.send('pet:state', { state: 'idle', untucked: true })
    } },
    { label: '退出', click: () => farewellAndQuit() },
  ])
  trayMenu = menu
  if (typeof menu.on === 'function') {
    menu.on('menu-will-show', () => {
      // Only pause moveTop while the native menu is open; NEVER drop the pet out of
      // topmost or it will sink behind regular app windows!
      contextMenuOpen = true
    })
    menu.on('menu-will-close', () => {
      contextMenuOpen = false
      contextMenuGraceUntil = 0
      setTimeout(() => ensureTopmost(true), 120)
    })
  }
  tray.setContextMenu(menu)
}

// Wave goodbye before the window disappears: the renderer plays the "bye" animation
// (skins without one simply resolve to idle) and we quit right after it.
const BYE_MS = 1400
let quitting = false
function farewellAndQuit() {
  if (quitting) return
  quitting = true
  stopTopmostWatch()
  stopIdleWatch()
  stopAppWatch()
  stopAgyQuotaWatch()
  stopAgentBridge()
  if (win && !win.isDestroyed()) {
    try {
      win.webContents.send('pet:state', { state: 'bye' })
    } catch {
      // ignore: quitting anyway
    }
  }
  setTimeout(() => app.quit(), BYE_MS)
}

ipcMain.on('pet:ignore-mouse', (_event, ignore) => {
  if (dragging && ignore) return
  if (win) win.setIgnoreMouseEvents(Boolean(ignore), { forward: true })
})

ipcMain.on('pet:drag-start', (_event, point) => {
  if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) startDrag(point)
})

ipcMain.on('pet:drag-end', () => endDrag(true))

// The renderer lost the pointer (window blurred, pointer capture gone): stop dragging but
// do not treat it as a click.
ipcMain.on('pet:drag-cancel', () => endDrag(false))

ipcMain.on('pet:resize', (_event, delta) => {
  contextMenuOpen = false
  if (Number.isFinite(delta)) resizeBy(Math.round(delta))
})

ipcMain.on('pet:context-menu', () => {
  // Pause ensureTopmost/moveTop for the ENTIRE time the native right-click menu (or any
  // submenu) is open (never timing out after 8 s), WITHOUT calling win.setAlwaysOnTop(false):
  // Windows opens the native #32768 menu at the top of the topmost stack (strictly above the
  // pet) while the pet remains safely above all regular application windows.
  if (trayMenu && typeof trayMenu.popup === 'function') {
    contextMenuOpen = true
    contextMenuGraceUntil = 0
    trayMenu.popup({
      window: win && !win.isDestroyed() ? win : undefined,
      callback: () => {
        contextMenuOpen = false
        contextMenuGraceUntil = 0
        setTimeout(() => ensureTopmost(true), 120)
      },
    })
    return
  }
  // Fallback for environments/stubs without Menu.popup
  contextMenuGraceUntil = Date.now() + 8000
  if (tray) tray.popUpContextMenu()
})

ipcMain.on('pet:query-agy-quota', () => {
  contextMenuOpen = false
  interactiveQueryAgyQuota().catch(() => {})
})

// ---------------------------------------------------------------- settings window
function createSettingsWindow() {
  settingsOpenedAt = Date.now()
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (typeof settingsWin.isMinimized === 'function' && settingsWin.isMinimized()) {
      try { settingsWin.restore() } catch { /* ignore */ }
    }
    elevateSettingsAbovePet()
    settingsWin.show()
    settingsWin.focus()
    return
  }
  const iconPath = path.join(__dirname, 'assets', 'icon.png')
  settingsFocused = true
  settingsWin = new BrowserWindow({
    width: 760,
    height: 720,
    minWidth: 620,
    minHeight: 520,
    title: '桌宠设置',
    backgroundColor: '#20182c',
    autoHideMenuBar: true,
    alwaysOnTop: true,
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  elevateSettingsAbovePet()
  settingsWin.loadFile(path.join(__dirname, 'renderer', 'settings.html'))
  settingsWin.once('ready-to-show', () => {
    elevateSettingsAbovePet()
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.focus()
  })
  settingsWin.on('show', () => elevateSettingsAbovePet())
  settingsWin.on('focus', () => elevateSettingsAbovePet())
  settingsWin.on('restore', () => elevateSettingsAbovePet())
  settingsWin.on('blur', () => {
    // Ignore the brief startup focus flicker when Windows finishes unwinding TrackPopupMenu
    // right after clicking 「设置…」 from the right-click menu.
    if (Date.now() - settingsOpenedAt < 250) return
    releaseSettingsAbovePet()
  })
  settingsWin.on('minimize', () => releaseSettingsAbovePet())
  settingsWin.on('hide', () => releaseSettingsAbovePet())
  settingsWin.on('closed', () => {
    settingsWin = null
    settingsFocused = false
    ensureTopmost(true)
  })
  // Re-assert Settings focus once TrackPopupMenu finishes closing so Windows doesn't leave
  // focus on the pet window behind Settings.
  setTimeout(() => {
    if (settingsWin && !settingsWin.isDestroyed() && settingsFocused) {
      elevateSettingsAbovePet()
      settingsWin.focus()
    }
  }, 150)
}

// Everything the settings page needs about one skin: which animations exist, one thumbnail
// per animation (plus the full frame list for the long-press preview) and its own pools.
// Tuck art is separate from every rotation: it is a half-body pose that only makes sense
// behind a screen edge, so it is not offered as a pool action and `cleanStatePool` refuses
// it too.
function isTuckAnimation(target, name) {
  if (/^peek/i.test(name)) return true
  if (!target || !target.tuck) return false
  return [target.tuck.big, target.tuck.small].some(base => base && (name === base || name === base + '-right'))
}

function skinManifest(target, rawDefault) {
  const names = Object.keys(target.animations)
  const base = rawDefault || target
  return {
    id: target.id,
    name: target.name,
    frame: target.frame,
    tuck: target.tuck,
    states: target.states,
    animations: names,
    // the list the action-pool editor may offer (tuck drawings removed)
    poolAnimations: names.filter(name => !isTuckAnimation(target, name)),
    animationFiles: Object.fromEntries(names.map(name => [name, target.animations[name].frames[0].file])),
    animationFrames: Object.fromEntries(names.map(name => [name, target.animations[name].frames.map(frame => ({ file: frame.file, ms: frame.ms }))])),
    // motion + overlay drive the action thumbnails and long-press preview so they match the live pet
    animationMotion: Object.fromEntries(names.map(name => [name, target.animations[name].motion || null])),
    animationOverlay: Object.fromEntries(names.map(name => [name, target.animations[name].overlay || null])),
    lines: target.lines,
    lineWindows: target.lineWindows || null,
    lineAnimations: target.lineAnimations || {},
    defaultLines: base.lines,
    defaultLineWindows: base.lineWindows || null,
  }
}

function settingsSnapshot() {
  const ov = readOverrides()
  const manifests = {}
  for (const item of availableSkins()) {
    try {
      const dir = path.join(__dirname, 'skins', item.id)
      const rawSkin = loadSkin(dir)
      const applied = applyOverrides(loadSkin(dir))
      manifests[item.id] = skinManifest(applied, rawSkin)
    } catch (error) {
      console.warn('pet: cannot describe skin "' + item.id + '":', error.message)
    }
  }
  const installedSkins = availableSkins()
  const skinSizes = {}
  for (const item of installedSkins) {
    skinSizes[item.id] = sizeForSkin(item.id)
  }
  return {
    settings: {
      size: sizeForSkin(settings.skin),
      skinSizes,
      // report what the pet actually uses, not what was stored: a slider showing 80%
      // while the window only reveals 75% is a lie the user cannot see through
      tuckVisible: tuckRatio(),
      tuckLimit: { min: TUCK_MIN, max: tuckUpper() },
      brightness: settings.brightness,
      saturation: settings.saturation,
      mode: currentMode(),
      autoStart: loginItemEnabled(),
      followIdle: Boolean(settings.followIdle),
      idleSleepMinutes: Number(settings.idleSleepMinutes) || 10,
      followApps: Boolean(settings.followApps),
      tuckLock: Boolean(settings.tuckLock),
      tuckClock: Boolean(settings.tuckClock),
      tuckClockMinutes: Math.min(60, Math.max(1, Math.round(Number(settings.tuckClockMinutes) || 15))),
      // what the pet really rotates on, not what happens to be stored
      rotation: rotationSeconds(),
      rotationLimit: { idle: { min: 5, max: 180 }, working: { min: 2, max: 60 }, relax: { min: 4, max: 120 }, hold: { min: 1, max: 10 } },
      greetIntervalMinutes: greetIntervalMinutes(),
      greetInAllModes: settings.greetInAllModes !== false,
      agyQuotaEnabled: Boolean(settings.agyQuotaEnabled),
      agyQuotaMinutes: agyQuotaMinutes(),
      agyQuotaLowThreshold: agyQuotaThreshold(),
      agyCliPath: String(settings.agyCliPath || ''),
      agyProxyMode: agyProxyMode(),
      agyProxyUrl: String(settings.agyProxyUrl || ''),
      agyRequireProxy: settings.agyRequireProxy !== false,
      agentBridgeEnabled: Boolean(settings.agentBridgeEnabled),
      agentBridgePort: agentBridgePort(),
      agentBridgeWorkBubbles: Boolean(settings.agentBridgeWorkBubbles),
      agentBridgeTuckNotify: settings.agentBridgeTuckNotify !== false,
      agentBridgeToolPoses: settings.agentBridgeToolPoses !== false,
      agentBridgeAllowClock: Boolean(settings.agentBridgeAllowClock),
      skin: settings.skin,
    },
    agyQuota: agyQuotaState,
    agentBridge: agentBridgeSnapshot(),
    appRules: appRules(),
    skins: availableSkins().map(item => ({ id: item.id, label: item.label })),
    skin: manifests[skin.id] || skinManifest(skin),
    // every installed skin, so picking another one in the page re-renders the action pools
    // and the default lines for *that* skin instead of the one that is currently running
    manifests,
    overrides: {
      lines: ov.lines || {},
      lineAnimations: ov.lineAnimations || {},
      quickMenu: ov.quickMenu || {},
      states: (stateOverridesFor(ov, skin.id) || {}),
    },
  }
}

ipcMain.handle('settings:load', () => settingsSnapshot())

ipcMain.handle('settings:save', (_event, payload) => {
  try {
    const data = payload && typeof payload === 'object' ? payload : {}
    const next = data.settings && typeof data.settings === 'object' ? data.settings : {}
    const prevMode = currentMode()
    const prevBridgeEnabled = Boolean(settings.agentBridgeEnabled)
    const prevBridgePort = agentBridgePort()
    const wantSkin = typeof next.skin === 'string' ? next.skin : settings.skin
    const skinChanging = wantSkin !== settings.skin
    if (next.skinSizes && typeof next.skinSizes === 'object') {
      for (const [sid, val] of Object.entries(next.skinSizes)) {
        if (/^[a-z0-9][a-z0-9-]{0,63}$/.test(sid) && Number.isFinite(Number(val))) {
          setSizeForSkin(sid, val)
        }
      }
    }
    if (Number.isFinite(Number(next.size))) {
      // Only let scalar `next.size` override `wantSkin` when `skinSizes[wantSkin]` wasn't explicitly given.
      const hasExplicitPerSkin = next.skinSizes && typeof next.skinSizes === 'object' && Number.isFinite(Number(next.skinSizes[wantSkin]))
      if (!hasExplicitPerSkin) setSizeForSkin(wantSkin, next.size)
      if (!skinChanging) settings.size = sizeForSkin(settings.skin)
    }
    if (!skinChanging && Number.isFinite(Number(next.tuckVisible))) settings.tuckVisible = clampTuckVisible(next.tuckVisible)
    if (Number.isFinite(Number(next.brightness))) settings.brightness = Math.min(1.5, Math.max(0.6, Number(next.brightness)))
    if (Number.isFinite(Number(next.saturation))) settings.saturation = Math.min(1.5, Math.max(0.6, Number(next.saturation)))
    if (typeof next.mode === 'string' && MODES.includes(next.mode)) settings.mode = next.mode
    else if (typeof next.workingMode === 'boolean') settings.mode = next.workingMode ? 'working' : 'idle'
    settings.workingMode = settings.mode === 'working'
    if (currentMode() !== prevMode) {
      appManualHoldUntil = Date.now() + APP_MANUAL_HOLD_MS
      appCandidate = null
    }
    const wantAutoStart = typeof next.autoStart === 'boolean' ? next.autoStart : loginItemEnabled()
    if (wantAutoStart !== loginItemEnabled()) applyLoginItem(wantAutoStart)
    else settings.autoStart = wantAutoStart
    // system-room coupling
    if (typeof next.followIdle === 'boolean') settings.followIdle = next.followIdle
    if (Number.isFinite(Number(next.idleSleepMinutes))) {
      settings.idleSleepMinutes = Math.min(60, Math.max(1, Math.round(Number(next.idleSleepMinutes))))
    }
    if (typeof next.followApps === 'boolean') settings.followApps = next.followApps
    // tuck behaviour
    if (typeof next.tuckLock === 'boolean') settings.tuckLock = next.tuckLock
    if (typeof next.tuckClock === 'boolean') settings.tuckClock = next.tuckClock
    if (Number.isFinite(Number(next.tuckClockMinutes))) {
      settings.tuckClockMinutes = Math.min(60, Math.max(1, Math.round(Number(next.tuckClockMinutes))))
    }
    // rotation rhythm (seconds; rounded to 0.5 s so the stored value matches the slider)
    if (Number.isFinite(Number(next.rotationIdle))) settings.rotationIdle = Math.round(clampRotation(next.rotationIdle, 30, 5, 180))
    if (Number.isFinite(Number(next.rotationWorking))) settings.rotationWorking = Math.round(clampRotation(next.rotationWorking, 6, 2, 60))
    if (Number.isFinite(Number(next.rotationRelax))) settings.rotationRelax = Math.round(clampRotation(next.rotationRelax, 15, 4, 120))
    if (Number.isFinite(Number(next.rotationHold))) {
      settings.rotationHold = Math.round(clampRotation(next.rotationHold, 4.5, 1, 10) * 2) / 2
    }
    if (Number.isFinite(Number(next.greetIntervalMinutes))) {
      const rawGreet = Math.round(Number(next.greetIntervalMinutes))
      settings.greetIntervalMinutes = rawGreet <= 0 ? 0 : Math.min(180, Math.max(5, rawGreet))
    }
    if (typeof next.greetInAllModes === 'boolean') {
      settings.greetInAllModes = next.greetInAllModes
    }
    if (typeof next.agyQuotaEnabled === 'boolean') settings.agyQuotaEnabled = next.agyQuotaEnabled
    if (Number.isFinite(Number(next.agyQuotaMinutes))) {
      settings.agyQuotaMinutes = Math.min(60, Math.max(1, Math.round(Number(next.agyQuotaMinutes))))
    }
    if (Number.isFinite(Number(next.agyQuotaLowThreshold))) {
      settings.agyQuotaLowThreshold = Math.min(50, Math.max(0, Math.round(Number(next.agyQuotaLowThreshold))))
    }
    if (typeof next.agyCliPath === 'string') {
      settings.agyCliPath = next.agyCliPath.trim().slice(0, 300)
    }
    if (typeof next.agyProxyMode === 'string' && PROXY_MODES.includes(next.agyProxyMode)) {
      settings.agyProxyMode = next.agyProxyMode
    }
    if (typeof next.agyProxyUrl === 'string') {
      settings.agyProxyUrl = next.agyProxyUrl.trim().slice(0, 200)
    }
    if (typeof next.agyRequireProxy === 'boolean') {
      settings.agyRequireProxy = next.agyRequireProxy
    }
    if (typeof next.agentBridgeEnabled === 'boolean') {
      settings.agentBridgeEnabled = next.agentBridgeEnabled
    }
    if (Number.isFinite(Number(next.agentBridgePort))) {
      settings.agentBridgePort = clampAgentPort(next.agentBridgePort, AGENT_BRIDGE_DEFAULT_PORT)
    }
    if (typeof next.agentBridgeWorkBubbles === 'boolean') {
      settings.agentBridgeWorkBubbles = next.agentBridgeWorkBubbles
    }
    if (typeof next.agentBridgeTuckNotify === 'boolean') {
      settings.agentBridgeTuckNotify = next.agentBridgeTuckNotify
    }
    if (typeof next.agentBridgeToolPoses === 'boolean') {
      settings.agentBridgeToolPoses = next.agentBridgeToolPoses
    }
    if (typeof next.agentBridgeAllowClock === 'boolean') {
      settings.agentBridgeAllowClock = next.agentBridgeAllowClock
    }
    if (data.appRules && typeof data.appRules === 'object') {
      const cleanList = list => (Array.isArray(list)
        ? [...new Set(list.map(normalizeExe).filter(Boolean))].slice(0, 200)
        : [])
      settings.appRules = {
        working: cleanList(data.appRules.working),
        relax: cleanList(data.appRules.relax),
      }
    }
    saveSettings()

    const ov = readOverrides()
    if (data.lines && typeof data.lines === 'object') {
      const lines = {}
      for (const [key, value] of Object.entries(data.lines)) {
        const list = cleanLines(value)
        if (list) lines[key] = list
      }
      const nextBySkin = { ...(ov.linesBySkin && typeof ov.linesBySkin === 'object' ? ov.linesBySkin : {}) }
      if (Object.keys(lines).length) nextBySkin[wantSkin] = lines
      else delete nextBySkin[wantSkin]
      if (Object.keys(nextBySkin).length) ov.linesBySkin = nextBySkin
      else delete ov.linesBySkin
      // Keep legacy flat `ov.lines` synced only for default `gemini` skin for backward compat.
      if (wantSkin === 'gemini') {
        if (Object.keys(lines).length) ov.lines = lines
        else delete ov.lines
      }
    }
    if (data.lineAnimations && typeof data.lineAnimations === 'object') {
      const nextAnimBySkin = { ...(ov.lineAnimationsBySkin && typeof ov.lineAnimationsBySkin === 'object' ? ov.lineAnimationsBySkin : {}) }
      if (Object.keys(data.lineAnimations).length) nextAnimBySkin[wantSkin] = data.lineAnimations
      else delete nextAnimBySkin[wantSkin]
      if (Object.keys(nextAnimBySkin).length) ov.lineAnimationsBySkin = nextAnimBySkin
      else delete ov.lineAnimationsBySkin
      if (wantSkin === 'gemini') {
        if (Object.keys(data.lineAnimations).length) ov.lineAnimations = data.lineAnimations
        else delete ov.lineAnimations
      }
    }
    if (data.lineWindows && typeof data.lineWindows === 'object') {
      const nextWinBySkin = { ...(ov.lineWindowsBySkin && typeof ov.lineWindowsBySkin === 'object' ? ov.lineWindowsBySkin : {}) }
      if (Object.keys(data.lineWindows).length) nextWinBySkin[wantSkin] = data.lineWindows
      else delete nextWinBySkin[wantSkin]
      if (Object.keys(nextWinBySkin).length) ov.lineWindowsBySkin = nextWinBySkin
      else delete ov.lineWindowsBySkin
      if (wantSkin === 'gemini') {
        if (Object.keys(data.lineWindows).length) ov.lineWindows = data.lineWindows
        else delete ov.lineWindows
      }
    }
    if (data.quickMenu && typeof data.quickMenu === 'object') ov.quickMenu = data.quickMenu
    if (data.states && typeof data.states === 'object') {
      // per skin: the pools describe *that* skin's poses, so they are stored under its id
      const pools = {}
      for (const mode of MODES) {
        const pool = Array.isArray(data.states[mode])
          ? data.states[mode].map(name => String(name == null ? '' : name).trim()).filter(Boolean)
          : null
        if (pool && pool.length) pools[mode] = pool.slice(0, 16)
      }
      ov.states = { ...(ov.states && typeof ov.states === 'object' && !Array.isArray(ov.states.idle) ? ov.states : {}), [wantSkin]: pools }
    }
    writeOverrides(ov)

    if (skinChanging) {
      switchSkin(wantSkin)
      // Clamp reveal ratio against the newly active skin's tuck.max.
      if (Number.isFinite(Number(next.tuckVisible))) {
        settings.tuckVisible = clampTuckVisible(next.tuckVisible)
        saveSettings()
      }
    } else if (win) {
      skin = applyOverrides(loadSkin(path.join(__dirname, 'skins', settings.skin)))
      applySize(false)
      applyLook()
      // announce:false — this is a settings edit, not a change of look: the pet should
      // keep doing whatever it was doing instead of replaying the greeting every save.
      win.webContents.send('pet:skin', { skin: skinPayload(), layout: layoutFor(skin, settings.size), size: settings.size, look: look(), followIdle: Boolean(settings.followIdle), tuckOptions: tuckOptions(), pace: paceOptions(), announce: false })
      // If tuckVisible crossed tuck.switch while tucked, tell the renderer to swap drawings
      // (peek-out <-> peek-in) instead of exposing the narrower drawing's cut edge.
      if (settings.tucked) sendPeekState(settings.tucked)
    }
    // also after a skin switch: the renderer keeps its own mode, so it has to be told again
    // Mark as `sync: true` unless the user actually changed the mode in Settings, so saving
    // unrelated options (like brightness/size) never kicks an active Agent pose back to idle.
    sendMode(currentMode() !== prevMode ? { manual: true } : { sync: true })
    // the coupling switches may have changed, so restart watchers from the new settings
    startIdleWatch()
    startAppWatch()
    startAgyQuotaWatch()
    if (Boolean(settings.agentBridgeEnabled) !== prevBridgeEnabled || agentBridgePort() !== prevBridgePort) {
      startAgentBridge().catch(() => {})
    }
    buildTray()
    return { ok: true, snapshot: settingsSnapshot() }
  } catch (error) {
    console.warn('pet: settings save failed:', error.message)
    return { ok: false, error: error.message }
  }
})

ipcMain.handle('agy:quota-status', () => agyQuotaState)
ipcMain.handle('agy:quota-refresh', (_event, opts) => {
  if (opts && typeof opts === 'object') {
    return refreshAgyQuota({
      announce: false,
      cliPath: opts.cliPath,
      proxyMode: opts.proxyMode,
      proxyUrl: opts.proxyUrl,
      requireProxy: opts.requireProxy,
    })
  }
  return refreshAgyQuota({ announce: false, cliPath: opts })
})

ipcMain.handle('agent:status', () => agentBridgeSnapshot())

ipcMain.handle('agent:install', (_event, opts) => {
  const data = opts && typeof opts === 'object' ? opts : {}
  try {
    const res = installAgentHook(String(data.agentId || ''), clampAgentPort(data.port, agentBridgePort()), agentEnvPaths())
    return { ...res, agents: detectAgents(agentEnvPaths()) }
  } catch (error) {
    return { ok: false, error: error.message, agents: detectAgents(agentEnvPaths()) }
  }
})

ipcMain.handle('agent:uninstall', (_event, opts) => {
  const data = opts && typeof opts === 'object' ? opts : {}
  try {
    const res = uninstallAgentHook(String(data.agentId || ''), agentEnvPaths())
    return { ...res, agents: detectAgents(agentEnvPaths()) }
  } catch (error) {
    return { ok: false, error: error.message, agents: detectAgents(agentEnvPaths()) }
  }
})

ipcMain.handle('agent:snippet', (_event, opts) => {
  const data = opts && typeof opts === 'object' ? opts : {}
  return snippetForAgent(String(data.agentId || 'custom'), clampAgentPort(data.port, agentBridgePort()), agentEnvPaths())
})

ipcMain.handle('agent:simulate', (_event, payload) => {
  const body = payload && typeof payload === 'object' ? payload : {}
  const normalized = normalizeHookEvent(body.source || 'custom', body)
  if (!normalized) return { ok: false, error: '无效的模拟事件' }
  if (agentBridge && agentBridge.tracker) {
    agentBridge.tracker.ingest(normalized)
  } else {
    const holdMs = normalized.phase === 'failed' ? 5500 : (normalized.phase === 'done' ? 4500 : 0)
    dispatchAgentState({ ...normalized, holdMs })
  }
  return { ok: true, status: agentBridgeSnapshot() }
})

ipcMain.handle('agent:focus', (_event, payload) => {
  const data = payload && typeof payload === 'object' ? payload : {}
  if (agentJumpUntil !== Infinity) agentJumpUntil = 0
  return focusAgentWindow(data.source || data.agent || 'custom', data.cwd || '')
})

ipcMain.on('settings:close', () => { if (settingsWin) settingsWin.close() })

// 「恢复默认台词/分组」: drop the line, line-mapping, time-window and rotation-pool overrides
// and reload the skin so the page shows the skin's own defaults again. The quick-menu choice
// is a menu preference, not lines or pools, so it is kept.
ipcMain.handle('settings:reset-overrides', () => {
  try {
    const ov = readOverrides()
    if (ov.linesBySkin && typeof ov.linesBySkin === 'object') {
      delete ov.linesBySkin[settings.skin]
      if (!Object.keys(ov.linesBySkin).length) delete ov.linesBySkin
    }
    if (ov.lineAnimationsBySkin && typeof ov.lineAnimationsBySkin === 'object') {
      delete ov.lineAnimationsBySkin[settings.skin]
      if (!Object.keys(ov.lineAnimationsBySkin).length) delete ov.lineAnimationsBySkin
    }
    if (ov.lineWindowsBySkin && typeof ov.lineWindowsBySkin === 'object') {
      delete ov.lineWindowsBySkin[settings.skin]
      if (!Object.keys(ov.lineWindowsBySkin).length) delete ov.lineWindowsBySkin
    }
    if (/^gemini\b/.test(settings.skin)) {
      delete ov.lines
      delete ov.lineAnimations
      delete ov.lineWindows
    }
    if (ov.states && typeof ov.states === 'object') {
      const legacyFlat = Array.isArray(ov.states.idle) || Array.isArray(ov.states.working) || Array.isArray(ov.states.relax)
      if (legacyFlat) {
        delete ov.states
      } else {
        delete ov.states[settings.skin]
        if (!Object.keys(ov.states).length) delete ov.states
      }
    }
    writeOverrides(ov)
    skin = applyOverrides(loadSkin(path.join(__dirname, 'skins', settings.skin)))
    if (win) {
      applySize(false)
      win.webContents.send('pet:skin', { skin: skinPayload(), layout: layoutFor(skin, settings.size), size: settings.size, look: look(), followIdle: Boolean(settings.followIdle), tuckOptions: tuckOptions(), pace: paceOptions(), announce: false })
    }
    return { ok: true, snapshot: settingsSnapshot() }
  } catch (error) {
    console.warn('pet: settings reset failed:', error.message)
    return { ok: false, error: error.message }
  }
})

function packageRootDir() {
  if (app.isPackaged) return path.dirname(process.execPath)
  const parent = path.dirname(__dirname)
  if (fs.existsSync(path.join(parent, 'runtime')) || fs.existsSync(path.join(parent, '启动桌宠.bat'))) {
    return parent
  }
  return __dirname
}

// A second copy would be a second pet, a second tray icon and a second writer for the same
// settings file, so a repeated launch just brings the running one forward.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.show()
      settingsWin.focus()
    }
    if (win && !win.isDestroyed()) {
      win.showInactive()
      ensureTopmost(true)
    }
  })
  app.whenReady().then(() => {
    readSettings()
    // Re-register the login item on every start when it is on: the registry entry stores an
    // absolute path, so moving the folder would otherwise leave a dead autostart behind.
    if (settings.autoStart) applyLoginItem(true)
    // Drop the "downloaded from the Internet" marks around the package folder (covering the
    // launcher .bat/.lnk and runtime/exe, not just app/) so Windows stops asking "无法验证发布者".
    const zoneRoot = packageRootDir()
    const cleared = clearZoneMarks(zoneRoot)
    if (cleared) console.log('pet: cleared ' + cleared + ' download mark(s) in ' + zoneRoot)
    createWindow()
    buildTray()
    startTopmostWatch()
    startIdleWatch()
    startAppWatch()
    startAgyQuotaWatch()
    startAgentBridge().catch(() => {})
    // Locking the screen is the strongest "the user is away" signal there is.
    if (powerMonitor && typeof powerMonitor.on === 'function') {
      powerMonitor.on('lock-screen', () => { idleSleeping = true; sendSleep(true) })
      powerMonitor.on('unlock-screen', () => { idleSleeping = false; sendSleep(false); ensureTopmost(true) })
      powerMonitor.on('resume', () => ensureTopmost(true))
    }
    if (screen && typeof screen.on === 'function') {
      const onDisplayChange = () => {
        if (settings.tucked && win && !win.isDestroyed()) {
          repositionTuck()
          sendPeekState(settings.tucked)
        }
        ensureTopmost(true)
      }
      screen.on('display-metrics-changed', onDisplayChange)
      screen.on('display-added', onDisplayChange)
      screen.on('display-removed', onDisplayChange)
    }
    app.on('activate', () => {
      if (!win) createWindow()
      else ensureTopmost(true)
    })
  })
}

app.on('before-quit', () => {
  stopTopmostWatch()
  stopIdleWatch()
  stopAppWatch()
  stopAgyQuotaWatch()
  stopAgentBridge()
})
app.on('will-quit', () => {
  stopTopmostWatch()
  stopIdleWatch()
  stopAppWatch()
  stopAgyQuotaWatch()
  stopAgentBridge()
})
app.on('window-all-closed', () => app.quit())
