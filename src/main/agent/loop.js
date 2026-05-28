const DEFAULT_MAX_ITERATIONS = 5
const DEFAULT_MAX_ACTIONS_PER_ITERATION = 5
const DEFAULT_MAX_TOTAL_ACTIONS = 20
const DEFAULT_MAX_RUNTIME_MS = 60000
const DEFAULT_SNAPSHOT_SETTLE_MS = 500
const RECOVERABLE_ERROR_CODES = new Set(['TARGET_NOT_FOUND', 'TARGET_NOT_ACTIONABLE', 'TARGET_AMBIGUOUS', 'SNAPSHOT_STALE', 'BOX_MODEL_UNAVAILABLE', 'CLICK_POINT_UNAVAILABLE', 'ELEMENT_COVERED', 'NAVIGATION_TIMEOUT'])
const NON_RECOVERABLE_ERROR_CODES = new Set(['SAFETY_BLOCKED', 'APPROVAL_REQUIRED', 'AI_INVALID_ACTIONS', 'VALIDATION_ERROR', 'RUN_ALREADY_ACTIVE', 'NO_ACTIVE_WEBVIEW'])

let activeLoopRunId = null
let activeLoopCancelled = false

function clampNumber(value, min, max, fallback) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.round(num)))
}

function generateRunId() {
  const ts = Date.now()
  const rand = Math.random().toString(36).substring(2, 6)
  return `loop_${ts}_${rand}`
}

function isLoopActive() {
  return activeLoopRunId !== null && !activeLoopCancelled
}

function getActiveRunId() {
  return activeLoopRunId
}

function sanitizeInstruction(instruction, maxLength = 4000) {
  if (!instruction || typeof instruction !== 'string') return null
  const trimmed = instruction.trim()
  if (!trimmed || trimmed.length > maxLength) return null
  return trimmed
}

function buildMemoryEntry(iteration, plannedActionTypes, batchStatus, urlAfter, titleAfter, error) {
  return {
    iteration,
    actions: plannedActionTypes,
    status: batchStatus,
    urlAfter: urlAfter || '',
    titleAfter: titleAfter || '',
    error: error || null
  }
}

function countExecutableActions(actions) {
  if (!actions || !Array.isArray(actions)) return 0
  return actions.filter(a => a.type !== 'done').length
}

async function runAgentLoop({
  instruction,
  initialSnapshot,
  captureSnapshot,
  browserState,
  planner,
  executor,
  cdpActions,
  emit,
  signal,
  options = {}
}) {
  const maxIterations = clampNumber(options.maxIterations, 1, DEFAULT_MAX_ITERATIONS, DEFAULT_MAX_ITERATIONS)
  const maxActionsPerIteration = clampNumber(options.maxActionsPerIteration, 1, DEFAULT_MAX_ACTIONS_PER_ITERATION, DEFAULT_MAX_ACTIONS_PER_ITERATION)
  const maxTotalActions = clampNumber(options.maxTotalActions, 1, DEFAULT_MAX_TOTAL_ACTIONS, DEFAULT_MAX_TOTAL_ACTIONS)
  const maxRuntimeMs = clampNumber(options.maxRuntimeMs, 1000, DEFAULT_MAX_RUNTIME_MS, DEFAULT_MAX_RUNTIME_MS)
  const snapshotSettleMs = clampNumber(options.snapshotSettleMs, 0, 5000, DEFAULT_SNAPSHOT_SETTLE_MS)
  const recoveryEnabled = options.recoveryEnabled !== false
  const maxRecoveryAttempts = clampNumber(options.maxRecoveryAttempts, 0, 3, 2)

  const validInstruction = sanitizeInstruction(instruction)
  if (!validInstruction) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'VALIDATION_ERROR', message: 'Instruction must be a non-empty string (max 4000 chars)' }
    }
  }

  if (isLoopActive()) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'LOOP_ALREADY_ACTIVE', message: 'A loop is already in progress' },
      runId: activeLoopRunId
    }
  }

  const runId = generateRunId()
  activeLoopRunId = runId
  activeLoopCancelled = false

  const runStartTime = Date.now()
  let iteration = 0
  let totalActions = 0
  const results = []
  const memory = []
  let lastError = null
  let snapshot = null
  let finalStatus = 'failed'
  let finalError = null
  let recoveryAttempts = 0
  const failedSignatures = new Set()

  emit('agent:loop-started', {
    runId,
    instructionPreview: validInstruction.substring(0, 100),
    maxIterations,
    maxTotalActions
  })

  try {
    if (initialSnapshot && initialSnapshot.nodes && initialSnapshot.nodes.length > 0) {
      snapshot = initialSnapshot
    } else {
      snapshot = await captureSnapshot({ settleMs: 0 })
    }
    cdpActions.buildMappings(snapshot)
  } catch (err) {
    activeLoopRunId = null
    activeLoopCancelled = false
    return {
      ok: false,
      runId,
      status: 'failed',
      error: { code: 'SNAPSHOT_UNAVAILABLE', message: err.message }
    }
  }

  const loopStartTime = Date.now()

  while (true) {
    if (activeLoopCancelled || (signal && signal.aborted)) {
      emit('agent:loop-cancelled', { runId, reason: 'cancelled by user' })
      finalStatus = 'cancelled'
      finalError = { code: 'CANCELLED', message: 'Agent loop cancelled by user' }
      break
    }

    if (Date.now() - loopStartTime > maxRuntimeMs) {
      emit('agent:loop-cancelled', { runId, reason: 'max runtime exceeded' })
      results.push({
        runId,
        status: 'failed',
        error: { code: 'LOOP_RUNTIME_EXCEEDED', message: `Loop exceeded max runtime of ${maxRuntimeMs}ms` }
      })
      finalError = { code: 'LOOP_RUNTIME_EXCEEDED', message: `Loop exceeded max runtime of ${maxRuntimeMs}ms` }
      break
    }

    iteration++

    if (iteration > maxIterations) {
      emit('agent:loop-cancelled', { runId, reason: 'max iterations reached' })
      finalError = { code: 'LOOP_LIMIT_REACHED', message: `Loop reached max iterations (${maxIterations})` }
      break
    }

    emit('agent:loop-iteration-started', {
      runId,
      iteration,
      url: browserState.currentUrl || '',
      title: browserState.pageTitle || ''
    })

    emit('agent:thinking', { provider: 'minimax', status: 'thinking' })

    let planResult
    try {
      planResult = await planner.planActions({
        instruction: validInstruction,
        snapshot,
        signal,
        memory,
        iteration,
        previousError: lastError
      })
    } catch (err) {
      if (activeLoopCancelled || (signal && signal.aborted)) {
        emit('agent:loop-cancelled', { runId, reason: 'cancelled during planning' })
        finalStatus = 'cancelled'
        finalError = { code: 'CANCELLED', message: 'Agent loop cancelled by user' }
        break
      }
      emit('agent:error', { error: { code: 'PLANNING_FAILED', message: err.message } })
      results.push({
        runId,
        iteration,
        status: 'failed',
        error: { code: 'PLANNING_FAILED', message: err.message }
      })
      finalError = { code: 'PLANNING_FAILED', message: err.message }
      break
    }

    if (activeLoopCancelled || (signal && signal.aborted)) {
      emit('agent:loop-cancelled', { runId, reason: 'cancelled during planning' })
      finalStatus = 'cancelled'
      finalError = { code: 'CANCELLED', message: 'Agent loop cancelled by user' }
      break
    }

    if (!planResult.ok) {
      emit('agent:error', { error: planResult.error })
      results.push({
        runId,
        iteration,
        status: 'failed',
        error: { code: 'PLANNING_FAILED', message: planResult.error.message, details: planResult.error }
      })
      finalError = { code: 'PLANNING_FAILED', message: planResult.error.message, details: planResult.error }
      break
    }

    const actions = planResult.actions

    const executableActionCount = countExecutableActions(actions)
    if (executableActionCount > maxActionsPerIteration) {
      emit('agent:error', {
        error: {
          code: 'AI_INVALID_ACTIONS',
          message: `Plan has ${executableActionCount} actions but limit is ${maxActionsPerIteration} per iteration`
        }
      })
      results.push({
        runId,
        iteration,
        status: 'failed',
        error: { code: 'AI_INVALID_ACTIONS', message: `Too many actions per iteration (max ${maxActionsPerIteration})` }
      })
      finalError = { code: 'AI_INVALID_ACTIONS', message: `Too many actions per iteration (max ${maxActionsPerIteration})` }
      break
    }

    if (totalActions + executableActionCount > maxTotalActions) {
      emit('agent:error', {
        error: {
          code: 'LOOP_LIMIT_REACHED',
          message: `Would exceed max total actions (${maxTotalActions})`
        }
      })
      results.push({
        runId,
        iteration,
        status: 'failed',
        error: { code: 'LOOP_LIMIT_REACHED', message: `Max total actions reached (${maxTotalActions})` }
      })
      finalError = { code: 'LOOP_LIMIT_REACHED', message: `Max total actions reached (${maxTotalActions})` }
      break
    }

    const hasOnlyDone = actions.length === 1 && actions[0].type === 'done'
    if (hasOnlyDone) {
      const doneAction = actions[0]
      memory.push(buildMemoryEntry(
        iteration,
        ['done'],
        'completed',
        browserState.currentUrl || '',
        browserState.pageTitle || '',
        null
      ))

      emit('agent:loop-completed', {
        runId,
        status: 'completed',
        iterations: iteration,
        totalActions,
        finalMessage: doneAction.message || 'Task completed.'
      })

      activeLoopRunId = null
      activeLoopCancelled = false
      return {
        ok: true,
        runId,
        status: 'completed',
        iterations: iteration,
        totalActions,
        finalMessage: doneAction.message || 'Task completed.',
        results,
        memory,
        startedAt: new Date(runStartTime).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - runStartTime
      }
    }

    emit('agent:loop-actions-planned', {
      runId,
      iteration,
      actionCount: actions.length,
      actions: actions.map(a => ({ id: a.id, type: a.type }))
    })

    emit('agent:actions-planned', {
      runId,
      iteration,
      actionCount: actions.length,
      actions: actions.map(a => ({ id: a.id, type: a.type })),
      provider: planResult.provider,
      model: planResult.model
    })

    cdpActions.buildMappings(snapshot)

    const batchResult = await executor.executeActionArray(actions, browserState, {
      source: 'agent-loop',
      loopRunId: runId,
      maxActions: remainingActionBudget(maxTotalActions, totalActions, actions),
      maxRuntimeMs: remainingRuntimeMs(maxRuntimeMs, loopStartTime),
      emitCompletedEvent: false
    })

    results.push({
      iteration,
      plannedActions: actions.map(a => ({ id: a.id, type: a.type })),
      batchResult
    })

    const doneIndex = actions.findIndex(a => a.type === 'done')
    const actionsToLog = doneIndex !== -1 ? actions.slice(0, doneIndex + 1) : actions

    if (batchResult.status === 'cancelled') {
      memory.push(buildMemoryEntry(
        iteration,
        actionsToLog.map(a => a.type),
        'cancelled',
        browserState.currentUrl || '',
        browserState.pageTitle || '',
        null
      ))
      emit('agent:loop-cancelled', { runId, reason: 'cancelled during execution' })
      finalStatus = 'cancelled'
      finalError = { code: 'CANCELLED', message: 'Agent loop cancelled by user' }
      break
    }

    if (batchResult.status === 'failed') {
      const failedResult = batchResult.results?.find(r => r.status === 'failed')
      lastError = failedResult?.error || { code: 'EXECUTION_FAILED', message: 'Batch execution failed' }

      memory.push(buildMemoryEntry(
        iteration,
        actionsToLog.map(a => a.type),
        'failed',
        browserState.currentUrl || '',
        browserState.pageTitle || '',
        lastError
      ))

      const failedSignature = `${lastError.code || 'UNKNOWN'}:${actionsToLog.map(a => `${a.type}:${a.nodeId || a.url || a.target?.kind || ''}`).join('|')}`
      const canRecover = recoveryEnabled &&
        recoveryAttempts < maxRecoveryAttempts &&
        RECOVERABLE_ERROR_CODES.has(lastError.code) &&
        !NON_RECOVERABLE_ERROR_CODES.has(lastError.code) &&
        !failedSignatures.has(failedSignature) &&
        totalActions < maxTotalActions

      failedSignatures.add(failedSignature)

      if (canRecover) {
        recoveryAttempts++
        emit('agent:loop-recovering', {
          runId,
          iteration,
          attempt: recoveryAttempts,
          error: lastError
        })

        try {
          snapshot = await captureSnapshot({ settleMs: snapshotSettleMs })
          cdpActions.buildMappings(snapshot)
          continue
        } catch (err) {
          finalError = { code: 'SNAPSHOT_UNAVAILABLE', message: `Recovery snapshot failed: ${err.message}` }
          break
        }
      } else {
        emit('agent:loop-completed', {
          runId,
          status: 'failed',
          iterations: iteration,
          totalActions,
          finalMessage: `Execution failed: ${lastError.message}`
        })
        finalError = { code: 'EXECUTION_FAILED', message: `Execution failed: ${lastError.message}`, details: lastError }
        break
      }
    } else {
      totalActions += actionsToLog.filter(a => a.type !== 'done').length

      memory.push(buildMemoryEntry(
        iteration,
        actionsToLog.map(a => a.type),
        'completed',
        browserState.currentUrl || '',
        browserState.pageTitle || '',
        null
      ))

      if (doneIndex !== -1) {
        const doneAction = actions[doneIndex]
        emit('agent:loop-completed', {
          runId,
          status: 'completed',
          iterations: iteration,
          totalActions,
          finalMessage: doneAction.message || 'Task completed.'
        })

        activeLoopRunId = null
        activeLoopCancelled = false
        return {
          ok: true,
          runId,
          status: 'completed',
          iterations: iteration,
          totalActions,
          finalMessage: doneAction.message || 'Task completed.',
          results,
          memory,
          startedAt: new Date(runStartTime).toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - runStartTime
        }
      }
    }

    if (activeLoopCancelled || (signal && signal.aborted)) {
      emit('agent:loop-cancelled', { runId, reason: 'cancelled by user' })
      finalStatus = 'cancelled'
      finalError = { code: 'CANCELLED', message: 'Agent loop cancelled by user' }
      break
    }

    if (totalActions >= maxTotalActions) {
      emit('agent:loop-cancelled', { runId, reason: 'max total actions reached' })
      finalError = { code: 'LOOP_LIMIT_REACHED', message: `Max total actions reached (${maxTotalActions})` }
      break
    }

    try {
      if (snapshotSettleMs > 0) {
        await new Promise(resolve => setTimeout(resolve, snapshotSettleMs))
      }
      snapshot = await captureSnapshot({ settleMs: 0 })
      cdpActions.buildMappings(snapshot)

      emit('agent:loop-snapshot-refreshed', {
        runId,
        iteration,
        url: snapshot.url || '',
        title: snapshot.title || '',
        nodeCount: snapshot.nodeCount || 0
      })
    } catch (err) {
      emit('agent:error', { error: { code: 'SNAPSHOT_UNAVAILABLE', message: `Snapshot refresh failed: ${err.message}` } })
      results.push({
        runId,
        iteration,
        status: 'failed',
        error: { code: 'SNAPSHOT_UNAVAILABLE', message: `Snapshot refresh failed: ${err.message}` }
      })
      finalError = { code: 'SNAPSHOT_UNAVAILABLE', message: `Snapshot refresh failed: ${err.message}` }
      break
    }
  }

  activeLoopRunId = null
  activeLoopCancelled = false

  return {
    ok: false,
    runId,
    status: finalStatus,
    iterations: iteration,
    totalActions,
    results,
    error: finalError || { code: finalStatus === 'cancelled' ? 'CANCELLED' : 'LOOP_LIMIT_REACHED', message: 'Loop stopped' },
    startedAt: new Date(runStartTime).toISOString(),
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - runStartTime
  }
}

function remainingActionBudget(maxTotalActions, totalActions, actions) {
  return Math.max(0, maxTotalActions - totalActions)
}

function remainingRuntimeMs(maxRuntimeMs, loopStartTime) {
  return Math.max(0, maxRuntimeMs - (Date.now() - loopStartTime))
}

function cancelLoop(runId) {
  if (runId && runId !== activeLoopRunId) {
    return { cancelled: false, message: 'Loop not found or already finished' }
  }

  if (activeLoopRunId === null) {
    return { cancelled: false, message: 'No active loop to cancel' }
  }

  activeLoopCancelled = true

  return { cancelled: true, runId: activeLoopRunId }
}

function getLoopStatus() {
  return {
    isActive: isLoopActive(),
    runId: activeLoopRunId,
    cancelled: activeLoopCancelled
  }
}

module.exports = {
  runAgentLoop,
  cancelLoop,
  getLoopStatus,
  isLoopActive,
  getActiveRunId,
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_MAX_ACTIONS_PER_ITERATION,
  DEFAULT_MAX_TOTAL_ACTIONS,
  DEFAULT_MAX_RUNTIME_MS,
  DEFAULT_SNAPSHOT_SETTLE_MS
}
