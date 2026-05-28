const test = require('node:test')
const assert = require('node:assert/strict')

const policy = require('../src/main/safety/policy')

test('type into password field is blocked', () => {
  const result = policy.evaluateActionSafety(
    { type: 'type', text: 'secret' },
    { role: 'textbox', inputType: 'password', name: 'Password' }
  )

  assert.equal(result.ok, false)
  assert.equal(result.code, 'SAFETY_BLOCKED')
})

test('high-impact click requires approval', () => {
  const result = policy.evaluateActionSafety(
    { type: 'click' },
    { role: 'button', name: 'Place order' }
  )

  assert.equal(result.ok, false)
  assert.equal(result.code, 'APPROVAL_REQUIRED')
})

test('normal link action is allowed', () => {
  const result = policy.evaluateActionSafety(
    { type: 'openLink' },
    { role: 'link', name: 'Documentation', href: 'https://example.com/docs' }
  )

  assert.deepEqual(result, { ok: true })
})
