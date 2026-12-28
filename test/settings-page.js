'use strict'
// Smoke test for the settings page. It needs a real renderer, so run it with Electron, not
// with plain node:
//
//   <package>\runtime\electron.exe <package>\app\test\settings-page.js
//
// Covers: three rotation pools rendered from the picked skin (tuck art excluded), the pool
// set following the skin picker, long-press action preview, mode radios, autostart, sliders.

const path = require('node:path')
const { app, BrowserWindow, ipcMain } = require('electron')

app.disableHardwareAcceleration()

const APP_DIR = path.join(__dirname, '..')
const problems = []
const ok = (condition, message) => { if (!condition) problems.push(message) }

const { loadSkin } = require(path.join(APP_DIR, 'lib', 'skin'))

function manifestOf(id, dir) {
  const skin = loadSkin(dir)
  const names = Object.keys(skin.animations)
  const tuck = skin.tuck || {}
  const isTuck = name => /^peek/i.test(name) ||
    [tuck.big, tuck.small].some(base => base && (name === base || name === base + '-right'))
  return {
    id,
    name: skin.name,
    frame: skin.frame,
    tuck: skin.tuck,
    states: skin.states,
    animations: names,
    poolAnimations: names.filter(name => !isTuck(name)),
    animationFiles: Object.fromEntries(names.map(name => [name, skin.animations[name].frames[0].file])),
    animationFrames: Object.fromEntries(names.map(name => [name, skin.animations[name].frames.map(frame => ({ file: frame.file, ms: frame.ms }))])),
    animationMotion: Object.fromEntries(names.map(name => [name, skin.animations[name].motion || null])),
    lines: skin.lines,
    lineWindows: skin.lineWindows || null,
    defaultLines: skin.lines,
    defaultLineWindows: skin.lineWindows || null,
  }
}

async function main() {
  const manifests = {
    gemini: manifestOf('gemini', path.join(APP_DIR, 'skins', 'gemini')),
    'gemini-standard': manifestOf('gemini-standard', path.join(APP_DIR, 'skins', 'gemini-standard')),
  }
  const live = manifests.gemini
  const snapshot = {
    settings: {
      size: 100,
      skinSizes: { gemini: 115, 'gemini-standard': 160 },
      tuckVisible: 0.75,
      tuckLimit: { min: 0.5, max: 0.75 },
      brightness: 1,
      saturation: 1,
      mode: 'relax',
      autoStart: true,
      followIdle: true,
      idleSleepMinutes: 10,
      followApps: false,
      tuckLock: false,
      tuckClock: true,
      tuckClockMinutes: 30,
      rotation: { idle: 45, working: 4, relax: 10, hold: 2.5 },
      rotationLimit: {
        idle: { min: 5, max: 180 },
        working: { min: 2, max: 60 },
        relax: { min: 4, max: 120 },
        hold: { min: 1, max: 10 },
      },
      agyQuotaEnabled: false,
      agyQuotaMinutes: 10,
      agyQuotaLowThreshold: 20,
      agyCliPath: '',
      agyProxyMode: 'auto',
      agyProxyUrl: '',
      agyRequireProxy: true,
      greetIntervalMinutes: 30,
      greetInAllModes: true,
      agentBridgeEnabled: false,
      agentBridgePort: 27182,
      agentBridgeWorkBubbles: false,
      agentBridgeTuckNotify: true,
      agentBridgeToolPoses: true,
      agentBridgeAllowClock: false,
      skin: 'gemini',
    },
    agyQuota: null,
    agentBridge: {
      running: false,
      port: 27182,
      error: '',
      activeCount: 0,
      active: null,
      lastEvent: null,
      agents: [
        { id: 'antigravity', label: 'Antigravity', canInstall: true, detected: true, installed: false, note: 'demo', targetPath: 'C:\\demo\\agy' },
        { id: 'qoder', label: 'Qoder / Qoder CN', canInstall: true, detected: true, installed: false, note: 'demo', targetPath: 'C:\\demo\\qoder' },
        { id: 'dsh', label: 'DeepSeek Harness（词元工坊）', canInstall: true, detected: true, installed: false, note: 'demo', targetPath: 'C:\\demo\\dsh' },
      ],
    },
    skins: [{ id: 'gemini', label: 'Q版' }, { id: 'gemini-standard', label: '标准版' }],
    skin: live,
    manifests,
    overrides: { lines: {}, lineAnimations: {}, quickMenu: {}, states: {} },
    // the real snapshot ships these; the page fills the rule boxes from them
    appRules: {
      working: ['wps', 'code', '词元工坊', 'winword', 'excel', 'pycharm64'],
      relax: ['steam', 'potplayermini64', 'bilibili', 'vlc'],
    },
  }
  ipcMain.handle('settings:load', () => snapshot)
  const saves = []
  let resetCalls = 0
  ipcMain.handle('settings:save', (_event, payload) => {
    saves.push(payload)
    return { ok: true, snapshot, saved: payload && payload.settings }
  })
  ipcMain.handle('settings:reset-overrides', () => {
    resetCalls += 1
    return { ok: true, snapshot }
  })
  let agyRefreshCalls = 0
  let agyRefreshArg = null
  ipcMain.handle('agy:quota-refresh', (_event, opts) => {
    agyRefreshCalls += 1
    agyRefreshArg = opts
    return {
      ok: true,
      status: 'ok',
      checkedAt: Date.now(),
      proxyUrl: 'http://127.0.0.1:7897',
      proxySource: 'Antigravity 配置',
      plan: 'Google AI Pro',
      credits: 30,
      items: [{ group: 'Gemini Models', bucketId: '5h', label: 'Gemini Models (5小时)', detail: 'Models: Gemini Neon', percent: 72, resetAt: null, resetText: '2小时后重置' }],
      lowestPercent: 72,
      summary: '反重力剩余额度：Gemini Models (5小时) 72%',
    }
  })
  ipcMain.handle('agent:status', () => snapshot.agentBridge)
  ipcMain.handle('agent:simulate', () => ({ ok: true, status: snapshot.agentBridge }))
  ipcMain.handle('agent:snippet', () => '{}')
  ipcMain.on('settings:close', () => {})

  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 900,
    webPreferences: {
      preload: path.join(APP_DIR, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  const errors = []
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) errors.push(message)
  })
  await win.loadFile(path.join(APP_DIR, 'renderer', 'settings.html'))
  await new Promise(resolve => setTimeout(resolve, 1200))

  const report = await win.webContents.executeJavaScript(`(async () => {
    const poolNames = () => [...document.querySelectorAll('.actionChip span')].map(node => node.textContent)
    const countChips = () => document.querySelectorAll('.actionChip').length
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    const view = {
      status: (document.getElementById('status') || {}).textContent || '',
      pools: document.querySelectorAll('.pool').length,
      chips: countChips(),
      names: poolNames().slice(0, 200),
      images: document.querySelectorAll('.actionChip img').length,
      brokenImages: [...document.querySelectorAll('.actionChip img')].filter(image => !image.naturalWidth).length,
      modes: [...document.querySelectorAll('input[name="mode"]')].map(r => r.value + ':' + r.checked),
      autoStart: document.getElementById('autoStart').checked,
      tuckMin: document.getElementById('tuckVisible').min,
      tuckMax: document.getElementById('tuckVisible').max,
      lineEditors: document.querySelectorAll('.lineText').length,
      counts: ['idle', 'working', 'relax'].map(mode => (document.getElementById('poolCount-' + mode) || {}).textContent || ''),
      owner: (document.getElementById('poolOwner') || {}).textContent || '',
      followIdle: document.getElementById('followIdle').checked,
      idleMinutes: document.getElementById('idleSleepMinutesV').textContent,
      followApps: document.getElementById('followApps').checked,
      rulesWorking: (document.getElementById('rulesWorking').value || '').split(String.fromCharCode(10)).filter(Boolean).length,
      rulesRelax: (document.getElementById('rulesRelax').value || '').split(String.fromCharCode(10)).filter(Boolean).length,
      rulesDisabled: document.getElementById('rulesWorking').disabled,
      tuckLock: document.getElementById('tuckLock').checked,
      tuckClock: document.getElementById('tuckClock').checked,
      clockMinutes: document.getElementById('tuckClockMinutesV').textContent,
      clockSliderDisabled: document.getElementById('tuckClockMinutes').disabled,
      rotationIdle: document.getElementById('rotationIdleV').textContent,
      rotationWorking: document.getElementById('rotationWorkingV').textContent,
      rotationRelax: document.getElementById('rotationRelaxV').textContent,
      rotationHold: document.getElementById('rotationHoldV').textContent,
      rotationIdleMin: document.getElementById('rotationIdle').min,
      rotationIdleMax: document.getElementById('rotationIdle').max,
    }

    // pick the standard skin: the pools must be re-rendered for it
    const skinChips = [...document.querySelectorAll('#skins .skin')]
    skinChips[1].click()
    await wait(60)
    view.afterPickChips = countChips()
    view.afterPickNames = poolNames()
    view.afterPickOwner = (document.getElementById('poolOwner') || {}).textContent || ''

    // back to the Q skin, then long-press one action to open the enlarged preview
    skinChips[0].click()
    await wait(60)
    const chip = [...document.querySelectorAll('.actionChip')].find(node => node.querySelector('span').textContent === 'yawn')
    chip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await wait(700)
    view.previewOpen = !document.getElementById('preview').hidden
    view.previewSrc = document.getElementById('previewImage').getAttribute('src')
    view.previewMotion = document.getElementById('previewMotion').textContent
    chip.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    document.getElementById('previewClose').click()
    await wait(50)
    view.previewClosed = document.getElementById('preview').hidden

    // an action with a programmatic motion must get the matching CSS animation
    const floatChip = [...document.querySelectorAll('.actionChip')].find(node => node.querySelector('span').textContent === 'float')
    floatChip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await wait(700)
    view.motionOpen = !document.getElementById('preview').hidden
    view.motionClass = document.getElementById('previewImage').className
    view.motionLabel = document.getElementById('previewMotion').textContent
    floatChip.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    document.getElementById('previewClose').click()
    await wait(50)

    // test Antigravity quota UI refresh button
    document.getElementById('agyQuotaEnabled').click()
    document.getElementById('agyRefresh').click()
    await wait(120)
    view.agyEnabled = document.getElementById('agyQuotaEnabled').checked
    view.agyBoxText = (document.getElementById('agyQuotaBox') || {}).textContent || ''
    view.agyBars = document.querySelectorAll('.agyItem').length
    view.greetIntervalLabel = (document.getElementById('greetIntervalMinutesV') || {}).textContent || ''
    view.greetInAllModes = document.getElementById('greetInAllModes').checked
    view.hasResetLook = Boolean(document.getElementById('resetLook'))
    view.skinSizeSliders = [...document.querySelectorAll('.skinSizeRange')].map(el => el.dataset.skin + ':' + el.value)
    // toggle agent bridge options to verify collect() forwards them
    document.querySelector('.tabBtn[data-tab="agent"]').click()
    await wait(30)
    view.agentPaneActive = document.getElementById('pane-agent').classList.contains('active')
    view.tabCount = document.querySelectorAll('.tabBtn').length
    document.getElementById('agentBridgeEnabled').click()
    document.getElementById('agentBridgeWorkBubbles').click()
    document.getElementById('agentBridgeAllowClock').click()
    view.agentRows = document.querySelectorAll('.agentRow').length
    view.agentSimButtons = document.querySelectorAll('#agentSimBtns button').length
    return view
  })()`)

  // Saving once proves the four 轮换节奏 sliders really reach the main process under the keys
  // main.js reads (a label-only control would silently save nothing), and unchanged lines
  // are not frozen into global overrides.
  await win.webContents.executeJavaScript(`document.getElementById('save').click()`)
  await new Promise(resolve => setTimeout(resolve, 600))
  const savedPayload = saves.length ? saves[saves.length - 1] : null
  const savedSettings = savedPayload ? savedPayload.settings : null
  await win.webContents.executeJavaScript(`document.getElementById('reset').click()`)
  await new Promise(resolve => setTimeout(resolve, 300))

  const qNames = manifests.gemini.poolAnimations
  const stdNames = manifests['gemini-standard'].poolAnimations
  ok(report.status === '', 'settings: the page reported "' + report.status + '"')
  ok(report.pools === 3, 'settings: expected 3 pool blocks, got ' + report.pools)
  ok(report.chips === qNames.length * 3, 'settings: expected ' + (qNames.length * 3) + ' chips (' + qNames.length + ' actions x 3), got ' + report.chips)
  ok(report.images === report.chips, 'settings: not every chip has a thumbnail')
  ok(report.brokenImages === 0, 'settings: ' + report.brokenImages + ' thumbnails failed to load')
  ok(!qNames.includes('peek-out') && !report.names.includes('peek-out'), 'settings: tuck art is offered as a pool action')
  ok(report.modes.join(',') === 'idle:false,working:false,relax:true', 'settings: the mode radio did not follow the snapshot')
  ok(report.autoStart === true, 'settings: the autostart checkbox did not follow the snapshot')
  ok(report.tuckMin === '0.5' && report.tuckMax === '0.75', 'settings: reveal slider range is ' + report.tuckMin + '..' + report.tuckMax)
  ok(report.lineEditors > 0, 'settings: no line editors were rendered')
  ok(report.counts.every(text => text.includes('个动作')), 'settings: pool counters missing: ' + report.counts.join(' / '))
  ok(report.owner.includes(manifests.gemini.name), 'settings: the pool owner line does not name the picked skin: ' + report.owner)
  // 系统联动 section
  ok(report.followIdle === true, 'settings: the idle-nap switch did not follow the snapshot')
  ok(String(report.idleMinutes).includes('10'), 'settings: the idle threshold label is "' + report.idleMinutes + '"')
  ok(report.followApps === false, 'settings: the follow-apps switch should start off')
  ok(report.rulesDisabled === true, 'settings: the rule boxes must be disabled while the switch is off')
  ok(report.rulesWorking > 5 && report.rulesRelax > 3, 'settings: the default rule lists are missing (' + report.rulesWorking + '/' + report.rulesRelax + ')')
  // 贴边 behaviour
  ok(report.tuckLock === false, 'settings: 贴边高优先级 did not follow the snapshot')
  ok(report.tuckClock === true, 'settings: 贴边报时 did not follow the snapshot')
  ok(String(report.clockMinutes).includes('30'), 'settings: the interval label is "' + report.clockMinutes + '"')
  ok(report.clockSliderDisabled === false, 'settings: the interval slider must be usable while 报时 is on')
  // 轮换节奏 (the user-adjustable rotation rhythm)
  ok(String(report.rotationIdle).includes('45'), 'settings: the idle gap label is "' + report.rotationIdle + '"')
  ok(String(report.rotationWorking).includes('4'), 'settings: the working gap label is "' + report.rotationWorking + '"')
  ok(String(report.rotationRelax).includes('10'), 'settings: the relax gap label is "' + report.rotationRelax + '"')
  ok(String(report.rotationHold).includes('2.5'), 'settings: the hold label is "' + report.rotationHold + '"')
  ok(report.rotationIdleMin === '5' && report.rotationIdleMax === '180', 'settings: idle gap slider range is ' + report.rotationIdleMin + '..' + report.rotationIdleMax)
  ok(savedSettings && typeof savedSettings === 'object', 'settings: 保存并应用 did not reach settings:save')
  ok(savedSettings && savedSettings.rotationIdle === 45 && savedSettings.rotationWorking === 4,
    'settings: the rotation gaps were not saved: ' + JSON.stringify(savedSettings && { idle: savedSettings.rotationIdle, working: savedSettings.rotationWorking }))
  ok(savedSettings && savedSettings.rotationRelax === 10 && savedSettings.rotationHold === 2.5,
    'settings: relax/hold were not saved: ' + JSON.stringify(savedSettings && { relax: savedSettings.rotationRelax, hold: savedSettings.rotationHold }))
  ok(savedPayload && Object.keys(savedPayload.lines || {}).length === 0 && Object.keys(savedPayload.lineWindows || {}).length === 0,
    'settings: unchanged default lines must not be written into global overrides: ' + JSON.stringify(savedPayload && { lines: Object.keys(savedPayload.lines || {}), windows: Object.keys(savedPayload.lineWindows || {}) }))
  ok(resetCalls === 1, 'settings: reset button did not invoke settings:reset-overrides')
  ok(agyRefreshCalls === 1 && agyRefreshArg && agyRefreshArg.proxyMode === 'auto' && agyRefreshArg.requireProxy === true,
    'settings: agyRefresh did not pass proxy anti-leak options: ' + JSON.stringify(agyRefreshArg))
  ok(report.agyEnabled === true && report.agyBars === 1 && report.agyBoxText.includes('72%') && report.agyBoxText.includes('Antigravity 配置'),
    'settings: agy quota progress bar or route did not render: ' + JSON.stringify({ enabled: report.agyEnabled, bars: report.agyBars, text: report.agyBoxText }))
  ok(savedSettings && savedSettings.agyQuotaEnabled === true && savedSettings.agyQuotaMinutes === 10 && savedSettings.agyQuotaLowThreshold === 20 && savedSettings.agyProxyMode === 'auto' && savedSettings.agyRequireProxy === true,
    'settings: agy quota settings were not saved: ' + JSON.stringify(savedSettings && { en: savedSettings.agyQuotaEnabled, min: savedSettings.agyQuotaMinutes, low: savedSettings.agyQuotaLowThreshold, pm: savedSettings.agyProxyMode, rp: savedSettings.agyRequireProxy }))
  ok(report.hasResetLook && report.greetIntervalLabel.includes('30') && report.greetInAllModes === true,
    'settings: greet cadence or resetLook controls missing: ' + JSON.stringify({ resetLook: report.hasResetLook, greet: report.greetIntervalLabel, all: report.greetInAllModes }))
  ok(savedSettings && savedSettings.greetIntervalMinutes === 30 && savedSettings.greetInAllModes === true,
    'settings: greet cadence settings were not saved: ' + JSON.stringify(savedSettings && { gm: savedSettings.greetIntervalMinutes, ga: savedSettings.greetInAllModes }))
  ok(report.skinSizeSliders && report.skinSizeSliders.join(',') === 'gemini:115,gemini-standard:160',
    'settings: per-skin size sliders wrong: ' + JSON.stringify(report.skinSizeSliders))
  ok(savedSettings && savedSettings.skinSizes && savedSettings.skinSizes.gemini === 115 && savedSettings.skinSizes['gemini-standard'] === 160,
    'settings: per-skin skinSizes not saved: ' + JSON.stringify(savedSettings && savedSettings.skinSizes))
  ok(report.tabCount === 4 && report.agentPaneActive === true,
    'settings: tab switching failed: ' + JSON.stringify({ tabs: report.tabCount, active: report.agentPaneActive }))
  ok(report.agentRows === 3 && report.agentSimButtons >= 9,
    'settings: agent bridge UI missing rows/sim buttons: ' + JSON.stringify({ rows: report.agentRows, sims: report.agentSimButtons }))
  ok(savedSettings && savedSettings.agentBridgeEnabled === true && savedSettings.agentBridgePort === 27182 && savedSettings.agentBridgeWorkBubbles === true && savedSettings.agentBridgeTuckNotify === true && savedSettings.agentBridgeToolPoses === true && savedSettings.agentBridgeAllowClock === true,
    'settings: agent bridge settings were not saved: ' + JSON.stringify(savedSettings && { en: savedSettings.agentBridgeEnabled, port: savedSettings.agentBridgePort, wb: savedSettings.agentBridgeWorkBubbles, tn: savedSettings.agentBridgeTuckNotify, tp: savedSettings.agentBridgeToolPoses, ac: savedSettings.agentBridgeAllowClock }))

  // the pool editor follows the skin picker
  ok(report.afterPickChips === stdNames.length * 3, 'settings: after picking the standard skin the editor still shows ' + report.afterPickChips + ' chips')
  ok(report.afterPickNames.includes('standee') && !report.afterPickNames.includes('drawing'), 'settings: the standard skin pools still show Q-only actions')
  ok(qNames.includes('drawing') && !stdNames.includes('drawing'), 'test data: drawing should only exist on the Q skin')
  ok(report.afterPickOwner.includes(manifests['gemini-standard'].name), 'settings: the owner line did not follow the picker: ' + report.afterPickOwner)

  // long press opens the enlarged preview and plays that action
  ok(report.previewOpen, 'settings: long press did not open the action preview')
  ok(report.previewSrc && report.previewSrc.endsWith('yawn.webp'), 'settings: the preview shows ' + report.previewSrc)
  ok(report.previewClosed, 'settings: the preview did not close')
  ok(report.motionOpen && String(report.motionClass).includes('motion-float'), 'settings: the preview did not apply the float motion (' + report.motionClass + ')')
  ok(String(report.motionLabel).includes('float'), 'settings: the preview did not label the motion: ' + report.motionLabel)
  ok(errors.length === 0, 'settings: console errors: ' + errors.slice(0, 3).join(' | '))

  console.log(JSON.stringify({ ok: problems.length === 0, problems, report, errors }, null, 2))
  app.exit(problems.length ? 1 : 0)
}

app.whenReady().then(main).catch(error => {
  console.log(JSON.stringify({ ok: false, problems: ['crash: ' + error.message] }))
  app.exit(1)
})
