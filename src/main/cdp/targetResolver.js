const session = require('./session')

let nodeToAXMap = new Map()
let axToNodeMap = new Map()

function resolveNode(backendNodeId) {
  return new Promise((resolve, reject) => {
    if (!session.isAttached()) {
      reject(new Error('Debugger not attached'))
      return
    }

    session.sendCommand('DOM.resolveNode', { backendNodeId }).then(result => {
      resolve(result.object || null)
    }).catch(reject)
  })
}

function getBoxModel(backendNodeId) {
  return new Promise((resolve, reject) => {
    if (!session.isAttached()) {
      reject(new Error('Debugger not attached'))
      return
    }

    session.sendCommand('DOM.getBoxModel', { backendNodeId }).then(result => {
      resolve(result.model || null)
    }).catch(reject)
  })
}

function registerNode(internalId, backendNodeId, axNodeId) {
  nodeToAXMap.set(internalId, { backendNodeId, axNodeId })
  axToNodeMap.set(axNodeId, { internalId, backendNodeId })
}

function clearNodeMapping() {
  nodeToAXMap.clear()
  axToNodeMap.clear()
}

function dispatchMouseClick(x, y) {
  return session.sendCommand('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    clickCount: 1
  }).then(() => {
    return session.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1
    })
  })
}

function insertText(text) {
  return session.sendCommand('Input.insertText', { text })
}

function pressKey(key) {
  return session.sendCommand('Input.dispatchKeyEvent', {
    type: 'keyDown',
    text: key,
    key: key
  }).then(() => {
    return session.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      text: key,
      key: key
    })
  })
}

function scroll(x, y) {
  return session.sendCommand('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y,
    deltaX: 0,
    deltaY: y
  })
}

module.exports = {
  resolveNode,
  getBoxModel,
  registerNode,
  clearNodeMapping,
  dispatchMouseClick,
  insertText,
  pressKey,
  scroll
}