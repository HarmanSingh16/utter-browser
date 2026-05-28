const session = require('../cdp/session')
const targetResolver = require('./targetResolver')
const safetyPolicy = require('../safety/policy')

let currentSnapshot = null
let navigateFn = null

function registerNavigator(fn) {
  navigateFn = fn
}

function buildMappings(snapshot) {
  currentSnapshot = snapshot || null

  if (process.env.DEBUG_AGENT === 'true') {
    console.log('[cdpActions] Snapshot mappings refreshed:', {
      nodeCount: currentSnapshot?.nodes?.length || 0,
      nodes: (currentSnapshot?.nodes || []).map(node => ({
        id: node.id,
        role: node.role,
        name: node.name,
        href: node.href,
        backendNodeId: node.backendNodeId,
        axNodeId: node.axNodeId
      }))
    })
  }
}

function findNodeById(nodeId) {
  if (!currentSnapshot?.nodes) return null
  return currentSnapshot.nodes.find(node => node.id === nodeId) || null
}

function makeTargetError(error) {
  const err = new Error(error.message)
  err.code = error.code
  err.details = error
  return err
}

function resolveActionTarget(action) {
  const resolved = targetResolver.resolveTarget(currentSnapshot, action)
  if (!resolved.ok) {
    throw makeTargetError(resolved.error)
  }
  if (!resolved.node.backendNodeId) {
    throw makeTargetError({ code: 'TARGET_NOT_ACTIONABLE', message: `Target ${resolved.node.id} has no backend DOM node` })
  }
  return resolved
}

function getBoxCenter(model) {
  const quad = model?.border || model?.content || model?.padding
  if (!Array.isArray(quad) || quad.length < 8) {
    throw new Error('Box model has no usable quad')
  }

  return {
    x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4,
    y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4
  }
}

async function executeNavigate(url) {
  console.log('[cdpActions] navigate requested:', url)
  if (!navigateFn) {
    throw new Error('Navigator not registered')
  }
  await navigateFn(url)
  return { success: true, url }
}

async function scrollNodeIntoView(backendNodeId) {
  let objectId = null
  try {
    const resolved = await session.sendCommand('DOM.resolveNode', { backendNodeId })
    objectId = resolved.object?.objectId
    if (!objectId) return
    await session.sendCommand('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: 'function () { if (this.scrollIntoView) this.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); }'
    })
  } finally {
    if (objectId) {
      try { await session.sendCommand('Runtime.releaseObject', { objectId }) } catch {}
    }
  }
}

async function dispatchClick(x, y) {
  await session.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await session.sendCommand('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    clickCount: 1
  })
  await session.sendCommand('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    clickCount: 1
  })
}

async function executeClick(action) {
  const { node, reason, score } = resolveActionTarget(action)
  const safety = safetyPolicy.evaluateActionSafety(action, node)
  if (!safety.ok) throw makeTargetError(safety)
  await scrollNodeIntoView(node.backendNodeId)
  const { model } = await session.sendCommand('DOM.getBoxModel', { backendNodeId: node.backendNodeId })
  const { x, y } = getBoxCenter(model)

  if (process.env.DEBUG_AGENT === 'true') {
    console.log('[cdpActions] clicking node:', { nodeId: node.id, role: node.role, name: node.name, href: node.href, x, y, reason, score })
  }
  await dispatchClick(x, y)

  return { success: true, nodeId: node.id, x, y, targetName: node.name, href: node.href, targetReason: reason, targetScore: score }
}

async function executeType(action) {
  const { text, clearFirst } = action
  const { node } = resolveActionTarget(action)
  const safety = safetyPolicy.evaluateActionSafety(action, node)
  if (!safety.ok) throw makeTargetError(safety)

  if (node.inputType === 'password' || node.type === 'password') {
    const err = new Error(`Refusing to type into password field ${node.id}`)
    err.code = 'SAFETY_BLOCKED'
    throw err
  }

  await scrollNodeIntoView(node.backendNodeId)
  const { model } = await session.sendCommand('DOM.getBoxModel', { backendNodeId: node.backendNodeId })
  const { x, y } = getBoxCenter(model)

  await dispatchClick(x, y)

  await session.sendCommand('DOM.focus', { backendNodeId: node.backendNodeId })

  if (clearFirst) {
    await session.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'a',
      code: 'KeyA',
      text: 'a',
      modifiers: 2
    })
    await session.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'a',
      code: 'KeyA',
      modifiers: 2
    })
    await session.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    await session.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  }

  await session.sendCommand('Input.insertText', { text })
  return { success: true, nodeId: node.id, textLength: text.length }
}

async function executeOpenLink(action) {
  const verified = targetResolver.findVerifiedLink(currentSnapshot, action)
  if (!verified && action.url) {
    throw makeTargetError({ code: 'OPEN_LINK_UNVERIFIED', message: `URL was not verified in the current snapshot: ${action.url}` })
  }

  const clickAction = { ...action, nodeId: action.nodeId || verified?.id, target: action.target || { href: action.url, role: 'link' } }
  try {
    const clickResult = await executeClick(clickAction)
    return { ...clickResult, openedBy: 'click', url: verified?.href || action.url }
  } catch (err) {
    const url = verified?.href || action.url
    if (!url || !navigateFn) throw err
    await navigateFn(url)
    return { success: true, openedBy: 'navigate-fallback', url, nodeId: verified?.id }
  }
}

async function executePressKey(key) {
  await session.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key })
  await session.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key })
  return { success: true, key }
}

async function executeScroll(direction, amount) {
  const deltaX = direction === 'left' ? -amount : direction === 'right' ? amount : 0
  const deltaY = direction === 'up' ? -amount : direction === 'down' ? amount : 0

  await session.sendCommand('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: 300,
    y: 300,
    deltaX,
    deltaY
  })

  return { success: true, direction, amount }
}

function executeWait(ms) {
  return new Promise(resolve => setTimeout(() => resolve({ success: true, ms }), ms))
}

async function executeAction(action) {
  switch (action.type) {
    case 'navigate':
      return executeNavigate(action.url)
    case 'openLink':
      return executeOpenLink(action)
    case 'click':
      return executeClick(action)
    case 'type':
      return executeType(action)
    case 'pressKey':
      return executePressKey(action.key)
    case 'scroll':
      return executeScroll(action.direction, action.amount)
    case 'wait':
      return executeWait(action.ms)
    case 'done':
      return { success: true }
    default:
      throw new Error(`Unknown action type: ${action.type}`)
  }
}

module.exports = {
  buildMappings,
  findNodeById,
  registerNavigator,
  executeAction
}
