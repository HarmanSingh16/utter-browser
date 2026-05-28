const session = require('./session')

const MAX_NODES = 700
const MAX_TEXT_LENGTH = 200
const MAX_TOTAL_CHARS = 100000
const ACTIONABLE_ROLES = new Set([
  'button',
  'checkbox',
  'combobox',
  'link',
  'menuitem',
  'radio',
  'searchbox',
  'slider',
  'switch',
  'tab',
  'textbox',
  'image',
  'img',
  'graphics-symbol'
])

function getFullAXTree() {
  return new Promise((resolve, reject) => {
    if (!session.isAttached()) {
      reject(new Error('Debugger not attached'))
      return
    }

    session.sendCommand('Accessibility.getFullAXTree').then(result => {
      console.log('[CDP] Raw AX tree received:', result.nodes?.length || 0, 'nodes')
      if (process.env.DEBUG_AGENT === 'true') {
        console.log('[CDP] AX tree:', JSON.stringify(result.nodes, null, 2))
      }
      resolve(result.nodes || [])
    }).catch(reject)
  })
}

async function getElementMetadata(backendNodeId) {
  if (!backendNodeId || !session.isAttached()) return null

  let objectId = null
  try {
    const resolved = await session.sendCommand('DOM.resolveNode', { backendNodeId })
    objectId = resolved.object?.objectId
    if (!objectId) return null

    const result = await session.sendCommand('Runtime.callFunctionOn', {
      objectId,
      returnByValue: true,
      functionDeclaration: `function () {
        const el = this
        const attr = name => el.getAttribute && el.getAttribute(name)
        const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null
        const style = window.getComputedStyle ? window.getComputedStyle(el) : null
        const tagName = el.tagName ? el.tagName.toLowerCase() : ''
        const clickableSelector = 'a[href],button,input,textarea,select,[role="button"],[role="link"],[onclick],[tabindex]'
        const clickableAncestor = el.closest ? el.closest(clickableSelector) : null
        const anchor = el.closest ? el.closest('a[href]') : null
        const parentTextEl = el.closest ? el.closest('article,li,[role="article"],[role="listitem"],.result,.card') : null
        const visible = !!rect && rect.width > 0 && rect.height > 0 && style && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
        const inViewport = !!rect && rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth
        return {
          tagName,
          href: anchor ? anchor.href : (tagName === 'a' ? el.href : attr('href')),
          src: tagName === 'img' ? el.currentSrc || el.src || attr('src') : attr('src'),
          alt: attr('alt') || '',
          titleAttr: attr('title') || '',
          ariaLabel: attr('aria-label') || '',
          placeholder: attr('placeholder') || '',
          inputType: tagName === 'input' ? (el.type || attr('type') || '') : (attr('type') || ''),
          roleAttr: attr('role') || '',
          bounds: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
          isVisible: visible,
          isInViewport: inViewport,
          isClickable: !!clickableAncestor || (style && style.cursor === 'pointer'),
          clickableTagName: clickableAncestor && clickableAncestor.tagName ? clickableAncestor.tagName.toLowerCase() : '',
          clickableText: clickableAncestor ? (clickableAncestor.innerText || clickableAncestor.getAttribute('aria-label') || '').trim().slice(0, 300) : '',
          containerText: parentTextEl ? (parentTextEl.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 300) : '',
          viewport: { width: window.innerWidth, height: window.innerHeight }
        }
      }`
    })

    return result.result?.value || null
  } catch (err) {
    if (process.env.DEBUG_AGENT === 'true') {
      console.warn('[CDP] Element metadata failed:', backendNodeId, err.message)
    }
    return null
  } finally {
    if (objectId) {
      try {
        await session.sendCommand('Runtime.releaseObject', { objectId })
      } catch {}
    }
  }
}

async function normalizeAXTree(nodes, url = '', title = '') {
  const normalized = []
  let totalChars = 0
  const roleCounts = new Map()
  let visibleOrdinal = 0

  for (const node of nodes) {
    if (normalized.length >= MAX_NODES) break
    if (totalChars >= MAX_TOTAL_CHARS) break

    const role = getRole(node)
    const metadata = await getElementMetadata(node.backendDOMNodeId)
    if (shouldSkipNode(role, node, metadata)) continue

    const name = truncateText(getName(node), MAX_TEXT_LENGTH)
    const value = truncateText(getValue(node), MAX_TEXT_LENGTH)
    const description = truncateText(getDescription(node), MAX_TEXT_LENGTH)

    const states = getStates(node)
    const properties = getProperties(node)
    const normalizedRole = normalizeRole(role, metadata)
    const nextRoleCount = (roleCounts.get(normalizedRole) || 0) + 1
    roleCounts.set(normalizedRole, nextRoleCount)
    if (metadata?.isVisible !== false) visibleOrdinal++

    const normalizedNode = {
      id: `n${normalized.length + 1}`,
      ordinal: normalized.length + 1,
      roleOrdinal: nextRoleCount,
      visibleOrdinal: metadata?.isVisible === false ? null : visibleOrdinal,
      axNodeId: node.nodeId,
      backendNodeId: node.backendDOMNodeId,
      role: normalizedRole,
      name,
      value,
      description,
      states,
      disabled: properties.includes('disabled'),
      focused: properties.includes('focused'),
      ...(metadata ? normalizeMetadata(metadata) : {})
    }

    const serialized = JSON.stringify(normalizedNode)
    if (totalChars + serialized.length > MAX_TOTAL_CHARS) break

    normalized.push(normalizedNode)
    totalChars += serialized.length
  }

  return {
    url,
    title,
    nodes: normalized,
    nodeCount: normalized.length,
    totalRawNodes: nodes.length,
    truncated: normalized.length >= MAX_NODES || totalChars >= MAX_TOTAL_CHARS
  }
}

function normalizeMetadata(metadata) {
  const href = sanitizeUrl(metadata.href, true)
  const src = sanitizeUrl(metadata.src, false)
  return {
    tagName: truncateText(metadata.tagName || '', 40),
    inputType: truncateText(metadata.inputType || '', 40),
    href,
    src,
    alt: truncateText(metadata.alt || '', MAX_TEXT_LENGTH),
    titleAttr: truncateText(metadata.titleAttr || '', MAX_TEXT_LENGTH),
    ariaLabel: truncateText(metadata.ariaLabel || '', MAX_TEXT_LENGTH),
    placeholder: truncateText(metadata.placeholder || '', MAX_TEXT_LENGTH),
    bounds: normalizeBounds(metadata.bounds),
    isVisible: Boolean(metadata.isVisible),
    isInViewport: Boolean(metadata.isInViewport),
    isClickable: Boolean(metadata.isClickable),
    clickableTagName: truncateText(metadata.clickableTagName || '', 40),
    clickableText: truncateText(metadata.clickableText || '', 300),
    containerText: truncateText(metadata.containerText || '', 300),
    viewport: metadata.viewport || null
  }
}

function normalizeBounds(bounds) {
  if (!bounds) return null
  return {
    x: Math.round(Number(bounds.x) || 0),
    y: Math.round(Number(bounds.y) || 0),
    width: Math.round(Number(bounds.width) || 0),
    height: Math.round(Number(bounds.height) || 0)
  }
}

function sanitizeUrl(value, keepQuery) {
  if (!value || typeof value !== 'string') return ''
  try {
    const url = new URL(value)
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return ''
    if (!keepQuery) {
      url.search = ''
      url.hash = ''
    }
    return truncateText(url.toString(), 500)
  } catch {
    return ''
  }
}

function normalizeRole(role, metadata) {
  const lower = String(role || '').toLowerCase()
  if (lower === 'img' || lower === 'graphics-symbol') return 'image'
  if (lower === 'statictext') return 'text'
  if (metadata?.tagName === 'img') return 'image'
  if (metadata?.tagName === 'a') return 'link'
  return role
}

function getRole(node) {
  if (!node.role) return 'unknown'
  return node.role.value || 'unknown'
}

function getName(node) {
  if (!node.name) return ''
  return node.name.value || ''
}

function getValue(node) {
  if (!node.value) return ''
  return node.value.value || ''
}

function getDescription(node) {
  if (!node.description) return ''
  return node.description.value || ''
}

function getStates(node) {
  if (!node.states) return []
  return node.states.map(s => s.value || s).filter(Boolean)
}

function getProperties(node) {
  if (!node.properties) return []
  return node.properties.map(p => p.name || p).filter(Boolean)
}

function shouldSkipNode(role, node, metadata) {
  if (role === 'unknown') return true

  const name = getName(node)
  const value = getValue(node)
  const description = getDescription(node)
  const normalizedRole = normalizeRole(role, metadata)
  const hasDomContext = Boolean(metadata?.href || metadata?.src || metadata?.alt || metadata?.ariaLabel || metadata?.placeholder || metadata?.containerText)

  if (!name.trim() && !value.trim() && !description.trim() && !ACTIONABLE_ROLES.has(normalizedRole) && !hasDomContext) {
    return true
  }

  if (normalizedRole === 'text') {
    const parentRole = node.parentRole?.value || node.parentRole
    if (!metadata?.isClickable && parentRole !== 'description' && parentRole !== 'caption' && parentRole !== 'label') {
      return true
    }
  }

  return false
}

function truncateText(text, maxLength) {
  if (!text) return ''
  text = String(text)
  if (text.length <= maxLength) return text
  return text.substring(0, maxLength - 3) + '...'
}

module.exports = {
  getFullAXTree,
  normalizeAXTree,
  getElementMetadata
}
