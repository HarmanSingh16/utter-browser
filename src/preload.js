const { contextBridge, ipcRenderer } = require('electron')

const ALLOWED_EVENTS = new Set([
  'agent:started',
  'agent:thinking',
  'agent:actions-planned',
  'agent:action-started',
  'agent:action-completed',
  'agent:error',
  'agent:completed',
  'agent:loop-started',
  'agent:loop-iteration-started',
  'agent:loop-snapshot-refreshed',
  'agent:loop-actions-planned',
  'agent:loop-iteration-completed',
  'agent:loop-recovering',
  'agent:loop-completed',
  'agent:loop-cancelled'
])

contextBridge.exposeInMainWorld('browser', {
  getState: () => ipcRenderer.invoke('browser:getState'),
  onStateUpdate: () => ipcRenderer.invoke('browser:onStateUpdate'),
  updateState: (updates) => ipcRenderer.send('browser:updateState', updates),
  onStateChanged: (callback) => {
    ipcRenderer.on('browser:stateChanged', (event, state) => callback(state))
  },
  readyForDebugger: (webContentsId) => {
    ipcRenderer.send('browser:ready-for-debugger', webContentsId)
  }
})

contextBridge.exposeInMainWorld('settings', {
  get: () => ipcRenderer.invoke('settings:get'),
  update: (updates) => ipcRenderer.invoke('settings:update', updates)
})

contextBridge.exposeInMainWorld('agent', {
  getPageSnapshot: () => ipcRenderer.invoke('agent:getPageSnapshot'),
  runInstruction: (instruction, snapshot) => ipcRenderer.invoke('agent:runInstruction', instruction, snapshot),
  runLoop: (instruction, snapshot, options) => ipcRenderer.invoke('agent:runLoop', instruction, snapshot, options),
  getLastPlan: () => ipcRenderer.invoke('agent:getLastPlan'),
  getLoopStatus: () => ipcRenderer.invoke('agent:getLoopStatus'),
  validateActions: (actions) => ipcRenderer.invoke('agent:validate-actions', actions),
  executeActionArray: (actions, snapshot, options) => ipcRenderer.invoke('agent:execute-actions', actions, snapshot, options),
  executePlannedActions: (snapshot) => ipcRenderer.invoke('agent:executePlannedActions', snapshot),
  getActionHistory: () => ipcRenderer.invoke('agent:getActionHistory'),
  cancelRun: (runId) => ipcRenderer.invoke('agent:cancel-run', runId),
  stop: () => ipcRenderer.invoke('agent:stop'),
  onAgentEvent: (callback) => {
    const handler = (event, data) => {
      if (data && data.type && ALLOWED_EVENTS.has(data.type)) {
        callback(data)
      }
    }
    ipcRenderer.on('agent:event', handler)
    return () => {
      ipcRenderer.removeListener('agent:event', handler)
    }
  }
})
