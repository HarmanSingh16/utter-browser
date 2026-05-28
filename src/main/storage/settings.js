const fs = require('node:fs')
const path = require('node:path')

const DEFAULT_SETTINGS = {
  approvalMode: 'auto',
  sidebarOpen: true,
  lastVisitedUrl: 'https://www.google.com'
}

let settingsPath = null
let cachedSettings = { ...DEFAULT_SETTINGS }

function initSettings(app) {
  settingsPath = path.join(app.getPath('userData'), 'settings.json')
  cachedSettings = loadSettings()
  return cachedSettings
}

function loadSettings() {
  if (!settingsPath) return { ...cachedSettings }
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    return sanitizeSettings({ ...DEFAULT_SETTINGS, ...parsed })
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function sanitizeSettings(input) {
  return {
    approvalMode: input.approvalMode === 'manual' ? 'manual' : 'auto',
    sidebarOpen: input.sidebarOpen !== false,
    lastVisitedUrl: typeof input.lastVisitedUrl === 'string' && input.lastVisitedUrl ? input.lastVisitedUrl : DEFAULT_SETTINGS.lastVisitedUrl
  }
}

function getSettings() {
  return { ...cachedSettings }
}

function updateSettings(updates) {
  cachedSettings = sanitizeSettings({ ...cachedSettings, ...(updates || {}) })
  if (settingsPath) {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(settingsPath, JSON.stringify(cachedSettings, null, 2))
  }
  return getSettings()
}

module.exports = { initSettings, getSettings, updateSettings, DEFAULT_SETTINGS }
