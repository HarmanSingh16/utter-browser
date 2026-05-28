const test = require('node:test')
const assert = require('node:assert/strict')
const schema = require('../src/main/agent/schema')

test('openLink validates safe current-page link targets', () => {
  const result = schema.validateActionArray([
    { type: 'openLink', url: 'https://example.com', target: { kind: 'first-link', role: 'link', ordinal: 1 } }
  ])
  assert.equal(result.ok, true)
  assert.equal(result.actions[0].type, 'openLink')
  assert.equal(result.actions[0].target.kind, 'first-link')
})

test('openLink rejects unsafe urls', () => {
  const result = schema.validateActionArray([
    { type: 'openLink', url: 'javascript:alert(1)' }
  ])
  assert.equal(result.ok, false)
})

test('target rejects selectors and scripts', () => {
  const result = schema.validateActionArray([
    { type: 'click', target: { kind: 'first-link', selector: 'a:first-child' } }
  ])
  assert.equal(result.ok, false)
})

test('click can target by descriptor without nodeId', () => {
  const result = schema.validateActionArray([
    { type: 'click', target: { kind: 'first-image', role: 'image', ordinal: 1 } }
  ])
  assert.equal(result.ok, true)
})
