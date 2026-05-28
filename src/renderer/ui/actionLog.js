function createActionLog(container) {
  const log = document.createElement('div')
  log.className = 'action-log'
  return log
}

function addEntry(logEl, message, type = 'info') {
  const entry = document.createElement('div')
  entry.className = `action-log-entry ${type}`
  entry.textContent = message
  logEl.insertBefore(entry, logEl.firstChild)
}

function clearLog(logEl) {
  logEl.innerHTML = ''
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createActionLog, addEntry, clearLog }
}