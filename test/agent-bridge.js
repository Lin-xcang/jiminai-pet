'use strict'
// Unit + integration tests for the pure-local Agent lifecycle bridge (lib/agent-bridge.js):
// - Tool classification (read / write / search / run / delegate / attention / think)
// - Hook payload normalization for Antigravity, Qoder, DeepSeek Harness (dsh), Claude Code, Cursor, Gemini CLI, Codex, custom POST /event
// - Multi-session tracker priority, done/failed hold settling, stale timeout cleanup
// - Live loopback HTTP server (127.0.0.1) + strict Antigravity protojson response contract
// - Safe non-destructive hook install / uninstall round-trip in isolated temp directories (preserving backups & user settings)
// - Real Windows notify.cmd + curl.exe fail-open & live delivery test

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { spawn } = require('node:child_process')

function runCmdAsync(args, inputText) {
  return new Promise(resolve => {
    const child = spawn('cmd.exe', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const out = []
    child.stdout.on('data', c => out.push(c))
    child.on('close', status => resolve({ status, stdout: Buffer.concat(out).toString('utf8') }))
    child.on('error', () => resolve({ status: -1, stdout: '' }))
    child.stdin.end(inputText || '')
  })
}

const {
  classifyToolPose,
  extractFailureInfo,
  agentWindowTargets,
  normalizeHookEvent,
  httpResponseForHook,
  AgentSessionTracker,
  createAgentBridgeServer,
  detectAgents,
  installAgentHook,
  uninstallAgentHook,
  snippetForAgent,
} = require('../lib/agent-bridge')

const problems = []
const ok = (cond, msg) => { if (!cond) problems.push(msg) }

function postJson(port, reqPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(bodyObj), 'utf8')
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: reqPath,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
    }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        try { resolve({ status: res.statusCode, json: JSON.parse(raw), raw }) }
        catch { resolve({ status: res.statusCode, json: null, raw }) }
      })
    })
    req.on('error', reject)
    req.end(data)
  })
}

function getJson(port, reqPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: reqPath }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        try { resolve({ status: res.statusCode, json: JSON.parse(raw) }) }
        catch { resolve({ status: res.statusCode, json: null }) }
      })
    }).on('error', reject)
  })
}

async function run() {
  // 1. Tool pose classification (read / write / search / run / delegate / attention / think)
  ok(classifyToolPose('read_file').pose === 'read', 'classify: read_file -> read')
  ok(classifyToolPose('Read').pose === 'read', 'classify: Read -> read')
  ok(classifyToolPose('view_file_outline').pose === 'read', 'classify: view_file_outline -> read')
  ok(classifyToolPose('edit_file').pose === 'write', 'classify: edit_file -> write')
  ok(classifyToolPose('MultiEdit').pose === 'write', 'classify: MultiEdit -> write')
  ok(classifyToolPose('apply_patch').pose === 'write', 'classify: apply_patch -> write')
  ok(classifyToolPose('search_web').pose === 'search', 'classify: search_web -> search')
  ok(classifyToolPose('Grep').pose === 'search', 'classify: Grep -> search')
  ok(classifyToolPose('find_by_name').pose === 'search', 'classify: find_by_name -> search')
  ok(classifyToolPose('run_command').pose === 'run', 'classify: run_command -> run')
  ok(classifyToolPose('Bash').pose === 'run', 'classify: Bash -> run')
  ok(classifyToolPose('invoke_subagent').pose === 'delegate', 'classify: invoke_subagent -> delegate')
  ok(classifyToolPose('ask_question').phase === 'attention', 'classify: ask_question -> attention')
  ok(classifyToolPose('notify_user', { BlockedOnUser: true }).phase === 'attention', 'classify: notify_user BlockedOnUser -> attention')
  ok(classifyToolPose('run_command', { BypassSandbox: true }).phase === 'working' && classifyToolPose('run_command', { BypassSandbox: true }).pose === 'run', 'classify: BypassSandbox run_command must stay run (avoid false attention on Always Allow)')
  ok(classifyToolPose('write_file', { ArtifactMetadata: { RequestFeedback: true } }).phase === 'working' && classifyToolPose('write_file', { ArtifactMetadata: { RequestFeedback: true } }).pose === 'write', 'classify: write_file RequestFeedback must stay write')
  ok(classifyToolPose('mystery_custom_tool').pose === 'think', 'classify: unknown -> think')

  // 2. Payload normalization across all supported Agents
  const agyThink = normalizeHookEvent('antigravity', { hookEventName: 'PreInvocation', conversationId: 'c1' })
  ok(agyThink && agyThink.phase === 'working' && agyThink.pose === 'think', 'agy PreInvocation')
  const agyWrite = normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'c1', toolCall: { name: 'edit_file', args: {} } })
  ok(agyWrite && agyWrite.phase === 'working' && agyWrite.pose === 'write', 'agy PreToolUse edit_file -> write')
  const agyRunBypass = normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'c1', toolCall: { name: 'run_command', args: { BypassSandbox: true } } })
  ok(agyRunBypass && agyRunBypass.phase === 'working' && agyRunBypass.pose === 'run', 'agy PreToolUse BypassSandbox -> run (no false attention)')
  const agyAsk = normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'c1', toolCall: { name: 'ask_question', args: {} } })
  ok(agyAsk && agyAsk.phase === 'attention' && agyAsk.pose === 'attention', 'agy PreToolUse ask_question -> attention')
  const agyToolErr = normalizeHookEvent('antigravity', { hookEventName: 'PostToolUse', conversationId: 'c1', toolCall: { name: 'run_command' }, error: 'exit 1' })
  ok(agyToolErr && agyToolErr.phase === 'failed' && agyToolErr.terminal === false, 'agy PostToolUse error -> non-terminal failed')
  const agyDone = normalizeHookEvent('antigravity', { hookEventName: 'Stop', conversationId: 'c1', terminationReason: 'NO_TOOL_CALL', fullyIdle: true })
  ok(agyDone && agyDone.phase === 'done' && agyDone.terminal === true, 'agy Stop fullyIdle=true -> done')
  const agyBgWait = normalizeHookEvent('antigravity', { hookEventName: 'Stop', conversationId: 'c1', terminationReason: 'NO_TOOL_CALL', fullyIdle: false })
  ok(agyBgWait && agyBgWait.phase === 'working' && agyBgWait.pose === 'run', 'agy Stop fullyIdle=false must NOT trigger done while background task runs')
  const agyStopErr = normalizeHookEvent('antigravity', { hookEventName: 'Stop', conversationId: 'c1', terminationReason: 'ERROR', error: 'boom' })
  ok(agyStopErr && agyStopErr.phase === 'failed' && agyStopErr.terminal === true, 'agy Stop ERROR -> failed')
  const agyCancel = normalizeHookEvent('antigravity', { hookEventName: 'Stop', conversationId: 'c1', terminationReason: 'USER_CANCELED' })
  ok(agyCancel && agyCancel.phase === 'idle', 'agy Stop USER_CANCELED -> idle')

  const qoderRead = normalizeHookEvent('qoder', { hook_event_name: 'PreToolUse', session_id: 'q1', tool_name: 'Read' })
  ok(qoderRead && qoderRead.pose === 'read' && qoderRead.label === 'Qoder', 'qoder PreToolUse Read')
  const qoderPerm = normalizeHookEvent('qoder', { hook_event_name: 'PermissionRequest', session_id: 'q1', tool_name: 'Bash' })
  ok(qoderPerm && qoderPerm.phase === 'attention', 'qoder PermissionRequest -> attention')
  const qoderFail = normalizeHookEvent('qoder', { hook_event_name: 'PostToolUseFailure', session_id: 'q1', tool_name: 'Bash', error: 'bad' })
  ok(qoderFail && qoderFail.phase === 'failed', 'qoder PostToolUseFailure -> failed')
  const qoderStop = normalizeHookEvent('qoder', { hook_event_name: 'Stop', session_id: 'q1' })
  ok(qoderStop && qoderStop.phase === 'done', 'qoder Stop -> done')
  ok(normalizeHookEvent('qoder', { hook_event_name: 'TaskCompleted', session_id: 'q1' }) === null, 'qoder TaskCompleted sub-task must NOT trigger overall done')
  ok(normalizeHookEvent('qoder', { hook_event_name: 'SubagentStop', session_id: 'q1' }) === null, 'qoder SubagentStop must NOT trigger overall done')
  ok(normalizeHookEvent('dsh', { event: 'turn/end', sessionId: 'sub1', parentSessionId: 'main1', reason: 'completed' }) === null, 'dsh subagent turn/end must NOT trigger overall done')

  const dshStart = normalizeHookEvent('dsh', { event: 'turn/start', sessionId: 'd1' })
  ok(dshStart && dshStart.pose === 'think' && dshStart.label === 'DeepSeek Harness', 'dsh turn/start -> think')
  const dshSearch = normalizeHookEvent('dsh', { event: 'tool/call', sessionId: 'd1', toolName: 'grep_search' })
  ok(dshSearch && dshSearch.pose === 'search', 'dsh tool/call grep_search -> search')
  const dshApprove = normalizeHookEvent('dsh', { event: 'approval/asked', sessionId: 'd1', toolName: 'bash' })
  ok(dshApprove && dshApprove.phase === 'attention', 'dsh approval/asked -> attention')
  const dshDecided = normalizeHookEvent('dsh', { event: 'approval/decided', sessionId: 'd1', decision: 'allowed-once' })
  ok(dshDecided && dshDecided.phase === 'working', 'dsh approval/decided allowed -> working')
  const dshEnd = normalizeHookEvent('dsh', { event: 'turn/end', sessionId: 'd1', reason: 'completed' })
  ok(dshEnd && dshEnd.phase === 'done', 'dsh turn/end completed -> done')
  const dshEndErr = normalizeHookEvent('dsh', { event: 'turn/end', sessionId: 'd1', reason: 'error' })
  ok(dshEndErr && dshEndErr.phase === 'failed', 'dsh turn/end error -> failed')

  const curEdit = normalizeHookEvent('cursor', { hook_event_name: 'afterFileEdit', conversation_id: 'u1' })
  ok(curEdit && curEdit.pose === 'write', 'cursor afterFileEdit -> write')
  const gemNotif = normalizeHookEvent('gemini', { hook_event_name: 'Notification', session_id: 'g1', message: 'need confirm' })
  ok(gemNotif && gemNotif.phase === 'attention', 'gemini Notification -> attention')
  const directRun = normalizeHookEvent('custom', { state: 'run', agent: 'MyBot', text: '跑单测中' })
  ok(directRun && directRun.pose === 'run' && directRun.line === '跑单测中', 'direct POST /event run')

  // Strict Antigravity protojson responses
  ok(httpResponseForHook('antigravity', 'PreToolUse').decision === 'allow', 'agy PreToolUse response decision=allow')
  ok(httpResponseForHook('antigravity', 'Stop').decision === 'allow', 'agy Stop response decision=allow')
  ok(Object.keys(httpResponseForHook('antigravity', 'PreInvocation')).length === 0, 'agy PreInvocation response {}')

  // 3. Multi-session tracker priority, settling, and stale cleanup
  let fakeClock = 100000
  const emitted = []
  const tracker = new AgentSessionTracker({
    now: () => fakeClock,
    onEmit: ev => emitted.push(ev),
    workingStaleMs: 5000,
    attentionStaleMs: 20000,
    doneDebounceMs: 0,
    doneHoldMs: 40,
    failedHoldMs: 50,
  })
  tracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'a1', toolCall: { name: 'edit_file' } }))
  ok(emitted[emitted.length - 1].pose === 'write', 'tracker: antigravity write emitted')
  // Concurrent Qoder needs approval -> attention MUST win over antigravity working!
  tracker.ingest(normalizeHookEvent('qoder', { hook_event_name: 'PermissionRequest', session_id: 'q1', tool_name: 'Bash' }))
  ok(emitted[emitted.length - 1].phase === 'attention' && emitted[emitted.length - 1].source === 'qoder', 'tracker: attention beats working')
  // Antigravity updates to read while Qoder still waits for approval -> attention STILL wins!
  fakeClock += 500
  tracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'a1', toolCall: { name: 'read_file' } }))
  ok(emitted[emitted.length - 1].phase === 'attention', 'tracker: attention must keep priority until cleared')
  // Qoder finishes -> emits done, then settles back to antigravity's read!
  tracker.ingest(normalizeHookEvent('qoder', { hook_event_name: 'Stop', session_id: 'q1' }))
  ok(emitted[emitted.length - 1].phase === 'done', 'tracker: qoder Stop emitted done')
  await new Promise(r => setTimeout(r, 80))
  ok(emitted[emitted.length - 1].phase === 'working' && emitted[emitted.length - 1].pose === 'read', 'tracker: settled back to remaining active antigravity read')
  // Stale working session expires cleanly to idle
  fakeClock += 10000
  tracker.sweepStale()
  ok(emitted[emitted.length - 1].phase === 'idle', 'tracker: stale working session expired to idle')
  tracker.dispose()

  // 3b. Debounced done: if a continuation starts immediately after Stop, intermediate done is cancelled!
  const debEvents = []
  const debTracker = new AgentSessionTracker({
    onEmit: ev => debEvents.push(ev),
    doneDebounceMs: 80,
    doneHoldMs: 40,
  })
  debTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'Stop', conversationId: 'd1', terminationReason: 'NO_TOOL_CALL', fullyIdle: true }))
  // 20ms later, continuation begins -> cancels pending done!
  await new Promise(r => setTimeout(r, 20))
  debTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreInvocation', conversationId: 'd1' }))
  await new Promise(r => setTimeout(r, 90))
  ok(!debEvents.some(e => e.phase === 'done'), 'tracker: intermediate debounced done was not cancelled by continuation')
  // Final Stop with no follow-up fires done cleanly after debounce
  debTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'Stop', conversationId: 'd1', terminationReason: 'NO_TOOL_CALL', fullyIdle: true }))
  await new Promise(r => setTimeout(r, 110))
  ok(debEvents.some(e => e.phase === 'done'), 'tracker: final debounced done did not fire')
  debTracker.dispose()

  // 3c. Anti-flicker minimum tool-pose dwell: fast PostToolUse back to think holds tool pose cleanly
  const dwellEvents = []
  const dwellTracker = new AgentSessionTracker({
    onEmit: ev => dwellEvents.push(ev),
    toolPoseMinHoldMs: 90,
    doneDebounceMs: 0,
  })
  dwellTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'w1', toolCall: { name: 'read_file' } }))
  // 15ms later PostToolUse finishes -> must NOT immediately snap back to think!
  await new Promise(r => setTimeout(r, 15))
  dwellTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PostToolUse', conversationId: 'w1', toolCall: { name: 'read_file' } }))
  ok(dwellEvents[dwellEvents.length - 1].pose === 'read', 'dwell: fast PostToolUse snapped back to think too early')
  // After minimum hold expires (~90ms total), smoothly reverts to think
  await new Promise(r => setTimeout(r, 110))
  ok(dwellEvents[dwellEvents.length - 1].pose === 'think', 'dwell: did not revert to think after minimum hold')
  // Attention -> PostToolUse must clear IMMEDIATELY without waiting for dwell
  dwellTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'w1', toolCall: { name: 'ask_question' } }))
  dwellTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PostToolUse', conversationId: 'w1', toolCall: { name: 'ask_question' } }))
  ok(dwellEvents[dwellEvents.length - 1].phase === 'working' && dwellEvents[dwellEvents.length - 1].pose === 'think', 'dwell: attention must clear immediately on PostToolUse')
  dwellTracker.dispose()

  // 3d. Concurrent same-agent (2 Antigravity conversations) AND cross-agent (Qoder + Antigravity) isolation
  {
    let clock = 50000
    const multiEvents = []
    const multi = new AgentSessionTracker({
      now: () => clock,
      onEmit: ev => multiEvents.push(ev),
      toolPoseMinHoldMs: 1000,
      doneDebounceMs: 50,
      doneHoldMs: 80,
      failedHoldMs: 80,
    })
    // Same agent, 2 conversations: convA writes, 200ms later convB searches -> anti-ping-pong keeps convA's write
    multi.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'convA', toolCall: { name: 'edit_file' } }))
    clock += 200
    multi.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'convB', toolCall: { name: 'search_web' } }))
    ok(multiEvents.length === 1 && multiEvents[0].pose === 'write', 'multi-same: rapid ping-pong was not damped: ' + JSON.stringify(multiEvents))

    // Cross-agent Qoder finishes (done, 50ms debounce); 15ms later Antigravity convB reads a file ->
    // MUST NOT cancel Qoder's pending done!
    clock += 1200
    multi.ingest(normalizeHookEvent('qoder', { hook_event_name: 'PreToolUse', session_id: 'q1', tool_name: 'Bash' }))
    multi.ingest(normalizeHookEvent('qoder', { hook_event_name: 'Stop', session_id: 'q1' }))
    await new Promise(r => setTimeout(r, 15))
    clock += 15
    multi.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'convB', toolCall: { name: 'read_file' } }))
    await new Promise(r => setTimeout(r, 55))
    const qoderDoneEv = multiEvents.find(e => e.source === 'qoder' && e.phase === 'done')
    ok(Boolean(qoderDoneEv) && qoderDoneEv.line.includes('另有 2 个任务进行中'),
      'multi-cross: other agent working cancelled qoder done or missed remaining count: ' + JSON.stringify(qoderDoneEv))

    // While Qoder's done banner (80ms) is holding, Antigravity convA writes -> MUST NOT cut Qoder's done banner short!
    const countRightAfterDone = multiEvents.length
    clock += 10
    multi.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 'convA', toolCall: { name: 'write_file' } }))
    ok(multiEvents.length === countRightAfterDone, 'multi-cross: routine working from convA cut qoder done banner short')
    // Once Qoder's 80ms banner finishes settling, smoothly transitions to active Antigravity convA write!
    await new Promise(r => setTimeout(r, 100))
    ok(multiEvents[multiEvents.length - 1].source === 'antigravity' && multiEvents[multiEvents.length - 1].pose === 'write',
      'multi-cross: did not settle back to remaining active antigravity session: ' + JSON.stringify(multiEvents[multiEvents.length - 1]))
    multi.dispose()
  }

  // 3e. Scheduled timer/cron silent wait: Stop(fullyIdle:false) after `schedule` returns to idle
  //     with a gentle duration bubble when no other work runs, stays silent if another task is running,
  //     whereas Stop(fullyIdle:false) after `run_command` stays working (`run`).
  {
    const schedEvents = []
    const schedTracker = new AgentSessionTracker({ onEmit: ev => schedEvents.push(ev), toolPoseMinHoldMs: 0, doneDebounceMs: 0 })
    schedTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 's1', toolCall: { name: 'schedule', args: { DurationSeconds: 300 } } }))
    schedTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PostToolUse', conversationId: 's1', toolCall: { name: 'schedule' } }))
    schedTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'Stop', conversationId: 's1', terminationReason: 'NO_TOOL_CALL', fullyIdle: false }))
    const lastIdle = schedEvents[schedEvents.length - 1]
    ok(lastIdle.phase === 'idle' && lastIdle.line.includes('5 分钟后继续'), 'schedule-wait: silent timer wait should return to idle with 5min bubble: ' + JSON.stringify(lastIdle))

    // When another task IS running, schedule-wait must NOT emit idle/bubble — keeps showing the other task!
    schedTracker.ingest(normalizeHookEvent('qoder', { hook_event_name: 'PreToolUse', session_id: 'busyQ', tool_name: 'Edit' }))
    schedTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 's3', toolCall: { name: 'schedule', args: { DurationSeconds: 600 } } }))
    schedTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'Stop', conversationId: 's3', terminationReason: 'NO_TOOL_CALL', fullyIdle: false }))
    ok(schedEvents[schedEvents.length - 1].source === 'qoder' && schedEvents[schedEvents.length - 1].pose === 'write',
      'schedule-wait: must keep showing other busy task instead of idle bubble: ' + JSON.stringify(schedEvents[schedEvents.length - 1]))
    schedTracker.ingest(normalizeHookEvent('qoder', { hook_event_name: 'SessionEnd', session_id: 'busyQ' }))

    schedTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'PreToolUse', conversationId: 's2', toolCall: { name: 'run_command' } }))
    schedTracker.ingest(normalizeHookEvent('antigravity', { hookEventName: 'Stop', conversationId: 's2', terminationReason: 'NO_TOOL_CALL', fullyIdle: false }))
    ok(schedEvents[schedEvents.length - 1].phase === 'working' && schedEvents[schedEvents.length - 1].pose === 'run',
      'bg-command-wait: background run_command wait should stay run: ' + JSON.stringify(schedEvents[schedEvents.length - 1]))
    schedTracker.dispose()
  }

  // 4. Live loopback HTTP server
  const serverEvents = []
  const testPort = 39000 + Math.floor(Math.random() * 10000)
  const liveBridge = createAgentBridgeServer({
    port: testPort,
    tracker: new AgentSessionTracker({ onEmit: ev => serverEvents.push(ev), doneDebounceMs: 0, doneHoldMs: 20, toolPoseMinHoldMs: 0 }),
  })
  const started = await liveBridge.start()
  ok(started.ok && started.port === testPort, 'http: server failed to start on 127.0.0.1:' + testPort + ' ' + started.error)

  const health = await getJson(testPort, '/health')
  ok(health.status === 200 && health.json && health.json.ok === true, 'http: /health failed')

  const r1 = await postJson(testPort, '/hook/antigravity?event=PreToolUse', {
    hookEventName: 'PreToolUse',
    conversationId: 'live1',
    toolCall: { name: 'search_web', args: { query: 'test' } },
  })
  ok(r1.status === 200 && r1.json && r1.json.decision === 'allow', 'http: agy PreToolUse must return {decision:"allow"}: ' + r1.raw)
  ok(serverEvents.some(e => e.source === 'antigravity' && e.pose === 'search'), 'http: agy search event not emitted')

  const r2 = await postJson(testPort, '/hook/qoder?event=PermissionRequest', {
    hook_event_name: 'PermissionRequest',
    session_id: 'liveq',
    tool_name: 'Bash',
  })
  ok(r2.status === 200 && r2.raw === '{}', 'http: qoder response should be {}')
  ok(serverEvents[serverEvents.length - 1].phase === 'attention', 'http: qoder PermissionRequest not emitted')
  await postJson(testPort, '/hook/qoder?event=Stop', { hook_event_name: 'Stop', session_id: 'liveq' })

  const r3 = await postJson(testPort, '/event', { state: 'done', agent: 'CustomBot', text: '全部跑完啦' })
  ok(r3.status === 200 && serverEvents[serverEvents.length - 1].phase === 'done' && serverEvents[serverEvents.length - 1].line.startsWith('全部跑完啦'), 'http: /event done failed')
  await new Promise(r => setTimeout(r, 40)) // let CustomBot's 20ms done banner settle before notify.cmd test

  // 5. Safe installer / uninstaller round-trip in isolated temp directories (never touches real user home!)
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jiminai-agent-test-'))
  const env = {
    homeDir: path.join(tmpRoot, 'home'),
    appData: path.join(tmpRoot, 'appdata'),
    userData: path.join(tmpRoot, 'userdata'),
  }
  // Pre-seed realistic existing configs to verify zero data loss & backup creation
  fs.mkdirSync(path.join(env.homeDir, '.gemini', 'config'), { recursive: true })
  fs.mkdirSync(path.join(env.homeDir, '.qoder-cn'), { recursive: true })
  fs.writeFileSync(path.join(env.homeDir, '.qoder-cn', 'settings.json'), JSON.stringify({ enabledPlugins: { demo: true }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo user-hook' }] }] } }, null, 2))
  fs.mkdirSync(path.join(env.homeDir, '.dsh', 'profiles', 'default'), { recursive: true })
  fs.writeFileSync(path.join(env.homeDir, '.dsh', 'profiles', 'default', 'cordis.patch.yml'), '- id: cli-keep\n  name: "@demo/cli-keep"\n', 'utf8')
  fs.mkdirSync(path.join(env.appData, 'tokenworks-desktop-harness', 'profiles', 'desktop'), { recursive: true })
  fs.writeFileSync(path.join(env.appData, 'tokenworks-desktop-harness', 'profiles', 'desktop', 'cordis.patch.yml'), '- id: existing-plugin\n  name: "@demo/keep"\n', 'utf8')
  fs.mkdirSync(path.join(env.homeDir, '.claude'), { recursive: true })
  fs.mkdirSync(path.join(env.homeDir, '.cursor'), { recursive: true })
  fs.writeFileSync(path.join(env.homeDir, '.gemini', 'settings.json'), JSON.stringify({ theme: 'dark' }), 'utf8')

  const beforeDetect = detectAgents(env)
  ok(beforeDetect.find(a => a.id === 'antigravity').detected === true && !beforeDetect.find(a => a.id === 'antigravity').installed, 'detect: antigravity pre-install')
  ok(beforeDetect.find(a => a.id === 'qoder').detected === true && !beforeDetect.find(a => a.id === 'qoder').installed, 'detect: qoder-cn pre-install')
  ok(beforeDetect.find(a => a.id === 'dsh').detected === true && !beforeDetect.find(a => a.id === 'dsh').installed, 'detect: dsh pre-install')

  for (const id of ['antigravity', 'qoder', 'dsh', 'claude', 'cursor', 'gemini']) {
    const res = installAgentHook(id, testPort, env)
    ok(res.ok, 'install failed for ' + id + ': ' + JSON.stringify(res))
  }
  const afterInstall = detectAgents(env)
  for (const id of ['antigravity', 'qoder', 'dsh', 'claude', 'cursor', 'gemini']) {
    ok(afterInstall.find(a => a.id === id).installed === true, 'detect: ' + id + ' should report installed=true')
  }

  // Verify Qoder preserved enabledPlugins AND existing user Stop hook AND created backup
  const qoderFile = path.join(env.homeDir, '.qoder-cn', 'settings.json')
  ok(fs.existsSync(qoderFile + '.jiminai-backup'), 'qoder: backup file not created')
  const qoderAfter = JSON.parse(fs.readFileSync(qoderFile, 'utf8'))
  ok(qoderAfter.enabledPlugins && qoderAfter.enabledPlugins.demo === true, 'qoder: enabledPlugins lost')
  ok(qoderAfter.hooks.Stop.some(e => JSON.stringify(e).includes('echo user-hook')), 'qoder: existing user hook lost')
  ok(qoderAfter.hooks.PermissionRequest.some(e => JSON.stringify(e).includes('jiminai-pet-bridge')), 'qoder: PermissionRequest hook missing')

  // Verify DeepSeek Harness preserved existing YAML entries, wrote explicit index.mjs entry paths (no ERR_UNSUPPORTED_DIR_IMPORT), and installed into both CLI & Desktop targets
  const dshCliPatchFile = path.join(env.homeDir, '.dsh', 'profiles', 'default', 'cordis.patch.yml')
  const dshCliYaml = fs.readFileSync(dshCliPatchFile, 'utf8')
  ok(dshCliYaml.includes('@demo/cli-keep') && dshCliYaml.includes('jiminai-pet-bridge/index.mjs"'), 'dsh cli: cordis.patch.yml missing index.mjs entry: ' + dshCliYaml)
  const dshPatchFile = path.join(env.appData, 'tokenworks-desktop-harness', 'profiles', 'desktop', 'cordis.patch.yml')
  const dshYaml = fs.readFileSync(dshPatchFile, 'utf8')
  ok(dshYaml.includes('@demo/keep') && dshYaml.includes('jiminai-pet-bridge/index.mjs"'), 'dsh desktop: cordis.patch.yml missing index.mjs entry: ' + dshYaml)
  const dshPluginJs = path.join(env.appData, 'tokenworks-desktop-harness', 'plugins', 'jiminai-pet-bridge', 'index.mjs')
  ok(fs.existsSync(dshPluginJs) && fs.readFileSync(dshPluginJs, 'utf8').includes("ctx.on('session/event'"), 'dsh: Cordis plugin index.mjs missing')

  // Real Windows notify.cmd + curl.exe live delivery & fail-open test!
  const agyNotifyCmd = path.join(env.homeDir, '.gemini', 'config', 'plugins', 'jiminai-pet-bridge', 'scripts', 'notify.cmd')
  if (process.platform === 'win32') {
    const liveRun = await runCmdAsync(
      ['/c', agyNotifyCmd, 'PreToolUse', String(testPort)],
      JSON.stringify({ hookEventName: 'PreToolUse', conversationId: 'cmd1', toolCall: { name: 'write_file', args: {} } })
    )
    ok(liveRun.status === 0 && liveRun.stdout.trim() === '{"decision":"allow"}', 'notify.cmd live failed: status=' + liveRun.status + ' out=' + JSON.stringify(liveRun.stdout))
    ok(serverEvents.some(e => e.source === 'antigravity' && e.pose === 'write'), 'notify.cmd did not deliver write event to live server')

    // Fail-open when server is stopped (closed port) -> must still exit 0 and emit valid JSON!
    await liveBridge.stop()
    const offlineRun = await runCmdAsync(
      ['/c', agyNotifyCmd, 'PreToolUse', String(testPort)],
      JSON.stringify({ hookEventName: 'PreToolUse', conversationId: 'cmd2', toolCall: { name: 'read_file' } })
    )
    ok(offlineRun.status === 0 && offlineRun.stdout.trim() === '{"decision":"allow"}', 'notify.cmd fail-open PreToolUse failed: ' + JSON.stringify(offlineRun.stdout))
    const offlinePreInv = await runCmdAsync(['/c', agyNotifyCmd, 'PreInvocation', String(testPort)], '{}')
    ok(offlinePreInv.status === 0 && offlinePreInv.stdout.trim() === '{}', 'notify.cmd fail-open PreInvocation failed: ' + JSON.stringify(offlinePreInv.stdout))
  } else {
    await liveBridge.stop()
  }

  // Uninstall round-trip: removes ONLY JiminaiPet hooks and keeps user configs intact
  for (const id of ['antigravity', 'qoder', 'dsh', 'claude', 'cursor', 'gemini']) {
    const res = uninstallAgentHook(id, env)
    ok(res.ok, 'uninstall failed for ' + id)
  }
  const qoderFinal = JSON.parse(fs.readFileSync(qoderFile, 'utf8'))
  ok(qoderFinal.enabledPlugins && qoderFinal.enabledPlugins.demo === true, 'qoder uninstall damaged enabledPlugins')
  ok(qoderFinal.hooks && qoderFinal.hooks.Stop && qoderFinal.hooks.Stop.length === 1, 'qoder uninstall damaged existing user Stop hook')
  ok(!qoderFinal.hooks.PermissionRequest, 'qoder uninstall left PermissionRequest behind')
  const dshCliFinal = fs.readFileSync(dshCliPatchFile, 'utf8')
  ok(dshCliFinal.includes('@demo/cli-keep') && !dshCliFinal.includes('jiminai-pet-bridge'), 'dsh cli uninstall damaged YAML')
  const dshFinal = fs.readFileSync(dshPatchFile, 'utf8')
  ok(dshFinal.includes('@demo/keep') && !dshFinal.includes('jiminai-pet-bridge'), 'dsh uninstall damaged YAML')
  ok(snippetForAgent('dsh', testPort, env).includes('jiminai-pet-bridge/index.mjs"'), 'dsh snippet missing index.mjs')
  ok(snippetForAgent('codex', testPort, env).includes('hooks = true'), 'codex snippet invalid')

  // Timeout / API error / abort-error termination must map to `failed` (NEVER `done`),
  // AND a non-terminal error (e.g. DSH agent/request-error) followed immediately by `turn/end`
  // with zero recovery step must promote to `failed` instead of falsely celebrating `done`.
  ok(extractFailureInfo({ terminationReason: 'DEADLINE_EXCEEDED' }).includes('超时'), 'timeout reason not detected')
  ok(extractFailureInfo({ stop_reason: 'rate_limit_exceeded' }).includes('限流'), 'rate limit reason not detected')
  ok(extractFailureInfo({ status: '504 Gateway Timeout' }).length > 0, '504 status not detected')
  ok(extractFailureInfo({ isError: true }).length > 0, 'isError flag not detected')
  ok(extractFailureInfo({ success: false }).length > 0, 'success:false not detected')
  ok(extractFailureInfo({ reason: 'completed' }) === '', 'clean completed falsely flagged as failure')

  const agyTimeout = normalizeHookEvent('antigravity', { hookEventName: 'Stop', conversationId: 't1', terminationReason: 'TIMEOUT', cwd: 'C:\\projects\\demo-app' })
  ok(agyTimeout && agyTimeout.phase === 'failed' && agyTimeout.line.includes('超时') && agyTimeout.cwd === 'C:\\projects\\demo-app', 'antigravity timeout stop not failed: ' + JSON.stringify(agyTimeout))

  const qoderTimeout = normalizeHookEvent('qoder', { hook_event_name: 'Stop', session_id: 'q1', stop_reason: 'timeout', cwd: 'E:\\demo-proj' })
  ok(qoderTimeout && qoderTimeout.phase === 'failed' && qoderTimeout.cwd === 'E:\\demo-proj', 'qoder timeout stop not failed: ' + JSON.stringify(qoderTimeout))

  const dshErrSeqEvents = []
  const errTracker = new AgentSessionTracker({
    onEmit: e => dshErrSeqEvents.push(e),
    doneDebounceMs: 0,
    doneHoldMs: 500,
    failedHoldMs: 500,
  })
  errTracker.ingest(normalizeHookEvent('dsh', { event: 'turn/start', sessionId: 'dsh-err-1', cwd: 'E:\\my-app' }))
  errTracker.ingest(normalizeHookEvent('dsh', { event: 'agent/request-error', sessionId: 'dsh-err-1', error: 'ustc-llm API error (404)' }))
  // Immediately followed by a plain turn/end without error field -> MUST promote to failed & inherit cwd!
  errTracker.ingest(normalizeHookEvent('dsh', { event: 'turn/end', sessionId: 'dsh-err-1', reason: 'completed' }))
  const lastDshErr = dshErrSeqEvents[dshErrSeqEvents.length - 1]
  ok(lastDshErr && lastDshErr.phase === 'failed' && lastDshErr.line.includes('404') && lastDshErr.cwd === 'E:\\my-app',
    'dsh request-error -> turn/end must stay failed and inherit cwd: ' + JSON.stringify(lastDshErr))

  // If the Agent DOES recover with a successful working step after a transient error, later turn/end MUST succeed as `done`.
  dshErrSeqEvents.length = 0
  errTracker.ingest(normalizeHookEvent('dsh', { event: 'turn/start', sessionId: 'dsh-ok-1' }))
  errTracker.ingest(normalizeHookEvent('dsh', { event: 'tool/result', sessionId: 'dsh-ok-1', toolName: 'bash', isError: true, error: 'exit 1' }))
  errTracker.ingest(normalizeHookEvent('dsh', { event: 'step/start', sessionId: 'dsh-ok-1' }))
  errTracker.ingest(normalizeHookEvent('dsh', { event: 'turn/end', sessionId: 'dsh-ok-1', reason: 'completed' }))
  const lastDshOk = dshErrSeqEvents[dshErrSeqEvents.length - 1]
  ok(lastDshOk && lastDshOk.phase === 'done', 'recovered session should emit done: ' + JSON.stringify(lastDshOk))
  errTracker.dispose()

  const agyTarget = agentWindowTargets('antigravity', 'C:\\projects\\demo-app\\')
  ok(agyTarget.processes.includes('Antigravity') && agyTarget.projectName === 'demo-app', 'agentWindowTargets antigravity mismatch: ' + JSON.stringify(agyTarget))
  const dshTarget = agentWindowTargets('dsh', 'C:\\projects\\workspace')
  ok(dshTarget.processes.includes('TokenWorks') && dshTarget.titleHints.includes('词元工坊') && dshTarget.projectName === 'workspace', 'agentWindowTargets dsh mismatch: ' + JSON.stringify(dshTarget))

  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }

  console.log(JSON.stringify({ ok: problems.length === 0, problems }, null, 2))
  if (problems.length) process.exitCode = 1
}

run().catch(err => {
  console.log(JSON.stringify({ ok: false, problems: ['crash: ' + err.message] }))
  process.exitCode = 1
})
