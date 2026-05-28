let attached = false
let debugger_ = null
let targetWebContentsId = null

function isAttached() {
  return attached && debugger_
}

function getTargetWebContentsId() {
  return targetWebContentsId
}

async function attach(webContents) {
  if (!webContents || webContents.isDestroyed()) {
    throw new Error('Cannot attach debugger: webContents is unavailable')
  }

  const nextDebugger = webContents.debugger
  const nextId = webContents.id

  if (attached && debugger_ && targetWebContentsId === nextId) {
    return { debugger: debugger_, webContentsId: targetWebContentsId }
  }

  if (attached && debugger_) {
    await detach()
  }

  debugger_ = nextDebugger
  targetWebContentsId = nextId

  debugger_.once('detach', () => {
    attached = false
    debugger_ = null
    targetWebContentsId = null
  })

  try {
    if (!debugger_.isAttached()) {
      await debugger_.attach('1.3')
    }

     await debugger_.sendCommand('DOM.enable')
     await debugger_.sendCommand('Accessibility.enable')
     await debugger_.sendCommand('Runtime.enable')
     await debugger_.sendCommand('Page.enable')

    attached = true
    return { debugger: debugger_, webContentsId: targetWebContentsId }
  } catch (err) {
    attached = false
    debugger_ = null
    targetWebContentsId = null
    throw err
  }
}

async function detach() {
  if (!debugger_) {
    attached = false
    targetWebContentsId = null
    return
  }

  const activeDebugger = debugger_

  attached = false
  debugger_ = null
  targetWebContentsId = null

  if (activeDebugger.isAttached()) {
    try {
      await activeDebugger.detach()
    } catch (err) {
      // Ignore detach failures during navigation/teardown.
    }
  }
}

async function sendCommand(method, params = {}) {
  if (!attached || !debugger_) {
    throw new Error('Debugger not attached')
  }

  return debugger_.sendCommand(method, params)
}

module.exports = {
  isAttached,
  getTargetWebContentsId,
  attach,
  detach,
  sendCommand
}
