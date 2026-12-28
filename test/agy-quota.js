'use strict'
// Unit tests for Antigravity (agy CLI) quota parsing, proxy auto-detection, and anti-leak guard.
// Usage: node test/agy-quota.js

const {
  resolveAgyExecutable,
  normalizeProxyUrl,
  readAntigravityProxySetting,
  readWindowsSystemProxy,
  resolveProxyConfig,
  parseQuotaOutput,
  formatResetTime,
  fetchAgyQuota,
} = require('../lib/agy-quota')

const problems = []
const ok = (cond, msg) => { if (!cond) problems.push(msg) }

const NOW = Date.parse('2026-12-26T16:52:00Z')

// 1. Real agy 1.6.4 `agy usage --json` output structure
{
  const realPayload = JSON.stringify({
    conversation_id: '',
    status: 'SUCCESS',
    response: 'Gemini Models\tWeekly Limit Remaining\t53%\t2026-12-28T13:28:13Z\n',
    duration_seconds: 0,
    num_turns: 0,
    usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    command: {
      name: 'usage',
      data: {
        description: 'Within each group, models share a weekly limit and a 5-hour limit.',
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini Neon, Gemini Carbon, Gemini Hydrogen',
            buckets: [
              { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.527478, reset_time: '2026-12-28T13:28:13Z' },
              { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.674292, reset_time: '2026-12-26T19:07:38Z' },
            ],
          },
          {
            name: 'Claude and GPT models',
            description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
            buckets: [
              { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1 },
              { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1 },
            ],
          },
        ],
      },
    },
  })
  const res = parseQuotaOutput(realPayload, '', NOW)
  ok(res.ok, 'real agy 1.6.4 json: expected ok=true, got ' + JSON.stringify(res))
  ok(res.items.length === 4, 'real agy 1.6.4 json: expected 4 items, got ' + res.items.length)
  ok(res.items[0].label === 'Gemini Models (周额度)', 'real agy 1.6.4 json: label should use short group.name, got ' + res.items[0].label)
  ok(res.items[0].percent === 53, 'real agy 1.6.4 json: expected 53%, got ' + res.items[0].percent)
  ok(res.items[0].detail.includes('Gemini Neon'), 'real agy 1.6.4 json: group description should be preserved in detail')
  ok(res.items[1].label === 'Gemini Models (5小时)' && res.items[1].percent === 67, 'real agy 1.6.4 json: 5h bucket mismatch ' + JSON.stringify(res.items[1]))
  ok(res.items[1].resetText === '2小时16分后重置', 'real agy 1.6.4 json: resetText=' + res.items[1].resetText)
  ok(res.lowestPercent === 53, 'real agy 1.6.4 json: lowestPercent expected 53, got ' + res.lowestPercent)
  ok(res.compactSummary === 'Gemini 5h 67% · 周 53%\nClaude/GPT 5h 100% · 周 100%',
    'real agy 1.6.4 json: compactSummary mismatch: ' + JSON.stringify(res.compactSummary))
}

// 2. NDJSON stream-json output
{
  const ndjson = [
    JSON.stringify({ type: 'status', message: 'loading' }),
    JSON.stringify({ type: 'command_result', data: { plan: 'Google AI Pro', credits: 42, groups: [{ name: 'Claude', buckets: [{ id: '5h', remaining_fraction: 0.14, reset_time: '2026-12-26T17:37:00Z' }] }] } }),
  ].join('\n')
  const res = parseQuotaOutput(ndjson, '', NOW)
  ok(res.ok && res.lowestPercent === 14 && res.credits === 42, 'ndjson: failed ' + JSON.stringify(res))
  ok(res.items[0].resetText === '45分钟后重置', 'ndjson: resetText=' + res.items[0].resetText)
}

// 3. Plain-text & TSV fallback
{
  const text = 'Gemini Models\tWeekly Limit Remaining\t53%\t2026-12-28T13:28:13Z\nClaude Sonnet: 18%\n'
  const res = parseQuotaOutput(text, '', NOW)
  ok(res.ok && res.items.length === 2 && res.lowestPercent === 18, 'plain text fallback failed: ' + JSON.stringify(res))
}

// 4. Not logged in & API key unsupported detection
{
  const unauth = parseQuotaOutput('', 'Error: User is not logged in. Run `agy` to sign in.', NOW)
  ok(!unauth.ok && unauth.status === 'not_logged_in', 'not_logged_in detection failed: ' + JSON.stringify(unauth))
  const apiKey = parseQuotaOutput('', 'Quota summary is not available when using a Gemini API key.', NOW)
  ok(!apiKey.ok && apiKey.status === 'unsupported_plan', 'unsupported_plan detection failed: ' + JSON.stringify(apiKey))
}

// 5. Proxy URL normalization & Antigravity settings.json reader
{
  ok(normalizeProxyUrl('127.0.0.1:10808') === 'http://127.0.0.1:10808', 'bare host:port normalization failed')
  ok(normalizeProxyUrl('http=127.0.0.1:7897;https=127.0.0.1:10808') === 'http://127.0.0.1:10808', 'protocol map normalization failed')
  ok(normalizeProxyUrl('socks=127.0.0.1:1080') === 'socks5://127.0.0.1:1080', 'socks map normalization failed')
  ok(normalizeProxyUrl('socks5://127.0.0.1:10808/') === 'socks5://127.0.0.1:10808', 'socks5 URL normalization failed')
  ok(normalizeProxyUrl('not a url\nfoo') === '', 'invalid proxy URL should return empty')

  const agyProxy = readAntigravityProxySetting(
    { APPDATA: 'C:\\Users\\demo\\AppData\\Roaming' },
    () => '{"http.proxy": "http://127.0.0.1:10808", "http.proxySupport": "override"}',
  )
  ok(agyProxy === 'http://127.0.0.1:10808', 'Antigravity settings.json proxy read failed: ' + agyProxy)

  const agyOff = readAntigravityProxySetting(
    { APPDATA: 'C:\\Users\\demo\\AppData\\Roaming' },
    () => '{"http.proxy": "http://127.0.0.1:10808", "http.proxySupport": "off"}',
  )
  ok(agyOff === '', 'Antigravity proxySupport=off must be ignored: ' + agyOff)
}

// 6. Executable resolution & reset helper
{
  const custom = resolveAgyExecutable('D:\\tools\\agy.exe', {}, () => false)
  ok(custom === 'D:\\tools\\agy.exe', 'resolve custom failed: ' + custom)
  const local = resolveAgyExecutable('', { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local' }, p => p.endsWith('agy\\bin\\agy.exe'))
  ok(local.endsWith('agy\\bin\\agy.exe'), 'resolve default windows install failed: ' + local)
  ok(formatResetTime('1970-01-01T00:00:00Z', NOW).resetText === '', 'epoch 0 should be empty')
}

async function runAsync() {
  // 7. Windows registry system proxy parser
  const regUrl = await readWindowsSystemProxy((_cmd, _args, _opts, cb) => {
    cb(null, '    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7897\r\n', '')
  }, 'win32')
  ok(regUrl === 'http://127.0.0.1:7897', 'reg.exe system proxy parse failed: ' + regUrl)

  // 8. Anti-leak guard blocks direct connection when no proxy exists & requireProxy=true
  let agyCalledWhenBlocked = false
  const blockedMissing = await fetchAgyQuota({
    proxyMode: 'auto',
    requireProxy: true,
    env: {},
    existsSync: () => false,
    readFileSync: () => { throw new Error('ENOENT') },
    readSystemProxy: async () => '',
    execFile: () => { agyCalledWhenBlocked = true },
  })
  ok(!blockedMissing.ok && blockedMissing.status === 'proxy_missing', 'anti-leak missing proxy failed: ' + JSON.stringify(blockedMissing))
  ok(!agyCalledWhenBlocked, 'anti-leak guard must NOT call agy when proxy is missing')

  // 9. Anti-leak guard blocks when detected proxy port is unreachable (proxy app not started)
  let agyCalledWhenDown = false
  const blockedDown = await fetchAgyQuota({
    proxyMode: 'custom',
    proxyUrl: 'http://127.0.0.1:10808',
    requireProxy: true,
    env: {},
    existsSync: () => false,
    probeProxy: async () => ({ reachable: false, reason: 'ECONNREFUSED' }),
    execFile: () => { agyCalledWhenDown = true },
  })
  ok(!blockedDown.ok && blockedDown.status === 'proxy_unreachable', 'anti-leak unreachable proxy failed: ' + JSON.stringify(blockedDown))
  ok(!agyCalledWhenDown, 'anti-leak guard must NOT call agy when proxy port is down')

  // 10. Auto mode inherits Antigravity settings.json proxy and injects HTTP_PROXY/HTTPS_PROXY into agy child env
  let injectedEnv = null
  const inherited = await fetchAgyQuota({
    now: () => NOW,
    proxyMode: 'auto',
    requireProxy: true,
    env: { APPDATA: 'C:\\Users\\demo\\AppData\\Roaming' },
    existsSync: () => false,
    readFileSync: () => '{"http.proxy":"http://127.0.0.1:10808"}',
    probeProxy: async () => ({ reachable: true, reason: '' }),
    execFile: (_cmd, _args, opts, cb) => {
      injectedEnv = opts && opts.env
      cb(null, JSON.stringify({ groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0.67 }] }] }), '')
    },
  })
  ok(inherited.ok && inherited.proxyUrl === 'http://127.0.0.1:10808' && inherited.proxySource === 'Antigravity 配置',
    'auto Antigravity proxy inheritance failed: ' + JSON.stringify(inherited))
  ok(injectedEnv && injectedEnv.HTTPS_PROXY === 'http://127.0.0.1:10808' && injectedEnv.HTTP_PROXY === 'http://127.0.0.1:10808',
    'proxy env vars not injected into agy child process')

  // 11. Direct mode allows running without proxy (for TUN / router / overseas users)
  const directRes = await fetchAgyQuota({
    now: () => NOW,
    proxyMode: 'direct',
    requireProxy: true,
    env: {},
    existsSync: () => false,
    execFile: (_cmd, _args, _opts, cb) => {
      cb(null, JSON.stringify({ groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0.9 }] }] }), '')
    },
  })
  ok(directRes.ok && directRes.lowestPercent === 90 && directRes.proxyUrl === '', 'direct mode failed: ' + JSON.stringify(directRes))

  // 12. ENOENT -> not_installed & fallback flag
  const missing = await fetchAgyQuota({
    proxyMode: 'direct',
    existsSync: () => false,
    execFile: (_cmd, _args, _opts, cb) => {
      const err = new Error('spawn agy ENOENT')
      err.code = 'ENOENT'
      cb(err, '', '')
    },
  })
  ok(!missing.ok && missing.status === 'not_installed', 'ENOENT should map to not_installed: ' + JSON.stringify(missing))

  const calls = []
  const fallbackOk = await fetchAgyQuota({
    now: () => NOW,
    proxyMode: 'direct',
    existsSync: () => false,
    execFile: (_cmd, args, _opts, cb) => {
      calls.push(args.join(' '))
      if (args.includes('--json')) {
        const err = new Error('unknown flag: --json')
        cb(err, '', 'unknown flag: --json')
        return
      }
      cb(null, JSON.stringify({ groups: [{ name: 'Pro', buckets: [{ window: '5h', remaining_fraction: 0.42 }] }] }), '')
    },
  })
  ok(calls.length === 2 && calls[1] === 'usage --output-format json' && fallbackOk.ok && fallbackOk.lowestPercent === 42,
    'fallback flags failed: ' + JSON.stringify({ calls, fallbackOk }))

  console.log(JSON.stringify({ ok: problems.length === 0, problems }, null, 2))
  if (problems.length) process.exitCode = 1
}

runAsync().catch(err => {
  console.log(JSON.stringify({ ok: false, problems: ['crash: ' + err.message] }))
  process.exitCode = 1
})
