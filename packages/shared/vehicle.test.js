// Lancer avec : node packages/shared/vehicle.test.js
const assert = require('assert');
const { chooseVehicle } = require('./vehicle');

const van = { display_name: 'Van', vehicle_category: 'van', active: true };
const e = { display_name: 'Classe E', vehicle_category: 'affaires', active: true };
assert.strictEqual(chooseVehicle([van, e], 'van'), van);
assert.strictEqual(chooseVehicle([van, e], 'affaires'), e);
assert.strictEqual(chooseVehicle([van, e], 'confort'), e, 'confort sans berline confort : Affaires');
assert.strictEqual(chooseVehicle([van], 'confort'), van, 'un seul vehicule : le sien');
assert.strictEqual(chooseVehicle([{ ...e, active: false }, van], 'affaires'), van, 'vehicule inactif ecarte');
assert.strictEqual(chooseVehicle([], 'van'), null);
console.log('vehicle: OK');
