'use strict'
// Smoke test for skin loading, animation math and window geometry.
// Run with: node lib/selftest.js
const fs = require('node:fs')
const { loadSkin, tuckVariant } = require('./skin')
const geometry = require('./window-layout')
const path = require('node:path')

const skinsDir = path.join(__dirname, '..', 'skins')
const allSkinEntries = fs.readdirSync(skinsDir, { withFileTypes: true })
  .filter(d => d.isDirectory() && fs.existsSync(path.join(skinsDir, d.name, 'skin.json')))
  .map(d => [d.name, loadSkin(path.join(skinsDir, d.name))])
const skin = loadSkin(path.join(skinsDir, 'gemini'))
const standard = loadSkin(path.join(skinsDir, 'gemini-standard'))
require('../renderer/engine.js')
const engine = globalThis.PetEngine

const idle = skin.animations.idle
let elapsed = 0
let frames = 0
while (elapsed < 5000) {
  const step = engine.frameAt(idle, elapsed)
  if (step.finished && !Number.isFinite(step.next)) break
  elapsed += Math.max(1, step.next)
  frames += 1
  if (frames > 100) throw new Error('frame loop did not terminate')
}
const motion = engine.motionAt('breathe', 650)
const sway = engine.motionAt('sway', 500)

const layout = geometry.layoutFor(skin.frame, 100)
const scaledLayout = geometry.layoutFor({ width: 680, height: 1008 }, 100, 1.09)
const area = { x: 0, y: 0, width: 1920, height: 1080 }
const clamped = geometry.clamp({ x: -500, y: 5000 }, layout.window, area)
const left = geometry.tuckedWindowPosition(area, layout, 'left', 600)
const right = geometry.tuckedWindowPosition(area, layout, 'right', 600)
const untuckLeft = geometry.untuckedWindowPosition(area, layout, 'left', 600)
const triggerLeft = geometry.shouldTuck(area, layout, { x: -layout.pet.width * 0.8, y: 600 })
const triggerNearMiss = geometry.shouldTuck(area, layout, { x: 25 - layout.pet.x, y: 600 })
const triggerClose = geometry.shouldTuck(area, layout, { x: 10 - layout.pet.x, y: 600 })
const triggerNone = geometry.shouldTuck(area, layout, { x: 800, y: 600 })

const problems = []
if (!frames) problems.push('no frames produced')
if (typeof motion.scaleY !== 'number') problems.push('motion math broken')
if (typeof sway.rotate !== 'number') problems.push('motion math broken')
if (clamped.x !== area.x || clamped.y !== area.y + area.height - layout.window.height) problems.push('clamp broken')
if (left.x !== area.x || left.petOffsetX >= 0) problems.push('left tuck must keep window flush at area.x with negative petOffsetX: ' + JSON.stringify(left))
if (right.x + layout.window.width !== area.x + area.width || right.petOffsetX <= 0) problems.push('right tuck must keep window flush at right edge with positive petOffsetX: ' + JSON.stringify(right))
if (left.x + left.petOffsetX + layout.pet.x + layout.pet.width <= area.x) problems.push('left tuck hides the whole pet')
if (right.x + right.petOffsetX + layout.pet.x >= area.x + area.width) problems.push('right tuck hides the whole pet')
if (triggerLeft !== 'left') problems.push('tuck trigger broken')
if (triggerNearMiss !== null) problems.push('halved tuck trigger fired too early at 25px: ' + triggerNearMiss)
if (triggerClose !== 'left') problems.push('halved tuck trigger did not fire at 10px')
if (triggerNone !== null) problems.push('tuck trigger fires in the middle of the screen')
if (untuckLeft.tucked !== null) problems.push('untuck result still tucked')
if (scaledLayout.pet.height !== Math.round(128 * 1.09)) problems.push('displayScale layout height mismatch: ' + scaledLayout.pet.height)

// Every animation every installed skin declares must have its image on disk, and each skin
// must ship the two-level tuck (wide reveal + deep tuck) on both edges.
const missing = []
for (const [id, loaded] of allSkinEntries) {
  for (const [name, animation] of Object.entries(loaded.animations)) {
    for (const frame of animation.frames) {
      if (!fs.existsSync(path.join(loaded.dir, frame.file))) missing.push(id + '/' + name + ':' + frame.file)
    }
  }
}
if (missing.length) problems.push('missing skin images: ' + missing.slice(0, 4).join(', '))

for (const [id, loaded] of allSkinEntries) {
  if (!loaded.tuck) {
    problems.push(id + ' has no two-level tuck')
    continue
  }
  const widest = Math.min(0.75, loaded.tuck.max || 0.75)
  if (loaded.tuck.switch > widest) problems.push(id + ': tuck.switch is wider than tuck.max')
  if (tuckVariant(loaded, 'left', widest) !== loaded.tuck.big) problems.push(id + ': left wide reveal should use ' + loaded.tuck.big)
  if (tuckVariant(loaded, 'left', loaded.tuck.switch) !== loaded.tuck.small) problems.push(id + ': left deep tuck should use ' + loaded.tuck.small)
  if (tuckVariant(loaded, 'right', widest) !== loaded.tuck.big) problems.push(id + ': right wide reveal wrong')
  if (tuckVariant(loaded, 'right', loaded.tuck.switch) !== loaded.tuck.small) problems.push(id + ': right deep tuck wrong')
  // the two drawings must exist with the -right suffix as well
  for (const name of [loaded.tuck.big, loaded.tuck.small]) {
    if (!loaded.animations[name + '-right']) problems.push(id + ': missing right-side drawing for ' + name)
  }
}
// scheduled animations (greetings) must all exist and be reachable
for (const [id, loaded] of allSkinEntries) {
  for (const name of Object.keys(loaded.schedule || {})) {
    if (!loaded.animations[name]) problems.push(id + ': schedule references missing ' + name)
    if (loaded.states.idle.indexOf(name) < 0) problems.push(id + ': scheduled ' + name + ' is not in the idle rotation')
  }
}

// Three rotations: 待机 / 工作中 / 放松. Every name must exist and 放松 must be populated
// (the renderer falls back to the idle pool when it is empty, but a skin that ships the
// mode should say what belongs to it).
for (const [id, loaded] of allSkinEntries) {
  for (const mode of ['idle', 'working', 'relax']) {
    const pool = loaded.states[mode]
    if (!Array.isArray(pool)) { problems.push(id + ': states.' + mode + ' is not a list'); continue }
    for (const name of pool) {
      if (!loaded.animations[name]) problems.push(id + ': states.' + mode + ' references missing ' + name)
    }
  }
  if (!loaded.states.relax.length) problems.push(id + ': no relax pool')
  if (!loaded.states.idle.length) problems.push(id + ': no idle pool')
  // a pose that is both "working" and "relaxing" is a classification mistake worth seeing
  const both = loaded.states.working.filter(name => loaded.states.relax.includes(name))
  if (both.length) problems.push(id + ': ' + both.join(',') + ' is in both the working and the relax pool')
}

console.log(JSON.stringify({
  ok: problems.length === 0,
  problems,
  skin: skin.id,
  animations: Object.keys(skin.animations).length,
  tuck: skin.tuck,
  idleFrames: frames,
  breatheScale: motion.scaleY.toFixed(4),
  swayRotate: sway.rotate.toFixed(4),
  window: layout.window,
  pet: layout.pet,
  leftTuckX: left.x,
  rightTuckX: right.x,
}, null, 2))

if (problems.length) process.exitCode = 1
