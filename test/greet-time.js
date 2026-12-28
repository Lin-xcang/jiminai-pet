'use strict'
// Regression test for the time-of-day greetings: at a given local clock the pet must
// pick that window's drawing AND say the time in its bubble.
// Usage: node test/greet-time.js

const path = require('node:path')
const { loadSkin } = require('../lib/skin')

const SKINS = ['gemini', 'gemini-standard']
const CASES = [
  { at: [8, 15], expect: 'greet-morning' },
  { at: [12, 40], expect: 'greet-noon' },
  { at: [19, 5], expect: 'greet-evening' },
  { at: [23, 41], expect: 'greet-night' },
  { at: [2, 30], expect: 'greet-night' },
]
const POSES = ['greet-morning', 'greet-noon', 'greet-evening', 'greet-night']

function boot(skinDir, now) {
  const fixed = new Date(2026, 10, 29, now[0], now[1], 0).getTime()
  class FakeDate extends Date {
    constructor(...args) { if (args.length === 0) super(fixed); else super(...args) }
    static now() { return fixed }
  }
  global.Date = FakeDate
  global.performance = { now: () => 7 }
  const frames = []
  global.requestAnimationFrame = fn => { frames.push(fn); return frames.length }
  global.setTimeout = () => 1
  global.clearTimeout = () => {}

  const drawn = []
  const context = new Proxy({}, {
    get: (target, key) => (key === 'drawImage'
      ? image => drawn.push(image && image._src)
      : (key in target ? target[key] : () => {})),
    set: (target, key, value) => { target[key] = value; return true },
  })
  const nodes = new Map()
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { style: {}, hidden: true, textContent: '' })
    return nodes.get(id)
  }
  global.document = {
    getElementById: id => (id === 'pet' ? { style: {}, width: 0, height: 0, getContext: () => context } : node(id)),
    body: { style: {} },
  }
  global.Image = class {
    constructor() { this.complete = true; this.naturalWidth = 500; this.naturalHeight = 640 }
    set src(v) { this._src = v }
    get src() { return this._src }
  }
  global.window = {
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    petApi: {
      onInit: cb => { global.__init = cb },
      onLayout: () => {}, onState: cb => { global.__state = cb },
      onLook: () => {}, onInteract: () => {},
      setIgnoreMouse: () => {}, dragStart: () => {}, dragEnd: () => {}, contextMenu: () => {},
    },
  }
  for (const key of Object.keys(require.cache)) {
    if (key.includes('renderer')) delete require.cache[key]
  }
  require('../renderer/engine.js')
  require('../renderer/pet.js')
  const skin = loadSkin(skinDir)
  global.__init({ skin, layout: { window: { width: 260, height: 232 }, pet: { x: 40, y: 64, width: 100, height: 128 } }, size: 100 })
  // one draw pass is enough: the greeting starts at elapsed 0
  const tick = frames.shift()
  if (tick) tick()
  return { drawn, bubble: node('bubble'), skin }
}

const problems = []
const report = []
for (const id of SKINS) {
  const dir = path.join(__dirname, '..', 'skins', id)
  for (const testCase of CASES) {
    const { drawn, bubble, skin } = boot(dir, testCase.at)
    const stamp = String(testCase.at[0]).padStart(2, '0') + ':' + String(testCase.at[1]).padStart(2, '0')
    // a greeting's animation name and its image file differ (e.g. greet-morning -> greet.webp),
    // so compare files resolved through the manifest
    const expectedFile = skin.animations[testCase.expect].frames[0].file
    const greetingFiles = Object.fromEntries(POSES.map(p => [skin.animations[p].frames[0].file, p]))
    const image = drawn.find(src => src && greetingFiles[src.split('/').pop()])
    const pose = image ? greetingFiles[image.split('/').pop()] : null
    const text = bubble.textContent || ''
    report.push({ skin: id, at: stamp, pose, file: image && image.split('/').pop(), text, shown: bubble.hidden === false })
    if (pose !== testCase.expect) problems.push(`${id} ${stamp}: drew ${pose}, expected ${testCase.expect}`)
    if (image && image.split('/').pop() !== expectedFile) problems.push(`${id} ${stamp}: drew ${image.split('/').pop()}, manifest says ${expectedFile}`)
    if (!text.includes(stamp)) problems.push(`${id} ${stamp}: bubble "${text}" does not contain the clock time`)
    if (bubble.hidden !== false) problems.push(`${id} ${stamp}: bubble was not shown`)
  }
}

// Per-time line windows (skin.json "lines.<greet>.windows"): the bubble must match the
// clock, and food may only be mentioned in the meal windows — breakfast 06:30-09:00,
// lunch 11:30-13:30, dinner 17:00-19:30. Both skins ship the same zh-CN pools.
const LINE_CASES = [
  { at: [5, 40], any: ['眯', '我在呢'] },
  { at: [7, 15], any: ['早饭', '吃东西'], meal: true },
  { at: [10, 0], any: ['早上好', '加油'] },
  { at: [12, 10], any: ['午饭', '吃个午饭'], meal: true },
  { at: [13, 0], any: ['午饭', '吃个午饭'], meal: true },
  { at: [14, 0], any: ['午休', '眯一会儿'] },
  { at: [15, 30], any: ['下午好', '打起精神'] },
  { at: [18, 0], any: ['晚饭', '吃点好的'], meal: true },
  { at: [20, 30], any: ['晚上好', '过得怎么样'] },
  { at: [23, 0], any: ['深夜', '别熬夜'] },
  { at: [2, 30], any: ['凌晨', '陪着你'] },
  { at: [4, 30], any: ['凌晨', '陪着你'] },
]

for (const id of SKINS) {
  const dir = path.join(__dirname, '..', 'skins', id)
  const manifest = loadSkin(dir)
  for (const pose of POSES) {
    const windows = manifest.lineWindows && manifest.lineWindows[pose]
    if (!Array.isArray(windows) || !windows.length) problems.push(`${id}: ${pose} has no line windows`)
  }
  for (const testCase of LINE_CASES) {
    const stamp = String(testCase.at[0]).padStart(2, '0') + ':' + String(testCase.at[1]).padStart(2, '0')
    const { bubble } = boot(dir, testCase.at)
    const text = bubble.textContent || ''
    const matched = testCase.any.some(token => text.includes(token))
    const mentionsFood = text.includes('吃')
    report.push({ skin: id, at: stamp, line: text, matched, mentionsFood })
    if (!text.includes(stamp)) problems.push(`${id} ${stamp}: line "${text}" does not contain the clock time`)
    if (!matched) problems.push(`${id} ${stamp}: line "${text}" matches none of ${JSON.stringify(testCase.any)}`)
    if (mentionsFood && !testCase.meal) problems.push(`${id} ${stamp}: food mentioned outside a meal window: "${text}"`)
    if (testCase.meal && !mentionsFood) problems.push(`${id} ${stamp}: meal window did not talk about food: "${text}"`)
  }
}

console.log(JSON.stringify({ ok: problems.length === 0, problems, report }, null, 2))
if (problems.length) process.exitCode = 1
