const SENSITIVE_TERMS = ['password', 'passwd', 'pwd', 'otp', 'pin', 'token', 'secret', 'cvv', 'card', 'payment']
const HIGH_IMPACT_TERMS = ['buy', 'purchase', 'checkout', 'pay', 'delete account', 'remove account', 'submit payment', 'place order']

function textOf(node = {}) {
  return [node.name, node.description, node.alt, node.ariaLabel, node.placeholder, node.clickableText, node.containerText, node.href]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

function hasAny(text, terms) {
  return terms.some(term => text.includes(term))
}

function evaluateActionSafety(action, node) {
  const text = textOf(node)
  const inputType = String(node?.inputType || '').toLowerCase()

  if (action.type === 'type' && (inputType === 'password' || hasAny(text, SENSITIVE_TERMS))) {
    return { ok: false, code: 'SAFETY_BLOCKED', message: 'Refusing to type into a sensitive field' }
  }

  if (['click', 'openLink', 'pressKey'].includes(action.type) && hasAny(text, HIGH_IMPACT_TERMS)) {
    return { ok: false, code: 'APPROVAL_REQUIRED', message: 'Action appears high impact and requires approval' }
  }

  return { ok: true }
}

module.exports = { evaluateActionSafety, SENSITIVE_TERMS, HIGH_IMPACT_TERMS }
