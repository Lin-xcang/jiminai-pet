'use strict';
// Pet page: draws the selected skin, runs the small state machine and
// forwards pointer intent to the main process.

(function () {
  const api = window.petApi
  const PetEngine = window.PetEngine
  const canvas = document.getElementById('pet')
  const context = canvas.getContext('2d')
  const badge = document.getElementById('badge')
  const bubble = document.getElementById('bubble')
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

  // idleGap: pause between two rotation animations (longer = calmer pet);
  // idleHold: how long one rotation drawing stays visible. Frame durations differ a lot
  // between drawings (600ms..1600ms), so without a floor the short ones blink past
  // before you can read them.
  // relax runs on its own, slightly quicker rhythm: it is the "having a break" pool.
  // These are only the fallbacks: the real rhythm is set by the user on the settings page
  // (「轮换节奏」). It arrives with the skin payload as `pace` and applies without a restart.
  const DEFAULT_PACE = {
    idleGap: [18000, 45000],
    idleHold: [2600, 6000],
    workGap: [4000, 7000],
    relaxGap: [9000, 20000],
    greetIntervalMs: 30 * 60000,
    greetInAllModes: true,
  }
  // Wall-clock nap fallback, only used when the main process does not follow the OS idle time.
  const SLEEP_AFTER = 10 * 60 * 1000
  let pace = { ...DEFAULT_PACE }

  let skin = null
  let layout = null
  let images = new Map()
  let broken = new Set()
  // Per-skin hot image cache (keeps up to 3 recent skins decoded in memory so toggling
  // Q <-> standard is instant with zero blank flash), plus a generation token so late
  // onload callbacks from an earlier switch can never overwrite or delete the active skin.
  const skinCaches = new Map()
  let fallbackImages = null
  let loadGeneration = 0
  let animation = null
  let animationStart = 0
  let state = 'idle'
  let activeMode = 'idle'
  let idleAt = 0
  let workAt = 0
  let relaxAt = 0
  let greetAt = Infinity
  let lastActivity = Date.now()
  let bubbleUntil = 0
  let bubbleOwner = ''
  let badgeUntil = 0
  let dragging = false
  let activePointerId = null
  let moved = false
  let downPoint = { x: 0, y: 0 }
  let interactive = false
  let lastFrameKey = ''
  let drewOnce = false
  let peekFlip = false
  let tuckedFacing = null
  let tuckedVariant = 'peek'
  let tuckVisibleSpan = null
  let tuckOffsetX = 0
  let morph = null
  let look = { brightness: 1, saturation: 1 }
  let artSignature = ''
  let loopScheduled = false
  // true when the main process decides naps from the OS idle time / lock state
  let followIdle = true
  // Tracked timers so a mode switch, drag, or repeat click cannot be clobbered by a stale timeout.
  let greetTimer = 0
  let interactTimer = 0
  let rotateHoldTimer = 0
  let agentHoldTimer = 0
  let agentLive = null
  let agentAllowClock = false
  let agentJumpTarget = null

  function activeAgentJump() {
    if (!agentJumpTarget) return null
    if (agentJumpTarget.until && Date.now() > agentJumpTarget.until) {
      agentJumpTarget = null
      return null
    }
    return agentJumpTarget
  }

  function clearAgentJump() {
    agentJumpTarget = null
    if (bubble.classList) bubble.classList.remove('clickable')
  }

  function clearGreetTimer() {
    if (greetTimer) clearTimeout(greetTimer)
    greetTimer = 0
  }

  function clearInteractTimer() {
    if (interactTimer) clearTimeout(interactTimer)
    interactTimer = 0
  }

  function clearRotateHoldTimer() {
    if (rotateHoldTimer) clearTimeout(rotateHoldTimer)
    rotateHoldTimer = 0
  }

  function clearAgentHoldTimer() {
    if (agentHoldTimer) clearTimeout(agentHoldTimer)
    agentHoldTimer = 0
  }

  function greetingHoldMs() {
    // Respect the user's 「动作停留」 setting; greetings carry a bubble so they stay up to 2x longer (capped at 14 s).
    const base = between(pace.idleHold)
    return Math.min(Math.max(3200, base * 2), 14000)
  }

  function scheduleNextGreet(now) {
    if (!pace.greetIntervalMs || pace.greetIntervalMs <= 0) {
      greetAt = Infinity
      return
    }
    const low = Math.round(pace.greetIntervalMs * 0.75)
    const high = Math.round(pace.greetIntervalMs * 1.25)
    greetAt = (now === undefined ? performance.now() : now) + between([low, high])
  }

  function armGreetEnd(ms) {
    clearGreetTimer()
    greetTimer = setTimeout(() => {
      greetTimer = 0
      if (state !== 'greet') return
      if (tuckedFacing) setState('peek', { facing: tuckedFacing, variant: tuckedVariant })
      else setState(activeMode)
    }, ms)
  }

  // Tuck-drawing swap: dip, shrink a touch, cross-fade.
  const MORPH_MS = 380

  const random = Math.random
  const between = ([min, max]) => Math.round(min + (max - min) * random())

  function skinFile(file) {
    return '../skins/' + skin.id + '/' + file.split('/').map(encodeURIComponent).join('/')
  }

  // Which files a skin needs, as one string: a skin switch that only changed lines or
  // settings does not have to decode 34 images again.
  function signatureOf(target) {
    const parts = []
    for (const name of Object.keys(target.animations).sort()) {
      for (const frame of target.animations[name].frames) {
        parts.push(name + ':' + frame.file + ':' + frame.ms + ':' + (frame.crop ? 'c' : '-'))
      }
    }
    return target.id + '|' + target.frame.width + 'x' + target.frame.height + '|' + parts.join(',')
  }

  function isBitmapReady(image) {
    return Boolean(image && image.complete && image.naturalWidth > 0)
  }

  function trimSkinCaches() {
    while (skinCaches.size > 3) {
      const oldestKey = skinCaches.keys().next().value
      if (oldestKey === (skin && skin.id)) break
      skinCaches.delete(oldestKey)
    }
  }

  // Preload every image referenced by the active skin.
  // - Uses `loadGeneration` so late callbacks from a previous rapid switch are ignored.
  // - Caches decoded Image maps per skin id so switching Q <-> standard back and forth is 0ms.
  // - Prioritizes `priorityFiles` (e.g. current greeting + idle) so the first visible pose
  //   decodes immediately instead of waiting behind 30 other animations.
  // - Clears `lastFrameKey` whenever a bitmap finishes decoding so static poses (like greetings)
  //   never stay stuck on the previous skin's same-named file.
  function preload(keepOld, priorityFiles) {
    const gen = ++loadGeneration
    const targetSkinId = skin.id
    const targetSig = artSignature
    const cached = keepOld ? skinCaches.get(targetSkinId) : null
    if (cached && cached.signature === targetSig) {
      // Move to most-recent slot and reuse the already-decoded bitmaps immediately.
      skinCaches.delete(targetSkinId)
      skinCaches.set(targetSkinId, cached)
      images = cached.images
      broken = cached.broken
      fallbackImages = null
      lastFrameKey = ''
      return
    }

    const prevImages = keepOld ? images : null
    const nextImages = new Map()
    const nextBroken = new Set()
    const entry = { signature: targetSig, images: nextImages, broken: nextBroken }
    skinCaches.delete(targetSkinId)
    skinCaches.set(targetSkinId, entry)
    trimSkinCaches()

    images = nextImages
    broken = nextBroken
    fallbackImages = prevImages

    const fileSet = new Set()
    const ordered = []
    const addFile = f => {
      if (f && !fileSet.has(f)) {
        fileSet.add(f)
        ordered.push(f)
      }
    }
    if (Array.isArray(priorityFiles)) {
      for (const f of priorityFiles) addFile(f)
    }
    for (const item of Object.values(skin.animations)) {
      for (const frame of item.frames) addFile(frame.file)
    }

    let completed = 0
    let failed = 0
    const settle = () => {
      completed += 1
      if (completed < ordered.length) return
      if (gen === loadGeneration) {
        fallbackImages = null
        lastFrameKey = ''
      }
      console.log('pet images: loaded=' + (completed - failed) + ' failed=' + failed)
    }

    for (const file of ordered) {
      const image = new Image()
      image.onload = () => {
        nextImages.set(file, image)
        if (gen !== loadGeneration) return
        lastFrameKey = ''
        settle()
      }
      image.onerror = () => {
        failed += 1
        nextBroken.add(file)
        console.error('pet image failed: ' + file)
        if (gen !== loadGeneration) return
        lastFrameKey = ''
        settle()
      }
      image.src = skinFile(file)
      nextImages.set(file, image)
    }
    if (!ordered.length) {
      fallbackImages = null
      console.log('pet images: loaded=0 failed=0')
    }
  }

  function resolve(name) {
    if (skin.animations[name]) return skin.animations[name]
    const fallback = { idle: 'idle', think: 'idle', attention: 'idle', done: 'react', react: 'idle', greet: 'react', failed: 'idle', sleep: 'idle', drag: 'idle', peek: 'idle' }
    for (let current = name; current; current = fallback[current]) {
      if (skin.animations[current]) return skin.animations[current]
    }
    return skin.animations.idle
  }

  function play(name, now) {
    const next = resolve(name)
    if (animation === next) return
    animation = next
    animationStart = now
    lastFrameKey = ''
  }

  function line(name) {
    const list = skin.lines[name]
    return Array.isArray(list) && list.length ? PetEngine.pick(list, random) : ''
  }

  // Local clock as HH:MM, for the time-of-day greetings ("已经 22:41 啦…").
  function clockText(date) {
    const d = date || new Date()
    const pad = n => String(n).padStart(2, '0')
    return pad(d.getHours()) + ':' + pad(d.getMinutes())
  }

  // A greeting line with {time} filled in; falls back to the shared "greet" pool.
  // When the skin ships per-time windows for this greeting (breakfast only at
  // breakfast, lunch only around noon…), the pool narrowed to the windows that
  // contain the current local clock.
  let lastGreeting = {}

  function windowLines(name) {
    const windows = skin.lineWindows && skin.lineWindows[name]
    if (!Array.isArray(windows) || !windows.length) return null
    const now = new Date()
    const t = now.getHours() * 60 + now.getMinutes()
    const hits = windows.filter(w => (w.from <= w.to ? (t >= w.from && t < w.to) : (t >= w.from || t < w.to)))
    if (!hits.length) return null
    return PetEngine.pick(hits, random).list
  }

  function greetingLine(name) {
    const narrowed = windowLines(name)
    const list = skin.lines[name]
    const pool = narrowed && narrowed.length
      ? narrowed
      : (Array.isArray(list) && list.length ? list : skin.lines.greet)
    if (!Array.isArray(pool) || !pool.length) return ''
    // don't repeat the same line twice in a row when the pool has alternatives
    let chosen = PetEngine.pick(pool, random)
    if (pool.length > 1 && chosen === lastGreeting[name]) {
      const others = pool.filter(text => text !== chosen)
      chosen = PetEngine.pick(others, random)
    }
    lastGreeting[name] = chosen
    return chosen.split('{time}').join(clockText())
  }

  // Time-of-day gating for scheduled animations (the three greetings). A window may
  // wrap midnight, e.g. evening 17:00 -> 05:00.
  function inWindow(now, window) {
    if (!Array.isArray(window) || window.length !== 2) return true
    const minutes = pair => pair[0] * 60 + pair[1]
    const t = now.getHours() * 60 + now.getMinutes()
    const a = minutes(window[0])
    const b = minutes(window[1])
    return a <= b ? (t >= a && t < b) : (t >= a || t < b)
  }

  function poolNow(pool) {
    const schedule = skin.schedule || {}
    const now = new Date()
    const allowed = pool.filter(name => !schedule[name] || inWindow(now, schedule[name]))
    return allowed.length ? allowed : pool
  }

  function greetingNow() {
    const schedule = skin.schedule || {}
    const now = new Date()
    const ready = Object.keys(schedule).filter(name => skin.animations[name] && inWindow(now, schedule[name]))
    if (ready.length) return PetEngine.pick(ready, random)
    if (skin.animations['greet-morning']) return 'greet-morning'
    return skin.animations.greet ? 'greet' : 'idle'
  }

  // The main process sends the tuck drawing to use; if a name is unknown (skin
  // switched, stale state) fall back to any tuck drawing that exists.
  function tuckName(asked, suffix) {
    for (const name of [asked, 'peek-out', 'peek-in', 'peek']) {
      if (name && skin.animations[name + suffix]) return name
    }
    const found = Object.keys(skin.animations).find(name => name.startsWith('peek') && name.endsWith(suffix || ''))
    return found ? found.slice(0, found.length - suffix.length) : null
  }

  function activePetRect() {
    const pet = layout.pet
    const dx = isTucked() && Number.isFinite(tuckOffsetX) ? tuckOffsetX : 0
    return { x: pet.x + dx, y: pet.y, width: pet.width, height: pet.height }
  }

  function showBubble(text, ms, owner, jumpTarget) {
    if (!text) return
    const clickable = Boolean(jumpTarget && jumpTarget.label)
    if (typeof document.createElement === 'function' && typeof bubble.appendChild === 'function') {
      bubble.textContent = ''
      bubble.appendChild(document.createTextNode(text))
      if (clickable) {
        const hint = document.createElement('span')
        hint.className = 'bubble-jump'
        hint.textContent = '↗ 点击切回 ' + jumpTarget.label
        bubble.appendChild(hint)
      }
    } else {
      bubble.textContent = text
    }
    if (bubble.classList) bubble.classList.toggle('clickable', clickable)
    bubble.hidden = false
    bubbleUntil = Date.now() + (ms || 3600)
    bubbleOwner = owner || ''
    const pet = activePetRect()
    // When tucked, constrain the bubble strictly to the on-screen window strip so screen edges
    // never clip half of the text (e.g. middle-click quota results or edge clock).
    const hasSpan = isTucked() && Array.isArray(tuckVisibleSpan) && tuckVisibleSpan.length === 2 && (tuckVisibleSpan[1] - tuckVisibleSpan[0] >= 60)
    const visMin = hasSpan ? tuckVisibleSpan[0] : 0
    const visMax = hasSpan ? tuckVisibleSpan[1] : layout.window.width
    const availWidth = Math.max(96, visMax - visMin - 8)
    const maxWidth = hasSpan
      ? Math.min(260, availWidth)
      : Math.min(300, Math.max(120, layout.window.width - 12), pet.width + 120)
    bubble.style.maxWidth = Math.round(maxWidth) + 'px'
    const width = Math.min(bubble.offsetWidth || maxWidth, maxWidth)
    const half = width / 2
    const lowest = visMin + half + 2
    const highest = Math.max(lowest, visMax - half - 2)
    const visPetLeft = Math.max(visMin, pet.x)
    const visPetRight = Math.min(visMax, pet.x + pet.width)
    const desiredCenter = isTucked()
      ? (visPetRight > visPetLeft ? (visPetLeft + visPetRight) / 2 : (visMin + visMax) / 2)
      : (pet.x + pet.width / 2)
    const center = Math.min(Math.max(desiredCenter, lowest), highest)
    bubble.style.left = Math.round(center) + 'px'
    // Align bottom of multi-line bubbles just above the pet's ears instead of overlapping them.
    const height = bubble.offsetHeight || 30
    bubble.style.top = Math.max(4, pet.y - height - 6) + 'px'
  }

  function showBadge(text, ms) {
    badge.textContent = text
    badge.hidden = false
    badgeUntil = Date.now() + (ms || 4000)
    const pet = activePetRect()
    let left
    let top
    if (skin.badge) {
      const scale = pet.width / skin.frame.width
      left = Math.round(pet.x + skin.badge[0] * scale)
      top = Math.round(pet.y + skin.badge[1] * scale)
    } else {
      // a skin without anchors.badge still has to put the marker on the pet, not in the
      // transparent margin at the window origin
      left = Math.round(pet.x + pet.width - 22)
      top = Math.round(pet.y + 8)
    }
    if (isTucked()) {
      const visMin = Array.isArray(tuckVisibleSpan) && tuckVisibleSpan.length === 2 ? tuckVisibleSpan[0] : 0
      const visMax = Array.isArray(tuckVisibleSpan) && tuckVisibleSpan.length === 2 ? tuckVisibleSpan[1] : layout.window.width
      const minLeft = visMin + 4
      const maxLeft = Math.max(minLeft, visMax - 24)
      left = Math.min(Math.max(left, minLeft), maxLeft)
    }
    badge.style.left = left + 'px'
    badge.style.top = top + 'px'
  }

  // Which rotation is running: 待机 / 工作中 / 放松. The tray and the settings page both
  // drive it; the mode is not a one-shot state, so setState re-enters itself.
  const MODES = ['idle', 'working', 'relax']
  const REST_POSE = 'idle'

  // ---------------------------------------------------------------- tuck behaviour
  // 贴边时窗口只露出画框的一窄条，所有"动作"立绘都是整身像，塞进去只会露出半张画，
  // 看上去就是"位置没动、立绘却换了"。所以贴边期间只允许画贴边图：
  //   * tuckLock 开（默认）：贴边时完全不播动作，连气泡/角标也不弹（除了报时）；
  //   * tuckLock 关：动作的**气泡/角标**照旧提示，但立绘保持贴边图；
  //   * 两种情况下，模式（待机/工作中/放松）的变化都会被记下来，展开后立刻生效。
  let tuckLock = true
  let tuckClockOn = false
  let tuckClockMinutes = 15
  let tuckClockTimer = 0

  function isTucked() {
    return state === 'peek' && Boolean(tuckedFacing)
  }

  function absorbWhileTucked(next, notes) {
    if (next === 'idle' || next === 'working' || next === 'relax') {
      activeMode = next
      return
    }
    if (next === 'sleep' || next === 'awake' || next === 'peek' || next === 'drag' || next === 'bye') {
      // napping, waking, grabbing or saying goodbye change nothing behind the edge
      return
    }
    if (tuckLock) return
    // events keep their "tell the user" half, just not the drawing
    if (next === 'attention') {
      showBadge('?', 6000)
      showBubble(notes.line || line('attention'))
    } else if (next === 'done') {
      showBadge('!', 4500)
      showBubble(notes.line || line('done'))
    } else if (next === 'failed') {
      showBadge('!', 5000)
      showBubble(notes.line || line('failed'))
    } else if (next === 'react') {
      showBubble(notes.line || line('react'), 2600)
    }
  }

  function clearTuckClock() {
    if (tuckClockTimer) clearTimeout(tuckClockTimer)
    tuckClockTimer = 0
  }

  function tuckClockPool() {
    const list = skin && skin.lines && skin.lines.tuckClock
    return Array.isArray(list) && list.length ? list : null
  }

  function announceTime() {
    // High-priority Agent states (attention / done / failed) or active quota/event bubbles ALWAYS stay quiet.
    // Ordinary Agent `working` allows edge clock ONLY when the user enabled `agentAllowClock`.
    if (agentLive && agentLive.phase !== 'working') return
    if (agentLive && agentLive.phase === 'working' && !agentAllowClock) return
    if (!bubble.hidden && Date.now() < bubbleUntil && (bubbleOwner === 'agent-attention' || bubbleOwner === 'quota' || bubbleOwner === 'agent-done' || bubbleOwner === 'agent-failed')) {
      return
    }
    const pool = tuckClockPool()
    const text = pool ? PetEngine.pick(pool, random) : '现在 {time}'
    const filled = text.split('{time}').join(clockText())
    showBubble(filled, 4000, 'tuck-clock')
  }

  // Re-arms itself after every announcement, so changing the frequency only has to restart
  // the timer (nothing else depends on it).
  function scheduleTuckClock() {
    clearTuckClock()
    if (!tuckClockOn || !isTucked()) return
    const minutes = Math.max(1, Number(tuckClockMinutes) || 15)
    tuckClockTimer = setTimeout(() => {
      tuckClockTimer = 0
      if (!tuckClockOn || !isTucked()) return
      announceTime()
      scheduleTuckClock()
    }, Math.round(minutes * 60000))
  }

  function modeOf(options) {
    const wanted = options && typeof options.mode === 'string' ? options.mode : null
    if (MODES.includes(wanted)) return wanted
    if (options && typeof options.working === 'boolean') return options.working ? 'working' : 'idle'
    return 'idle'
  }

  function setState(next, options) {
    const notes = options || {}
    // Leaving the edge is the one message that is allowed to end the tuck pose. Without the
    // explicit flag a plain {state:'idle'} from the tray (or from removeTuck) would be caught
    // by the tuck guard below and the pet could never come back out.
    if (notes.untucked) {
      tuckedFacing = null
      tuckVisibleSpan = null
      tuckOffsetX = 0
      clearTuckClock()
      // If an Agent session is actively running/waiting for confirmation while we untuck,
      // step straight into that live Agent pose instead of dropping to idle.
      if (next === 'idle' && agentLive && (agentLive.phase === 'working' || agentLive.phase === 'attention')) {
        applyAgentState(agentLive)
        return
      }
      // stepping out of the edge resumes whatever rotation is selected (the mode switches
      // that arrived while tucked were only remembered, never drawn)
      if (next === 'idle' && activeMode !== 'idle') {
        setState(activeMode, {})
        return
      }
    }
    if (next === 'mode') {
      const mode = modeOf(options)
      const changed = mode !== activeMode
      activeMode = mode
      // While tucked the mode is only remembered: it takes effect the moment the pet steps
      // out from the edge, so switching apps never swaps the sprite behind the border.
      if (isTucked()) return
      // On startup, remember the saved mode without cutting off the opening greeting; the
      // greeting timer will transition into `activeMode` once it finishes.
      if (notes.startup && state === 'greet') return
      // While an Agent session is actively driving the pet, automatic foreground-app switches
      // or unrelated settings saves only remember `activeMode` without clobbering the live pose.
      if (state === 'agent' && !notes.manual) return
      if (notes.manual && state === 'agent') {
        agentLive = null
        clearAgentHoldTimer()
      }
      setState(mode, {})
      if (!changed) return
      // say something when a mode starts, if the skin has lines for it
      if (mode === 'working') showBubble(line('working'), 3000)
      else if (mode === 'relax') showBubble(line('relax'), 3000)
      return
    }
    // Never fall asleep mid-work or while waiting for user confirmation from an active Agent.
    if (next === 'sleep' && state === 'agent') return
    // While tucked the pet must keep showing its tuck drawing: every other pose is a
    // full-body sprite, and drawing one into the narrow tucked window is what made the
    // sprite "switch" without the window moving.
    if (next !== 'peek' && isTucked()) {
      absorbWhileTucked(next, notes)
      return
    }
    const now = performance.now()
    const previous = state
    if (next !== 'greet') clearGreetTimer()
    if (next !== 'react') clearInteractTimer()
    clearRotateHoldTimer()
    if (next !== 'agent') clearAgentHoldTimer()
    state = next
    lastActivity = Date.now()
    if (next === 'idle') tuckedFacing = null
    if (next !== 'peek') peekFlip = false
    if (next === 'idle') {
      play(REST_POSE, now)
      idleAt = performance.now() + between(pace.idleGap)
    } else if (next === 'working') {
      play('think', now)
      workAt = performance.now() + between(pace.workGap)
    } else if (next === 'delegate') {
      play('delegate', now)
      const fallbackLine = skin && skin.id && skin.id.startsWith('white-dragon')
        ? '已派小龙娘与豆龙去分头处理啦 ✦'
        : '派出小分身干活去啦～'
      showBubble(notes.line || line('agent-delegate') || line('delegate') || fallbackLine, 4500)
    } else if (next === 'relax') {
      play(REST_POSE, now)
      relaxAt = performance.now() + between(pace.relaxGap)
    } else if (next === 'attention') {
      play('attention', now)
      showBadge('?', 6000)
      showBubble(notes.line || line('attention'))
    } else if (next === 'done') {
      play('done', now)
      showBadge('!', 4500)
      showBubble(notes.line || line('done'))
    } else if (next === 'failed') {
      play('failed', now)
      showBadge('!', 5000)
      showBubble(notes.line || line('failed'))
    } else if (next === 'react') {
      play('react', now)
      showBubble(notes.line || line('react'), 2600)
    } else if (next === 'greet') {
      const greeting = greetingNow()
      const hold = notes.holdMs || greetingHoldMs()
      play(greeting, now)
      showBubble(notes.line || greetingLine(greeting), Math.max(3400, Math.min(hold, 10000)))
      scheduleNextGreet(now)
      armGreetEnd(hold)
    } else if (next === 'bye') {
      play('bye', now)
      showBubble(notes.line || line('bye'), 1600)
    } else if (next === 'sleep') {
      play('sleep', now)
      bubble.hidden = true
    } else if (next === 'peek') {
      // Entering a tuck always ends any stale drag gesture on the renderer side.
      if (dragging) {
        dragging = false
        releasePointerCaptureSafe()
        document.body.style.cursor = interactive ? 'grab' : 'default'
      }
      const right = Boolean(options && options.facing === 'right')
      const suffix = right ? '-right' : ''
      const asked = options && options.variant
      const variant = tuckName(asked, suffix) || 'peek'
      const target = skin && skin.animations[variant + suffix]
      const fromFile = previous === 'peek' && animation && animation.frames[0] ? animation.frames[0].file : null
      // Swapping the tuck drawing while already tucked reads as "she ducks further
      // behind the edge": dip + shrink + cross-fade instead of a hard cut.
      morph = target && fromFile && target.frames[0].file !== fromFile
        ? { from: fromFile, to: target.frames[0].file, start: now, ms: MORPH_MS }
        : null
      tuckedFacing = right ? 'right' : 'left'
      tuckedVariant = variant
      if (options && Number.isFinite(Number(options.offsetX))) {
        tuckOffsetX = Math.round(Number(options.offsetX))
      }
      if (options && Array.isArray(options.visibleSpan) && options.visibleSpan.length === 2) {
        tuckVisibleSpan = options.visibleSpan
      }
      peekFlip = false
      // Entering a locked tuck clears any leftover greeting/event bubble or badge so a
      // tucked launch does not display a floating greeting over the narrow edge strip.
      if (tuckLock && previous !== 'peek') {
        bubble.hidden = true
        bubbleUntil = 0
        badge.hidden = true
        badgeUntil = 0
      }
      play(variant + suffix, now)
      // 报时: while tucked, announce the clock on the user's chosen rhythm
      scheduleTuckClock()
    } else if (next === 'drag') {
      play('drag', now)
    }
    // user mapping (settings page): a state may borrow a different drawing, or a random
    // idle one. Applied last so it wins over the state's own drawing.
    const mapped = skin.lineAnimations && skin.lineAnimations[next]
    if (mapped && mapped !== 'auto') {
      const pick = mapped === 'random'
        ? PetEngine.pick(skin.states.idle.length ? skin.states.idle : ['idle'], random)
        : mapped
      if (pick && skin.animations[pick]) play(pick, now)
    }
    if (previous !== next) schedule()
  }

  // Resolve per-character customizable Agent联动 bubble text from the active skin's `lines`
  // (`agent-think`/`agent-read`/`agent-write`/`agent-search`/`agent-run`/`agent-delegate`/
  // `agent-attention`/`agent-done`/`agent-failed`/`agent-timer`), so each character speaks
  // strictly in its own persona instead of inheriting hardcoded catgirl lines.
  function resolveAgentBubble(payload) {
    if (!payload) return ''
    if (payload.customLine && payload.line) return payload.line
    const phase = payload.phase
    let key = ''
    if (payload.isScheduleWait) key = 'agent-timer'
    else if (phase === 'working') key = 'agent-' + (payload.pose || 'think')
    else if (phase === 'attention' || phase === 'done' || phase === 'failed') key = 'agent-' + phase
    let tpl = key ? line(key) : ''
    if (!tpl && phase === 'working') tpl = line('agent-think')
    if (!tpl) return payload.line || (phase === 'attention' || phase === 'done' || phase === 'failed' ? line(phase) : '')
    const agent = payload.agent || 'Agent'
    const span = payload.scheduleSpan ? payload.scheduleSpan + '后' : '到点'
    const detail = payload.detail || ''
    const hasAgentToken = tpl.includes('{agent}')
    const hasDetailToken = tpl.includes('{detail}')
    let text = tpl
      .replace(/\{agent\}/g, agent)
      .replace(/\{span\}/g, span)
      .replace(/\{detail\}/g, detail)
    if (!hasAgentToken && payload.agent) text = '[' + payload.agent + '] ' + text
    if (!hasDetailToken && detail && (phase === 'failed' || (phase === 'attention' && detail !== '等待你回答或确认' && detail !== '等待你确认'))) {
      text += '（' + detail + '）'
    }
    if (Number(payload.remainingTasks) > 0) {
      text += '（另有 ' + Number(payload.remainingTasks) + ' 个任务进行中）'
    }
    return text
  }

  // Apply live Agent lifecycle events (working: think/read/write/search/run/delegate,
  // attention, done, failed, idle) without ever breaking the tuck sprite or interrupting drag/bye.
  function applyAgentState(payload) {
    if (!payload || !payload.phase) return
    if (typeof payload.allowClock === 'boolean') agentAllowClock = payload.allowClock
    const phase = payload.phase
    const tuckNotify = payload.tuckNotify !== false

    if (phase === 'idle') {
      agentLive = null
      clearAgentJump()
      clearAgentHoldTimer()
      if (badge.textContent === '?') {
        badge.hidden = true
        badgeUntil = 0
      }
      if (bubbleOwner === 'agent-attention') {
        bubble.hidden = true
        bubbleUntil = 0
        bubbleOwner = ''
      }
      if (state === 'agent') setState(activeMode)
      const idleBubble = payload.isScheduleWait ? resolveAgentBubble(payload) : (payload.line || '')
      if (idleBubble) {
        const quotaLive = !bubble.hidden && bubbleOwner === 'quota' && Date.now() < bubbleUntil
        if (!quotaLive && (!isTucked() || payload.tuckNotify !== false)) {
          showBubble(idleBubble, 4500, 'agent-info')
        }
      }
      return
    }

    const persistent = phase === 'working' || phase === 'attention'
    if (persistent) agentLive = { ...payload }
    else agentLive = null

    const alertPhase = phase === 'attention' || phase === 'done' || phase === 'failed'
    const jumpLabel = payload.agent || payload.source || ''
    const holdDuration = Number(payload.holdMs) || (phase === 'failed' ? 5500 : (phase === 'done' ? 4500 : 12000))
    if (alertPhase && jumpLabel) {
      agentJumpTarget = {
        source: payload.source || 'custom',
        label: jumpLabel,
        cwd: payload.cwd || '',
        phase,
        until: phase === 'attention' ? Infinity : Date.now() + holdDuration,
      }
    } else if (phase === 'working') {
      clearAgentJump()
    }

    if (state === 'bye') return

    const quotaBubbleActive = !bubble.hidden && bubbleOwner === 'quota' && Date.now() < bubbleUntil

    // Tuck hard rule: never draw a full-body sprite behind the screen edge!
    // Keep the tuck pose intact and surface bubble + badge when tuckNotify is enabled.
    if (isTucked()) {
      if (phase === 'working') {
        if (badge.textContent === '?') {
          badge.hidden = true
          badgeUntil = 0
        }
        if (bubbleOwner === 'agent-attention') {
          bubble.hidden = true
          bubbleUntil = 0
          bubbleOwner = ''
        }
      }
      if (!tuckNotify) return
      if (phase === 'attention') {
        showBadge('?', 12000)
        showBubble(resolveAgentBubble(payload) || line('attention'), 10000, 'agent-attention', agentJumpTarget)
      } else if (phase === 'done') {
        showBadge('!', holdDuration)
        showBubble(resolveAgentBubble(payload) || line('done'), holdDuration, 'agent-done', agentJumpTarget)
      } else if (phase === 'failed') {
        showBadge('!', holdDuration)
        showBubble(resolveAgentBubble(payload) || line('failed'), holdDuration, 'agent-failed', agentJumpTarget)
      } else if (phase === 'working' && payload.showBubble && !quotaBubbleActive) {
        const workText = resolveAgentBubble(payload)
        if (workText) showBubble(workText, 2600, 'agent-working')
      }
      return
    }

    // Don't interrupt while the pointer button is actively held down: agentLive is already
    // recorded and will apply immediately on release. Check `dragging` (not `state === 'drag'`)
    // so releasing the mouse or untucking can always transition straight out of `drag` back into
    // the live Agent pose instead of deadlocking in `drag`!
    if (dragging) return

    const now = performance.now()
    clearGreetTimer()
    clearInteractTimer()
    clearRotateHoldTimer()
    clearAgentHoldTimer()
    state = 'agent'
    lastActivity = Date.now()
    peekFlip = false

    if (phase === 'working') {
      const targetPose = payload.pose && skin && skin.animations[payload.pose] ? payload.pose : 'think'
      play(targetPose, now)
      if (badge.textContent === '?') {
        badge.hidden = true
        badgeUntil = 0
      }
      if (bubbleOwner === 'agent-attention') {
        bubble.hidden = true
        bubbleUntil = 0
        bubbleOwner = ''
      }
      if (payload.showBubble && !quotaBubbleActive) {
        const workText = resolveAgentBubble(payload)
        if (workText) showBubble(workText, 2800, 'agent-working')
      }
    } else if (phase === 'attention') {
      play('attention', now)
      showBadge('?', 15000)
      showBubble(resolveAgentBubble(payload) || line('attention'), 12000, 'agent-attention', agentJumpTarget)
    } else if (phase === 'done' || phase === 'failed') {
      const hold = holdDuration
      play(phase, now)
      showBadge('!', hold)
      showBubble(resolveAgentBubble(payload) || line(phase), hold, 'agent-' + phase, agentJumpTarget)
      agentHoldTimer = setTimeout(() => {
        agentHoldTimer = 0
        if (agentJumpTarget && agentJumpTarget.phase === phase) clearAgentJump()
        if (state !== 'agent') return
        if (tuckedFacing) setState('peek', { facing: tuckedFacing, variant: tuckedVariant })
        else if (agentLive) applyAgentState(agentLive)
        else setState(activeMode)
      }, hold)
    }
  }

  // A pool name plus the clock slot it rotates on. 待机 and 放松 share the "show one
  // drawing, hold it, go back to the resting pose" behaviour; only the rhythm differs.
  const ROTATIONS = {
    idle: { gap: () => pace.idleGap, after: value => { idleAt = value }, at: () => idleAt },
    relax: { gap: () => pace.relaxGap, after: value => { relaxAt = value }, at: () => relaxAt },
  }

  function rotate(stateName) {
    const plan = ROTATIONS[stateName]
    const configured = skin.states[stateName]
    // an empty pool (or a skin that predates 放松) falls back to the idle drawings
    const source = Array.isArray(configured) && configured.length ? configured : skin.states.idle
    const pool = poolNow(source.length ? source : [REST_POSE])
    const now = performance.now()
    const next = PetEngine.pick(pool, random)
    if (next === REST_POSE) {
      plan.after(now + between(plan.gap()))
      return
    }
    const animation_ = resolve(next)
    const length = PetEngine.animationLength(animation_)
    play(next, now)
    // Respect the user's configured 动作停留 window (instead of clamping every short sprite
    // down to the floor or letting draw() cut it off at 1.6 s). Greetings double the dwell.
    const isGreeting = Boolean(skin.schedule && skin.schedule[next])
    let hold = Math.max(Number.isFinite(length) ? length : 0, between(pace.idleHold))
    if (isGreeting) {
      hold = Math.min(hold * 2, 14000)
      showBubble(greetingLine(next), Math.max(3400, Math.min(hold, 10000)))
      scheduleNextGreet(now)
    }
    plan.after(Infinity)
    clearRotateHoldTimer()
    rotateHoldTimer = setTimeout(() => {
      rotateHoldTimer = 0
      if (state === stateName) play(REST_POSE, performance.now())
      plan.after(performance.now() + between(plan.gap()))
    }, hold)
  }

  function schedule() {
    const now = performance.now()
    if (state === 'agent') {
      // Optional time-of-day greeting bubble during ordinary Agent `working` state
      // (never interrupts high-priority attention/done/failed or an active quota bubble,
      // and keeps the live Agent working pose intact).
      if (
        agentAllowClock &&
        agentLive &&
        agentLive.phase === 'working' &&
        pace.greetIntervalMs > 0 &&
        now >= greetAt
      ) {
        const highPriBubble = !bubble.hidden && Date.now() < bubbleUntil &&
          (bubbleOwner === 'agent-attention' || bubbleOwner === 'quota' || bubbleOwner === 'agent-done' || bubbleOwner === 'agent-failed')
        if (!highPriBubble) {
          const greeting = greetingNow()
          showBubble(greetingLine(greeting), 5000, 'greet')
          scheduleNextGreet(now)
        }
      }
      return
    }
    // Periodic time-of-day greeting across active modes (idle / working / relax).
    if (
      pace.greetIntervalMs > 0 &&
      now >= greetAt &&
      (state === 'idle' || (pace.greetInAllModes && (state === 'working' || state === 'relax')))
    ) {
      setState('greet')
      return
    }
    if (state === 'idle' && now >= idleAt) rotate('idle')
    if (state === 'relax' && now >= relaxAt) rotate('relax')
    if (state === 'working' && now >= workAt) {
      const pool = poolNow(skin.states.working.length ? skin.states.working : ['think'])
      const chosen = PetEngine.pick(pool, random)
      play(chosen, now)
      if (skin.schedule && skin.schedule[chosen]) {
        showBubble(greetingLine(chosen), Math.max(3400, Math.min(greetingHoldMs(), 10000)))
        scheduleNextGreet(now)
      }
      workAt = now + between(pace.workGap)
    }
    // Wall-clock sleep is only the fallback. When the main process follows the system's real
    // idle time it tells us exactly when to nap, and guessing here would make the pet fall
    // asleep while the user is working at the keyboard.
    if (!followIdle && state !== 'drag' && state !== 'peek' && Date.now() - lastActivity > SLEEP_AFTER && state !== 'sleep') setState('sleep')
  }

  function resolveDrawable(frameLike) {
    const frame = typeof frameLike === 'string' ? { file: frameLike, crop: null } : frameLike
    const file = frame.file
    if (broken.has(file)) return { frame, file, image: null, ready: true, isFallback: false }
    const own = images.get(file)
    if (isBitmapReady(own)) return { frame, file, image: own, ready: true, isFallback: false }
    // While the new skin's bitmap is still decoding after a switch, temporarily display the
    // previous skin's decoded bitmap so the pet never disappears for 1-2 s, but mark it as
    // fallback (`isFallback: true`) so draw() keeps retrying until the real new bitmap lands.
    if (fallbackImages) {
      const fb = fallbackImages.get(file) || fallbackImages.get('idle.webp')
      if (isBitmapReady(fb)) return { frame: { file, crop: null }, file, image: fb, ready: true, isFallback: true }
    }
    return { frame, file, image: null, ready: false, isFallback: false }
  }

  // Paint one sprite inside the pet rect. `alpha`, `dy` and `scale` are the
  // transition knobs used by the tuck morph (dip down, shrink a touch, fade).
  // Returns true only when the active skin's real bitmap was painted (or marked broken),
  // so a fallback bitmap never locks `lastFrameKey` onto the previous skin's art.
  function paint(frameLike, motion, alpha, dy, scale) {
    const item = resolveDrawable(frameLike)
    if (!item.ready) return false
    if (!item.image) return true // broken file: don't spin forever
    const { frame, file, image, isFallback } = item
    const pet = activePetRect()
    if (!drewOnce && !isFallback) { drewOnce = true; console.log('pet first draw: ' + file + ' ' + image.naturalWidth + 'x' + image.naturalHeight) }
    const pivot = motion.origin === 'top' ? pet.y : pet.y + pet.height
    context.save()
    context.globalAlpha = alpha
    context.translate(pet.x + pet.width / 2 + motion.dx, pivot + motion.dy + dy)
    context.rotate((motion.rotate * Math.PI) / 180)
    context.scale(scale, motion.scaleY * scale)
    if (peekFlip) context.scale(-1, 1)
    context.translate(-pet.width / 2, pet.y - pivot)
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.filter = 'brightness(' + look.brightness + ') saturate(' + look.saturation + ')'
    const source = frame.crop || { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight }
    let drawWidth = pet.width
    let drawHeight = pet.height
    if (source.width > 0 && source.height > 0) {
      const artAspect = source.width / source.height
      const frameAspect = pet.width / pet.height
      if (Math.abs(artAspect - frameAspect) > frameAspect * 0.005) {
        const fit = Math.min(pet.width / source.width, pet.height / source.height)
        drawWidth = Math.max(1, Math.round(source.width * fit))
        drawHeight = Math.max(1, Math.round(source.height * fit))
      }
    }
    context.drawImage(
      image,
      source.x, source.y, source.width, source.height,
      (pet.width - drawWidth) / 2, pet.height - drawHeight, drawWidth, drawHeight,
    )
    context.filter = 'none'
    context.restore()
    return !isFallback
  }

  // Cached high-DPI offscreen emblem sprites for skin-driven animated overlays (e.g. rotating 6-loop knot).
  const overlayCache = new Map()
  function getOverlayBitmap(type) {
    if (overlayCache.has(type)) return overlayCache.get(type)
    if (type !== 'knot6' || typeof document.createElement !== 'function') return null
    const off = document.createElement('canvas')
    if (!off || typeof off.getContext !== 'function') return null
    const dim = 256
    off.width = dim
    off.height = dim
    const g = off.getContext('2d')
    if (!g) return null
    const s = 2.05
    const a = 9.2 * s
    const D = 27.6 * s
    const R = (D * Math.sqrt(3)) / 2 - a
    const alpha = Math.asin(a / R)
    const tEnd = (4 * Math.PI) / 3 - alpha
    const cx0 = D / 2
    const cy0 = (D * Math.sqrt(3)) / 2
    const xStart = -a / Math.sqrt(3)
    g.save()
    g.translate(dim / 2, dim / 2)
    g.scale(1, -1)
    g.lineCap = 'round'
    g.lineJoin = 'round'
    const traceLobes = () => {
      for (let k = 0; k < 6; k += 1) {
        g.save()
        g.rotate((k * Math.PI) / 3)
        g.beginPath()
        g.moveTo(xStart, a)
        g.lineTo(cx0, a)
        g.arc(cx0, cy0, R, -Math.PI / 2, tEnd, false)
        g.stroke()
        g.restore()
      }
    }
    g.save()
    g.strokeStyle = 'rgba(162, 148, 240, 0.44)'
    g.lineWidth = 10.5 * s
    g.shadowColor = 'rgba(150, 134, 240, 0.72)'
    g.shadowBlur = 11 * s
    traceLobes()
    g.restore()
    g.strokeStyle = 'rgba(102, 92, 152, 0.96)'
    g.lineWidth = 7.4 * s
    traceLobes()
    g.strokeStyle = 'rgba(218, 212, 248, 0.98)'
    g.lineWidth = 5.0 * s
    traceLobes()
    g.strokeStyle = 'rgba(252, 250, 255, 0.98)'
    g.lineWidth = 2.6 * s
    traceLobes()
    g.strokeStyle = 'rgba(110, 100, 162, 0.55)'
    g.lineWidth = 1.2 * s
    for (let k = 0; k < 6; k += 1) {
      g.save()
      g.rotate((k * Math.PI) / 3)
      g.beginPath()
      g.moveTo(xStart + 1.5 * s, a - 2.6 * s)
      g.lineTo(xStart + 1.5 * s, a + 2.6 * s)
      g.stroke()
      g.restore()
    }
    g.restore()
    off._src = 'overlay:' + type
    overlayCache.set(type, off)
    return off
  }

  function paintOverlay(overlay, elapsed, alpha) {
    if (!overlay || !skin || !skin.frame || !layout || !layout.pet) return
    const pet = activePetRect()
    const scaleX = pet.width / (skin.frame.width || 1)
    const scaleY = pet.height / (skin.frame.height || 1)
    const cx = pet.x + overlay.x * scaleX
    const cy = pet.y + overlay.y * scaleY
    const drawDim = overlay.size * 1.32 * Math.min(scaleX, scaleY)
    const period = overlay.periodMs || 12000
    const angle = reduceMotion.matches ? 0 : ((elapsed % period) / period) * Math.PI * 2
    const bmp = getOverlayBitmap(overlay.type)
    context.save()
    context.globalAlpha = alpha
    context.translate(cx, cy)
    context.rotate(angle)
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.filter = 'brightness(' + look.brightness + ') saturate(' + look.saturation + ')'
    if (bmp) {
      context.drawImage(bmp, -drawDim / 2, -drawDim / 2, drawDim, drawDim)
    } else {
      // Headless / minimal canvas fallback so Node smoke tests can still observe overlay rotation.
      context.beginPath()
      context.arc(0, 0, drawDim * 0.25, 0, Math.PI * 2)
      context.stroke()
    }
    context.filter = 'none'
    context.restore()
  }

  function draw() {
    if (!skin || !layout) return
    const now = performance.now()
    const pet = layout.pet
    const animation_ = animation || skin.animations.idle
    const elapsed = now - animationStart
    const frameInfo = PetEngine.frameAt(animation_, elapsed)
    const frame = animation_.frames[frameInfo.index]
    const motion = reduceMotion.matches ? { dx: 0, dy: 0, rotate: 0, scaleY: 1, origin: 'bottom' } : PetEngine.motionAt(animation_.motion, elapsed)
    const ratio = window.devicePixelRatio || 1
    if (morph && (now - morph.start) >= morph.ms) morph = null
    const morphT = morph ? Math.min(1, Math.max(0, (now - morph.start) / morph.ms)) : 1
    if (canvas.width !== Math.round(layout.window.width * ratio) || canvas.height !== Math.round(layout.window.height * ratio)) {
      canvas.width = Math.round(layout.window.width * ratio)
      canvas.height = Math.round(layout.window.height * ratio)
      canvas.style.width = layout.window.width + 'px'
      canvas.style.height = layout.window.height + 'px'
      lastFrameKey = ''
    }
    // Include skin.id, loadGeneration, tuck clip span, and overlay angle step so same-named files,
    // multi-monitor clips, and slow-spinning emblems repaint smoothly without shaking the body.
    const clipSpan = isTucked() && Array.isArray(tuckVisibleSpan) && tuckVisibleSpan.length === 2
      ? tuckVisibleSpan
      : null
    const overlay = !morph && animation_.overlay ? animation_.overlay : null
    const overlayStep = overlay
      ? (reduceMotion.matches ? 0 : Math.floor(((elapsed % (overlay.periodMs || 12000)) / (overlay.periodMs || 12000)) * 720))
      : -1
    const key = [skin.id, loadGeneration, frame.file, frame.crop && frame.crop.x, frame.crop && frame.crop.y, motion.dx, motion.dy, motion.rotate, motion.scaleY, ratio,
      morph ? morph.to : '', morph ? Math.round(morphT * 24) : 0,
      isTucked() ? tuckOffsetX : 0,
      clipSpan ? clipSpan[0] + ':' + clipSpan[1] : '',
      overlay ? overlay.type + ':' + overlayStep : ''].join('|')
    if (key !== lastFrameKey) {
      // Never clear the canvas to blank transparent when the bitmap is still decoding and no
      // fallback is ready: keeping the previous frame prevents the pet from vanishing for 1-2 s.
      const readyToDraw = morph
        ? (resolveDrawable(morph.from).ready && resolveDrawable(morph.to).ready)
        : resolveDrawable(frame).ready
      if (readyToDraw) {
        context.setTransform(1, 0, 0, 1, 0, 0)
        context.clearRect(0, 0, canvas.width, canvas.height)
        context.setTransform(ratio, 0, 0, ratio, 0, 0)
        if (clipSpan) {
          // Multi-monitor edge clip: prevent the hidden tucked half from bleeding onto an
          // adjacent display across the monitor seam.
          context.save()
          context.beginPath()
          context.rect(clipSpan[0], 0, Math.max(0, clipSpan[1] - clipSpan[0]), layout.window.height)
          context.clip()
        }
        let painted
        if (morph) {
          // "Duck behind the edge": the outgoing drawing sinks and shrinks a little
          // while the incoming one rises into place and fades in.
          const ease = 1 - Math.pow(1 - morphT, 3)
          const outgoing = paint(morph.from, motion, 1 - ease, ease * 7, 1 - 0.03 * ease)
          const incoming = paint(morph.to, motion, ease, (1 - ease) * 14, 0.96 + 0.04 * ease)
          painted = outgoing && incoming
        } else {
          painted = paint(frame, motion, 1, 0, 1)
          if (painted && overlay) paintOverlay(overlay, elapsed, 1)
        }
        if (clipSpan) context.restore()
        // Only remember what is on screen once the active skin's real bitmap was painted.
        if (painted) lastFrameKey = key
      }
    }
    if (frameInfo.finished && (animation_.playback === 'once' || Number.isFinite(PetEngine.animationLength(animation_)))) {
      if (state === 'react' || state === 'done' || state === 'attention' || state === 'failed' || state === 'bye') {
        // back to whichever rotation the user has selected (待机 / 工作中 / 放松), not always
        // 待机: a demo "需要确认" while in 工作中 should go back to working
        if (tuckedFacing) setState('peek', { facing: tuckedFacing, variant: tuckedVariant })
        else setState(activeMode)
      } else if (state === 'greet') {
        // Greetings hold until greetTimer finishes so short 1.6 s greet clips are not cut off early.
        if (!greetTimer) {
          if (tuckedFacing) setState('peek', { facing: tuckedFacing, variant: tuckedVariant })
          else setState(activeMode)
        }
      } else if (state === 'idle' || state === 'relax') {
        // While rotateHoldTimer is active, hold the final frame until the configured 动作停留 expires.
        if (!rotateHoldTimer) play(REST_POSE, now)
      }
    }
    if (bubbleUntil && Date.now() > bubbleUntil) {
      bubble.hidden = true
      bubbleUntil = 0
      bubbleOwner = ''
      if (bubble.classList) bubble.classList.remove('clickable')
    }
    if (badgeUntil && Date.now() > badgeUntil) {
      badge.hidden = true
      badgeUntil = 0
    }
    schedule()
    startLoop()
  }

  // One draw loop only. `requestAnimationFrame(draw)` used to be called from onInit *and*
  // from onSkin, so every skin switch added another permanent loop redrawing the pet.
  function startLoop() {
    if (loopScheduled) return
    loopScheduled = true
    requestAnimationFrame(() => {
      loopScheduled = false
      draw()
    })
  }

  function insidePet(point) {
    if (!layout) return false
    const pet = activePetRect()
    if (isTucked()) {
      if (point.x < 0 || point.x > layout.window.width) return false
      if (Array.isArray(tuckVisibleSpan) && tuckVisibleSpan.length === 2) {
        if (point.x < tuckVisibleSpan[0] || point.x > tuckVisibleSpan[1]) return false
      }
    }
    return point.x >= pet.x - 6 && point.x <= pet.x + pet.width + 6 && point.y >= pet.y - 6 && point.y <= pet.y + pet.height + 6
  }

  function insideBubble(point) {
    if (bubble.hidden || !activeAgentJump()) return false
    if (typeof bubble.getBoundingClientRect !== 'function') return false
    const rect = bubble.getBoundingClientRect()
    return point.x >= rect.left - 4 && point.x <= rect.right + 4 && point.y >= rect.top - 4 && point.y <= rect.bottom + 4
  }

  function triggerAgentJump(fromBubble) {
    const target = activeAgentJump()
    if (!target || typeof api.focusAgent !== 'function') return false
    Promise.resolve(api.focusAgent({ source: target.source, label: target.label, cwd: target.cwd })).catch(() => {})
    if (target.phase === 'done' || target.phase === 'failed') {
      clearAgentJump()
      clearAgentHoldTimer()
      showBubble('已切回 ' + target.label + ' ↗', 1400, 'agent-info')
      if (!isTucked() && state === 'agent') {
        if (agentLive && (agentLive.phase === 'working' || agentLive.phase === 'attention')) applyAgentState(agentLive)
        else setState(activeMode)
      }
    } else if (fromBubble) {
      // Attention stays alive until answered in the Agent; keep the bubble clickable.
      showBubble('已切回 ' + target.label + '（等待确认）', 6000, 'agent-attention', target)
    }
    return true
  }

  function updateInteractivity(point) {
    const onBubble = insideBubble(point)
    const inside = onBubble || insidePet(point)
    const nextCursor = onBubble || (inside && activeAgentJump()) ? 'pointer' : (inside ? 'grab' : 'default')
    if (inside !== interactive) {
      interactive = inside
      api.setIgnoreMouse(!inside)
    }
    document.body.style.cursor = nextCursor
  }

  if (typeof bubble.addEventListener === 'function') {
    bubble.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !activeAgentJump()) return
      event.stopPropagation()
      event.preventDefault()
      triggerAgentJump(true)
    })
  }

  function releasePointerCaptureSafe() {
    if (activePointerId === null) return
    const pid = activePointerId
    activePointerId = null
    try {
      if (typeof canvas.hasPointerCapture === 'function' && canvas.hasPointerCapture(pid)) {
        canvas.releasePointerCapture(pid)
      }
    } catch { /* ignore if pointer already released */ }
  }

  function exitDragVisual() {
    if (dragging) return
    if (!isTucked() && state === 'drag') {
      if (agentLive && (agentLive.phase === 'working' || agentLive.phase === 'attention')) applyAgentState(agentLive)
      else setState(activeMode)
    }
  }

  window.addEventListener('pointermove', event => {
    if (dragging) {
      // Safety net: if pointerup was dropped (e.g. cursor outran window bounds or crossed
      // another always-on-top surface), left-button bit === 0 ends the drag immediately.
      if (typeof event.buttons === 'number' && (event.buttons & 1) === 0) {
        releasePointer(false, event)
        updateInteractivity({ x: event.clientX, y: event.clientY })
        return
      }
      moved = moved || Math.abs(event.screenX - downPoint.x) + Math.abs(event.screenY - downPoint.y) > 4
      return
    }
    updateInteractivity({ x: event.clientX, y: event.clientY })
  })

  window.addEventListener('pointerdown', event => {
    const inside = insidePet({ x: event.clientX, y: event.clientY })
    if (event.button === 1 && inside) {
      event.preventDefault()
      if (typeof api.queryAgyQuota === 'function') api.queryAgyQuota()
      return
    }
    if (event.button !== 0 || !inside) return
    dragging = true
    moved = false
    activePointerId = event.pointerId
    downPoint = { x: event.screenX, y: event.screenY }
    // Capture pointer so fast drags or releasing over another window always deliver pointerup.
    try {
      if (typeof canvas.setPointerCapture === 'function') canvas.setPointerCapture(event.pointerId)
    } catch { /* ignore */ }
    setState('drag')
    document.body.style.cursor = 'grabbing'
    api.dragStart({ x: event.screenX, y: event.screenY })
  })

  window.addEventListener('auxclick', event => {
    if (event.button === 1) event.preventDefault()
  })

  function releasePointer(cancelled, event) {
    if (!dragging) return
    dragging = false
    releasePointerCaptureSafe()
    if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      updateInteractivity({ x: event.clientX, y: event.clientY })
    }
    document.body.style.cursor = interactive ? 'grab' : 'default'
    if (cancelled) {
      if (typeof api.dragCancel === 'function') api.dragCancel()
    } else {
      api.dragEnd()
    }
    // Never send a plain 'idle' while tucked: absorbWhileTucked would overwrite activeMode
    // to 'idle' before main's untucked:true arrives. When not tucked, restore activeMode
    // (not hard-coded 'idle') and also recover from 'drag' on cancel or sub-4px moves.
    exitDragVisual()
  }

  window.addEventListener('pointerup', event => releasePointer(false, event))

  // The pointer can be taken away from us (released over another window, OS stole capture,
  // window lost focus). Without these the drag flag stayed true and the pet stayed dangling
  // in `drag` pose until clicked again.
  window.addEventListener('pointercancel', event => releasePointer(true, event))
  if (typeof canvas.addEventListener === 'function') canvas.addEventListener('lostpointercapture', () => releasePointer(true))
  window.addEventListener('blur', () => releasePointer(true))

  window.addEventListener('contextmenu', event => {
    event.preventDefault()
    if (dragging) releasePointer(true)
    api.contextMenu()
  })

  window.addEventListener('wheel', event => {
    if (!insidePet({ x: event.clientX, y: event.clientY })) return
    event.preventDefault()
    api.resize(event.deltaY < 0 ? 10 : -10)
  }, { passive: false })

  api.onInit(payload => {
    skin = payload.skin
    layout = payload.layout
    if (typeof payload.followIdle === 'boolean') followIdle = payload.followIdle
    artSignature = signatureOf(skin)
    if (payload.look) look = payload.look
    readTuckOptions(payload)
    readPace(payload)
    skinCaches.clear()
    fallbackImages = null
    console.log('pet init: skin=' + skin.id + ' layout=' + JSON.stringify(layout))
    const greetAnim = resolve(greetingNow())
    const idleAnim = resolve(REST_POSE)
    const priority = [
      ...(greetAnim ? greetAnim.frames.map(f => f.file) : []),
      ...(idleAnim ? idleAnim.frames.map(f => f.file) : []),
    ]
    preload(false, priority)
    setState('greet')
    startLoop()
  })

  api.onLayout(payload => {
    layout = payload.layout
    lastFrameKey = ''
  })

  // Live skin switch: swap the manifest and the image cache in place instead of
  // reloading the page (that reload was the 1-2 s stall + the clipped first frame).
  if (typeof api.onSkin === 'function') api.onSkin(payload => {
    if (!payload || !payload.skin) return
    const previousArt = artSignature
    // A settings save re-sends the skin with announce:false while the window can still be
    // tucked. The tuck pose must survive it: clearing tuckedFacing here made isTucked()
    // false, and the mode message that follows every settings save then drew a full-body
    // working sprite into the narrow tucked window ("贴边时突然变成工作状态").
    const keepTuck = payload.announce === false && isTucked()
    const keepAgent = payload.announce === false && state === 'agent' && agentLive
    const tuckSuffix = tuckedFacing === 'right' ? '-right' : ''
    skin = payload.skin
    layout = payload.layout
    if (typeof payload.followIdle === 'boolean') followIdle = payload.followIdle
    if (payload.look) look = payload.look
    readTuckOptions(payload)
    readPace(payload)
    morph = null
    lastFrameKey = ''
    drewOnce = false
    artSignature = signatureOf(skin)
    console.log('pet skin: ' + skin.id + ' frame ' + skin.frame.width + 'x' + skin.frame.height)
    if (artSignature !== previousArt) {
      animation = null
      animationStart = 0
      // Decode the imminent greeting & idle drawings FIRST so the new skin appears in the
      // very first frame instead of waiting behind 30 other poses.
      const greetAnim = payload.announce !== false ? resolve(greetingNow()) : null
      const idleAnim = resolve(REST_POSE)
      const priority = [
        ...(greetAnim ? greetAnim.frames.map(f => f.file) : []),
        ...(idleAnim ? idleAnim.frames.map(f => f.file) : []),
      ]
      preload(true, priority)
    }
    if (keepTuck) {
      // same tucked pose, fresh manifest: resolve it again instead of dropping it
      const name = tuckName(tuckedVariant, tuckSuffix)
      if (name) {
        tuckedVariant = name
        play(name + tuckSuffix, performance.now())
      } else {
        tuckedFacing = null
      }
    } else {
      // the tuck drawing belongs to the skin that was tucked; the main process drops the
      // tuck when the frame geometry changes, so never restore a stale peeking pose
      tuckedFacing = null
      tuckVisibleSpan = null
      tuckOffsetX = 0
    }
    if (payload.announce !== false) {
      setState('greet')        // a real change of look says hello again, like the first launch
    } else if (keepAgent) {
      const targetPose = keepAgent.pose && skin.animations[keepAgent.pose] ? keepAgent.pose : 'think'
      play(targetPose, performance.now())
    }
    startLoop()
  })

  api.onLook(payload => {
    look = { brightness: payload.brightness || 1, saturation: payload.saturation || 1 }
    lastFrameKey = ''
  })

  // Tuck options travel with the skin payload, so a settings edit takes effect without a
  // restart (and the frequency change re-arms the timer).
  function readTuckOptions(payload) {
    if (!payload || !payload.tuckOptions || typeof payload.tuckOptions !== 'object') return
    const next = payload.tuckOptions
    const lockChanged = typeof next.lock === 'boolean' && next.lock !== tuckLock
    if (typeof next.lock === 'boolean') tuckLock = next.lock
    if (typeof next.clock === 'boolean') tuckClockOn = next.clock
    if (Number.isFinite(Number(next.clockMinutes))) tuckClockMinutes = Math.max(1, Math.round(Number(next.clockMinutes)))
    if (lockChanged || !tuckClockOn) {
      // a locked tuck also drops any bubble that is on screen right now
      if (tuckLock && isTucked()) bubble.hidden = true
    }
    scheduleTuckClock()
  }

  // ---------------------------------------------------------------- rotation rhythm
  // The user's 「轮换节奏」 sliders travel with the skin payload, so a save re-arms the
  // timers instead of needing a restart. A window is [min,max] in ms; anything that is not
  // a sane pair is ignored, so a hand-edited settings file cannot make the pet flip
  // drawings every millisecond.
  function paceWindow(value, minMs, maxMs) {
    if (!Array.isArray(value) || value.length !== 2) return null
    const first = Number(value[0])
    const second = Number(value[1])
    if (!Number.isFinite(first) || !Number.isFinite(second)) return null
    const low = Math.min(first, second)
    const high = Math.max(first, second)
    const clamp = ms => Math.min(maxMs, Math.max(minMs, Math.round(ms)))
    return [clamp(low), clamp(high)]
  }

  // An in-flight drawing keeps its own dwell timer; only the next gap is re-armed.
  function rearmPace(greetChanged) {
    const now = performance.now()
    if (state === 'idle' && Number.isFinite(idleAt)) idleAt = now + between(pace.idleGap)
    else if (state === 'relax' && Number.isFinite(relaxAt)) relaxAt = now + between(pace.relaxGap)
    else if (state === 'working' && Number.isFinite(workAt)) workAt = now + between(pace.workGap)
    // Only reset the periodic greeting countdown when its interval changed or was unarmed;
    // saving unrelated settings (like brightness/size) should not keep pushing greetings off.
    if (greetChanged || (!Number.isFinite(greetAt) && pace.greetIntervalMs > 0)) {
      scheduleNextGreet(now)
    }
  }

  function readPace(payload) {
    if (!payload || !payload.pace || typeof payload.pace !== 'object') return
    const next = payload.pace
    const idleGap = paceWindow(next.idleGap, 1000, 10 * 60000)
    const workGap = paceWindow(next.workGap, 500, 10 * 60000)
    const relaxGap = paceWindow(next.relaxGap, 1000, 10 * 60000)
    const idleHold = paceWindow(next.idleHold, 400, 30000)
    if (idleGap) pace.idleGap = idleGap
    if (workGap) pace.workGap = workGap
    if (relaxGap) pace.relaxGap = relaxGap
    if (idleHold) pace.idleHold = idleHold
    let greetChanged = false
    if (Number.isFinite(Number(next.greetIntervalMs))) {
      const gm = Math.round(Number(next.greetIntervalMs))
      const clamped = gm <= 0 ? 0 : Math.min(180 * 60000, Math.max(5 * 60000, gm))
      if (clamped !== pace.greetIntervalMs) greetChanged = true
      pace.greetIntervalMs = clamped
    }
    if (typeof next.greetInAllModes === 'boolean') {
      pace.greetInAllModes = next.greetInAllModes
    }
    if (typeof next.agentAllowClock === 'boolean') {
      agentAllowClock = next.agentAllowClock
    }
    rearmPace(greetChanged)
  }

  api.onState(payload => {
    const next = payload && payload.state
    if (!next) return
    // User-triggered bubble (e.g. middle-click quota query): shows text without changing the
    // current pose or breaking the tuck sprite.
    if (next === 'bubble') {
      if (payload.line && (payload.force || !isTucked() || !tuckLock)) {
        showBubble(payload.line, Number(payload.ms) || 5000, payload.owner || 'bubble')
      }
      return
    }
    // Live Agent lifecycle event (Antigravity / Qoder / DeepSeek Harness / Claude / Cursor / etc.)
    if (next === 'agent') {
      applyAgentState(payload)
      return
    }
    // Main-process drag termination (from blur, off-window release fallback, or drop):
    // always clear renderer drag state so a missed pointerup can never freeze the pet in drag pose.
    if (next === 'drag-end') {
      dragging = false
      releasePointerCaptureSafe()
      document.body.style.cursor = interactive ? 'grab' : 'default'
      if (payload.untucked) {
        tuckedFacing = null
        tuckVisibleSpan = null
        tuckOffsetX = 0
        clearTuckClock()
      }
      exitDragVisual()
      return
    }
    // Guard against a late untuck-to-drag IPC arriving right after the user already released.
    if (next === 'drag' && payload && payload.untucked && !dragging) return
    // every branch forwards the payload: it carries `untucked`, without which the pet could
    // never leave the tuck pose again
    if (next === 'working') setState('working', payload)
    else if (next === 'idle') setState('idle', payload)
    else if (next === 'relax') setState('relax', payload)
    // 'awake' comes from the main process when the OS idle time drops back down or the
    // screen is unlocked: leave the nap and return to the rotation the user picked.
    else if (next === 'awake') {
      if (state === 'sleep') setState(activeMode, payload)
    }
    // 'mode' is the tray 「工作中」 checkbox: it carries { working } and re-enters
    // setState itself (see the top of setState), so it must be let through here.
    // 'bye' used to be missing here, so the tray's 「演示状态 → 告别」 (and the farewell on
    // quit) was silently dropped by the renderer.
    else if (['mode', 'attention', 'done', 'failed', 'sleep', 'greet', 'peek', 'drag', 'bye', 'delegate'].includes(next)) setState(next, payload)
  })

  api.onInteract(() => {
    // Scheme A: clicking the pet body while an Agent attention / done / failed alert is live
    // jumps straight back to that Agent's window instead of playing a generic react pose.
    if (triggerAgentJump(false)) return
    clearInteractTimer()
    setState('react')
    interactTimer = setTimeout(() => {
      interactTimer = 0
      if (state !== 'react') return
      if (tuckedFacing) setState('peek', { facing: tuckedFacing, variant: tuckedVariant })
      else if (agentLive && (agentLive.phase === 'working' || agentLive.phase === 'attention')) applyAgentState(agentLive)
      else setState(activeMode)
    }, 2600)
  })
})()
