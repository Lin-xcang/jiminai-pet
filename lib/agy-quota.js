'use strict'
// Antigravity (agy CLI) remaining quota reader with proxy anti-leak guard.
// Uses only the official non-interactive `agy usage --json` command (0 tokens consumed).
// Pure Node module so it can be unit-tested without Electron or a live agy installation.

const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const childProcess = require('node:child_process')

const DEFAULT_TIMEOUT_MS = 30000
const PROXY_PROBE_TIMEOUT_MS = 1500
const PROXY_MODES = ['auto', 'custom', 'direct']

/** Locate the `agy` CLI binary: custom path -> official Windows install -> common bins -> PATH. */
function resolveAgyExecutable(customPath, env = process.env, existsSync = fs.existsSync) {
  const trimmed = String(customPath || '').trim()
  if (trimmed) return trimmed
  const localAppData = env && env.LOCALAPPDATA
  const userProfile = env && (env.USERPROFILE || env.HOME)
  const appData = env && env.APPDATA
  const candidates = [
    localAppData ? path.join(localAppData, 'agy', 'bin', 'agy.exe') : '',
    userProfile ? path.join(userProfile, '.local', 'bin', 'agy.exe') : '',
    appData ? path.join(appData, 'npm', 'agy.cmd') : '',
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) return candidate
    } catch {
      // ignore inaccessible paths
    }
  }
  return 'agy'
}

/** Normalize Windows/user proxy strings into a clean URL like `http://127.0.0.1:10808`. */
function normalizeProxyUrl(raw) {
  let text = String(raw || '').trim()
  if (!text || /[\r\n]/.test(text)) return ''
  // Windows ProxyServer can be protocol-mapped: "http=127.0.0.1:7897;https=127.0.0.1:7897"
  if (text.includes('=') && !/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const map = {}
    for (const part of text.split(';')) {
      const idx = part.indexOf('=')
      if (idx <= 0) continue
      const proto = part.slice(0, idx).trim().toLowerCase()
      const addr = part.slice(idx + 1).trim()
      if (proto && addr) map[proto] = addr
    }
    if (map.https) text = /^https?:\/\//i.test(map.https) ? map.https : 'http://' + map.https
    else if (map.http) text = /^https?:\/\//i.test(map.http) ? map.http : 'http://' + map.http
    else if (map.socks) text = /^socks/i.test(map.socks) ? map.socks : 'socks5://' + map.socks
    else return ''
  } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    text = 'http://' + text
  }
  try {
    const parsed = new URL(text)
    if (!['http:', 'https:', 'socks:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'].includes(parsed.protocol)) {
      return ''
    }
    if (!parsed.hostname) return ''
    return parsed.href.replace(/\/+$/, '')
  } catch {
    return ''
  }
}

/**
 * Read Antigravity desktop's own `http.proxy` from `%APPDATA%\Antigravity\User\settings.json`.
 * Only reads the non-sensitive proxy URL setting so `agy` can follow the exact same route as
 * Antigravity desktop without requiring users to duplicate ports manually.
 */
function readAntigravityProxySetting(env = process.env, readFileSync = fs.readFileSync) {
  const appData = env && env.APPDATA
  if (!appData) return ''
  const file = path.join(appData, 'Antigravity', 'User', 'settings.json')
  let content
  try {
    content = readFileSync(file, 'utf8')
  } catch {
    return ''
  }
  if (!content) return ''
  try {
    const parsed = JSON.parse(content)
    if (parsed && typeof parsed === 'object') {
      if (String(parsed['http.proxySupport'] || '').toLowerCase() === 'off') return ''
      return normalizeProxyUrl(parsed['http.proxy'])
    }
  } catch {
    // Fallback for JSONC (comments / trailing commas)
    if (/"http\.proxySupport"\s*:\s*"off"/i.test(content)) return ''
    const match = /"http\.proxy"\s*:\s*"([^"]+)"/.exec(content)
    if (match) return normalizeProxyUrl(match[1])
  }
  return ''
}

/** Query Windows HKCU Internet Settings for an enabled system proxy (fast `reg.exe`, no flash). */
function readWindowsSystemProxy(execFileFn = childProcess.execFile, platform = process.platform) {
  if (platform !== 'win32') return Promise.resolve('')
  return new Promise(resolve => {
    execFileFn(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { windowsHide: true, timeout: 3000, maxBuffer: 512 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        if (error || !stdout) { resolve(''); return }
        const text = String(stdout)
        const enableMatch = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(text)
        if (!enableMatch || parseInt(enableMatch[1], 16) === 0) { resolve(''); return }
        const serverMatch = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(text)
        if (!serverMatch) { resolve(''); return }
        resolve(normalizeProxyUrl(serverMatch[1]))
      },
    )
  })
}

/** Lightweight TCP handshake check so a stopped local proxy is caught before calling `agy`. */
function probeProxyTcp(proxyUrl, timeoutMs = PROXY_PROBE_TIMEOUT_MS, createConnection = net.createConnection) {
  let parsed
  try {
    parsed = new URL(proxyUrl)
  } catch {
    return Promise.resolve({ reachable: false, reason: '代理地址格式无效' })
  }
  const host = parsed.hostname
  const defaultPort = parsed.protocol.startsWith('socks') ? 1080 : (parsed.protocol === 'https:' ? 443 : 80)
  const port = Number(parsed.port) || defaultPort
  return new Promise(resolve => {
    let settled = false
    const done = result => {
      if (settled) return
      settled = true
      try { socket.destroy() } catch { /* ignore */ }
      resolve(result)
    }
    const socket = createConnection({ host, port })
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done({ reachable: true, reason: '' }))
    socket.once('timeout', () => done({ reachable: false, reason: '连接代理端口超时' }))
    socket.once('error', err => done({ reachable: false, reason: err && err.code ? err.code : '无法连接代理端口' }))
  })
}

/**
 * Resolve which proxy (if any) `agy` should use, respecting anti-leak protection.
 * Auto priority: 1) process env HTTPS_PROXY/HTTP_PROXY/ALL_PROXY ->
 *                2) Antigravity User/settings.json `http.proxy` ->
 *                3) Windows system proxy (ProxyEnable=1).
 */
async function resolveProxyConfig(options = {}) {
  const mode = PROXY_MODES.includes(options.proxyMode) ? options.proxyMode : 'auto'
  const requireProxy = options.requireProxy !== false
  const env = options.env || process.env

  if (mode === 'direct') {
    return { ok: true, mode, url: '', source: '直连 / TUN / 海外网络', status: 'ok', error: '' }
  }

  let url = ''
  let source = ''
  if (mode === 'custom') {
    url = normalizeProxyUrl(options.proxyUrl)
    source = '自定义代理'
    if (!url) {
      return {
        ok: false,
        mode,
        url: '',
        source,
        status: 'proxy_missing',
        error: '已选择「指定固定代理」，但代理地址为空或格式不正确（示例：http://127.0.0.1:7897）',
      }
    }
  } else {
    const envRaw = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy || ''
    const envUrl = normalizeProxyUrl(envRaw)
    if (envUrl) {
      url = envUrl
      source = '环境变量'
    } else {
      const agyUrl = readAntigravityProxySetting(env, options.readFileSync)
      if (agyUrl) {
        url = agyUrl
        source = 'Antigravity 配置'
      } else {
        const sysUrl = typeof options.readSystemProxy === 'function'
          ? await options.readSystemProxy()
          : await readWindowsSystemProxy(options.execFile, options.platform)
        if (sysUrl) {
          url = sysUrl
          source = 'Windows 系统代理'
        }
      }
    }
  }

  if (!url) {
    if (requireProxy) {
      return {
        ok: false,
        mode,
        url: '',
        source: '',
        status: 'proxy_missing',
        error: '防裸连保护已拦截：未检测到系统代理或 Antigravity 代理配置。请先启动代理软件；若你使用全局 TUN / 软路由或海外网络，请将网络模式切为「直连 / TUN」。',
      }
    }
    return { ok: true, mode, url: '', source: '未检测到代理（允许直连）', status: 'ok', error: '' }
  }

  if (requireProxy) {
    const probe = typeof options.probeProxy === 'function'
      ? await options.probeProxy(url)
      : await probeProxyTcp(url, options.probeTimeoutMs || PROXY_PROBE_TIMEOUT_MS)
    if (!probe || !probe.reachable) {
      return {
        ok: false,
        mode,
        url,
        source,
        status: 'proxy_unreachable',
        error: `防裸连保护已拦截：代理 ${url}（${source}）未启动或无法连接（${(probe && probe.reason) || '拒绝连接'}），已取消查询以保护账号。`,
      }
    }
  }

  return { ok: true, mode, url, source, status: 'ok', error: '' }
}

function clampPercent(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  return Math.min(100, Math.max(0, Math.round(num)))
}

function fractionToPercent(raw) {
  const num = Number(raw)
  if (!Number.isFinite(num)) return null
  if (num >= 0 && num <= 1) return Math.min(100, Math.max(0, Math.round(num * 100)))
  return clampPercent(num)
}

function friendlyBucketName(id) {
  const key = String(id || '').trim()
  if (!key) return ''
  const lower = key.toLowerCase()
  if (/5\s*h|five.?hour/.test(lower)) return '5小时'
  if (/week|7\s*d/.test(lower)) return '周额度'
  if (/day|24\s*h|daily/.test(lower)) return '日额度'
  if (/month|30\s*d/.test(lower)) return '月额度'
  return key
}

function formatResetTime(raw, nowMs = Date.now()) {
  if (!raw) return { resetAt: null, resetText: '' }
  const text = String(raw).trim()
  if (!text || text.startsWith('1970-01-01')) return { resetAt: null, resetText: '' }
  const ts = Date.parse(text)
  if (!Number.isFinite(ts) || ts <= 86400000) return { resetAt: null, resetText: '' }
  const diffMs = ts - nowMs
  if (diffMs <= 60000) return { resetAt: text, resetText: '即将重置' }
  const totalMin = Math.round(diffMs / 60000)
  const days = Math.floor(totalMin / 1440)
  const hours = Math.floor((totalMin % 1440) / 60)
  const mins = totalMin % 60
  if (days >= 1) return { resetAt: text, resetText: `${days}天${hours}小时后重置` }
  if (hours >= 1) return { resetAt: text, resetText: mins ? `${hours}小时${mins}分后重置` : `${hours}小时后重置` }
  return { resetAt: text, resetText: `${mins}分钟后重置` }
}

/** Extract the inner payload object from standard JSON or NDJSON stream-json output. */
function extractJsonPayloads(stdout) {
  const text = String(stdout || '').trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    // Try NDJSON / mixed log + JSON lines.
  }
  const out = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) out.push(...parsed)
      else out.push(parsed)
    } catch {
      // ignore non-JSON log lines
    }
  }
  return out
}

function unwrapQuotaData(obj) {
  if (!obj || typeof obj !== 'object') return null
  const layers = [
    obj.command && obj.command.data,
    obj.result && obj.result.data,
    obj.data && obj.data.command && obj.data.command.data,
    obj.data,
    obj.usage,
    obj.quota,
    obj,
  ]
  for (const candidate of layers) {
    if (!candidate || typeof candidate !== 'object') continue
    if (
      Array.isArray(candidate.groups) ||
      Array.isArray(candidate.buckets) ||
      Array.isArray(candidate.models) ||
      candidate.credits !== undefined ||
      candidate.ai_credits !== undefined ||
      candidate.aiCredits !== undefined ||
      candidate.plan !== undefined ||
      candidate.plan_name !== undefined ||
      candidate.summary !== undefined
    ) {
      return candidate
    }
  }
  return null
}

function normalizeBucket(bucket, groupName, groupDetail, nowMs) {
  if (!bucket || typeof bucket !== 'object') return null
  let percent = null
  if (bucket.remaining_fraction !== undefined) percent = fractionToPercent(bucket.remaining_fraction)
  else if (bucket.remainingFraction !== undefined) percent = fractionToPercent(bucket.remainingFraction)
  else if (bucket.remaining_percent !== undefined) percent = clampPercent(bucket.remaining_percent)
  else if (bucket.remainingPercent !== undefined) percent = clampPercent(bucket.remainingPercent)
  else if (bucket.remaining !== undefined && bucket.limit !== undefined && Number(bucket.limit) > 0) {
    percent = clampPercent((Number(bucket.remaining) / Number(bucket.limit)) * 100)
  }
  if (percent === null) return null
  // Real agy 1.6.4 sends `window: "weekly" | "5h"` alongside `id: "gemini-weekly"`.
  const bucketId = String(bucket.window || bucket.period || bucket.id || bucket.name || '').trim()
  const windowLabel = friendlyBucketName(bucketId)
  const label = groupName
    ? (windowLabel && !groupName.toLowerCase().includes(windowLabel.toLowerCase()) ? `${groupName} (${windowLabel})` : groupName)
    : (windowLabel || '模型额度')
  const { resetAt, resetText } = formatResetTime(bucket.reset_time || bucket.resetTime || bucket.resets_at || bucket.resetsAt, nowMs)
  const detail = String(groupDetail || bucket.description || '').trim()
  return { group: groupName || label, bucketId, label, detail, percent, resetAt, resetText }
}

function parsePlainTextFallback(text) {
  const items = []
  const seen = new Set()
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.length > 160) continue
    // Tab-separated format from `agy usage` response field: "Gemini Models\tWeekly Limit Remaining\t53%\t..."
    if (line.includes('\t')) {
      const cols = line.split('\t').map(s => s.trim())
      const pctMatch = cols[2] && /^(\d{1,3}(?:\.\d+)?)\s*%$/.exec(cols[2])
      if (cols[0] && pctMatch) {
        const winLabel = friendlyBucketName(cols[1] || '')
        const label = winLabel ? `${cols[0]} (${winLabel})` : cols[0]
        const percent = clampPercent(pctMatch[1])
        if (percent !== null && !seen.has(label)) {
          seen.add(label)
          const { resetAt, resetText } = formatResetTime(cols[3])
          items.push({ group: cols[0], bucketId: cols[1] || '', label, detail: '', percent, resetAt, resetText })
        }
        continue
      }
    }
    const match = /^([A-Za-z0-9\u4e00-\u9fa5 ._()/-]{2,48}?)[\s:|·-]+(\d{1,3}(?:\.\d+)?)\s*%/.exec(line)
    if (!match) continue
    const label = match[1].trim()
    const percent = clampPercent(match[2])
    if (percent === null || seen.has(label)) continue
    seen.add(label)
    items.push({ group: label, bucketId: '', label, detail: '', percent, resetAt: null, resetText: '' })
  }
  return items
}

function detectFailureReason(combinedText) {
  const lower = String(combinedText || '').toLowerCase()
  if (/not logged in|please log\s*in|sign\s*in|unauthenticated|unauthorized|no active session|run.*agy.*login/.test(lower)) {
    return { status: 'not_logged_in', error: '检测到 agy CLI，但尚未登录账号（请在挂好代理的终端运行 agy 完成登录）' }
  }
  if (/api key|not available.*api|quota.*not available/.test(lower)) {
    return { status: 'unsupported_plan', error: '当前 agy 使用的是直连 API Key，不提供订阅额度统计' }
  }
  return null
}

function shortGroupLabel(name) {
  const s = String(name || '').trim()
  if (!s) return '模型'
  if (/gemini/i.test(s)) return 'Gemini'
  if (/claude/i.test(s) && /gpt/i.test(s)) return 'Claude/GPT'
  if (/claude/i.test(s)) return 'Claude'
  if (/gpt/i.test(s)) return 'GPT'
  return s.replace(/\s*models?\s*$/i, '').slice(0, 16) || s.slice(0, 16)
}

function shortWindowLabel(bucketId) {
  const lower = String(bucketId || '').toLowerCase()
  if (/5\s*h|five.?hour/.test(lower)) return '5h'
  if (/week|7\s*d/.test(lower)) return '周'
  if (/day|24\s*h|daily/.test(lower)) return '日'
  if (/month|30\s*d/.test(lower)) return '月'
  return ''
}

/** Compact 1–3 line bubble text, e.g. "Gemini 5h 62% · 周 51%\nClaude/GPT 5h 100% · 周 100%". */
function buildCompactSummary(result) {
  if (!result.ok) {
    if (result.status === 'proxy_unreachable') {
      return `防裸连拦截：代理 ${result.proxyUrl || ''} 未启动`
    }
    if (result.status === 'proxy_missing') {
      return '防裸连拦截：未检测到代理（请在设置页确认路线）'
    }
    if (result.status === 'not_installed') {
      return '未检测到 agy CLI（请先在设置页查看安装指引）'
    }
    if (result.status === 'not_logged_in') {
      return 'agy 尚未登录，请先挂代理运行 agy 登录'
    }
    return result.error || '查询反重力额度失败'
  }
  const lines = []
  if (result.items.length) {
    const byGroup = new Map()
    for (const item of result.items) {
      const g = shortGroupLabel(item.group || item.label)
      if (!byGroup.has(g)) byGroup.set(g, [])
      byGroup.get(g).push(item)
    }
    for (const [g, list] of byGroup.entries()) {
      // Put 5h before weekly so the immediate limit is read first.
      const ordered = [...list].sort((a, b) => {
        const wa = shortWindowLabel(a.bucketId) === '5h' ? 0 : 1
        const wb = shortWindowLabel(b.bucketId) === '5h' ? 0 : 1
        return wa - wb
      })
      const parts = ordered.map(item => {
        const w = shortWindowLabel(item.bucketId)
        return w ? `${w} ${item.percent}%` : `${item.percent}%`
      })
      lines.push(`${g} ${parts.join(' · ')}`)
    }
  }
  if (Number.isFinite(result.credits)) {
    lines.push(`Credits ${result.credits}`)
  }
  if (!lines.length) {
    return result.planSummary || (result.plan ? `反重力：${result.plan}` : '已连接 agy，暂无额度数据')
  }
  return lines.slice(0, 3).join('\n')
}

function buildSummary(result) {
  if (!result.ok) return result.error || '无法读取反重力额度'
  const parts = []
  if (result.items.length) {
    const sorted = [...result.items].sort((a, b) => a.percent - b.percent)
    for (const item of sorted.slice(0, 3)) {
      parts.push(`${item.label} ${item.percent}%`)
    }
  }
  if (Number.isFinite(result.credits)) {
    parts.push(`AI Credits ${result.credits}`)
  }
  if (!parts.length && result.planSummary) {
    return `反重力额度：${result.planSummary}`
  }
  if (!parts.length) {
    return result.plan ? `反重力方案：${result.plan}（暂无具体百分比）` : '已连接 agy，暂无可显示的额度条目'
  }
  return `反重力剩余额度：${parts.join(' · ')}`
}

/** Parse stdout/stderr from `agy usage --json` into a normalized quota snapshot. */
function parseQuotaOutput(stdout, stderr, nowMs = Date.now()) {
  const combined = [stdout || '', stderr || ''].filter(Boolean).join('\n')
  const payloads = extractJsonPayloads(stdout)
  let data = null
  for (let i = payloads.length - 1; i >= 0; i -= 1) {
    const candidate = unwrapQuotaData(payloads[i])
    if (candidate) { data = candidate; break }
  }

  const items = []
  let plan = ''
  let planSummary = ''
  let credits = null

  if (data) {
    plan = String(data.plan || data.plan_name || data.planName || data.tier || '').trim()
    planSummary = String(data.summary || data.message || data.status_text || '').trim()
    const rawCredits = data.credits ?? data.ai_credits ?? data.aiCredits ?? (data.credit_balance && data.credit_balance.remaining)
    if (Number.isFinite(Number(rawCredits)) && rawCredits !== null && rawCredits !== '') {
      credits = Number(rawCredits)
    }
    if (Array.isArray(data.groups)) {
      for (const group of data.groups) {
        if (!group || typeof group !== 'object') continue
        // Real agy 1.6.4 puts short title in `name` ("Gemini Models") and long model list in `description`.
        const groupName = String(group.name || group.label || group.description || group.id || '').trim()
        const groupDetail = group.description && group.description !== groupName ? String(group.description).trim() : ''
        const buckets = Array.isArray(group.buckets) ? group.buckets : []
        if (buckets.length) {
          for (const bucket of buckets) {
            const normalized = normalizeBucket(bucket, groupName, groupDetail, nowMs)
            if (normalized) items.push(normalized)
          }
        } else {
          const normalized = normalizeBucket(group, groupName, groupDetail, nowMs)
          if (normalized) items.push(normalized)
        }
      }
    } else if (Array.isArray(data.buckets)) {
      for (const bucket of data.buckets) {
        const normalized = normalizeBucket(bucket, '', '', nowMs)
        if (normalized) items.push(normalized)
      }
    } else if (Array.isArray(data.models)) {
      for (const model of data.models) {
        const groupName = String((model && (model.name || model.model || model.id)) || '').trim()
        const normalized = normalizeBucket(model, groupName, '', nowMs)
        if (normalized) items.push(normalized)
      }
    }
  } else {
    const knownErr = detectFailureReason(combined)
    if (knownErr) {
      return {
        ok: false,
        status: knownErr.status,
        checkedAt: nowMs,
        plan: '',
        planSummary: '',
        credits: null,
        items: [],
        lowestPercent: null,
        lowestItem: null,
        summary: knownErr.error,
        error: knownErr.error,
      }
    }
    items.push(...parsePlainTextFallback(stdout))
  }

  if (!items.length && !plan && !planSummary && credits === null) {
    const knownErr = detectFailureReason(combined)
    const msg = knownErr ? knownErr.error : 'agy 返回的内容里没有识别到额度信息'
    return {
      ok: false,
      status: knownErr ? knownErr.status : 'error',
      checkedAt: nowMs,
      plan: '',
      planSummary: '',
      credits: null,
      items: [],
      lowestPercent: null,
      lowestItem: null,
      summary: msg,
      error: msg,
    }
  }

  let lowestItem = null
  for (const item of items) {
    if (!lowestItem || item.percent < lowestItem.percent) lowestItem = item
  }

  const result = {
    ok: true,
    status: 'ok',
    checkedAt: nowMs,
    plan,
    planSummary,
    credits,
    items,
    lowestPercent: lowestItem ? lowestItem.percent : null,
    lowestItem,
    summary: '',
    compactSummary: '',
    error: '',
  }
  result.summary = buildSummary(result)
  result.compactSummary = buildCompactSummary(result)
  return result
}

function buildChildEnv(baseEnv, proxyUrl, proxyMode) {
  const childEnv = { ...(baseEnv || process.env) }
  if (proxyUrl) {
    childEnv.HTTP_PROXY = proxyUrl
    childEnv.HTTPS_PROXY = proxyUrl
    childEnv.http_proxy = proxyUrl
    childEnv.https_proxy = proxyUrl
    childEnv.ALL_PROXY = proxyUrl
    childEnv.all_proxy = proxyUrl
    if (!childEnv.NO_PROXY) childEnv.NO_PROXY = 'localhost,127.0.0.1,::1'
    if (!childEnv.no_proxy) childEnv.no_proxy = 'localhost,127.0.0.1,::1'
  } else if (proxyMode === 'direct') {
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
      delete childEnv[k]
    }
  }
  return childEnv
}

function runCommand(execFileFn, executable, args, timeoutMs, env) {
  return new Promise(resolve => {
    const isBatch = /\.(cmd|bat)$/i.test(executable)
    const cmd = isBatch ? (process.env.ComSpec || 'cmd.exe') : executable
    const cmdArgs = isBatch ? ['/d', '/c', executable, ...args] : args
    execFileFn(
      cmd,
      cmdArgs,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8', env },
      (error, stdout, stderr) => {
        resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') })
      },
    )
  })
}

/** Query Antigravity remaining quota via `agy usage --json` with anti-leak proxy guard. */
async function fetchAgyQuota(options = {}) {
  const nowMs = typeof options.now === 'function' ? options.now() : Date.now()
  const timeoutMs = Math.max(2000, Math.min(60000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS))
  const execFileFn = options.execFile || childProcess.execFile
  const executable = resolveAgyExecutable(options.cliPath, options.env, options.existsSync)

  // Step 1: Resolve and verify proxy route BEFORE invoking `agy` (anti-leak guard).
  const proxy = await resolveProxyConfig({
    proxyMode: options.proxyMode,
    proxyUrl: options.proxyUrl,
    requireProxy: options.requireProxy,
    env: options.env,
    readFileSync: options.readFileSync,
    readSystemProxy: options.readSystemProxy,
    execFile: execFileFn,
    platform: options.platform,
    probeProxy: options.probeProxy,
    probeTimeoutMs: options.probeTimeoutMs,
  })
  if (!proxy.ok) {
    const blocked = {
      ok: false,
      status: proxy.status,
      checkedAt: nowMs,
      executable,
      proxyUrl: proxy.url,
      proxySource: proxy.source,
      plan: '',
      planSummary: '',
      credits: null,
      items: [],
      lowestPercent: null,
      lowestItem: null,
      summary: proxy.error,
      compactSummary: '',
      error: proxy.error,
    }
    blocked.compactSummary = buildCompactSummary(blocked)
    return blocked
  }

  const childEnv = buildChildEnv(options.env, proxy.url, proxy.mode)
  let run = await runCommand(execFileFn, executable, ['usage', '--json'], timeoutMs, childEnv)

  // Older/variant CLI builds may prefer `--output-format json` over `--json`.
  if (run.error && /unknown.*flag|--json/i.test(run.stderr + ' ' + (run.error.message || ''))) {
    run = await runCommand(execFileFn, executable, ['usage', '--output-format', 'json'], timeoutMs, childEnv)
  }

  if (run.error) {
    if (run.error.code === 'ENOENT') {
      const msg = '未检测到 Antigravity CLI（agy），请先按下方指引安装并登录 agy'
      const out = {
        ok: false,
        status: 'not_installed',
        checkedAt: nowMs,
        executable,
        proxyUrl: proxy.url,
        proxySource: proxy.source,
        plan: '',
        planSummary: '',
        credits: null,
        items: [],
        lowestPercent: null,
        lowestItem: null,
        summary: msg,
        compactSummary: '',
        error: msg,
      }
      out.compactSummary = buildCompactSummary(out)
      return out
    }
    if (run.error.killed || run.error.code === 'ETIMEDOUT') {
      const msg = '读取反重力额度超时（请检查代理连通性或 agy 登录状态）'
      return {
        ok: false,
        status: 'timeout',
        checkedAt: nowMs,
        executable,
        proxyUrl: proxy.url,
        proxySource: proxy.source,
        plan: '',
        planSummary: '',
        credits: null,
        items: [],
        lowestPercent: null,
        lowestItem: null,
        summary: msg,
        compactSummary: '查询超时，请检查代理或 agy 登录状态',
        error: msg,
      }
    }
    const parsed = parseQuotaOutput(run.stdout, run.stderr, nowMs)
    if (parsed.ok || parsed.status === 'not_logged_in' || parsed.status === 'unsupported_plan') {
      const merged = { ...parsed, executable, proxyUrl: proxy.url, proxySource: proxy.source }
      merged.compactSummary = buildCompactSummary(merged)
      return merged
    }
    const detail = (run.stderr || run.stdout || run.error.message || '').trim().split(/\r?\n/)[0].slice(0, 120)
    const msg = detail ? `调用 agy 失败：${detail}` : '调用 agy 失败'
    return {
      ok: false,
      status: 'error',
      checkedAt: nowMs,
      executable,
      proxyUrl: proxy.url,
      proxySource: proxy.source,
      plan: '',
      planSummary: '',
      credits: null,
      items: [],
      lowestPercent: null,
      lowestItem: null,
      summary: msg,
      compactSummary: msg,
      error: msg,
    }
  }

  const parsed = parseQuotaOutput(run.stdout, run.stderr, nowMs)
  const out = { ...parsed, executable, proxyUrl: proxy.url, proxySource: proxy.source }
  out.compactSummary = buildCompactSummary(out)
  return out
}

module.exports = {
  PROXY_MODES,
  resolveAgyExecutable,
  normalizeProxyUrl,
  readAntigravityProxySetting,
  readWindowsSystemProxy,
  probeProxyTcp,
  resolveProxyConfig,
  parseQuotaOutput,
  buildCompactSummary,
  formatResetTime,
  fetchAgyQuota,
}
