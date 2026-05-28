const ACTION_TYPES = {
  NAVIGATE: 'navigate',
  OPEN_LINK: 'openLink',
  CLICK: 'click',
  TYPE: 'type',
  PRESS_KEY: 'pressKey',
  SCROLL: 'scroll',
  WAIT: 'wait',
  DONE: 'done'
}

const REQUIRED_FIELDS = {
  [ACTION_TYPES.NAVIGATE]: ['url'],
  [ACTION_TYPES.OPEN_LINK]: [],
  [ACTION_TYPES.CLICK]: [],
  [ACTION_TYPES.TYPE]: ['text'],
  [ACTION_TYPES.PRESS_KEY]: ['key'],
  [ACTION_TYPES.SCROLL]: ['direction'],
  [ACTION_TYPES.WAIT]: ['ms'],
  [ACTION_TYPES.DONE]: []
}

const VALID_DIRECTIONS = new Set(['up', 'down', 'left', 'right'])
const VALID_KEYS_LIST = new Set([
  'Enter', 'Escape', 'Tab', 'Backspace', 'Delete',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'PageUp', 'PageDown', 'Space'
])
const VALID_KEYS_BY_LOWER = new Map([...VALID_KEYS_LIST].map(key => [key.toLowerCase(), key]))

const ALLOWED_URL_SCHEMES = new Set(['http:', 'https:', 'file:', 'about:'])
const DISALLOWED_URL_SCHEMES = new Set(['javascript:', 'data:', 'shell:', 'ws:', 'wss:'])
const MAX_ACTIONS = 20
const MAX_TYPE_LENGTH = 2000
const MAX_WAIT_MS = 10000
const MAX_SCROLL_AMOUNT = 3000
const MAX_MESSAGE_LENGTH = 500
const NODE_ID_PATTERN = /^n\d+$/
const MAX_TARGET_TEXT_LENGTH = 200
const VALID_TARGET_KINDS = new Set(['first-link', 'first-image', 'first-result', 'named-control', 'text-field', 'submit-control'])
const VALID_TARGET_ROLES = new Set(['button', 'checkbox', 'combobox', 'image', 'link', 'menuitem', 'radio', 'searchbox', 'slider', 'switch', 'tab', 'textbox', 'text'])

const DANGEROUS_FIELD_NAMES = new Set([
  'script', 'javascript', 'code', 'command', 'shell', 'eval', 'function', 'selector', 'xpath', 'query',
  '__proto__', 'constructor', 'prototype'
])

function normalizeActionType(type) {
  if (typeof type !== 'string') return null
  const cleaned = type.trim().toLowerCase()
  if (cleaned === 'presskey') return ACTION_TYPES.PRESS_KEY
  return Object.values(ACTION_TYPES).find(t => t.toLowerCase() === cleaned) || null
}

function normalizeWebUrl(url) {
  const normalized = normalizeUrl(url)
  if (!normalized) return null
  try {
    const parsed = new URL(normalized)
    if (!['http:', 'https:'].includes(parsed.protocol)) return null
    return parsed.toString()
  } catch {
    return null
  }
}

function validateNodeId(nodeId, required = false) {
  if (!nodeId) {
    return required ? `Missing required nodeId` : null
  }
  if (typeof nodeId !== 'string' || !NODE_ID_PATTERN.test(nodeId)) {
    return `Invalid nodeId format: ${nodeId}`
  }
  return null
}

function validateTarget(target) {
  if (target === undefined || target === null) return { ok: true, target: undefined }
  if (typeof target !== 'object' || Array.isArray(target)) {
    return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'target must be a plain object' }] }
  }
  if (hasDangerousFields(target)) {
    return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'target contains forbidden fields' }] }
  }

  const normalized = {}
  if (target.role !== undefined) {
    const role = String(target.role).trim().toLowerCase()
    if (!VALID_TARGET_ROLES.has(role)) return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `Invalid target.role: ${target.role}` }] }
    normalized.role = role
  }
  if (target.kind !== undefined) {
    const kind = String(target.kind).trim().toLowerCase()
    if (!VALID_TARGET_KINDS.has(kind)) return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `Invalid target.kind: ${target.kind}` }] }
    normalized.kind = kind
  }
  for (const field of ['text', 'nearText']) {
    if (target[field] !== undefined) {
      if (typeof target[field] !== 'string') return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `target.${field} must be a string` }] }
      normalized[field] = target[field].trim().substring(0, MAX_TARGET_TEXT_LENGTH)
    }
  }
  if (target.href !== undefined) {
    const href = normalizeWebUrl(target.href)
    if (!href) return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `Invalid target.href: ${target.href}` }] }
    normalized.href = href
  }
  for (const field of ['ordinal', 'roleOrdinal']) {
    if (target[field] !== undefined) {
      const value = Number(target[field])
      if (!Number.isInteger(value) || value < 1 || value > 100) return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `target.${field} must be an integer from 1 to 100` }] }
      normalized[field] = value
    }
  }

  return { ok: true, target: normalized }
}

function hasDangerousFields(action) {
  for (const key of Object.keys(action)) {
    if (DANGEROUS_FIELD_NAMES.has(key.toLowerCase())) return true
  }
  return false
}

function normalizeUrl(url) {
  if (!url || typeof url !== 'string') return null

  const trimmed = url.trim()
  if (!trimmed) return null

  const schemeMatch = trimmed.match(/^[a-zA-Z][a-zA-Z\d+.-]*:/)
  if (schemeMatch) {
    const scheme = schemeMatch[0].toLowerCase()
    if (DISALLOWED_URL_SCHEMES.has(scheme)) return null
    if (!ALLOWED_URL_SCHEMES.has(scheme)) return null
    if (scheme === 'about:' && trimmed.toLowerCase() !== 'about:blank') return null
    return trimmed
  }

  if (trimmed.includes('.') && !trimmed.includes(' ')) {
    return `https://${trimmed}`
  }

  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
}

function sanitizeText(text) {
  if (!text || typeof text !== 'string') return ''
  return text.substring(0, MAX_TYPE_LENGTH)
}

function normalizeModelAction(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return action

  const normalized = { ...action }
  const type = normalizeActionType(normalized.type)

  if (type === ACTION_TYPES.TYPE && normalized.text === undefined && normalized.value !== undefined) {
    normalized.text = String(normalized.value)
  }

  if ((type === ACTION_TYPES.TYPE || type === ACTION_TYPES.CLICK) && !normalized.nodeId && !normalized.target && typeof normalized.field === 'string') {
    normalized.target = {
      kind: type === ACTION_TYPES.TYPE ? 'text-field' : 'named-control',
      text: normalized.field
    }
  }

  if (type === ACTION_TYPES.PRESS_KEY && typeof normalized.key === 'string') {
    normalized.key = VALID_KEYS_BY_LOWER.get(normalized.key.trim().toLowerCase()) || normalized.key.trim()
  }

  if (type === ACTION_TYPES.WAIT && normalized.ms === undefined && normalized.milliseconds !== undefined) {
    normalized.ms = normalized.milliseconds
  }

  return normalized
}

function validateAction(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'Action must be a plain object' }] }
  }

  if (hasDangerousFields(action)) {
    return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'Action contains forbidden fields' }] }
  }

  action = normalizeModelAction(action)

  const type = action.type
  if (!type || typeof type !== 'string') {
    return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'Action must have a type string' }] }
  }

  const normalizedType = normalizeActionType(type)
  if (!normalizedType) {
    return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `Unknown action type: ${type}` }] }
  }

  const required = REQUIRED_FIELDS[normalizedType]
  if (required) {
    for (const field of required) {
      if (action[field] === undefined || action[field] === null) {
        return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `Missing required field: ${field}` }] }
      }
    }
  }

  let normalizedAction = { ...action, type: normalizedType }

  if (normalizedType === ACTION_TYPES.NAVIGATE) {
    const normalizedUrl = normalizeUrl(action.url)
    if (!normalizedUrl) {
      return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `Invalid or disallowed URL: ${action.url}` }] }
    }
    normalizedAction.url = normalizedUrl
  }

  const targetValidation = validateTarget(action.target)
  if (!targetValidation.ok) return targetValidation
  if (targetValidation.target) normalizedAction.target = targetValidation.target

  if (normalizedType === ACTION_TYPES.OPEN_LINK) {
    const nodeErr = validateNodeId(action.nodeId, false)
    if (nodeErr) return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: nodeErr }] }
    if (action.nodeId) normalizedAction.nodeId = action.nodeId
    const url = action.url ? normalizeWebUrl(action.url) : targetValidation.target?.href
    if (!url && !targetValidation.target) return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'openLink requires url, nodeId, or target' }] }
    if (url) normalizedAction.url = url
  }

  if (normalizedType === ACTION_TYPES.CLICK) {
    const nodeErr = validateNodeId(action.nodeId, !targetValidation.target)
    if (nodeErr) return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: nodeErr }] }
  }

  if (normalizedType === ACTION_TYPES.TYPE) {
    const nodeErr = validateNodeId(action.nodeId, !targetValidation.target)
    if (nodeErr) return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: nodeErr }] }
    if (typeof action.text !== 'string') {
      return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'type.text must be a string' }] }
    }
    if (action.clearFirst !== undefined && typeof action.clearFirst !== 'boolean') {
      return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'type.clearFirst must be a boolean' }] }
    }
    normalizedAction.text = sanitizeText(action.text)
    normalizedAction.clearFirst = Boolean(action.clearFirst)
  }

  if (normalizedType === ACTION_TYPES.PRESS_KEY) {
    if (!VALID_KEYS_LIST.has(action.key)) {
      return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `Invalid key: ${action.key}` }] }
    }
  }

  if (normalizedType === ACTION_TYPES.SCROLL) {
    const direction = (action.direction || 'down').toLowerCase()
    if (!VALID_DIRECTIONS.has(direction)) {
      return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `Invalid scroll direction: ${action.direction}` }] }
    }
    const amount = Math.abs(Number(action.amount) || 600)
    normalizedAction.direction = direction
    normalizedAction.amount = Math.min(amount, MAX_SCROLL_AMOUNT)
  }

  if (normalizedType === ACTION_TYPES.WAIT) {
    const ms = Math.max(0, Math.min(Number(action.ms) || 1000, MAX_WAIT_MS))
    normalizedAction.ms = Math.round(ms)
  }

  if (normalizedType === ACTION_TYPES.DONE) {
    if (action.message && typeof action.message === 'string') {
      normalizedAction.message = action.message.substring(0, MAX_MESSAGE_LENGTH)
    }
  }

  return { ok: true, action: normalizedAction }
}

function validateActionArray(input) {
  if (!input) {
    return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'Input is required' }] }
  }

  let actions = input
  if (typeof input === 'object' && !Array.isArray(input) && Array.isArray(input.actions)) {
    actions = input.actions
  }

  if (!Array.isArray(actions)) {
    return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'Actions must be an array' }] }
  }

  if (actions.length === 0) {
    return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: 'Empty action array' }] }
  }

  if (actions.length > MAX_ACTIONS) {
    return { ok: false, errors: [{ code: 'VALIDATION_ERROR', message: `Too many actions: ${actions.length} (max ${MAX_ACTIONS})` }] }
  }

  const validated = []
  const allErrors = []

  for (let i = 0; i < actions.length; i++) {
    const result = validateAction(actions[i])
    if (!result.ok) {
      for (const err of result.errors) {
        allErrors.push({ index: i, ...err })
      }
    } else {
      validated.push(result.action)
    }
  }

  if (allErrors.length > 0) {
    return { ok: false, errors: allErrors }
  }

  for (let i = 0; i < validated.length; i++) {
    if (!validated[i].id) {
      validated[i].id = `a${i + 1}`
    }
  }

  return { ok: true, actions: validated }
}

module.exports = {
  ACTION_TYPES,
  validateAction,
  validateActionArray,
  normalizeUrl,
  sanitizeText
}
