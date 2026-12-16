// Saisie IA : la requete envoyee et le nettoyage de la reponse, avec un faux client (aucun appel payant).
// Lancer depuis le dossier backend : node --test tests/saisieIA.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { readBooking, clean, SCHEMA } = require('../src/saisieIA');

const fake = (reply, stop = 'end_turn') => {
  const sent = [];
  return { sent, beta: { messages: { create: async (p) => { sent.push(p); return { stop_reason: stop, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(reply) }] }; } } } };
};

test('le message colle est envoye comme donnee et la reponse est bornee', async () => {
  const client = fake({ client_lastname: 'Martin', date: 'vendredi', time: '14:30', passengers: -2, price: 90, vehicle_category: 'bus', payment_method: 'cheque', stops: ['Gare', ''], remarks: ['Date a confirmer'] });
  const r = await readBooking(client, 'Bonjour, pour M. Martin vendredi a 14h30');
  assert.match(client.sent[0].messages[0].content, /<message>\nBonjour/);
  assert.equal(client.sent[0].output_config.format.schema, SCHEMA);
  assert.deepEqual([r.client_lastname, r.date, r.time, r.passengers, r.price, r.vehicle_category, r.payment_method, r.service_type], ['Martin', '', '14:30', 0, 90, '', '', 'trajet_simple']);
  assert.deepEqual(r.stops, ['Gare']);
});

test('une reponse coupee est refusee', async () => {
  await assert.rejects(readBooking(fake({}, 'max_tokens'), 'x'.repeat(20)), /incomplete/);
});

test('tous les champs du schema ressortent du nettoyage', () => {
  assert.deepEqual(Object.keys(clean({})).sort(), [...SCHEMA.required].sort());
});
