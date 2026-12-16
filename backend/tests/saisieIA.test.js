// Saisie IA : la requete envoyee et le nettoyage de la reponse, avec un faux client (aucun appel payant).
// Lancer depuis le dossier backend : node --test tests/saisieIA.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { readBooking, clean, SCHEMA } = require('../src/saisieIA');

const fake = (reply, finish = 'stop', status = 200) => {
  const sent = [];
  const send = async (url, options) => { sent.push(JSON.parse(options.body)); return { ok: status === 200, status, json: async () => ({ choices: [{ finish_reason: finish, message: { content: JSON.stringify(reply) } }] }) }; };
  return Object.assign(send, { sent });
};

test('le message colle est envoye comme donnee et la reponse est bornee', async () => {
  const send = fake({ client_lastname: 'Martin', date: 'vendredi', time: '14:30', passengers: -2, price: 90, vehicle_category: 'bus', payment_method: 'cheque', stops: ['Gare', ''], remarks: ['Date a confirmer'] });
  const r = await readBooking('Bonjour, pour M. Martin vendredi a 14h30', 'cle', send);
  assert.match(send.sent[0].messages[1].content, /<message>\nBonjour/);
  assert.match(send.sent[0].messages[0].content, /vendredi .* = \d{4}-\d{2}-\d{2}/);
  assert.deepEqual(send.sent[0].response_format.json_schema.schema, SCHEMA);
  assert.deepEqual([r.client_lastname, r.date, r.time, r.passengers, r.price, r.vehicle_category, r.payment_method, r.service_type], ['Martin', '', '14:30', 0, 90, '', '', 'trajet_simple']);
  assert.deepEqual(r.stops, ['Gare']);
});

test('une reponse coupee ou une limite atteinte est refusee', async () => {
  await assert.rejects(readBooking('x'.repeat(20), 'cle', fake({}, 'length')), /incomplete/);
  await assert.rejects(readBooking('x'.repeat(20), 'cle', fake({}, 'stop', 429)), { status: 429 });
});

test('tous les champs du schema ressortent du nettoyage', () => {
  assert.deepEqual(Object.keys(clean({})).sort(), [...SCHEMA.required].sort());
});
