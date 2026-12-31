'use strict'
// Pure window geometry: window size, pet rect, clamping and edge tucking.

const BASE_HEIGHT = 128
const MARGIN = { side: 40, top: 64, bottom: 40 }
const TUCK_VISIBLE = 0.75
const TUCK_TRIGGER = 0.15

function layoutFor(frame, sizePercent, displayScale = 1) {
  const scale = Number.isFinite(Number(displayScale)) && Number(displayScale) > 0 ? Number(displayScale) : 1
  const height = Math.round((BASE_HEIGHT * sizePercent * scale) / 100)
  const width = Math.round((frame.width * height) / frame.height)
  const windowSize = {
    width: Math.max(width + MARGIN.side * 2, 220),
    height: height + MARGIN.top + MARGIN.bottom,
  }
  const pet = {
    x: Math.round((windowSize.width - width) / 2),
    y: MARGIN.top,
    width,
    height,
  }
  return { window: windowSize, pet }
}

function clamp(position, windowSize, area) {
  return {
    x: Math.min(Math.max(Math.round(position.x), area.x), area.x + area.width - windowSize.width),
    y: Math.min(Math.max(Math.round(position.y), area.y), area.y + area.height - windowSize.height),
  }
}

/** How far the pet's centre must be past an edge before it tucks. */
function shouldTuck(area, layout, position) {
  const pet = layout.pet
  const left = position.x + pet.x
  const right = left + pet.width
  const margin = Math.round(pet.width * TUCK_TRIGGER)
  if (left < area.x + margin) return 'left'
  if (right > area.x + area.width - margin) return 'right'
  return null
}

function tuckedWindowPosition(area, layout, side, y, ratio) {
  const pet = layout.pet
  const visibleRatio = Math.min(0.9, Math.max(0.3, Number(ratio) || TUCK_VISIBLE))
  const visible = Math.max(1, Math.round(pet.width * visibleRatio))
  const x = side === 'left'
    ? area.x - pet.x - (pet.width - visible)
    : area.x + area.width - pet.x - visible
  const maxY = area.y + area.height - layout.window.height
  return { x, y: Math.min(Math.max(Math.round(y), area.y), maxY), tucked: side }
}

function untuckedWindowPosition(area, layout, side, y) {
  const pet = layout.pet
  const x = side === 'left' ? area.x + 8 - pet.x : area.x + area.width - 8 - pet.x - pet.width
  return { x: Math.round(x), y: Math.round(y), tucked: null }
}

module.exports = { BASE_HEIGHT, MARGIN, TUCK_VISIBLE, layoutFor, clamp, shouldTuck, tuckedWindowPosition, untuckedWindowPosition }
