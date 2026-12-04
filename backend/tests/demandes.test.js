// Attribution directe par un chauffeur, nom modifiable par le client, capacites. Copie locale du serveur, vraie base.
// Lancer depuis backend : node --test tests/demandes.test.js  (comptes « TEST CHAUFFEUR » crees puis supprimes ; aucun e-mail sans RESEND_API_KEY)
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
const TAG = 'TEST CHAUFFEUR';
const suffix = crypto.randomBytes(4).toString('hex');
const password = 'Tt!' + crypto.randomBytes(12).toString('hex'); // jetable, jamais affiche
const users = [];
const who = {};
let server = null;

async function makeUser(label, role, extra = {}) {
  const email = `chauf-${label.toLowerCase()}-${suffix}@rennesvtc-test.local`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  assert.ifError(error);
  users.push(data.user.id);
  assert.ifError((await admin.from('profiles').update({ role, ...extra }).eq('id', data.user.id)).error);
  const db = createClient(process.env.SUPABASE_URL, env.EXPO_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: s, error: e2 } = await db.auth.signInWithPassword({ email, password });
  assert.ifError(e2);
  who[label] = { id: data.user.id, token: s.session.access_token, db };
}

const post = async (p, body, label) => {
  const res = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(label ? { Authorization: `Bearer ${who[label].token}` } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};

test.before(async () => {
  server = spawn(process.execPath, ['src/index.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(PORT), DISABLE_JOBS: '1', RESEND_API_KEY: '' }, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + '/')).ok) break; } catch (e) { /* pas encore pret */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  const car = { vehicle_category: 'confort', vehicle_categories: ['confort'] };
  await makeUser('A', 'chauffeur', { ...car, can_create_rides: true });
  await makeUser('B', 'chauffeur', car);
  await makeUser('C', 'client');
});

test.after(async () => {
  await admin.from('rides').delete().eq('client_name', TAG);
  await admin.from('clients').delete().ilike('name', TAG);
  for (const id of users) await admin.auth.admin.deleteUser(id);
  if (server) server.kill();
});

test('course saisie pour un collegue : attribuee d office, avec la consigne', async () => {
  const r = await post('/driver/rides', {
    clientName: TAG, clientPhone: '0000000000', pickup: { address: 'Test A', lat: 48.1, lng: -1.6 }, dropoff: { address: 'Test B', lat: 48.0, lng: -1.7 },
    price: 10, paymentMethod: 'especes', vehicleCategory: 'confort', assignTo: who.B.id, driverNote: 'Code portail 2580',
    scheduledAt: new Date(Date.now() + 200 * 864e5).toISOString(),
  }, 'A');
  assert.equal(r.status, 201);
  assert.equal(r.json.status, 'accepted');
  const { data } = await admin.from('rides').select('status, driver_id, dispatched_to').eq('id', r.json.id).single();
  assert.deepEqual(data, { status: 'accepted', driver_id: who.B.id, dispatched_to: null });
  const note = await admin.from('ride_driver_notes').select('body').eq('ride_id', r.json.id).single();
  assert.equal(note.data?.body, 'Code portail 2580');
});

test('le client peut changer son nom', async () => {
  assert.ifError((await who.C.db.from('profiles').update({ full_name: 'Nom Corrige', phone: '0600000000' }).eq('id', who.C.id)).error);
  assert.equal((await admin.from('profiles').select('full_name').eq('id', who.C.id).single()).data.full_name, 'Nom Corrige');
});

test('depassement de capacite refuse : appli client (base) et module web (serveur)', async () => {
  const { error } = await who.C.db.from('rides').insert({
    client_id: who.C.id, pickup_address: TAG, dropoff_address: TAG, pickup_lat: 48.1, pickup_lng: -1.6, dropoff_lat: 48, dropoff_lng: -1.7,
    vehicle_category: 'affaires', payment_method: 'especes', service_type: 'trajet_simple', passenger_count: 4, price: 10, client_name: TAG,
  });
  assert.match(error?.message ?? '', /Capacité dépassée/);
  const web = await post('/public/book', {
    acceptedTerms: true, clientName: TAG, clientPhone: '0000000000', clientEmail: 'x@exemple.fr', vehicleCategory: 'van', paymentMethod: 'especes',
    pickup: { address: 'Test A', lat: 48.1, lng: -1.6 }, dropoff: { address: 'Test B', lat: 48, lng: -1.7 }, price: 10, passengerCount: 2, luggageCount: 9,
  });
  assert.equal(web.status, 400);
  assert.match(web.json.error, /demande de devis/);
});
