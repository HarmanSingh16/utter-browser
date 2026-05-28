const schema = require('./schema')
const cdpActions = require('./cdpActions')

const MAX_HISTORY_RESULTS = 200
const DEFAULT_POST_ACTION_DELAY_MS = 100

let actionHistory = []
let currentRunId = null
let currentRunCancelled = false

function generateRunId() {
  const ts = Date.now()
  const rand = Math.random().toString(36).substring(2, 6)
  return `run_${ts}_${rand}`
}

function sanitizeSummary(action, result) {
  switch (action.type) {
    case 'type':
      return `Typed ${result.textLength || action.text?.length || 0} chars into node ${action.nodeId}`
    case 'click':
      return `Clicked node ${action.nodeId}`
    case 'navigate':
      return `Navigated to ${action.url}`
    case 'openLink':
      return `Opened link ${action.url || action.nodeId || action.target?.kind || ''}`.trim()
    case 'scroll':
      return `Scrolled ${action.direction} ${action.amount}px`
    case 'pressKey':
      return `Pressed key: ${action.key}`
    case 'wait':
      return `Waited ${action.ms}ms`
    case 'done':
      return action.message ? `Done: ${action.message}` : 'Done'
    default:
      return `Action: ${action.type}`
  }
}

function buildResultObject(action, status, result, url, title, startedAt, loopRunId) {
  const completedAt = Date.now()
  const id = action.id || `a${Date.now()}`
  const errorObj = status === 'success' ? undefined : {
    code: result.code || 'UNKNOWN_ERROR',
    message: result.message || String(result.error || result)
  }

  return {
    id,
    runId: currentRunId,
    ...(loopRunId && { loopRunId }),
    actionId: action.id,
    type: action.type,
    status,
    success: status === 'success',
    startedAt: new Date(startedAt).toISOString(),
    completedAt: new Date(completedAt).toISOString(),
    durationMs: completedAt - startedAt,
    summary: status === 'success' ? sanitizeSummary(action, result) : undefined,
    url: url || '',
    title: title || '',
    ...(errorObj && { error: errorObj }),
    ...(result.nodeId && { nodeId: result.nodeId }),
    ...(result.x !== undefined && { x: result.x }),
    ...(result.y !== undefined && { y: result.y })
  }
}

function addToHistory(runId, action, result) {
  const entry = { runId, action, result, timestamp: Date.now() }
  actionHistory.push(entry)

  if (actionHistory.length > MAX_HISTORY_RESULTS) {
    actionHistory = actionHistory.slice(-MAX_HISTORY_RESULTS)
  }
}

function getHistory() {
  return actionHistory.slice()
}

function clearHistory() {
  actionHistory = []
}

function isRunning() {
  return currentRunId !== null && !currentRunCancelled
}

function getActiveRunId() {
  return currentRunId
}

function emitEvent(eventType, data) {
  if (global.mainWindow && !global.mainWindow.isDestroyed()) {
    global.mainWindow.webContents.send('agent:event', { ...data, type: eventType })
  }
}

async function executeAction(action, browserState, postDelay = DEFAULT_POST_ACTION_DELAY_MS, loopRunId) {
  const startedAt = Date.now()
  emitEvent('agent:action-started', { runId: currentRunId, loopRunId, actionId: action.id, actionType: action.type, action })

  let result
  try {
    const cdpResult = action.type === 'wait'
      ? await executeCancellableWait(action.ms)
      : await cdpActions.executeAction(action)
    result = { success: true, ...cdpResult }
  } catch (err) {
    result = { success: false, code: mapErrorCode(err), message: err.message }
  }

  const status = result.success ? 'success' : 'failed'
  const resultObj = buildResultObject(action, status, result, browserState?.currentUrl, browserState?.pageTitle, startedAt, loopRunId)

  addToHistory(currentRunId, action, resultObj)
  emitEvent('agent:action-completed', { runId: currentRunId, loopRunId, actionId: action.id, actionType: action.type, result: resultObj })

  if (result.success && postDelay > 0) {
    await new Promise(resolve => setTimeout(resolve, postDelay))
  }

  return resultObj
}

async function executeCancellableWait(ms) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < ms) {
    if (currentRunCancelled) {
      throw new Error('Run was cancelled by user')
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(100, ms - (Date.now() - startedAt))))
  }
  return { success: true, ms }
}

function mapErrorCode(err) {
  const msg = String(err.message || err).toLowerCase()
  if (msg.includes('not found') || msg.includes('no backend')) return 'TARGET_NOT_FOUND'
  if (err.code) return err.code
  if (msg.includes('not actionable') || msg.includes('disabled')) return 'TARGET_NOT_ACTIONABLE'
  if (msg.includes('navigation') && (msg.includes('fail') || msg.includes('timeout'))) return 'NAVIGATION_FAILED'
  if (msg.includes('debugger') && msg.includes('attach')) return 'CDP_NOT_ATTACHED'
  if (msg.includes('webcontents') && msg.includes('destroyed')) return 'NO_ACTIVE_WEBVIEW'
  if (currentRunCancelled) return 'CANCELLED'
  return 'UNKNOWN_ERROR'
}

async function executeActionArray(actions, browserState, options = {}) {
  const {
    maxActions = 20,
    maxRuntimeMs = 60000,
    defaultPostActionDelayMs = DEFAULT_POST_ACTION_DELAY_MS,
    source = 'planned',
    loopRunId = null,
    emitCompletedEvent = true
  } = options

  if (currentRunId !== null && !currentRunCancelled) {
    return {
      ok: false,
      error: { code: 'RUN_ALREADY_ACTIVE', message: 'A run is already in progress' },
      runId: currentRunId
    }
  }

  const validation = schema.validateActionArray(actions)
  if (!validation.ok) {
    return { ok: false, error: { code: 'VALIDATION_ERROR', message: validation.errors[0]?.message || 'Validation failed', details: validation.errors } }
  }

  const validatedActions = validation.actions

  currentRunId = generateRunId()
  currentRunCancelled = false

  const runStartTime = Date.now()
  const results = []

  emitEvent('agent:started', {
    runId: currentRunId,
    ...(loopRunId && { loopRunId }),
    actionCount: validatedActions.length,
    source,
    actions: validatedActions.map(a => ({ id: a.id, type: a.type }))
  })

  for (let i = 0; i < validatedActions.length; i++) {
    const action = validatedActions[i]

    if (currentRunCancelled) {
      results.push({
        id: action.id,
        runId: currentRunId,
        actionId: action.id,
        type: action.type,
        status: 'cancelled',
        error: { code: 'CANCELLED', message: 'Run was cancelled by user' }
      })
      break
    }

    if (Date.now() - runStartTime > maxRuntimeMs) {
      results.push({
        id: action.id,
        runId: currentRunId,
        actionId: action.id,
        type: action.type,
        status: 'failed',
        error: { code: 'ACTION_TIMEOUT', message: 'Run exceeded maximum runtime' }
      })
      break
    }

    if (i >= maxActions) {
      break
    }

    const result = await executeAction(action, browserState, defaultPostActionDelayMs, loopRunId)
    results.push(result)

    if (result.status === 'failed') {
      break
    }

    if (action.type === 'done') {
      break
    }
  }

  const finalStatus = currentRunCancelled ? 'cancelled' : results.every(r => r.status === 'success') ? 'completed' : 'failed'
  const runResult = {
    ok: finalStatus === 'completed',
    success: finalStatus === 'completed',
    runId: currentRunId,
    ...(loopRunId && { loopRunId }),
    status: finalStatus,
    results,
    startedAt: new Date(runStartTime).toISOString(),
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - runStartTime,
    source
  }

  if (emitCompletedEvent) {
    emitEvent('agent:completed', {
      runId: currentRunId,
      ...(loopRunId && { loopRunId }),
      status: finalStatus,
      resultCount: results.length,
      successCount: results.filter(r => r.status === 'success').length,
      source
    })
  }

  currentRunId = null
  currentRunCancelled = false

  return runResult
}

function cancelRun(runId) {
  if (runId && runId !== currentRunId) {
    return { cancelled: false, message: 'Run not found or already finished' }
  }

  if (currentRunId === null) {
    return { cancelled: false, message: 'No active run to cancel' }
  }

  currentRunCancelled = true
  return { cancelled: true, runId: currentRunId }
}

function getStatus() {
  return {
    isRunning: isRunning(),
    runId: currentRunId,
    cancelled: currentRunCancelled,
    historyLength: actionHistory.length
  }
}

module.exports = {
  executeActionArray,
  cancelRun,
  getHistory,
  clearHistory,
  getStatus,
  isRunning,
  getActiveRunId
}
