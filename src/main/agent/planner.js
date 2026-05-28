const schema = require('./schema')
const { completeJson } = require('./providers/minimax')

const SENSITIVE_NAMES = new Set([
  'password', 'passwd', 'pwd', 'secret', 'token', 'auth', 'credential',
  'otp', 'one-time', 'pin', 'cvv', 'card verification'
])

const SENSITIVE_ROLES = new Set([
  'password', 'secret', 'token'
])

const DEBUG_PLANNER = process.env.DEBUG_AGENT === 'true' || process.env.DEBUG_PLANNER === 'true'

function previewNode(node) {
  return {
    id: node.id,
    role: node.role,
    ordinal: node.ordinal,
    roleOrdinal: node.roleOrdinal,
    visibleOrdinal: node.visibleOrdinal,
    name: node.name,
    value: node.value,
    description: node.description,
    tagName: node.tagName,
    inputType: node.inputType,
    href: node.href,
    alt: node.alt,
    ariaLabel: node.ariaLabel,
    placeholder: node.placeholder,
    isVisible: node.isVisible,
    isInViewport: node.isInViewport,
    isClickable: node.isClickable,
    clickableText: node.clickableText,
    containerText: node.containerText
  }
}

function getPlannerDiagnostics(sanitized) {
  const nodes = Array.isArray(sanitized?.nodes) ? sanitized.nodes : []
  const isSearchField = node => {
    const role = String(node.role || '').toLowerCase()
    const tagName = String(node.tagName || '').toLowerCase()
    const text = [node.name, node.description, node.ariaLabel, node.placeholder, node.containerText]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()

    return role === 'searchbox' ||
      role === 'textbox' ||
      tagName === 'textarea' ||
      (tagName === 'input' && node.inputType !== 'password') ||
      text.includes('search')
  }

  const isSubmitLike = node => {
    const role = String(node.role || '').toLowerCase()
    const text = [node.name, node.description, node.ariaLabel, node.clickableText, node.containerText]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()

    return (role === 'button' || node.isClickable) && /\b(search|submit|go|continue|next)\b/.test(text)
  }

  return {
    url: sanitized?.url || '',
    title: sanitized?.title || '',
    nodeCount: sanitized?.nodeCount || 0,
    searchFields: nodes.filter(isSearchField).slice(0, 12).map(previewNode),
    submitLikeControls: nodes.filter(isSubmitLike).slice(0, 12).map(previewNode),
    visibleLinks: nodes
      .filter(node => node.href && node.isVisible !== false)
      .slice(0, 30)
      .map(previewNode),
    visibleClickableNodes: nodes
      .filter(node => node.isClickable && node.isVisible !== false)
      .slice(0, 30)
      .map(previewNode)
  }
}

function debugLogPlanner(label, payload) {
  if (!DEBUG_PLANNER) return
  try {
    console.log(`[planner-debug] ${label}:`, JSON.stringify(payload, null, 2))
  } catch (err) {
    console.log(`[planner-debug] ${label}:`, payload)
  }
}

function sanitizeSnapshotForPlanner(snapshot) {
  if (!snapshot || !snapshot.nodes) return null

  const maxNodes = 200

  const prioritized = snapshot.nodes.slice().sort((a, b) => {
    const ap = (a.isVisible !== false ? 0 : 100) + (a.isClickable || a.href ? 0 : 20) + (a.visibleOrdinal || a.ordinal || 999)
    const bp = (b.isVisible !== false ? 0 : 100) + (b.isClickable || b.href ? 0 : 20) + (b.visibleOrdinal || b.ordinal || 999)
    return ap - bp
  })

  const sanitizedNodes = prioritized.slice(0, maxNodes).map(node => {
    const name = node.name || ''
    const value = node.value || ''
    const role = node.role || ''

    const lowerName = name.toLowerCase()
    const isSensitive = Array.from(SENSITIVE_NAMES).some(s => lowerName.includes(s)) ||
                        SENSITIVE_ROLES.has(role.toLowerCase())

    let safeValue = value
    if (isSensitive && value) {
      safeValue = '[redacted]'
    }

    return {
      id: node.id,
      role,
      ordinal: node.ordinal,
      roleOrdinal: node.roleOrdinal,
      visibleOrdinal: node.visibleOrdinal,
      name: name.substring(0, 200),
      value: safeValue ? safeValue.substring(0, 200) : '',
      description: node.description ? node.description.substring(0, 200) : '',
      disabled: Boolean(node.disabled),
      focused: Boolean(node.focused),
      states: Array.isArray(node.states) ? node.states.slice(0, 20) : [],
      tagName: node.tagName || '',
      inputType: node.inputType || '',
      href: node.href || '',
      alt: node.alt || '',
      ariaLabel: node.ariaLabel || '',
      placeholder: node.placeholder || '',
      bounds: node.bounds || null,
      isVisible: node.isVisible !== false,
      isInViewport: Boolean(node.isInViewport),
      isClickable: Boolean(node.isClickable || node.href),
      clickableText: node.clickableText || '',
      containerText: node.containerText || ''
    }
  })

  return {
    url: snapshot.url || '',
    title: snapshot.title || '',
    nodeCount: sanitizedNodes.length,
    nodes: sanitizedNodes
  }
}

function extractJsonFromText(text) {
  if (!text || typeof text !== 'string') return null

  const trimmed = text.trim()

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed)
    } catch {}
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim())
    } catch {}
  }

  for (let jsonStart = 0; jsonStart < trimmed.length; jsonStart++) {
    const startChar = trimmed[jsonStart]
    if (startChar !== '{' && startChar !== '[') continue

    const candidate = trimmed.substring(jsonStart)
    const end = findJsonEnd(candidate)
    if (end === -1) continue

    try {
      return JSON.parse(candidate.substring(0, end + 1))
    } catch {}
  }

  return null
}

function findJsonEnd(str) {
  let depth = 0
  let inString = false
  let escape = false

  for (let i = 0; i < str.length; i++) {
    const ch = str[i]

    if (inString) {
      if (escape) {
        escape = false
      } else if (ch === '\\') {
        escape = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }

    if (ch === '"') {
      inString = true
      continue
    }

    if (ch === '{' || ch === '[') {
      depth++
    } else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) return i
    }
  }

  return -1
}

const SYSTEM_PROMPT = `You are the planning harness for Utter Browser, an Electron browser automation app.
Your job is to convert a user's natural-language browser task into the next safe, executable browser actions.

Operating context:
- You run inside an iterative loop. Each call receives the original user instruction, the current page URL/title, optional previous iteration history, optional previous error, and a semantic accessibility-style page snapshot.
- The executor can only perform the action objects listed below. It cannot interpret explanations, hidden reasoning, CSS selectors, XPath, JavaScript, or invented element references.
- The snapshot is the only source of truth for clickable/typeable elements. Node IDs are ephemeral and valid only for the CURRENT snapshot.

Output contract:
- Produce only one valid JSON object and nothing else.
- The JSON shape must be exactly { "actions": [...] }.
- Do not include Markdown, comments, prose, code fences, reasoning, or extra top-level keys.
- Prefer a short next step over a long plan. The app will call you again after actions run.

Allowed action types:
- { "type": "navigate", "url": "https://example.com" }
- { "type": "openLink", "nodeId": "n12", "url": "https://example.com", "target": { "kind": "first-link", "role": "link", "ordinal": 1 } }
- { "type": "click", "nodeId": "n42" }
- { "type": "click", "nodeId": "n42", "target": { "kind": "first-image", "role": "image", "ordinal": 1 } }
- { "type": "type", "nodeId": "n3", "text": "search term", "clearFirst": true }
- { "type": "pressKey", "key": "Enter" }
- { "type": "scroll", "direction": "down", "amount": 600 }
- { "type": "wait", "ms": 1000 }
- { "type": "done", "message": "Task completed." }

Planning rules:
1. Plan only the next small batch of actions needed from the CURRENT page state.
2. Use only node IDs that appear in the CURRENT snapshot. Never reuse a node ID from memory after navigation, scrolling, or page changes unless it still appears in the CURRENT snapshot.
3. Match elements by role, name, value, description, focused state, disabled state, and surrounding task intent. Prefer semantically clear controls over ambiguous controls.
4. If a required element is not visible in the snapshot, first try a reasonable scroll or wait when that could reveal it. If it still cannot be located from the current state, finish with done and explain the blocker briefly in the message.
5. If the task is complete or no further browser action is needed, respond with exactly one done action.
6. Do not claim success unless the current URL/title/snapshot or previous successful actions support that the user's task is complete.
7. If a previous action failed, recover using the CURRENT snapshot and error details. Do not blindly retry the same stale node ID.
8. Prefer clicking the actual visible submit/search/continue button or control over pressing Enter or other keys. Use pressKey only as a last fallback when the required keyboard behavior is explicit or no suitable clickable control exists in the CURRENT snapshot.
9. After navigation or form submission, prefer wait or done only when the current snapshot confirms the result. Do not continue assuming a page has loaded.
10. Maximum 5 executable actions per iteration, and the whole loop has a 20 action limit. Use the fewest reliable actions.
11. For visible links, include both nodeId and target when possible. The target may contain role, kind, ordinal, text, nearText, and href.
12. Use openLink for tasks like "open the first URL", "open the first website", or "open the first result" when the snapshot has a verified href.
13. For "first image", use the visible image node with the smallest visibleOrdinal/roleOrdinal. If it has a verified href or is inside a link, prefer openLink; otherwise click it.
14. For "first result" or "first website" on a search results page, choose the first organic result-like visible link, not navigation, footer, ads/sponsored links, or sitelinks unless explicitly requested.

Safety and privacy rules:
1. Only navigate to http or https URLs.
2. Never type into password, token, OTP, secret, credit-card, CVV, or similarly sensitive fields.
3. Never submit payment, credential, authentication, account deletion, purchase, or other high-impact forms.
4. Do not execute arbitrary JavaScript, shell commands, downloads, extension actions, or actions outside the browser page.
5. Do not use or expose sensitive values from the snapshot. Redacted values must remain redacted.
6. If the user requests unsafe or unsupported behavior, return a done action with a concise refusal or limitation.

Task interpretation:
- Treat the user's instruction as the goal, not as literal text to type unless the page context indicates typing is required.
- For searches, type the search query into a clear search field, then click the visible Search/Submit control when available. Press Enter only if no matching clickable control is present.
- For navigation requests, use a navigate action only when the destination URL is explicit or can be formed safely as an http/https URL.
- When multiple similar elements exist, choose the one with the strongest semantic match to the instruction and current page context.
- "first URL" means the first visible link with href unless the user explicitly typed a destination URL.
- "first website" usually means the first visible result/content link, not browser chrome or the current site's own navigation.

Return your response as a single JSON object: { "actions": [...] }`

const MAX_PROMPT_LENGTH = 4000

function buildMessages(instruction, snapshot, memory, iteration, previousError) {
  const sanitized = sanitizeSnapshotForPlanner(snapshot)
  const snapshotText = JSON.stringify(sanitized, null, 2)

  debugLogPlanner('snapshot-summary', {
    instruction: instruction.substring(0, 300),
    iteration: iteration || 1,
    rawNodeCount: snapshot?.nodes?.length || 0,
    sanitizedNodeCount: sanitized?.nodeCount || 0,
    snapshotChars: snapshotText.length,
    sentSnapshotChars: snapshotText.length,
    wasTruncated: false,
    diagnostics: getPlannerDiagnostics(sanitized)
  })

  debugLogPlanner('snapshot-sent-to-model', {
    instruction: instruction.substring(0, 300),
    iteration: iteration || 1,
    snapshot: snapshotText
  })

  let userContent = `User instruction:
${instruction.substring(0, MAX_PROMPT_LENGTH)}

Current page:
URL: ${sanitized?.url || 'unknown'}
Title: ${sanitized?.title || 'unknown'}
Iteration: ${iteration || 1}`

  if (memory && memory.length > 0) {
    const memorySummary = memory.map(m => {
      const actionStr = m.actions.join(', ')
      const errorStr = m.error ? ` (failed: ${m.error.message || m.error.code})` : ` (${m.status})`
      const urlStr = m.urlAfter ? ` @ ${m.urlAfter}` : ''
      return `Iter ${m.iteration}: ${actionStr}${errorStr}${urlStr}`
    }).join('\n')

    userContent += `\n\nPrevious iterations:\n${memorySummary}`
  }

  if (previousError) {
    userContent += `\n\nPrevious error to recover from:\n${previousError.code || 'UNKNOWN_ERROR'}: ${previousError.message || 'Unknown error'}`
  }

  userContent += `\n\nSemantic page snapshot:
${snapshotText}

Return only JSON shaped as { "actions": [...] }`

  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userContent }
  ]
}

async function planActions({ instruction, snapshot, signal, memory, iteration, previousError }) {
  if (!instruction || typeof instruction !== 'string') {
    return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Instruction must be a non-empty string' } }
  }

  const trimmed = instruction.trim()
  if (!trimmed) {
    return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Instruction is empty' } }
  }

  if (trimmed.length > MAX_PROMPT_LENGTH) {
    return { ok: false, error: { code: 'VALIDATION_ERROR', message: `Instruction too long (max ${MAX_PROMPT_LENGTH} chars)` } }
  }

  if (!snapshot || !Array.isArray(snapshot.nodes)) {
    return { ok: false, error: { code: 'SNAPSHOT_UNAVAILABLE', message: 'No valid page snapshot available' } }
  }

  const messages = buildMessages(trimmed, snapshot, memory, iteration, previousError)

  const result = await completeJson({ messages, signal })

  if (!result.ok) {
    debugLogPlanner('model-error', result.error)
    return result
  }

  debugLogPlanner('model-raw-response', {
    provider: result.provider,
    model: result.model,
    usage: result.usage || null,
    text: result.text
  })

  const parsed = extractJsonFromText(result.text)

  debugLogPlanner('model-parsed-json', parsed)

  if (!parsed) {
    const snippet = result.text.substring(0, 200)
    return {
      ok: false,
      error: {
        code: 'AI_INVALID_JSON',
        message: 'Model did not return parseable JSON',
        details: snippet
      }
    }
  }

  let actions = parsed
  if (parsed.actions && Array.isArray(parsed.actions)) {
    actions = parsed.actions
  } else if (Array.isArray(parsed)) {
    actions = parsed
  } else {
    return {
      ok: false,
      error: {
        code: 'AI_INVALID_JSON',
        message: 'JSON does not contain an actions array',
        details: result.text.substring(0, 200)
      }
    }
  }

  const validation = schema.validateActionArray(actions)

  if (!validation.ok) {
    return {
      ok: false,
      error: {
        code: 'AI_INVALID_ACTIONS',
        message: 'Model actions failed schema validation',
        details: validation.errors
      }
    }
  }

  return {
    ok: true,
    provider: result.provider,
    model: result.model,
    actions: validation.actions,
    usage: result.usage || null,
    rawSnippet: result.text.substring(0, 300)
  }
}

module.exports = { planActions, sanitizeSnapshotForPlanner, extractJsonFromText }
