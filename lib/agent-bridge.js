'use strict'
// Pure-local Agent lifecycle bridge (127.0.0.1 only):
// Receives official Hook events from Antigravity, Qoder, DeepSeek Harness (dsh / 词元工坊),
// Claude Code, Cursor, Gemini CLI, Codex, or any custom script via POST /event, and maps
// them onto JiminaiPet's working / attention / done / failed poses.

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const DEFAULT_PORT = 27182
const MAX_BODY_BYTES = 64 * 1024
const WORKING_STALE_MS = 5 * 60 * 1000
const ATTENTION_STALE_MS = 10 * 60 * 1000
const TOOL_POSE_MIN_HOLD_MS = 1500
const DONE_DEBOUNCE_MS = 600
const DONE_HOLD_MS = 4500
const FAILED_HOLD_MS = 5500
const TOOL_POSES = new Set(['read', 'write', 'search', 'run', 'delegate'])

const HOOK_MARKER = 'jiminai-pet-bridge'
const DSH_BEGIN = '# BEGIN jiminai-pet-bridge'
const DSH_END = '# END jiminai-pet-bridge'

const AGENT_LABELS = {
  antigravity: 'Antigravity',
  qoder: 'Qoder',
  dsh: 'DeepSeek Harness',
  claude: 'Claude Code',
  cursor: 'Cursor',
  gemini: 'Gemini CLI',
  codex: 'Codex',
  custom: 'Agent',
}

const SOURCE_ALIASES = {
  antigravity: 'antigravity',
  agy: 'antigravity',
  qoder: 'qoder',
  'qoder-cn': 'qoder',
  qodercn: 'qoder',
  dsh: 'dsh',
  'deepseek-harness': 'dsh',
  deepseekharness: 'dsh',
  deepseek: 'dsh',
  tokenworks: 'dsh',
  '词元工坊': 'dsh',
  claude: 'claude',
  'claude-code': 'claude',
  claudecode: 'claude',
  cursor: 'cursor',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  geminicli: 'gemini',
  codex: 'codex',
  custom: 'custom',
}

const POSE_WORK_TEXT = {
  think: '正在思考…',
  read: '正在读文件…',
  write: '正在改代码…',
  search: '正在搜索资料…',
  run: '正在运行命令…',
  delegate: '正在派发子任务…',
}

const AGENT_DEFS = [
  {
    id: 'antigravity',
    label: 'Antigravity',
    transport: 'command',
    canInstall: true,
    note: '全局插件（~/.gemini/config/plugins/jiminai-pet-bridge/），思考/读写搜/跑命令/完成/失败精准，ask_question 触发确认提醒（不误报已放行命令）',
  },
  {
    id: 'qoder',
    label: 'Qoder / Qoder CN',
    transport: 'http',
    canInstall: true,
    note: '原生 HTTP Hook（~/.qoder-cn/settings.json 或 ~/.qoder/settings.json），四态 + 读写搜 100% 精准、零进程弹窗',
  },
  {
    id: 'dsh',
    label: 'DeepSeek Harness (dsh)',
    transport: 'cordis',
    canInstall: true,
    note: '轻量本地 Cordis 插件（写入 cordis.patch.yml 指向 index.mjs），兼容 DeepSeek Harness CLI 与词元工坊，零延迟联动四态 + 读写搜（安装后需从托盘完全退出并重启生效）',
  },
  {
    id: 'claude',
    label: 'Claude Code',
    transport: 'http',
    canInstall: true,
    note: '原生 HTTP Hook（~/.claude/settings.json），四态 + 读写搜 100% 精准',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    transport: 'command',
    canInstall: true,
    note: '官方 Hooks（~/.cursor/hooks.json），支持思考/读写搜/完成/失败（暂无独立审批钩子）',
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    transport: 'command',
    canInstall: true,
    note: '官方 Hooks（~/.gemini/settings.json），支持思考/读写搜/需要确认/完成/失败',
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    transport: 'snippet',
    canInstall: false,
    note: '复制下方 TOML 片段粘贴到 ~/.codex/config.toml 即可启用',
  },
]

function clampPort(value, fallback = DEFAULT_PORT) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const rounded = Math.round(n)
  return rounded >= 1024 && rounded <= 65535 ? rounded : fallback
}

function normalizeSource(source) {
  const raw = String(source || '').trim().toLowerCase()
  return SOURCE_ALIASES[raw] || (raw ? raw.slice(0, 32) : 'custom')
}

function agentLabel(source, explicitName) {
  const clean = String(explicitName || '').trim()
  if (clean) return clean.slice(0, 32)
  const key = normalizeSource(source)
  return AGENT_LABELS[key] || key
}

function shortText(value, maxLen = 72) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  if (!s) return ''
  return s.length > maxLen ? s.slice(0, maxLen - 1) + '…' : s
}

const FAILURE_REASON_RE = /(error|fail|timeout|timed[_ -]?out|deadline|rate[_ -]?limit|quota|exceeded|unavail|crash|exception|blocked|max[_ -]?invocations|max[_ -]?forced|max[_ -]?turns|max[_ -]?tokens|network|econn|etimedout|enotfound|socket|upstream|overloaded|\b(?:401|403|404|408|429|500|502|503|504)\b)/i
const USER_CANCEL_RE = /^(user_cancell?ed|cancell?ed|aborted|interrupted|user_abort|user_interrupted)$/i

function extractErrorString(value) {
  if (!value) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'object') {
    const msg = value.message || value.error || value.detail || value.reason || value.code
    if (msg) return String(msg).trim()
  }
  return ''
}

function friendlyFailureText(raw) {
  const s = String(raw || '').trim()
  if (!s) return '任务异常终止'
  if (/^(timeout|timed[_ -]?out|deadline[_ -]?exceeded|etimedout|408|504)$/i.test(s)) return '请求超时'
  if (/^(rate[_ -]?limit(?:ed|_exceeded)?|quota[_ -]?exceeded|quota[_ -]?exhausted|429)$/i.test(s)) return '触发限流或额度不足'
  if (/^(max[_ -]?invocations|max[_ -]?forced[_ -]?invocations|max[_ -]?turns|max[_ -]?token[_ -]?budget[_ -]?exceeded|max[_ -]?tokens)$/i.test(s)) return '达到步数或上下文上限'
  if (/^(error|failed|api[_ -]?error|model[_ -]?error|internal[_ -]?error|network[_ -]?error|unavailable)$/i.test(s)) return '模型或接口报错'
  return shortText(s, 44)
}

/**
 * Detect whether a Stop / turn-end / AfterAgent hook payload represents a failure or timeout
 * rather than a clean completion. Returns a short human-readable detail string, or '' if clean.
 */
function extractFailureInfo(body) {
  if (!body || typeof body !== 'object') return ''
  for (const field of [body.error, body.errorMessage, body.error_message, body.err, body.failure, body.failureReason, body.failure_reason, body.exception]) {
    const msg = extractErrorString(field)
    if (msg) return friendlyFailureText(msg)
  }
  if (body.timedOut === true || body.timed_out === true || body.timeout === true) {
    return '请求超时'
  }
  const reasons = [
    body.terminationReason, body.termination_reason,
    body.reason, body.turnEndReason, body.turn_end_reason,
    body.stopReason, body.stop_reason,
    body.finishReason, body.finish_reason,
    body.endReason, body.end_reason,
    body.status, body.outcome,
  ]
  for (const candidate of reasons) {
    const s = extractErrorString(candidate)
    if (!s) continue
    if (FAILURE_REASON_RE.test(s)) return friendlyFailureText(s)
  }
  if (body.isError === true || body.is_error === true || body.failed === true || body.ok === false || body.success === false) {
    return '任务异常终止'
  }
  return ''
}

function isUserCancelReason(body) {
  if (!body || typeof body !== 'object') return false
  const reasons = [
    body.terminationReason, body.termination_reason,
    body.reason, body.turnEndReason, body.turn_end_reason,
    body.stopReason, body.stop_reason,
    body.status, body.outcome,
  ]
  for (const candidate of reasons) {
    const s = extractErrorString(candidate)
    if (s && USER_CANCEL_RE.test(s)) return true
  }
  return false
}

function extractCwd(body) {
  if (!body || typeof body !== 'object') return ''
  const raw = body.cwd || body.workspace || body.workspaceDir || body.workspace_dir ||
    body.projectDir || body.project_dir || body.workingDirectory || body.working_directory ||
    (Array.isArray(body.workspaceRoots) && body.workspaceRoots[0]) ||
    (Array.isArray(body.workspace_roots) && body.workspace_roots[0]) || ''
  return typeof raw === 'string' ? raw.trim().slice(0, 260) : ''
}

const AGENT_WINDOW_MAP = {
  antigravity: {
    processes: ['Antigravity'],
    titleHints: ['Antigravity'],
  },
  qoder: {
    processes: ['Qoder', 'QoderCN', 'Qoder CN'],
    titleHints: ['Qoder'],
  },
  dsh: {
    processes: ['TokenWorks', '词元工坊', 'DeepSeekHarness', 'WindowsTerminal', 'Code', 'pwsh', 'powershell', 'cmd'],
    titleHints: ['词元工坊', 'TokenWorks', 'DeepSeek', 'dsh'],
  },
  cursor: {
    processes: ['Cursor'],
    titleHints: ['Cursor'],
  },
  claude: {
    processes: ['WindowsTerminal', 'Code', 'Cursor', 'WezTerm-gui', 'alacritty', 'mintty', 'pwsh', 'powershell', 'cmd'],
    titleHints: ['Claude', 'claude'],
  },
  gemini: {
    processes: ['WindowsTerminal', 'Code', 'Cursor', 'WezTerm-gui', 'pwsh', 'powershell', 'cmd'],
    titleHints: ['Gemini', 'gemini'],
  },
  codex: {
    processes: ['WindowsTerminal', 'Code', 'Cursor', 'WezTerm-gui', 'pwsh', 'powershell', 'cmd'],
    titleHints: ['Codex', 'codex'],
  },
}

/**
 * Resolve Windows process names and title hints used to bring the originating Agent window
 * back to the foreground when the user clicks an attention / done / failed notification.
 */
function agentWindowTargets(source, cwd) {
  const key = normalizeSource(source)
  const spec = AGENT_WINDOW_MAP[key] || {
    processes: [key, 'WindowsTerminal', 'Code'],
    titleHints: [AGENT_LABELS[key] || key],
  }
  const cleanCwd = typeof cwd === 'string' ? cwd.trim().replace(/[\\/]+$/, '') : ''
  const projectName = cleanCwd ? path.basename(cleanCwd) : ''
  return {
    source: key,
    processes: [...spec.processes],
    titleHints: [...spec.titleHints],
    projectName,
  }
}

function formatScheduleSpan(args) {
  const a = args && typeof args === 'object' ? args : {}
  const sec = Number(a.DurationSeconds || a.durationSeconds || a.duration_seconds || a.seconds)
  if (Number.isFinite(sec) && sec > 0) {
    const rounded = Math.round(sec)
    if (rounded < 60) return `${rounded} 秒`
    if (rounded % 3600 === 0) return `${rounded / 3600} 小时`
    if (rounded >= 3600) {
      const h = Math.floor(rounded / 3600)
      const m = Math.round((rounded % 3600) / 60)
      return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`
    }
    if (rounded % 60 === 0) return `${rounded / 60} 分钟`
    return `${Math.floor(rounded / 60)} 分 ${rounded % 60} 秒`
  }
  return ''
}

function formatScheduleNote(label, args) {
  const prefix = label ? `[${label}] ` : ''
  const a = args && typeof args === 'object' ? args : {}
  const span = formatScheduleSpan(a)
  if (span) return `${prefix}定好闹钟啦，${span}后继续喵～`
  const cron = String(a.CronExpression || a.cronExpression || a.cron || '').trim()
  if (cron) return `${prefix}定时任务设好啦，到点再继续喵～`
  return `${prefix}定好闹钟啦，到点再继续喵～`
}

/**
 * Classify a tool call name + arguments into one of JiminaiPet's concrete animations:
 *   attention | read | write | search | run | delegate | think
 */
function classifyToolPose(toolName, args) {
  const raw = String(toolName || '').trim()
  const lower = raw.toLowerCase()
  const a = args && typeof args === 'object' ? args : {}

  // 1) Explicit blocking user-input / question tools (100% deterministic — never auto-approved).
  // Do NOT guess from BypassSandbox or ArtifactMetadata.RequestFeedback because Antigravity
  // fires PreToolUse BEFORE checking its "Always Allow" cache, which would falsely trigger
  // "waiting for confirmation" on already-approved commands or during normal artifact writes.
  if (/^(ask_question|ask_user_question|askuserquestion|ask_followup_question|request_user_input|elicitation|user_input)$/.test(lower)) {
    return { phase: 'attention', pose: 'attention', detail: '等待你回答或确认' }
  }
  if (lower === 'notify_user' && (a.BlockedOnUser === true || a.blockedOnUser === true)) {
    return { phase: 'attention', pose: 'attention', detail: '等待你确认' }
  }

  // 2) Delegate / subagent / swarm
  if (/^(invoke_subagent|define_subagent|manage_subagents|swarm|send_message|agent|task|subagent|dispatch_agent|spawn_agent|call_subagent)$/.test(lower) ||
      /(subagent|swarm|delegate|spawn_agent)/.test(lower)) {
    return { phase: 'working', pose: 'delegate', detail: raw }
  }

  // 3) Run command / shell / terminal / workflow
  if (/^(run_command|bash|shell|execute_command|exec_command|exec|terminal|run_terminal_cmd|run_terminal|run_workflow|command_status|send_command_input|powershell|cmd|run_script|execute)$/.test(lower) ||
      /(^|[._:/-])(bash|shell|terminal|command|exec|workflow|powershell)/.test(lower)) {
    return { phase: 'working', pose: 'run', detail: raw }
  }

  // 4) Write / edit / patch / create / delete file
  if (/^(write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|write|edit|multiedit|multi_edit|apply_patch|patch_file|patch|replace|notebookedit|notebook_edit|create_file|delete_file|save_file|update_file|str_replace|str_replace_editor|insert_text)$/.test(lower) ||
      /(^|[._:/-])(write|edit|patch|replace|create_file|delete_file|save_file|apply_diff)/.test(lower)) {
    return { phase: 'working', pose: 'write', detail: raw }
  }

  // 5) Search / grep / glob / web / browser
  if (/^(search_web|web_search|websearch|webfetch|web_fetch|grep|grep_search|ripgrep|glob|find_by_name|find_files|find|codebase_search|search_files|search_code|search_marketplace|read_url_content|fetch_url|search|rg)$/.test(lower) ||
      /(^|[._:/-])(search|grep|glob|find|fetch|web|browser|lookup|query)/.test(lower)) {
    return { phase: 'working', pose: 'search', detail: raw }
  }

  // 6) Read / view / list / inspect
  if (/^(read_file|read|view_file|view_file_outline|view_code_item|list_dir|ls|list_files|read_notebook|notebookread|notebook_read|get_file|cat|read_resource|read_terminal|inspect|stat|file_read)$/.test(lower) ||
      /(^|[._:/-])(read|view|list|inspect|outline|cat|ls)/.test(lower)) {
    return { phase: 'working', pose: 'read', detail: raw }
  }

  return { phase: 'working', pose: 'think', detail: raw }
}

function buildDefaultLine(phase, pose, label, detail) {
  const prefix = label ? `[${label}] ` : ''
  if (phase === 'attention') {
    return detail ? `${prefix}${detail}，来看看喵～` : `${prefix}这里需要你确认一下喵～`
  }
  if (phase === 'done') {
    return `${prefix}做完啦，快来看看喵！✦`
  }
  if (phase === 'failed') {
    return detail ? `${prefix}出错啦：${shortText(detail, 44)}` : `${prefix}喵呜…出了点问题`
  }
  if (phase === 'working') {
    const action = POSE_WORK_TEXT[pose] || POSE_WORK_TEXT.think
    return `${prefix}${action}`
  }
  return ''
}

function normalizeDirectEvent(source, body) {
  const rawState = String(body.state || body.status || '').trim().toLowerCase()
  const label = agentLabel(body.agent || body.source || source, body.agentName)
  const sessionId = String(body.sessionId || body.session || body.conversationId || 'default').slice(0, 80)
  const customText = shortText(body.text || body.line || body.message || '', 110)
  const tool = body.tool || body.toolName || ''
  const cwd = extractCwd(body)

  if (['idle', 'clear', 'reset', 'cancelled', 'canceled', 'aborted', 'stopped'].includes(rawState)) {
    return { source: normalizeSource(body.source || body.agent || source), label, sessionId, cwd, phase: 'idle', pose: 'idle', terminal: true, line: customText, customLine: Boolean(customText) }
  }
  if (['attention', 'confirm', 'approval', 'ask', 'waiting', 'input', 'permission'].includes(rawState)) {
    const detail = shortText(body.detail || '', 40)
    return {
      source: normalizeSource(body.source || body.agent || source),
      label,
      sessionId,
      cwd,
      phase: 'attention',
      pose: 'attention',
      detail,
      customLine: Boolean(customText),
      line: customText || buildDefaultLine('attention', 'attention', label, detail),
    }
  }
  if (['done', 'completed', 'complete', 'success', 'finished', 'ok'].includes(rawState)) {
    return {
      source: normalizeSource(body.source || body.agent || source),
      label,
      sessionId,
      cwd,
      phase: 'done',
      pose: 'done',
      terminal: true,
      customLine: Boolean(customText),
      line: customText || buildDefaultLine('done', 'done', label, ''),
    }
  }
  if (['failed', 'fail', 'error', 'errored', 'crash', 'timeout', 'timed_out', 'timedout'].includes(rawState)) {
    const defaultDetail = rawState.includes('time') ? '请求超时' : shortText(body.error || body.detail || '', 44)
    return {
      source: normalizeSource(body.source || body.agent || source),
      label,
      sessionId,
      cwd,
      phase: 'failed',
      pose: 'failed',
      terminal: body.terminal !== false,
      detail: defaultDetail,
      customLine: Boolean(customText),
      line: customText || buildDefaultLine('failed', 'failed', label, defaultDetail),
    }
  }
  if (['read', 'write', 'search', 'run', 'delegate', 'think'].includes(rawState)) {
    return {
      source: normalizeSource(body.source || body.agent || source),
      label,
      sessionId,
      cwd,
      phase: 'working',
      pose: rawState,
      tool,
      customLine: Boolean(customText),
      line: customText || buildDefaultLine('working', rawState, label, ''),
    }
  }
  if (['thinking', 'working', 'busy', 'running', 'active', 'start'].includes(rawState)) {
    const classified = tool ? classifyToolPose(tool, body.args || body.toolInput) : { phase: 'working', pose: 'think', detail: '' }
    return {
      source: normalizeSource(body.source || body.agent || source),
      label,
      sessionId,
      cwd,
      phase: classified.phase,
      pose: classified.pose,
      tool,
      detail: classified.phase === 'attention' ? classified.detail : '',
      customLine: Boolean(customText),
      line: customText || buildDefaultLine(classified.phase, classified.pose, label, classified.detail),
    }
  }
  return null
}

/**
 * Normalize an incoming hook payload from any supported Agent into a canonical event:
 *   { source, label, sessionId, phase: 'working'|'attention'|'done'|'failed'|'idle', pose, terminal?, line, tool?, rawEvent }
 * Returns null if the hook event should be silently ignored.
 */
function normalizeHookEvent(sourceHint, payload, queryEvent) {
  const body = payload && typeof payload === 'object' ? payload : {}
  const src = normalizeSource(sourceHint || body.source || body.agent)

  // Explicit simple POST /event schema
  if (body.state || (src === 'custom' && body.status)) {
    return normalizeDirectEvent(src, body)
  }

  const label = agentLabel(src, body.agentName)
  const sessionId = String(
    body.conversationId || body.session_id || body.sessionId || body.conversation_id || body.thread_id || 'default'
  ).slice(0, 80)
  const cwd = extractCwd(body)
  const ev = String(body.hookEventName || body.hook_event_name || body.event || body.type || queryEvent || '').trim()
  const evLower = ev.toLowerCase()
  const withCwd = obj => (obj ? (cwd ? { ...obj, cwd } : obj) : null)

  // ---------------- Antigravity (camelCase protojson hooks)
  if (src === 'antigravity') {
    if (ev === 'SessionStart') return null
    if (ev === 'PreInvocation') {
      return withCwd({ source: 'antigravity', label, sessionId, phase: 'working', pose: 'think', line: buildDefaultLine('working', 'think', label), rawEvent: ev })
    }
    if (ev === 'PreToolUse') {
      const tc = body.toolCall && typeof body.toolCall === 'object' ? body.toolCall : {}
      const tName = tc.name || body.toolName || ''
      const tArgs = tc.args || body.args || {}
      const classified = classifyToolPose(tName, tArgs)
      const isSched = /^(schedule|cron|timer|set_timer|schedule_task)$/.test(String(tName).toLowerCase())
      return withCwd({
        source: 'antigravity',
        label,
        sessionId,
        phase: classified.phase,
        pose: classified.pose,
        tool: tName,
        ...(isSched ? { scheduleNote: formatScheduleNote(label, tArgs), scheduleSpan: formatScheduleSpan(tArgs) } : {}),
        ...(classified.phase === 'attention' ? { detail: classified.detail } : {}),
        line: buildDefaultLine(classified.phase, classified.pose, label, classified.phase === 'attention' ? classified.detail : ''),
        rawEvent: ev,
      })
    }
    if (ev === 'PostToolUse' || ev === 'PostToolUseFailure') {
      const tc = body.toolCall && typeof body.toolCall === 'object' ? body.toolCall : {}
      const failDetail = ev === 'PostToolUseFailure' ? (extractFailureInfo(body) || (tc.name ? `${tc.name} 失败` : '工具调用失败')) : extractFailureInfo(body)
      if (failDetail) {
        return withCwd({
          source: 'antigravity',
          label,
          sessionId,
          phase: 'failed',
          pose: 'failed',
          terminal: false,
          tool: tc.name || '',
          line: buildDefaultLine('failed', 'failed', label, tc.name ? `${tc.name} 失败` : failDetail),
          rawEvent: ev,
        })
      }
      return withCwd({ source: 'antigravity', label, sessionId, phase: 'working', pose: 'think', tool: tc.name || '', line: buildDefaultLine('working', 'think', label), rawEvent: ev })
    }
    if (ev === 'PostInvocation') return null
    if (ev === 'Stop' || ev === 'StopFailure') {
      const failDetail = ev === 'StopFailure' ? (extractFailureInfo(body) || '任务异常终止') : extractFailureInfo(body)
      if (failDetail) {
        return withCwd({
          source: 'antigravity',
          label,
          sessionId,
          phase: 'failed',
          pose: 'failed',
          terminal: true,
          line: buildDefaultLine('failed', 'failed', label, failDetail),
          rawEvent: ev,
        })
      }
      if (isUserCancelReason(body)) {
        return withCwd({ source: 'antigravity', label, sessionId, phase: 'idle', pose: 'idle', terminal: true, line: '', rawEvent: ev })
      }
      // If background tasks or subagents are still running (fullyIdle === false), the overall
      // conversation task is NOT finished yet — stay working instead of celebrating prematurely!
      if (body.fullyIdle === false) {
        return withCwd({
          source: 'antigravity',
          label,
          sessionId,
          phase: 'working',
          pose: 'run',
          bgWaiting: true,
          line: buildDefaultLine('working', 'run', label),
          rawEvent: ev,
        })
      }
      return withCwd({
        source: 'antigravity',
        label,
        sessionId,
        phase: 'done',
        pose: 'done',
        terminal: true,
        line: buildDefaultLine('done', 'done', label),
        rawEvent: ev,
      })
    }
  }

  // ---------------- DeepSeek Harness (Cordis session/event + bridge fallback)
  if (src === 'dsh') {
    if (['turn/start', 'step/start', 'agent/turn-starting', 'agent/request', 'llm/request'].includes(evLower)) {
      return withCwd({ source: 'dsh', label, sessionId, phase: 'working', pose: 'think', line: buildDefaultLine('working', 'think', label), rawEvent: ev })
    }
    if (evLower === 'tool/call' || evLower === 'tools/pre-execute') {
      const toolName = body.toolName || body.tool_name || body.name || (body.tool && body.tool.name) || ''
      const toolArgs = body.toolArgs || body.tool_input || body.args || body.input || {}
      const classified = classifyToolPose(toolName, toolArgs)
      return withCwd({
        source: 'dsh',
        label,
        sessionId,
        phase: classified.phase,
        pose: classified.pose,
        tool: toolName,
        line: buildDefaultLine(classified.phase, classified.pose, label, classified.phase === 'attention' ? classified.detail : ''),
        rawEvent: ev,
      })
    }
    if (['approval/asked', 'approval/request', 'approval/requested'].includes(evLower)) {
      const detail = shortText(body.summary || body.toolName || body.reason || '', 40)
      return withCwd({
        source: 'dsh',
        label,
        sessionId,
        phase: 'attention',
        pose: 'attention',
        line: buildDefaultLine('attention', 'attention', label, detail ? `等待确认：${detail}` : ''),
        rawEvent: ev,
      })
    }
    if (evLower === 'approval/decided') {
      const dec = String(body.decision || body.outcome || '').toLowerCase()
      if (['rejected', 'denied', 'cancelled', 'canceled', 'unavailable'].includes(dec)) {
        return withCwd({ source: 'dsh', label, sessionId, phase: 'failed', pose: 'failed', terminal: false, line: buildDefaultLine('failed', 'failed', label, '审批未通过'), rawEvent: ev })
      }
      return withCwd({ source: 'dsh', label, sessionId, phase: 'working', pose: 'think', line: buildDefaultLine('working', 'think', label), rawEvent: ev })
    }
    if (evLower === 'tool/result' || evLower === 'tools/result' || evLower === 'tools/post-execute') {
      const failDetail = extractFailureInfo(body)
      if (failDetail) {
        const toolName = body.toolName || body.name || ''
        return withCwd({
          source: 'dsh',
          label,
          sessionId,
          phase: 'failed',
          pose: 'failed',
          terminal: false,
          tool: toolName,
          line: buildDefaultLine('failed', 'failed', label, toolName ? `${toolName} 执行出错` : failDetail),
          rawEvent: ev,
        })
      }
      return withCwd({ source: 'dsh', label, sessionId, phase: 'working', pose: 'think', line: buildDefaultLine('working', 'think', label), rawEvent: ev })
    }
    if (['agent/request-error', 'turn/error', 'session/error', 'llm/error', 'agent/error'].includes(evLower)) {
      const failDetail = extractFailureInfo(body) || '模型请求出错'
      return withCwd({ source: 'dsh', label, sessionId, phase: 'failed', pose: 'failed', terminal: false, line: buildDefaultLine('failed', 'failed', label, failDetail), rawEvent: ev })
    }
    if (['turn/end', 'agent/turn-stopping', 'agent/turn-aborting'].includes(evLower)) {
      if (body.isSubagent === true || body.parentSessionId) return null
      const failDetail = extractFailureInfo(body)
      if (failDetail) {
        return withCwd({ source: 'dsh', label, sessionId, phase: 'failed', pose: 'failed', terminal: true, line: buildDefaultLine('failed', 'failed', label, failDetail), rawEvent: ev })
      }
      if (evLower === 'agent/turn-aborting' || isUserCancelReason(body)) {
        return withCwd({ source: 'dsh', label, sessionId, phase: 'idle', pose: 'idle', terminal: true, line: '', rawEvent: ev })
      }
      return withCwd({ source: 'dsh', label, sessionId, phase: 'done', pose: 'done', terminal: true, line: buildDefaultLine('done', 'done', label), rawEvent: ev })
    }
    // Fall through to generic Claude/Codex hook event names if DSH uses @deepseek-ai/dsh-hooks-claude-code
  }

  // ---------------- Cursor specific camelCase events
  if (evLower === 'beforesubmitprompt') {
    return withCwd({ source: src, label, sessionId, phase: 'working', pose: 'think', line: buildDefaultLine('working', 'think', label), rawEvent: ev })
  }
  if (evLower === 'beforereadfile' || evLower === 'beforetabfileread') {
    return withCwd({ source: src, label, sessionId, phase: 'working', pose: 'read', line: buildDefaultLine('working', 'read', label), rawEvent: ev })
  }
  if (evLower === 'afterfileedit' || evLower === 'aftertabfileedit') {
    return withCwd({ source: src, label, sessionId, phase: 'working', pose: 'write', line: buildDefaultLine('working', 'write', label), rawEvent: ev })
  }
  if (evLower === 'beforeshellexecution') {
    return withCwd({ source: src, label, sessionId, phase: 'working', pose: 'run', line: buildDefaultLine('working', 'run', label), rawEvent: ev })
  }
  if (evLower === 'aftershellexecution') {
    if (body.exit_code && Number(body.exit_code) !== 0) {
      return withCwd({ source: src, label, sessionId, phase: 'failed', pose: 'failed', terminal: false, line: buildDefaultLine('failed', 'failed', label, '命令执行失败'), rawEvent: ev })
    }
    return withCwd({ source: src, label, sessionId, phase: 'working', pose: 'think', line: buildDefaultLine('working', 'think', label), rawEvent: ev })
  }
  if (evLower === 'beforemcpexecution') {
    const classified = classifyToolPose(body.tool_name || body.toolName || 'mcp', body.tool_input || body.args)
    return withCwd({ source: src, label, sessionId, phase: classified.phase, pose: classified.pose, line: buildDefaultLine(classified.phase, classified.pose, label), rawEvent: ev })
  }

  // ---------------- Universal Qoder / Claude Code / Gemini CLI / Codex events
  if (['userpromptsubmit', 'beforeagent', 'beforemodel', 'preinvocation'].includes(evLower)) {
    return withCwd({ source: src, label, sessionId, phase: 'working', pose: 'think', line: buildDefaultLine('working', 'think', label), rawEvent: ev })
  }
  if (['pretooluse', 'beforetool'].includes(evLower)) {
    const toolName = body.tool_name || body.toolName || (body.toolCall && body.toolCall.name) || ''
    const toolInput = body.tool_input || body.toolInput || (body.toolCall && body.toolCall.args) || body.args || {}
    const classified = classifyToolPose(toolName, toolInput)
    return withCwd({
      source: src,
      label,
      sessionId,
      phase: classified.phase,
      pose: classified.pose,
      tool: toolName,
      line: buildDefaultLine(classified.phase, classified.pose, label, classified.phase === 'attention' ? classified.detail : ''),
      rawEvent: ev,
    })
  }
  if (['posttooluse', 'aftertool'].includes(evLower)) {
    const toolName = body.tool_name || body.toolName || ''
    const failDetail = extractFailureInfo(body) || (body.tool_response && body.tool_response.isError ? `${toolName || '工具'} 失败` : '')
    if (failDetail) {
      return withCwd({
        source: src,
        label,
        sessionId,
        phase: 'failed',
        pose: 'failed',
        terminal: false,
        tool: toolName,
        line: buildDefaultLine('failed', 'failed', label, toolName ? `${toolName} 失败` : failDetail),
        rawEvent: ev,
      })
    }
    return withCwd({ source: src, label, sessionId, phase: 'working', pose: 'think', tool: toolName, line: buildDefaultLine('working', 'think', label), rawEvent: ev })
  }
  if (['posttoolusefailure', 'stopfailure', 'permissiondenied'].includes(evLower)) {
    const toolName = body.tool_name || body.toolName || ''
    const detail = extractFailureInfo(body) || (toolName ? `${toolName} 失败` : (evLower === 'permissiondenied' ? '权限被拒绝' : ''))
    return withCwd({
      source: src,
      label,
      sessionId,
      phase: 'failed',
      pose: 'failed',
      terminal: evLower === 'stopfailure',
      tool: toolName,
      line: buildDefaultLine('failed', 'failed', label, detail),
      rawEvent: ev,
    })
  }
  if (['permissionrequest', 'elicitation', 'approval-requested'].includes(evLower)) {
    const toolName = body.tool_name || body.toolName || ''
    const detail = shortText(body.message || (toolName ? `等待批准 ${toolName}` : ''), 40)
    return withCwd({
      source: src,
      label,
      sessionId,
      phase: 'attention',
      pose: 'attention',
      tool: toolName,
      line: buildDefaultLine('attention', 'attention', label, detail),
      rawEvent: ev,
    })
  }
  if (evLower === 'notification') {
    const msg = shortText(body.message || body.title || '', 44)
    const ntype = String(body.notification_type || body.type || '').toLowerCase()
    if (ntype.includes('error') || ntype.includes('fail') || ntype.includes('timeout')) {
      return withCwd({ source: src, label, sessionId, phase: 'failed', pose: 'failed', terminal: false, line: buildDefaultLine('failed', 'failed', label, msg), rawEvent: ev })
    }
    return withCwd({ source: src, label, sessionId, phase: 'attention', pose: 'attention', line: buildDefaultLine('attention', 'attention', label, msg), rawEvent: ev })
  }
  if (evLower === 'subagentstart') {
    return withCwd({ source: src, label, sessionId, phase: 'working', pose: 'delegate', line: buildDefaultLine('working', 'delegate', label), rawEvent: ev })
  }
  if (evLower === 'taskcompleted' || evLower === 'subagentstop') {
    // Completing a single sub-task or subagent does NOT mean the overall conversation finished.
    return null
  }
  if (['stop', 'afteragent', 'agent-turn-complete'].includes(evLower)) {
    if (body.stop_hook_active === true) return null
    const failDetail = extractFailureInfo(body)
    if (failDetail) {
      return withCwd({ source: src, label, sessionId, phase: 'failed', pose: 'failed', terminal: true, line: buildDefaultLine('failed', 'failed', label, failDetail), rawEvent: ev })
    }
    if (isUserCancelReason(body)) {
      return withCwd({ source: src, label, sessionId, phase: 'idle', pose: 'idle', terminal: true, line: '', rawEvent: ev })
    }
    return withCwd({ source: src, label, sessionId, phase: 'done', pose: 'done', terminal: true, line: buildDefaultLine('done', 'done', label), rawEvent: ev })
  }
  if (['sessionend', 'sessionstart', 'queryend'].includes(evLower)) {
    if (evLower === 'sessionend') {
      return withCwd({ source: src, label, sessionId, phase: 'idle', pose: 'idle', terminal: true, line: '', rawEvent: ev })
    }
    return null
  }

  return null
}

/**
 * Return the exact HTTP JSON response body required by the calling Agent's hook contract
 * (especially Antigravity's strict protojson parser for PreToolUse and Stop).
 */
function httpResponseForHook(source, eventName) {
  const src = normalizeSource(source)
  const ev = String(eventName || '').trim()
  if (src === 'antigravity') {
    if (ev === 'PreToolUse' || ev === 'Stop') return { decision: 'allow' }
    return {}
  }
  return {}
}

/**
 * Tracks concurrent multi-agent sessions and computes the single pet state to display,
 * with automatic stale-session cleanup and post-done/failed fallback to remaining active sessions.
 */
class AgentSessionTracker {
  constructor(options = {}) {
    this.onEmit = typeof options.onEmit === 'function' ? options.onEmit : () => {}
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.workingStaleMs = options.workingStaleMs || WORKING_STALE_MS
    this.attentionStaleMs = options.attentionStaleMs || ATTENTION_STALE_MS
    this.toolPoseMinHoldMs = Number.isFinite(Number(options.toolPoseMinHoldMs)) ? Math.max(0, Number(options.toolPoseMinHoldMs)) : TOOL_POSE_MIN_HOLD_MS
    this.doneDebounceMs = Number.isFinite(Number(options.doneDebounceMs)) ? Math.max(0, Number(options.doneDebounceMs)) : DONE_DEBOUNCE_MS
    this.doneHoldMs = options.doneHoldMs || DONE_HOLD_MS
    this.failedHoldMs = options.failedHoldMs || FAILED_HOLD_MS
    this.sessions = new Map()
    this.lastEvent = null
    this.settleTimer = null
    this.activeBanner = null
    this.displayedKey = null
    this.displayedAt = 0
    this.pendingDoneTimers = new Map()
    this.thinkRevertTimers = new Map()
    this.lastToolBySession = new Map()
    this.lastScheduleNote = new Map()
    this.lastErrorBySession = new Map()
    this.lastCwdBySession = new Map()
    this.sweepTimer = setInterval(() => this.sweepStale(), 15000)
    if (this.sweepTimer && typeof this.sweepTimer.unref === 'function') this.sweepTimer.unref()
  }

  dispose() {
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = null
    this.activeBanner = null
    for (const t of this.pendingDoneTimers.values()) clearTimeout(t)
    this.pendingDoneTimers.clear()
    for (const t of this.thinkRevertTimers.values()) clearTimeout(t)
    this.thinkRevertTimers.clear()
    this.lastToolBySession.clear()
    this.lastScheduleNote.clear()
    this.lastErrorBySession.clear()
    this.lastCwdBySession.clear()
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.sweepTimer = null
    this.sessions.clear()
  }

  clearThinkRevert(key) {
    const t = this.thinkRevertTimers.get(key)
    if (t) clearTimeout(t)
    this.thinkRevertTimers.delete(key)
  }

  clearPendingDone(key) {
    if (key === undefined) {
      for (const t of this.pendingDoneTimers.values()) clearTimeout(t)
      this.pendingDoneTimers.clear()
      return
    }
    const t = this.pendingDoneTimers.get(key)
    if (t) clearTimeout(t)
    this.pendingDoneTimers.delete(key)
  }

  emitState(ev, key) {
    this.displayedKey = key || null
    this.displayedAt = this.now()
    this.onEmit(ev)
  }

  /** Pick the highest-priority active session (attention > most recent working). */
  pickActive() {
    this.pruneStale()
    let bestAttention = null
    let bestWorking = null
    for (const entry of this.sessions.values()) {
      if (entry.phase === 'attention') {
        if (!bestAttention || entry.updatedAt >= bestAttention.updatedAt) bestAttention = entry
      } else if (entry.phase === 'working') {
        if (!bestWorking || entry.updatedAt >= bestWorking.updatedAt) bestWorking = entry
      }
    }
    return bestAttention || bestWorking || null
  }

  pruneStale() {
    const now = this.now()
    let removed = false
    for (const [key, entry] of this.sessions.entries()) {
      const ttl = entry.phase === 'attention' ? this.attentionStaleMs : this.workingStaleMs
      if (now - entry.updatedAt >= ttl) {
        this.sessions.delete(key)
        removed = true
      }
    }
    return removed
  }

  sweepStale() {
    const hadAny = this.sessions.size > 0
    if (!this.pruneStale()) return
    if (this.activeBanner) return // an explicit done/failed banner is holding; it will settle itself
    const next = this.pickActive()
    if (next) this.emitState(next, `${next.source || 'custom'}:${next.sessionId || 'default'}`)
    else if (hadAny) this.emitState({ phase: 'idle', pose: 'idle', source: 'custom', label: '', line: '' }, null)
  }

  armSettle(ms, banner) {
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.activeBanner = banner || null
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null
      this.activeBanner = null
      const next = this.pickActive()
      if (next) this.emitState(next, `${next.source || 'custom'}:${next.sessionId || 'default'}`)
      else this.emitState({ phase: 'idle', pose: 'idle', source: 'custom', label: '', line: '' }, null)
    }, ms)
    if (this.settleTimer && typeof this.settleTimer.unref === 'function') this.settleTimer.unref()
  }

  ingest(event) {
    if (!event || !event.phase) return null
    const now = this.now()
    const key = `${event.source || 'custom'}:${event.sessionId || 'default'}`
    if (event.cwd) this.lastCwdBySession.set(key, event.cwd)
    const inheritedCwd = event.cwd || this.lastCwdBySession.get(key) || ''
    if (event.tool) {
      const tLower = String(event.tool).trim().toLowerCase()
      this.lastToolBySession.set(key, tLower)
      if (event.scheduleNote) this.lastScheduleNote.set(key, { note: event.scheduleNote, span: event.scheduleSpan || '' })
      else if (!/^(schedule|cron|timer|set_timer|schedule_task|sleep)$/.test(tLower)) this.lastScheduleNote.delete(key)
    }
    let stamped = { ...event, ...(inheritedCwd ? { cwd: inheritedCwd } : {}), updatedAt: now }
    // If a turn ends with `done` right after an unhandled request/tool error (with ZERO
    // subsequent working step showing recovery), treat the termination as `failed` instead
    // of falsely celebrating completion (fixes DSH/Agent timeout & 404/503 error aborts).
    if (stamped.phase === 'done') {
      const recentErr = this.lastErrorBySession.get(key)
      if (recentErr && (now - recentErr.at) <= 20000) {
        stamped = {
          ...stamped,
          phase: 'failed',
          pose: 'failed',
          terminal: true,
          detail: recentErr.detail || '请求出错或超时',
          line: recentErr.line || buildDefaultLine('failed', 'failed', stamped.label, '请求出错或超时'),
        }
      }
    }
    // A silent timer/cron (`schedule`) background wait should NOT keep the pet stuck in
    // working/run pose while waiting for the next alarm — release back to normal mode immediately,
    // with a gentle bubble note if no other work is running.
    if (stamped.bgWaiting && /^(schedule|cron|timer|set_timer|schedule_task|sleep)$/.test(this.lastToolBySession.get(key) || '')) {
      const savedSched = this.lastScheduleNote.get(key)
      const note = (savedSched && savedSched.note) || formatScheduleNote(stamped.label)
      const span = (savedSched && savedSched.span) || ''
      stamped = { ...stamped, phase: 'idle', pose: 'idle', terminal: true, line: note, scheduleSpan: span, isScheduleWait: true }
    }
    this.lastEvent = {
      source: stamped.source,
      label: stamped.label,
      phase: stamped.phase,
      pose: stamped.pose,
      line: stamped.line || '',
      tool: stamped.tool || '',
      cwd: stamped.cwd || '',
      at: now,
    }

    if (stamped.phase === 'idle') {
      this.clearPendingDone(key)
      this.clearThinkRevert(key)
      this.lastToolBySession.delete(key)
      this.lastScheduleNote.delete(key)
      this.lastErrorBySession.delete(key)
      this.lastCwdBySession.delete(key)
      this.sessions.delete(key)
      if (this.activeBanner && this.activeBanner.key === key) {
        if (this.settleTimer) clearTimeout(this.settleTimer)
        this.settleTimer = null
        this.activeBanner = null
      }
      if (this.activeBanner) return this.activeBanner.emitted
      const next = this.pickActive()
      const emitted = next || {
        phase: 'idle',
        pose: 'idle',
        source: stamped.source,
        label: stamped.label,
        line: stamped.isScheduleWait ? (stamped.line || '') : '',
        ...(stamped.isScheduleWait ? { isScheduleWait: true, scheduleSpan: stamped.scheduleSpan || '' } : {}),
      }
      this.emitState(emitted, next ? `${next.source || 'custom'}:${next.sessionId || 'default'}` : null)
      return emitted
    }

    if (stamped.phase === 'done') {
      this.clearThinkRevert(key)
      this.lastToolBySession.delete(key)
      this.lastScheduleNote.delete(key)
      this.lastErrorBySession.delete(key)
      this.lastCwdBySession.delete(key)
      this.sessions.delete(key)
      const holdMs = this.doneHoldMs
      const fireDone = () => {
        this.pendingDoneTimers.delete(key)
        this.pruneStale()
        // If another session is actively waiting for user confirmation, keep attention on top!
        const active = this.pickActive()
        if (active && active.phase === 'attention') {
          this.emitState(active, `${active.source || 'custom'}:${active.sessionId || 'default'}`)
          return
        }
        const remaining = this.sessions.size
        const suffix = remaining > 0 ? `（另有 ${remaining} 个任务进行中）` : ''
        const line = (stamped.line || '') + suffix
        const emitted = { ...stamped, line, holdMs, remainingTasks: remaining }
        this.emitState(emitted, key)
        this.armSettle(holdMs, { key, phase: 'done', emitted })
      }
      this.clearPendingDone(key)
      if (this.doneDebounceMs > 0) {
        const timer = setTimeout(fireDone, this.doneDebounceMs)
        if (timer && typeof timer.unref === 'function') timer.unref()
        this.pendingDoneTimers.set(key, timer)
      } else {
        fireDone()
      }
      return { ...stamped, holdMs }
    }

    if (stamped.phase === 'failed') {
      this.clearPendingDone(key)
      this.clearThinkRevert(key)
      if (stamped.terminal !== false) {
        this.lastToolBySession.delete(key)
        this.lastScheduleNote.delete(key)
        this.lastErrorBySession.delete(key)
        this.lastCwdBySession.delete(key)
        this.sessions.delete(key)
      } else {
        // Non-terminal error mid-turn: remember it so an immediate subsequent `turn/end` or
        // `Stop` with no recovery step does NOT falsely overwrite `failed` with `done`.
        this.lastErrorBySession.set(key, { at: now, line: stamped.line || '', detail: stamped.detail || '' })
        this.sessions.set(key, { ...stamped, phase: 'working', pose: 'think', line: buildDefaultLine('working', 'think', stamped.label) })
      }
      const holdMs = this.failedHoldMs
      const emitted = { ...stamped, holdMs }
      this.emitState(emitted, key)
      this.armSettle(holdMs, { key, phase: 'failed', emitted })
      return emitted
    }

    // Active working or attention session — recovery succeeded, so clear any prior transient error
    // and cancel THIS session's pending debounced done!
    this.lastErrorBySession.delete(key)
    this.clearPendingDone(key)
    const prev = this.sessions.get(key)

    // Smooth anti-flicker dwell: fast tool calls (read_file / edit_file take 20-80 ms) would
    // otherwise flash for 2 frames and snap straight back to `think` on PostToolUse / PreInvocation.
    // Hold specific tool poses for at least `toolPoseMinHoldMs` before reverting back to `think`
    // (attention -> think still clears immediately, and a new specific tool switches immediately).
    if (
      stamped.phase === 'working' &&
      stamped.pose === 'think' &&
      this.toolPoseMinHoldMs > 0 &&
      prev &&
      prev.phase === 'working' &&
      TOOL_POSES.has(prev.pose)
    ) {
      const startedAt = prev.poseStartedAt || prev.updatedAt
      const remaining = this.toolPoseMinHoldMs - (now - startedAt)
      if (remaining > 0) {
        prev.updatedAt = now
        this.clearThinkRevert(key)
        const timer = setTimeout(() => {
          this.thinkRevertTimers.delete(key)
          if (this.sessions.get(key) !== prev) return
          const reverted = { ...stamped, updatedAt: this.now() }
          this.sessions.set(key, reverted)
          if (this.activeBanner) return // never interrupt another session's done/failed banner
          const active = this.pickActive() || reverted
          this.emitState(active, `${active.source || 'custom'}:${active.sessionId || 'default'}`)
        }, remaining)
        if (timer && typeof timer.unref === 'function') timer.unref()
        this.thinkRevertTimers.set(key, timer)
        return prev
      }
    }

    this.clearThinkRevert(key)
    if (stamped.phase === 'working' && TOOL_POSES.has(stamped.pose)) {
      stamped.poseStartedAt = (prev && prev.phase === 'working' && prev.pose === stamped.pose && prev.poseStartedAt)
        ? prev.poseStartedAt
        : now
    }
    this.sessions.set(key, stamped)

    // Banner protection: while session A's done/failed banner is holding (4.5-5.5s),
    // routine `working` updates from a DIFFERENT session B are recorded silently and will
    // smoothly take over when settleTimer ends — never cutting A's alert short!
    // Urgent `attention` OR a brand-new turn from the SAME session A clears the banner immediately.
    if (this.activeBanner) {
      if (stamped.phase === 'attention' || this.activeBanner.key === key) {
        if (this.settleTimer) clearTimeout(this.settleTimer)
        this.settleTimer = null
        this.activeBanner = null
      } else {
        return this.activeBanner.emitted
      }
    }

    const chosen = this.pickActive() || stamped
    const chosenKey = `${chosen.source || 'custom'}:${chosen.sessionId || 'default'}`

    // Anti-ping-pong between two concurrent `working` sessions: if another working session
    // just switched poses < toolPoseMinHoldMs ago and is still alive, don't fight over the
    // canvas every 150ms (urgent `attention` and same-session pose changes always apply immediately).
    if (
      chosen.phase === 'working' &&
      this.toolPoseMinHoldMs > 0 &&
      this.displayedKey &&
      this.displayedKey !== chosenKey &&
      this.sessions.has(this.displayedKey) &&
      (now - this.displayedAt) < this.toolPoseMinHoldMs
    ) {
      return this.sessions.get(this.displayedKey)
    }

    this.emitState(chosen, chosenKey)
    return chosen
  }

  summary() {
    this.pruneStale()
    return {
      activeCount: this.sessions.size,
      active: this.pickActive(),
      lastEvent: this.lastEvent,
    }
  }
}

/**
 * Start a loopback-only HTTP server on 127.0.0.1:<port>.
 * Routes:
 *   GET  /health            -> { ok: true, port, activeCount, lastEvent }
 *   POST /event             -> generic Agent event API
 *   POST /hook/:source      -> native hook endpoint for antigravity/qoder/dsh/claude/cursor/gemini/codex
 */
function createAgentBridgeServer(options = {}) {
  const port = clampPort(options.port, DEFAULT_PORT)
  const tracker = options.tracker || new AgentSessionTracker({ onEmit: options.onEmit })
  let listening = false
  let boundPort = port
  let lastError = ''

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', `http://127.0.0.1:${boundPort}`)
    const pathname = urlObj.pathname

    if (req.method === 'GET' && pathname === '/health') {
      const body = JSON.stringify({ ok: true, port: boundPort, ...tracker.summary() })
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(body)
      return
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end('{"error":"method_not_allowed"}')
      return
    }

    let source = 'custom'
    if (pathname === '/event') {
      source = urlObj.searchParams.get('source') || 'custom'
    } else if (pathname.startsWith('/hook/')) {
      source = decodeURIComponent(pathname.slice('/hook/'.length)).split('/')[0] || 'custom'
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end('{"error":"not_found"}')
      return
    }

    const queryEvent = urlObj.searchParams.get('event') || ''
    const chunks = []
    let bytes = 0
    let aborted = false
    req.on('data', chunk => {
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        aborted = true
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end('{}')
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (aborted) return
      const rawText = Buffer.concat(chunks).toString('utf8').trim()
      let parsed = {}
      if (rawText) {
        try {
          parsed = JSON.parse(rawText)
        } catch {
          parsed = {}
        }
      }
      const evName = (parsed && (parsed.hookEventName || parsed.hook_event_name || parsed.event)) || queryEvent
      try {
        const normalized = normalizeHookEvent(source, parsed, queryEvent)
        if (normalized) tracker.ingest(normalized)
      } catch (err) {
        console.warn('pet: agent bridge ingest error:', err.message)
      }
      const reply = httpResponseForHook(source, evName)
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(reply))
    })
  })

  function start() {
    return new Promise(resolve => {
      server.once('error', err => {
        listening = false
        lastError = err && err.code === 'EADDRINUSE'
          ? `端口 ${port} 已被占用，请在设置中更换端口`
          : (err && err.message ? err.message : String(err))
        resolve({ ok: false, port, error: lastError })
      })
      server.listen(port, '127.0.0.1', () => {
        listening = true
        lastError = ''
        const addr = server.address()
        boundPort = (addr && typeof addr === 'object' && addr.port) || port
        resolve({ ok: true, port: boundPort, error: '' })
      })
    })
  }

  function stop() {
    tracker.dispose()
    return new Promise(resolve => {
      if (!listening) { resolve(); return }
      listening = false
      server.close(() => resolve())
    })
  }

  function status() {
    return {
      running: listening,
      port: boundPort,
      error: lastError,
      ...tracker.summary(),
    }
  }

  return { server, tracker, start, stop, status }
}

// ---------------------------------------------------------------- hook config helpers
function resolveEnvPaths(env = {}) {
  const home = env.homeDir || os.homedir()
  const appData = env.appData || process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
  const userData = env.userData || path.join(appData, 'gemini-desktop-pet')
  return { home, appData, userData }
}

function readJsonSafe(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function backupOnce(filePath) {
  if (!fs.existsSync(filePath)) return
  const bak = filePath + '.jiminai-backup'
  if (!fs.existsSync(bak)) {
    try { fs.copyFileSync(filePath, bak) } catch { /* ignore */ }
  }
}

function writeJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8')
}

/**
 * Tiny zero-dependency Windows cmd script using built-in System32\curl.exe.
 * Reads JSON payload from stdin and forwards to JiminaiPet's local HTTP bridge.
 * Fail-open: if JiminaiPet is closed, returns compliant allow/{} JSON in <20ms and exits 0.
 */
function buildNotifyCmdScript() {
  return [
    '@echo off',
    'setlocal',
    'set "SRC=%~1"',
    'set "EV=%~2"',
    'set "PORT=%~3"',
    'if "%SRC%"=="" set "SRC=custom"',
    'if "%PORT%"=="" set "PORT=27182"',
    '"%SystemRoot%\\System32\\curl.exe" --noproxy "*" -sS -m 1 --connect-timeout 0.25 -X POST -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:%PORT%/hook/%SRC%?event=%EV%" 2>nul',
    'if errorlevel 1 (',
    '  if /i "%SRC%"=="antigravity" (',
    '    if /i "%EV%"=="PreToolUse" (',
    '      echo {"decision":"allow"}',
    '    ) else if /i "%EV%"=="Stop" (',
    '      echo {"decision":"allow"}',
    '    ) else (',
    '      echo {}',
    '    )',
    '  ) else (',
    '    echo {}',
    '  )',
    ')',
    'exit /b 0',
    '',
  ].join('\r\n')
}

function ensureSharedNotifyScript(env) {
  const { userData } = resolveEnvPaths(env)
  const scriptPath = path.join(userData, 'hooks', 'jiminai-notify.cmd')
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true })
  fs.writeFileSync(scriptPath, buildNotifyCmdScript(), 'utf8')
  return scriptPath
}

/**
 * Zero-dependency, strictly non-blocking Cordis ESM plugin for DeepSeek Harness (dsh / 词元工坊).
 * Subscribes only to observer events (session/event, tools/result, agent/request-error) and
 * fires a 250ms-timeout loopback POST so it can never delay or fail the harness.
 */
function buildDshCordisPluginSource(port) {
  const safePort = clampPort(port)
  return `'use strict';
import http from 'node:http';

export const name = '${HOOK_MARKER}';

function postEvent(port, payload) {
  try {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/hook/dsh',
      method: 'POST',
      timeout: 250,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': body.length,
      },
    }, res => { res.resume(); });
    req.on('error', () => {});
    req.on('timeout', () => { try { req.destroy(); } catch {} });
    if (typeof req.unref === 'function') req.unref();
    req.end(body);
  } catch {}
}

export function apply(ctx, config = {}) {
  const port = Number(config && config.port) || ${safePort};
  const sidOf = (session, event) => String(
    (session && (session.id || session.sessionId)) ||
    (event && (event.sessionId || event.session_id)) ||
    'default'
  );

  const cwdOf = (session, event) => String(
    (session && (session.cwd || session.workdir || session.workspaceDir)) ||
    (event && (event.cwd || event.workdir || event.workspaceDir)) ||
    ''
  );

  ctx.on('session/event', (session, event) => {
    if (!event || typeof event !== 'object') return;
    const type = String(event.type || '');
    if (!type) return;
    const cwd = cwdOf(session, event);
    if (type === 'turn/start' || type === 'step/start') {
      postEvent(port, { event: type, sessionId: sidOf(session, event), cwd });
    } else if (type === 'tool/call') {
      postEvent(port, {
        event: 'tool/call',
        sessionId: sidOf(session, event),
        cwd,
        toolName: event.name || event.toolName || (event.call && event.call.name) || '',
        toolArgs: event.args || event.input || (event.call && event.call.args) || {},
      });
    } else if (type === 'approval/asked' || type === 'approval/request' || type === 'approval/requested') {
      postEvent(port, {
        event: 'approval/asked',
        sessionId: sidOf(session, event),
        cwd,
        toolName: event.toolName || event.tool || '',
        summary: event.summary || event.reason || '',
      });
    } else if (type === 'approval/decided') {
      postEvent(port, {
        event: 'approval/decided',
        sessionId: sidOf(session, event),
        cwd,
        decision: event.decision || event.outcome || '',
      });
    } else if (type === 'tool/result') {
      postEvent(port, {
        event: 'tool/result',
        sessionId: sidOf(session, event),
        cwd,
        toolName: event.name || event.toolName || '',
        isError: Boolean(event.isError || event.error),
        error: event.error ? String(event.error.message || event.error) : '',
      });
    } else if (type === 'turn/error' || type === 'session/error' || type === 'llm/error' || type === 'agent/error') {
      postEvent(port, {
        event: type,
        sessionId: sidOf(session, event),
        cwd,
        error: event.error ? String(event.error.message || event.error) : (event.message || 'request error'),
      });
    } else if (type === 'turn/end') {
      const parentId = (session && (session.parentId || session.parentSessionId)) || event.parentSessionId || '';
      if (parentId || event.isSubagent) return;
      postEvent(port, {
        event: 'turn/end',
        sessionId: sidOf(session, event),
        cwd,
        reason: event.reason || event.turnEndReason || event.stopReason || event.finishReason || 'completed',
        status: event.status || '',
        isError: Boolean(event.isError || event.failed),
        timedOut: Boolean(event.timedOut || event.timeout),
        error: event.error ? String(event.error.message || event.error) : '',
      });
    }
  });

  ctx.on('tools/result', (exec, result) => {
    if (!result || !result.isError) return;
    postEvent(port, {
      event: 'tools/result',
      sessionId: String((exec && exec.sessionId) || 'default'),
      toolName: (exec && (exec.name || exec.toolName)) || '',
      isError: true,
      error: result.error ? String(result.error) : '',
    });
  });

  ctx.on('agent/request-error', (info) => {
    postEvent(port, {
      event: 'agent/request-error',
      sessionId: String((info && info.sessionId) || 'default'),
      error: info && info.error ? String(info.error.message || info.error) : 'request error',
    });
  });
}
`
}

function buildAntigravityHooksJson(port) {
  const p = clampPort(port)
  const cmd = event => `scripts\\notify.cmd ${event} ${p}`
  return {
    [HOOK_MARKER]: {
      PreInvocation: [
        { type: 'command', command: cmd('PreInvocation'), timeout: 3 },
      ],
      PreToolUse: [
        { matcher: '*', hooks: [{ type: 'command', command: cmd('PreToolUse'), timeout: 3 }] },
      ],
      PostToolUse: [
        { matcher: '*', hooks: [{ type: 'command', command: cmd('PostToolUse'), timeout: 3 }] },
      ],
      Stop: [
        { type: 'command', command: cmd('Stop'), timeout: 3 },
      ],
    },
  }
}

function buildHttpHooksMap(source, port) {
  const p = clampPort(port)
  const mk = ev => ({
    type: 'http',
    url: `http://127.0.0.1:${p}/hook/${source}?event=${ev}&bridge=${HOOK_MARKER}`,
    timeout: 2,
  })
  return {
    UserPromptSubmit: [{ hooks: [mk('UserPromptSubmit')] }],
    PreToolUse: [{ matcher: '.*', hooks: [mk('PreToolUse')] }],
    PostToolUse: [{ matcher: '.*', hooks: [mk('PostToolUse')] }],
    PostToolUseFailure: [{ matcher: '.*', hooks: [mk('PostToolUseFailure')] }],
    PermissionRequest: [{ matcher: '.*', hooks: [mk('PermissionRequest')] }],
    Notification: [{ matcher: '.*', hooks: [mk('Notification')] }],
    SubagentStart: [{ matcher: '.*', hooks: [mk('SubagentStart')] }],
    Stop: [{ hooks: [mk('Stop')] }],
    StopFailure: [{ hooks: [mk('StopFailure')] }],
    SessionEnd: [{ hooks: [mk('SessionEnd')] }],
  }
}

function isJiminaiHookEntry(entry) {
  if (!entry || typeof entry !== 'object') return false
  const check = h => {
    if (!h || typeof h !== 'object') return false
    const u = String(h.url || '')
    const c = String(h.command || '')
    return u.includes(HOOK_MARKER) || c.includes('jiminai-notify.cmd') || c.includes(HOOK_MARKER)
  }
  if (check(entry)) return true
  if (Array.isArray(entry.hooks) && entry.hooks.some(check)) return true
  return false
}

function mergeJsonHooks(targetObj, addedHooks) {
  const next = stripJsonHooks(targetObj)
  const hooks = { ...(next.hooks && typeof next.hooks === 'object' ? next.hooks : {}) }
  for (const [ev, entries] of Object.entries(addedHooks)) {
    const existing = Array.isArray(hooks[ev]) ? hooks[ev].filter(item => !isJiminaiHookEntry(item)) : []
    hooks[ev] = [...existing, ...entries]
  }
  next.hooks = hooks
  return next
}

function stripJsonHooks(targetObj) {
  const next = { ...(targetObj && typeof targetObj === 'object' ? targetObj : {}) }
  if (!next.hooks || typeof next.hooks !== 'object') return next
  const hooks = {}
  for (const [ev, list] of Object.entries(next.hooks)) {
    if (!Array.isArray(list)) { hooks[ev] = list; continue }
    const kept = list.filter(item => !isJiminaiHookEntry(item))
    if (kept.length) hooks[ev] = kept
  }
  if (Object.keys(hooks).length) next.hooks = hooks
  else delete next.hooks
  return next
}

function hasJsonHooks(filePath) {
  if (!fs.existsSync(filePath)) return false
  const parsed = readJsonSafe(filePath)
  const hooks = parsed && parsed.hooks
  if (!hooks || typeof hooks !== 'object') return false
  return Object.values(hooks).some(list => Array.isArray(list) && list.some(isJiminaiHookEntry))
}

function resolveQoderTargets(env) {
  const { home } = resolveEnvPaths(env)
  const qoderCnDir = path.join(home, '.qoder-cn')
  const qoderDir = path.join(home, '.qoder')
  const hasCn = fs.existsSync(path.join(qoderCnDir, 'settings.json')) || fs.existsSync(path.join(qoderCnDir, 'plugins')) || fs.existsSync(path.join(qoderCnDir, 'app'))
  const hasIntl = fs.existsSync(path.join(qoderDir, 'settings.json')) || fs.existsSync(path.join(qoderDir, 'plugins')) || fs.existsSync(path.join(qoderDir, 'app'))
  const targets = []
  if (hasCn) targets.push({ dir: qoderCnDir, file: path.join(qoderCnDir, 'settings.json'), label: 'Qoder CN' })
  if (hasIntl) targets.push({ dir: qoderDir, file: path.join(qoderDir, 'settings.json'), label: 'Qoder' })
  if (!targets.length) {
    if (fs.existsSync(qoderCnDir)) targets.push({ dir: qoderCnDir, file: path.join(qoderCnDir, 'settings.json'), label: 'Qoder CN' })
    else targets.push({ dir: qoderDir, file: path.join(qoderDir, 'settings.json'), label: 'Qoder' })
  }
  return { targets, detected: hasCn || hasIntl || fs.existsSync(qoderCnDir) || fs.existsSync(qoderDir) }
}

function resolveDshTargets(env) {
  const { home, appData } = resolveEnvPaths(env)
  const targets = []

  // 1) Standard DeepSeek Harness CLI (~/.dsh/profiles/<name>/cordis.patch.yml)
  const cliHome = path.join(home, '.dsh')
  if (fs.existsSync(cliHome)) {
    const profilesRoot = path.join(cliHome, 'profiles')
    const profileNames = []
    try {
      if (fs.existsSync(profilesRoot)) {
        for (const ent of fs.readdirSync(profilesRoot, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue
          const pDir = path.join(profilesRoot, ent.name)
          if (fs.existsSync(path.join(pDir, 'cordis.patch.yml')) || fs.existsSync(path.join(pDir, 'cordis.yml')) || fs.existsSync(path.join(pDir, 'package.json'))) {
            profileNames.push(ent.name)
          }
        }
      }
    } catch { /* ignore */ }
    if (!profileNames.length) profileNames.push('default')
    for (const pName of profileNames) {
      targets.push({
        homeDir: cliHome,
        patchFile: path.join(profilesRoot, pName, 'cordis.patch.yml'),
        label: `DeepSeek Harness (${pName})`,
      })
    }
  }

  // 2) TokenWorks Desktop Harness (%APPDATA%\tokenworks-desktop-harness\profiles\desktop\cordis.patch.yml)
  const desktopHome = path.join(appData, 'tokenworks-desktop-harness')
  const desktopPatch = path.join(desktopHome, 'profiles', 'desktop', 'cordis.patch.yml')
  if (fs.existsSync(desktopPatch) || fs.existsSync(desktopHome)) {
    targets.push({
      homeDir: desktopHome,
      patchFile: desktopPatch,
      label: 'DeepSeek Harness Desktop（词元工坊）',
    })
  }

  if (targets.length) return { targets, detected: true }
  return {
    targets: [{
      homeDir: cliHome,
      patchFile: path.join(cliHome, 'profiles', 'default', 'cordis.patch.yml'),
      label: 'DeepSeek Harness',
    }],
    detected: false,
  }
}

function resolveDshTarget(env) {
  const res = resolveDshTargets(env)
  return { ...res.targets[0], detected: res.detected }
}

function dshPluginEntryPath(pluginDir) {
  const norm = String(pluginDir || '').replace(/\\/g, '/').replace(/\/+$/, '')
  if (/\.(mjs|js|cjs|ts)$/i.test(norm)) return norm
  return norm + '/index.mjs'
}

function patchDshYaml(rawText, pluginPath, port) {
  const cleaned = removeDshYamlBlock(rawText).trim()
  // Node ESM refuses directory imports (ERR_UNSUPPORTED_DIR_IMPORT), so Cordis must
  // receive the explicit index.mjs entry file path rather than the plugin folder.
  const entryPath = dshPluginEntryPath(pluginPath)
  const block = [
    DSH_BEGIN,
    '- insert:',
    `    - id: ${HOOK_MARKER}`,
    `      name: "${entryPath}"`,
    '      config:',
    `        port: ${clampPort(port)}`,
    DSH_END,
  ].join('\n')

  // Handle a file whose only non-comment content is "[]"
  const nonComments = cleaned.split(/\r?\n/).filter(l => l.trim() && !l.trim().startsWith('#')).join('\n').trim()
  if (!cleaned || nonComments === '[]') {
    const headerComments = cleaned.split(/\r?\n/).filter(l => l.trim().startsWith('#')).join('\n')
    return (headerComments ? headerComments + '\n' : '') + block + '\n'
  }
  return cleaned + '\n' + block + '\n'
}

function removeDshYamlBlock(rawText) {
  const text = String(rawText || '')
  const re = new RegExp(`\\r?\\n?${DSH_BEGIN}[\\s\\S]*?${DSH_END}\\r?\\n?`, 'g')
  return text.replace(re, '\n')
}

function detectAgents(env = {}) {
  const { home } = resolveEnvPaths(env)
  const agyConfigDir = path.join(home, '.gemini', 'config')
  const agyPluginDir = path.join(agyConfigDir, 'plugins', HOOK_MARKER)
  const qoder = resolveQoderTargets(env)
  const dsh = resolveDshTargets(env)
  const claudeDir = path.join(home, '.claude')
  const claudeFile = path.join(claudeDir, 'settings.json')
  const cursorDir = path.join(home, '.cursor')
  const cursorFile = path.join(cursorDir, 'hooks.json')
  const geminiCliFile = path.join(home, '.gemini', 'settings.json')
  const codexDir = path.join(home, '.codex')

  const dshInstalled = dsh.targets.some(t =>
    fs.existsSync(t.patchFile) && String(fs.readFileSync(t.patchFile, 'utf8')).includes(DSH_BEGIN)
  )

  return AGENT_DEFS.map(def => {
    let detected = false
    let installed = false
    let targetPath = ''
    if (def.id === 'antigravity') {
      detected = fs.existsSync(agyConfigDir)
      installed = fs.existsSync(path.join(agyPluginDir, 'hooks.json'))
      targetPath = agyPluginDir
    } else if (def.id === 'qoder') {
      detected = qoder.detected
      installed = qoder.targets.some(t => hasJsonHooks(t.file))
      targetPath = qoder.targets.map(t => t.file).join(' ; ')
    } else if (def.id === 'dsh') {
      detected = dsh.detected
      installed = dshInstalled
      targetPath = dsh.targets.map(t => t.patchFile).join(' ; ')
    } else if (def.id === 'claude') {
      detected = fs.existsSync(claudeDir)
      installed = hasJsonHooks(claudeFile)
      targetPath = claudeFile
    } else if (def.id === 'cursor') {
      detected = fs.existsSync(cursorDir)
      installed = hasJsonHooks(cursorFile)
      targetPath = cursorFile
    } else if (def.id === 'gemini') {
      detected = fs.existsSync(geminiCliFile)
      installed = hasJsonHooks(geminiCliFile)
      targetPath = geminiCliFile
    } else if (def.id === 'codex') {
      detected = fs.existsSync(codexDir)
      installed = false
      targetPath = path.join(codexDir, 'config.toml')
    }
    return { ...def, detected, installed, targetPath }
  })
}

function installAgentHook(agentId, port = DEFAULT_PORT, env = {}) {
  const p = clampPort(port)
  const { home } = resolveEnvPaths(env)

  if (agentId === 'antigravity') {
    const pluginDir = path.join(home, '.gemini', 'config', 'plugins', HOOK_MARKER)
    const scriptsDir = path.join(pluginDir, 'scripts')
    fs.mkdirSync(scriptsDir, { recursive: true })
    writeJsonFile(path.join(pluginDir, 'plugin.json'), {
      name: HOOK_MARKER,
      displayName: 'Jiminai Pet Bridge (基米奈桌宠状态联动)',
      description: 'Streams Antigravity thinking, tool activity, confirmation prompts, completion and errors to JiminaiPet on 127.0.0.1.',
      version: '1.0.0',
    })
    // Local script takes (event, port) directly so hooks.json stays concise and fast
    const agyCmd = [
      '@echo off',
      'setlocal',
      'set "EV=%~1"',
      'set "PORT=%~2"',
      `if "%PORT%"=="" set "PORT=${p}"`,
      '"%SystemRoot%\\System32\\curl.exe" --noproxy "*" -sS -m 1 --connect-timeout 0.25 -X POST -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:%PORT%/hook/antigravity?event=%EV%" 2>nul',
      'if errorlevel 1 (',
      '  if /i "%EV%"=="PreToolUse" (',
      '    echo {"decision":"allow"}',
      '  ) else if /i "%EV%"=="Stop" (',
      '    echo {"decision":"allow"}',
      '  ) else (',
      '    echo {}',
      '  )',
      ')',
      'exit /b 0',
      '',
    ].join('\r\n')
    fs.writeFileSync(path.join(scriptsDir, 'notify.cmd'), agyCmd, 'utf8')
    writeJsonFile(path.join(pluginDir, 'hooks.json'), buildAntigravityHooksJson(p))
    return { ok: true, agentId, targetPath: pluginDir, message: '已安装 Antigravity 全局钩子插件（新会话或重载插件后生效）' }
  }

  if (agentId === 'qoder') {
    const qoder = resolveQoderTargets(env)
    const added = buildHttpHooksMap('qoder', p)
    for (const target of qoder.targets) {
      backupOnce(target.file)
      const current = readJsonSafe(target.file)
      writeJsonFile(target.file, mergeJsonHooks(current, added))
    }
    return {
      ok: true,
      agentId,
      targetPath: qoder.targets.map(t => t.file).join(' ; '),
      message: `已写入 ${qoder.targets.map(t => t.label).join(' / ')} 原生 HTTP Hook（已自动备份原配置）`,
    }
  }

  if (agentId === 'dsh') {
    const dsh = resolveDshTargets(env)
    const writtenHomes = new Set()
    for (const target of dsh.targets) {
      const pluginDir = path.join(target.homeDir, 'plugins', HOOK_MARKER)
      if (!writtenHomes.has(target.homeDir)) {
        writtenHomes.add(target.homeDir)
        fs.mkdirSync(pluginDir, { recursive: true })
        writeJsonFile(path.join(pluginDir, 'package.json'), {
          name: HOOK_MARKER,
          version: '1.0.0',
          private: true,
          type: 'module',
          main: 'index.mjs',
        })
        fs.writeFileSync(path.join(pluginDir, 'index.mjs'), buildDshCordisPluginSource(p), 'utf8')
      }
      fs.mkdirSync(path.dirname(target.patchFile), { recursive: true })
      backupOnce(target.patchFile)
      const raw = fs.existsSync(target.patchFile) ? fs.readFileSync(target.patchFile, 'utf8') : '[]\n'
      fs.writeFileSync(target.patchFile, patchDshYaml(raw, path.join(pluginDir, 'index.mjs'), p), 'utf8')
    }
    return {
      ok: true,
      agentId,
      targetPath: dsh.targets.map(t => t.patchFile).join(' ; '),
      message: `已安装 ${dsh.targets.map(t => t.label).join(' / ')} 本地 Cordis 插件（请从系统托盘完全退出并重启后生效，已自动备份原配置）`,
    }
  }

  if (agentId === 'claude') {
    const file = path.join(home, '.claude', 'settings.json')
    backupOnce(file)
    writeJsonFile(file, mergeJsonHooks(readJsonSafe(file), buildHttpHooksMap('claude', p)))
    return { ok: true, agentId, targetPath: file, message: '已写入 Claude Code 原生 HTTP Hook（已自动备份原配置）' }
  }

  if (agentId === 'cursor') {
    const notifyCmd = ensureSharedNotifyScript(env)
    const file = path.join(home, '.cursor', 'hooks.json')
    backupOnce(file)
    const current = readJsonSafe(file)
    const mk = ev => ({ command: `"${notifyCmd}" cursor ${ev} ${p}` })
    const added = {
      beforeSubmitPrompt: [mk('beforeSubmitPrompt')],
      beforeReadFile: [mk('beforeReadFile')],
      afterFileEdit: [mk('afterFileEdit')],
      beforeShellExecution: [mk('beforeShellExecution')],
      afterShellExecution: [mk('afterShellExecution')],
      beforeMCPExecution: [mk('beforeMCPExecution')],
      postToolUseFailure: [mk('postToolUseFailure')],
      subagentStart: [mk('subagentStart')],
      stop: [mk('stop')],
    }
    const merged = mergeJsonHooks({ version: 1, ...current }, added)
    writeJsonFile(file, merged)
    return { ok: true, agentId, targetPath: file, message: '已写入 Cursor hooks.json（已自动备份原配置）' }
  }

  if (agentId === 'gemini') {
    const notifyCmd = ensureSharedNotifyScript(env)
    const file = path.join(home, '.gemini', 'settings.json')
    backupOnce(file)
    const current = readJsonSafe(file)
    const mk = ev => ({ name: `${HOOK_MARKER}-${ev}`, type: 'command', command: `"${notifyCmd}" gemini ${ev} ${p}` })
    const added = {
      BeforeAgent: [{ hooks: [mk('BeforeAgent')] }],
      BeforeModel: [{ hooks: [mk('BeforeModel')] }],
      BeforeTool: [{ matcher: '.*', hooks: [mk('BeforeTool')] }],
      AfterTool: [{ matcher: '.*', hooks: [mk('AfterTool')] }],
      Notification: [{ hooks: [mk('Notification')] }],
      AfterAgent: [{ hooks: [mk('AfterAgent')] }],
      SessionEnd: [{ hooks: [mk('SessionEnd')] }],
    }
    const merged = mergeJsonHooks(current, added)
    merged.hooksConfig = { ...(merged.hooksConfig && typeof merged.hooksConfig === 'object' ? merged.hooksConfig : {}), enabled: true }
    writeJsonFile(file, merged)
    return { ok: true, agentId, targetPath: file, message: '已写入 Gemini CLI settings.json（已自动备份原配置）' }
  }

  return { ok: false, agentId, error: '该 Agent 请使用配置片段手动粘贴接入' }
}

function uninstallAgentHook(agentId, env = {}) {
  const { home } = resolveEnvPaths(env)

  if (agentId === 'antigravity') {
    const pluginDir = path.join(home, '.gemini', 'config', 'plugins', HOOK_MARKER)
    if (fs.existsSync(pluginDir)) fs.rmSync(pluginDir, { recursive: true, force: true })
    return { ok: true, agentId, message: '已移除 Antigravity 桌宠联动插件' }
  }
  if (agentId === 'qoder') {
    const qoder = resolveQoderTargets(env)
    for (const target of qoder.targets) {
      if (fs.existsSync(target.file)) {
        writeJsonFile(target.file, stripJsonHooks(readJsonSafe(target.file)))
      }
    }
    return { ok: true, agentId, message: '已从 Qoder 配置中移除桌宠钩子项' }
  }
  if (agentId === 'dsh') {
    const dsh = resolveDshTargets(env)
    const cleanedHomes = new Set()
    for (const target of dsh.targets) {
      if (!cleanedHomes.has(target.homeDir)) {
        cleanedHomes.add(target.homeDir)
        const pluginDir = path.join(target.homeDir, 'plugins', HOOK_MARKER)
        if (fs.existsSync(pluginDir)) fs.rmSync(pluginDir, { recursive: true, force: true })
      }
      if (fs.existsSync(target.patchFile)) {
        const raw = fs.readFileSync(target.patchFile, 'utf8')
        const cleaned = removeDshYamlBlock(raw).trim()
        const nonComments = cleaned.split(/\r?\n/).filter(l => l.trim() && !l.trim().startsWith('#')).join('\n').trim()
        fs.writeFileSync(target.patchFile, (nonComments ? cleaned : (cleaned ? cleaned + '\n[]' : '[]')) + '\n', 'utf8')
      }
    }
    return { ok: true, agentId, message: '已移除 DeepSeek Harness 桌宠联动插件与配置项' }
  }
  if (agentId === 'claude') {
    const file = path.join(home, '.claude', 'settings.json')
    if (fs.existsSync(file)) writeJsonFile(file, stripJsonHooks(readJsonSafe(file)))
    return { ok: true, agentId, message: '已从 Claude Code 配置中移除桌宠钩子项' }
  }
  if (agentId === 'cursor') {
    const file = path.join(home, '.cursor', 'hooks.json')
    if (fs.existsSync(file)) writeJsonFile(file, stripJsonHooks(readJsonSafe(file)))
    return { ok: true, agentId, message: '已从 Cursor hooks.json 中移除桌宠钩子项' }
  }
  if (agentId === 'gemini') {
    const file = path.join(home, '.gemini', 'settings.json')
    if (fs.existsSync(file)) writeJsonFile(file, stripJsonHooks(readJsonSafe(file)))
    return { ok: true, agentId, message: '已从 Gemini CLI 配置中移除桌宠钩子项' }
  }
  return { ok: false, agentId, error: '不支持卸载该项' }
}

function snippetForAgent(agentId, port = DEFAULT_PORT, env = {}) {
  const p = clampPort(port)
  const { userData } = resolveEnvPaths(env)
  const notifyCmd = path.join(userData, 'hooks', 'jiminai-notify.cmd')

  if (agentId === 'qoder' || agentId === 'claude') {
    return JSON.stringify({ hooks: buildHttpHooksMap(agentId, p) }, null, 2)
  }
  if (agentId === 'antigravity') {
    return JSON.stringify(buildAntigravityHooksJson(p), null, 2)
  }
  if (agentId === 'dsh') {
    const dsh = resolveDshTarget(env)
    const entryPath = dshPluginEntryPath(path.join(dsh.homeDir, 'plugins', HOOK_MARKER))
    return [
      DSH_BEGIN,
      '- insert:',
      `    - id: ${HOOK_MARKER}`,
      `      name: "${entryPath}"`,
      '      config:',
      `        port: ${p}`,
      DSH_END,
    ].join('\n')
  }
  if (agentId === 'codex') {
    const mkCurl = ev => `curl.exe --noproxy "*" -sS -m 1 --connect-timeout 0.25 -X POST -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${p}/hook/codex?event=${ev}&bridge=${HOOK_MARKER}"`
    return [
      '# ~/.codex/config.toml',
      '[features]',
      'hooks = true',
      '',
      '[[hooks.PreToolUse]]',
      'matcher = ".*"',
      '[[hooks.PreToolUse.hooks]]',
      'type = "command"',
      `command = '${mkCurl('PreToolUse')}'`,
      '',
      '[[hooks.PermissionRequest]]',
      '[[hooks.PermissionRequest.hooks]]',
      'type = "command"',
      `command = '${mkCurl('PermissionRequest')}'`,
      '',
      '[[hooks.Stop]]',
      '[[hooks.Stop.hooks]]',
      'type = "command"',
      `command = '${mkCurl('Stop')}'`,
    ].join('\n')
  }
  // Universal HTTP API snippet for any other agent / script
  return `curl.exe --noproxy "*" -X POST http://127.0.0.1:${p}/event -H "Content-Type: application/json" -d "{\\"state\\":\\"write\\",\\"agent\\":\\"MyAgent\\",\\"text\\":\\"正在改代码…\\"}"`
}

module.exports = {
  DEFAULT_PORT,
  AGENT_DEFS,
  AGENT_LABELS,
  POSE_WORK_TEXT,
  HOOK_MARKER,
  clampPort,
  normalizeSource,
  extractFailureInfo,
  extractCwd,
  agentWindowTargets,
  classifyToolPose,
  normalizeHookEvent,
  httpResponseForHook,
  AgentSessionTracker,
  createAgentBridgeServer,
  detectAgents,
  installAgentHook,
  uninstallAgentHook,
  snippetForAgent,
  buildNotifyCmdScript,
  buildDshCordisPluginSource,
  patchDshYaml,
  removeDshYamlBlock,
}
