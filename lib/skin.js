'use strict'
// Minimal skin loader for the desktop pet.
// A skin is a directory with skin.json plus the image files it references.
// The format is documented in docs/SKIN-FORMAT.md.

const fs = require('node:fs')
const path = require('node:path')

const LIMITS = { frames: 64, animations: 64, imageBytes: 8 * 1024 * 1024 }

function fail(message) {
  throw new Error('Invalid skin: ' + message)
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(label + ' must be a short non-empty string')
  return value.trim()
}

function integer(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(label + ' must be an integer in ' + min + '..' + max)
  return value
}

function file(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(png|webp|svg)$/i.test(value)) {
    fail(label + ' must be a file name inside the skin folder (png, webp or svg)')
  }
  return value
}

const PLAYBACK = new Set(['loop', 'once', 'pingpong', 'blink'])
const FACING = new Set(['left', 'right'])
const MOTIONS = new Set(['float', 'hop', 'dangle', 'breathe', 'sway', 'shake'])
const OVERLAY_TYPES = new Set(['knot6'])

function finiteIn(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(label + ' must be a number in ' + min + '..' + max)
  }
  return value
}

function normalizeOverlay(raw, frame, label) {
  if (raw === undefined || raw === null) return null
  if (!isObject(raw)) fail(label + ' must be an object')
  const type = OVERLAY_TYPES.has(raw.type)
    ? raw.type
    : fail(label + '.type must be one of ' + [...OVERLAY_TYPES].join(', '))
  const x = finiteIn(raw.x, 0, frame.width, label + '.x')
  const y = finiteIn(raw.y, 0, frame.height, label + '.y')
  const size = finiteIn(raw.size === undefined ? 80 : raw.size, 12, Math.min(frame.width, frame.height), label + '.size')
  const periodMs = integer(raw.periodMs === undefined ? 12000 : raw.periodMs, 1000, 60000, label + '.periodMs')
  return { type, x, y, size, periodMs }
}

// Tuck poses a skin may ship: 'peek' (leaning out), 'peek-head' (hand by the
// cheek) and 'peek-side' (three-quarter turn, half hidden behind the edge).
// Each pose is a pair: "<name>" faces the left edge, "<name>-right" the right one.
const PEEK_VARIANTS = ['peek', 'peek-head', 'peek-side']

function peekVariants(skin, side) {
  if (!skin || !skin.animations) return ['peek']
  const suffix = side === 'right' ? '-right' : ''
  const pool = PEEK_VARIANTS.filter(name => Boolean(skin.animations[name + suffix]))
  return pool.length ? pool : ['peek']
}

/** Optional two-level tuck: one drawing for a wide reveal, one for a deep tuck. */
function normalizeTuck(raw, animations) {
  if (raw === undefined) return null
  if (!isObject(raw)) fail('tuck must be an object')
  const big = text(raw.big, 'tuck.big', 32)
  const small = text(raw.small, 'tuck.small', 32)
  if (!animations[big]) fail('tuck.big references unknown animation "' + big + '"')
  if (!animations[small]) fail('tuck.small references unknown animation "' + small + '"')
  const switchAt = raw.switch === undefined ? 0.6 : Number(raw.switch)
  if (!Number.isFinite(switchAt) || switchAt <= 0.3 || switchAt >= 0.95) fail('tuck.switch must be between 0.3 and 0.95')
  // The reveal may not go wider than the drawings allow: past `max` the wide drawing's
  // own cut edge would peek out from behind the screen border.
  const maxAt = raw.max === undefined ? 0.75 : Number(raw.max)
  if (!Number.isFinite(maxAt) || maxAt <= 0.3 || maxAt > 0.95) fail('tuck.max must be between 0.3 and 0.95')
  if (switchAt > maxAt) fail('tuck.switch must not exceed tuck.max')
  // Canvas width the tuck art was drawn for. When a frame is later widened so that wide
  // poses fit at full scale, the reveal has to be measured against the old width or the
  // same ratio would uncover more of the character than designed.
  const reference = raw.reference === undefined ? null : Number(raw.reference)
  if (reference !== null && (!Number.isFinite(reference) || reference < 100 || reference > 4096)) {
    fail('tuck.reference must be a canvas width between 100 and 4096')
  }
  return { big, small, switch: switchAt, max: maxAt, reference }
}

/** Which tuck drawing to show at this reveal ratio, or null when the skin
 *  has no two-level tuck configured. */
function tuckVariant(skin, side, ratio) {
  if (!skin || !skin.tuck) return null
  const suffix = side === 'right' ? '-right' : ''
  const value = Number(ratio)
  const want = (Number.isFinite(value) ? value : 0.75) <= skin.tuck.switch ? skin.tuck.small : skin.tuck.big
  if (skin.animations[want + suffix]) return want
  return null
}

function normalizeAnimation(raw, name, frame, skinDir) {
  const label = 'animations.' + name
  if (!isObject(raw)) fail(label + ' must be an object')
  const frames = []
  const fps = raw.fps
  const frameMs = raw.frameMs
  const durationOf = index => {
    if (Array.isArray(frameMs)) return integer(frameMs[index] ?? frameMs[frameMs.length - 1] ?? 1000, 60, 60000, label + '.frameMs')
    if (frameMs !== undefined) return integer(frameMs, 60, 60000, label + '.frameMs')
    if (fps !== undefined) return Math.round(1000 / integer(fps, 1, 30, label + '.fps'))
    return 1000
  }
  if (raw.sheet !== undefined) {
    const count = integer(raw.frames, 1, LIMITS.frames, label + '.frames')
    const columns = raw.columns === undefined ? count : integer(raw.columns, 1, LIMITS.frames, label + '.columns')
    const row = raw.row === undefined ? 0 : integer(raw.row, 0, LIMITS.frames, label + '.row')
    const file_ = file(raw.sheet, label + '.sheet')
    for (let i = 0; i < count; i += 1) {
      frames.push({
        file: file_,
        crop: {
          x: (i % columns) * frame.width,
          y: (row + Math.floor(i / columns)) * frame.height,
          width: frame.width,
          height: frame.height,
        },
        ms: durationOf(i),
      })
    }
  } else if (Array.isArray(raw.frames)) {
    if (raw.frames.length < 1 || raw.frames.length > LIMITS.frames) fail(label + '.frames must list 1..' + LIMITS.frames + ' images')
    raw.frames.forEach((item, i) => {
      const f = isObject(item) ? item : { image: item }
      const file_ = file(f.image, label + '.frames[' + i + ']')
      frames.push({ file: file_, crop: null, ms: f.frameMs === undefined ? durationOf(i) : integer(f.frameMs, 60, 60000, label + '.frames[' + i + '].frameMs') })
    })
  } else if (raw.image !== undefined) {
    frames.push({ file: file(raw.image, label + '.image'), crop: null, ms: durationOf(0) })
  } else {
    fail(label + ' needs "image", "sheet" or "frames"')
  }
  for (const frameInfo of frames) {
    const full = path.join(skinDir, frameInfo.file)
    if (fs.existsSync(full) && fs.statSync(full).size > LIMITS.imageBytes) fail(label + ': ' + frameInfo.file + ' is larger than 8 MB')
  }
  return {
    name,
    frames,
    playback: raw.playback === undefined ? 'loop' : (PLAYBACK.has(raw.playback) ? raw.playback : fail(label + '.playback')),
    repeat: raw.repeat === undefined ? null : integer(raw.repeat, 1, 20, label + '.repeat'),
    motion: raw.motion === undefined ? null : (MOTIONS.has(raw.motion) ? raw.motion : fail(label + '.motion')),
    facing: raw.facing === undefined ? 'left' : (FACING.has(raw.facing) ? raw.facing : fail(label + '.facing')),
    overlay: normalizeOverlay(raw.overlay, frame, label + '.overlay'),
  }
}

function normalizeLines(raw) {
  const lines = {}
  if (raw === undefined) return lines
  if (!isObject(raw)) fail('lines must be an object')
  for (const [key, value] of Object.entries(raw)) {
    const list = isObject(value) ? (value['zh-CN'] || value.zh || value.en) : value
    if (!Array.isArray(list) || list.length === 0 || list.length > 8) fail('lines.' + key + ' must list 1..8 strings')
    lines[key] = list.map((line, i) => text(line, 'lines.' + key + '[' + i + ']', 120))
  }
  return lines
}

// Optional per-greeting time windows: one set of lines per clock window, so the pet says
// something different at breakfast, lunch and dinner ("只在饭点说吃的东西"):
//
//   "lines": { "greet-noon": {
//     "windows": [
//       { "from": "11:30", "to": "13:30", "zh-CN": ["午饭 {time} 啦…"] },
//       { "from": "13:30", "to": "17:00", "zh-CN": ["下午 {time}…"] }
//     ],
//     "zh-CN": ["现在 {time}…"]            // fallback when no window matches
//   } }
//
// Windows are half-open [from, to); "from" later than "to" wraps past midnight.
// `lines` keeps the flat fallback list, the windows ride alongside it.
function clockMinutes(value, label) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim())
  if (!m) fail(label + ' must be a "HH:MM" clock time')
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (hour > 23 || minute > 59) fail(label + ' must be a valid "HH:MM" clock time')
  return hour * 60 + minute
}

function normalizeLineWindows(raw) {
  const windows = {}
  if (raw === undefined) return windows
  if (!isObject(raw)) fail('lines must be an object')
  for (const [key, value] of Object.entries(raw)) {
    if (!isObject(value) || value.windows === undefined) continue
    const label = 'lines.' + key + '.windows'
    if (!Array.isArray(value.windows) || value.windows.length < 1 || value.windows.length > 8) {
      fail(label + ' must list 1..8 windows')
    }
    windows[key] = value.windows.map((entry, i) => {
      const at = label + '[' + i + ']'
      if (!isObject(entry)) fail(at + ' must be an object')
      const from = clockMinutes(entry.from, at + '.from')
      const to = clockMinutes(entry.to, at + '.to')
      if (from === to) fail(at + ' must span some time')
      const list = entry['zh-CN'] || entry.zh || entry.en
      if (!Array.isArray(list) || list.length === 0 || list.length > 8) fail(at + ' must list 1..8 strings')
      return { from, to, list: list.map((line, j) => text(line, at + '[' + j + ']', 120)) }
    })
  }
  return windows
}

function normalizeStates(raw) {
  if (raw === undefined) return { idle: ['idle'], working: [], relax: [] }
  if (!isObject(raw)) fail('states must be an object')
  const list = (value, label) => {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > 16) fail(label + ' must be a list of animation names')
    return value.map((name, i) => text(name, label + '[' + i + ']', 32))
  }
  return {
    idle: list(raw.idle, 'states.idle'),
    working: list(raw.working, 'states.working'),
    relax: list(raw.relax, 'states.relax'),
  }
}

// Optional time-of-day gating: { "greet-morning": [[5,0],[11,30]], ... } — a window
// whose end is before its start wraps past midnight. Entries listed here are only
// eligible in the idle rotation inside their window (see poolNow in the renderer).
function normalizeSchedule(raw, animations) {
  if (raw === undefined) return null
  if (!isObject(raw)) fail('schedule must be an object')
  const out = {}
  const clock = (value, label) => {
    if (!Array.isArray(value) || value.length !== 2) fail(label + ' must be [hour, minute]')
    const hour = integer(value[0], 0, 23, label + '[0]')
    const minute = integer(value[1], 0, 59, label + '[1]')
    return [hour, minute]
  }
  for (const [name, window] of Object.entries(raw)) {
    if (!animations[name]) fail('schedule references unknown animation "' + name + '"')
    if (!Array.isArray(window) || window.length !== 2) fail('schedule.' + name + ' must be two clock pairs')
    out[name] = [clock(window[0], 'schedule.' + name + '[0]'), clock(window[1], 'schedule.' + name + '[1]')]
  }
  return Object.keys(out).length ? out : null
}

function loadSkin(skinDir) {
  const manifestPath = path.join(skinDir, 'skin.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (!isObject(manifest)) fail('skin.json must contain an object')
  if (manifest.schemaVersion !== 1) fail('schemaVersion must be 1')
  const id = text(manifest.id, 'id', 64)
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) fail('id must be lowercase letters, digits and dashes')
  const frame = manifest.frame
  if (!isObject(frame)) fail('frame must be an object')
  const frameInfo = {
    width: integer(frame.width, 16, 4096, 'frame.width'),
    height: integer(frame.height, 16, 4096, 'frame.height'),
  }
  const displayScale = manifest.displayScale === undefined ? 1 : Number(manifest.displayScale)
  if (!Number.isFinite(displayScale) || displayScale < 0.5 || displayScale > 2.0) {
    fail('displayScale must be a number in 0.5..2.0')
  }
  const rawAnimations = manifest.animations
  if (!isObject(rawAnimations) || Object.keys(rawAnimations).length === 0) fail('animations must be a non-empty object')
  if (Object.keys(rawAnimations).length > LIMITS.animations) fail('too many animations')
  const animations = {}
  for (const [name, raw] of Object.entries(rawAnimations)) animations[name] = normalizeAnimation(raw, name, frameInfo, skinDir)
  const states = normalizeStates(manifest.states)
  for (const name of states.idle.concat(states.working, states.relax)) {
    if (!animations[name]) fail('states references unknown animation "' + name + '"')
  }
  if (!animations.idle) fail('a skin needs an "idle" animation')
  const tuck = normalizeTuck(manifest.tuck, animations)
  const badges = manifest.anchors && isObject(manifest.anchors) && Array.isArray(manifest.anchors.badge) ? manifest.anchors.badge : null
  return {
    id,
    dir: skinDir,
    name: isObject(manifest.name) ? (manifest.name.zh || manifest.name['zh-CN'] || manifest.name.en || id) : (manifest.name || id),
    description: isObject(manifest.description) ? (manifest.description.zh || manifest.description.en || '') : (manifest.description || ''),
    author: manifest.author === undefined ? '' : text(manifest.author, 'author', 200),
    license: manifest.license === undefined ? '' : text(manifest.license, 'license', 100),
    frame: frameInfo,
    displayScale,
    badge: badges && badges.length === 2 ? [integer(badges[0], 0, frameInfo.width, 'anchors.badge[0]'), integer(badges[1], 0, frameInfo.height, 'anchors.badge[1]')] : null,
    animations,
    states,
    tuck,
    schedule: normalizeSchedule(manifest.schedule, animations),
    lines: normalizeLines(manifest.lines),
    lineWindows: normalizeLineWindows(manifest.lines),
  }
}

module.exports = { loadSkin, LIMITS, PEEK_VARIANTS, peekVariants, tuckVariant }
