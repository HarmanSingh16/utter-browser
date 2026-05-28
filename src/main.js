const { app, BrowserWindow, ipcMain, webContents } = require('electron')
const path = require('node:path')
const session = require('./main/cdp/session')
const accessibility = require('./main/cdp/accessibility')
const executor = require('./main/agent/executor')
const cdpActions = require('./main/agent/cdpActions')
const schema = require('./main/agent/schema')
const planner = require('./main/agent/planner')
const agentLoop = require('./main/agent/loop')
const settingsStore = require('./main/storage/settings')

let mainWindow = null
let activeWebviewContentsId = null

app.setName('Utter Browser')

function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'Utter Browser',
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true
    }
  })

  mainWindow.loadFile(path.join(__dirname, 'renderer/index.html'))

  global.mainWindow = mainWindow
}

function getWebviewContents() {
  if (!activeWebviewContentsId) return null

  const wc = webContents.fromId(activeWebviewContentsId)
  if (!wc || wc.isDestroyed()) return null

  return wc
}

async function attachDebuggerToActiveWebview() {
  const wc = getWebviewContents()
  if (!wc) {
    throw new Error('Webview contents are not available yet')
  }

  await session.attach(wc)
  return wc
}

const browserState = {
  currentUrl: 'https://www.google.com',
  pageTitle: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  lastNavigationTimestamp: null
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function navigateToUrl(url) {
  const wc = getWebviewContents()
  if (!wc || wc.isDestroyed()) {
    throw new Error('No active webview')
  }
  wc.loadURL(url)
  await new Promise((resolve, reject) => {
    let settled = false
    let timeout = null
    const cleanup = () => {
      wc.removeListener('did-stop-loading', done)
      wc.removeListener('did-fail-load', fail)
      if (timeout) clearTimeout(timeout)
    }
    const done = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    const fail = (event, errorCode, errorDescription) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`Navigation failed: ${errorDescription}`))
    }
    timeout = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error('Navigation timed out'))
    }, 30000)
    wc.once('did-stop-loading', done)
    wc.once('did-fail-load', fail)
  })
}

cdpActions.registerNavigator(navigateToUrl)

app.whenReady().then(() => {
  settingsStore.initSettings(app)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })

  ipcMain.on('browser:ready-for-debugger', async (event, webContentsId) => {
    if (typeof webContentsId !== 'number') {
      console.error('Invalid webview contents id:', webContentsId)
      return
    }

    activeWebviewContentsId = webContentsId

    try {
      await attachDebuggerToActiveWebview()
      console.log(`CDP debugger attached to webview ${webContentsId}`)
    } catch (err) {
      console.error('Failed to attach CDP:', err)
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

ipcMain.handle('browser:getState', () => {
  return browserState
})

ipcMain.handle('settings:get', () => settingsStore.getSettings())

ipcMain.handle('settings:update', (event, updates) => settingsStore.updateSettings(updates))

ipcMain.handle('browser:onStateUpdate', (event) => {
  return browserState
})

function updateBrowserState(updates) {
  const nextUpdates = { ...updates }
  delete nextUpdates.lastNavigationTimestamp
  Object.assign(browserState, nextUpdates)
  if (updates.lastNavigationTimestamp === true) {
    browserState.lastNavigationTimestamp = Date.now()
  }
  if (nextUpdates.currentUrl) {
    settingsStore.updateSettings({ lastVisitedUrl: nextUpdates.currentUrl })
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('browser:stateChanged', browserState)
  }
}

ipcMain.on('browser:updateState', (event, updates) => {
  updateBrowserState(updates)
})

async function captureCurrentSnapshot({ settleMs = 500 } = {}) {
  if (!session.isAttached()) {
    await attachDebuggerToActiveWebview()
  }

  if (settleMs > 0) {
    await wait(settleMs)
  }

  const nodes = await accessibility.getFullAXTree()
  const url = browserState.currentUrl || ''
  const title = browserState.pageTitle || ''
  const snapshot = await accessibility.normalizeAXTree(nodes, url, title)

  currentSnapshot = snapshot
  cdpActions.buildMappings(snapshot)

  return snapshot
}

ipcMain.handle('agent:getPageSnapshot', async () => {
  try {
    console.log('[Snapshot] Requesting accessibility tree for:', browserState.currentUrl)
    const snapshot = await captureCurrentSnapshot({ settleMs: 500 })
    console.log('[Snapshot] Normalized accessibility tree node count:', snapshot.nodeCount)
    if (process.env.DEBUG_AGENT === 'true') {
      console.log('[Snapshot] Normalized snapshot:', JSON.stringify(snapshot, null, 2))
    }
    return snapshot
  } catch (err) {
    console.error('Failed to get page snapshot:', err)
    throw err
  }
})

let currentSnapshot = null
let lastPlan = null
let activePlanController = null
let activeLoopController = null

ipcMain.handle('agent:runInstruction', async (event, instruction, snapshot) => {
  if (activePlanController) {
    return { ok: false, error: { code: 'RUN_ALREADY_ACTIVE', message: 'An AI planning request is already running' } }
  }

  activePlanController = new AbortController()

  try {
    const wc = getWebviewContents()
    if (wc && !wc.isDestroyed()) {
      wc.focus()
    }

    let effectiveSnapshot = snapshot
    if (!effectiveSnapshot || !effectiveSnapshot.nodes) {
      if (session.isAttached()) {
        effectiveSnapshot = await captureCurrentSnapshot({ settleMs: 0 })
      }
    }

    if (!effectiveSnapshot || !effectiveSnapshot.nodes || effectiveSnapshot.nodes.length === 0) {
      return {
        ok: false,
        error: { code: 'SNAPSHOT_UNAVAILABLE', message: 'No page snapshot available. Load a page first.' }
      }
    }

    cdpActions.buildMappings(effectiveSnapshot)
    currentSnapshot = effectiveSnapshot

    emitAgentEvent('agent:thinking', { provider: 'minimax', status: 'thinking' })

    const planResult = await planner.planActions({
      instruction,
      snapshot: effectiveSnapshot,
      signal: activePlanController.signal
    })

    if (!planResult.ok) {
      emitAgentEvent('agent:error', {
        error: planResult.error
      })
      return planResult
    }

    lastPlan = {
      planId: `plan_${Date.now()}`,
      instruction,
      actions: planResult.actions,
      snapshotMeta: {
        url: effectiveSnapshot.url,
        title: effectiveSnapshot.title,
        nodeCount: effectiveSnapshot.nodeCount
      },
      createdAt: new Date().toISOString(),
      provider: planResult.provider,
      model: planResult.model
    }

    emitAgentEvent('agent:actions-planned', {
      planId: lastPlan.planId,
      actionCount: planResult.actions.length,
      actions: planResult.actions.map(a => ({ id: a.id, type: a.type })),
      provider: planResult.provider,
      model: planResult.model
    })

    return {
      ok: true,
      planId: lastPlan.planId,
      provider: planResult.provider,
      model: planResult.model,
      actions: planResult.actions,
      usage: planResult.usage || null,
      rawSnippet: planResult.rawSnippet || null,
      snapshot: {
        url: effectiveSnapshot.url,
        title: effectiveSnapshot.title,
        nodeCount: effectiveSnapshot.nodeCount
      }
    }
  } catch (err) {
    console.error('[Planner] Unexpected error:', err)
    emitAgentEvent('agent:error', { error: { code: 'UNKNOWN_ERROR', message: err.message } })
    return { ok: false, error: { code: 'UNKNOWN_ERROR', message: err.message } }
  } finally {
    activePlanController = null
  }
})

ipcMain.handle('agent:getLastPlan', () => {
  return lastPlan
})

ipcMain.handle('agent:validate-actions', (event, actions) => {
  return schema.validateActionArray(actions)
})

function emitAgentEvent(eventType, data) {
  if (global.mainWindow && !global.mainWindow.isDestroyed()) {
    global.mainWindow.webContents.send('agent:event', { ...data, type: eventType })
  }
}

ipcMain.handle('agent:executePlannedActions', async (event, snapshot) => {
  try {
    if (!lastPlan?.actions?.length) {
      return { ok: false, error: { code: 'NO_PLAN', message: 'No planned actions are available' }, results: [] }
    }

    const wc = getWebviewContents()
    if (wc && !wc.isDestroyed()) {
      wc.focus()
    }

    if (snapshot) {
      cdpActions.buildMappings(snapshot)
      currentSnapshot = snapshot
    }

    const result = await executor.executeActionArray(lastPlan.actions, browserState, { source: 'planned' })
    return result
  } catch (err) {
    console.error('Failed to execute planned actions:', err)
    return { ok: false, error: { code: 'UNKNOWN_ERROR', message: err.message }, results: [] }
  }
})

ipcMain.handle('agent:execute-actions', async (event, actions, snapshot, options = {}) => {
  try {
    const validation = schema.validateActionArray(actions)
    if (!validation.ok) {
      return { ok: false, error: { code: 'VALIDATION_ERROR', message: validation.errors[0]?.message || 'Validation failed', details: validation.errors }, results: [] }
    }

    const wc = getWebviewContents()
    if (wc && !wc.isDestroyed()) wc.focus()

    if (snapshot) {
      cdpActions.buildMappings(snapshot)
      currentSnapshot = snapshot
    }

    return executor.executeActionArray(validation.actions, browserState, { source: options.source || 'manual' })
  } catch (err) {
    console.error('Failed to execute action array:', err)
    return { ok: false, error: { code: err.code || 'UNKNOWN_ERROR', message: err.message }, results: [] }
  }
})

ipcMain.handle('agent:runLoop', async (event, instruction, snapshot, options = {}) => {
  if (activeLoopController || agentLoop.isLoopActive()) {
    return { ok: false, error: { code: 'LOOP_ALREADY_ACTIVE', message: 'An agent loop is already running' } }
  }

  if (activePlanController || executor.isRunning()) {
    return { ok: false, error: { code: 'RUN_ALREADY_ACTIVE', message: 'Another agent operation is already running' } }
  }

  activeLoopController = new AbortController()

  try {
    const wc = getWebviewContents()
    if (wc && !wc.isDestroyed()) {
      wc.focus()
    }

    const result = await agentLoop.runAgentLoop({
      instruction,
      initialSnapshot: snapshot,
      captureSnapshot: captureCurrentSnapshot,
      browserState,
      planner,
      executor,
      cdpActions,
      emit: emitAgentEvent,
      signal: activeLoopController.signal,
      options
    })

    return result
  } catch (err) {
    console.error('[AgentLoop] Unexpected error:', err)
    emitAgentEvent('agent:error', { error: { code: 'UNKNOWN_ERROR', message: err.message } })
    return { ok: false, error: { code: 'UNKNOWN_ERROR', message: err.message } }
  } finally {
    activeLoopController = null
  }
})

ipcMain.handle('agent:getLoopStatus', () => agentLoop.getLoopStatus())

ipcMain.handle('agent:getActionHistory', () => executor.getHistory())

ipcMain.handle('agent:cancel-run', (event, runId) => {
  const result = executor.cancelRun(runId)
  return result
})

ipcMain.handle('agent:stop', () => {
  if (activeLoopController) {
    activeLoopController.abort()
    const loopCancel = agentLoop.cancelLoop()
    const runCancel = executor.cancelRun()
    activeLoopController = null
    return { cancelled: true, message: 'Agent loop cancelled', loopCancel, runCancel }
  }

  if (activePlanController) {
    activePlanController.abort()
    activePlanController = null
    return { cancelled: true, message: 'AI planning request cancelled' }
  }

  return executor.cancelRun()
})
