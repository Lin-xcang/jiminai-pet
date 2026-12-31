'use strict'
// Headless test for the *main* process. A fake `electron` module is swapped in through
// Module._load, so main.js can be required and driven under plain node: windows, tray
// menu, ipc handlers, drag/tuck geometry and the settings file all get exercised.
// Usage: node test/main-process.js

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')

const problems = []
const ok = (condition, message) => { if (!condition) problems.push(message) }
const near = (a, b) => Math.abs(a - b) < 0.001

// ------------------------------------------------------------------ fake electron
const fake = {
  userData: '',
  quitCalled: false,
  windows: [],
  trays: [],
  sent: [],
  ipcOn: new Map(),
  ipcHandle: new Map(),
  appEvents: new Map(),
  readyCallback: null,
  cursor: { x: 0, y: 0 },
  hasLock: true,
  clock: 1000 * 1000,
  timers: [],
  intervals: [],
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  loginOpen: false,
  loginCalls: [],
  systemIdle: 0,
  powerEvents: new Map(),
  spawns: [],
  execFiles: [],
  execFileHandler: null,
  killedWatchers: 0,
  watchers: [],
}

function resetHarness(userData) {
  fake.userData = userData
  fake.quitCalled = false
  fake.windows = []
  fake.trays = []
  fake.sent = []
  fake.ipcOn = new Map()
  fake.ipcHandle = new Map()
  fake.appEvents = new Map()
  fake.readyCallback = null
  fake.cursor = { x: 0, y: 0 }
  fake.hasLock = true
  fake.clock = 1000 * 1000
  fake.timers = []
  fake.intervals = []
  fake.workArea = { x: 0, y: 0, width: 1920, height: 1040 }
  fake.displays = null
  fake.loginOpen = false
  fake.loginCalls = []
  fake.systemIdle = 0
  fake.powerEvents = new Map()
  fake.spawns = []
  fake.execFiles = []
  fake.execFileHandler = null
  fake.killedWatchers = 0
  fake.watchers = []
}

class FakeWindow {
  constructor(options) {
    this.options = options || {}
    this.bounds = {
      x: Math.round(this.options.x || 0),
      y: Math.round(this.options.y || 0),
      width: Math.round(this.options.width || 0),
      height: Math.round(this.options.height || 0),
    }
    this.handlers = new Map()
    this.id = fake.windows.length + 1
    const self = this
    this.webContents = {
      send: (channel, payload) => fake.sent.push({ id: self.id, channel, payload }),
      on: (event, cb) => self.handlers.set('wc:' + event, cb),
      once: (event, cb) => self.handlers.set('wc:' + event, cb),
    }
    fake.windows.push(this)
  }

  getBounds() { return { ...this.bounds } }
  setBounds(next) {
    this.bounds = {
      x: Math.round(next.x), y: Math.round(next.y),
      width: Math.round(next.width), height: Math.round(next.height),
    }
  }
  setPosition(x, y) { this.bounds.x = Math.round(x); this.bounds.y = Math.round(y) }
  getPosition() { return [this.bounds.x, this.bounds.y] }
  loadFile() {}
  once(event, cb) { this.handlers.set('once:' + event, cb) }
  on(event, cb) { this.handlers.set('on:' + event, cb) }
  emit(event, ...args) {
    const cb = this.handlers.get('on:' + event) || this.handlers.get('once:' + event)
    if (cb) cb(...args)
  }
  emitWeb(event, ...args) {
    const cb = this.handlers.get('wc:' + event)
    if (cb) cb(...args)
  }
  show() { this.visible = true }
  showInactive() { this.visible = true }
  isVisible() { return true }
  getOpacity() { return 1 }
  setAlwaysOnTop(flag, level, relativeLevel) {
    this.topmostCalls = this.topmostCalls || []
    this.topmostCalls.push({ flag, level, relativeLevel })
  }
  moveTop() { this.moveTopCalls = (this.moveTopCalls || 0) + 1 }
  isMinimized() { return Boolean(this._minimized) }
  restore() { this._minimized = false; this.restoreCalls = (this.restoreCalls || 0) + 1 }
  isFocused() { return Boolean(this._focused) }
  setVisibleOnAllWorkspaces() {}
  setIgnoreMouseEvents(value) { this.ignoreMouse = value }
  isAlwaysOnTop() { return true }
  isDestroyed() { return false }
  destroy() {}
  focus() {}
  close() {}
}

class FakeTray {
  constructor(icon) { this.icon = icon; this.menu = null; fake.trays.push(this) }
  setToolTip() {}
  setContextMenu(menu) { this.menu = menu }
  on() {}
  destroy() {}
  popUpContextMenu() {}
}

const electron = {
  app: {
    disableHardwareAcceleration() {},
    requestSingleInstanceLock: () => fake.hasLock,
    getPath: () => fake.userData,
    quit() { fake.quitCalled = true },
    whenReady: () => ({
      then(cb) { fake.readyCallback = cb; return { catch() {} } },
      catch() {},
    }),
    on(event, cb) { fake.appEvents.set(event, cb) },
    isPackaged: false,
    getLoginItemSettings: () => ({ openAtLogin: fake.loginOpen }),
    setLoginItemSettings: options => {
      fake.loginCalls.push({ ...options })
      fake.loginOpen = Boolean(options && options.openAtLogin)
    },
  },
  BrowserWindow: FakeWindow,
  Menu: { buildFromTemplate: template => ({ template }) },
  Tray: FakeTray,
  ipcMain: {
    on: (channel, handler) => fake.ipcOn.set(channel, handler),
    handle: (channel, handler) => fake.ipcHandle.set(channel, handler),
  },
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => false }),
    createEmpty: () => ({ isEmpty: () => true }),
  },
  screen: {
    getPrimaryDisplay: () => ({ workArea: { ...(fake.displays ? fake.displays[0] : fake.workArea) } }),
    getDisplayNearestPoint: pt => {
      if (Array.isArray(fake.displays) && fake.displays.length && pt && Number.isFinite(pt.x)) {
        const hit = fake.displays.find(d => pt.x >= d.x && pt.x < d.x + d.width)
        if (hit) return { workArea: { ...hit } }
        return { workArea: { ...(pt.x < fake.displays[0].x ? fake.displays[0] : fake.displays[fake.displays.length - 1]) } }
      }
      return { workArea: { ...fake.workArea } }
    },
    getCursorScreenPoint: () => ({ ...fake.cursor }),
  },
  powerMonitor: {
    // the number of seconds since the last keyboard/mouse input
    getSystemIdleTime: () => fake.systemIdle,
    on: (event, handler) => { fake.powerEvents.set(event, handler) },
  },
}

// main.js (and the renderer tests) call Date.now()/setInterval/setTimeout; the harness owns
// them so a drag can be replayed frame by frame without sleeping.
const realNow = Date.now
Date.now = () => fake.clock
const realSetTimeout = global.setTimeout
global.setTimeout = (fn, ms) => { fake.timers.push({ fn, ms }); return fake.timers.length }
global.setInterval = (fn, ms) => { fake.intervals.push({ fn, ms }); return fake.intervals.length }
global.clearInterval = () => {}
global.clearTimeout = () => {}

const load = Module._load
Module._load = function (request) {
  if (request === 'electron') return electron
  if (request === 'node:child_process' || request === 'child_process') return childProcess
  return load.apply(this, arguments)
}

// The foreground watcher spawns a PowerShell helper; in the test it must not really spawn
// anything (that would keep the process alive and depends on the machine's PowerShell).
const childProcess = {
  spawn: (command, args, options) => {
    fake.spawns.push({ command, args, options })
    const listeners = new Map()
    const child = {
      stdout: { on: (event, cb) => listeners.set('stdout:' + event, cb) },
      on: (event, cb) => listeners.set(event, cb),
      kill: () => { fake.killedWatchers += 1; const cb = listeners.get('exit'); if (cb) cb(0) },
      emit: (event, value) => { const cb = listeners.get(event); if (cb) cb(value) },
    }
    fake.watchers.push(child)
    return child
  },
  execFile: (command, args, options, cb) => {
    fake.execFiles.push({ command, args, options })
    if (typeof fake.execFileHandler === 'function') {
      fake.execFileHandler(command, args, options, cb)
      return
    }
    const err = new Error('spawn agy ENOENT')
    err.code = 'ENOENT'
    cb(err, '', '')
  },
}

// Keep the output machine readable; main.js chats a lot to stdout.
const realLog = console.log
const realWarn = console.warn
console.log = () => {}
console.warn = () => {}

const MAIN = path.join(__dirname, '..', 'main.js')

/** Start a fresh copy of main.js with `settings` already on disk. */
function boot(settings) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-main-'))
  if (settings) fs.writeFileSync(path.join(userData, 'pet-settings.json'), JSON.stringify(settings))
  resetHarness(userData)
  delete require.cache[require.resolve(MAIN)]
  require(MAIN)
  if (fake.readyCallback) fake.readyCallback()
  const pet = fake.windows.find(window => window.options.transparent === true) || fake.windows[0]
  if (pet) {
    pet.emit('ready-to-show')
    pet.emitWeb('did-finish-load')
  }
  return { pet, userData }
}

const readSettings = userData => JSON.parse(fs.readFileSync(path.join(userData, 'pet-settings.json'), 'utf8'))
const petStates = () => fake.sent.filter(message => message.channel === 'pet:state').map(message => message.payload)
const lastState = () => { const list = petStates(); return list.length ? list[list.length - 1] : null }
const saveSettings = payload => fake.ipcHandle.get('settings:save')({}, payload)
const advance = ms => { fake.clock += ms }
const tick = () => { if (fake.intervals.length) fake.intervals[fake.intervals.length - 1].fn() }
const dragStart = point => fake.ipcOn.get('pet:drag-start')({}, point)
const dragEnd = () => fake.ipcOn.get('pet:drag-end')({})
const dragCancel = () => fake.ipcOn.get('pet:drag-cancel')({})
const trayItem = label => fake.trays[fake.trays.length - 1].menu.template.find(item => item.label === label)

// ------------------------------------------------------------------ 1. startup
{
  const { pet } = boot({ skin: 'gemini', size: 100 })
  ok(pet, 'startup: no pet window was created')
  // Q skin: 630x640 frame -> 126x128 pet in a 220x232 window (220 is the minimum width)
  ok(pet.bounds.width === 220 && pet.bounds.height === 232, 'startup: window size ' + pet.bounds.width + 'x' + pet.bounds.height + ', expected 220x232')
  ok(pet.bounds.x === 1920 - 220 - 32, 'startup: x should be the bottom-right default, got ' + pet.bounds.x)
  ok(pet.bounds.y === 1040 - 232 - 30, 'startup: y should be the bottom-right default, got ' + pet.bounds.y)
  ok(fake.trays.length === 1, 'startup: tray was not created')
  const init = fake.sent.find(message => message.channel === 'pet:init')
  ok(init, 'startup: pet:init was not sent')
  if (init) {
    ok(init.payload.skin.id === 'gemini', 'startup: pet:init carries skin ' + init.payload.skin.id)
    ok(init.payload.layout.pet.width === 126 && init.payload.layout.pet.height === 128, 'startup: pet rect is ' + JSON.stringify(init.payload.layout.pet))
    ok(init.payload.look && init.payload.look.brightness === 1, 'startup: pet:init is missing the look')
  }
  for (const label of ['形象', '大小', '取消贴边', '贴边露出', '查询反重力额度', '反重力额度详情', '模式', '演示状态', '设置…', '重置位置', '退出']) {
    ok(trayItem(label), 'startup: tray menu has no "' + label + '" entry')
  }
  ok(!trayItem('画面'), 'startup: 画面 submenu should be moved out of tray into settings page')
  // 待机 / 工作中 / 放松, with the current one ticked
  const modes = trayItem('模式').submenu
  ok(modes.length === 3, 'startup: 模式 submenu has ' + modes.length + ' entries')
  ok(modes.map(item => item.label).join(',') === '待机,工作中,放松', 'startup: 模式 items are ' + modes.map(item => item.label).join(','))
  ok(modes[0].checked && !modes[1].checked && !modes[2].checked, 'startup: the idle mode should be the checked one')
}

// ------------------------------------------------------------------ 2. drag to the edge tucks
{
  const { pet, userData } = boot({ skin: 'gemini', size: 100, x: 100, y: 300 })
  ok(pet.bounds.x === 100 && pet.bounds.y === 300, 'tuck: remembered position not restored')
  dragStart({ x: 120, y: 320 })              // grab 20px inside the window
  fake.cursor = { x: -50, y: 300 }; tick()   // drag far past the left edge
  ok(pet.bounds.x === -70, 'tuck: the window should follow the cursor, got x=' + pet.bounds.x)
  dragEnd()
  // OS-level flush tuck: window stays 100% inside the monitor (`x = 0`, zero negative bleed),
  // while renderer receives `offsetX = -98` to shift the 126px pet so 75px peeks out.
  ok(pet.bounds.x === 0, 'tuck: tucked window x should stay flush at 0, got ' + pet.bounds.x)
  ok(pet.bounds.width === 220, 'tuck: tucked window width changed to ' + pet.bounds.width)
  const state = lastState()
  ok(state && state.state === 'peek' && state.facing === 'left', 'tuck: last state is ' + JSON.stringify(state))
  ok(state && state.variant === 'peek-out', 'tuck: reveal 0.75 should use peek-out, got ' + (state && state.variant))
  ok(state && state.offsetX === -98, 'tuck: offsetX should be -98 for left tuck at 75%, got ' + (state && state.offsetX))
  ok(state && Array.isArray(state.visibleSpan) && state.visibleSpan[0] === 0 && state.visibleSpan[1] === 220,
    'tuck: visibleSpan should be [0,220] for flush left tuck, got ' + JSON.stringify(state && state.visibleSpan))
  const stored = readSettings(userData)
  ok(stored.tucked === 'left', 'tuck: tucked flag not persisted, got ' + JSON.stringify(stored.tucked))
  ok(stored.prevX === 100 && stored.prevY === 300, 'tuck: pre-tuck position not remembered: ' + stored.prevX + ',' + stored.prevY)
}

// ------------------------------------------------------------------ 3. a plain click while tucked brings her back out
{
  const { pet, userData } = boot({ skin: 'gemini', size: 100 })
  pet.setPosition(-80, 300)
  dragStart({ x: -60, y: 300 })
  fake.cursor = { x: -20, y: 310 }; tick()
  dragEnd()
  ok(pet.bounds.x === 0 && readSettings(userData).tucked === 'left', 'untuck: setup failed, x=' + pet.bounds.x)
  fake.sent.length = 0
  dragStart({ x: 10, y: 300 })   // press without moving
  dragEnd()
  ok(pet.bounds.x === 0, 'untuck: a click should restore the pre-tuck x, got ' + pet.bounds.x)
  ok(!readSettings(userData).tucked, 'untuck: tucked flag was not cleared')
  ok(fake.sent.some(message => message.channel === 'pet:interact'), 'untuck: the click did not reach the renderer')
}

// ------------------------------------------------------------------ 4. hold still, then drag (regression)
// The old heuristic ended the drag after 350ms without cursor movement, so "press, think,
// then drag" did nothing at all.
{
  const { pet } = boot({ skin: 'gemini', size: 100, x: 800, y: 400 })
  fake.cursor = { x: 820, y: 420 }
  dragStart({ x: 820, y: 420 })
  advance(600)
  tick()                                        // no movement: the drag must survive
  ok(pet.bounds.x === 800, 'hold: window moved while the cursor was still, x=' + pet.bounds.x)
  fake.cursor = { x: 900, y: 500 }
  tick()
  ok(pet.bounds.x === 880 && pet.bounds.y === 480, 'hold: dragging after a pause did not follow the cursor: ' + JSON.stringify(pet.bounds))
}

// ------------------------------------------------------------------ 5. cancel does not untuck (regression)
// endDrag(false) used to clamp the tucked window back on screen and drop the tucked flag.
{
  const { pet, userData } = boot({ skin: 'gemini', size: 100 })
  pet.setPosition(-80, 300)
  dragStart({ x: -60, y: 300 })
  fake.cursor = { x: -20, y: 310 }; tick()
  dragEnd()
  const tucked = { ...pet.bounds }
  fake.sent.length = 0
  dragStart({ x: 10, y: 300 })
  dragCancel()
  ok(pet.bounds.x === tucked.x && pet.bounds.y === tucked.y, 'cancel: the tucked window was moved to ' + JSON.stringify(pet.bounds))
  ok(readSettings(userData).tucked === 'left', 'cancel: the tucked flag was dropped')
  ok(!petStates().some(state => state.state === 'idle'), 'cancel: a cancel must not reset the state to idle')
}

// ------------------------------------------------------------------ 6. settings window save
{
  const { userData } = boot({ skin: 'gemini', size: 100 })
  const base = { size: 100, brightness: 1, saturation: 1, workingMode: false, skin: 'gemini' }
  let result = saveSettings({ settings: { ...base, tuckVisible: 0.8 } })
  ok(result && result.ok, 'settings: save failed: ' + JSON.stringify(result))
  ok(near(result.snapshot.settings.tuckVisible, 0.75), 'settings: reveal 0.8 should clamp to the skin max 0.75, got ' + result.snapshot.settings.tuckVisible)
  ok(result.snapshot.settings.tuckLimit && near(result.snapshot.settings.tuckLimit.max, 0.75), 'settings: tuckLimit.max is not reported')
  ok(near(readSettings(userData).tuckVisible, 0.75), 'settings: the clamped value was not written to disk')
  result = saveSettings({ settings: { ...base, tuckVisible: 0.4 } })
  ok(near(result.snapshot.settings.tuckVisible, 0.5), 'settings: reveal 0.4 should clamp to 0.5, got ' + result.snapshot.settings.tuckVisible)
  result = saveSettings({ settings: { ...base, tuckVisible: 0.6, size: 500 } })
  ok(result.snapshot.settings.size === 300, 'settings: size should clamp to 300, got ' + result.snapshot.settings.size)
  ok(near(result.snapshot.settings.tuckVisible, 0.6), 'settings: 0.6 should be kept, got ' + result.snapshot.settings.tuckVisible)
  // lines / menu overrides land in pet-overrides.json, not in the skin package
  result = saveSettings({ settings: { ...base }, lines: { done: ['做完啦'] }, quickMenu: { demoStates: ['done'] }, lineAnimations: { react: 'hum' } })
  ok(result.ok, 'settings: overrides save failed')
  const overrides = JSON.parse(fs.readFileSync(path.join(userData, 'pet-overrides.json'), 'utf8'))
  ok(overrides.lines && overrides.lines.done && overrides.lines.done[0] === '做完啦', 'settings: line override not written: ' + JSON.stringify(overrides.lines))
  ok(overrides.quickMenu.demoStates[0] === 'done', 'settings: quick menu override not written')
  // the quick menu filter is applied when the tray is rebuilt
  const demo = trayItem('演示状态')
  ok(demo && demo.submenu.length === 1 && demo.submenu[0].label === '完成', 'settings: 演示状态 was not filtered, got ' + (demo && demo.submenu.length))
}

// ------------------------------------------------------------------ 7. skin switch (announce) and geometry
{
  const { pet } = boot({ skin: 'gemini', size: 200 })
  ok(pet.bounds.width === 332, 'switch: Q skin window width at 200% should be 332, got ' + pet.bounds.width)
  fake.sent.length = 0
  const result = saveSettings({ settings: { size: 200, brightness: 1, saturation: 1, workingMode: false, skin: 'gemini-standard' } })
  ok(result && result.ok, 'switch: save failed: ' + JSON.stringify(result))
  ok(result.snapshot.settings.skin === 'gemini-standard', 'switch: settings.skin not updated')
  // standard skin at 200%: 600x1008 -> 152x256 pet in a 232x360 window
  ok(pet.bounds.width === 232 && pet.bounds.height === 360, 'switch: window is ' + pet.bounds.width + 'x' + pet.bounds.height + ', expected 232x360')
  const skins = fake.sent.filter(message => message.channel === 'pet:skin')
  ok(skins.length === 1, 'switch: expected exactly one pet:skin message, got ' + skins.length)
  // geometry and manifest must arrive together: a separate pet:layout would make the
  // renderer draw the old skin into the new pet rect first (the squashed Q sprite)
  const layouts = fake.sent.filter(message => message.channel === 'pet:layout')
  ok(layouts.length === 0, 'switch: pet:layout must not be sent separately from pet:skin, got ' + layouts.length)
  const payload = skins[0] && skins[0].payload
  ok(payload && payload.skin.id === 'gemini-standard', 'switch: pet:skin carries ' + (payload && payload.skin.id))
  ok(payload && payload.announce === true, 'switch: a real skin change must announce itself')
  ok(payload && payload.layout.pet.width === 152, 'switch: layout not recomputed for the new frame')

  // a settings-only save must not restart the greeting
  fake.sent.length = 0
  saveSettings({ settings: { size: 200, brightness: 1, saturation: 1, workingMode: true, skin: 'gemini-standard' } })
  const quiet = fake.sent.filter(message => message.channel === 'pet:skin')
  ok(quiet.length === 1 && quiet[0].payload.announce === false, 'switch: a settings edit should not announce the skin again')
  // the renderer owns its working-mode flag, so a save has to re-send it
  const modeMessage = petStates().find(state => state.state === 'mode')
  ok(modeMessage && modeMessage.working === true, 'switch: the working mode was not re-sent after saving')
}

// ------------------------------------------------------------------ 8. switching while tucked leaves a sane window
{
  const { pet, userData } = boot({ skin: 'gemini', size: 100 })
  pet.setPosition(-80, 300)
  dragStart({ x: -60, y: 300 })
  fake.cursor = { x: -20, y: 310 }; tick()
  dragEnd()
  ok(readSettings(userData).tucked === 'left', 'switch-tucked: setup failed')
  saveSettings({ settings: { size: 100, brightness: 1, saturation: 1, workingMode: false, skin: 'gemini-standard' } })
  ok(!readSettings(userData).tucked, 'switch-tucked: the tucked flag survived the skin switch')
  ok(pet.bounds.x >= 0 && pet.bounds.x + pet.bounds.width <= 1920, 'switch-tucked: window left off screen at x=' + pet.bounds.x)
}

// ------------------------------------------------------------------ 9. tray actions
{
  const { pet, userData } = boot({ skin: 'gemini', size: 200 })
  const startWidth = pet.bounds.width
  trayItem('大小').submenu.find(item => item.label === '放大 10%').click()
  ok(pet.bounds.width > startWidth, 'tray: 放大 10% did not resize the window')
  ok(readSettings(userData).size === 210, 'tray: size 210 was not persisted, got ' + readSettings(userData).size)
  trayItem('贴边露出').submenu.find(item => item.label === '50%').click()
  ok(near(readSettings(userData).tuckVisible, 0.5), 'tray: reveal 50% was not persisted')
  // "退出" waves goodbye first and only quits after the animation
  fake.sent.length = 0
  trayItem('退出').click()
  ok(lastState() && lastState().state === 'bye', 'tray: 退出 did not send the bye animation, got ' + JSON.stringify(lastState()))
  ok(!fake.quitCalled, 'tray: 退出 quit before the farewell animation played')
  const farewell = fake.timers.find(timer => timer.ms === 1400)
  ok(farewell, 'tray: 退出 scheduled no delayed quit')
  if (farewell) farewell.fn()
  ok(fake.quitCalled, 'tray: 退出 never quit')
}

// ------------------------------------------------------------------ 10. modes (待机 / 工作中 / 放松)
{
  const { userData } = boot({ skin: 'gemini', size: 100 })
  const choose = label => trayItem('模式').submenu.find(item => item.label === label).click()
  choose('放松')
  const relaxState = petStates().filter(state => state.state === 'mode').pop()
  ok(relaxState && relaxState.mode === 'relax', 'mode: 放松 sent ' + JSON.stringify(relaxState))
  ok(readSettings(userData).mode === 'relax', 'mode: 放松 was not persisted, got ' + readSettings(userData).mode)
  ok(trayItem('模式').submenu.find(item => item.label === '放松').checked, 'mode: the tray radio did not move to 放松')
  choose('工作中')
  const workState = petStates().filter(state => state.state === 'mode').pop()
  ok(workState && workState.mode === 'working' && workState.working === true, 'mode: 工作中 sent ' + JSON.stringify(workState))
  ok(readSettings(userData).workingMode === true, 'mode: the legacy workingMode flag should follow the mode')
  choose('待机')
  const idleState = petStates().filter(state => state.state === 'mode').pop()
  ok(idleState && idleState.mode === 'idle', 'mode: 待机 sent ' + JSON.stringify(idleState))
  ok(fake.trays.length === 1, 'tray: buildTray should reuse existing Tray instead of destroying/recreating, got ' + fake.trays.length)
  // a fresh start in relax mode re-sends the mode instead of the old { working:true } shape
  const second = boot({ skin: 'gemini', size: 100, mode: 'relax' })
  const startup = petStates().filter(state => state.state === 'mode').pop()
  ok(startup && startup.mode === 'relax', 'mode: startup did not restore relax, got ' + JSON.stringify(startup))
  ok(second, 'mode: second boot failed')
}

// ------------------------------------------------------------------ 11. autostart
{
  const { userData } = boot({ skin: 'gemini', size: 100 })
  ok(fake.loginOpen === false, 'autostart: the login item should start disabled')
  let result = saveSettings({ settings: { size: 100, brightness: 1, saturation: 1, mode: 'idle', autoStart: true, skin: 'gemini' } })
  ok(result && result.ok, 'autostart: save failed: ' + JSON.stringify(result))
  ok(fake.loginOpen === true, 'autostart: setLoginItemSettings was not called with openAtLogin:true')
  const call = fake.loginCalls[fake.loginCalls.length - 1]
  ok(call && call.path === process.execPath, 'autostart: the login item should point at the running executable, got ' + (call && call.path))
  ok(call && Array.isArray(call.args) && call.args.length === 1, 'autostart: a dev run has to pass the app folder as an argument')
  ok(readSettings(userData).autoStart === true, 'autostart: not persisted')
  ok(result.snapshot.settings.autoStart === true, 'autostart: the snapshot does not report the OS state')
  // turning it off must unregister it again
  result = saveSettings({ settings: { size: 100, brightness: 1, saturation: 1, mode: 'idle', autoStart: false, skin: 'gemini' } })
  ok(fake.loginOpen === false, 'autostart: turning it off did not clear the login item')
  // an already-enabled item is re-asserted at startup, so moving the folder keeps working
  boot({ skin: 'gemini', size: 100, autoStart: true })
  ok(fake.loginOpen === true, 'autostart: startup did not re-register an enabled login item')
  ok(fake.loginCalls.length === 1, 'autostart: expected one registration at startup, got ' + fake.loginCalls.length)
}

// ------------------------------------------------------------------ 12. action pools (per skin)
{
  const { userData } = boot({ skin: 'gemini', size: 100 })
  // the skin ships the three pools; 放松 must come from the manifest, not from the renderer
  const snapshot = fake.ipcHandle.get('settings:load')()
  ok(Array.isArray(snapshot.skin.states.relax) && snapshot.skin.states.relax.includes('yawn'), 'pools: the Q skin has no relax pool')
  ok(snapshot.skin.animationFiles && snapshot.skin.animationFiles.yawn === 'yawn.webp', 'pools: animationFiles is missing')
  // tuck drawings are not pool material and are never offered to the editor
  ok(!snapshot.skin.poolAnimations.includes('peek-out'), 'pools: tuck art leaked into poolAnimations')
  ok(snapshot.skin.poolAnimations.includes('yawn'), 'pools: a normal action is missing from poolAnimations')
  // every installed skin is described, so the page can show the pools of the picked one
  ok(snapshot.manifests && snapshot.manifests['gemini-standard'], 'pools: the snapshot has no manifest for the standard skin')
  ok(!snapshot.manifests['gemini-standard'].poolAnimations.includes('peek-wide'), 'pools: standard tuck art leaked into poolAnimations')
  ok(snapshot.manifests['gemini-standard'].states.relax.includes('proud'), 'pools: the standard skin has no relax pool')

  const result = saveSettings({
    settings: { size: 100, brightness: 1, saturation: 1, mode: 'relax', skin: 'gemini' },
    states: { idle: ['idle'], working: ['think', 'read'], relax: ['yawn', 'hum'] },
  })
  ok(result && result.ok, 'pools: save failed: ' + JSON.stringify(result))
  ok(result.snapshot.skin.states.relax.join(',') === 'yawn,hum', 'pools: relax override not applied, got ' + result.snapshot.skin.states.relax.join(','))
  ok(result.snapshot.skin.states.working.join(',') === 'think,read', 'pools: working override not applied')
  // stored per skin: the pools describe the Q skin, the standard skin keeps its own defaults
  const overrides = JSON.parse(fs.readFileSync(path.join(userData, 'pet-overrides.json'), 'utf8'))
  ok(overrides.states && overrides.states.gemini && overrides.states.gemini.relax[0] === 'yawn', 'pools: overrides are not stored under the skin id: ' + JSON.stringify(overrides.states))
  ok(!overrides.states['gemini-standard'], 'pools: saving the Q pools must not write a standard-skin block')
  ok(result.snapshot.manifests['gemini-standard'].states.relax.includes('proud'), 'pools: the standard skin inherited the Q pools')
  // unknown animation names are dropped, never written into the skin
  const bogus = saveSettings({ settings: { skin: 'gemini' }, states: { relax: ['nope', 'yawn'] } })
  ok(bogus.snapshot.skin.states.relax.join(',') === 'yawn', 'pools: unknown animation names must be dropped, got ' + bogus.snapshot.skin.states.relax.join(','))
  // tuck draws are refused even if someone hand-edits the overrides file
  ok(!bogus.snapshot.skin.states.relax.includes('peek-in'), 'pools: a tuck drawing was accepted into a pool')
  // the renderer receives the pools with the skin
  const payload = fake.sent.filter(message => message.channel === 'pet:skin').pop()
  ok(payload && payload.payload.skin.states.relax.includes('yawn'), 'pools: pet:skin does not carry the new pools')
}

// ------------------------------------------------------------------ 13. second instance
{
  resetHarness(fs.mkdtempSync(path.join(os.tmpdir(), 'pet-main-')))
  fake.hasLock = false
  delete require.cache[require.resolve(MAIN)]
  require(MAIN)
  ok(fake.quitCalled, 'single-instance: a second copy did not quit')
  ok(fake.windows.length === 0, 'single-instance: a second copy still created a window')
}

// ------------------------------------------------------------------ 14. system idle -> nap
{
  const { userData } = boot({ skin: 'gemini', size: 100, followIdle: true, idleSleepMinutes: 10 })
  const idleTimer = fake.intervals[fake.intervals.length - 1]
  ok(idleTimer && idleTimer.ms === 15000, 'idle: no 15s idle poll was scheduled')
  fake.sent.length = 0
  // 9 minutes: still awake
  fake.systemIdle = 9 * 60
  idleTimer.fn()
  ok(!petStates().some(state => state.state === 'sleep'), 'idle: napped before the threshold')
  // 11 minutes: nap
  fake.systemIdle = 11 * 60
  idleTimer.fn()
  ok(petStates().some(state => state.state === 'sleep'), 'idle: did not nap after the threshold')
  // one key press: awake again, and back to the selected rotation
  fake.sent.length = 0
  fake.systemIdle = 2
  idleTimer.fn()
  ok(petStates().some(state => state.state === 'awake'), 'idle: did not wake up on activity')
  ok(!petStates().some(state => state.state === 'sleep'), 'idle: sent sleep again')
  // the threshold comes from the settings file
  const stored = readSettings(userData)
  ok(stored.idleSleepMinutes === 10, 'idle: threshold not persisted')
  // lock / unlock go straight through
  fake.sent.length = 0
  fake.powerEvents.get('lock-screen')()
  ok(petStates().some(state => state.state === 'sleep'), 'idle: locking the screen did not nap the pet')
  fake.sent.length = 0
  fake.powerEvents.get('unlock-screen')()
  ok(petStates().some(state => state.state === 'awake'), 'idle: unlocking did not wake the pet')
  // turned off: no poll at all
  boot({ skin: 'gemini', size: 100, followIdle: false })
  ok(fake.intervals.every(timer => timer.ms !== 15000), 'idle: a poll was scheduled while the switch is off')
}

// ------------------------------------------------------------------ 15. follow the foreground program
{
  const { userData } = boot({ skin: 'gemini', size: 100, followApps: false })
  const snapshot = fake.ipcHandle.get('settings:load')()
  ok(snapshot.settings.followApps === false, 'apps: the switch should default to off')
  ok(snapshot.appRules && snapshot.appRules.working.includes('wps'), 'apps: the default rules are missing wps')
  ok(snapshot.appRules && snapshot.appRules.relax.includes('steam'), 'apps: the default rules are missing steam')
  ok(fake.spawns.length === 0, 'apps: a watcher was spawned while the switch is off')

  // turn it on and save custom rules
  const result = saveSettings({
    settings: { size: 100, brightness: 1, saturation: 1, mode: 'idle', followApps: true, followIdle: false, skin: 'gemini' },
    appRules: { working: ['WPS', 'code.exe', 'code'], relax: ['steam'] },
  })
  ok(result && result.ok, 'apps: save failed: ' + JSON.stringify(result))
  ok(result.snapshot.settings.followApps === true, 'apps: the switch was not stored')
  ok(result.snapshot.appRules.working.join(',') === 'wps,code', 'apps: rules were not normalised/deduped: ' + result.snapshot.appRules.working.join(','))
  ok(result.snapshot.appRules.relax.join(',') === 'steam', 'apps: relax rules lost')

  // an enabled watcher must have been spawned, and only then
  const watcher = fake.spawns.filter(call => String(call.args.join(' ')).includes('PetForeground'))
  ok(watcher.length >= 1, 'apps: no foreground watcher was started after enabling it')
  ok(watcher[0].options.windowsHide === true, 'apps: the watcher must run hidden (no console flash)')

  // feed names through the watcher and check the mapping, including the confirm delay
  const child = fake.watchers[fake.watchers.length - 1]
  ok(child, 'apps: the fake child process was not registered')
  const feed = name => child.emit('stdout:data', Buffer.from(name + '\r\n'))
  fake.sent.length = 0
  feed('notepad')
  ok(!petStates().some(state => state.state === 'mode'), 'apps: an unknown program changed the mode')
  feed('wps')
  advance(2000)
  feed('wps')
  ok(!petStates().some(state => state.state === 'mode'), 'apps: switched before the confirm delay')
  advance(9000)
  feed('wps')
  const switched = petStates().filter(state => state.state === 'mode').pop()
  ok(switched && switched.mode === 'working', 'apps: wps did not switch to working, got ' + JSON.stringify(switched))
  ok(readSettings(userData).mode === 'working', 'apps: the automatic mode was not persisted')

  // a change of front program restarts the confirmation window
  fake.sent.length = 0
  feed('steam')
  advance(2000)
  feed('steam')
  ok(!petStates().some(state => state.state === 'mode'), 'apps: switched to relax too eagerly')
  advance(9000)
  feed('steam')
  const relaxed = petStates().filter(state => state.state === 'mode').pop()
  ok(relaxed && relaxed.mode === 'relax', 'apps: steam did not switch to relax, got ' + JSON.stringify(relaxed))

  // turning the switch off kills the helper
  const before = fake.killedWatchers
  saveSettings({ settings: { size: 100, brightness: 1, saturation: 1, mode: 'relax', followApps: false, followIdle: false, skin: 'gemini' } })
  ok(fake.killedWatchers > before, 'apps: turning the switch off did not stop the watcher')
  fake.sent.length = 0
  feed('wps')
  advance(20000)
  feed('wps')
  ok(!petStates().some(state => state.state === 'mode'), 'apps: a stopped watcher still changed the mode')
}

// ------------------------------------------------------------------ 16. tuck behaviour settings
{
  const { userData } = boot({ skin: 'gemini', size: 100 })
  const initial = fake.ipcHandle.get('settings:load')()
  ok(initial.settings.tuckLock === true, 'tuck: 贴边高优先级 should default to on')
  ok(initial.settings.tuckClock === false, 'tuck: 报时 should default to off')
  ok(initial.settings.tuckClockMinutes === 15, 'tuck: the default interval should be 15 minutes')

  // the values ride along with the skin payload, so no restart is needed
  let result = saveSettings({
    settings: { size: 100, brightness: 1, saturation: 1, mode: 'idle', skin: 'gemini', tuckClock: true, tuckClockMinutes: 5, tuckLock: false },
  })
  ok(result && result.ok, 'tuck: save failed: ' + JSON.stringify(result))
  ok(result.snapshot.settings.tuckClock === true && result.snapshot.settings.tuckClockMinutes === 5, 'tuck: 报时 settings not stored')
  ok(result.snapshot.settings.tuckLock === false, 'tuck: the lock switch was not stored')
  const payload = fake.sent.filter(message => message.channel === 'pet:skin').pop()
  ok(payload && payload.payload.tuckOptions, 'tuck: pet:skin does not carry tuckOptions')
  ok(payload && payload.payload.tuckOptions.clockMinutes === 5, 'tuck: tuckOptions carries ' + JSON.stringify(payload && payload.payload.tuckOptions))
  ok(payload && payload.payload.tuckOptions.lock === false, 'tuck: tuckOptions.lock was not updated')

  // clamping: 0 -> 1 minute, 999 -> 60
  result = saveSettings({ settings: { skin: 'gemini', tuckClockMinutes: 0 } })
  ok(result.snapshot.settings.tuckClockMinutes === 1, 'tuck: interval 0 should clamp to 1, got ' + result.snapshot.settings.tuckClockMinutes)
  result = saveSettings({ settings: { skin: 'gemini', tuckClockMinutes: 999 } })
  ok(result.snapshot.settings.tuckClockMinutes === 60, 'tuck: interval 999 should clamp to 60, got ' + result.snapshot.settings.tuckClockMinutes)
  ok(readSettings(userData).tuckClockMinutes === 60, 'tuck: the clamped interval was not written to disk')

  // leaving the edge tells the renderer explicitly, otherwise the tuck guard would swallow it
  const { pet } = { pet: fake.windows.find(window => window.options.transparent === true) }
  pet.setPosition(-80, 300)
  dragStart({ x: -60, y: 300 })
  fake.cursor = { x: -20, y: 310 }; tick()
  dragEnd()
  fake.sent.length = 0
  dragStart({ x: 10, y: 300 })
  dragEnd()
  const untuckMessage = petStates().find(state => state.state === 'idle')
  ok(untuckMessage && untuckMessage.untucked === true, 'tuck: leaving the edge must send untucked:true, got ' + JSON.stringify(untuckMessage))
}

// ------------------------------------------------------------------ 17. download marks get cleared
{
  const { clearZoneMarks, hasZoneMark } = require('../lib/package-hygiene')
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-app-'))
  const marked = path.join(appDir, '启动桌宠.bat')
  const clean = path.join(appDir, 'readme.txt')
  fs.writeFileSync(marked, '@echo off\r\n')
  fs.writeFileSync(clean, 'hi')
  // write a Zone.Identifier stream the same way Windows does
  fs.writeFileSync(marked + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n')
  ok(hasZoneMark(marked), 'marks: the test could not create a Zone.Identifier stream')
  ok(!hasZoneMark(clean), 'marks: the clean file reports a mark')
  const cleared = clearZoneMarks(appDir)
  ok(cleared === 1, 'marks: expected 1 stream to be cleared, got ' + cleared)
  ok(!hasZoneMark(marked), 'marks: the Zone.Identifier stream survived')
  ok(fs.readFileSync(marked, 'utf8').startsWith('@echo off'), 'marks: clearing the mark damaged the file')
  // idempotent: a second pass finds nothing
  ok(clearZoneMarks(appDir) === 0, 'marks: a second pass should clear nothing')
  // and the app really runs it on startup against the resolved package root
  const mainSource = fs.readFileSync(MAIN, 'utf8')
  ok(/clearZoneMarks\(zoneRoot\)/.test(mainSource) && /function packageRootDir\(\)/.test(mainSource), 'marks: startup does not clear the package marks')
}

// ------------------------------------------------------------------ 18. rotation rhythm
{
  const { userData } = boot({ skin: 'gemini', size: 100 })
  const initial = fake.ipcHandle.get('settings:load')()
  const defaults = initial.settings.rotation
  ok(defaults && defaults.idle === 30 && defaults.working === 6 && defaults.relax === 15 && defaults.hold === 4.5,
    'rhythm: default rotation is ' + JSON.stringify(defaults))
  ok(initial.settings.rotationLimit && initial.settings.rotationLimit.idle.max === 180,
    'rhythm: the snapshot does not describe the slider limits')

  // The very first pet:init already carries the windows (ms, ±35% around the average).
  const initMessage = fake.sent.find(message => message.channel === 'pet:init')
  const initPace = initMessage && initMessage.payload.pace
  ok(Boolean(initPace), 'rhythm: pet:init does not carry pace')
  ok(initPace && JSON.stringify(initPace.idleGap) === '[19500,40500]', 'rhythm: default idleGap is ' + JSON.stringify(initPace && initPace.idleGap))
  ok(initPace && JSON.stringify(initPace.workGap) === '[3900,8100]', 'rhythm: default workGap is ' + JSON.stringify(initPace && initPace.workGap))
  ok(initPace && JSON.stringify(initPace.relaxGap) === '[9750,20250]', 'rhythm: default relaxGap is ' + JSON.stringify(initPace && initPace.relaxGap))
  ok(initPace && JSON.stringify(initPace.idleHold) === '[2925,6075]', 'rhythm: default idleHold is ' + JSON.stringify(initPace && initPace.idleHold))

  // A save re-sends the pace with the skin payload: no restart needed.
  let result = saveSettings({ settings: { skin: 'gemini', rotationIdle: 60, rotationWorking: 3, rotationRelax: 8, rotationHold: 2 } })
  ok(result && result.ok, 'rhythm: save failed: ' + JSON.stringify(result))
  const stored = result.snapshot.settings.rotation
  ok(stored && stored.idle === 60 && stored.working === 3 && stored.relax === 8 && stored.hold === 2,
    'rhythm: values not stored: ' + JSON.stringify(stored))
  const skinMessage = fake.sent.filter(message => message.channel === 'pet:skin').pop()
  const pace = skinMessage && skinMessage.payload.pace
  ok(pace && JSON.stringify(pace.idleGap) === '[39000,81000]', 'rhythm: saved idleGap is ' + JSON.stringify(pace && pace.idleGap))
  ok(pace && JSON.stringify(pace.workGap) === '[1950,4050]', 'rhythm: saved workGap is ' + JSON.stringify(pace && pace.workGap))
  ok(pace && JSON.stringify(pace.relaxGap) === '[5200,10800]', 'rhythm: saved relaxGap is ' + JSON.stringify(pace && pace.relaxGap))
  ok(pace && JSON.stringify(pace.idleHold) === '[1300,2700]', 'rhythm: saved idleHold is ' + JSON.stringify(pace && pace.idleHold))
  ok(readSettings(userData).rotationIdle === 60, 'rhythm: the new idle gap was not written to disk')

  // Clamping: below the floor, above the ceiling, and a half-second hold step.
  result = saveSettings({ settings: { skin: 'gemini', rotationIdle: 0, rotationWorking: 1, rotationRelax: 999, rotationHold: 99 } })
  ok(result.snapshot.settings.rotation.idle === 5, 'rhythm: 0 s should clamp to 5, got ' + result.snapshot.settings.rotation.idle)
  ok(result.snapshot.settings.rotation.working === 2, 'rhythm: 1 s should clamp to 2, got ' + result.snapshot.settings.rotation.working)
  ok(result.snapshot.settings.rotation.relax === 120, 'rhythm: 999 s should clamp to 120, got ' + result.snapshot.settings.rotation.relax)
  ok(result.snapshot.settings.rotation.hold === 10, 'rhythm: 99 s should clamp to 10, got ' + result.snapshot.settings.rotation.hold)
  result = saveSettings({ settings: { skin: 'gemini', rotationHold: 3.7, rotationIdle: 47.6 } })
  ok(result.snapshot.settings.rotation.hold === 3.5, 'rhythm: hold should land on a 0.5 s step, got ' + result.snapshot.settings.rotation.hold)
  ok(result.snapshot.settings.rotation.idle === 48, 'rhythm: the idle gap should be a whole second, got ' + result.snapshot.settings.rotation.idle)
}

// ------------------------------------------------------------------ 19. 贴边高优先级 vs automatic mode
{
  const { userData } = boot({ skin: 'gemini', size: 100, x: 1800, y: 400, mode: 'idle', tucked: 'right', followApps: true })
  const child = fake.watchers[fake.watchers.length - 1]
  ok(Boolean(child), 'tuck-mode: the foreground watcher was not started while tucked')
  const feed = name => child.emit('stdout:data', Buffer.from(name + '\r\n'))
  fake.sent.length = 0
  feed('wps'); advance(2000); feed('wps'); advance(9000); feed('wps'); advance(9000); feed('wps')
  ok(readSettings(userData).mode === 'idle', 'tuck-mode: a foreground program switched the mode while tucked: ' + readSettings(userData).mode)
  ok(!petStates().some(state => state.state === 'mode'), 'tuck-mode: a mode message was sent while tucked')
  ok(readSettings(userData).tucked === 'right', 'tuck-mode: the tuck itself was dropped')

  // 取消贴边 puts the pet back on the desktop; the automation is allowed to work again
  trayItem('取消贴边').click()
  ok(readSettings(userData).tucked === null, 'tuck-mode: 取消贴边 did not clear the tuck')
  const untuck = petStates().find(state => state.state === 'idle')
  ok(untuck && untuck.untucked === true, 'tuck-mode: leaving the edge must send untucked:true')
  fake.sent.length = 0
  feed('wps'); advance(9000); feed('wps')
  const switched = petStates().filter(state => state.state === 'mode').pop()
  ok(switched && switched.mode === 'working', 'tuck-mode: the foreground app did not switch the mode after untucking, got ' + JSON.stringify(switched))
  ok(readSettings(userData).mode === 'working', 'tuck-mode: the post-untuck mode was not persisted')
}

// ------------------------------------------------------------------ 20. dragging a tucked pet switches to drag pose immediately (>=5px) and ends tuck
{
  const { pet, userData } = boot({ skin: 'gemini', size: 100, x: 1800, y: 400, tucked: 'right' })
  ok(readSettings(userData).tucked === 'right', 'dragout: the pet did not start tucked')
  const [px, py] = pet.getPosition()
  // Even a small 12px drag still inside the tuck zone must immediately show the dangling drag pose
  dragStart({ x: px + 20, y: py + 50 })
  fake.sent.length = 0
  fake.cursor = { x: px + 8, y: py + 50 }; tick()
  const earlyDrag = petStates().find(state => state.state === 'drag')
  ok(earlyDrag && earlyDrag.untucked === true,
    'dragout: moving >=5px while tucked must immediately send {state:"drag", untucked:true}, got ' + JSON.stringify(petStates()))
  // Releasing while still inside the edge zone snaps back cleanly into peek
  fake.sent.length = 0
  dragEnd()
  const reTuck = petStates().filter(state => state.state === 'peek').pop()
  ok(reTuck && reTuck.facing === 'right' && readSettings(userData).tucked === 'right',
    'dragout: releasing still inside edge should re-tuck cleanly: ' + JSON.stringify(reTuck))

  // Now drag fully out into the desktop and release -> clears tucked and sends untucked:true
  const [px2, py2] = pet.getPosition()
  dragStart({ x: px2 + 20, y: py2 + 50 })
  fake.sent.length = 0
  fake.cursor = { x: 900, y: 500 }; tick()
  const midDragUntuck = petStates().find(state => state.state === 'drag')
  ok(midDragUntuck && midDragUntuck.untucked === true,
    'dragout: dragging out of the edge must send {state:"drag", untucked:true}, got ' + JSON.stringify(petStates()))
  fake.sent.length = 0
  dragEnd()
  ok(readSettings(userData).tucked === null, 'dragout: dragging out of the edge left settings.tucked set')
  const untuckMessage = petStates().find(state => state.state === 'idle')
  ok(untuckMessage && untuckMessage.untucked === true,
    'dragout: dragging out of the edge must send untucked:true, got ' + JSON.stringify(untuckMessage))
}
{
  // 重置位置 also clears the tuck; without the untucked message the renderer keeps the peek pose
  const { userData } = boot({ skin: 'gemini', size: 100, x: 1800, y: 400, tucked: 'right' })
  fake.sent.length = 0
  trayItem('重置位置').click()
  ok(readSettings(userData).tucked === null, 'dragout: 重置位置 left the tuck set')
  const untuckMessage = petStates().find(state => state.state === 'idle')
  ok(untuckMessage && untuckMessage.untucked === true,
    'dragout: 重置位置 while tucked must send untucked:true, got ' + JSON.stringify(untuckMessage))
}

// ------------------------------------------------------------------ 21. manual mode hold (15 min)
{
  const { userData } = boot({ skin: 'gemini', size: 100, mode: 'idle', followApps: true })
  const child = fake.watchers[fake.watchers.length - 1]
  const feed = name => child.emit('stdout:data', Buffer.from(name + '\r\n'))
  // Let wps auto-switch to working first.
  feed('wps'); advance(9000); feed('wps')
  ok(readSettings(userData).mode === 'working', 'manual-hold: setup failed to enter working')
  // Manually pick idle from tray -> must pause foreground automation for 15 minutes.
  trayItem('模式').submenu.find(item => item.label === '待机').click()
  ok(readSettings(userData).mode === 'idle', 'manual-hold: tray click did not switch to idle')
  fake.sent.length = 0
  feed('wps'); advance(10000); feed('wps'); advance(14 * 60 * 1000); feed('wps')
  ok(readSettings(userData).mode === 'idle', 'manual-hold: foreground app overrode manual mode within 15 min: ' + readSettings(userData).mode)
  // After 15 minutes pass, automation resumes normally.
  advance(2 * 60 * 1000)
  feed('wps'); advance(9000); feed('wps')
  ok(readSettings(userData).mode === 'working', 'manual-hold: automation did not resume after 15 min')
}

// ------------------------------------------------------------------ 22. settings save updates tuck variant
{
  boot({ skin: 'gemini', size: 100, x: 1800, y: 400, tucked: 'right', tuckVisible: 0.75 })
  fake.sent.length = 0
  const result = saveSettings({ settings: { skin: 'gemini', tuckVisible: 0.55 } })
  ok(result && result.ok, 'tuck-variant: settings save failed')
  const peek = petStates().filter(state => state.state === 'peek').pop()
  ok(peek && peek.facing === 'right' && peek.variant === 'peek-in',
    'tuck-variant: crossing 0.60 in settings must send peek-in, got ' + JSON.stringify(peek))
}

// ------------------------------------------------------------------ 23. quit stops foreground watcher
{
  boot({ skin: 'gemini', size: 100, followApps: true })
  const before = fake.killedWatchers
  const onBeforeQuit = fake.appEvents.get('before-quit')
  ok(typeof onBeforeQuit === 'function', 'quit-cleanup: before-quit handler not registered')
  if (onBeforeQuit) onBeforeQuit()
  ok(fake.killedWatchers > before, 'quit-cleanup: before-quit did not kill the foreground watcher')
}

// ------------------------------------------------------------------ 24. empty line diff does not freeze defaults
{
  const { userData } = boot({ skin: 'gemini', size: 100 })
  saveSettings({ settings: { skin: 'gemini', size: 110 }, lines: {}, lineWindows: {} })
  const ov = JSON.parse(fs.readFileSync(path.join(userData, 'pet-overrides.json'), 'utf8'))
  ok(!ov.lines && !ov.lineWindows, 'line-diff: empty line diff should not write default overrides: ' + JSON.stringify(ov))
}

// ------------------------------------------------------------------ 25. Antigravity (agy CLI) quota monitor
async function runAsyncScenarios() {
  const { userData } = boot({ skin: 'gemini', size: 100 })
  const flush = () => new Promise(resolve => realSetTimeout(resolve, 15))
  const initial = fake.ipcHandle.get('settings:load')()
  ok(initial.settings.agyQuotaEnabled === false, 'agy: should default to disabled')
  ok(initial.settings.agyProxyMode === 'auto' && initial.settings.agyRequireProxy === true, 'agy: anti-leak proxy guard should default to auto + requireProxy=true')
  ok(Boolean(trayItem('查询反重力额度')) && Boolean(trayItem('反重力额度详情')), 'agy: quick quota menu items should always be in tray')
  ok(fake.execFiles.length === 0, 'agy: must not invoke agy while disabled')

  let mockFraction = 0.15
  fake.execFileHandler = (_cmd, _args, _opts, cb) => {
    cb(null, JSON.stringify({
      command: {
        data: {
          plan: 'Google AI Pro',
          groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: mockFraction }, { window: 'weekly', remaining_fraction: 0.53 }] }],
        },
      },
    }), '')
  }

  fake.sent.length = 0
  const saved = saveSettings({
    settings: { skin: 'gemini', agyQuotaEnabled: true, agyQuotaMinutes: 5, agyQuotaLowThreshold: 20, agyCliPath: 'agy', agyProxyMode: 'direct', agyRequireProxy: true, greetIntervalMinutes: 45, greetInAllModes: false },
  })
  await flush()
  ok(saved && saved.ok, 'agy: save failed')
  ok(readSettings(userData).agyQuotaEnabled === true && readSettings(userData).agyQuotaMinutes === 5, 'agy: settings not persisted')
  ok(readSettings(userData).greetIntervalMinutes === 45 && readSettings(userData).greetInAllModes === false, 'greet: cadence settings not persisted')
  const latestSkinPayload = fake.sent.filter(m => m.channel === 'pet:skin').pop()
  ok(latestSkinPayload && latestSkinPayload.payload.pace.greetIntervalMs === 45 * 60000 && latestSkinPayload.payload.pace.greetInAllModes === false, 'greet: pace did not carry greet cadence')
  ok(fake.execFiles.length >= 1, 'agy: enabling should trigger an initial check')
  const lowAlerts = petStates().filter(s => s.state === 'attention' && String(s.line || '').includes('15%'))
  ok(lowAlerts.length === 1, 'agy: low quota should send one attention alert, got ' + lowAlerts.length)

  // Middle-click IPC query sends querying bubble first, then compact result bubble
  fake.sent.length = 0
  mockFraction = 0.62
  fake.ipcOn.get('pet:query-agy-quota')({})
  await flush()
  const bubbles = petStates().filter(s => s.state === 'bubble')
  ok(bubbles.length >= 2 && bubbles[0].line === '正在查询反重力额度…', 'agy: middle-click did not show querying bubble first: ' + JSON.stringify(bubbles))
  ok(bubbles[bubbles.length - 1].line === 'Gemini 5h 62% · 周 53%', 'agy: middle-click did not show compact bubble: ' + JSON.stringify(bubbles[bubbles.length - 1]))

  // Polling again while still below threshold must NOT spam alerts
  mockFraction = 0.15
  const quotaInterval = fake.intervals.find(item => item.ms === 5 * 60000)
  ok(Boolean(quotaInterval), 'agy: 5-minute polling interval not scheduled')
  if (quotaInterval) quotaInterval.fn()
  await flush()
  const alertsAfterRepeat = petStates().filter(s => s.state === 'attention' && String(s.line || '').includes('15%'))
  ok(alertsAfterRepeat.length <= 1, 'agy: repeated low quota polls must not spam alerts, got ' + alertsAfterRepeat.length)

  // Middle-click while a background refresh is already in flight must still announce result
  let delayedCb = null
  fake.execFileHandler = (_cmd, _args, _opts, cb) => { delayedCb = cb }
  fake.sent.length = 0
  if (quotaInterval) quotaInterval.fn()
  await flush()
  fake.ipcOn.get('pet:query-agy-quota')({})
  ok(petStates().some(s => s.state === 'bubble' && s.line === '正在查询反重力额度…'), 'agy: concurrent middle-click missing querying bubble')
  if (delayedCb) {
    delayedCb(null, JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0.77 }] }] } } }), '')
  }
  await flush()
  ok(petStates().some(s => s.state === 'bubble' && s.line === 'Gemini 5h 77%'),
    'agy: concurrent middle-click result was dropped: ' + JSON.stringify(petStates()))

  // Manual IPC refresh reflects updated quota
  fake.execFileHandler = (_cmd, _args, _opts, cb) => {
    cb(null, JSON.stringify({
      command: {
        data: {
          plan: 'Google AI Pro',
          groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0.85 }, { window: 'weekly', remaining_fraction: 0.53 }] }],
        },
      },
    }), '')
  }
  await fake.ipcHandle.get('agy:quota-refresh')({}, { cliPath: 'agy', proxyMode: 'direct', requireProxy: true })
  const latest = fake.ipcHandle.get('agy:quota-status')()
  ok(latest && latest.ok && latest.lowestPercent === 53, 'agy: refresh did not update cached quota: ' + JSON.stringify(latest))

  // ------------------------------------------------------------------ 26. independent per-skin sizes
  {
    const { pet, userData: sizeUserData } = boot({ skin: 'gemini', size: 100 })
    const savedSize = saveSettings({
      settings: {
        skin: 'gemini',
        size: 120,
        skinSizes: { gemini: 120, 'gemini-standard': 180 },
      },
    })
    ok(savedSize && savedSize.ok, 'per-skin-size: save failed')
    ok(savedSize.snapshot.settings.size === 120 && savedSize.snapshot.settings.skinSizes.gemini === 120 && savedSize.snapshot.settings.skinSizes['gemini-standard'] === 180,
      'per-skin-size: snapshot skinSizes wrong: ' + JSON.stringify(savedSize.snapshot.settings.skinSizes))
    // Switch to standard via tray -> must automatically use 180% instead of Q's 120%
    trayItem('形象').submenu.find(item => item.label.includes('标准')).click()
    ok(readSettings(sizeUserData).skin === 'gemini-standard' && readSettings(sizeUserData).size === 180,
      'per-skin-size: switching to standard did not restore 180%, got ' + readSettings(sizeUserData).size)
    // Wheel-resize standard to 190% -> must NOT change Q's 120%
    fake.ipcOn.get('pet:resize')({}, 10)
    ok(readSettings(sizeUserData).size === 190 && readSettings(sizeUserData).skinSizes['gemini-standard'] === 190 && readSettings(sizeUserData).skinSizes.gemini === 120,
      'per-skin-size: resizing standard affected Q size: ' + JSON.stringify(readSettings(sizeUserData).skinSizes))
    // Switch back to Q -> restores Q's 120%
    trayItem('形象').submenu.find(item => item.label.includes('Q')).click()
    ok(readSettings(sizeUserData).skin === 'gemini' && readSettings(sizeUserData).size === 120,
      'per-skin-size: switching back to Q did not restore 120%, got ' + readSettings(sizeUserData).size)
    ok(pet.bounds.height === Math.round(128 * 1.2) + 104, 'per-skin-size: Q window height mismatch ' + pet.bounds.height)
  }

  // ------------------------------------------------------------------ 27. local Agent lifecycle bridge settings & simulation
  {
    const { userData: bridgeUserData } = boot({ skin: 'gemini', size: 100 })
    const initialBridge = fake.ipcHandle.get('settings:load')()
    ok(initialBridge.settings.agentBridgeEnabled === false && initialBridge.settings.agentBridgePort === 27182,
      'agent-bridge: defaults wrong: ' + JSON.stringify({ en: initialBridge.settings.agentBridgeEnabled, port: initialBridge.settings.agentBridgePort }))
    ok(initialBridge.settings.agentBridgeWorkBubbles === false && initialBridge.settings.agentBridgeTuckNotify === true && initialBridge.settings.agentBridgeToolPoses === true && initialBridge.settings.agentBridgeAllowClock === false,
      'agent-bridge: preference defaults wrong')
    ok(initialBridge.agentBridge && Array.isArray(initialBridge.agentBridge.agents) && initialBridge.agentBridge.agents.some(a => a.id === 'dsh'),
      'agent-bridge: snapshot missing detected agents list')

    // Save preferences (keeping bridge off so no port binds in unit test) and simulate write + attention
    const savedBridge = saveSettings({
      settings: {
        skin: 'gemini',
        agentBridgeEnabled: false,
        agentBridgePort: 28901,
        agentBridgeWorkBubbles: true,
        agentBridgeTuckNotify: true,
        agentBridgeToolPoses: true,
        agentBridgeAllowClock: true,
      },
    })
    ok(savedBridge && savedBridge.ok && readSettings(bridgeUserData).agentBridgePort === 28901 && readSettings(bridgeUserData).agentBridgeWorkBubbles === true && readSettings(bridgeUserData).agentBridgeAllowClock === true,
      'agent-bridge: settings not persisted')

    fake.sent.length = 0
    fake.ipcHandle.get('agent:simulate')({}, { state: 'write', agent: 'Qoder' })
    const writeMsg = petStates().find(s => s.state === 'agent' && s.pose === 'write')
    ok(Boolean(writeMsg) && writeMsg.showBubble === true && writeMsg.tuckNotify === true && writeMsg.allowClock === true,
      'agent-bridge: simulate write did not forward work bubble & pose: ' + JSON.stringify(writeMsg))

    // Disable tool pose breakdown -> write falls back to think
    saveSettings({ settings: { skin: 'gemini', agentBridgeToolPoses: false, agentBridgeWorkBubbles: false } })
    fake.sent.length = 0
    fake.ipcHandle.get('agent:simulate')({}, { state: 'search', agent: 'Antigravity' })
    const thinkMsg = petStates().find(s => s.state === 'agent')
    ok(thinkMsg && thinkMsg.pose === 'think' && thinkMsg.showBubble === false,
      'agent-bridge: toolPoses=false should collapse search to think quietly: ' + JSON.stringify(thinkMsg))
  }

  // ------------------------------------------------------------------ 28. drag end always notifies renderer (sticky-drag regression)
  {
    const { pet } = boot({ skin: 'gemini', size: 100, x: 500, y: 300 })
    fake.sent.length = 0
    // (a) Normal desktop drag & drop (untucked -> untucked) must emit drag-end
    fake.cursor = { x: 540, y: 340 }
    dragStart({ x: 540, y: 340 })
    fake.cursor = { x: 640, y: 400 }; tick()
    dragEnd()
    ok(lastState() && lastState().state === 'drag-end' && lastState().untucked === false,
      'sticky-drag: normal desktop drop must send drag-end, got ' + JSON.stringify(lastState()))

    // (b) Off-window release fallback (tickDrag > 350ms outside window) must ALSO send drag-end
    fake.sent.length = 0
    fake.cursor = { x: 620, y: 380 }
    dragStart({ x: 620, y: 380 })
    pet.setPosition(1200, 600)              // simulate window separated from cursor
    advance(400)
    tick()
    ok(lastState() && lastState().state === 'drag-end',
      'sticky-drag: off-window timeout endDrag must send drag-end, got ' + JSON.stringify(lastState()))

    // (b2) Still-cursor safety timeout (> 5000ms) must ALSO send drag-end
    fake.sent.length = 0
    fake.cursor = { x: 1240, y: 640 }
    dragStart({ x: 1240, y: 640 })
    advance(5100)
    tick()
    ok(lastState() && lastState().state === 'drag-end',
      'sticky-drag: 5s still timeout endDrag must send drag-end, got ' + JSON.stringify(lastState()))

    // (c) Window blur during a non-moved press must send drag-end (not stay stuck in drag)
    fake.sent.length = 0
    fake.cursor = { x: pet.bounds.x + 60, y: pet.bounds.y + 60 }
    dragStart({ x: pet.bounds.x + 60, y: pet.bounds.y + 60 })
    pet.emit('blur')
    ok(lastState() && lastState().state === 'drag-end',
      'sticky-drag: window blur must send drag-end, got ' + JSON.stringify(lastState()))
  }

  // ------------------------------------------------------------------ 29. screen-saver topmost & Z-order watchdog
  {
    const { pet } = boot({ skin: 'gemini', size: 100 })
    ok(Array.isArray(pet.topmostCalls) && pet.topmostCalls.some(c => c.flag === true && c.level === 'screen-saver' && c.relativeLevel === 1),
      'topmost: window should use screen-saver level=1, got ' + JSON.stringify(pet.topmostCalls))
    const watchdog = fake.intervals.find(i => i.ms === 3000)
    ok(Boolean(watchdog), 'topmost: 3000ms Z-order watchdog interval not scheduled')

    // Recover from Win+D minimization & re-assert moveTop
    pet._minimized = true
    const movesBefore = pet.moveTopCalls || 0
    if (watchdog) watchdog.fn()
    ok(pet._minimized === false && (pet.restoreCalls || 0) >= 1 && (pet.moveTopCalls || 0) > movesBefore,
      'topmost: watchdog did not restore minimized pet or moveTop')

    // Opening right-click context menu via Menu.popup pauses pet.moveTop for the ENTIRE open
    // duration (even well past 8 s!) WITHOUT ever dropping pet out of topmost (so regular apps
    // never bury the pet!), and resumes moveTop only after close.
    const menuObj = fake.trays.length && fake.trays[fake.trays.length - 1].menu
    let popupCb = null
    if (menuObj) {
      menuObj.popup = opts => { popupCb = opts && opts.callback }
    }
    const movesAtMenu = pet.moveTopCalls || 0
    fake.ipcOn.get('pet:context-menu')({})
    ok(!pet.topmostCalls.some(c => c.flag === false),
      'topmost: pet must NEVER call setAlwaysOnTop(false) during right-click menu')
    if (watchdog) watchdog.fn()
    advance(30000)
    if (watchdog) watchdog.fn()
    ok((pet.moveTopCalls || 0) === movesAtMenu,
      'topmost: watchdog must stay paused even after 30 s while right-click menu is still open')
    ok(typeof popupCb === 'function', 'topmost: Menu.popup callback was not registered')
    const timersBeforeClose = fake.timers.length
    if (popupCb) popupCb()
    advance(150)
    for (let i = timersBeforeClose; i < fake.timers.length; i += 1) fake.timers[i].fn()
    ok((pet.moveTopCalls || 0) > movesAtMenu && pet.topmostCalls[pet.topmostCalls.length - 1].flag === true && pet.topmostCalls[pet.topmostCalls.length - 1].level === 'screen-saver',
      'topmost: moveTop/screen-saver did not resume after right-click menu closed')

    // Opening Settings elevates Settings ABOVE the pet (relativeLevel=2) while pet STAYS
    // topmost above regular windows (never drops to setAlwaysOnTop(false)!).
    trayItem('设置…').click()
    const settingsWin = fake.windows.find(w => w !== pet)
    ok(Boolean(settingsWin), 'topmost: settings window was not created')
    ok(!pet.topmostCalls.some(c => c.flag === false),
      'topmost: pet must NEVER drop setAlwaysOnTop(false) when Settings opens')
    const lastSettingsTop = settingsWin && settingsWin.topmostCalls && settingsWin.topmostCalls[settingsWin.topmostCalls.length - 1]
    ok(lastSettingsTop && lastSettingsTop.flag === true && lastSettingsTop.relativeLevel === 2,
      'topmost: focused Settings must elevate above pet (relativeLevel=2), got ' + JSON.stringify(lastSettingsTop))
    // Watchdog tick while Settings is focused (even 30 s later!) must NOT call pet.moveTop
    const movesWhileSettingsFocused = pet.moveTopCalls || 0
    advance(30000)
    if (watchdog) watchdog.fn()
    ok((pet.moveTopCalls || 0) === movesWhileSettingsFocused,
      'topmost: watchdog stole Z-order above focused Settings window')
    // When user switches away from Settings (blur after startup window), ONLY Settings drops
    // to non-topmost so regular apps can cover Settings while pet stays on top of regular apps!
    if (settingsWin) settingsWin.emit('blur')
    const settingsAfterBlur = settingsWin && settingsWin.topmostCalls && settingsWin.topmostCalls[settingsWin.topmostCalls.length - 1]
    ok(settingsAfterBlur && settingsAfterBlur.flag === false,
      'topmost: blurred Settings must release topmost so it behaves like a normal window')
    ok((pet.moveTopCalls || 0) > movesWhileSettingsFocused && !pet.topmostCalls.some(c => c.flag === false),
      'topmost: pet must remain topmost above regular apps when Settings blurs')
    // Re-focusing Settings elevates it back above pet cleanly
    if (settingsWin) settingsWin.emit('focus')
    const settingsRefocused = settingsWin && settingsWin.topmostCalls && settingsWin.topmostCalls[settingsWin.topmostCalls.length - 1]
    ok(settingsRefocused && settingsRefocused.flag === true && settingsRefocused.relativeLevel === 2,
      'topmost: re-focused Settings did not elevate back above pet')
    // Closing Settings leaves pet firmly at screen-saver topmost!
    if (settingsWin) settingsWin.emit('closed')
    const lastAfterClose = pet.topmostCalls[pet.topmostCalls.length - 1]
    ok(lastAfterClose && lastAfterClose.flag === true && lastAfterClose.level === 'screen-saver',
      'topmost: closing Settings did not keep screen-saver topmost, got ' + JSON.stringify(lastAfterClose))
  }

  // ------------------------------------------------------------------ 30. dual-monitor interior seam tuck (OS-level zero-bleed)
  // Tucking against an interior multi-monitor seam (left edge of Monitor 2 at x=1920 OR right
  // edge of Monitor 1 at x=1920) at BOTH 75% and 50% MUST keep the BrowserWindow 100% inside
  // the host monitor (ZERO pixels crossing the seam, immune to mixed-DPI stretching!), while
  // passing exact negative/positive `offsetX` to the renderer.
  {
    const { pet } = boot({ skin: 'gemini', size: 100, tuckVisible: 0.75, x: 2050, y: 300, tucked: null })
    fake.displays = [
      { x: 0, y: 0, width: 1920, height: 1040 },
      { x: 1920, y: 0, width: 1920, height: 1040 },
    ]
    pet.setPosition(2050, 300)
    fake.cursor = { x: 2100, y: 360 }
    dragStart({ x: 2100, y: 360 })
    fake.cursor = { x: 1915, y: 360 }
    tick()
    fake.sent.length = 0
    dragEnd()
    const peek75 = [...fake.sent].reverse().find(m => m.channel === 'pet:state' && m.payload && m.payload.state === 'peek')
    ok(Boolean(peek75 && peek75.payload.facing === 'left'), 'dual-monitor: should tuck on left edge of Monitor 2')
    const bounds75 = pet.getBounds()
    ok(bounds75.x === 1920 && bounds75.x + bounds75.width <= 3840,
      'dual-monitor: left tuck on Monitor 2 must NOT cross onto Monitor 1 (want x=1920), got ' + JSON.stringify(bounds75))
    ok(peek75 && peek75.payload.offsetX === -98,
      'dual-monitor: 75% left tuck must send offsetX=-98, got ' + JSON.stringify(peek75 && peek75.payload))
    // Switch to 50% reveal -> window STILL stays strictly at x=1920 (0px on Monitor 1!), only offsetX deepens to -123
    fake.sent.length = 0
    trayItem('贴边露出').submenu.find(i => i.label === '50%').click()
    const peek50 = [...fake.sent].reverse().find(m => m.channel === 'pet:state' && m.payload && m.payload.state === 'peek')
    ok(pet.getBounds().x === 1920 && peek50 && peek50.payload.offsetX === -123,
      'dual-monitor: 50% left tuck must stay at x=1920 with offsetX=-123, got x=' + pet.getBounds().x + ' payload=' + JSON.stringify(peek50 && peek50.payload))
    // Resizing while tucked deeply at 50% must stay strictly flush at x=1920 on Monitor 2!
    fake.ipcOn.get('pet:resize')({}, 10)
    ok(pet.getBounds().x === 1920, 'dual-monitor: resize moved pet off Monitor 2 seam: x=' + pet.getBounds().x)
    // Also verify RIGHT edge of Monitor 1 (interior seam at x=1920): right edge of window <= 1920!
    fake.ipcOn.get('pet:resize')({}, -10)
    trayItem('取消贴边').click()
    pet.setPosition(1680, 300)
    fake.cursor = { x: 1750, y: 360 }
    dragStart({ x: 1750, y: 360 })
    fake.cursor = { x: 1850, y: 360 }
    tick()
    fake.sent.length = 0
    dragEnd()
    const peekRight = [...fake.sent].reverse().find(m => m.channel === 'pet:state' && m.payload && m.payload.state === 'peek')
    const boundsRight = pet.getBounds()
    ok(Boolean(peekRight && peekRight.payload.facing === 'right') && boundsRight.x + boundsRight.width === 1920 && peekRight.payload.offsetX > 0,
      'dual-monitor: right tuck on Monitor 1 must stay flush at x+w=1920 with positive offsetX, got bounds=' + JSON.stringify(boundsRight) + ' payload=' + JSON.stringify(peekRight && peekRight.payload))
  }

  // ------------------------------------------------------------------ 31. click-to-jump IPC (`agent:focus`) + tucked click preserves tuck during alert
  {
    process.env.PET_TEST_SKIP_FOCUS = '1'
    try {
      const { userData } = boot({ skin: 'white-dragon-standard', size: 100, tucked: 'left', tuckVisible: 0.6, agentBridgeEnabled: false })
      const focusHandler = fake.ipcHandle.get('agent:focus')
      ok(typeof focusHandler === 'function', 'agent:focus IPC handler missing')
      const res = await focusHandler({}, { source: 'antigravity', cwd: 'C:\\projects\\demo-app' })
      ok(res && res.ok && res.targets && res.targets.processes.includes('Antigravity') && res.targets.projectName === 'demo-app',
        'agent:focus returned unexpected result: ' + JSON.stringify(res))

      // Trigger a simulated Agent `done` alert while tucked, then plain-click the tucked pet body:
      // must NOT untuck (`settings.tucked` stays `'left'`) and MUST send `pet:interact` so renderer jumps!
      const simHandler = fake.ipcHandle.get('agent:simulate')
      ok(typeof simHandler === 'function', 'agent:simulate handler missing')
      await simHandler({}, { state: 'done', source: 'antigravity', agent: 'Antigravity' })
      fake.sent.length = 0
      fake.cursor = { x: 20, y: 300 }
      fake.ipcOn.get('pet:drag-start')({}, { x: 20, y: 300 })
      fake.ipcOn.get('pet:drag-end')({}, { clicked: true })
      const stillTucked = readSettings(userData).tucked === 'left'
      const sentInteract = fake.sent.some(m => m.channel === 'pet:interact')
      const sentUntuck = fake.sent.some(m => m.channel === 'pet:state' && m.payload && m.payload.untucked === true)
      ok(stillTucked && sentInteract && !sentUntuck,
        'tucked click during Agent done should jump without untucking: stillTucked=' + stillTucked + ' interact=' + sentInteract + ' untuck=' + sentUntuck)

      // Per-skin line isolation: editing lines on gemini must NOT leak onto white-dragon-standard
      const saveHandler = fake.ipcHandle.get('settings:save')
      const loadHandler = fake.ipcHandle.get('settings:load')
      await saveHandler({}, {
        settings: { skin: 'gemini', size: 100, brightness: 1, saturation: 1, mode: 'idle' },
        lines: { 'agent-done': ['自定义猫猫完成喵'] },
      })
      const snap = await loadHandler({})
      const gemDone = snap.manifests.gemini.lines['agent-done'] || []
      const dragonDone = snap.manifests['white-dragon-standard'].lines['agent-done'] || []
      ok(gemDone[0] === '自定义猫猫完成喵', 'per-skin lines: gemini custom agent-done not saved')
      ok(!dragonDone.includes('自定义猫猫完成喵') && dragonDone.every(s => !s.includes('喵') && !s.includes('前辈')),
        'per-skin lines: gemini edit leaked or forbidden wording found in white-dragon-standard: ' + JSON.stringify(dragonDone))
    } finally {
      delete process.env.PET_TEST_SKIP_FOCUS
    }
  }
}

runAsyncScenarios().then(() => {
  // ------------------------------------------------------------------ report
  console.log = realLog
  console.warn = realWarn
  Date.now = realNow
  global.setTimeout = realSetTimeout

  realLog(JSON.stringify({
    ok: problems.length === 0,
    problems,
  }, null, 2))

  if (problems.length) process.exitCode = 1
}).catch(err => {
  console.log = realLog
  console.warn = realWarn
  realLog(JSON.stringify({ ok: false, problems: ['crash: ' + err.message] }))
  process.exitCode = 1
})
