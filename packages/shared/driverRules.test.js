// Lancer avec : node packages/shared/driverRules.test.js
const assert = require('assert');
const { byDate, countUnread, canSeeDriverNote } = require('./driverRules');

assert.deepStrictEqual(
  byDate([{ id: 'c', scheduled_at: '2026-12-23T07:00:00Z' }, { id: 'a', scheduled_at: null }, { id: 'b', scheduled_at: '2026-12-02T07:00:00+00:00' }]).map((r) => r.id),
  ['a', 'b', 'c'],
);

const incoming = [{ ride_id: 'r1', created_at: '2026-12-01T10:00:00Z' }, { ride_id: 'r1', created_at: '2026-12-01T11:00:00Z' }, { ride_id: 'r2', created_at: '2026-12-01T09:00:00Z' }];
assert.deepStrictEqual(countUnread(incoming), { r1: 2, r2: 1 });
assert.deepStrictEqual(countUnread(incoming, { r1: '2026-12-01T10:00:00Z', r2: '2026-12-01T09:00:00Z' }), { r1: 1 });

const driver = { role: 'chauffeur', vehicle_categories: ['affaires'] };
const accepted = { driver_id: 'd1', status: 'accepted', vehicle_category: 'affaires', extra_driver_ids: ['d2'] };
assert.strictEqual(canSeeDriverNote(accepted, 'd1', driver), true);
assert.strictEqual(canSeeDriverNote(accepted, 'd2', driver), true, 'chauffeur supplementaire');
assert.strictEqual(canSeeDriverNote(accepted, 'd3', driver), false, 'autre chauffeur');
assert.strictEqual(canSeeDriverNote(accepted, 'd3', { ...driver, is_owner: true }), true, 'proprietaire');
assert.strictEqual(canSeeDriverNote(accepted, 'd1', { role: 'client' }), false, 'jamais un client');
assert.strictEqual(canSeeDriverNote({ ...accepted, driver_id: 'c1' }, 'c1', { role: 'client' }), false);
const offer = { status: 'dispatched', vehicle_category: 'affaires', dispatched_to: null, declined_by: ['d4'] };
assert.strictEqual(canSeeDriverNote(offer, 'd3', driver), true, 'course proposee a sa gamme');
assert.strictEqual(canSeeDriverNote(offer, 'd4', driver), false, 'course refusee');
assert.strictEqual(canSeeDriverNote({ ...offer, dispatched_to: 'd5' }, 'd3', driver), false, 'proposee a un autre');
assert.strictEqual(canSeeDriverNote(offer, 'd3', { role: 'chauffeur', vehicle_categories: ['van'] }), false, 'autre gamme');
console.log('driverRules: OK');
