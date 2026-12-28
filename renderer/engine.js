'use strict';
// Pure animation math: frame timing and the built-in motions.
// Kept free of DOM access so it can be tested in Node.

(function (global) {
  const ORDER = animation => {
    const forward = animation.frames.map((_, i) => i)
    if (animation.playback === 'pingpong' && forward.length > 2) {
      return [...forward, ...forward.slice(1, -1).reverse()]
    }
    return forward
  }

  const cycleLength = animation => ORDER(animation).reduce((sum, i) => sum + animation.frames[i].ms, 0)
  const cycles = animation => (animation.playback === 'once' ? 1 : (animation.repeat || Infinity))

  function animationLength(animation) {
    return cycleLength(animation) * cycles(animation)
  }

  function frameAt(animation, elapsed) {
    const sequence = ORDER(animation)
    const length = animationLength(animation)
    if (elapsed >= length) return { index: sequence[sequence.length - 1], next: Infinity, finished: true }
    if (sequence.length === 1) return { index: 0, next: Number.isFinite(length) ? Math.max(1, length - elapsed) : animation.frames[0].ms, finished: false }
    let t = elapsed % cycleLength(animation)
    for (const index of sequence) {
      const ms = animation.frames[index].ms
      if (t < ms) return { index, next: ms - t, finished: false }
      t -= ms
    }
    return { index: sequence[0], next: 1000, finished: false }
  }

  function motionAt(motion, t) {
    const wave = period => Math.sin((2 * Math.PI * t) / period)
    switch (motion) {
      case 'float': return { dx: 0, dy: -2 * (1 - Math.cos((2 * Math.PI * t) / 2400)), rotate: 0, scaleY: 1, origin: 'bottom' }
      case 'hop': {
        const p = (t % 800) / 800
        return { dx: 0, dy: p < 0.5 ? -12 * Math.sin((Math.PI * p) / 0.5) : 0, rotate: 0, scaleY: 1, origin: 'bottom' }
      }
      case 'dangle': return { dx: 0, dy: 0, rotate: 6 * wave(1200), scaleY: 1, origin: 'top' }
      case 'breathe': return { dx: 0, dy: 0, rotate: 0, scaleY: 1 + 0.025 * wave(2600), origin: 'bottom' }
      case 'sway': return { dx: 0, dy: 0, rotate: 3 * wave(2000), scaleY: 1, origin: 'bottom' }
      case 'shake': return { dx: t < 1500 ? 3 * wave(120) : 0, dy: 0, rotate: 0, scaleY: 1, origin: 'bottom' }
      default: return { dx: 0, dy: 0, rotate: 0, scaleY: 1, origin: 'bottom' }
    }
  }

  function pick(list, random) {
    return list[Math.min(list.length - 1, Math.floor(random() * list.length))]
  }

  global.PetEngine = { frameAt, motionAt, animationLength, pick }
})(typeof window === 'undefined' ? globalThis : window)
