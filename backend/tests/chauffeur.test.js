// Notes entre chauffeurs et messages non lus, sur une copie locale du serveur et la vraie base.
// Lancer depuis le dossier backend : node --test tests/chauffeur.test.js
// Comptes et course « TEST CHAUFFEUR » crees puis supprimes par le test.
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
const PORT = 3997;
const BASE = process.env.BACKEND_URL || `http://127.0.0.1:${PORT}`;
const TAG = 'TEST CHAUFFEUR';
const suffix = crypto.randomBytes(4).toString('hex');
const password = 'Tt!' + crypto.randomBytes(12).toString('hex'); // jetable, jamais affiche
const users = [];
const who = {};
let server = null;
let rideId = null;

async function makeUser(label, role) {
  const email = `chauf-${label.toLowerCase()}-${suffix}@rennesvtc-test.local`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  assert.ifError(error);
  users.push(data.user.id);
  // Le role pose dans app_metadata arrive apres la creation du profil : on le fixe explicitement.
  assert.ifError((await admin.from('profiles').update({ role, ...(role === 'chauffeur' ? { vehicle_category: 'confort', vehicle_categories: ['confort'] } : {}) }).eq('id', data.user.id)).error);
  const db = createClient(process.env.SUPABASE_URL, env.EXPO_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: s, error: e2 } = await db.auth.signInWithPassword({ email, password });
  assert.ifError(e2);
  who[label] = { id: data.user.id, token: s.session.access_token, db };
}

async function api(p, label, method = 'GET', body) {
  const res = await fetch(BASE + p, { method, headers: { Authorization: `Bearer ${who[label].token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test.before(async () => {
  if (!process.env.BACKEND_URL) {
    server = spawn(process.execPath, ['src/index.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(PORT), DISABLE_JOBS: '1' }, stdio: 'ignore' });
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(BASE + '/')).ok) break; } catch (e) { /* pas encore pret */ }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  await makeUser('A', 'chauffeur'); // chauffeur de la course
  await makeUser('B', 'chauffeur'); // autre chauffeur
  await makeUser('C', 'client');
  const { data, error } = await admin.from('rides').insert({
    pickup_address: 'Test chauffeur A', dropoff_address: 'Test chauffeur B', vehicle_category: 'confort', service_type: 'trajet_simple', payment_method: 'especes',
    passenger_count: 1, price: 40, client_name: TAG, client_phone: '0000000000', scheduled_at: new Date(Date.now() + 200 * 864e5).toISOString(),
    status: 'accepted', driver_id: who.A.id, client_id: who.C.id,
  }).select('id').single();
  assert.ifError(error);
  rideId = data.id;
});

test.after(async () => {
  await admin.from('rides').delete().eq('client_name', TAG); // efface aussi notes et messages (cascade)
  for (const id of users) await admin.auth.admin.deleteUser(id);
  if (server) server.kill();
});

test('le chauffeur de la course ecrit et relit sa consigne', async () => {
  assert.equal((await api(`/driver/rides/${rideId}/note`, 'A', 'PUT', { body: '  Code portail 2580  ' })).status, 200);
  const r = await api(`/driver/rides/${rideId}/note`, 'A');
  assert.equal(r.status, 200);
  assert.equal(r.json.body, 'Code portail 2580');
});

test('ni un autre chauffeur ni le client ne lisent la consigne', async () => {
  assert.equal((await api(`/driver/rides/${rideId}/note`, 'B')).status, 404);
  assert.equal((await api(`/driver/rides/${rideId}/note`, 'B', 'PUT', { body: 'x' })).status, 404);
  assert.equal((await api(`/driver/rides/${rideId}/note`, 'C')).status, 403);
  for (const label of ['A', 'C']) { // jamais d'acces direct a la table, meme pour le chauffeur
    const { data } = await who[label].db.from('ride_driver_notes').select('*');
    assert.equal((data ?? []).length, 0);
  }
});

test('un message du client est signale au chauffeur de la course seulement', async () => {
  assert.equal((await api(`/rides/${rideId}/messages`, 'C', 'POST', { body: 'Bonjour' })).status, 201);
  const a = await api('/driver/unread-messages', 'A');
  assert.equal(a.status, 200);
  assert.deepEqual(a.json.map((m) => m.ride_id), [rideId]);
  assert.deepEqual((await api('/driver/unread-messages', 'B')).json, []);
});

test('une consigne vide est supprimee', async () => {
  assert.equal((await api(`/driver/rides/${rideId}/note`, 'A', 'PUT', { body: '   ' })).status, 200);
  assert.equal((await api(`/driver/rides/${rideId}/note`, 'A')).json.body, '');
});

test('photos de non-presentation : le chauffeur sur place les envoie, seul le back-office les relit', async () => {
  const photo = await require('sharp')({ create: { width: 80, height: 60, channels: 3, background: '#336699' } }).jpeg().toBuffer();
  const send = (label) => fetch(`${BASE}/driver/rides/${rideId}/no-show-photo`, { method: 'POST', headers: { Authorization: `Bearer ${who[label].token}`, 'Content-Type': 'image/jpeg' }, body: photo }).then((r) => r.status);
  assert.equal(await send('A'), 409); // pas encore sur place
  assert.ifError((await admin.from('rides').update({ ride_step: 'on_site' }).eq('id', rideId)).error);
  assert.equal(await send('B'), 404);
  assert.equal(await send('C'), 403);
  assert.equal(await send('A'), 200);
  await makeUser('D', 'admin');
  assert.equal((await api(`/admin/rides/${rideId}/no-show-photos`, 'A')).status, 403);
  const list = await api(`/admin/rides/${rideId}/no-show-photos`, 'D');
  assert.equal(list.json.length, 1);
  assert.equal((await fetch(list.json[0].url)).status, 200);
  const bucket = admin.storage.from('noshow-files');
  await bucket.remove((await bucket.list(rideId)).data.map((f) => `${rideId}/${f.name}`));
});
