const SAFE_ROLES = new Set([
  'button', 'checkbox', 'combobox', 'image', 'link', 'menuitem', 'radio',
  'searchbox', 'slider', 'switch', 'tab', 'textbox', 'text'
])

const TEXT_FIELDS = ['name', 'description', 'alt', 'ariaLabel', 'placeholder', 'clickableText', 'containerText']

function textIncludes(haystack, needle) {
  if (!haystack || !needle) return false
  return String(haystack).toLowerCase().includes(String(needle).toLowerCase())
}

function normalizeRole(role) {
  const lower = String(role || '').toLowerCase()
  if (lower === 'img' || lower === 'graphics-symbol') return 'image'
  if (lower === 'statictext') return 'text'
  return lower
}

function isVisibleNode(node) {
  return node?.isVisible !== false && node?.disabled !== true
}

function nodeText(node) {
  return TEXT_FIELDS.map(field => node?.[field] || '').filter(Boolean).join(' ')
}

function roleMatches(nodeRole, targetRole) {
  if (!targetRole) return true
  return normalizeRole(nodeRole) === normalizeRole(targetRole)
}

function kindMatches(node, kind) {
  if (!kind) return true
  const role = normalizeRole(node.role)
  if (kind === 'first-link') return role === 'link' || Boolean(node.href)
  if (kind === 'first-image') return role === 'image' || node.tagName === 'img' || Boolean(node.src || node.alt)
  if (kind === 'first-result') return role === 'link' && Boolean(node.href)
  if (kind === 'text-field') return role === 'textbox' || role === 'searchbox' || ['input', 'textarea'].includes(node.tagName)
  if (kind === 'submit-control') return role === 'button' || node.tagName === 'button'
  return true
}

function rankNode(node, request) {
  const target = request.target || {}
  let score = 0

  if (request.nodeId && node.id === request.nodeId) score += 100
  if (target.href && node.href && target.href === node.href) score += 90
  if (target.role && roleMatches(node.role, target.role)) score += 50
  if (target.ordinal && (node.ordinal === target.ordinal || node.visibleOrdinal === target.ordinal || node.roleOrdinal === target.ordinal)) score += 80
  if (target.roleOrdinal && node.roleOrdinal === target.roleOrdinal) score += 80
  if (target.kind && kindMatches(node, target.kind)) score += 45
  if (target.text && textIncludes(nodeText(node), target.text)) score += 65
  if (target.nearText && textIncludes(node.containerText || nodeText(node), target.nearText)) score += 30
  if (isVisibleNode(node)) score += 25
  if (node.isInViewport) score += 20
  if (node.isClickable || node.href) score += 20
  if (node.disabled) score -= 100
  if (node.isVisible === false) score -= 50

  if (!request.nodeId && !target.text && !target.href && target.ordinal) {
    const ordinalValue = node.visibleOrdinal || node.roleOrdinal || node.ordinal || 999
    score -= Math.abs(ordinalValue - target.ordinal) * 5
  }

  return score
}

function resolveTarget(snapshot, request = {}) {
  const nodes = Array.isArray(snapshot?.nodes) ? snapshot.nodes : []
  if (nodes.length === 0) {
    return { ok: false, error: { code: 'SNAPSHOT_UNAVAILABLE', message: 'No snapshot nodes are available' } }
  }

  if (request.nodeId) {
    const exact = nodes.find(node => node.id === request.nodeId)
    if (exact && exact.backendNodeId) {
      return { ok: true, node: exact, score: 1000, reason: 'exact-node-id' }
    }
  }

  const candidates = nodes
    .filter(node => !request.target?.role || roleMatches(node.role, request.target.role))
    .filter(node => kindMatches(node, request.target?.kind))
    .filter(node => SAFE_ROLES.has(normalizeRole(node.role)) || node.href || node.isClickable)
    .map(node => ({ node, score: rankNode(node, request) }))
    .filter(candidate => candidate.score > 0)
    .sort((a, b) => b.score - a.score || (a.node.visibleOrdinal || a.node.ordinal || 0) - (b.node.visibleOrdinal || b.node.ordinal || 0))

  if (candidates.length === 0) {
    return {
      ok: false,
      error: {
        code: request.nodeId ? 'SNAPSHOT_STALE' : 'TARGET_NOT_FOUND',
        message: request.nodeId ? `Node ${request.nodeId} is missing or cannot be targeted in the current snapshot` : 'No target candidate matched the requested descriptor'
      }
    }
  }

  const [best, second] = candidates
  if (!request.nodeId && second && best.score < 80 && best.score - second.score < 10) {
    return {
      ok: false,
      error: {
        code: 'TARGET_AMBIGUOUS',
        message: 'Multiple target candidates matched with similar confidence',
        candidates: candidates.slice(0, 5).map(({ node, score }) => ({ id: node.id, role: node.role, name: node.name, href: node.href, score }))
      }
    }
  }

  if (!best.node.backendNodeId) {
    return { ok: false, error: { code: 'TARGET_NOT_ACTIONABLE', message: `Target ${best.node.id} has no backend DOM node` } }
  }

  return { ok: true, node: best.node, score: best.score, reason: 'ranked-target' }
}

function findVerifiedLink(snapshot, action) {
  const nodes = Array.isArray(snapshot?.nodes) ? snapshot.nodes : []
  const url = action.url || action.target?.href
  if (!url) return null
  return nodes.find(node => node.href === url || (action.nodeId && node.id === action.nodeId && node.href === url)) || null
}

module.exports = {
  resolveTarget,
  findVerifiedLink,
  rankNode,
  normalizeRole,
  nodeText
}
