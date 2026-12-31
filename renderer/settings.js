'use strict'
// Settings window: reads the live skin + saved settings overrides, edits both.

const api = window.petApi
const DEMO = [['思考', 'working'], ['子代理', 'delegate'], ['需要确认', 'attention'], ['完成', 'done'], ['失败', 'failed'], ['打盹', 'sleep'], ['告别', 'bye']]
const ORDER = [
  'done', 'attention', 'failed', 'react', 'working', 'relax', 'greet', 'bye', 'sleep',
  'greet-morning', 'greet-noon', 'greet-evening', 'greet-night', 'tuckClock',
  'agent-done', 'agent-attention', 'agent-failed', 'agent-timer',
  'agent-think', 'agent-read', 'agent-write', 'agent-search', 'agent-run', 'agent-delegate',
]
const LINE_LABEL = {
  done: '完成',
  attention: '提醒',
  failed: '出错',
  react: '戳一戳',
  working: '工作中',
  relax: '放松',
  greet: '打招呼',
  bye: '告别',
  sleep: '打盹',
  'greet-morning': '早间问候',
  'greet-noon': '午间问候',
  'greet-evening': '傍晚问候',
  'greet-night': '夜间问候',
  tuckClock: '贴边报时',
  'agent-done': '联动·任务完成',
  'agent-attention': '联动·需要确认',
  'agent-failed': '联动·任务失败',
  'agent-timer': '联动·定时闹钟',
  'agent-think': '联动·思考',
  'agent-read': '联动·读文件',
  'agent-write': '联动·改代码',
  'agent-search': '联动·检索资料',
  'agent-run': '联动·运行命令',
  'agent-delegate': '联动·子代理',
}
// the three rotations the pet can run (see renderer/pet.js MODES)
const MODES = ['idle', 'working', 'relax']
const MODE_LABEL = { idle: '待机', working: '工作中', relax: '放松' }
// 轮换节奏 sliders: snapshot key -> element id
const ROTATION_SLIDER = { idle: 'rotationIdle', working: 'rotationWorking', relax: 'rotationRelax', hold: 'rotationHold' }

/** 4.5 -> "4.5 秒"; whole seconds stay whole. */
const fmtSeconds = value => (Math.round(Number(value) * 10) / 10) + ' 秒'

let snapshot = null
let pickedSkin = null

const $ = id => document.getElementById(id)

function el(tag, props, children) {
  const node = document.createElement(tag)
  if (props) for (const [k, v] of Object.entries(props)) {
    if (k === 'text') node.textContent = v
    else if (k === 'html') node.innerHTML = v
    else if (k === 'class') node.className = v
    else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v)
    else node.setAttribute(k, v)
  }
  for (const child of children || []) if (child) node.appendChild(child)
  return node
}

function hhmm(minutes) {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0')
}

function renderSkins() {
  const box = $('skins')
  box.innerHTML = ''
  for (const skin of snapshot.skins) {
    box.appendChild(el('div', {
      class: 'skin' + (skin.id === pickedSkin ? ' active' : ''),
      text: skin.label,
      onclick: () => {
        pickedSkin = skin.id
        renderSkins()
        const sizes = collectSkinSizes()
        if (Number.isFinite(sizes[pickedSkin])) {
          $('size').value = String(sizes[pickedSkin])
          $('sizeV').textContent = Math.round(sizes[pickedSkin]) + '%'
        }
        syncTuckForSkin()
        // the action pools and line editors belong to the picked skin, so they follow it immediately
        renderPools()
        renderLines()
      },
    }))
  }
}

function bindRange(id, value, fmt) {
  const input = $(id)
  const out = $(id + 'V')
  input.value = value
  out.textContent = fmt(Number(value))
  input.oninput = () => { out.textContent = fmt(Number(input.value)) }
}

function renderSkinSizes() {
  const box = $('skinSizes')
  if (!box) return
  box.innerHTML = ''
  const s = snapshot.settings
  const map = (s.skinSizes && typeof s.skinSizes === 'object') ? s.skinSizes : {}
  for (const skin of snapshot.skins) {
    const val = Number.isFinite(Number(map[skin.id])) ? Number(map[skin.id]) : (Number(s.size) || 100)
    const input = el('input', {
      type: 'range',
      min: '30',
      max: '300',
      step: '5',
      class: 'skinSizeRange',
    })
    input.dataset.skin = skin.id
    input.value = String(val)
    const out = el('span', { class: 'value', text: Math.round(val) + '%' })
    input.oninput = () => {
      const v = Math.round(Number(input.value))
      out.textContent = v + '%'
      if (skin.id === pickedSkin) {
        $('size').value = String(v)
        $('sizeV').textContent = v + '%'
      }
    }
    box.appendChild(el('div', { class: 'row' }, [
      el('label', { text: skin.label + ' 大小', style: 'min-width:136px' }),
      input,
      out,
    ]))
  }
  const activeVal = Number.isFinite(Number(map[pickedSkin])) ? Number(map[pickedSkin]) : (Number(s.size) || 100)
  $('size').value = String(activeVal)
  $('sizeV').textContent = Math.round(activeVal) + '%'
}

function collectSkinSizes() {
  const out = {}
  for (const input of document.querySelectorAll('.skinSizeRange')) {
    const id = input.dataset.skin
    const val = Number(input.value)
    if (id && Number.isFinite(val)) out[id] = Math.round(val)
  }
  return out
}

function renderDisplay() {
  const s = snapshot.settings
  renderSkinSizes()
  bindRange('brightness', s.brightness, v => Math.round(v * 100) + '%')
  bindRange('saturation', s.saturation, v => Math.round(v * 100) + '%')
  // The reveal range comes from the picked skin (`tuck.max`): a slider that can be dragged
  // past what the window actually reveals silently stores a value that never takes effect.
  syncTuckForSkin(s.tuckVisible)
  for (const radio of document.querySelectorAll('input[name="mode"]')) radio.checked = radio.value === s.mode
  $('autoStart').checked = Boolean(s.autoStart)
  // tuck behaviour
  $('tuckLock').checked = s.tuckLock !== false
  $('tuckClock').checked = Boolean(s.tuckClock)
  bindRange('tuckClockMinutes', s.tuckClockMinutes || 15, v => Math.round(v))
  syncTuckClockState()
  // rotation rhythm (秒): the value is the *average* gap; ±35% random is applied by the pet
  const rotation = s.rotation || { idle: 30, working: 6, relax: 15, hold: 4.5 }
  const rotationLimit = s.rotationLimit || {}
  for (const key of ['idle', 'working', 'relax', 'hold']) {
    const id = ROTATION_SLIDER[key]
    const limit = rotationLimit[key]
    if (limit) {
      $(id).min = String(limit.min)
      $(id).max = String(limit.max)
    }
    bindRange(id, rotation[key], fmtSeconds)
  }
  const greetMins = s.greetIntervalMinutes === undefined ? 30 : Number(s.greetIntervalMinutes)
  bindRange('greetIntervalMinutes', greetMins, v => (Math.round(v) > 0 ? Math.round(v) + ' 分' : '关'))
  $('greetInAllModes').checked = s.greetInAllModes !== false
  syncGreetState()
  // system-room coupling
  $('followIdle').checked = s.followIdle !== false
  bindRange('idleSleepMinutes', s.idleSleepMinutes || 10, v => Math.round(v))
  $('followApps').checked = Boolean(s.followApps)
  const rules = snapshot.appRules || { working: [], relax: [] }
  $('rulesWorking').value = (rules.working || []).join('\n')
  $('rulesRelax').value = (rules.relax || []).join('\n')
  syncFollowState()
  // Antigravity CLI quota monitor
  $('agyQuotaEnabled').checked = Boolean(s.agyQuotaEnabled)
  $('agyProxyMode').value = s.agyProxyMode || 'auto'
  $('agyProxyUrl').value = s.agyProxyUrl || ''
  $('agyRequireProxy').checked = s.agyRequireProxy !== false
  bindRange('agyQuotaMinutes', s.agyQuotaMinutes || 10, v => Math.round(v))
  bindRange('agyQuotaLowThreshold', s.agyQuotaLowThreshold === undefined ? 20 : s.agyQuotaLowThreshold, v => Math.round(v) ? Math.round(v) + '%' : '关')
  $('agyCliPath').value = s.agyCliPath || ''
  syncAgyState()
  renderAgyQuota(snapshot.agyQuota)
  // Local Agent lifecycle bridge
  if ($('agentBridgeEnabled')) {
    $('agentBridgeEnabled').checked = Boolean(s.agentBridgeEnabled)
    $('agentBridgePort').value = String(s.agentBridgePort || 27182)
    $('agentBridgeToolPoses').checked = s.agentBridgeToolPoses !== false
    $('agentBridgeWorkBubbles').checked = Boolean(s.agentBridgeWorkBubbles)
    $('agentBridgeTuckNotify').checked = s.agentBridgeTuckNotify !== false
    if ($('agentBridgeAllowClock')) $('agentBridgeAllowClock').checked = Boolean(s.agentBridgeAllowClock)
    syncAgentCustomCmd()
    renderAgentBridge(snapshot.agentBridge)
  }
}

function currentBridgePort() {
  const n = Number($('agentBridgePort') && $('agentBridgePort').value)
  return Number.isFinite(n) && n >= 1024 && n <= 65535 ? Math.round(n) : 27182
}

function syncAgentCustomCmd() {
  const node = $('agentCustomCmd')
  if (!node) return
  const p = currentBridgePort()
  node.textContent = `curl.exe --noproxy "*" -X POST http://127.0.0.1:${p}/event -H "Content-Type: application/json" -d "{\\"state\\":\\"write\\",\\"agent\\":\\"MyAgent\\",\\"text\\":\\"正在改代码…\\"}"`
}

async function copyText(text, okMsg) {
  const note = $('agentActionNote')
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
    } else {
      const ta = document.createElement('textarea')
      ta.value = text
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    }
    if (note) note.textContent = okMsg || '已复制到剪贴板 ✓'
  } catch {
    if (note) note.textContent = '复制失败，请手动选中下方命令复制'
  }
}

function renderAgentBridge(info) {
  const pill = $('agentBridgePill')
  const last = $('agentLastEvent')
  const list = $('agentList')
  const moreList = $('agentListMore')
  const moreFold = $('agentMoreFold')
  const moreSummary = $('agentMoreSummary')
  if (!pill || !list) return
  const st = info || {}
  if (st.running) {
    pill.className = 'pill ok'
    pill.textContent = `监听中 127.0.0.1:${st.port || currentBridgePort()}`
  } else if (st.error) {
    pill.className = 'pill err'
    pill.textContent = st.error
  } else {
    pill.className = 'pill'
    pill.textContent = '未开启（勾选并保存后生效）'
  }
  if (last) {
    const ev = st.lastEvent
    if (ev && ev.at) {
      const t = new Date(ev.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      last.textContent = `最近事件（${t}）：[${ev.label || ev.source}] ${ev.phase}/${ev.pose}${ev.tool ? ' · ' + ev.tool : ''}${ev.line ? ' — ' + ev.line : ''}`
    } else {
      last.textContent = '尚未收到 Agent 事件（点下方按钮可立即模拟体验）。'
    }
  }
  list.innerHTML = ''
  if (moreList) moreList.innerHTML = ''
  const agents = Array.isArray(st.agents) ? st.agents : []

  const buildRow = ag => {
    const badgeCls = ag.installed ? 'pill ok' : (ag.detected ? 'pill warn' : 'pill')
    const badgeText = ag.installed ? '已接入' : (ag.detected ? '本机已装' : '未检测')
    const btns = []
    if (ag.canInstall && typeof api.agentHookInstall === 'function') {
      btns.push(el('button', {
        type: 'button',
        class: ag.installed ? 'ghost' : '',
        text: ag.installed ? '更新' : '一键安装',
        onclick: async () => {
          const note = $('agentActionNote')
          const res = await api.agentHookInstall(ag.id, currentBridgePort())
          if (res && res.agents) {
            snapshot.agentBridge = { ...(snapshot.agentBridge || {}), agents: res.agents }
            renderAgentBridge(snapshot.agentBridge)
          }
          if (note) {
            const extra = !$('agentBridgeEnabled').checked ? '（记得勾上「开启状态联动」并点「保存并应用」哦）' : ''
            note.textContent = res && res.ok ? (res.message + extra) : ('安装失败：' + ((res && res.error) || '未知错误'))
          }
        },
      }))
      if (ag.installed && typeof api.agentHookUninstall === 'function') {
        btns.push(el('button', {
          type: 'button',
          class: 'ghost',
          text: '卸载',
          onclick: async () => {
            const note = $('agentActionNote')
            const res = await api.agentHookUninstall(ag.id)
            if (res && res.agents) {
              snapshot.agentBridge = { ...(snapshot.agentBridge || {}), agents: res.agents }
              renderAgentBridge(snapshot.agentBridge)
            }
            if (note) note.textContent = res && res.ok ? res.message : ('卸载失败：' + ((res && res.error) || '未知错误'))
          },
        }))
      }
    }
    if (typeof api.agentHookSnippet === 'function') {
      btns.push(el('button', {
        type: 'button',
        class: 'ghost',
        text: '复制配置',
        onclick: async () => {
          const text = await api.agentHookSnippet(ag.id, currentBridgePort())
          await copyText(text, `已复制 ${ag.label} 钩子配置片段 ✓`)
        },
      }))
    }
    return el('div', { class: 'agentRow', 'data-agent': ag.id, title: ag.targetPath || ag.note }, [
      el('div', { class: 'agentInfo' }, [
        el('div', { class: 'agentTitle' }, [
          el('span', { text: ag.label }),
          el('span', { class: badgeCls, text: badgeText }),
        ]),
        el('div', { class: 'hint', style: 'margin:2px 0 0', text: ag.note }),
      ]),
      el('div', { class: 'agentBtns' }, btns),
    ])
  }

  // Keep detected / installed Agents upfront, and fold undetected ones cleanly under "更多 Agent"
  const primary = agents.filter(ag => ag.installed || ag.detected)
  const secondary = agents.filter(ag => !ag.installed && !ag.detected)
  const topItems = primary.length ? primary : agents.slice(0, 3)
  const foldItems = primary.length ? secondary : agents.slice(3)
  for (const ag of topItems) list.appendChild(buildRow(ag))
  if (moreList) {
    for (const ag of foldItems) moreList.appendChild(buildRow(ag))
  } else {
    for (const ag of foldItems) list.appendChild(buildRow(ag))
  }
  if (moreSummary) {
    moreSummary.textContent = foldItems.length
      ? `更多 Agent（${foldItems.map(a => a.label.split('（')[0]).join(' / ')}）与通用 HTTP 接口`
      : '通用 HTTP 接口（接入其他任意 Agent / 脚本）'
  }
  if (moreFold && !foldItems.length) moreFold.open = false
}

async function refreshAgentBridgeStatus() {
  if (typeof api.agentBridgeStatus !== 'function') return
  const st = await api.agentBridgeStatus()
  snapshot.agentBridge = st
  renderAgentBridge(st)
}

function syncAgyState() {
  const on = $('agyQuotaEnabled').checked
  const mode = $('agyProxyMode').value
  for (const id of ['agyQuotaMinutes', 'agyQuotaLowThreshold']) {
    $(id).disabled = !on
    $(id).style.opacity = on ? '1' : '0.45'
  }
  $('agyProxyUrlRow').style.display = mode === 'custom' ? '' : 'none'
  $('agyRequireProxy').disabled = mode === 'direct'
  $('agyRequireProxy').style.opacity = mode === 'direct' ? '0.45' : '1'
}

function renderAgyQuota(state) {
  const box = $('agyQuotaBox')
  if (!box) return
  box.innerHTML = ''
  if (!state) {
    const tip = $('agyQuotaEnabled').checked
      ? '已开启，点击右侧「立即检测 / 刷新」或保存后自动拉取最新额度。'
      : '未开启。你可以先选好网络模式并点「立即检测 / 刷新」，测试本机代理路线与 agy CLI 状态。'
    box.appendChild(el('span', { class: 'hint', text: tip }))
    return
  }
  const timeText = state.checkedAt ? new Date(state.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
  const routeText = state.proxyUrl
    ? `${state.proxyUrl}（${state.proxySource || '代理'}）`
    : (state.proxySource || '')
  if (!state.ok) {
    box.appendChild(el('div', { style: 'color:#ffb3c1', text: state.error || '未能读取反重力额度' }))
    const meta = [timeText ? ('检测时间：' + timeText) : '', routeText ? ('路线：' + routeText) : '', state.executable ? ('CLI：' + state.executable) : ''].filter(Boolean).join(' · ')
    if (meta) box.appendChild(el('div', { class: 'hint', text: meta }))
    return
  }
  const header = [
    state.plan || 'Antigravity',
    Number.isFinite(state.credits) ? ('AI Credits: ' + state.credits) : '',
    routeText ? ('出口路线：' + routeText) : '',
    timeText ? ('更新于 ' + timeText) : '',
  ].filter(Boolean).join(' · ')
  box.appendChild(el('div', { class: 'hint', style: 'margin:0 0 6px;color:#c8b6ea', text: header }))
  if (Array.isArray(state.items) && state.items.length) {
    for (const item of state.items) {
      const pct = Math.min(100, Math.max(0, Number(item.percent) || 0))
      const cls = pct <= 20 ? 'agyFill low' : (pct <= 50 ? 'agyFill warn' : 'agyFill')
      const right = pct + '%' + (item.resetText ? (' · ' + item.resetText) : '')
      const fill = el('div', { class: cls })
      fill.style.width = pct + '%'
      box.appendChild(el('div', { class: 'agyItem', title: item.detail || item.label }, [
        el('div', { class: 'agyItemHead' }, [el('span', { text: item.label }), el('span', { text: right })]),
        el('div', { class: 'agyBar' }, [fill]),
      ]))
    }
  } else {
    box.appendChild(el('div', { class: 'hint', text: state.planSummary || state.summary || '已连接 agy CLI' }))
  }
}

async function refreshAgyNow() {
  if (typeof api.agyQuotaRefresh !== 'function') return
  const btn = $('agyRefresh')
  const box = $('agyQuotaBox')
  btn.disabled = true
  btn.textContent = '检测中…'
  if (box) box.innerHTML = '<span class="hint">正在检查代理并调用 agy usage --json（双跳代理可能需 5–15 秒）…</span>'
  try {
    const result = await api.agyQuotaRefresh({
      cliPath: $('agyCliPath').value.trim(),
      proxyMode: $('agyProxyMode').value,
      proxyUrl: $('agyProxyUrl').value.trim(),
      requireProxy: $('agyRequireProxy').checked,
    })
    snapshot.agyQuota = result
    renderAgyQuota(result)
  } catch (error) {
    renderAgyQuota({ ok: false, error: '检测失败：' + error.message, checkedAt: Date.now() })
  } finally {
    btn.disabled = false
    btn.textContent = '立即检测 / 刷新'
  }
}

function syncGreetState() {
  const on = Number($('greetIntervalMinutes').value) > 0
  $('greetInAllModes').disabled = !on
  $('greetInAllModes').style.opacity = on ? '1' : '0.45'
}

/** Update the tuck-reveal slider bounds and visibility to match the currently picked skin. */
function syncTuckForSkin(initialValue) {
  const manifest = editorManifest()
  const s = snapshot.settings
  const min = (s.tuckLimit && s.tuckLimit.min) || 0.5
  const max = (manifest && manifest.tuck && manifest.tuck.max) || (s.tuckLimit && s.tuckLimit.max) || 0.75
  const tuck = $('tuckVisible')
  tuck.min = String(min)
  tuck.max = String(max)
  const raw = initialValue === undefined ? Number(tuck.value) : Number(initialValue)
  const clamped = Math.min(max, Math.max(min, Number.isFinite(raw) ? raw : max))
  bindRange('tuckVisible', clamped, v => Math.round(v * 100) + '%')
  $('tuckRow').style.display = manifest && manifest.tuck ? '' : 'none'
}

/** The rule boxes are pointless while the switch is off, so they follow it. */
function syncFollowState() {
  const on = $('followApps').checked
  for (const id of ['rulesWorking', 'rulesRelax']) {
    $(id).disabled = !on
    $(id).style.opacity = on ? '1' : '0.45'
  }
}

/** The interval slider means nothing while 报时 is off. */
function syncTuckClockState() {
  const on = $('tuckClock').checked
  const slider = $('tuckClockMinutes')
  slider.disabled = !on
  slider.style.opacity = on ? '1' : '0.45'
}

/** Accepts newlines, commas, spaces and semicolons: people paste lists all sorts of ways. */
function parseRuleList(value) {
  return [...new Set(String(value || '')
    .split(/[\s,;，、]+/)
    .map(item => item.trim().toLowerCase().replace(/\.exe$/, ''))
    .filter(Boolean))]
}

// The action-pool editor always describes the skin picked in the 形象 section, not the one
// that happens to be running: pools are per skin, so they have to follow the picker.
function editorManifest() {
  const manifests = snapshot.manifests || {}
  return manifests[pickedSkin] || snapshot.skin
}

// Cached data URLs for skin-driven emblem overlays (e.g. rotating right-side 6-loop knot on think).
const overlayUrlCache = new Map()
function overlayDataUrl(type) {
  if (overlayUrlCache.has(type)) return overlayUrlCache.get(type)
  if (type !== 'knot6') return null
  const c = document.createElement('canvas')
  const dim = 256
  c.width = dim
  c.height = dim
  const g = c.getContext('2d')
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
  const url = c.toDataURL('image/png')
  overlayUrlCache.set(type, url)
  return url
}

function overlayRectInBox(boxW, boxH, frame, overlay) {
  const fw = (frame && frame.width) || 680
  const fh = (frame && frame.height) || 1008
  const scale = Math.min(boxW / fw, boxH / fh)
  const ox = (boxW - fw * scale) / 2
  const oy = (boxH - fh * scale) / 2
  return {
    left: ox + overlay.x * scale,
    top: oy + overlay.y * scale,
    dim: overlay.size * 1.32 * scale,
  }
}

// One chip per action, with its first frame as a thumbnail. Short click selects/deselects,
// long press opens the enlarged animated preview.
function renderPools() {
  const box = $('pools')
  box.innerHTML = ''
  const manifest = editorManifest()
  const files = manifest.animationFiles || {}
  const overlays = manifest.animationOverlay || {}
  const names = manifest.poolAnimations || manifest.animations || []
  const owner = $('poolOwner')
  if (owner) owner.textContent = '下面这些属于「' + (manifest.name || manifest.id) + '」：换形象时分组会跟着换（贴边用的 peek 素材不在这里，它们是独立的）。'
  for (const mode of MODES) {
    const selected = new Set((manifest.states || {})[mode] || [])
    const wrap = el('div', { class: 'pool' })
    wrap.appendChild(el('h3', {}, [
      el('span', { text: MODE_LABEL[mode] + ' ' }),
      el('span', { class: 'hint poolCount', id: 'poolCount-' + mode, text: '' }),
    ]))
    const grid = el('div', { class: 'poolGrid' })
    for (const name of names) {
      const input = el('input', { type: 'checkbox' })
      input.checked = selected.has(name)
      input.dataset.mode = mode
      input.dataset.animation = name
      input.className = 'poolToggle'
      const file = files[name]
      const ov = overlays[name]
      let thumb = null
      if (file) {
        const thumbChildren = [el('img', { class: 'chipImg', src: '../skins/' + manifest.id + '/' + file, alt: name })]
        if (ov) {
          const url = overlayDataUrl(ov.type)
          if (url) {
            const rect = overlayRectInBox(60, 66, manifest.frame, ov)
            const ovImg = el('img', { class: 'chipOverlay', src: url, alt: '' })
            ovImg.style.left = rect.left.toFixed(1) + 'px'
            ovImg.style.top = rect.top.toFixed(1) + 'px'
            ovImg.style.width = rect.dim.toFixed(1) + 'px'
            ovImg.style.height = rect.dim.toFixed(1) + 'px'
            thumbChildren.push(ovImg)
          }
        }
        thumb = el('div', { class: 'chipThumb' }, thumbChildren)
      }
      const chip = el('div', {
        class: 'actionChip' + (input.checked ? ' on' : ''),
        role: 'checkbox',
        tabindex: '0',
        'aria-checked': String(input.checked),
        title: '点一下选中/取消，长按放大预览',
      }, [
        input,
        thumb,
        el('span', { text: name }),
      ])
      const toggle = () => {
        input.checked = !input.checked
        chip.classList.toggle('on', input.checked)
        chip.setAttribute('aria-checked', String(input.checked))
        updatePoolCounts()
      }
      chip.addEventListener('click', () => {
        if (suppressChipClick) { suppressChipClick = false; return }
        toggle()
      })
      chip.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        toggle()
      })
      // long press = enlarged preview that plays the animation
      chip.addEventListener('pointerdown', () => startLongPress(name))
      for (const type of ['pointerup', 'pointerleave', 'pointercancel']) {
        chip.addEventListener(type, cancelLongPress)
      }
      grid.appendChild(chip)
    }
    wrap.appendChild(grid)
    box.appendChild(wrap)
  }
  updatePoolCounts()
}

// ---------------------------------------------------------------- action preview
const LONG_PRESS_MS = 420
let longPressTimer = 0
let suppressChipClick = false
let previewFrameTimer = 0

function startLongPress(name) {
  cancelLongPress()
  longPressTimer = setTimeout(() => {
    // the click that follows the release must not toggle the chip
    suppressChipClick = true
    setTimeout(() => { suppressChipClick = false }, 800)
    openPreview(name)
  }, LONG_PRESS_MS)
}

function cancelLongPress() {
  if (longPressTimer) clearTimeout(longPressTimer)
  longPressTimer = 0
}

function openPreview(name) {
  const manifest = editorManifest()
  const frames = (manifest.animationFrames || {})[name] || []
  const motion = (manifest.animationMotion || {})[name] || 'none'
  const overlay = (manifest.animationOverlay || {})[name] || null
  if (!frames.length) return
  const image = $('previewImage')
  const ovEl = $('previewOverlay')
  const layer = $('preview')
  $('previewName').textContent = name
  $('previewMotion').textContent = overlay && motion === 'none'
    ? '右侧六瓣结缓慢旋转'
    : (motion === 'none' ? (frames.length > 1 ? frames.length + ' 帧' : '静止立绘') : '动作：' + motion)
  let index = 0
  const show = () => {
    image.src = '../skins/' + manifest.id + '/' + frames[index].file
    // restart the CSS motion so every preview looks the same
    image.className = 'previewArt motion-' + motion
  }
  show()
  if (ovEl) {
    const url = overlay ? overlayDataUrl(overlay.type) : null
    if (overlay && url) {
      const rect = overlayRectInBox(360, 420, manifest.frame, overlay)
      ovEl.src = url
      ovEl.style.left = rect.left.toFixed(1) + 'px'
      ovEl.style.top = rect.top.toFixed(1) + 'px'
      ovEl.style.width = rect.dim.toFixed(1) + 'px'
      ovEl.style.height = rect.dim.toFixed(1) + 'px'
      ovEl.style.setProperty('--spin-ms', ((overlay.periodMs || 12000) / 1000) + 's')
      ovEl.className = 'previewOverlay spin'
      ovEl.hidden = false
    } else {
      ovEl.hidden = true
      ovEl.className = 'previewOverlay'
    }
  }
  if (previewFrameTimer) clearTimeout(previewFrameTimer)
  previewFrameTimer = 0
  if (frames.length > 1) {
    const step = () => {
      const delay = Math.max(60, frames[index].ms || 1000)
      previewFrameTimer = setTimeout(() => {
        index = (index + 1) % frames.length
        show()
        step()
      }, delay)
    }
    step()
  }
  layer.hidden = false
}

function closePreview() {
  if (previewFrameTimer) clearTimeout(previewFrameTimer)
  previewFrameTimer = 0
  cancelLongPress()
  const ovEl = $('previewOverlay')
  if (ovEl) { ovEl.hidden = true; ovEl.className = 'previewOverlay' }
  $('preview').hidden = true
}

function poolSelection() {
  const out = {}
  for (const toggle of document.querySelectorAll('.poolToggle')) {
    const mode = toggle.dataset.mode
    if (!out[mode]) out[mode] = []
    if (toggle.checked) out[mode].push(toggle.dataset.animation)
  }
  return out
}

function updatePoolCounts() {
  const picked = poolSelection()
  for (const mode of MODES) {
    const node = $('poolCount-' + mode)
    if (!node) continue
    const count = (picked[mode] || []).length
    node.textContent = count ? count + ' 个动作' : '（空 · 用形象包默认）'
  }
}

function lineKeys() {
  const manifest = editorManifest()
  const keys = Object.keys((manifest && manifest.lines) || {})
  return keys.sort((a, b) => {
    const ia = ORDER.indexOf(a)
    const ib = ORDER.indexOf(b)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b)
  })
}

function renderLines() {
  const box = $('lines')
  box.innerHTML = ''
  const manifest = editorManifest()
  const mapping = (manifest && manifest.lineAnimations) || {}
  const animations = manifest.animations || []
  box.appendChild(el('p', {
    class: 'hint',
    text: '以下台词属于「' + (manifest.name || manifest.id) + '」，各形象独立保存（含 Agent 联动台词，支持 {agent} / {span} / {time} 占位符）。',
  }))
  for (const key of lineKeys()) {
    const row = el('div', { class: 'lineRow' })
    const select = el('select', {})
    select.appendChild(el('option', { value: 'auto', text: '立绘：按原状态' }))
    select.appendChild(el('option', { value: 'random', text: '立绘：随机待机动作' }))
    for (const name of animations) select.appendChild(el('option', { value: name, text: '立绘：' + name }))
    select.value = mapping[key] || 'auto'
    select.dataset.key = key
    select.className = 'lineAnim'

    const ta = el('textarea', {})
    ta.dataset.key = key
    ta.className = 'lineText'
    ta.value = (manifest.lines[key] || []).join('\n')

    const labelText = LINE_LABEL[key] ? (LINE_LABEL[key] + ' · ' + key) : key
    row.appendChild(el('div', { class: 'lineHead' }, [
      el('code', { text: labelText }),
      select,
      el('span', { class: 'hint', text: '（' + (manifest.lines[key] || []).length + ' 句）' }),
    ]))
    row.appendChild(ta)

    const windows = manifest.lineWindows && manifest.lineWindows[key]
    if (Array.isArray(windows) && windows.length) {
      windows.forEach((win, index) => {
        const label = hhmm(win.from) + ' – ' + hhmm(win.to)
        const wta = el('textarea', {})
        wta.dataset.key = key
        wta.dataset.window = String(index)
        wta.className = 'windowText'
        wta.value = (win.list || []).join('\n')
        row.appendChild(el('p', { class: 'hint', text: '时段 ' + label + ' 专用台词（留空则用上面的兜底台词）' }))
        row.appendChild(wta)
      })
    }
    box.appendChild(row)
  }
}

function renderQuickMenu() {
  const box = $('quickMenu')
  box.innerHTML = ''
  const enabled = (snapshot.overrides.quickMenu || {}).demoStates
  const upgraded = Array.isArray(enabled) && enabled.length >= 6 && enabled.includes('idle') && !enabled.includes('delegate')
    ? [...enabled, 'delegate']
    : enabled
  const current = Array.isArray(upgraded) && upgraded.length ? upgraded : DEMO.map(item => item[1])
  for (const [label, state] of DEMO) {
    const input = el('input', { type: 'checkbox' })
    input.value = state
    input.checked = current.includes(state)
    input.className = 'quickToggle'
    box.appendChild(el('label', {}, [input, el('span', { text: label })]))
  }
}

// main.js keeps 1..8 lines of at most 120 characters and silently drops the rest, so the
// page has to refuse the save instead of letting text vanish without a word.
const MAX_LINES = 8
const MAX_CHARS = 120

function validateLines() {
  const issues = []
  for (const area of document.querySelectorAll('.lineText, .windowText')) {
    const key = area.dataset.key
    const where = area.dataset.window === undefined ? key : key + '（时段 ' + (Number(area.dataset.window) + 1) + '）'
    const lines = area.value.split('\n').map(s => s.trim()).filter(Boolean)
    if (lines.length > MAX_LINES) issues.push(where + '：' + lines.length + ' 句超过 ' + MAX_LINES + ' 句')
    const long = lines.find(text => text.length > MAX_CHARS)
    if (long) issues.push(where + '：有一句 ' + long.length + ' 字，超过 ' + MAX_CHARS + ' 字')
  }
  return issues
}

function sameList(a, b) {
  const left = Array.isArray(a) ? a : []
  const right = Array.isArray(b) ? b : []
  return left.length === right.length && left.every((item, idx) => item === right[idx])
}

function collect() {
  const manifest = editorManifest()
  const defaultLines = (manifest && manifest.defaultLines) || (manifest && manifest.lines) || {}
  const defaultLineWindows = (manifest && manifest.defaultLineWindows) || (manifest && manifest.lineWindows) || {}
  // Only store lines that actually differ from the skin's defaults so saving size/pace
  // does not freeze one skin's default text into global pet-overrides.json forever.
  const lines = {}
  for (const ta of document.querySelectorAll('.lineText')) {
    const key = ta.dataset.key
    const entered = ta.value.split('\n').map(s => s.trim()).filter(Boolean)
    if (!sameList(entered, defaultLines[key])) lines[key] = entered
  }
  const rawWindows = {}
  for (const ta of document.querySelectorAll('.windowText')) {
    const key = ta.dataset.key
    const index = Number(ta.dataset.window)
    rawWindows[key] = rawWindows[key] || []
    rawWindows[key][index] = { list: ta.value.split('\n').map(s => s.trim()).filter(Boolean) }
  }
  const lineWindows = {}
  for (const [key, wins] of Object.entries(rawWindows)) {
    const base = Array.isArray(defaultLineWindows[key]) ? defaultLineWindows[key] : []
    const changed = wins.some((entry, idx) => !sameList(entry && entry.list, base[idx] && base[idx].list))
    if (changed) lineWindows[key] = wins
  }
  const lineAnimations = {}
  for (const select of document.querySelectorAll('.lineAnim')) {
    if (select.value && select.value !== 'auto') lineAnimations[select.dataset.key] = select.value
  }
  const demoStates = [...document.querySelectorAll('.quickToggle')].filter(i => i.checked).map(i => i.value)
  const modeRadio = document.querySelector('input[name="mode"]:checked')
  const skinSizes = collectSkinSizes()
  const activeSize = Number.isFinite(skinSizes[pickedSkin]) ? skinSizes[pickedSkin] : Number($('size').value)
  return {
    settings: {
      size: activeSize,
      skinSizes,
      brightness: Number($('brightness').value),
      saturation: Number($('saturation').value),
      tuckVisible: Number($('tuckVisible').value),
      mode: modeRadio ? modeRadio.value : 'idle',
      autoStart: $('autoStart').checked,
      followIdle: $('followIdle').checked,
      idleSleepMinutes: Number($('idleSleepMinutes').value),
      followApps: $('followApps').checked,
      tuckLock: $('tuckLock').checked,
      tuckClock: $('tuckClock').checked,
      tuckClockMinutes: Number($('tuckClockMinutes').value),
      // 轮换节奏 (seconds)
      rotationIdle: Number($('rotationIdle').value),
      rotationWorking: Number($('rotationWorking').value),
      rotationRelax: Number($('rotationRelax').value),
      rotationHold: Number($('rotationHold').value),
      greetIntervalMinutes: Number($('greetIntervalMinutes').value),
      greetInAllModes: $('greetInAllModes').checked,
      agyQuotaEnabled: $('agyQuotaEnabled').checked,
      agyQuotaMinutes: Number($('agyQuotaMinutes').value),
      agyQuotaLowThreshold: Number($('agyQuotaLowThreshold').value),
      agyCliPath: $('agyCliPath').value.trim(),
      agyProxyMode: $('agyProxyMode').value,
      agyProxyUrl: $('agyProxyUrl').value.trim(),
      agyRequireProxy: $('agyRequireProxy').checked,
      agentBridgeEnabled: Boolean($('agentBridgeEnabled') && $('agentBridgeEnabled').checked),
      agentBridgePort: currentBridgePort(),
      agentBridgeToolPoses: $('agentBridgeToolPoses') ? $('agentBridgeToolPoses').checked : true,
      agentBridgeWorkBubbles: Boolean($('agentBridgeWorkBubbles') && $('agentBridgeWorkBubbles').checked),
      agentBridgeTuckNotify: $('agentBridgeTuckNotify') ? $('agentBridgeTuckNotify').checked : true,
      agentBridgeAllowClock: Boolean($('agentBridgeAllowClock') && $('agentBridgeAllowClock').checked),
      skin: pickedSkin,
    },
    appRules: {
      working: parseRuleList($('rulesWorking').value),
      relax: parseRuleList($('rulesRelax').value),
    },
    lines,
    lineWindows,
    lineAnimations,
    quickMenu: { demoStates },
    states: poolSelection(),
  }
}

async function save() {
  const status = $('status')
  const issues = validateLines()
  const pools = poolSelection()
  for (const mode of MODES) {
    if (!(pools[mode] || []).length) issues.push(MODE_LABEL[mode] + '：至少要留一个动作')
  }
  if (issues.length) {
    status.textContent = '没保存：' + issues.slice(0, 2).join('；') + (issues.length > 2 ? ' 等 ' + issues.length + ' 处' : '')
    return
  }
  status.textContent = '保存中…'
  const result = await api.settingsSave(collect())
  if (result && result.ok) {
    snapshot = result.snapshot
    pickedSkin = snapshot.settings.skin
    renderSkins()
    renderDisplay()
    renderPools()
    renderLines()
    renderQuickMenu()
    setTimeout(refreshAgentBridgeStatus, 150)
    status.textContent = '已保存并应用 ✓'
    setTimeout(() => { if (status.textContent.startsWith('已保存')) status.textContent = '' }, 2200)
  } else {
    status.textContent = '保存失败：' + ((result && result.error) || '未知错误')
  }
}

async function resetOverrides() {
  const status = $('status')
  if (typeof api.settingsReset !== 'function') return
  status.textContent = '正在恢复默认…'
  const result = await api.settingsReset()
  if (result && result.ok) {
    snapshot = result.snapshot
    pickedSkin = snapshot.settings.skin
    renderSkins()
    renderDisplay()
    renderPools()
    renderLines()
    renderQuickMenu()
    status.textContent = '已恢复默认台词与分组 ✓'
    setTimeout(() => { if (status.textContent.startsWith('已恢复')) status.textContent = '' }, 2200)
  } else {
    status.textContent = '恢复失败：' + ((result && result.error) || '未知错误')
  }
}

function switchTab(tabId) {
  for (const btn of document.querySelectorAll('.tabBtn')) {
    const active = btn.dataset.tab === tabId
    btn.classList.toggle('active', active)
    btn.setAttribute('aria-selected', String(active))
  }
  for (const pane of document.querySelectorAll('.tabPane')) {
    pane.classList.toggle('active', pane.id === 'pane-' + tabId)
  }
}

async function boot() {
  snapshot = await api.settingsLoad()
  pickedSkin = snapshot.settings.skin
  renderSkins()
  renderDisplay()
  renderPools()
  renderLines()
  renderQuickMenu()
  const tabBar = $('settingsTabs')
  if (tabBar) {
    tabBar.addEventListener('click', event => {
      const btn = event.target && event.target.closest('.tabBtn[data-tab]')
      if (btn) switchTab(btn.dataset.tab)
    })
  }
  $('save').onclick = save
  if ($('reset')) $('reset').onclick = resetOverrides
  $('close').onclick = () => api.settingsClose()
  $('previewClose').onclick = closePreview
  $('followApps').addEventListener('change', syncFollowState)
  $('tuckClock').addEventListener('change', syncTuckClockState)
  $('agyQuotaEnabled').addEventListener('change', syncAgyState)
  $('agyProxyMode').addEventListener('change', syncAgyState)
  $('agyRefresh').onclick = refreshAgyNow
  if ($('agentBridgePort')) $('agentBridgePort').addEventListener('input', syncAgentCustomCmd)
  if ($('agentRefreshStatus')) $('agentRefreshStatus').onclick = refreshAgentBridgeStatus
  if ($('agentSimBtns')) {
    $('agentSimBtns').addEventListener('click', async event => {
      const btn = event.target && event.target.closest('button[data-sim]')
      if (!btn || typeof api.agentSimulate !== 'function') return
      const state = btn.dataset.sim
      const res = await api.agentSimulate({ state, agent: '模拟测试' })
      if (res && res.status) {
        snapshot.agentBridge = res.status
        renderAgentBridge(res.status)
      }
    })
  }
  $('greetIntervalMinutes').addEventListener('input', syncGreetState)
  if ($('resetLook')) {
    $('resetLook').onclick = () => {
      bindRange('brightness', 1, v => Math.round(v * 100) + '%')
      bindRange('saturation', 1, v => Math.round(v * 100) + '%')
    }
  }
  $('preview').addEventListener('click', event => { if (event.target === $('preview')) closePreview() })
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closePreview() })
  window.addEventListener('blur', cancelLongPress)
}

boot().catch(error => { $('status').textContent = '加载失败：' + error.message })
