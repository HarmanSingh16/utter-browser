const webview = document.querySelector('#browser')
const toolbar = document.querySelector('#toolbar')
const address = document.querySelector('#address')
const backButton = document.querySelector('#back')
const forwardButton = document.querySelector('#forward')
const reloadButton = document.querySelector('#reload')
const openSidebarBtn = document.querySelector('#open-sidebar')
const statusEl = document.querySelector('#status')

const agentPrompt = document.querySelector('#agent-prompt')
const logTreeButton = document.querySelector('#log-tree')
const runAgentButton = document.querySelector('#run-agent')
const stopAgentButton = document.querySelector('#stop-agent')
const agentStatusEl = document.querySelector('#agent-status')
const actionLogEl = document.querySelector('#action-log')
const approvalModeEl = document.querySelector('#approval-mode')
const closeSidebarBtn = document.querySelector('#close-sidebar')
const sidebar = document.querySelector('#sidebar')

const plannedSection = document.querySelector('#planned-section')
const plannedActionsList = document.querySelector('#planned-actions-list')
const plannedMeta = document.querySelector('#planned-meta')
const runPlanBtn = document.querySelector('#run-plan')
const clearPlanBtn = document.querySelector('#clear-plan')

let sidebarOpen = true
let agentRunning = false
let currentSnapshot = null
let autoSnapshotTimer = null
let lastPlannedActions = null

function getWebviewContentsId() {
  if (typeof webview.getWebContentsId !== 'function') {
    throw new Error('webview.getWebContentsId is not available')
  }

  return webview.getWebContentsId()
}

function notifyDebuggerReady() {
  if (!window.browser) return

  try {
    window.browser.readyForDebugger(getWebviewContentsId())
  } catch (err) {
    addActionLogEntry(`Debugger setup failed: ${err.message}`, 'error')
  }
}

function normalizeUrl(value) {
  const trimmed = value.trim()

  if (!trimmed) {
    return 'about:blank'
  }

  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed)) {
    return trimmed
  }

  if (trimmed.includes('.') && !trimmed.includes(' ')) {
    return `https://${trimmed}`
  }

  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
}

function updateNavigationState() {
  if (!webview || typeof webview.canGoBack !== 'function') {
    backButton.disabled = true
    forwardButton.disabled = true
    return
  }

  const canGoBack = webview.canGoBack()
  const canGoForward = webview.canGoForward()

  backButton.disabled = !canGoBack
  forwardButton.disabled = !canGoForward

  if (window.browser) {
    window.browser.updateState({
      currentUrl: typeof webview.getURL === 'function' ? webview.getURL() : address.value,
      pageTitle: typeof webview.getTitle === 'function' ? webview.getTitle() : '',
      canGoBack,
      canGoForward
    })
  }
}

function safelyUpdateNavigationState() {
  try {
    updateNavigationState()
  } catch (err) {
    backButton.disabled = true
    forwardButton.disabled = true
    addActionLogEntry(`Navigation state unavailable: ${err.message}`, 'error')
  }
}

function updateNavigationTimestamp() {
  if (window.browser) {
    window.browser.updateState({ lastNavigationTimestamp: true })
  }
}

function setLoadingState(loading) {
  if (loading) {
    statusEl.textContent = 'Loading...'
  } else {
    statusEl.textContent = ''
  }
  if (window.browser) {
    window.browser.updateState({ loading })
  }
}

function addActionLogEntry(message, type = 'info') {
  const entry = document.createElement('div')
  entry.className = `action-log-entry ${type}`
  entry.textContent = message
  actionLogEl.insertBefore(entry, actionLogEl.firstChild)
}

function setAgentStatus(status, message) {
  agentStatusEl.textContent = message
  agentStatusEl.className = 'agent-status'
  if (status) {
    agentStatusEl.classList.add(status)
  }
}

function setSidebarOpen(open) {
  sidebarOpen = open
  sidebar.classList.toggle('hidden', !open)
  openSidebarBtn.hidden = open
}

async function captureAndLogTree() {
  setAgentStatus('running', 'Capturing tree...')
  addActionLogEntry('Capturing accessibility tree...', 'info')

  if (!window.agent) {
    addActionLogEntry('Agent not initialized', 'error')
    setAgentStatus('error', 'Not available')
    return null
  }

  const snapshot = await window.agent.getPageSnapshot()
  currentSnapshot = snapshot

  console.group('[Accessibility Tree] Current page')
  console.log('URL:', snapshot.url)
  console.log('Title:', snapshot.title)
  console.log('Full normalized snapshot:', snapshot)
  console.table(snapshot.nodes.map(node => ({
    id: node.id,
    role: node.role,
    name: node.name,
    value: node.value,
    description: node.description,
    backendNodeId: node.backendNodeId,
    axNodeId: node.axNodeId,
    disabled: node.disabled,
    focused: node.focused
  })))
  console.groupEnd()

  addActionLogEntry(`Logged accessibility tree: ${snapshot.nodeCount} nodes`, 'success')
  setAgentStatus('', 'Tree logged')

  return snapshot
}

function renderPlannedActions(actions) {
  plannedActionsList.innerHTML = ''
  actions.forEach((action, index) => {
    const item = document.createElement('div')
    item.className = 'planned-action-item'
    item.textContent = `${index + 1}. ${formatPlannedAction(action)}`
    plannedActionsList.appendChild(item)
  })
}

function formatPlannedAction(action) {
  switch (action.type) {
    case 'navigate': return `Navigate to ${action.url}`
    case 'click': return `Click ${action.nodeId}`
    case 'type': return `Type ${(action.text || '').length} chars into ${action.nodeId}`
    case 'pressKey': return `Press ${action.key}`
    case 'scroll': return `Scroll ${action.direction} ${action.amount || 600}px`
    case 'wait': return `Wait ${action.ms}ms`
    case 'done': return `Done: ${action.message || ''}`
    default: return `${action.type} (${action.id || 'unknown'})`
  }
}

function clearPlannedActions() {
  lastPlannedActions = null
  plannedSection.hidden = true
  plannedActionsList.innerHTML = ''
  plannedMeta.textContent = ''
  runPlanBtn.disabled = true
}

function schedulePageSnapshotCapture(reason = 'page ready') {
  if (autoSnapshotTimer) {
    clearTimeout(autoSnapshotTimer)
  }

  autoSnapshotTimer = setTimeout(async () => {
    autoSnapshotTimer = null
    try {
      addActionLogEntry(`Auto-capturing tree (${reason})...`, 'info')
      await captureAndLogTree()
    } catch (err) {
      addActionLogEntry(`Auto tree capture failed: ${err.message}`, 'error')
      setAgentStatus('error', 'Tree capture failed')
    }
  }, 900)
}

function clearCurrentSnapshot() {
  currentSnapshot = null
  clearPlannedActions()
}

async function loadSettings() {
  if (!window.settings) return
  try {
    const settings = await window.settings.get()
    if (approvalModeEl) approvalModeEl.value = settings.approvalMode || 'auto'
    if (settings.sidebarOpen === false) setSidebarOpen(false)
  } catch (err) {
    addActionLogEntry(`Settings unavailable: ${err.message}`, 'error')
  }
}

if (approvalModeEl) {
  approvalModeEl.addEventListener('change', () => {
    if (window.settings) window.settings.update({ approvalMode: approvalModeEl.value }).catch(() => {})
    addActionLogEntry(`Agent mode: ${approvalModeEl.value}`, 'info')
  })
}

toolbar.addEventListener('submit', (event) => {
  event.preventDefault()
  const url = normalizeUrl(address.value)
  setLoadingState(true)
  webview.loadURL(url)
})

backButton.addEventListener('click', () => {
  if (webview.canGoBack()) {
    webview.goBack()
  }
})

forwardButton.addEventListener('click', () => {
  if (webview.canGoForward()) {
    webview.goForward()
  }
})

reloadButton.addEventListener('click', () => {
  webview.reload()
})

closeSidebarBtn.addEventListener('click', () => {
  setSidebarOpen(false)
})

openSidebarBtn.addEventListener('click', () => {
  setSidebarOpen(true)
})

webview.addEventListener('did-start-loading', () => {
  setLoadingState(true)
  clearCurrentSnapshot()
})

webview.addEventListener('did-stop-loading', () => {
  setLoadingState(false)
  safelyUpdateNavigationState()
  notifyDebuggerReady()
  schedulePageSnapshotCapture('load complete')
})

webview.addEventListener('did-navigate', (event) => {
  address.value = event.url
  clearCurrentSnapshot()
  updateNavigationTimestamp()
  safelyUpdateNavigationState()
  addActionLogEntry(`Navigated to ${event.url}`, 'info')
})

webview.addEventListener('did-navigate-in-page', (event) => {
  if (!event.isMainFrame) return
  address.value = event.url
  clearCurrentSnapshot()
  updateNavigationTimestamp()
  safelyUpdateNavigationState()
  schedulePageSnapshotCapture('in-page navigation')
})

webview.addEventListener('page-title-updated', (event) => {
  if (window.browser) {
    window.browser.updateState({ pageTitle: event.title })
  }
})

webview.addEventListener('did-fail-load', (event) => {
  setLoadingState(false)
  addActionLogEntry(`Failed to load: ${event.errorDescription}`, 'error')
})

webview.addEventListener('crashed', () => {
  addActionLogEntry('Renderer process crashed', 'error')
  setAgentStatus('error', 'Crashed')
})

webview.addEventListener('unresponsive', () => {
  addActionLogEntry('Window became unresponsive', 'error')
})

webview.addEventListener('responsive', () => {
  addActionLogEntry('Window became responsive again', 'info')
})

logTreeButton.addEventListener('click', async () => {
  logTreeButton.disabled = true
  try {
    await captureAndLogTree()
  } catch (err) {
    setAgentStatus('error', 'Error')
    addActionLogEntry(`Tree capture failed: ${err.message}`, 'error')
  } finally {
    logTreeButton.disabled = false
  }
})

runAgentButton.addEventListener('click', async () => {
  const prompt = agentPrompt.value.trim()

  if (!prompt) {
    addActionLogEntry('Enter an instruction first', 'error')
    return
  }

  agentRunning = true
  runAgentButton.disabled = true
  runPlanBtn.disabled = true
  stopAgentButton.disabled = false
  setAgentStatus('running', 'Starting loop...')
  addActionLogEntry('Capturing page snapshot...', 'info')

  if (!window.agent) {
    addActionLogEntry('Agent not initialized', 'error')
    agentRunning = false
    runAgentButton.disabled = false
    stopAgentButton.disabled = true
    setAgentStatus('error', 'Not available')
    return
  }

  try {
    const snapshot = await captureAndLogTree()
    if (!snapshot) {
      addActionLogEntry('Snapshot failed: CDP not available', 'error')
      setAgentStatus('error', 'Failed')
      return
    }

    setAgentStatus('thinking', 'Agent running...')
    addActionLogEntry(`Snapshot: ${snapshot.nodeCount} nodes. Starting autonomous loop...`, 'info')

    const result = await window.agent.runLoop(prompt, snapshot, { source: 'agent-loop' })
    if (result.ok) {
      setAgentStatus('', result.finalMessage || `Loop ${result.status}`)
      addActionLogEntry(`Agent loop completed: ${result.finalMessage || result.status}`, 'success')
    } else {
      const status = result.status === 'cancelled' ? 'Stopped' : 'Failed'
      setAgentStatus(result.status === 'cancelled' ? '' : 'error', status)
      addActionLogEntry(`Agent loop ${result.status || 'failed'}: ${result.error?.message || 'Unknown error'}`, result.status === 'cancelled' ? 'info' : 'error')
    }
  } catch (err) {
    setAgentStatus('error', 'Error')
    addActionLogEntry(`Agent loop error: ${err.message}`, 'error')
  } finally {
    agentRunning = false
    runAgentButton.disabled = false
    runPlanBtn.disabled = !lastPlannedActions
    stopAgentButton.disabled = true
  }
})

clearPlanBtn.addEventListener('click', () => {
  clearPlannedActions()
  addActionLogEntry('Plan cleared', 'info')
})

runPlanBtn.addEventListener('click', async () => {
  if (!lastPlannedActions || !window.agent) {
    addActionLogEntry('No plan to execute', 'error')
    return
  }

  runPlanBtn.disabled = true
  runAgentButton.disabled = true
  stopAgentButton.disabled = false
  agentRunning = true
  setAgentStatus('running', 'Executing plan...')
  addActionLogEntry(`Executing ${lastPlannedActions.length} planned actions...`, 'info')

  try {
    const result = await window.agent.executeActionArray(lastPlannedActions, currentSnapshot, { source: 'planned-manual' })
    if (result.ok) {
      addActionLogEntry(`Plan executed: ${result.status}`, 'success')
      setAgentStatus('', `Plan ${result.status}`)
    } else {
      addActionLogEntry(`Execution failed: ${result.error?.message || 'Unknown error'}`, 'error')
      setAgentStatus('error', 'Failed')
    }
  } catch (err) {
    addActionLogEntry(`Execution error: ${err.message}`, 'error')
    setAgentStatus('error', 'Error')
  } finally {
    runPlanBtn.disabled = false
    runAgentButton.disabled = false
    stopAgentButton.disabled = true
    agentRunning = false
  }
})

stopAgentButton.addEventListener('click', () => {
  if (agentRunning && window.agent) {
    window.agent.stop().catch(err => {
      addActionLogEntry(`Stop failed: ${err.message}`, 'error')
    })
    agentRunning = false
    runAgentButton.disabled = false
    runPlanBtn.disabled = !lastPlannedActions
    stopAgentButton.disabled = true
    setAgentStatus('', 'Stopped')
    addActionLogEntry('Agent stopped by user', 'info')
  }
})

agentPrompt.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    runAgentButton.click()
  }
})

if (window.agent) {
  window.agent.onAgentEvent((event) => {
    switch (event.type) {
      case 'agent:loop-started':
        setAgentStatus('running', 'Loop started')
        addActionLogEntry(`Agent loop started: ${event.runId}`, 'info')
        break
      case 'agent:loop-iteration-started':
        setAgentStatus('thinking', `Iteration ${event.iteration}`)
        addActionLogEntry(`Iteration ${event.iteration}: planning from current page`, 'info')
        break
      case 'agent:loop-snapshot-refreshed':
        addActionLogEntry(`Snapshot refreshed: ${event.nodeCount || 0} nodes`, 'info')
        break
      case 'agent:loop-recovering':
        setAgentStatus('thinking', `Recovering ${event.attempt || ''}`.trim())
        addActionLogEntry(`Recovering from ${event.error?.code || 'error'}: ${event.error?.message || ''}`, 'info')
        break
      case 'agent:loop-actions-planned':
        addActionLogEntry(`Iteration ${event.iteration} planned ${event.actionCount || 0} actions`, 'info')
        break
      case 'agent:loop-completed':
        setAgentStatus(event.status === 'completed' ? '' : 'error', event.status === 'completed' ? 'Completed' : 'Failed')
        addActionLogEntry(`Agent loop ${event.status}: ${event.finalMessage || ''}`, event.status === 'completed' ? 'success' : 'error')
        break
      case 'agent:loop-cancelled':
        setAgentStatus('', 'Stopped')
        addActionLogEntry(`Agent loop stopped: ${event.reason || 'cancelled'}`, 'info')
        break
      case 'agent:started':
        setAgentStatus('running', 'Started')
        addActionLogEntry(`Run started: ${event.runId}`, 'info')
        break
      case 'agent:thinking':
        setAgentStatus('thinking', 'Thinking...')
        break
      case 'agent:actions-planned':
        addActionLogEntry(`Planned ${event.actionCount || event.actions?.length || 0} actions`, 'info')
        break
      case 'agent:action-started':
        addActionLogEntry(`Executing: ${event.actionType} (${event.actionId})`, 'info')
        break
      case 'agent:action-completed':
        addActionLogEntry(
          `${event.result?.status === 'failed' ? 'Failed' : 'Completed'}: ${event.actionType} - ${event.result?.summary || event.result?.error?.message || event.actionId}`,
          event.result?.status === 'failed' ? 'error' : 'success'
        )
        break
      case 'agent:error':
        setAgentStatus('error', 'Error')
        addActionLogEntry(`Error: ${event.error?.message || event.message}`, 'error')
        break
      case 'agent:completed':
        addActionLogEntry(`Run ${event.status}: ${event.successCount}/${event.resultCount} actions succeeded`, event.status === 'completed' ? 'success' : 'error')
        break
      default:
        if (event.type && event.type.startsWith('agent:')) {
          addActionLogEntry(`Event: ${event.type}`, 'info')
        }
    }
  })
}

loadSettings()

safelyUpdateNavigationState()
runAgentButton.disabled = false
