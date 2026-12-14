const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { stripBrand } = require('../src/whiteLabel');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('suivi en marque blanche : aucune mention de la societe', () => {
  const html = stripBrand(read('public/suivi/index.html'));
  assert.doesNotMatch(html, /rennes|68 42 52 62|768425262|logo\.png/i);
  assert.match(html, /const BRAND = null;/);
});

test('une course dont le jour est passe sort des listes en cours', () => {
  const src = read('public/admin/index.html').match(/function isPastRide\(r\)[\s\S]*?\n\}/)[0];
  const isPastRide = new Function(`${src}; return isPastRide;`)();
  const at = (h) => new Date(new Date().setHours(0, 0, 0, 0) + h * 3600e3).toISOString();
  assert.equal(isPastRide({ scheduled_at: at(-2) }), true);
  assert.equal(isPastRide({ scheduled_at: at(0.5) }), false);
  assert.equal(isPastRide({ scheduled_at: null, created_at: at(-2) }), true);
  assert.equal(isPastRide({ scheduled_at: at(-2), ride_step: 'on_board' }), false);
  assert.equal(isPastRide({ scheduled_at: at(-30), ride_step: 'on_board' }), true);
  assert.equal(isPastRide({ scheduled_at: at(-2), service_type: 'mise_a_disposition', duration_hours: 4 }), false);
});
