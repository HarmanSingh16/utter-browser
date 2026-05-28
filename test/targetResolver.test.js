const test = require('node:test')
const assert = require('node:assert/strict')
const resolver = require('../src/main/agent/targetResolver')

const snapshot = {
  nodes: [
    { id: 'n1', role: 'link', name: 'Hidden', href: 'https://hidden.example', ordinal: 1, visibleOrdinal: null, isVisible: false, backendNodeId: 1 },
    { id: 'n2', role: 'link', name: 'First Result', href: 'https://first.example', ordinal: 2, visibleOrdinal: 1, roleOrdinal: 2, isVisible: true, isClickable: true, backendNodeId: 2 },
    { id: 'n3', role: 'image', alt: 'Hero', ordinal: 3, visibleOrdinal: 2, roleOrdinal: 1, isVisible: true, isClickable: true, backendNodeId: 3 }
  ]
}

test('resolves first visible link by target descriptor', () => {
  const result = resolver.resolveTarget(snapshot, { target: { kind: 'first-link', role: 'link', ordinal: 1 } })
  assert.equal(result.ok, true)
  assert.equal(result.node.id, 'n2')
})

test('resolves first image by target descriptor', () => {
  const result = resolver.resolveTarget(snapshot, { target: { kind: 'first-image', role: 'image', ordinal: 1 } })
  assert.equal(result.ok, true)
  assert.equal(result.node.id, 'n3')
})

test('verifies link from snapshot', () => {
  const node = resolver.findVerifiedLink(snapshot, { url: 'https://first.example' })
  assert.equal(node.id, 'n2')
})
