// Lancer avec : node packages/shared/capacity.test.js
const assert = require('assert');
const { overCapacity } = require('./capacity');

for (const cat of ['confort', 'affaires']) {
  assert.strictEqual(overCapacity(cat, 3, 2), false);
  assert.strictEqual(overCapacity(cat, 4, 0), true);
  assert.strictEqual(overCapacity(cat, 1, 3), true);
}
assert.strictEqual(overCapacity('van', 7, 8), false);
assert.strictEqual(overCapacity('van', 8, 0), true);
assert.strictEqual(overCapacity('van', 1, 9), true);
assert.strictEqual(overCapacity('confort', undefined, undefined), false);
console.log('capacity: OK');
