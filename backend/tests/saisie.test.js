// Un chauffeur modifie les reservations qu'il a saisies, sur une copie locale du serveur et la vraie base.
// Lancer depuis le dossier backend : node --test tests/saisie.test.js
// Comptes et courses « TEST SAISIE » crees puis supprimes par le test. Aucun e-mail n'est envoye.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const { createClient } = require('@supabase/supabase-js');

const env = Object.fromEntries(fs.readFileSync(path.join(__dirname, '../../apps/client/.env'), 'utf8').split(/\r?\n/).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const PORT = 3996;
const BASE = `http://127.0.0.1:${PORT}`;
const TAG = 'TEST SAISIE';
const suffix = crypto.randomBytes(4).toString('hex');
const password = 'Tt!' + crypto.randomBytes(12).toString('hex'); // jetable, jamais affiche
const users = [];
const who = {};
let server = null;
let rideId = null;
const later = (days) => new Date(Date.now() + days * 864e5).toISOString();

async function makeUser(label) {
  const email = `saisie-${label.toLowerCase()}-${suffix}@rennesvtc-test.local`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role: 'chauffeur' } });
  assert.ifError(error);
  users.push(data.user.id);
  assert.ifError((await admin.from('profiles').update({ role: 'chauffeur', vehicle_category: 'confort', vehicle_categories: ['confort'], can_create_rides: true, can_edit_price: false }).eq('id', data.user.id)).error);
  const db = createClient(process.env.SUPABASE_URL, env.EXPO_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: s, error: e2 } = await db.auth.signInWithPassword({ email, password });
  assert.ifError(e2);
  who[label] = { id: data.user.id, token: s.session.access_token, db };
}

async function api(p, label, method = 'GET', body) {
  const res = await fetch(BASE + p, { method, headers: { Authorization: `Bearer ${who[label].token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const form = (extra) => ({
  clientName: TAG, clientPhone: '0000000000', clientEmail: null,
  pickup: { address: 'Test saisie A', lat: 48.11, lng: -1.67 }, dropoff: { address: 'Test saisie B', lat: 48.07, lng: -1.73 },
  stopAddresses: [], scheduledAt: later(200), paymentMethod: 'especes', price: 150, passengerCount: 1, luggageCount: 0, childSeats: 0, boosterSeats: 0, childAges: '',
  assignTo: 'self', vehicleCategory: 'confort', serviceType: 'mise_a_disposition', durationHours: 3, ...extra,
});
const read = async (id) => (await admin.from('rides').select('*').eq('id', id).single()).data;

test.before(async () => {
  // Cle e-mail vide : le serveur d'essai ne peut rien envoyer.
  server = spawn(process.execPath, ['src/index.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(PORT), DISABLE_JOBS: '1', GMAIL_APP_PASSWORD: '' }, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + '/')).ok) break; } catch (e) { /* pas encore pret */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  await makeUser('A'); // saisit la reservation
  await makeUser('B'); // collegue
  const r = await api('/driver/rides', 'A', 'POST', form());
  assert.equal(r.status, 201, JSON.stringify(r.json));
  rideId = r.json.id;
});

test.after(async () => {
  await admin.from('rides').delete().eq('client_name', TAG);
  await admin.from('rides').delete().eq('client_name', TAG + ' 2');
  await admin.from('clients').delete().ilike('name', TAG + '%');
  for (const id of users) await admin.auth.admin.deleteUser(id);
  if (server) server.kill();
});

test('l auteur est enregistre et retrouve sa saisie', async () => {
  assert.equal((await read(rideId)).creator_id, who.A.id);
  assert.ok((await api('/driver/my-entries', 'A')).json.some((r) => r.id === rideId));
  assert.ok(!(await api('/driver/my-entries', 'B')).json.some((r) => r.id === rideId));
});

test('un aller-retour garde l auteur sur les deux trajets', async () => {
  const r = await api('/driver/rides', 'A', 'POST', form({ serviceType: 'trajet_simple', durationHours: null, roundTrip: true, returnAt: later(201) }));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const { data } = await admin.from('rides').select('creator_id, leg').eq('client_name', TAG).not('leg', 'is', null);
  assert.equal(data.length, 2);
  assert.ok(data.every((x) => x.creator_id === who.A.id));
});

test('seul l auteur modifie, meme si la course est donnee a un collegue', async () => {
  assert.ifError((await admin.from('rides').update({ driver_id: who.B.id, reminder_sent_at: new Date().toISOString() }).eq('id', rideId)).error);
  assert.equal((await api(`/driver/rides/${rideId}`, 'B', 'PATCH', form({ clientName: TAG + ' 2' }))).status, 403);
  const r = await api(`/driver/rides/${rideId}`, 'A', 'PATCH', form({ clientName: TAG + ' 2', scheduledAt: later(202), passengerCount: 3 }));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const ride = await read(rideId);
  assert.equal(ride.client_name, TAG + ' 2');
  assert.equal(ride.passenger_count, 3);
  assert.equal(ride.driver_id, who.B.id);
  assert.equal(ride.status, 'accepted');
  assert.equal(ride.reminder_sent_at, null);
  assert.equal(Number(ride.price), 150);
});

test('sans le droit de tarif, le serveur impose son prix', async () => {
  const { data: h } = await admin.from('pricing_hourly').select('price_per_hour').eq('vehicle_category', 'confort').single();
  const r = await api(`/driver/rides/${rideId}`, 'A', 'PATCH', form({ price: 1 }));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(Number((await read(rideId)).price) >= 3 * h.price_per_hour * 0.99);
});

test('un collegue ne peut pas s attribuer la saisie', async () => {
  await who.B.db.from('rides').update({ creator_id: who.B.id }).eq('id', rideId);
  assert.equal((await read(rideId)).creator_id, who.A.id);
});

test('plus de modification une fois la course commencee', async () => {
  assert.ifError((await admin.from('rides').update({ ride_step: 'en_route' }).eq('id', rideId)).error);
  assert.equal((await api(`/driver/rides/${rideId}`, 'A', 'PATCH', form())).status, 409);
  assert.ok(!(await api('/driver/my-entries', 'A')).json.some((r) => r.id === rideId));
});
