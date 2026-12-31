'use strict'
// Headless smoke test for the renderer: stubs just enough DOM to run pet.js.
// Usage: node test/render-smoke.js

const path = require('node:path')
const { loadSkin } = require('../lib/skin')

const skin = loadSkin(path.join(__dirname, '..', 'skins', 'gemini'))
const stdSkin = loadSkin(path.join(__dirname, '..', 'skins', 'gemini-standard'))
const layout = {
  window: { width: 260, height: 232 },
  pet: { x: 40, y: 64, width: 100, height: 128 },
}

let drawCalls = 0
const drawn = []
const drawArgs = []
const clipRects = []
let lastRect = null
const context = new Proxy({}, {
  get(target, key) {
    if (key === 'drawImage') return (...args) => { drawCalls += 1; drawn.push(args[0] && args[0]._src); drawArgs.push(args) }
    if (key === 'rect') return (...args) => { lastRect = args }
    if (key === 'clip') return () => { if (lastRect) clipRects.push(lastRect) }
    if (key in target) return target[key]
    return () => {}
  },
  set(target, key, value) { target[key] = value; return true },
})

const canvasListeners = new Map()
const capturedPointers = new Set()
const canvas = {
  style: {},
  width: 0,
  height: 0,
  getContext: () => context,
  addEventListener: (type, handler) => { canvasListeners.set(type, handler) },
  setPointerCapture: id => { capturedPointers.add(id) },
  hasPointerCapture: id => capturedPointers.has(id),
  releasePointerCapture: id => { capturedPointers.delete(id) },
}
// Stable element handles: pet.js keeps a reference to the bubble/badge it was given, so a
// fresh object per getElementById() call would make "did it show a bubble?" unanswerable.
const nodes = new Map()
const element = id => {
  if (!nodes.has(id)) nodes.set(id, { style: {}, hidden: true, textContent: '' })
  return nodes.get(id)
}

const listeners = new Map()
const frames = []
const timers = []
const apiCalls = { dragEnd: 0, dragCancel: 0, queryAgyQuota: 0, focusAgent: [] }
const bubbleListeners = new Map()
const nodeFactory = id => {
  if (!nodes.has(id)) {
    const classes = new Set()
    nodes.set(id, {
      style: {},
      hidden: true,
      textContent: '',
      classList: {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
        contains: c => classes.has(c),
      },
      addEventListener: (type, fn) => { if (id === 'bubble') bubbleListeners.set(type, fn) },
      getBoundingClientRect: () => ({ left: 60, right: 200, top: 8, bottom: 48 }),
    })
  }
  return nodes.get(id)
}

global.window = {
  devicePixelRatio: 1,
  matchMedia: () => ({ matches: false }),
  addEventListener: (type, handler) => { listeners.set(type, handler) },
  petApi: {
    onInit: cb => { window.__onInit = cb },
    onSkin: cb => { window.__onSkin = cb },
    onLayout: cb => { window.__onLayout = cb },
    onState: cb => { window.__onState = cb },
    onLook: cb => { window.__onLook = cb },
    onInteract: cb => { window.__onInteract = cb },
    setIgnoreMouse: () => {},
    dragStart: () => {},
    dragEnd: () => { apiCalls.dragEnd += 1 },
    dragCancel: () => { apiCalls.dragCancel += 1 },
    contextMenu: () => {},
    queryAgyQuota: () => { apiCalls.queryAgyQuota += 1 },
    focusAgent: payload => { apiCalls.focusAgent.push(payload); return Promise.resolve({ ok: true }) },
  },
}
global.document = {
  getElementById: id => (id === 'pet' ? canvas : nodeFactory(id)),
  body: { style: {} },
}

// Bitmaps can be held back so a "still decoding" frame can be replayed. `finishDecode`
// completes them and fires onload, like the real event does.
const decodeGate = new Set()
const imageInstances = []
global.Image = class {
  constructor() {
    this.complete = true
    this.naturalWidth = 500
    this.naturalHeight = 640
    this._fired = false
    imageInstances.push(this)
  }
  set src(value) {
    this._src = value
    if (decodeGate.has(value)) {
      this.complete = false
      this.naturalWidth = 0
    }
  }
  get src() { return this._src }
}
function fire(image) {
  if (image._fired) return
  image._fired = true
  image.complete = true
  image.naturalWidth = 500
  image.naturalHeight = 640
  if (typeof image.onload === 'function') image.onload()
}
function finishDecode(source) {
  decodeGate.delete(source)
  for (const image of imageInstances) {
    if (image._src !== source) continue
    fire(image)
  }
}
// A skin switch loads the new bitmaps asynchronously: the renderer registers each one from
// its onload handler, so the test has to complete them in creation order.
function finishAll() {
  for (const image of imageInstances) if (image._src) fire(image)
}
global.performance = { now: () => Date.now() }
global.requestAnimationFrame = fn => { frames.push(fn); return frames.length }
global.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length }
global.clearTimeout = () => {}
global.Date = Date

require('../renderer/engine.js')
require('../renderer/pet.js')

const steps = []
window.__onInit({ skin, layout, size: 100 })
steps.push('init')
window.__onState({ state: 'working' })
steps.push('working')
window.__onState({ state: 'done' })
steps.push('done')
window.__onInteract()
steps.push('interact')

const pointerdown = listeners.get('pointerdown')
const pointerup = listeners.get('pointerup')
const pointermove = listeners.get('pointermove')
if (pointermove) pointermove({ clientX: 90, clientY: 120, screenX: 0, screenY: 0 })
if (pointerdown) pointerdown({ button: 0, clientX: 90, clientY: 120, screenX: 0, screenY: 0 })
if (pointerup) pointerup({})
steps.push('pointer')

function runFrames(count) {
  for (let i = 0; i < count; i += 1) {
    const tick = frames.shift()
    if (!tick) return
    tick()
  }
}

// Tray 「工作中」 checkbox: the main process sends { state:'mode', working } and the
// renderer must switch between the idle and the working rotation instead of dropping it.
// (Runs before the tuck tests: a pending tuck cross-fade would redraw the tuck pair
// for a few hundred ms and mask whatever the new state paints.)
window.__onState({ state: 'idle' })
runFrames(2)
drawn.length = 0
window.__onState({ state: 'mode', working: true })
runFrames(3)
const modeWorking = drawn.some(src => src && src.endsWith('think.webp'))
drawn.length = 0
window.__onState({ state: 'mode', working: false })
runFrames(3)
const modeIdle = drawn.some(src => src && src.endsWith('idle.webp'))
const modeOk = modeWorking && modeIdle
steps.push('mode')

// 演示状态 → 告别: 'bye' was missing from the onState whitelist, so the menu entry did
// nothing at all (and the farewell on quit never played either).
window.__onState({ state: 'idle' })
runFrames(1)
drawn.length = 0
window.__onState({ state: 'bye' })
runFrames(2)
const byeOk = drawn.some(src => src && src.endsWith('bye.webp'))
steps.push('bye')
window.__onState({ state: 'idle' })
runFrames(1)

// Every tuck drawing the skin ships must resolve to its own image on both edges.
const peekChecks = []
for (const [facing, variant, expected] of [
  ['left', 'peek-out', 'peek-out.webp'],
  ['left', 'peek-in', 'peek-in.webp'],
  ['right', 'peek-out', 'peek-out-right.webp'],
  ['right', 'peek-in', 'peek-in-right.webp'],
  ['left', 'no-such-pose', 'peek-out.webp'],
]) {
  window.__onState({ state: 'idle' })
  runFrames(2)
  drawn.length = 0
  window.__onState({ state: 'peek', facing, variant })
  runFrames(3)
  peekChecks.push({ facing, variant, expected, ok: drawn.some(src => src && src.endsWith(expected)) })
}
steps.push('peek')

// Crossing the switch ratio while tucked must cross-fade the two drawings,
// i.e. one frame draws both of them.
window.__onState({ state: 'idle' })
runFrames(2)
window.__onState({ state: 'peek', facing: 'left', variant: 'peek-out' })
runFrames(3)
drawn.length = 0
window.__onState({ state: 'peek', facing: 'left', variant: 'peek-in' })
runFrames(1)
const morphFrame = drawn.slice()
const morphOk = ['peek-out.webp', 'peek-in.webp'].every(name => morphFrame.some(src => src && src.endsWith(name)))
steps.push('morph')
runFrames(4)

const peekOk = peekChecks.every(check => check.ok)

// ---------------------------------------------------------------- tuck stays a tuck
// While tucked, EVERY other state used to replace the drawing: the window kept its position
// but a full-body sprite was drawn into the narrow tucked window ("位置不动、立绘切换").
// The new rules: the tuck drawing is the only thing on screen while tucked; mode changes are
// remembered; with 贴边高优先级 on, even the bubbles/badges are suppressed.
window.__onState({ state: 'idle', untucked: true })
runFrames(2)
window.__onInit({ skin, layout, size: 100, tuckOptions: { lock: true, clock: false, clockMinutes: 15 } })
runFrames(2)
window.__onState({ state: 'peek', facing: 'left', variant: 'peek-out' })
runFrames(3)
const tuckChecks = []
for (const [label, payload] of [
  ['working', { state: 'working' }],
  ['relax-mode', { state: 'mode', mode: 'relax' }],
  ['sleep', { state: 'sleep' }],
  ['greet', { state: 'greet' }],
  ['attention', { state: 'attention' }],
  ['done', { state: 'done' }],
]) {
  drawn.length = 0
  window.__onState(payload)
  runFrames(3)
  const stillTuck = drawn.every(src => !src || src.endsWith('peek-out.webp'))
  tuckChecks.push({ label, stillTuck, drew: drawn.slice(0, 3) })
}
const tuckStableOk = tuckChecks.every(check => check.stillTuck)
steps.push('tuck-stable')

// with the lock on, an event must not even put a bubble on screen
window.__onState({ state: 'idle', untucked: true })
runFrames(1)
window.__onInit({ skin, layout, size: 100, tuckOptions: { lock: true, clock: false, clockMinutes: 15 } })
window.__onState({ state: 'peek', facing: 'left', variant: 'peek-out' })
runFrames(2)
const bubbleNode = document.getElementById('bubble')
bubbleNode.hidden = true
bubbleNode.textContent = ''
window.__onState({ state: 'done' })
runFrames(2)
const lockQuietOk = bubbleNode.hidden === true && !bubbleNode.textContent
steps.push('tuck-lock')

// with the lock OFF the bubble still tells the user, but the tuck drawing stays
window.__onState({ state: 'idle', untucked: true })
runFrames(1)
window.__onInit({ skin, layout, size: 100, tuckOptions: { lock: false, clock: false, clockMinutes: 15 } })
window.__onState({ state: 'peek', facing: 'left', variant: 'peek-out' })
runFrames(2)
bubbleNode.hidden = true
bubbleNode.textContent = ''
drawn.length = 0
window.__onState({ state: 'done' })
runFrames(2)
const unlockedTellsOk = bubbleNode.hidden === false && Boolean(bubbleNode.textContent)
const stillTuckedOk = drawn.every(src => !src || src.endsWith('peek-out.webp'))
steps.push('tuck-unlocked')

// leaving the edge has to work even though 'idle' alone is swallowed while tucked
drawn.length = 0
window.__onState({ state: 'idle', untucked: true })
runFrames(4)
const leftEdgeOk = drawn.some(src => src && src.endsWith('idle.webp'))
steps.push('untuck')

// ---------------------------------------------------------------- 贴边报时
// While tucked, the pet can announce the clock on a rhythm the user chooses. The timer is
// re-armed after every announcement, and its delay must be the configured frequency.
window.__onState({ state: 'idle', untucked: true })
runFrames(2)
window.__onInit({ skin, layout, size: 100, tuckOptions: { lock: true, clock: true, clockMinutes: 5 } })
runFrames(2)
bubbleNode.hidden = true
bubbleNode.textContent = ''
timers.length = 0
window.__onState({ state: 'peek', facing: 'left', variant: 'peek-out' })
runFrames(2)
const clockTimer = timers.find(timer => timer.ms === 5 * 60000)
const clockScheduledOk = Boolean(clockTimer)
if (clockTimer) clockTimer.fn()
runFrames(2)
const clockText = bubbleNode.textContent || ''
const clockBubbleOk = bubbleNode.hidden === false && /\d{2}:\d{2}/.test(clockText)
// after announcing, the next one is armed again
const rearmed = timers.filter(timer => timer.ms === 5 * 60000).length >= 2
// and the frequency is honoured: changing it re-arms with the new delay
window.__onInit({ skin, layout, size: 100, tuckOptions: { lock: true, clock: true, clockMinutes: 1 } })
timers.length = 0
window.__onState({ state: 'peek', facing: 'left', variant: 'peek-out' })
runFrames(2)
const oneMinuteOk = timers.some(timer => timer.ms === 60000)
// turning the switch off stops it
window.__onInit({ skin, layout, size: 100, tuckOptions: { lock: true, clock: false, clockMinutes: 1 } })
timers.length = 0
window.__onState({ state: 'peek', facing: 'left', variant: 'peek-out' })
runFrames(2)
const clockOffOk = !timers.some(timer => timer.ms === 60000)
const tuckClockOk = clockScheduledOk && clockBubbleOk && rearmed && oneMinuteOk && clockOffOk
steps.push('tuck-clock')

// ---------------------------------------------------------------- 贴边高优先级 survives a settings save
// Saving the settings page while tucked re-sends the skin with announce:false. That used to
// clear tuckedFacing, and the mode message sent right after the save then painted a
// full-body working sprite into the narrow tucked window ("贴边时有时会触发工作状态").
window.__onState({ state: 'idle', untucked: true })
runFrames(2)
window.__onInit({ skin, layout, size: 100, tuckOptions: { lock: true, clock: false, clockMinutes: 15 } })
runFrames(2)
window.__onState({ state: 'peek', facing: 'left', variant: 'peek-out' })
runFrames(3)
drawn.length = 0
window.__onSkin({ skin, layout, size: 100, announce: false, tuckOptions: { lock: true, clock: false, clockMinutes: 15 } })
runFrames(2)
const saveTuckDrew = drawn.some(src => src && src.endsWith('peek-out.webp'))
const saveTuckSavedOk = drawn.every(src => !src || src.endsWith('peek-out.webp'))
// the mode message that follows every settings save must NOT paint a full-body sprite
window.__onState({ state: 'mode', mode: 'working' })
runFrames(3)
const saveTuckOk = saveTuckSavedOk && drawn.every(src => !src || src.endsWith('peek-out.webp'))
// the mode was remembered, so leaving the edge still resumes 工作中
drawn.length = 0
window.__onState({ state: 'idle', untucked: true })
runFrames(4)
const saveUntuckOk = drawn.some(src => src && src.endsWith('think.webp'))
const tuckSaveOk = saveTuckOk && saveTuckDrew && saveUntuckOk
steps.push('tuck-save')

// A skin switch must not start a second draw loop: onInit used to schedule one and onSkin
// another, so every switch added a permanent extra redraw of the whole canvas.
window.__onSkin({ skin, layout, size: 100, announce: false })
const loopsAfterSkin = frames.length
const singleLoopOk = loopsAfterSkin === 1
steps.push('skin')

// A frame whose bitmap is still decoding must be retried next frame instead of being
// remembered as "already on screen": that left the pet invisible until the animation or
// the motion changed.
window.__onState({ state: 'idle' })
runFrames(2)
decodeGate.add('../skins/gemini/idle.webp')
window.__onInit({ skin, layout, size: 100 })
window.__onState({ state: 'idle' })
window.__onLook({ brightness: 1, saturation: 1 })
drawn.length = 0
runFrames(2)
const whileDecoding = drawn.length
finishDecode('../skins/gemini/idle.webp')
runFrames(2)
const paintedAfterDecode = drawn.some(src => src && src.endsWith('idle.webp'))
const decodeRetryOk = whileDecoding === 0 && paintedAfterDecode
steps.push('decode')

// Losing the pointer (window blurred) must cancel the drag: the renderer used to keep
// `dragging` set forever, after which the pet stopped responding to the mouse.
const blurHandler = listeners.get('blur')
const pointerDown = listeners.get('pointerdown')
window.__onState({ state: 'idle' })
runFrames(1)
apiCalls.dragEnd = 0
apiCalls.dragCancel = 0
if (pointerDown) pointerDown({ button: 0, clientX: 90, clientY: 120, screenX: 0, screenY: 0 })
if (blurHandler) blurHandler({})
const blurCancelOk = apiCalls.dragCancel === 1 && apiCalls.dragEnd === 0
steps.push('blur')
runFrames(2)

// Sprite sheets (skin.json "frames": <count>): every frame must draw its own atlas cell.
// `paint` used animation.frames[0] for all of them, and the redraw key only carried crop.x,
// so the second row of a sheet always looked like the first row.
let sheetClock = 0
global.performance = { now: () => sheetClock }
const sheetSkin = {
  id: 'sheet-test',
  name: 'sheet test',
  frame: { width: 100, height: 128 },
  badge: null,
  tuck: null,
  schedule: null,
  lineWindows: null,
  lineAnimations: null,
  lines: {},
  states: { idle: ['idle'], working: [] },
  animations: {
    idle: {
      name: 'idle',
      playback: 'loop',
      repeat: null,
      motion: null,
      facing: 'left',
      frames: [
        { file: 'atlas.webp', crop: { x: 0, y: 0, width: 100, height: 128 }, ms: 500 },
        { file: 'atlas.webp', crop: { x: 100, y: 0, width: 100, height: 128 }, ms: 500 },
        { file: 'atlas.webp', crop: { x: 0, y: 128, width: 100, height: 128 }, ms: 500 },
      ],
    },
  },
}
window.__onSkin({ skin: sheetSkin, layout, size: 100, announce: false })
finishDecode('../skins/sheet-test/atlas.webp')
window.__onState({ state: 'idle' })
const sheetCells = []
for (const at of [0, 600, 1100]) {
  sheetClock = at
  drawArgs.length = 0
  runFrames(1)
  const call = drawArgs[0]
  sheetCells.push(call ? [call[1], call[2]] : null)
}
const sheetOk = JSON.stringify(sheetCells) === JSON.stringify([[0, 0], [100, 0], [0, 128]])
steps.push('sheet')

// 放松 mode: the third rotation pool. `stretch` and friends live only in states.relax now,
// so seeing one of them painted proves the mode was accepted and the relax pool drove the
// rotation (the idle pool would only ever paint idle / idle-two / idle-three here).
window.__onSkin({ skin, layout, size: 100, announce: false })
finishAll()
const RELAX_ONLY = ['stretch.webp', 'yawn.webp', 'pat.webp', 'float.webp', 'hum.webp', 'proud.webp', 'sleep.webp', 'drawing.webp']
const relaxBase = sheetClock
sheetClock = relaxBase + 10
window.__onState({ state: 'mode', mode: 'relax' })
sheetClock = relaxBase + 60010          // jump past relaxGap
drawn.length = 0
runFrames(3)
const relaxOk = drawn.some(src => src && RELAX_ONLY.some(name => src.endsWith(name)))
steps.push('relax')

// No stretching: with a pet rect whose aspect ratio does not match the bitmap (exactly the
// skin-switch situation), the sprite has to be fitted and bottom-centred instead of squashed.
window.__onLayout({ layout: { window: { width: 340, height: 232 }, pet: { x: 20, y: 64, width: 300, height: 128 } }, size: 100 })
window.__onState({ state: 'idle' })
drawArgs.length = 0
runFrames(1)
const aspectCall = drawArgs[0]
// 500x640 bitmap in a 300x128 rect -> contain: 100x128 at x=100, y=0
const aspectOk = Boolean(aspectCall) && aspectCall[5] === 100 && aspectCall[7] === 100 && aspectCall[8] === 128
steps.push('aspect')

// ---------------------------------------------------------------- 轮换节奏 (pace)
// The user's interval sliders travel with the skin payload as millisecond windows. Prove the
// renderer really rotates on them: with a 60 s idle gap nothing may rotate at +30 s (the old
// 18-45 s default would have), and the drawing must change after +60 s. The dwell timer is
// captured through the stubbed setTimeout, so the hold window is checkable too.
const paceSkin = {
  id: 'pace-test',
  name: 'pace test',
  frame: { width: 100, height: 128 },
  badge: null,
  tuck: null,
  schedule: null,
  lineWindows: null,
  lineAnimations: null,
  lines: {},
  states: { idle: ['spin'], working: [], relax: [] },
  animations: {
    idle: { name: 'idle', playback: 'loop', repeat: null, motion: null, facing: 'left', frames: [{ file: 'rest.webp', crop: null, ms: 1000 }] },
    spin: { name: 'spin', playback: 'loop', repeat: null, motion: null, facing: 'left', frames: [{ file: 'spin.webp', crop: null, ms: 800 }] },
  },
}
const paceBase = sheetClock + 600000
sheetClock = paceBase
window.__onSkin({
  skin: paceSkin,
  layout,
  size: 100,
  announce: false,
  pace: { idleGap: [60000, 60000], workGap: [5000, 5000], relaxGap: [9000, 9000], idleHold: [5000, 5000] },
})
finishAll()
timers.length = 0
window.__onState({ state: 'idle' })
runFrames(1)
// +30 s: still inside the chosen 60 s gap, so the resting drawing is what stays on screen
sheetClock = paceBase + 30000
drawn.length = 0
runFrames(2)
const paceEarlySpin = drawn.some(src => src && src.endsWith('spin.webp'))
// +61 s: the rotation has to happen
sheetClock = paceBase + 61000
drawn.length = 0
runFrames(2)
const paceSpinOk = drawn.some(src => src && src.endsWith('spin.webp'))
// the drawing stays for the configured 5 s before the pet goes back to the resting pose
const paceHoldOk = timers.some(timer => timer.ms === 5000)
const paceOk = !paceEarlySpin && paceSpinOk && paceHoldOk
steps.push('pace')

// ---------------------------------------------------------------- drag & untuck preserve activeMode
// Dragging the pet (or dragging it out of an edge) while in working mode must not force it
// back to idle, and a blur-cancel while dragging must not leave it stuck in drag.webp.
window.__onSkin({ skin, layout, size: 100, announce: false, tuckOptions: { lock: true, clock: false, clockMinutes: 15 } })
finishAll()
window.__onState({ state: 'idle', untucked: true })
window.__onState({ state: 'mode', mode: 'working' })
runFrames(2)
// 1) Normal drag in working mode -> returns to working (think.webp), not idle.webp
const pMove = listeners.get('pointermove')
const pDown = listeners.get('pointerdown')
const pUp = listeners.get('pointerup')
const pBlur = listeners.get('blur')
drawn.length = 0
pMove({ clientX: 90, clientY: 120, screenX: 10, screenY: 10 })
pDown({ button: 0, clientX: 90, clientY: 120, screenX: 10, screenY: 10 })
pMove({ clientX: 120, clientY: 140, screenX: 40, screenY: 30 })
pUp({})
runFrames(2)
const dragStayWorkingOk = drawn.some(src => src && src.endsWith('think.webp')) && !drawn.some(src => src && src.endsWith('idle.webp'))

// 2) Blur-cancel without moving recovers from drag.webp instead of freezing in drag pose
drawn.length = 0
pDown({ button: 0, clientX: 90, clientY: 120, screenX: 10, screenY: 10 })
pBlur({})
runFrames(2)
const blurRecoverOk = drawn.some(src => src && src.endsWith('think.webp'))

// 3) Dragging out of the edge while in working mode:
//    - mid-drag {state:'drag', untucked:true} immediately switches from half-body peek to drag.webp
//    - releasing restores working (think.webp), never overwriting activeMode to 'idle'
window.__onState({ state: 'peek', facing: 'right', variant: 'peek-out' })
runFrames(2)
pDown({ button: 0, clientX: 90, clientY: 120, screenX: 10, screenY: 10 })
drawn.length = 0
window.__onState({ state: 'drag', untucked: true })
runFrames(2)
const dragOutMidPoseOk = drawn.some(src => src && src.endsWith('drag.webp'))
pMove({ clientX: 130, clientY: 150, screenX: 50, screenY: 40 })
pUp({})
drawn.length = 0
window.__onState({ state: 'idle', untucked: true })
runFrames(3)
const dragOutModeOk = drawn.some(src => src && src.endsWith('think.webp'))
const dragModeOk = dragStayWorkingOk && blurRecoverOk && dragOutMidPoseOk && dragOutModeOk
steps.push('drag-mode')

// ---------------------------------------------------------------- greet timer, startup mode & locked tucked boot
timers.length = 0
bubbleNode.hidden = true
bubbleNode.textContent = ''
window.__onInit({ skin, layout, size: 100, tuckOptions: { lock: true, clock: false, clockMinutes: 15 } })
const bootGreetTimer = timers.find(timer => timer.ms >= 3200 && timer.ms <= 14000)
// Startup mode restore must NOT immediately kill the opening greeting
drawn.length = 0
window.__onState({ state: 'mode', mode: 'working', startup: true })
runFrames(2)
const startupGreetKeptOk = !drawn.some(src => src && src.endsWith('think.webp'))
// Entering locked peek right after boot must clear the greeting bubble
window.__onState({ state: 'peek', facing: 'right', variant: 'peek-out' })
const tuckedBootQuietOk = bubbleNode.hidden === true
// Leaving the edge into working, then firing the old greet timer must NOT force idle
window.__onState({ state: 'mode', mode: 'working' })
window.__onState({ state: 'idle', untucked: true })
runFrames(2)
drawn.length = 0
if (bootGreetTimer) bootGreetTimer.fn()
runFrames(2)
const greetTimerSafeOk = !drawn.some(src => src && src.endsWith('idle.webp'))
const greetTimerOk = Boolean(bootGreetTimer) && startupGreetKeptOk && tuckedBootQuietOk && greetTimerSafeOk
steps.push('greet-timer')

// ---------------------------------------------------------------- middle-click quota + compact bubble clamped on-screen while tucked
apiCalls.queryAgyQuota = 0
window.__onInit({ skin, layout, size: 100, tuckOptions: { lock: true, clock: false, clockMinutes: 15 } })
window.__onState({ state: 'peek', facing: 'right', variant: 'peek-out', visibleSpan: [0, 122] })
runFrames(2)
let midPrevented = false
pDown({ button: 1, clientX: 90, clientY: 120, screenX: 10, screenY: 10, preventDefault: () => { midPrevented = true } })
drawn.length = 0
window.__onState({ state: 'bubble', line: '正在查询反重力额度…', ms: 30000, force: true })
const queryingShownOk = bubbleNode.hidden === false && bubbleNode.textContent === '正在查询反重力额度…'
const clampedOnScreenOk = parseInt(bubbleNode.style.maxWidth, 10) <= 114 && parseInt(bubbleNode.style.left, 10) <= 120
window.__onState({ state: 'bubble', line: 'Gemini 5h 62% · 周 51%', ms: 6500, force: true })
runFrames(2)
const compactShownOk = bubbleNode.hidden === false && bubbleNode.textContent === 'Gemini 5h 62% · 周 51%'
const bubbleKeptTuckOk = drawn.every(src => !src || src.endsWith('peek-out-right.webp'))
const middleClickQuotaOk = apiCalls.queryAgyQuota === 1 && midPrevented && queryingShownOk && clampedOnScreenOk && compactShownOk && bubbleKeptTuckOk
steps.push('middle-click-quota')

// ---------------------------------------------------------------- greeting hold duration & all-mode periodic greeting
// 1) Short 1.6 s greet clip in idle rotation must NOT be cut back to idle.webp before its doubled hold timer ends.
const greetHoldSkin = {
  id: 'greet-hold-test',
  name: 'greet hold test',
  frame: { width: 100, height: 128 },
  badge: null,
  tuck: null,
  schedule: { 'greet-any': [[0, 0], [24, 0]] },
  lineWindows: null,
  lineAnimations: null,
  lines: { 'greet-any': ['现在 {time} 喵'] },
  states: { idle: ['greet-any'], working: ['think'], relax: [] },
  animations: {
    idle: { name: 'idle', playback: 'loop', repeat: null, motion: null, facing: 'left', frames: [{ file: 'rest.webp', crop: null, ms: 1000 }] },
    think: { name: 'think', playback: 'loop', repeat: null, motion: null, facing: 'left', frames: [{ file: 'think.webp', crop: null, ms: 1000 }] },
    'greet-any': { name: 'greet-any', playback: 'loop', repeat: 2, motion: null, facing: 'left', frames: [{ file: 'greet-any.webp', crop: null, ms: 800 }] },
  },
}
const holdBase = sheetClock + 900000
sheetClock = holdBase
window.__onState({ state: 'idle', untucked: true })
window.__onSkin({
  skin: greetHoldSkin,
  layout,
  size: 100,
  announce: false,
  pace: { idleGap: [1000, 1000], workGap: [5000, 5000], relaxGap: [9000, 9000], idleHold: [5000, 5000], greetIntervalMs: 0, greetInAllModes: true },
})
finishAll()
timers.length = 0
window.__onState({ state: 'idle' })
sheetClock = holdBase + 1500
runFrames(2) // triggers rotate('idle') -> plays greet-any (length 1600ms, hold doubled to 10000ms)
// Advance +2500ms past greet-any start (> 1600ms animationLength, still well inside 10000ms hold)
sheetClock = holdBase + 4000
drawn.length = 0
runFrames(2)
const greetNotCutEarlyOk = drawn.every(src => !src || src.endsWith('greet-any.webp')) && timers.some(t => t.ms === 10000)

// 2) Periodic time-of-day greeting fires in working mode when greetInAllModes=true
const workGreetBase = sheetClock + 10000
sheetClock = workGreetBase
window.__onSkin({
  skin: greetHoldSkin,
  layout,
  size: 100,
  announce: false,
  pace: { idleGap: [60000, 60000], workGap: [60000, 60000], relaxGap: [60000, 60000], idleHold: [4000, 4000], greetIntervalMs: 5 * 60000, greetInAllModes: true },
})
finishAll()
window.__onState({ state: 'mode', mode: 'working' })
runFrames(1)
bubbleNode.hidden = true
bubbleNode.textContent = ''
drawn.length = 0
sheetClock = workGreetBase + 7 * 60000
runFrames(2)
const workModeGreetOk = drawn.some(src => src && src.endsWith('greet-any.webp')) && bubbleNode.hidden === false && /\d{2}:\d{2}/.test(bubbleNode.textContent)
const greetHoldAndAllModesOk = greetNotCutEarlyOk && workModeGreetOk
steps.push('greet-hold-and-modes')

// ---------------------------------------------------------------- skin switch race & same-filename greeting refresh
// 1) Switching Q -> standard when standard's same-named greet-*.webp finishes decoding AFTER
//    the first draw() must repaint with standard's bitmap (not stay stuck on Q's greet).
// 2) Rapidly toggling standard -> Q while standard is still decoding must ignore late
//    standard onload callbacks so they never overwrite or delete Q's bitmaps.
window.__onInit({ skin, layout, size: 100 })
finishAll()
runFrames(2)
// Gate ALL standard greet files so standard's greeting decodes asynchronously after draw #1
const stdGreetFiles = ['greet.webp', 'greet-noon.webp', 'greet-evening.webp', 'greet-night.webp']
for (const f of stdGreetFiles) decodeGate.add('../skins/gemini-standard/' + f)
window.__onSkin({ skin: stdSkin, layout, size: 100, announce: true })
runFrames(2) // Frame 1 draws fallback Q bitmap while standard is decoding, without locking lastFrameKey
drawn.length = 0
for (const f of stdGreetFiles) finishDecode('../skins/gemini-standard/' + f)
runFrames(2) // Must immediately repaint with gemini-standard's own greeting bitmap!
const switchRepaintNewGreetOk = drawn.some(src => src && src.includes('/gemini-standard/'))

// Rapid switch back to Q before standard finishes all other images -> Q uses hot cache (0ms)
// and late standard onload callbacks cannot pollute Q!
decodeGate.add('../skins/gemini-standard/idle.webp')
window.__onSkin({ skin: stdSkin, layout, size: 100, announce: true })
// Immediately switch back to Q (hot cache hit!)
drawn.length = 0
window.__onSkin({ skin, layout, size: 100, announce: true })
runFrames(2)
const rapidBackImmediateOk = drawn.some(src => src && src.includes('/gemini/')) && !drawn.some(src => src && src.includes('/gemini-standard/'))
// Now fire late standard onload callbacks from the aborted switch
finishAll()
drawn.length = 0
window.__onState({ state: 'idle' })
runFrames(2)
const lateOnloadIgnoredOk = drawn.some(src => src && src.includes('/gemini/idle.webp')) && !drawn.some(src => src && src.includes('/gemini-standard/'))
const skinSwitchRaceOk = switchRepaintNewGreetOk && rapidBackImmediateOk && lateOnloadIgnoredOk
steps.push('skin-switch-race')

// ---------------------------------------------------------------- Agent live state & tuck preservation
// 1) Working poses (think / read / write / search / run) switch immediately without spamming bubbles when showBubble=false,
//    and show a bubble when showBubble=true.
// 2) attention displays attention.webp + '?' badge + bubble; done / failed hold full holdMs without being cut off early.
// 3) While tucked, Agent events NEVER draw full-body sprites (tuck drawing stays intact), show bubble+badge when tuckNotify=true,
//    and untucking while an Agent session is active transitions straight into that active Agent pose.
window.__onInit({ skin, layout, size: 100 })
finishAll()
runFrames(2)
window.__onState({ state: 'mode', mode: 'idle' })
runFrames(1)
bubbleNode.hidden = true
bubbleNode.textContent = ''
const badgeNode = element('badge')
badgeNode.hidden = true
drawn.length = 0
window.__onState({ state: 'agent', phase: 'working', pose: 'read', agent: 'Qoder', line: '[Qoder] 正在读文件…', showBubble: false, tuckNotify: true })
runFrames(2)
const agentReadQuietOk = drawn.some(src => src && src.endsWith('/read.webp')) && bubbleNode.hidden === true
drawn.length = 0
window.__onState({ state: 'agent', phase: 'working', pose: 'write', agent: 'Qoder', line: '[Qoder] 正在改代码…', showBubble: true, tuckNotify: true })
runFrames(2)
const agentWriteBubbleOk = drawn.some(src => src && src.endsWith('/write.webp')) && bubbleNode.hidden === false && bubbleNode.textContent.includes('Qoder') && bubbleNode.textContent.trim().length > 8
drawn.length = 0
window.__onState({ state: 'agent', phase: 'attention', pose: 'attention', agent: 'Qoder', line: '[Qoder] 这里需要你确认一下喵～', showBubble: true, tuckNotify: true })
runFrames(2)
const agentAttentionOk = drawn.some(src => src && src.endsWith('/attention.webp')) && badgeNode.hidden === false && badgeNode.textContent === '?'
// Transitioning from attention -> working must clear BOTH '?' badge AND stale confirmation bubble!
drawn.length = 0
window.__onState({ state: 'agent', phase: 'working', pose: 'run', agent: 'Qoder', line: '[Qoder] 正在运行命令…', showBubble: false, tuckNotify: true })
runFrames(2)
const agentAttentionClearedOk = drawn.some(src => src && src.endsWith('/run.webp')) && badgeNode.hidden === true && bubbleNode.hidden === true
// Automatic foreground mode switch & idle sleep MUST NOT clobber active Agent pose!
drawn.length = 0
window.__onState({ state: 'mode', mode: 'working', auto: true })
window.__onState({ state: 'sleep' })
runFrames(2)
const agentNoClobberByAutoOrSleepOk = drawn.every(src => !src || src.endsWith('/run.webp'))
// Active quota bubble MUST NOT be overwritten by a low-priority agent working bubble!
window.__onState({ state: 'bubble', line: 'Gemini 5h 90% · 周 47%', ms: 6500, force: true, owner: 'quota' })
window.__onState({ state: 'agent', phase: 'working', pose: 'search', agent: 'Qoder', line: '[Qoder] 正在搜索资料…', showBubble: true, tuckNotify: true })
runFrames(2)
const agentRespectsQuotaBubbleOk = bubbleNode.hidden === false && bubbleNode.textContent === 'Gemini 5h 90% · 周 47%'
// Opt-in agentAllowClock: during ordinary working, desktop time greeting pops bubble WITHOUT breaking working pose!
const clockWorkBase = sheetClock + 10000
sheetClock = clockWorkBase
window.__onSkin({
  skin,
  layout,
  size: 100,
  announce: false,
  pace: { idleGap: [60000, 60000], workGap: [60000, 60000], relaxGap: [60000, 60000], idleHold: [4000, 4000], greetIntervalMs: 5 * 60000, greetInAllModes: true, agentAllowClock: true },
})
window.__onState({ state: 'agent', phase: 'working', pose: 'write', agent: 'Antigravity', line: '', showBubble: false, tuckNotify: true, allowClock: true })
bubbleNode.hidden = true
bubbleNode.textContent = ''
sheetClock = clockWorkBase + 8 * 60000
drawn.length = 0
runFrames(2)
const agentWorkClockOk = bubbleNode.hidden === false && /\d{2}:\d{2}/.test(bubbleNode.textContent) && drawn.every(src => !src || src.endsWith('/write.webp'))
// Reset activeMode back to idle so idle-clear test checks return to idle
window.__onState({ state: 'mode', mode: 'idle', sync: true })
// done holds cleanly past its 1.0s animationLength (not cut off early!)
const doneBase = sheetClock + 5000
sheetClock = doneBase
timers.length = 0
drawn.length = 0
window.__onState({ state: 'agent', phase: 'done', pose: 'done', agent: 'Antigravity', line: '[Antigravity] 做完啦！', holdMs: 4500, showBubble: true, tuckNotify: true })
runFrames(1)
sheetClock = doneBase + 2000 // > 1000ms animationLength, still inside 4500ms hold
drawn.length = 0
runFrames(2)
const agentDoneHoldOk = drawn.every(src => !src || src.endsWith('/done.webp')) && timers.some(t => t.ms === 4500)
// While tucked: Agent events keep tuck drawing intact + show bubble/badge, tuckClock stays quiet during active Agent, and untuck resumes active Agent pose!
window.__onSkin({ skin, layout, size: 100, announce: false, tuckOptions: { lock: true, clock: true, clockMinutes: 1 } })
timers.length = 0
window.__onState({ state: 'peek', facing: 'right', variant: 'peek-out', visibleSpan: [0, 120] })
runFrames(2)
drawn.length = 0
bubbleNode.hidden = true
badgeNode.hidden = true
window.__onState({ state: 'agent', phase: 'attention', pose: 'attention', agent: 'DeepSeek Harness', line: '[DeepSeek Harness] 等待确认喵～', showBubble: true, tuckNotify: true })
runFrames(2)
// Fire tuckClock timer while Agent attention is active -> must NOT overwrite the confirmation bubble (even with agentAllowClock=true)!
const tuckClockT = timers.find(t => t.ms === 60000)
if (tuckClockT) tuckClockT.fn()
const agentTuckClockQuietOk = bubbleNode.textContent.includes('DeepSeek Harness') && !/\d{2}:\d{2}/.test(bubbleNode.textContent)
// But during ordinary tucked working with agentAllowClock=true, tuckClock IS allowed!
window.__onState({ state: 'agent', phase: 'working', pose: 'read', agent: 'DeepSeek Harness', line: '', showBubble: false, tuckNotify: true, allowClock: true })
const tuckClockT2 = timers.filter(t => t.ms === 60000).pop()
if (tuckClockT2) tuckClockT2.fn()
const agentTuckWorkingClockAllowedOk = bubbleNode.hidden === false && /\d{2}:\d{2}/.test(bubbleNode.textContent)
// Restore attention for the untuck-resume assertion right below
window.__onState({ state: 'agent', phase: 'attention', pose: 'attention', agent: 'DeepSeek Harness', line: '[DeepSeek Harness] 等待确认喵～', showBubble: true, tuckNotify: true })
const agentTuckNotifyOk = drawn.every(src => !src || src.endsWith('peek-out-right.webp')) && bubbleNode.hidden === false && badgeNode.hidden === false && badgeNode.textContent === '?' && agentTuckClockQuietOk && agentTuckWorkingClockAllowedOk
// Untuck while attention is still active -> immediately shows attention.webp
drawn.length = 0
window.__onState({ state: 'idle', untucked: true })
runFrames(2)
const agentUntuckResumeOk = drawn.some(src => src && src.endsWith('/attention.webp'))
// Idle clears Agent state back to normal idle (and shows optional schedule bubble without special pose)
drawn.length = 0
window.__onState({ state: 'agent', phase: 'idle', line: '[Antigravity] 定好闹钟啦，5 分钟后继续喵～', tuckNotify: true })
runFrames(2)
const agentIdleClearOk = drawn.some(src => src && src.endsWith('/idle.webp')) && bubbleNode.hidden === false && bubbleNode.textContent.includes('5 分钟后继续')
const agentLiveOk = agentReadQuietOk && agentWriteBubbleOk && agentAttentionOk && agentAttentionClearedOk && agentNoClobberByAutoOrSleepOk && agentRespectsQuotaBubbleOk && agentWorkClockOk && agentDoneHoldOk && agentTuckNotifyOk && agentUntuckResumeOk && agentIdleClearOk
steps.push('agent-live')

// ---------------------------------------------------------------- sticky-drag defense (5 layers)
// (1) pointerdown captures pointer & pointermove with buttons===0 releases immediately
// (2) lostpointercapture cancels drag cleanly
// (3) main-process drag-end IPC clears drag even if pointerup never arrived
// (4) late {state:'drag', untucked:true} after release cannot re-enter stuck drag
window.__onState({ state: 'idle', untucked: true })
window.__onState({ state: 'mode', mode: 'idle', manual: true })
runFrames(2)
const sdMove = listeners.get('pointermove')
const sdDown = listeners.get('pointerdown')
const sdLostCap = canvasListeners.get('lostpointercapture')
apiCalls.dragEnd = 0
apiCalls.dragCancel = 0
capturedPointers.clear()
sdDown({ button: 0, pointerId: 7, clientX: 90, clientY: 120, screenX: 100, screenY: 100 })
const capturedOnDownOk = capturedPointers.has(7)
drawn.length = 0
sdMove({ buttons: 0, clientX: 95, clientY: 125, screenX: 105, screenY: 105 })
runFrames(2)
const buttonsZeroReleaseOk = !capturedPointers.has(7) && apiCalls.dragEnd === 1 && drawn.some(src => src && src.endsWith('/idle.webp'))

apiCalls.dragCancel = 0
sdDown({ button: 0, pointerId: 8, clientX: 90, clientY: 120, screenX: 100, screenY: 100 })
drawn.length = 0
if (sdLostCap) sdLostCap({})
runFrames(2)
const lostCaptureReleaseOk = !capturedPointers.has(8) && apiCalls.dragCancel === 1 && drawn.some(src => src && src.endsWith('/idle.webp'))

sdDown({ button: 0, pointerId: 9, clientX: 90, clientY: 120, screenX: 100, screenY: 100 })
runFrames(1)
drawn.length = 0
window.__onState({ state: 'drag-end', untucked: false })
runFrames(2)
const mainDragEndOk = !capturedPointers.has(9) && drawn.some(src => src && src.endsWith('/idle.webp'))

drawn.length = 0
window.__onState({ state: 'drag', untucked: true })
runFrames(2)
const lateUntuckDragIgnoredOk = !drawn.some(src => src && src.endsWith('/drag.webp'))

// (5) Dragging and releasing while an Agent session is active (working OR attention) must
//     NEVER deadlock in `drag` pose (regression: applyAgentState used to check `state === 'drag'`
//     instead of `dragging`, silently aborting exitDragVisual & untuck!).
const sdUp = listeners.get('pointerup')
window.__onState({ state: 'agent', phase: 'working', pose: 'write', agent: 'Antigravity', showBubble: false })
runFrames(2)
sdDown({ button: 0, pointerId: 10, clientX: 90, clientY: 120, screenX: 100, screenY: 100 })
runFrames(1)
drawn.length = 0
sdUp({ button: 0, pointerId: 10, clientX: 140, clientY: 140, screenX: 150, screenY: 120 })
runFrames(2)
const dragReleaseAgentWorkingOk = drawn.some(src => src && src.endsWith('/write.webp')) && !drawn.some(src => src && src.endsWith('/drag.webp'))

// Same deadlock check when untucking from edge while Agent is waiting for attention
window.__onState({ state: 'peek', facing: 'right', variant: 'peek-out' })
window.__onState({ state: 'agent', phase: 'attention', pose: 'attention', agent: 'Qoder', line: '[Qoder] 需要确认' })
runFrames(2)
sdDown({ button: 0, pointerId: 11, clientX: 90, clientY: 120, screenX: 100, screenY: 100 })
window.__onState({ state: 'drag', untucked: true })
runFrames(1)
drawn.length = 0
sdUp({ button: 0, pointerId: 11, clientX: 140, clientY: 140, screenX: 150, screenY: 120 })
window.__onState({ state: 'idle', untucked: true })
runFrames(2)
const dragUntuckAgentAttentionOk = drawn.some(src => src && src.endsWith('/attention.webp')) && !drawn.some(src => src && src.endsWith('/drag.webp'))
window.__onState({ state: 'agent', phase: 'idle' })

const stickyDragOk = capturedOnDownOk && buttonsZeroReleaseOk && lostCaptureReleaseOk && mainDragEndOk && lateUntuckDragIgnoredOk && dragReleaseAgentWorkingOk && dragUntuckAgentAttentionOk
steps.push('sticky-drag')

// Multi-monitor tuck clipping & OS-level flush offsetX: canvas must clip strictly to
// visibleSpan, shift pet hit-testing with offsetX so empty transparent space stays click-through,
// and never start drags outside visible bounds.
clipRects.length = 0
window.__onState({ state: 'peek', facing: 'left', variant: 'peek-out', offsetX: -98, visibleSpan: [0, 220] })
runFrames(2)
const tuckClipCanvasOk = clipRects.some(r => r[0] === 0 && r[2] === 220)
const prevDragEndBeforeHidden = apiCalls.dragEnd
// With pet.x=40, pet.width=100, offsetX=-98 -> visible pet right edge is 40-98+100 = 42, so x=120 must be click-through!
sdDown({ button: 0, pointerId: 20, clientX: 120, clientY: 120, screenX: 120, screenY: 120 })
const tuckHiddenNoClickOk = !capturedPointers.has(20) && apiCalls.dragEnd === prevDragEndBeforeHidden
window.__onState({ state: 'idle', untucked: true })
runFrames(1)
const multiMonitorTuckClipOk = tuckClipCanvasOk && tuckHiddenNoClickOk
steps.push('multi-monitor-clip')

// Scheme A click-to-jump: clicking either the pet body (onInteract) OR the bubble while
// attention / done / failed is active jumps straight to the originating Agent window.
apiCalls.focusAgent.length = 0
window.__onState({ state: 'agent', phase: 'done', pose: 'done', source: 'antigravity', agent: 'Antigravity', cwd: 'E:\\demo-proj', line: '[Antigravity] 做完啦', holdMs: 4500 })
runFrames(2)
const bubbleEl = nodes.get('bubble')
const doneBubbleClickableOk = Boolean(bubbleEl && bubbleEl.classList.contains('clickable') && bubbleEl.textContent.includes('Antigravity'))
window.__onInteract()
const petBodyJumpDoneOk = apiCalls.focusAgent.length === 1 && apiCalls.focusAgent[0].source === 'antigravity' && apiCalls.focusAgent[0].cwd === 'E:\\demo-proj'

// Clicking the bubble itself during attention jumps without waiting for drag/interact
apiCalls.focusAgent.length = 0
window.__onState({ state: 'agent', phase: 'attention', pose: 'attention', source: 'qoder', agent: 'Qoder', cwd: 'E:\\q-proj', line: '[Qoder] 需要确认' })
runFrames(2)
const bDown = bubbleListeners.get('pointerdown')
let stopped = false
if (bDown) bDown({ button: 0, stopPropagation: () => { stopped = true }, preventDefault: () => {} })
const bubbleClickJumpOk = stopped && apiCalls.focusAgent.length === 1 && apiCalls.focusAgent[0].source === 'qoder' && apiCalls.focusAgent[0].cwd === 'E:\\q-proj'

// After idle clears the alert, normal pet click plays react again (no focusAgent call)
apiCalls.focusAgent.length = 0
window.__onState({ state: 'agent', phase: 'idle' })
drawn.length = 0
window.__onInteract()
runFrames(2)
const normalInteractRestoredOk = apiCalls.focusAgent.length === 0 && drawn.some(src => src && src.endsWith('/react.webp'))
const agentClickJumpOk = doneBubbleClickableOk && petBodyJumpDoneOk && bubbleClickJumpOk && normalInteractRestoredOk
steps.push('agent-click-jump')

// Skin-driven steady pose + slow-rotating right-side emblem overlay (white-dragon-standard `think`).
const dragonStd = loadSkin(path.join(__dirname, '..', 'skins', 'white-dragon-standard'))
const thinkAnim = dragonStd.animations.think
const thinkOverlaySpecOk = Boolean(
  thinkAnim && thinkAnim.motion === null
  && thinkAnim.overlay && thinkAnim.overlay.type === 'knot6'
  && thinkAnim.overlay.x > dragonStd.frame.width / 2
  && thinkAnim.overlay.periodMs >= 8000,
)
window.__onSkin({ skin: dragonStd, skinUrl: 'file:///white-dragon-standard/', layout, rotation: { idle: [8, 12], working: [8, 12], relax: [8, 12], hold: 4, greetMinutes: 60 } })
window.__onState({ state: 'mode', mode: 'working', animation: 'think' })
const beforeOverlayDraws = drawCalls
runFrames(2)
const firstOverlayDraws = drawCalls - beforeOverlayDraws
// Advancing fake time by 400 ms must advance the rotating knot overlay step and trigger a fresh repaint
// even though the body itself has motion=null (no swaying).
const origNow = performance.now.bind(performance)
let fakeOffset = 0
performance.now = () => origNow() + fakeOffset
fakeOffset = 400
const beforeSpinDraws = drawCalls
runFrames(2)
const afterSpinDraws = drawCalls - beforeSpinDraws
performance.now = origNow
const thinkOverlayOk = thinkOverlaySpecOk && firstOverlayDraws > 0 && afterSpinDraws > 0
steps.push('think-overlay')

// Per-character Agent联动 lines on white-dragon-standard: must use Astra/群星 voice (zero 喵 / 前辈).
window.__onState({
  state: 'agent',
  phase: 'done',
  pose: 'done',
  source: 'antigravity',
  agent: 'Antigravity',
  line: '[Antigravity] 做完啦，快来看看喵！✦',
  customLine: false,
  holdMs: 4500,
})
const dragonAgentDoneText = String(bubbleNode.textContent || '')
window.__onState({
  state: 'agent',
  phase: 'idle',
  pose: 'idle',
  source: 'antigravity',
  agent: 'Antigravity',
  line: '[Antigravity] 定好闹钟啦，3 分钟后继续喵～',
  scheduleSpan: '3 分钟',
  isScheduleWait: true,
  customLine: false,
})
const dragonAgentTimerText = String(bubbleNode.textContent || '')
const dragonAgentLinesOk = Boolean(
  dragonAgentDoneText.includes('Antigravity')
  && !dragonAgentDoneText.includes('喵')
  && !dragonAgentDoneText.includes('前辈')
  && dragonAgentTimerText.includes('3 分钟')
  && !dragonAgentTimerText.includes('喵')
  && !dragonAgentTimerText.includes('前辈'),
)
steps.push('dragon-agent-lines')

console.log(JSON.stringify({
  ok: drawCalls > 0 && peekOk && morphOk && modeOk && byeOk && tuckStableOk && lockQuietOk && unlockedTellsOk && stillTuckedOk && leftEdgeOk && tuckClockOk && tuckSaveOk && singleLoopOk && decodeRetryOk && blurCancelOk && sheetOk && relaxOk && aspectOk && paceOk && dragModeOk && greetTimerOk && middleClickQuotaOk && greetHoldAndAllModesOk && skinSwitchRaceOk && agentLiveOk && stickyDragOk && multiMonitorTuckClipOk && agentClickJumpOk && thinkOverlayOk && dragonAgentLinesOk,
  drawCalls,
  steps,
  listeners: [...listeners.keys()],
  skin: skin.id,
  animations: Object.keys(skin.animations).length,
  peekOk,
  morphOk,
  modeOk,
  byeOk,
  tuckStableOk,
  lockQuietOk,
  unlockedTellsOk,
  stillTuckedOk,
  leftEdgeOk,
  tuckClockOk,
  tuckSaveOk,
  saveTuckDrew,
  saveUntuckOk,
  clockText,
  tuckChecks: tuckChecks.filter(c => !c.stillTuck),
  modeWorking,
  modeIdle,
  singleLoopOk,
  loopsAfterSkin,
  decodeRetryOk,
  whileDecoding,
  paintedAfterDecode,
  blurCancelOk,
  sheetOk,
  sheetCells,
  relaxOk,
  relaxDrawn: drawn.slice(-6),
  aspectOk,
  aspectCall: aspectCall || null,
  paceOk,
  paceEarlySpin,
  paceSpinOk,
  paceHoldOk,
  dragModeOk,
  dragStayWorkingOk,
  blurRecoverOk,
  dragOutModeOk,
  greetTimerOk,
  tuckedBootQuietOk,
  greetTimerSafeOk,
  middleClickQuotaOk,
  greetHoldAndAllModesOk,
  greetNotCutEarlyOk,
  workModeGreetOk,
  skinSwitchRaceOk,
  switchRepaintNewGreetOk,
  rapidBackImmediateOk,
  lateOnloadIgnoredOk,
  agentLiveOk,
  agentReadQuietOk,
  agentWriteBubbleOk,
  agentAttentionOk,
  agentAttentionClearedOk,
  agentNoClobberByAutoOrSleepOk,
  agentRespectsQuotaBubbleOk,
  agentWorkClockOk,
  agentDoneHoldOk,
  agentTuckNotifyOk,
  agentUntuckResumeOk,
  agentIdleClearOk,
  stickyDragOk,
  capturedOnDownOk,
  buttonsZeroReleaseOk,
  lostCaptureReleaseOk,
  mainDragEndOk,
  lateUntuckDragIgnoredOk,
  dragReleaseAgentWorkingOk,
  dragUntuckAgentAttentionOk,
  multiMonitorTuckClipOk,
  tuckClipCanvasOk,
  tuckHiddenNoClickOk,
  agentClickJumpOk,
  doneBubbleClickableOk,
  petBodyJumpDoneOk,
  bubbleClickJumpOk,
  normalInteractRestoredOk,
  thinkOverlayOk,
  thinkOverlaySpecOk,
  dragonAgentLinesOk,
  dragonAgentDoneText,
  dragonAgentTimerText,
  apiCalls,
  morphFrame,
  peekChecks: peekChecks.filter(check => !check.ok),
}, null, 2))

if (!peekOk || !morphOk || !modeOk || !byeOk || !tuckStableOk || !lockQuietOk || !unlockedTellsOk || !stillTuckedOk || !leftEdgeOk || !tuckClockOk || !tuckSaveOk || !singleLoopOk || !decodeRetryOk || !blurCancelOk || !sheetOk || !relaxOk || !aspectOk || !paceOk || !dragModeOk || !greetTimerOk || !middleClickQuotaOk || !greetHoldAndAllModesOk || !skinSwitchRaceOk || !agentLiveOk || !stickyDragOk || !multiMonitorTuckClipOk || !agentClickJumpOk || !thinkOverlayOk || !dragonAgentLinesOk) process.exitCode = 1
