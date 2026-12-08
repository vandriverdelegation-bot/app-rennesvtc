// Appli chauffeur : messages recus (pastille), notes entre chauffeurs et photos de non-presentation.
const express = require('express');
const { supabaseAdmin } = require('./supabaseAdmin');
const { limit } = require('./security');
const { canSeeDriverNote } = require('../../packages/shared/driverRules');

const NOTE_MAX = 1000;
const NOSHOW_BUCKET = 'noshow-files'; // prive : un dossier par course
const NOSHOW_MAX = 6;

function registerDriverExtras(app, requireDriver, requireAdmin) {
  // Messages du client ou du donneur d'ordre sur mes courses en cours : l'appli compte ceux qui ne sont pas lus.
  app.get('/driver/unread-messages', requireDriver, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { data: rides } = await supabaseAdmin.from('rides').select('id').eq('driver_id', req.user.id).eq('status', 'accepted');
    if (!rides?.length) return res.json([]);
    const { data, error } = await supabaseAdmin.from('ride_messages').select('ride_id, created_at').in('ride_id', rides.map((r) => r.id)).neq('sender_role', 'chauffeur').order('created_at', { ascending: false }).limit(500);
    if (error) return res.status(400).json({ error: error.message });
    res.json(data);
  });

  // Course dont ce chauffeur peut lire les notes, sinon reponse 404 (on ne dit pas si la course existe).
  async function noteRide(req, res) {
    const [{ data: ride }, { data: profile }] = await Promise.all([
      supabaseAdmin.from('rides').select('id, driver_id, extra_driver_ids, status, dispatched_to, vehicle_category, declined_by').eq('id', req.params.rideId).maybeSingle(),
      supabaseAdmin.from('profiles').select('role, is_owner, vehicle_category, vehicle_categories').eq('id', req.user.id).single(),
    ]);
    if (canSeeDriverNote(ride, req.user.id, profile)) return ride;
    res.status(404).json({ error: 'Course introuvable' });
    return null;
  }

  app.get('/driver/rides/:rideId/note', requireDriver, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const ride = await noteRide(req, res);
    if (!ride) return;
    const { data, error } = await supabaseAdmin.from('ride_driver_notes').select('body, updated_at, updated_by').eq('ride_id', ride.id).maybeSingle();
    if (error) return res.status(400).json({ error: error.message });
    const author = data?.updated_by ? (await supabaseAdmin.from('profiles').select('full_name').eq('id', data.updated_by).single()).data?.full_name : null;
    res.json({ body: data?.body ?? '', at: data?.updated_at ?? null, by: author ?? null });
  });

  // Une seule note par course, modifiable par les chauffeurs concernes ; texte vide = note supprimee.
  app.put('/driver/rides/:rideId/note', requireDriver, limit({ max: 30, windowMs: 60000, by: 'user', name: 'note' }), async (req, res) => {
    const ride = await noteRide(req, res);
    if (!ride) return;
    const body = String(req.body?.body ?? '').trim().slice(0, NOTE_MAX);
    const { error } = body
      ? await supabaseAdmin.from('ride_driver_notes').upsert({ ride_id: ride.id, body, updated_by: req.user.id, updated_at: new Date().toISOString() })
      : await supabaseAdmin.from('ride_driver_notes').delete().eq('ride_id', ride.id);
    if (error) return res.status(400).json({ error: error.message });
    res.json({ ok: true });
  });

  // Photo justificative d'un passager absent : le chauffeur de la course, sur place ou juste apres la cloture « no show ».
  app.post('/driver/rides/:rideId/no-show-photo', requireDriver, limit({ max: 20, windowMs: 600000, by: 'user', name: 'noshow' }), express.raw({ type: 'image/*', limit: '10mb' }), async (req, res) => {
    const { data: ride } = await supabaseAdmin.from('rides').select('id, driver_id, status, ride_step').eq('id', req.params.rideId).maybeSingle();
    if (!ride || ride.driver_id !== req.user.id) return res.status(404).json({ error: 'Course introuvable' });
    if (!(ride.ride_step === 'no_show' || (ride.status === 'accepted' && ride.ride_step === 'on_site'))) return res.status(409).json({ error: 'Le justificatif se prend une fois sur place.' });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Photo manquante' });
    let jpeg;
    try {
      jpeg = await require('sharp')(req.body).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    } catch (e) {
      return res.status(400).json({ error: 'Photo illisible.' });
    }
    const made = await supabaseAdmin.storage.createBucket(NOSHOW_BUCKET, { public: false });
    if (made.error && !/already exists/i.test(made.error.message)) return res.status(500).json({ error: made.error.message });
    const { data: files } = await supabaseAdmin.storage.from(NOSHOW_BUCKET).list(ride.id);
    if ((files?.length ?? 0) >= NOSHOW_MAX) return res.status(409).json({ error: `${NOSHOW_MAX} photos maximum par course.` });
    const { error } = await supabaseAdmin.storage.from(NOSHOW_BUCKET).upload(`${ride.id}/${Date.now()}.jpg`, jpeg, { contentType: 'image/jpeg' });
    if (error) return res.status(500).json({ error: error.message });
    res.json({ count: (files?.length ?? 0) + 1 });
  });

  app.get('/admin/rides/:id/no-show-photos', requireAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.json([]);
    const { data: files } = await supabaseAdmin.storage.from(NOSHOW_BUCKET).list(req.params.id);
    if (!files?.length) return res.json([]);
    const { data, error } = await supabaseAdmin.storage.from(NOSHOW_BUCKET).createSignedUrls(files.map((f) => `${req.params.id}/${f.name}`), 3600);
    if (error) return res.status(400).json({ error: error.message });
    res.json(data.filter((d) => d.signedUrl).map((d) => ({ url: d.signedUrl })));
  });
}

module.exports = { registerDriverExtras };
