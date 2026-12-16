// Tarifs de nuit, dimanches, jours feries et heures affichees : toujours a l'heure francaise (le serveur tourne en UTC).
process.env.TZ = 'Europe/Paris';
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const express = require('express');
const cors = require('cors');
const { supabaseAdmin } = require('./supabaseAdmin');
const { sendEmail, sendAdminEmail } = require('./email');
const { sendPush } = require('./push');
const { computeTrajetSimplePrice, applyEventSurcharge } = require('../../packages/shared/pricingEngine');
const { buildBonCommandePdf } = require('./bonCommande');
const { registerDriverOnboarding } = require('./driverOnboarding');
const { registerBackup } = require('./backup');
const { registerClients, saveClient } = require('./clients');
const { registerNavettes } = require('./navettes');
const { registerExport } = require('./exportReservations');
const { clientIp, safeEqual, limit, securityHeaders, corsOptions, catchAsyncErrors } = require('./security');
const { registerAgendaTransport, normalizeTransport } = require('./agendaTransport');
const { detectTransport } = require('../../packages/shared/transportAgenda');
const { chooseVehicle } = require('../../packages/shared/vehicle');
const { overCapacity, CAPACITY_MESSAGE } = require('../../packages/shared/capacity');
const { registerDriverExtras } = require('./driverExtras');
const { changeDriverEmail } = require('./driverEmail');

// Numero de vol / train saisi avec la reservation : retenu seulement si le depart est un aeroport ou une gare.
const transportOf = (pickupAddress, number) => {
  const type = detectTransport(pickupAddress);
  return normalizeTransport(type, type ? number : '');
};
const { registerAvisCourse } = require('./avisCourse');
const { registerSaisieIA } = require('./saisieIA');
const { registerGoogleAgenda, syncAll: syncGoogleAgenda, syncSoon: syncGoogleAgendaSoon } = require('./googleAgenda');
const { buildRideMail } = require('./mailTemplate');
const { renderAccueil } = require('./accueil');
const { stripBrand } = require('./whiteLabel');

const VEHICLE_LABELS = { confort: 'Confort', affaires: 'Affaires', van: 'Van' };
const PAYMENT_LABELS = { carte_a_bord: 'CB a bord', especes: 'Especes', compte: 'En compte' };

// Vehicule d'un chauffeur pour une course (regle partagee avec l'appli chauffeur).
async function pickVehicle(driverId, category) {
  const { data } = await supabaseAdmin.from('vehicles').select('display_name, color, plate, vehicle_category, active, photo_url').eq('driver_id', driverId).order('created_at', { ascending: true });
  return chooseVehicle(data, category);
}

// Chauffeurs supplementaires d'une mission (prenom, vehicule), pour les e-mails et la page de suivi.
async function loadExtraDrivers(ids, category) {
  return Promise.all((ids ?? []).map(async (id) => {
    const [{ data: p }, v] = await Promise.all([supabaseAdmin.from('profiles').select('full_name').eq('id', id).single(), pickVehicle(id, category)]);
    return { firstName: (p?.full_name || '').split(' ')[0] || null, vehicleName: v?.display_name || null, plate: v?.plate || null, color: v?.color || null, photoUrl: v?.photo_url || null, category: v?.vehicle_category || null };
  }));
}

// Vrai pour le chauffeur principal ou un chauffeur supplementaire de la mission.
const isRideDriver = (ride, userId) => ride.driver_id === userId || (ride.extra_driver_ids ?? []).includes(userId);

// Notification push aux proprietaires (chauffeurs marques "proprietaire") : nouvelle demande, devis...
async function notifyOwners(title, body) {
  const { data } = await supabaseAdmin.from('profiles').select('push_token').eq('is_owner', true).not('push_token', 'is', null);
  await sendPush((data ?? []).map((d) => d.push_token), title, body, { channelId: 'courses_v2' });
}

function formatRideRecap(ride) {
  const lines = [
    `Depart : ${ride.pickup_address}`,
    `Destination : ${ride.dropoff_address}`,
    `Gamme : ${VEHICLE_LABELS[ride.vehicle_category] ?? ride.vehicle_category}`,
    ride.scheduled_at ? `Date et heure : ${new Date(ride.scheduled_at).toLocaleString('fr-FR')}` : null,
    ride.round_trip && ride.return_scheduled_at ? `Retour : ${new Date(ride.return_scheduled_at).toLocaleString('fr-FR')}` : null,
    `Mode de reglement : ${PAYMENT_LABELS[ride.payment_method] ?? ride.payment_method}`,
    ride.price != null ? `Prix : ${ride.price} euros` : 'Prix : a confirmer par le chauffeur',
  ];
  return lines.filter(Boolean).join('\n');
}

const BASE_URL = process.env.PUBLIC_BASE_URL || 'https://app-rennesvtc.onrender.com';

// Textes des emails de suivi (donneur d'ordre : hotel, entreprise, ou auteur d'une reservation web).
function trackingTexts(step, mad) {
  return {
    accepted: ['Chauffeur attribue', mad ? 'Un chauffeur est attribue a votre mission de mise a disposition.' : 'Un chauffeur est attribue a votre course.'],
    en_route: ['Le chauffeur est en route', 'Il se dirige vers le point de prise en charge. Suivez sa position en direct avec le lien ci-dessous.'],
    on_site: mad
      ? ['La mission commence', 'Le chauffeur est sur place : la mise a disposition debute.']
      : ['Le chauffeur est arrive', 'Il est sur place, au point de prise en charge.'],
    on_board: ['Passager a bord', 'Le passager est a bord : la course est en cours. Suivez-la en direct avec le lien ci-dessous.'],
    near: ['Arrivée proche', 'Le passager est à environ 5 minutes de la destination : vous pouvez prévenir l\'accueil.'],
    dropped: ['Passager depose', 'Le passager a ete depose a destination.'],
    no_show: ['Passager absent', 'Le chauffeur a attendu sur place : la course est cloturee pour non-presentation du passager.'],
    completed: [mad ? 'Mission terminee' : 'Course terminee', 'Merci de votre confiance.'],
  }[step];
}

// Date en francais, fuseau de Rennes : « Mercredi 18 novembre 2026 à 15h22 ».
function frenchWhen(iso) {
  if (!iso) return 'Dès que possible';
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
  const t = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${day.charAt(0).toUpperCase()}${day.slice(1)} à ${t.hour}h${t.minute}`;
}

// E-mail de course au format Rennes VTC (HTML + texte). audience 'client' : avec le prix, sans lien de suivi ;
// audience 'orderer' (donneur d'ordre) : avec le lien de suivi en direct, sans le prix.
async function sendRideMail({ rideId, to, subject, kind, audience, reason }) {
  if (!to) return;
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('id, client_id, client_name, scheduled_at, pickup_address, dropoff_address, vehicle_category, price, payment_method, service_type, duration_hours, tracking_token, driver_id, extra_driver_ids, white_label')
    .eq('id', rideId)
    .single();
  // Marque blanche : aucun e-mail automatique, l'expediteur et le contenu portent le nom de la societe.
  if (!ride || ride.white_label) return;
  const extraDrivers = !['received', 'refused'].includes(kind) ? await loadExtraDrivers(ride.extra_driver_ids, ride.vehicle_category) : [];
  let passenger = ride.client_name;
  if (!passenger && ride.client_id) {
    const { data: p } = await supabaseAdmin.from('profiles').select('full_name').eq('id', ride.client_id).single();
    passenger = p?.full_name;
  }
  let driver = null;
  if (ride.driver_id && !['received', 'refused'].includes(kind)) {
    const [{ data: profile }, vehicle] = await Promise.all([
      supabaseAdmin.from('profiles').select('full_name').eq('id', ride.driver_id).single(),
      pickVehicle(ride.driver_id, ride.vehicle_category),
    ]);
    driver = { firstName: (profile?.full_name || '').split(' ')[0] || null, vehicleName: vehicle?.display_name || null, plate: vehicle?.plate || null };
  }
  const { html, text } = buildRideMail({
    kind,
    ride: {
      gamme: ride.vehicle_category, reason, passenger, whenText: frenchWhen(ride.scheduled_at), pickup: ride.pickup_address, dropoff: ride.dropoff_address,
      mad: ride.service_type === 'mise_a_disposition', durationHours: ride.duration_hours, ref: String(ride.id).slice(0, 8).toUpperCase(),
      showPrice: audience === 'client' && kind !== 'refused', price: ride.price, paymentLabel: PAYMENT_LABELS[ride.payment_method] ?? '',
    },
    driver,
    extraDrivers,
    trackingUrl: audience === 'orderer' && ride.tracking_token ? `${BASE_URL}/suivi/${ride.tracking_token}` : null,
  });
  await sendEmail(to, subject, text, undefined, html);
}

// Lien signe vers le bon de commande : s'ouvre depuis l'e-mail sans connexion, valable uniquement pour ce chauffeur et cette course.
const signSecret = () => process.env.LINK_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || 'dev';
const oldSignSecret = () => process.env.SUPABASE_SERVICE_ROLE_KEY || 'dev'; // liens deja envoyes par e-mail, signes avant LINK_SECRET
const hmac = (secret, text) => crypto.createHmac('sha256', secret).update(text).digest('hex').slice(0, 40);
function bonSignature(rideId, driverId) {
  return hmac(signSecret(), `${rideId}:${driverId}`);
}
const validBonSig = (rideId, driverId, sig) => safeEqual(sig, hmac(signSecret(), `${rideId}:${driverId}`)) || safeEqual(sig, hmac(oldSignSecret(), `${rideId}:${driverId}`));
function bonUrl(rideId, driverId) {
  return `${BASE_URL}/public/bon-commande/${rideId}?d=${driverId}&sig=${bonSignature(rideId, driverId)}`;
}

// Tablette d'accueil : image de bienvenue avec le nom du client (ou le nom choisi dans le back-office).
function accueilSignature(rideId) {
  return hmac(signSecret(), `accueil:${rideId}`);
}
const validAccueilSig = (rideId, sig) => safeEqual(sig, hmac(signSecret(), `accueil:${rideId}`)) || safeEqual(sig, hmac(oldSignSecret(), `accueil:${rideId}`));
function accueilUrl(rideId, width) {
  return `${BASE_URL}/public/accueil/${rideId}?sig=${accueilSignature(rideId)}${width ? `&w=${width}` : ''}`;
}
// Tablette toute prete envoyee par l'admin pour cette course (remplace celle qui porte le nom du client) : un JPEG par course dans le stockage.
const ACCUEIL_BUCKET = 'accueil-files';
const accueilFilePath = (rideId) => `${rideId}.jpg`;
async function customAccueil(rideId) {
  const { data, error } = await supabaseAdmin.storage.from(ACCUEIL_BUCKET).download(accueilFilePath(rideId));
  return error || !data ? null : Buffer.from(await data.arrayBuffer());
}
async function sendAccueil(res, rideId, width, download) {
  const { data: ride } = await supabaseAdmin.from('rides').select('*').eq('id', rideId).single();
  if (!ride) return res.status(404).send('Course introuvable');
  if (download) res.set('Content-Disposition', 'attachment; filename="tablette-accueil.jpg"');
  const custom = await customAccueil(rideId);
  if (custom) {
    const w = Math.min(Math.max(parseInt(width, 10) || 0, 300), 2400);
    const out = width ? await require('sharp')(custom).resize({ width: w, withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer() : custom;
    return res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-cache' }).send(out);
  }
  let name = ride.welcome_name || ride.client_name;
  if (!name && ride.client_id) name = (await supabaseAdmin.from('profiles').select('full_name').eq('id', ride.client_id).single()).data?.full_name;
  try {
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-cache' }).send(await renderAccueil(name, width));
  } catch (e) {
    console.error('tablette accueil :', e.message);
    res.status(500).send('Image indisponible');
  }
}
// E-mail au chauffeur qui vient d'accepter une course : meme design, avec le bon de commande a la place du suivi (PDF aussi en piece jointe).
async function sendDriverRideMail({ bonData, pdf }) {
  const { ride, driver } = bonData;
  if (!driver?.email) return;
  const bags = ride.luggage_count || 0;
  const { html, text } = buildRideMail({
    kind: 'driver_accepted',
    ride: {
      gamme: ride.vehicle_category, passenger: ride.client_name, whenText: frenchWhen(ride.scheduled_at), pickup: ride.pickup_address, dropoff: ride.dropoff_address,
      mad: ride.service_type === 'mise_a_disposition', durationHours: ride.duration_hours, ref: String(ride.id).slice(0, 8).toUpperCase(),
      showPrice: true, price: ride.price, paymentLabel: PAYMENT_LABELS[ride.payment_method] ?? '', clientPhone: ride.client_phone,
      paxText: `${ride.passenger_count || 1} passager${(ride.passenger_count || 1) > 1 ? 's' : ''}${bags ? ` · ${bags} bagage${bags > 1 ? 's' : ''}` : ''}`,
    },
    bonUrl: bonUrl(ride.id, driver.id),
    accueilUrl: accueilUrl(ride.id, 1100),
    accueilFullUrl: accueilUrl(ride.id),
  });
  await sendEmail(driver.email, 'Bon de commande - course acceptee', text, [{ filename: 'bon-commande.pdf', content: pdf.toString('base64') }], html);
}

async function sendTrackingEmail(rideId, step) {
  const { data: ride } = await supabaseAdmin.from('rides').select('orderer_email, pickup_address, service_type').eq('id', rideId).single();
  if (!ride?.orderer_email) return;
  const texts = trackingTexts(step, ride.service_type === 'mise_a_disposition');
  if (!texts) return;
  await sendRideMail({ rideId, to: ride.orderer_email, subject: `${texts[0]} - ${ride.pickup_address}`, kind: step, audience: 'orderer' });
}

const app = express();
catchAsyncErrors(app); // doit preceder toute route : une erreur dans une route ne plante plus le serveur
const PORT = process.env.PORT || 3000;
app.disable('x-powered-by');
// Derriere le proxy de Render : req.ip doit etre l adresse du visiteur (limites par IP).
app.set('trust proxy', 1);

app.use(securityHeaders);
app.use(cors(corsOptions(BASE_URL)));
app.use(express.json({ limit: '1mb' }));
// Le back-office doit toujours se recharger a jour (sinon un navigateur ouvert garde l'ancienne version).
app.use('/admin', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use(express.static(path.join(__dirname, '../public')));

app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'Rennes VTC API en ligne' });
});

async function requireSupabaseUser(req, res, next) {
  const token = req.get('authorization')?.replace('Bearer ', '') || (req.method === 'GET' ? req.query.token : null);
  if (!token) return res.status(401).json({ error: 'Non authentifie' });
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) return res.status(401).json({ error: 'Non authentifie' });
  req.user = data.user;
  next();
}

async function requireAdmin(req, res, next) {
  await requireSupabaseUser(req, res, async () => {
    const { data: profile } = await supabaseAdmin.from('profiles').select('role, is_owner').eq('id', req.user.id).single();
    if (profile?.role !== 'admin' && !profile?.is_owner) return res.status(403).json({ error: 'Reserve a l administrateur' });
    next();
  });
}

// Cree un compte chauffeur (reserve a l'admin, en attendant le vrai back-office de gestion de flotte).
app.post('/admin/chauffeurs', requireAdmin, async (req, res) => {
  const { email, password, vehicle_category, driver_role, can_create_rides, can_edit_price, full_name, phone } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'email et password sont requis' });
  }

  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { role: 'chauffeur' },
    app_metadata: { role: 'chauffeur' },
  });

  if (error) {
    return res.status(400).json({ error: error.message });
  }

  // Le role est ecrit explicitement : le trigger de creation (migration 039) donne « client » a ce stade, app_metadata n'etant pas encore pose.
  const { error: profileError } = await supabaseAdmin
    .from('profiles')
    .update({ role: 'chauffeur', vehicle_category, vehicle_categories: [vehicle_category], driver_role, can_create_rides: !!can_create_rides, can_edit_price: !!can_edit_price, full_name: full_name?.trim() || null, phone: phone?.trim() || null })
    .eq('id', data.user.id);
  if (profileError) return res.status(500).json({ error: `Compte cree mais profil chauffeur non enregistre : ${profileError.message}` });

  res.status(201).json({ id: data.user.id, email: data.user.email });
});

// La gamme d'un chauffeur (utilisee pour le dispatch) suit celle de son vehicule.
app.patch('/admin/chauffeurs/:id/category', requireAdmin, async (req, res) => {
  const { vehicle_category } = req.body;
  if (!['confort', 'affaires', 'van'].includes(vehicle_category)) return res.status(400).json({ error: 'Gamme inconnue' });
  // Un chauffeur sur une seule gamme change de gamme ; un chauffeur sur plusieurs gammes gagne celle du vehicule.
  const { data: current } = await supabaseAdmin.from('profiles').select('vehicle_categories').eq('id', req.params.id).eq('role', 'chauffeur').single();
  const existing = current?.vehicle_categories ?? [];
  const { count: vehicleCount } = await supabaseAdmin.from('vehicles').select('*', { count: 'exact', head: true }).eq('driver_id', req.params.id);
  // Un seul vehicule et une seule gamme : la gamme du chauffeur suit celle du vehicule. Sinon (plusieurs vehicules ou
  // gammes, ou nouvelle assignation) la gamme est ajoutee sans rien retirer.
  const replace = req.body.mode !== 'add' && existing.length <= 1 && (vehicleCount ?? 0) <= 1;
  const vehicle_categories = replace ? [vehicle_category] : [...new Set([...existing, vehicle_category])];
  const primary = replace || !existing.length ? vehicle_category : (await supabaseAdmin.from('profiles').select('vehicle_category').eq('id', req.params.id).single()).data?.vehicle_category ?? vehicle_category;
  const { error } = await supabaseAdmin.from('profiles').update({ vehicle_category: vehicle_categories.includes(primary) ? primary : vehicle_category, vehicle_categories }).eq('id', req.params.id).eq('role', 'chauffeur');
  if (error) return res.status(400).json({ error: error.message });
  res.json({ ok: true });
});

// ---- Chat d'une course : client / donneur d'ordre <-> chauffeur ----
// Les messages ne sont lisibles et ecrits que via le serveur (table sans acces direct). Le chat est ouvert
// des qu'un chauffeur est attribue ; l'ecriture s'arrete a la fin de la course.
const CHAT_MAX = 1000;

async function loadChat(rideId) {
  const { data } = await supabaseAdmin.from('ride_messages').select('id, sender_role, body, created_at').eq('ride_id', rideId).order('created_at', { ascending: true }).limit(500);
  return (data ?? []).map((m) => ({ id: m.id, role: m.sender_role, body: m.body, created_at: m.created_at }));
}

async function postChat(ride, role, senderId, rawBody) {
  const body = String(rawBody ?? '').trim().slice(0, CHAT_MAX);
  if (!body) return { error: 'Message vide', status: 400 };
  if (!ride.driver_id || ride.status !== 'accepted') return { error: "Le chat est ferme : aucun chauffeur n'est engage sur cette course.", status: 400 };
  const { error } = await supabaseAdmin.from('ride_messages').insert({ ride_id: ride.id, sender_role: role, sender_id: senderId, body });
  if (error) return { error: error.message, status: 400 };
  // Previent l'autre partie : le chauffeur pousse vers le client, le client ou le donneur d'ordre vers le chauffeur.
  const toId = role === 'chauffeur' ? ride.client_id : ride.driver_id;
  if (toId) {
    const { data: to } = await supabaseAdmin.from('profiles').select('push_token').eq('id', toId).single();
    await sendPush([to?.push_token], role === 'chauffeur' ? 'Message de votre chauffeur' : role === 'client' ? 'Message du client' : "Message du donneur d'ordre", body.slice(0, 120));
  }
  return { ok: true };
}

async function chatRide(req, res) {
  const { data: ride } = await supabaseAdmin.from('rides').select('id, client_id, driver_id, status').eq('id', req.params.rideId).single();
  const role = ride && (ride.driver_id === req.user.id ? 'chauffeur' : ride.client_id === req.user.id ? 'client' : null);
  if (!role) { res.status(404).json({ error: 'Course introuvable' }); return {}; }
  return { ride, role };
}

app.get('/rides/:rideId/messages', requireSupabaseUser, async (req, res) => {
  const { ride } = await chatRide(req, res);
  if (!ride) return;
  res.json({ open: !!ride.driver_id && ride.status === 'accepted', messages: await loadChat(ride.id) });
});

const chatLimit = limit({ max: 30, windowMs: 60000, by: 'user' });
app.post('/rides/:rideId/messages', requireSupabaseUser, chatLimit, async (req, res) => {
  const { ride, role } = await chatRide(req, res);
  if (!ride) return;
  const result = await postChat(ride, role, req.user.id, req.body.body);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.status(201).json({ ok: true });
});

// Donneur d'ordre : meme chat, depuis son lien de suivi (le jeton fait office d'identifiant).
async function chatRideByToken(req, res) {
  const { data: ride } = await supabaseAdmin.from('rides').select('id, client_id, driver_id, status').eq('tracking_token', String(req.params.token).slice(0, 64)).maybeSingle();
  if (!ride) res.status(404).json({ error: 'Suivi introuvable' });
  return ride;
}

app.get('/public/track/:token/messages', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const ride = await chatRideByToken(req, res);
  if (!ride) return;
  res.json({ open: !!ride.driver_id && ride.status === 'accepted', messages: await loadChat(ride.id) });
});

app.post('/public/track/:token/messages', limit({ max: 20, windowMs: 60000 }), async (req, res) => {
  const ride = await chatRideByToken(req, res);
  if (!ride) return;
  const result = await postChat(ride, 'donneur_ordre', null, req.body.body);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.status(201).json({ ok: true });
});

// Attribue directement une course a un chauffeur (meme en dispatch automatique) : elle passe en « acceptee »
// et tout le monde est prevenu comme si le chauffeur l'avait acceptee lui-meme.
app.post('/admin/rides/:id/assign', requireAdmin, async (req, res) => {
  const { data: ride } = await supabaseAdmin.from('rides').select('id, status, extra_driver_ids, pickup_address, dropoff_address').eq('id', req.params.id).single();
  if (!ride) return res.status(404).json({ error: 'Reservation introuvable' });
  if (['completed', 'cancelled'].includes(ride.status)) return res.status(400).json({ error: 'Cette course est terminee ou annulee.' });
  const { data: driver } = await supabaseAdmin.from('profiles').select('id, push_token').eq('id', req.body.driverId).eq('role', 'chauffeur').single();
  if (!driver) return res.status(400).json({ error: 'Chauffeur introuvable' });

  // Le nouveau chauffeur principal ne peut pas rester dans la liste des supplementaires.
  const { error } = await supabaseAdmin.from('rides').update({ driver_id: driver.id, status: 'accepted', dispatched_to: null, extra_driver_ids: (ride.extra_driver_ids ?? []).filter((id) => id !== driver.id) }).eq('id', ride.id);
  if (error) return res.status(400).json({ error: error.message });
  await sendPush([driver.push_token], 'Course attribuee', `${ride.pickup_address} -> ${ride.dropoff_address}`, { channelId: 'courses_v2' });
  await announceAccepted(ride.id);
  res.json({ ok: true });
});

// Definit les chauffeurs supplementaires d'une mission (plusieurs chauffeurs sur la meme course) : liste complete a chaque appel.
// Les nouveaux sont prevenus tout de suite si la course est acceptee ; sinon ils le sont a l'acceptation (deferNotify : l'appelant previent lui-meme).
app.post('/admin/rides/:id/extra-drivers', requireAdmin, async (req, res) => {
  const { data: ride } = await supabaseAdmin.from('rides').select('id, status, driver_id, extra_driver_ids').eq('id', req.params.id).single();
  if (!ride) return res.status(404).json({ error: 'Reservation introuvable' });
  if (['completed', 'cancelled'].includes(ride.status)) return res.status(400).json({ error: 'Cette course est terminee ou annulee.' });
  const wanted = [...new Set((Array.isArray(req.body.driverIds) ? req.body.driverIds : []).map(String))].filter((id) => id !== ride.driver_id);
  const { data: valid } = wanted.length ? await supabaseAdmin.from('profiles').select('id').eq('role', 'chauffeur').in('id', wanted) : { data: [] };
  const ids = (valid ?? []).map((d) => d.id);
  const { error } = await supabaseAdmin.from('rides').update({ extra_driver_ids: ids }).eq('id', ride.id);
  if (error) return res.status(400).json({ error: error.message });
  if (ride.status === 'accepted' && !req.body.deferNotify) await notifyExtraDrivers(ride.id, ids.filter((id) => !(ride.extra_driver_ids ?? []).includes(id)));
  res.json({ ok: true, extraDriverIds: ids });
});

// Supprime definitivement une reservation (demande explicite de l'admin, confirmee dans l'interface).
app.delete('/admin/rides/:id', requireAdmin, async (req, res) => {
  const { error, count } = await supabaseAdmin.from('rides').delete({ count: 'exact' }).eq('id', req.params.id);
  if (error) return res.status(400).json({ error: error.message });
  if (!count) return res.status(404).json({ error: 'Reservation introuvable' });
  res.json({ ok: true });
});

// Supprime un chauffeur. Sans historique de courses : suppression complete du compte. Avec historique :
// archivage (plus aucun acces, historique et chiffres conserves).
app.delete('/admin/chauffeurs/:id', requireAdmin, async (req, res) => {
  const id = req.params.id;
  const { data: profile } = await supabaseAdmin.from('profiles').select('role').eq('id', id).single();
  if (profile?.role !== 'chauffeur') return res.status(404).json({ error: 'Chauffeur introuvable' });

  const { count: active } = await supabaseAdmin.from('rides').select('*', { count: 'exact', head: true })
    .in('status', ['dispatched', 'accepted']).or(`driver_id.eq.${id},dispatched_to.eq.${id}`);
  if (active) return res.status(400).json({ error: `Ce chauffeur a ${active} course(s) en cours ou qui lui sont destinees. Redispatchez-les ou terminez-les avant de le supprimer.` });

  const { count: history } = await supabaseAdmin.from('rides').select('*', { count: 'exact', head: true }).eq('driver_id', id);
  await supabaseAdmin.from('vehicles').update({ driver_id: null }).eq('driver_id', id);
  if (!history) {
    const { error } = await supabaseAdmin.auth.admin.deleteUser(id);
    if (!error) return res.json({ ok: true, deleted: true });
  }
  // L'adresse email est liberee (renommee) pour pouvoir etre reutilisee par un nouveau compte.
  const archivedEmail = `ancien-${id}@archive.invalid`;
  await supabaseAdmin.from('profiles').update({ role: 'ancien', push_token: null, online_status: false, email: archivedEmail }).eq('id', id);
  await supabaseAdmin.auth.admin.updateUserById(id, { email: archivedEmail, ban_duration: '876000h' });
  res.json({ ok: true, archived: true });
});

// Definit un nouveau mot de passe pour un chauffeur (reserve a l'admin). Le mot de passe n'est ni journalise ni renvoye.
app.post('/admin/chauffeurs/:id/password', requireAdmin, async (req, res) => {
  const password = String(req.body.password ?? '');
  if (password.length < 8) return res.status(400).json({ error: 'Le mot de passe doit faire au moins 8 caracteres.' });
  const { data: profile } = await supabaseAdmin.from('profiles').select('role').eq('id', req.params.id).single();
  if (profile?.role !== 'chauffeur') return res.status(404).json({ error: 'Chauffeur introuvable' });
  const { error } = await supabaseAdmin.auth.admin.updateUserById(req.params.id, { password });
  if (error) return res.status(400).json({ error: error.message });
  res.json({ ok: true });
});

// Modifie les coordonnees, la gamme, le role, les permissions et les infos legales d'un chauffeur existant.
app.patch('/admin/chauffeurs/:id', requireAdmin, async (req, res) => {
  const { driver_role, can_create_rides, can_edit_price, full_name, vtc_card_number, siret } = req.body;
  // Gammes : au moins une ; la gamme principale reste la meme tant qu'elle fait partie de la liste.
  const categories = Array.isArray(req.body.vehicle_categories) ? req.body.vehicle_categories.filter((c) => ['confort', 'affaires', 'van'].includes(c)) : null;
  if (categories && categories.length === 0) return res.status(400).json({ error: 'Choisissez au moins une gamme.' });
  let vehicle_category, vehicle_categories;
  if (categories) {
    const { data: current } = await supabaseAdmin.from('profiles').select('vehicle_category').eq('id', req.params.id).single();
    vehicle_categories = categories;
    vehicle_category = categories.includes(current?.vehicle_category) ? current.vehicle_category : categories[0];
  }
  // L'adresse e-mail sert a se connecter : changee a part, avant le reste (une adresse refusee n'enregistre rien).
  if (req.body.email !== undefined) {
    const changed = await changeDriverEmail(supabaseAdmin, req.params.id, req.body.email);
    if (changed.error) return res.status(400).json({ error: changed.error });
  }
  const { error } = await supabaseAdmin
    .from('profiles')
    .update({
      vehicle_category, vehicle_categories, driver_role,
      can_create_rides: !!can_create_rides, can_edit_price: !!can_edit_price,
      ...(req.body.is_owner !== undefined ? { is_owner: !!req.body.is_owner } : {}),
      full_name: full_name || null, vtc_card_number: vtc_card_number || null, siret: siret || null,
      ...(req.body.phone !== undefined ? { phone: String(req.body.phone).trim() || null } : {}),
      ...(req.body.address !== undefined ? { address: String(req.body.address).trim() || null } : {}),
    })
    .eq('id', req.params.id)
    .eq('role', 'chauffeur');
  if (error) return res.status(400).json({ error: error.message });
  res.json({ ok: true });
});

// Rassemble toutes les donnees necessaires au bon de commande (billet collectif)
// d'une course : identite de l'entreprise, du chauffeur et du vehicule assigne.
// asDriverId : bon d'un chauffeur supplementaire (son identite et son vehicule) ; par defaut le chauffeur principal.
async function fetchBonCommandeData(rideId, asDriverId) {
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('id, client_id, client_name, client_phone, driver_id, extra_driver_ids, vehicle_category, pickup_address, dropoff_address, price, service_type, duration_hours, created_at, scheduled_at, payment_method, passenger_count, luggage_count, child_seats, booster_seats, child_ages, client_note, driver_note, stop_addresses, round_trip, return_scheduled_at, transport_type, transport_number')
    .eq('id', rideId)
    .single();
  if (!ride) return null;

  if (!ride.client_name && ride.client_id) {
    const { data: client } = await supabaseAdmin.from('profiles').select('email, phone, full_name').eq('id', ride.client_id).single();
    ride.client_name = client?.full_name || client?.email || null;
    ride.client_phone = client?.phone ?? null;
  }

  const driverId = asDriverId && isRideDriver(ride, asDriverId) ? asDriverId : ride.driver_id;
  const [{ data: company }, { data: driver }, { data: vehicle }] = await Promise.all([
    supabaseAdmin.from('app_settings').select('company_legal_name, company_siret, company_address, logo_url').eq('id', true).single(),
    driverId
      ? supabaseAdmin.from('profiles').select('id, email, full_name, vtc_card_number, siret').eq('id', driverId).single()
      : Promise.resolve({ data: null }),
    driverId
      ? pickVehicle(driverId, ride.vehicle_category).then((data) => ({ data }))
      : Promise.resolve({ data: null }),
  ]);

  return { ride, company, driver, vehicle };
}

// Previent l'admin par email qu'une nouvelle demande de course attend un dispatch,
// et confirme au client que sa demande a bien ete recue.
// Droits d'un compte connecte (lus cote serveur) : administrateur ou proprietaire.
async function isStaffUser(userId) {
  const { data } = await supabaseAdmin.from('profiles').select('role, is_owner').eq('id', userId).single();
  return data?.role === 'admin' || !!data?.is_owner;
}
const notifyLimit = limit({ max: 30, windowMs: 60000, by: 'user' });
const newRideLimit = limit({ max: 8, windowMs: 3600000, by: 'user' }); // un client ne declenche pas plus de 8 annonces par heure (les admins ne sont pas limites)

app.post('/notify/new-ride', requireSupabaseUser, notifyLimit, async (req, res) => {
  const { rideId } = req.body;
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('pickup_address, dropoff_address, vehicle_category, price, payment_method, scheduled_at, client_id, client_email')
    .eq('id', rideId)
    .single();
  if (!ride) return res.json({ ok: true });
  // Seul le client de la course, un admin ou le proprietaire peut annoncer une demande.
  const staff = await isStaffUser(req.user.id);
  if (ride.client_id !== req.user.id && !staff) return res.status(403).json({ error: 'Course non concernee' });
  if (!staff) { newRideLimit(req, res, () => {}); if (res.headersSent) return; }
  const fromAdmin = staff && !!req.body.fromAdmin;
  const checked = await verifyRidePrice(rideId).catch((e) => { console.error('verification du prix :', e.message); return null; });
  if (checked && checked.price !== undefined) ride.price = checked.price;

  autoDispatchPending().catch((e) => console.error('auto-dispatch', e));
  // Une reservation saisie par l'admin n'a pas besoin de le prevenir lui-meme.
  if (!fromAdmin) {
    await notifyOwners('Nouvelle demande de course', `${ride.pickup_address} -> ${ride.dropoff_address}`);
    await sendAdminEmail(
      'Nouvelle demande de course',
      `${formatRideRecap(ride)}\n\nConnectez-vous a l'espace admin pour dispatcher cette course.`
    );
  }

  const { data: client } = ride.client_id
    ? await supabaseAdmin.from('profiles').select('email').eq('id', ride.client_id).single()
    : { data: null };
  const to = client?.email || ride.client_email;
  if (to) {
    await sendRideMail({ rideId, to, subject: 'Votre demande de course a bien ete recue', kind: 'received', audience: 'client' });
  }
  res.json({ ok: true });
});

// Previent le ou les chauffeurs concernes qu'une course leur a ete dispatchee.
// Refus d'une reservation (back-office, ou proprietaire dans l'appli chauffeur) : la course est cloturee et n'est plus
// proposee a personne ; le client recoit une notification et un e-mail d'excuses, avec le motif s'il a ete saisi.
async function refuseRide(rideId, rawReason) {
  const reason = String(rawReason ?? '').trim().slice(0, 500);
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('id, status, client_id, client_email, orderer_email, driver_id, extra_driver_ids, scheduled_at, pickup_address, dropoff_address, white_label')
    .eq('id', rideId)
    .single();
  if (!ride) return { status: 404, body: { error: 'Reservation introuvable' } };
  if (!['pending', 'dispatched', 'accepted'].includes(ride.status)) return { status: 400, body: { error: 'Cette reservation ne peut plus etre refusee.' } };
  const { error } = await supabaseAdmin.from('rides').update({ status: 'cancelled', refused_at: new Date().toISOString(), dispatched_to: null, alert_until: null, driver_lat: null, driver_lng: null }).eq('id', ride.id);
  if (error) return { status: 400, body: { error: error.message } };

  const trajet = `${ride.pickup_address} -> ${ride.dropoff_address}`;
  const driverIds = [ride.driver_id, ...(ride.extra_driver_ids ?? [])].filter(Boolean);
  if (driverIds.length) {
    const { data: drivers } = await supabaseAdmin.from('profiles').select('push_token').in('id', driverIds);
    await sendPush((drivers ?? []).map((d) => d.push_token), 'Course annulee', trajet, { channelId: 'courses_v2' });
  }
  let clientTo = ride.client_email;
  if (ride.client_id) {
    const { data: c } = await supabaseAdmin.from('profiles').select('email, push_token').eq('id', ride.client_id).single();
    clientTo = clientTo || c?.email;
    await sendPush([c?.push_token], 'Course refusee', reason ? `Votre course a ete refusee. Motif : ${reason}` : 'Nous sommes desoles : votre course a ete refusee.');
  }
  const recipients = [...new Set((ride.white_label ? [] : [clientTo, ride.orderer_email]).filter(Boolean).map((a) => a.trim().toLowerCase()))];
  for (const to of recipients) {
    await sendRideMail({ rideId: ride.id, to, subject: 'Votre réservation Rennes VTC n’a pas pu être acceptée', kind: 'refused', audience: 'client', reason }).catch((e) => console.error('mail de refus', e.message));
  }
  syncGoogleAgendaSoon(); // retire l'evenement de Google Agenda
  return { status: 200, body: { ok: true, emailed: recipients, whiteLabel: !!ride.white_label } };
}

app.post('/admin/rides/:rideId/refuse', requireAdmin, async (req, res) => {
  const result = await refuseRide(req.params.rideId, req.body?.reason);
  res.status(result.status).json(result.body);
});

app.post('/notify/dispatch', requireSupabaseUser, notifyLimit, async (req, res) => {
  const { rideId, repeat } = req.body;
  if (!(await isStaffUser(req.user.id))) return res.status(403).json({ error: 'Reserve a l administrateur' });
  if (repeat) {
    // Relance chaque minute : les refus precedents sont oublies.
    await supabaseAdmin.from('rides').update({ alert_until: new Date(Date.now() + RELANCE_MINUTES * 60000).toISOString(), declined_by: [] }).eq('id', rideId).eq('status', 'dispatched');
  }
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('pickup_address, dropoff_address, vehicle_category, dispatched_to, declined_by')
    .eq('id', rideId)
    .single();
  if (!ride) return res.json({ ok: true });

  await sendPush(
    await dispatchTokens(ride),
    'Nouvelle course disponible',
    `${ride.pickup_address} -> ${ride.dropoff_address}`,
    { channelId: 'courses_v2' }
  );
  res.json({ ok: true });
});

// Previent le client qu'un chauffeur a accepte sa course (push + email avec
// les coordonnees du chauffeur et un rappel complet de la reservation).
app.post('/notify/accepted', requireSupabaseUser, notifyLimit, async (req, res) => {
  const { data: assigned } = await supabaseAdmin.from('rides').select('driver_id, pickup_address, dropoff_address').eq('id', req.body.rideId).single();
  if (!assigned) return res.status(404).json({ error: 'Course introuvable' });
  if (assigned.driver_id !== req.user.id && !(await isStaffUser(req.user.id))) return res.status(403).json({ error: 'Course non attribuee a ce chauffeur' });
  if (assigned?.driver_id && assigned.driver_id !== req.user.id) {
    // Un chauffeur attribue par quelqu'un d'autre est prevenu ; reserve a l'admin pour qu'un compte client ne puisse pas declencher d'alerte.
    const { data: caller } = await supabaseAdmin.from('profiles').select('role, is_owner').eq('id', req.user.id).single();
    if (caller?.role === 'admin' || caller?.is_owner) {
      const { data: d } = await supabaseAdmin.from('profiles').select('push_token').eq('id', assigned.driver_id).single();
      await sendPush([d?.push_token], 'Course attribuee', `${assigned.pickup_address} -> ${assigned.dropoff_address}`, { channelId: 'courses_v2' });
    }
  }
  await announceAccepted(req.body.rideId);
  res.json({ ok: true });
});

async function announceAccepted(rideId) {
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('client_id, client_email, orderer_email, driver_id, extra_driver_ids, pickup_address, dropoff_address, vehicle_category, price, payment_method, scheduled_at')
    .eq('id', rideId)
    .single();
  if (!ride) return;

  // Les courses sans compte client (web, admin, telephone) n'ont personne a prevenir
  // mais le chauffeur doit quand meme recevoir son bon de commande plus bas.
  const { data: client } = ride.client_id
    ? await supabaseAdmin.from('profiles').select('push_token, email').eq('id', ride.client_id).single()
    : { data: null };

  if (client) await sendPush([client.push_token], 'Chauffeur trouve', 'Un chauffeur a accepte votre course.');

  // Le donneur d'ordre recoit deja son propre email d'attribution (suivi) : pas de doublon a la meme adresse.
  const clientTo = client?.email || ride.client_email;
  if (clientTo && clientTo.toLowerCase() !== (ride.orderer_email ?? '').toLowerCase()) {
    await sendRideMail({ rideId, to: clientTo, subject: 'Un chauffeur a accepte votre course', kind: 'accepted', audience: 'client' });
  }

  await sendTrackingEmail(rideId, 'accepted');

  // Envoie le bon de commande (billet collectif) au chauffeur qui vient d'accepter.
  const bonData = await fetchBonCommandeData(rideId);
  if (bonData?.driver?.email) {
    const pdf = await buildBonCommandePdf(bonData);
    await sendDriverRideMail({ bonData, pdf });
  }
  await notifyExtraDrivers(rideId, ride.extra_driver_ids);
  syncGoogleAgendaSoon(); // Google Agenda du proprietaire (sans effet s'il n'est pas connecte)
}

// Chauffeurs supplementaires d'une mission : alerte et bon de commande a leur nom (meme document que le principal).
async function notifyExtraDrivers(rideId, ids) {
  for (const id of ids ?? []) {
    const bonData = await fetchBonCommandeData(rideId, id);
    if (!bonData?.driver?.email) continue;
    const { data: p } = await supabaseAdmin.from('profiles').select('push_token').eq('id', id).single();
    await sendPush([p?.push_token], 'Mission partagee', `${bonData.ride.pickup_address} -> ${bonData.ride.dropoff_address}`, { channelId: 'courses_v2' });
    await sendDriverRideMail({ bonData, pdf: await buildBonCommandePdf(bonData) });
  }
}

// Profil du chauffeur connecte, uniquement s'il a le droit de creer des reservations.
async function requireRideCreator(req, res, next) {
  await requireSupabaseUser(req, res, async () => {
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('role, can_create_rides, can_edit_price, is_owner, vehicle_category, vehicle_categories')
      .eq('id', req.user.id)
      .single();
    if (profile?.role !== 'chauffeur' || !(profile.can_create_rides || profile.is_owner)) {
      return res.status(403).json({ error: "Vous n'avez pas l'autorisation de creer des reservations." });
    }
    req.driverProfile = profile;
    next();
  });
}

// Admin, proprietaire ou chauffeur autorise a creer des reservations : acces au fichier clients.
async function requireStaff(req, res, next) {
  await requireSupabaseUser(req, res, async () => {
    const { data: profile } = await supabaseAdmin.from('profiles').select('role, can_create_rides, is_owner').eq('id', req.user.id).single();
    if (profile?.role !== 'admin' && !(profile?.role === 'chauffeur' && (profile.can_create_rides || profile.is_owner))) {
      return res.status(403).json({ error: 'Acces refuse' });
    }
    next();
  });
}
registerClients(app, requireStaff);
registerNavettes(app, requireAdmin, BASE_URL);
registerExport(app, requireAdmin);
// Quota gratuit partage (environ 100 lectures par jour) : limite par personne.
registerSaisieIA(app, '/admin/ai/parse-ride', requireAdmin, limit({ max: 15, windowMs: 60000, by: 'user' }));
registerSaisieIA(app, '/driver/ai/parse-ride', requireRideCreator, limit({ max: 5, windowMs: 60000, by: 'user' }));
registerAgendaTransport(app, requireSupabaseUser);
registerAvisCourse(app, requireSupabaseUser);
registerGoogleAgenda(app, requireAdmin);
registerDriverExtras(app, requireDriver, requireAdmin); // declarations de fonctions, deja disponibles ici

async function requireDriver(req, res, next) {
  await requireSupabaseUser(req, res, async () => {
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('role, vehicle_category, vehicle_categories')
      .eq('id', req.user.id)
      .single();
    if (profile?.role !== 'chauffeur') return res.status(403).json({ error: 'Reserve aux chauffeurs' });
    req.driverProfile = profile;
    next();
  });
}

// Chauffeurs auxquels une course peut etre attribuee (liste deroulante de l'app).
app.get('/driver/colleagues', requireDriver, async (req, res) => {
  const { data } = await supabaseAdmin
    .from('profiles')
    .select('id, full_name, email, vehicle_category, vehicle_categories, online_status')
    .eq('role', 'chauffeur')
    .not('vehicle_category', 'is', null)
    .order('full_name', { ascending: true });
  res.json(
    (data ?? []).map((d) => ({
      id: d.id,
      name: d.full_name || d.email,
      vehicle_category: d.vehicle_category,
      vehicle_categories: d.vehicle_categories ?? [d.vehicle_category],
      online: !!d.online_status,
      isMe: d.id === req.user.id,
    }))
  );
});

// Champs saisis par un chauffeur : memes controles a la creation et a la modification.
function driverRideFields(b) {
  if (!b.clientName || !b.clientPhone || !b.pickup?.address || !b.dropoff?.address || b.price == null) return { error: 'Champs manquants' };
  if (!['carte_a_bord', 'especes', 'compte'].includes(b.paymentMethod)) return { error: 'Mode de reglement invalide' };
  const mad = b.serviceType === 'mise_a_disposition';
  const hours = parseFloat(b.durationHours);
  const transport = transportOf(b.pickup.address, b.transportNumber);
  if (!transport.ok) return { error: transport.error };
  if (mad && !(hours > 0)) return { error: 'Duree de mise a disposition invalide' };
  return {
    fields: {
      client_name: b.clientName,
      transport_type: transport.type,
      transport_number: transport.number,
      client_phone: b.clientPhone,
      client_email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.clientEmail ?? '').trim()) ? b.clientEmail.trim() : null,
      pickup_address: b.pickup.address, pickup_lat: b.pickup.lat, pickup_lng: b.pickup.lng,
      dropoff_address: b.dropoff.address, dropoff_lat: b.dropoff.lat, dropoff_lng: b.dropoff.lng,
      stop_addresses: b.stopAddresses ?? [],
      scheduled_at: b.scheduledAt || null,
      payment_method: b.paymentMethod,
      service_type: mad ? 'mise_a_disposition' : 'trajet_simple',
      duration_hours: mad ? hours : null,
      price: b.price,
      passenger_count: Math.max(1, parseInt(b.passengerCount, 10) || 1),
      luggage_count: Math.max(0, parseInt(b.luggageCount, 10) || 0),
      child_seats: Math.max(0, parseInt(b.childSeats, 10) || 0),
      booster_seats: Math.max(0, parseInt(b.boosterSeats, 10) || 0),
      child_ages: b.childAges?.trim() || null,
    },
  };
}

// Cree une reservation saisie par un chauffeur : pour lui-meme, pour un collegue
// precis, ou dispatchee a tous les chauffeurs de sa gamme.
app.post('/driver/rides', requireRideCreator, async (req, res) => {
  const b = req.body;
  const { fields, error: invalid } = driverRideFields(b);
  if (invalid) return res.status(400).json({ error: invalid });

  const own = req.driverProfile.vehicle_categories ?? [req.driverProfile.vehicle_category];
  let category = own.includes(b.vehicleCategory) ? b.vehicleCategory : req.driverProfile.vehicle_category;
  let assignment = { status: 'accepted', driver_id: req.user.id, dispatched_to: null };
  if (b.assignTo && b.assignTo !== 'self') {
    assignment = { status: 'dispatched', driver_id: null, dispatched_to: null };
    if (b.assignTo !== 'all') {
      const { data: target } = await supabaseAdmin
        .from('profiles')
        .select('id, vehicle_category, vehicle_categories')
        .eq('id', b.assignTo)
        .eq('role', 'chauffeur')
        .single();
      if (!target?.vehicle_category) return res.status(400).json({ error: 'Chauffeur introuvable' });
      category = (target.vehicle_categories ?? []).includes(b.vehicleCategory) ? b.vehicleCategory : target.vehicle_category;
      // Collegue designe : la course lui est attribuee d'office, sans acceptation de sa part.
      assignment = { status: 'accepted', driver_id: target.id, dispatched_to: null };
    }
  }

  const { data: ride, error } = await supabaseAdmin
    .from('rides')
    .insert({
      client_id: null,
      ...fields,
      round_trip: !!b.roundTrip,
      return_scheduled_at: b.roundTrip ? b.returnAt || null : null,
      vehicle_category: category,
      created_by: 'chauffeur',
      creator_id: req.user.id,
      ...assignment,
    })
    .select()
    .single();
  if (error) return res.status(400).json({ error: error.message });
  saveClient(b.clientName, b.clientPhone, b.clientEmail).catch(() => {});

  const note = String(b.driverNote ?? '').trim().slice(0, 1000); // consigne entre chauffeurs, jamais visible du client
  if (note) await supabaseAdmin.from('ride_driver_notes').upsert({ ride_id: ride.id, body: note, updated_by: req.user.id, updated_at: new Date().toISOString() });

  // Course donnee a un collegue : il est prevenu et recoit son bon de commande.
  const given = assignment.status === 'accepted' && assignment.driver_id !== req.user.id;
  if (given) {
    const { data: to } = await supabaseAdmin.from('profiles').select('push_token').eq('id', assignment.driver_id).single();
    await sendPush([to?.push_token], 'Course attribuee', `${ride.pickup_address} -> ${ride.dropoff_address}`, { channelId: 'courses_v2' });
  }
  // Pour sa propre course : confirmation seulement si l'e-mail du client a ete donne.
  if (given || (assignment.status === 'accepted' && ride.client_email)) await announceAccepted(ride.id);

  if (assignment.status === 'dispatched') {
    let query = supabaseAdmin.from('profiles').select('push_token').eq('role', 'chauffeur').neq('id', req.user.id);
    query = assignment.dispatched_to ? query.eq('id', assignment.dispatched_to) : query.contains('vehicle_categories', [category]);
    const { data: targets } = await query;
    await sendPush((targets ?? []).map((t) => t.push_token), 'Nouvelle course disponible', `${ride.pickup_address} -> ${ride.dropoff_address}`, { channelId: 'courses_v2' });
  }
  res.status(201).json({ ok: true, id: ride.id, status: ride.status });
});

// Reservations que ce chauffeur a saisies et qu'il peut encore modifier (course pas commencee).
app.get('/driver/my-entries', requireRideCreator, async (req, res) => {
  const { data: rides, error } = await supabaseAdmin
    .from('rides')
    .select('id, client_name, client_phone, client_email, pickup_address, pickup_lat, pickup_lng, dropoff_address, dropoff_lat, dropoff_lng, stop_addresses, scheduled_at, created_at, payment_method, service_type, duration_hours, price, passenger_count, luggage_count, child_seats, booster_seats, child_ages, transport_number, vehicle_category, status, ride_step, driver_id, leg')
    .eq('creator_id', req.user.id)
    .in('status', ['pending', 'dispatched', 'accepted'])
    .eq('ride_step', 'not_started')
    .or(`scheduled_at.is.null,scheduled_at.gte.${new Date(Date.now() - 36 * 3600000).toISOString()}`) // les dates passees ne s'accumulent pas
    .order('scheduled_at', { ascending: true, nullsFirst: true })
    .limit(100);
  if (error) return res.status(500).json({ error: error.message });
  const ids = [...new Set(rides.map((r) => r.driver_id).filter(Boolean))];
  const { data: people } = ids.length ? await supabaseAdmin.from('profiles').select('id, full_name').in('id', ids) : { data: [] };
  const names = Object.fromEntries((people ?? []).map((p) => [p.id, p.full_name]));
  res.json(rides.map((r) => ({ ...r, driver_name: names[r.driver_id] ?? null })));
});

// Modification par le chauffeur qui a saisi la reservation. La gamme, l'attribution et l'aller-retour ne changent pas ici.
app.patch('/driver/rides/:rideId', requireRideCreator, async (req, res) => {
  const { data: ride } = await supabaseAdmin.from('rides').select('*').eq('id', req.params.rideId).maybeSingle();
  if (!ride || ride.creator_id !== req.user.id) return res.status(403).json({ error: 'Vous ne pouvez modifier que les reservations que vous avez saisies.' });
  if (!['pending', 'dispatched', 'accepted'].includes(ride.status) || ride.ride_step !== 'not_started') return res.status(409).json({ error: 'Cette course est commencee ou terminee : elle ne peut plus etre modifiee.' });
  const { fields, error: invalid } = driverRideFields(req.body);
  if (invalid) return res.status(400).json({ error: invalid });

  // Sans le droit de modifier le tarif, un nouveau prix doit etre celui que calcule le serveur.
  const canEditPrice = req.driverProfile.can_edit_price || req.driverProfile.is_owner;
  if (!canEditPrice && Number(fields.price) !== Number(ride.price)) {
    try {
      const expected = await expectedPrice({ ...ride, ...fields });
      if (expected != null) fields.price = expected;
    } catch (e) {
      console.error('modification chauffeur, prix :', e.message);
      return res.status(502).json({ error: 'Prix impossible a verifier pour le moment, reessayez.' });
    }
  }
  // Nouvel horaire : le rappel avant la course doit repartir.
  if (new Date(fields.scheduled_at ?? 0).getTime() !== new Date(ride.scheduled_at ?? 0).getTime()) fields.reminder_sent_at = null;

  const { data: saved, error } = await supabaseAdmin.from('rides').update(fields).eq('id', ride.id).eq('ride_step', 'not_started').in('status', ['pending', 'dispatched', 'accepted']).select('id');
  if (error) return res.status(400).json({ error: error.message });
  if (!saved.length) return res.status(409).json({ error: 'La course vient de changer : rechargez puis recommencez.' });

  const others = [ride.driver_id, ...(ride.extra_driver_ids ?? [])].filter((id) => id && id !== req.user.id);
  if (others.length) {
    const { data: drivers } = await supabaseAdmin.from('profiles').select('push_token').in('id', others);
    await sendPush((drivers ?? []).map((d) => d.push_token), 'Course modifiee', `${fields.pickup_address} -> ${fields.dropoff_address}`, { channelId: 'courses_v2' });
  }
  saveClient(fields.client_name, fields.client_phone, fields.client_email).catch(() => {});
  syncGoogleAgendaSoon();
  res.json({ ok: true, price: fields.price });
});

// Chauffeurs a prevenir pour une course en dispatch (ceux qui l'ont refusee en sont exclus).
async function dispatchTokens(ride, excludeId) {
  let q = supabaseAdmin.from('profiles').select('id, push_token').eq('role', 'chauffeur');
  q = ride.dispatched_to ? q.eq('id', ride.dispatched_to) : q.contains('vehicle_categories', [ride.vehicle_category]);
  const { data } = await q;
  return (data ?? []).filter((d) => d.id !== excludeId && !(ride.declined_by ?? []).includes(d.id)).map((d) => d.push_token);
}

const RELANCE_MINUTES = 60; // les rappels s'arretent d'eux-memes apres cette duree

// Rappel chaque minute des courses dont l'admin a demande la relance, jusqu'a acceptation (ou fin du delai).
async function repeatDispatchAlerts() {
  const { data: rides } = await supabaseAdmin
    .from('rides')
    .select('id, pickup_address, dropoff_address, vehicle_category, dispatched_to, declined_by')
    .eq('status', 'dispatched')
    .gt('alert_until', new Date().toISOString());
  for (const ride of rides ?? []) {
    await sendPush(await dispatchTokens(ride), 'Course toujours disponible', `${ride.pickup_address} -> ${ride.dropoff_address}`, { channelId: 'courses_v2' });
  }
}

// Envoie des exemples des e-mails de course (client et donneur d'ordre) a une adresse, pour verifier leur rendu.
app.post('/admin/mail-test', requireAdmin, async (req, res) => {
  const to = String(req.body.to || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(400).json({ error: 'Adresse invalide' });
  const base = { passenger: 'Test Test', whenText: 'Mercredi 18 novembre 2026 à 15h22', pickup: '19 Place de la Gare, 35000 Rennes', dropoff: 'Aéroport de Rennes, Saint-Jacques-de-la-Lande', ref: '947DA825', paymentLabel: 'Carte bancaire à bord', price: 90 };
  const samples = [
    ['[TEST] Client - demande reçue', 'received', 'client', 'affaires', null, null],
    ['[TEST] Client - chauffeur affecté (Camry)', 'accepted', 'client', 'confort', 'Toyota Camry Lounge', 'GC-467-TM'],
    ["[TEST] Donneur d'ordre - chauffeur affecté (Classe E)", 'accepted', 'orderer', 'affaires', 'Mercedes Classe E', 'GC-467-TM'],
    ["[TEST] Donneur d'ordre - passager à bord (Van)", 'on_board', 'orderer', 'van', 'Mercedes Classe V', 'GH-114-PG'],
  ];
  const { data: real } = await supabaseAdmin.from('rides').select('id, driver_id').not('driver_id', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (real) {
    const { html, text } = buildRideMail({
      kind: 'driver_accepted', ride: { ...base, gamme: 'affaires', showPrice: true, clientPhone: '06 12 34 56 78', paxText: '2 passagers · 1 bagage' },
      bonUrl: bonUrl(real.id, real.driver_id),
    });
    await sendEmail(to, '[TEST] Chauffeur - course confirmée (bon de commande)', text, undefined, html);
  }
  for (const [subject, kind, audience, gamme, vehicleName, plate] of samples) {
    const { html, text } = buildRideMail({
      kind,
      ride: { ...base, gamme, showPrice: audience === 'client' },
      driver: vehicleName ? { firstName: 'Jimmy', vehicleName, plate } : null,
      trackingUrl: audience === 'orderer' ? `${BASE_URL}/suivi/exemple` : null,
    });
    await sendEmail(to, subject, text, undefined, html);
  }
  res.json({ ok: true, sent: samples.length + (real ? 1 : 0) });
});

app.post('/admin/rides/:id/stop-alert', requireAdmin, async (req, res) => {
  await supabaseAdmin.from('rides').update({ alert_until: null }).eq('id', req.params.id);
  res.json({ ok: true });
});

async function loadDispatchedRide(id) {
  const { data } = await supabaseAdmin
    .from('rides')
    .select('id, status, pickup_address, dropoff_address, vehicle_category, dispatched_to, declined_by')
    .eq('id', id)
    .eq('status', 'dispatched')
    .single();
  return data;
}

// Un chauffeur refuse une course en dispatch : elle disparait de sa liste et il n'est plus relance.
// Si plus personne ne peut la prendre (ou si elle lui etait destinee), elle revient a l'admin.
app.post('/driver/rides/:rideId/decline', requireDriver, async (req, res) => {
  const ride = await loadDispatchedRide(req.params.rideId);
  if (!ride) return res.status(404).json({ error: 'Course introuvable ou deja prise' });
  // Le proprietaire qui refuse refuse la reservation elle-meme : elle n'est pas redispatchee.
  const { data: me } = await supabaseAdmin.from('profiles').select('is_owner').eq('id', req.user.id).single();
  if (me?.is_owner) {
    const result = await refuseRide(ride.id, req.body?.reason);
    return res.status(result.status).json(result.body);
  }
  const declined = [...new Set([...(ride.declined_by ?? []), req.user.id])];
  let update = { declined_by: declined };
  const { data: eligible } = await supabaseAdmin.from('profiles').select('id').eq('role', 'chauffeur').contains('vehicle_categories', [ride.vehicle_category]);
  const noOneLeft = !(eligible ?? []).some((d) => !declined.includes(d.id));
  const backToAdmin = !!ride.dispatched_to || noOneLeft;
  if (backToAdmin) update = { status: 'pending', dispatched_to: null, alert_until: null, declined_by: [] };
  await supabaseAdmin.from('rides').update(update).eq('id', ride.id);
  if (backToAdmin) {
    await sendAdminEmail('Course refusee par les chauffeurs', `${ride.pickup_address} -> ${ride.dropoff_address}\nElle est de retour dans les nouvelles demandes : a dispatcher de nouveau.`);
  }
  res.json({ ok: true, backToAdmin });
});

// Un chauffeur proprietaire passe une course en dispatch a un collegue (ou a toute la gamme, sauf lui).
app.post('/driver/rides/:rideId/forward', requireDriver, async (req, res) => {
  const { data: me } = await supabaseAdmin.from('profiles').select('is_owner').eq('id', req.user.id).single();
  if (!me?.is_owner) return res.status(403).json({ error: 'Reserve au proprietaire' });
  const ride = await loadDispatchedRide(req.params.rideId);
  if (!ride) return res.status(404).json({ error: 'Course introuvable ou deja prise' });
  const { assignTo } = req.body;
  let category = ride.vehicle_category;
  let dispatchedTo = null;
  if (assignTo && assignTo !== 'all') {
    const { data: target } = await supabaseAdmin.from('profiles').select('id, vehicle_category, vehicle_categories').eq('id', assignTo).eq('role', 'chauffeur').single();
    if (!target?.vehicle_category || target.id === req.user.id) return res.status(400).json({ error: 'Chauffeur invalide' });
    category = (target.vehicle_categories ?? []).includes(ride.vehicle_category) ? ride.vehicle_category : target.vehicle_category;
    dispatchedTo = target.id;
  }
  const declined = [...new Set([...(ride.declined_by ?? []), req.user.id])];
  const { error } = await supabaseAdmin.from('rides').update({ dispatched_to: dispatchedTo, vehicle_category: category, declined_by: declined }).eq('id', ride.id);
  if (error) return res.status(400).json({ error: error.message });
  const tokens = await dispatchTokens({ ...ride, dispatched_to: dispatchedTo, vehicle_category: category, declined_by: declined }, req.user.id);
  await sendPush(tokens, 'Nouvelle course disponible', `${ride.pickup_address} -> ${ride.dropoff_address}`, { channelId: 'courses_v2' });
  res.json({ ok: true });
});

// Un chauffeur se desiste d'une course acceptee : elle repart en dispatch, soit
// vers tous les chauffeurs de sa gamme, soit vers un collegue precis.
app.post('/driver/rides/:rideId/release', requireDriver, async (req, res) => {
  const { assignTo } = req.body;
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('id, driver_id, status, pickup_address, dropoff_address, vehicle_category')
    .eq('id', req.params.rideId)
    .single();
  if (!ride || ride.driver_id !== req.user.id || ride.status !== 'accepted') {
    return res.status(404).json({ error: 'Course introuvable ou deja terminee' });
  }

  let category = ride.vehicle_category;
  let dispatchedTo = null;
  if (assignTo && assignTo !== 'all') {
    const { data: target } = await supabaseAdmin
      .from('profiles')
      .select('id, vehicle_category, vehicle_categories')
      .eq('id', assignTo)
      .eq('role', 'chauffeur')
      .single();
    if (!target?.vehicle_category || target.id === req.user.id) {
      return res.status(400).json({ error: 'Chauffeur invalide' });
    }
    category = (target.vehicle_categories ?? []).includes(ride.vehicle_category) ? ride.vehicle_category : target.vehicle_category;
    dispatchedTo = target.id;
  }

  const { error } = await supabaseAdmin
    .from('rides')
    .update({
      status: 'dispatched', driver_id: null, dispatched_to: dispatchedTo,
      vehicle_category: category, ride_step: 'not_started', driver_lat: null, driver_lng: null,
    })
    .eq('id', ride.id);
  if (error) return res.status(400).json({ error: error.message });

  let query = supabaseAdmin.from('profiles').select('push_token').eq('role', 'chauffeur').neq('id', req.user.id);
  query = dispatchedTo ? query.eq('id', dispatchedTo) : query.contains('vehicle_categories', [category]);
  const { data: targets } = await query;
  await sendPush((targets ?? []).map((t) => t.push_token), 'Course remise en dispatch', `${ride.pickup_address} -> ${ride.dropoff_address}`, { channelId: 'courses_v2' });
  await sendAdminEmail('Course remise en dispatch par un chauffeur', `${ride.pickup_address} -> ${ride.dropoff_address}\nLe chauffeur s'est desiste${dispatchedTo ? ' en faveur d\'un collegue' : ' : course dispatchee a tous les chauffeurs de la gamme'}.`);
  res.json({ ok: true });
});

// Coordonnees du client d'une course acceptee, visibles uniquement par son chauffeur.
app.get('/driver/ride-client/:rideId', requireSupabaseUser, async (req, res) => {
  const bonData = await fetchBonCommandeData(req.params.rideId);
  if (!bonData || !isRideDriver(bonData.ride, req.user.id)) {
    return res.status(404).json({ error: 'Course introuvable' });
  }
  res.json({ name: bonData.ride.client_name, phone: bonData.ride.client_phone });
});

// Annulation d'une reservation par son client. Une fois un chauffeur engage, elle n'est
// possible que jusqu'a 24 h avant la course ; sans chauffeur, personne n'est engage.
const CANCEL_DELAY_HOURS = 24;
app.post('/client/rides/:rideId/cancel', requireSupabaseUser, async (req, res) => {
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('id, client_id, driver_id, extra_driver_ids, status, scheduled_at, pickup_address, dropoff_address')
    .eq('id', req.params.rideId)
    .single();
  if (!ride || ride.client_id !== req.user.id) return res.status(404).json({ error: 'Course introuvable' });
  if (!['pending', 'dispatched', 'accepted'].includes(ride.status)) {
    return res.status(400).json({ error: 'Cette course ne peut plus etre annulee.' });
  }
  if (ride.driver_id) {
    const hoursLeft = ride.scheduled_at ? (new Date(ride.scheduled_at) - Date.now()) / 3600000 : 0;
    if (hoursLeft < CANCEL_DELAY_HOURS) {
      return res.status(400).json({
        error: `Annulation impossible a moins de ${CANCEL_DELAY_HOURS} h de la course. Contactez le chauffeur.`,
        tooLate: true,
      });
    }
  }

  const { error } = await supabaseAdmin.from('rides').update({ status: 'cancelled', driver_lat: null, driver_lng: null }).eq('id', ride.id);
  if (error) return res.status(400).json({ error: error.message });

  const trajet = `${ride.pickup_address} -> ${ride.dropoff_address}`;
  if (ride.driver_id) {
    const { data: drivers } = await supabaseAdmin.from('profiles').select('push_token').in('id', [ride.driver_id, ...(ride.extra_driver_ids ?? [])]);
    await sendPush((drivers ?? []).map((d) => d.push_token), 'Course annulee par le client', trajet, { channelId: 'courses_v2' });
  }
  await sendAdminEmail('Reservation annulee par le client', `${trajet}\n${ride.scheduled_at ? `Prevue le ${new Date(ride.scheduled_at).toLocaleString('fr-FR')}` : 'Course immediate'}`);
  res.json({ ok: true });
});

// Suppression d'un compte client (par lui-meme ou par l'admin) : les reservations a venir sont annulees, l'historique est conserve (comptabilite) mais detache de son identite.
async function deleteClientAccount(id) {
  const { data: profile } = await supabaseAdmin.from('profiles').select('role').eq('id', id).single();
  if (profile?.role !== 'client') return { status: 403, error: 'Reserve aux comptes clients.' };
  await supabaseAdmin.from('rides').update({ status: 'cancelled' }).eq('client_id', id).in('status', ['pending', 'dispatched']);
  const { count: engaged } = await supabaseAdmin.from('rides').select('*', { count: 'exact', head: true }).eq('client_id', id).eq('status', 'accepted');
  if (engaged) return { status: 400, error: 'Une course acceptee est en cours : contactez Rennes VTC pour la supprimer.' };
  // La base exige un nom ET un telephone quand une course n'a plus de compte (contrainte rides_client_identifie) : on met un texte neutre.
  const { error: detachError } = await supabaseAdmin.from('rides').update({ client_id: null, client_name: 'Client supprime', client_phone: '-', client_email: null }).eq('client_id', id);
  if (detachError) return { status: 400, error: detachError.message };
  const { error } = await supabaseAdmin.auth.admin.deleteUser(id);
  return error ? { status: 400, error: error.message } : { status: 200 };
}
app.delete('/client/account', requireSupabaseUser, async (req, res) => {
  const r = await deleteClientAccount(req.user.id);
  res.status(r.status).json(r.error ? { error: r.error } : { ok: true });
});
// Back-office : suppression d'un client. Une course acceptee en cours l'empeche (a terminer ou annuler d'abord).
app.delete('/admin/clients/:id', requireAdmin, async (req, res) => {
  const r = await deleteClientAccount(req.params.id);
  res.status(r.status === 403 ? 404 : r.status).json(r.error ? { error: r.status === 403 ? 'Client introuvable' : r.error } : { ok: true });
});

// Coordonnees du chauffeur d'une course acceptee, visibles uniquement par son client.
app.get('/client/ride-driver/:rideId', requireSupabaseUser, async (req, res) => {
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('client_id, driver_id')
    .eq('id', req.params.rideId)
    .single();
  if (!ride?.driver_id || ride.client_id !== req.user.id) {
    return res.status(404).json({ error: 'Course introuvable' });
  }
  const { data: driver } = await supabaseAdmin
    .from('profiles')
    .select('full_name, email, phone')
    .eq('id', ride.driver_id)
    .single();
  const { data: vehicle } = await supabaseAdmin
    .from('vehicles')
    .select('display_name, plate, color, photo_url')
    .eq('driver_id', ride.driver_id)
    .eq('active', true)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  res.json({ name: driver?.full_name || driver?.email || null, phone: driver?.phone ?? null, vehicle: vehicle ?? null });
});

// Telecharge le bon de commande d'une course (espace chauffeur).
app.get('/driver/bon-commande/:rideId', requireSupabaseUser, async (req, res) => {
  const bonData = await fetchBonCommandeData(req.params.rideId, req.user.id);
  if (!bonData || !isRideDriver(bonData.ride, req.user.id)) {
    return res.status(404).json({ error: 'Course introuvable' });
  }
  const pdf = await buildBonCommandePdf(bonData);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="bon-commande.pdf"');
  res.send(pdf);
});

// Lien signe (e-mail du chauffeur) : s'ouvre sans connexion.
app.get('/public/accueil/:rideId', async (req, res) => {
  const sig = String(req.query.sig || '');
  const ok = validAccueilSig(req.params.rideId, sig);
  if (!ok) return res.status(403).send('Lien invalide');
  await sendAccueil(res, req.params.rideId, req.query.w, req.query.download);
});
// Appli chauffeur et back-office : chauffeurs de la course (principal ou supplementaires) et admin.
app.get('/driver/accueil/:rideId', requireSupabaseUser, async (req, res) => {
  const { data: ride } = await supabaseAdmin.from('rides').select('driver_id, extra_driver_ids').eq('id', req.params.rideId).single();
  if (!ride || !(isRideDriver(ride, req.user.id) || (await isDriverOrAdmin(req.user.id, ride)))) return res.status(404).send('Course introuvable');
  await sendAccueil(res, req.params.rideId, req.query.w, req.query.download);
});

// Back-office : tablette toute prete (image PNG, JPG ou WebP) a la place de celle qui porte le nom du client.
const ACCUEIL_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
app.get('/admin/rides/:id/accueil-file', requireAdmin, async (req, res) => {
  const { data } = await supabaseAdmin.storage.from(ACCUEIL_BUCKET).list('', { search: accueilFilePath(req.params.id), limit: 1 });
  res.json({ custom: !!data?.some((f) => f.name === accueilFilePath(req.params.id)) });
});
app.post('/admin/rides/:id/accueil-file', requireAdmin, express.raw({ type: () => true, limit: '8mb' }), async (req, res) => {
  const type = String(req.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!ACCUEIL_TYPES.has(type) || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Envoyez une image PNG, JPG ou WebP (8 Mo maximum).' });
  const { data: ride } = await supabaseAdmin.from('rides').select('id').eq('id', req.params.id).single();
  if (!ride) return res.status(404).json({ error: 'Course introuvable' });
  try {
    const jpeg = await require('sharp')(req.body).rotate().resize({ width: 2400, withoutEnlargement: true }).flatten({ background: '#000000' }).jpeg({ quality: 90 }).toBuffer();
    const made = await supabaseAdmin.storage.createBucket(ACCUEIL_BUCKET, { public: false });
    if (made.error && !/already exists/i.test(made.error.message)) throw made.error;
    const { error } = await supabaseAdmin.storage.from(ACCUEIL_BUCKET).upload(accueilFilePath(ride.id), jpeg, { contentType: 'image/jpeg', upsert: true });
    if (error) throw error;
    res.json({ custom: true, bytes: jpeg.length });
  } catch (e) {
    console.error('tablette accueil (fichier) :', e.message);
    res.status(400).json({ error: 'Image illisible ou trop lourde. Essayez un autre fichier.' });
  }
});
app.delete('/admin/rides/:id/accueil-file', requireAdmin, async (req, res) => {
  await supabaseAdmin.storage.from(ACCUEIL_BUCKET).remove([accueilFilePath(req.params.id)]);
  res.json({ custom: false });
});

// Bon de commande de n'importe quelle course (back-office) : celui du chauffeur principal, quel que soit le createur de la course.
app.get('/admin/rides/:id/bon-commande', requireAdmin, async (req, res) => {
  const bonData = await fetchBonCommandeData(req.params.id);
  if (!bonData) return res.status(404).json({ error: 'Course introuvable' });
  const pdf = await buildBonCommandePdf(bonData);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="bon-commande-${req.params.id.slice(0, 8)}.pdf"`);
  res.send(pdf);
});

// Bon de commande ouvert depuis l'e-mail du chauffeur (lien signe, sans connexion).
app.get('/public/bon-commande/:rideId', async (req, res) => {
  const d = String(req.query.d || '');
  const sig = String(req.query.sig || '');
  const ok = d && validBonSig(req.params.rideId, d, sig);
  if (!ok) return res.status(403).send('Lien invalide');
  const bonData = await fetchBonCommandeData(req.params.rideId, d);
  if (!bonData || !isRideDriver(bonData.ride, d)) return res.status(404).send('Course introuvable');
  const pdf = await buildBonCommandePdf(bonData);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'inline; filename="bon-commande.pdf"');
  res.send(pdf);
});

// Previent le client d'une majoration de prix ajoutee par l'admin.
// Demande de devis d'un client : transmise par email a l'administrateur.
app.post('/client/quote', requireSupabaseUser, limit({ max: 5, windowMs: 3600000, by: 'user' }), async (req, res) => {
  const message = String(req.body.message ?? '').trim().slice(0, 2000);
  if (!message) return res.status(400).json({ error: 'Message requis' });
  const { data: profile } = await supabaseAdmin.from('profiles').select('full_name, phone, email').eq('id', req.user.id).single();
  const who = profile?.full_name || profile?.email || req.user.email;
  await notifyOwners('Demande de devis', `${who} : ${message.slice(0, 100)}`);
  await sendAdminEmail(
    `Demande de devis - ${who}`,
    `Client : ${who}\nTelephone : ${profile?.phone ?? 'non renseigne'}\nEmail : ${profile?.email ?? req.user.email}\n\nDepart : ${req.body.pickup ?? '-'}\nDestination : ${req.body.dropoff ?? '-'}\n\nMessage :\n${message}`
  );
  const clientTo = profile?.email ?? req.user.email;
  if (clientTo) {
    await sendEmail(clientTo, 'Votre demande de devis a bien été reçue', `Bonjour,\n\nNous avons bien reçu votre demande de devis et nous revenons vers vous rapidement.\n\nVotre message :\n${message}\n\nRennes VTC - 07 68 42 52 62`);
  }
  res.json({ ok: true });
});

// Vrai pour le chauffeur de la course ou pour un administrateur (changement d'etape fait depuis l'admin).
async function isDriverOrAdmin(userId, ride) {
  if (ride.driver_id === userId) return true;
  const { data: profile } = await supabaseAdmin.from('profiles').select('role, is_owner').eq('id', userId).single();
  return profile?.role === 'admin' || !!profile?.is_owner;
}

// Arrets d'une course (mise a disposition, trajet a etapes) : le chauffeur marque chaque arret « arrive », « reparti » ou « passe ».
// Range dans rides.step_times.stops[index] = { arrived, left, skipped } (dates ISO).
// shortcut: lecture puis ecriture (pas atomique) : suffisant tant qu'un seul chauffeur pilote la course ; a passer en RPC sinon.
app.post('/rides/:id/stop', requireSupabaseUser, async (req, res) => {
  const index = Number(req.body.index), action = req.body.action;
  if (!['arrived', 'left', 'skipped'].includes(action)) return res.status(400).json({ error: 'Action inconnue' });
  const { data: ride } = await supabaseAdmin.from('rides').select('driver_id, status, ride_step, stop_addresses, step_times').eq('id', req.params.id).single();
  if (!ride || !(await isDriverOrAdmin(req.user.id, ride))) return res.status(403).json({ error: 'Course non attribuee a ce chauffeur' });
  if (!Number.isInteger(index) || index < 0 || index >= (ride.stop_addresses ?? []).length) return res.status(400).json({ error: 'Arret inconnu' });
  if (ride.status !== 'accepted' || !['on_site', 'on_board'].includes(ride.ride_step)) return res.status(409).json({ error: 'La course n\'est pas en cours' });
  const st = ride.step_times ?? {};
  const s = { ...(st.stops?.[index] ?? {}) };
  const now = new Date().toISOString();
  if (action === 'skipped') {
    if (s.arrived) return res.status(409).json({ error: 'Vous etes deja arrive a cet arret' });
    s.skipped = s.skipped ?? now;
  } else {
    if (s.skipped) return res.status(409).json({ error: 'Cet arret a ete passe' });
    s.arrived = s.arrived ?? now;
    if (action === 'left') s.left = s.left ?? now;
  }
  const stops = { ...(st.stops ?? {}), [index]: s };
  const { error } = await supabaseAdmin.from('rides').update({ step_times: { ...st, stops } }).eq('id', req.params.id).eq('status', 'accepted');
  if (error) return res.status(500).json({ error: error.message });
  res.json({ stops });
});

// Previent le client a chaque etape de la course (en route, arrive, terminee).
const STEP_PUSH = {
  en_route: ['Votre chauffeur est en route', 'Il se dirige vers votre point de depart.'],
  on_site: ['Votre chauffeur est arrive', 'Il vous attend au point de prise en charge.'],
  on_board: ['Bon trajet', 'Vous etes a bord : votre course est en cours.'],
  near: ['Arrivée proche', 'Vous arrivez dans environ 5 minutes.'],
  dropped: ['Vous etes arrive', 'Vous avez ete depose a destination.'],
  no_show: ['Course cloturee', 'Votre chauffeur vous a attendu sur place sans vous rencontrer : la course est cloturee pour non-presentation.'],
  completed: ['Course terminee', 'Merci de votre confiance, a bientot avec Rennes VTC.'],
};
app.post('/notify/step', requireSupabaseUser, notifyLimit, async (req, res) => {
  const { rideId, step } = req.body;
  const message = STEP_PUSH[step];
  if (!message) return res.status(400).json({ error: 'Etape inconnue' });
  const { data: ride } = await supabaseAdmin.from('rides').select('client_id, driver_id').eq('id', rideId).single();
  if (!ride || !(await isDriverOrAdmin(req.user.id, ride))) return res.status(403).json({ error: 'Course non attribuee a ce chauffeur' });
  if (ride.client_id) {
    const { data: client } = await supabaseAdmin.from('profiles').select('push_token').eq('id', ride.client_id).single();
    await sendPush([client?.push_token], message[0], message[1]);
  }
  await sendTrackingEmail(rideId, step);
  res.json({ ok: true });
});

// Previent le client (push + email) quand le prix de sa course change (modification par le chauffeur).
app.post('/notify/price', requireSupabaseUser, notifyLimit, async (req, res) => {
  const { rideId, oldPrice } = req.body;
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('client_id, client_email, driver_id, price, pickup_address, dropoff_address, scheduled_at, white_label')
    .eq('id', rideId)
    .single();
  if (!ride || !(await isDriverOrAdmin(req.user.id, ride))) return res.status(403).json({ error: 'Course non attribuee a ce chauffeur' });
  if (ride.price == null || Number(oldPrice) === Number(ride.price)) return res.json({ ok: true });

  const { data: client } = ride.client_id
    ? await supabaseAdmin.from('profiles').select('push_token, email').eq('id', ride.client_id).single()
    : { data: null };
  const message = oldPrice != null && oldPrice !== ''
    ? `Le tarif de votre course est passe de ${oldPrice} € a ${ride.price} €.`
    : `Le tarif de votre course est fixe a ${ride.price} €.`;
  await sendPush([client?.push_token], 'Tarif modifie', message);
  const to = client?.email || ride.client_email;
  if (to && !ride.white_label) {
    await sendEmail(
      to,
      'Le tarif de votre course a ete modifie',
      `Bonjour,\n\n${message}\n\nCourse : ${ride.pickup_address} -> ${ride.dropoff_address}${ride.scheduled_at ? `\nDate et heure : ${new Date(ride.scheduled_at).toLocaleString('fr-FR')}` : ''}\n\nPour toute question, contactez-nous au 07 68 42 52 62.\n\nRennes VTC`
    );
  }
  res.json({ ok: true });
});

app.post('/notify/surcharge', requireSupabaseUser, notifyLimit, async (req, res) => {
  if (!(await isStaffUser(req.user.id))) return res.status(403).json({ error: 'Reserve a l administrateur' });
  const { rideId } = req.body;
  const amount = Math.round(Number(req.body.amount) * 100) / 100;
  const reason = String(req.body.reason ?? '').slice(0, 200);
  if (!Number.isFinite(amount) || Math.abs(amount) > 10000) return res.status(400).json({ error: 'Montant invalide' });
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('client_id, price, white_label')
    .eq('id', rideId)
    .single();
  if (!ride?.client_id) return res.json({ ok: true });

  const { data: client } = await supabaseAdmin
    .from('profiles')
    .select('push_token, email')
    .eq('id', ride.client_id)
    .single();

  const message = `Une majoration de ${amount} € a ete ajoutee a votre course (${reason || 'sans raison precisee'}). Nouveau prix : ${ride.price} €.`;
  await sendPush([client?.push_token], 'Majoration de prix', message);
  if (client?.email && !ride.white_label) {
    await sendEmail(client.email, 'Majoration de prix sur votre course', `Bonjour,\n\n${message}\n\nRennes VTC`);
  }
  res.json({ ok: true });
});

// ---- Suivi de mission (lien public non devinable, envoye au donneur d'ordre) ----
app.get('/suivi/:token', async (req, res) => {
  const file = path.join(__dirname, '../public/suivi/index.html');
  const { data: ride, error } = await supabaseAdmin.from('rides').select('white_label').eq('tracking_token', String(req.params.token).slice(0, 64)).maybeSingle();
  // Sans reponse de la base on n'affiche rien : la page par defaut revelerait la societe d'un suivi en marque blanche.
  if (error) return res.status(503).send('Suivi momentanément indisponible, réessayez dans un instant.');
  if (!ride?.white_label) return res.sendFile(file);
  res.set('Cache-Control', 'no-store').type('html').send(stripBrand(await require('fs').promises.readFile(file, 'utf8')));
});

app.get('/public/track/:token', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const token = String(req.params.token).slice(0, 64);
  const { data: ride } = await supabaseAdmin
    .from('rides')
    .select('status, ride_step, service_type, vehicle_category, scheduled_at, duration_hours, pickup_address, dropoff_address, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, stop_addresses, round_trip, client_name, driver_id, extra_driver_ids, driver_lat, driver_lng, step_times, created_at, white_label')
    .eq('tracking_token', token)
    .maybeSingle();
  if (!ride) return res.status(404).json({ error: 'Suivi introuvable' });

  // La position n'est donnee qu'une fois le chauffeur en route (elle est aussi effacee en base avant).
  const live = ride.status === 'accepted' && ['en_route', 'on_site', 'on_board'].includes(ride.ride_step) && ride.driver_lat != null;
  let driver = null;
  if (ride.driver_id && ['accepted', 'completed'].includes(ride.status)) {
    const [{ data: profile }, vehicle] = await Promise.all([
      supabaseAdmin.from('profiles').select('full_name').eq('id', ride.driver_id).single(),
      pickVehicle(ride.driver_id, ride.vehicle_category),
    ]);
    driver = { firstName: (profile?.full_name || '').split(' ')[0] || null, vehicle: vehicle ?? null };
  }
  const { data: settings } = await supabaseAdmin.from('app_settings').select('app_name, logo_url, accent_color, accent_contrast').eq('id', true).single();
  const { driver_id, extra_driver_ids, driver_lat, driver_lng, ...rest } = ride;
  const extraDrivers = driver ? (await loadExtraDrivers(extra_driver_ids, ride.vehicle_category)).map((e) => ({ firstName: e.firstName, vehicle: e.vehicleName ? { display_name: e.vehicleName, plate: e.plate, color: e.color, photo_url: e.photoUrl, vehicle_category: e.category } : null })) : [];
  res.json({ ...rest, driver, extraDrivers, driverPosition: live ? { lat: driver_lat, lng: driver_lng } : null, branding: ride.white_label ? null : settings });
});

// ---- Module de reservation web public (sans compte) ----
// Le client en front-end n'a jamais besoin de la cle Google Maps : tous les
// appels passent par le serveur, qui la detient seule.

// Distance (km) et duree (min) d'un trajet via l'API Directions ; 2 essais.
// waypoints : arrets intermediaires ({lat,lng} ou adresse texte) ; la distance est celle du trajet complet, arrets compris.
async function getRouteServer(origin, destination, waypoints = []) {
  const wp = waypoints.map((w) => (typeof w === 'string' ? w : `${w.lat},${w.lng}`)).filter(Boolean).slice(0, 10);
  const url = `https://maps.googleapis.com/maps/api/directions/json?origin=${origin.lat},${origin.lng}&destination=${destination.lat},${destination.lng}${wp.length ? `&waypoints=${encodeURIComponent(wp.join('|'))}` : ''}&key=${process.env.GOOGLE_MAPS_API_KEY}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const data = await fetch(url).then((r) => r.json()).catch(() => ({}));
    const legs = data.routes?.[0]?.legs ?? [];
    if (legs[0]?.distance?.value) return { km: legs.reduce((t, l) => t + l.distance.value, 0) / 1000, durationMin: Math.round(legs.reduce((t, l) => t + l.duration.value, 0) / 60) };
    console.error('Directions API :', data.status, data.error_message || '');
    await new Promise((r) => setTimeout(r, 600));
  }
  throw new Error("Impossible de calculer l'itinéraire, réessayez dans un instant.");
}
const getDistanceKmServer = async (origin, destination, waypoints) => (await getRouteServer(origin, destination, waypoints)).km;

// ---- Prix verifie par le serveur ----
// Le prix d'une course creee par un client (appli) est calcule sur son telephone : le serveur le recalcule avec les tarifs de la base et corrige tout ecart.
// Renvoie le prix attendu, null (prix a fixer par l'equipe : devis, tarif non configure) ou undefined (rien a verifier).
// Majorations d'evenement (salons...) saisies dans le back-office.
async function loadPriceEvents() {
  const { data, error } = await supabaseAdmin.from('pricing_events').select('*');
  if (error) throw new Error('Majorations illisibles : ' + error.message);
  return data ?? [];
}

async function expectedPrice(ride) {
  // Le tarif depend de la date de la course, pas de celle de la saisie.
  const when = new Date(ride.scheduled_at ?? ride.created_at ?? Date.now());
  if (ride.service_type === 'forfait') {
    const { data } = await supabaseAdmin.from('forfaits').select('price, vehicle_category, active').eq('id', ride.forfait_id).maybeSingle();
    return data?.active && data.vehicle_category === ride.vehicle_category ? applyEventSurcharge(Number(data.price), await loadPriceEvents(), ride.vehicle_category, when) : null;
  }
  if (ride.service_type === 'mise_a_disposition') {
    const { data: hourly } = await supabaseAdmin.from('pricing_hourly').select('price_per_hour, min_hours').eq('vehicle_category', ride.vehicle_category).maybeSingle();
    const hours = Number(ride.duration_hours);
    if (!hourly || !(hours >= hourly.min_hours)) return null;
    return applyEventSurcharge(hours * hourly.price_per_hour, await loadPriceEvents(), ride.vehicle_category, when);
  }
  if (ride.service_type !== 'trajet_simple') return undefined;
  const [{ data: pricing }, { data: zones }] = await Promise.all([
    supabaseAdmin.from('pricing_simple').select('*').eq('vehicle_category', ride.vehicle_category).maybeSingle(),
    supabaseAdmin.from('pricing_zones').select('*').eq('vehicle_category', ride.vehicle_category).eq('active', true),
  ]);
  if (!pricing || ride.pickup_lat == null || ride.dropoff_lat == null) return null;
  const pickup = { lat: ride.pickup_lat, lng: ride.pickup_lng };
  const dropoff = { lat: ride.dropoff_lat, lng: ride.dropoff_lng };
  const km = await getDistanceKmServer(pickup, dropoff, ride.stop_addresses ?? []);
  const result = computeTrajetSimplePrice({ pricing, zones: zones ?? [], pickup, dropoff, km, when, events: await loadPriceEvents() });
  return result.manual ? null : result.price;
}

// Verifie une course dont le prix vient d'un client. Corrige le prix si l'ecart depasse 0,50 EUR et previent l'admin. Renvoie { price } si la fiche a change.
async function verifyRidePrice(rideId) {
  const { data: ride } = await supabaseAdmin.from('rides').select('*').eq('id', rideId).single();
  if (!ride || ride.price_checked) return null;
  const expected = await expectedPrice(ride); // peut lever une erreur (Google indisponible) : la course reste « a verifier » et sera reprise
  const patch = { price_checked: true };
  let changed = false;
  if (expected !== undefined) {
    const declared = ride.price == null ? null : Number(ride.price);
    if ((expected === null && declared !== null) || (expected !== null && (declared === null || Math.abs(declared - expected) > 0.5))) {
      patch.price = expected;
      changed = true;
    }
  }
  const { error } = await supabaseAdmin.from('rides').update(patch).eq('id', ride.id).eq('price_checked', false);
  if (error) throw error;
  if (changed) {
    await sendAdminEmail('Prix corrige automatiquement', `Course : ${ride.pickup_address} -> ${ride.dropoff_address}\nPrix envoye par le client : ${ride.price ?? 'aucun'} EUR\nPrix calcule par le serveur : ${expected ?? 'a fixer'} EUR\nLe prix du serveur a ete retenu.`).catch(() => {});
    return { price: expected };
  }
  return {};
}
// Filet de securite : verifie les courses de clients restees « a verifier » (le client n'a pas appele le serveur, ou Google etait indisponible).
// Apres 10 minutes sans reussite, la course est liberee et l'admin prevenu pour qu'il controle le prix lui-meme.
async function verifyPendingPrices() {
  const { data: rides } = await supabaseAdmin.from('rides').select('id, created_at, pickup_address, dropoff_address, price').eq('price_checked', false).lte('created_at', new Date(Date.now() - 20000).toISOString()).limit(20);
  for (const r of rides ?? []) {
    try { await verifyRidePrice(r.id); } catch (e) {
      console.error('verification du prix (reprise) :', e.message);
      if (Date.now() - new Date(r.created_at).getTime() > 600000) {
        const { data: freed } = await supabaseAdmin.from('rides').update({ price_checked: true }).eq('id', r.id).eq('price_checked', false).select('id');
        if (freed?.length) await sendAdminEmail('Prix a controler', `Le prix de cette course n'a pas pu etre verifie automatiquement : controlez-le avant de dispatcher.\n${r.pickup_address} -> ${r.dropoff_address} (${r.price ?? 'sans prix'} EUR)`).catch(() => {});
      }
    }
  }
}

// Limite d'appels par adresse IP et par minute sur les routes qui consomment la cle Google (aucun compte requis).
// shortcut: compteur en memoire (un seul serveur Render) ; a remplacer par un stockage partage si on passe a plusieurs instances.
function limitPerMinute(max) {
  const hits = new Map();
  setInterval(() => hits.clear(), 60000).unref();
  return (req, res, next) => {
    const ip = clientIp(req);
    const n = (hits.get(ip) ?? 0) + 1;
    hits.set(ip, n);
    if (n > max) return res.status(429).json({ error: 'Trop de requetes, reessayez dans une minute.' });
    next();
  };
}
const googleLimit = limitPerMinute(120);

// Itineraire pour les applis (distance et duree) : la cle Google reste sur le serveur.
app.post('/public/route', googleLimit, async (req, res) => {
  const { origin, destination, waypoints } = req.body;
  const ok = (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));
  if (!ok(origin) || !ok(destination)) return res.status(400).json({ error: 'Points de depart et d arrivee requis' });
  try {
    // Arret d'une course deja enregistree : seule l'adresse est connue.
    const stops = (Array.isArray(waypoints) ? waypoints : []).filter((p) => ok(p) || (typeof p === 'string' && p.length <= 250)).map((p) => (typeof p === 'string' ? p : { lat: Number(p.lat), lng: Number(p.lng) }));
    res.json(await getRouteServer({ lat: Number(origin.lat), lng: Number(origin.lng) }, { lat: Number(destination.lat), lng: Number(destination.lng) }, stops));
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

app.post('/public/places/autocomplete', googleLimit, async (req, res) => {
  const { input } = req.body;
  if (typeof input !== 'string' || input.length < 3 || input.length > 200) return res.json({ suggestions: [] });
  const r = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': process.env.GOOGLE_MAPS_API_KEY },
    body: JSON.stringify({ input, includedRegionCodes: ['fr'] }),
  });
  const data = await r.json();
  const suggestions = (data.suggestions ?? [])
    .map((s) => s.placePrediction)
    .filter(Boolean)
    .map((p) => ({ placeId: p.placeId, text: p.text.text }));
  res.json({ suggestions });
});

app.post('/public/places/details', googleLimit, async (req, res) => {
  const { placeId } = req.body;
  // Identifiant Google seulement : sans cela, un texte pourrait viser une autre adresse de l'API avec notre cle.
  if (!/^[A-Za-z0-9_-]{10,300}$/.test(String(placeId ?? ''))) return res.status(400).json({ error: 'Adresse introuvable' });
  const r = await fetch(`https://places.googleapis.com/v1/places/${placeId}`, {
    headers: { 'X-Goog-Api-Key': process.env.GOOGLE_MAPS_API_KEY, 'X-Goog-FieldMask': 'location,formattedAddress' },
  });
  const data = await r.json();
  if (!data.location) return res.status(400).json({ error: 'Adresse introuvable' });
  res.json({ address: data.formattedAddress, lat: data.location.latitude, lng: data.location.longitude });
});

const priceLimit = limit({ max: 40, windowMs: 60000 }); // chaque estimation appelle Google (payant)
app.post('/public/estimate-price', priceLimit, async (req, res) => {
  const { vehicle_category, pickup, dropoff, when, service_type, duration_hours } = req.body;
  const rideDate = when ? new Date(when) : new Date();
  if (service_type === 'mise_a_disposition' && vehicle_category) {
    const { data: hourly } = await supabaseAdmin.from('pricing_hourly').select('price_per_hour, min_hours').eq('vehicle_category', vehicle_category).single();
    const hours = parseFloat(duration_hours);
    if (!hourly || !hours) return res.status(400).json({ error: 'Indiquez la durée de la mise à disposition.' });
    if (hours < hourly.min_hours) return res.status(400).json({ error: `Durée minimum : ${hourly.min_hours} h` });
    return res.json({ price: applyEventSurcharge(hours * hourly.price_per_hour, await loadPriceEvents(), vehicle_category, rideDate) });
  }
  if (!vehicle_category || !pickup || !dropoff) return res.status(400).json({ error: 'Paramètres manquants' });
  const [{ data: pricing }, { data: zones }] = await Promise.all([
    supabaseAdmin.from('pricing_simple').select('*').eq('vehicle_category', vehicle_category).single(),
    supabaseAdmin.from('pricing_zones').select('*').eq('vehicle_category', vehicle_category).eq('active', true),
  ]);
  if (!pricing) return res.status(400).json({ error: 'Tarification non configurée pour cette gamme.' });
  try {
    const km = await getDistanceKmServer(pickup, dropoff);
    const result = computeTrajetSimplePrice({
      pricing, zones: zones ?? [], pickup, dropoff, km,
      when: rideDate, events: await loadPriceEvents(),
    });
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Cree une reservation depuis le module web public (pas de compte requis).
const bookLimit = limit({ max: 10, windowMs: 600000 }); // par adresse IP
const bookDayLimit = limit({ max: 60, windowMs: 86400000 });
const bookEmailLimit = limit({ max: 3, windowMs: 3600000, by: (req) => 'mail:' + String(req.body?.clientEmail ?? '').trim().toLowerCase() }); // ne pas inonder une adresse e-mail
app.post('/public/book', bookLimit, bookDayLimit, bookEmailLimit, async (req, res) => {
  const { clientName, clientPhone, clientEmail, vehicleCategory, pickup, dropoff, scheduledAt, roundTrip, returnAt, paymentMethod, price, passengerCount, luggageCount, childSeats, boosterSeats, childAges, serviceType, durationHours, acceptedTerms } = req.body;
  if (!acceptedTerms) return res.status(400).json({ error: 'Veuillez accepter les CGV et CGU.' });
  const isMad = serviceType === 'mise_a_disposition';
  const transport = transportOf(pickup?.address, req.body.transportNumber);
  if (!transport.ok) return res.status(400).json({ error: transport.error });
  if (isMad && !(parseFloat(durationHours) > 0)) return res.status(400).json({ error: 'Indiquez la durée de la mise à disposition.' });
  if (!clientName || !clientPhone || !vehicleCategory || !pickup?.address || !dropoff?.address || !paymentMethod || price == null) {
    return res.status(400).json({ error: 'Champs manquants' });
  }
  if (paymentMethod === 'compte') {
    return res.status(400).json({ error: 'Ce mode de règlement est réservé au back-office.' });
  }
  if (!['confort', 'affaires', 'van'].includes(vehicleCategory) || !['carte_a_bord', 'especes'].includes(paymentMethod)) return res.status(400).json({ error: 'Champs invalides' });
  if (overCapacity(vehicleCategory, passengerCount, luggageCount)) return res.status(400).json({ error: CAPACITY_MESSAGE });
  const tooLong = (v, n) => String(v ?? '').length > n;
  if (tooLong(clientName, 120) || tooLong(clientPhone, 30) || tooLong(clientEmail, 200) || tooLong(pickup?.address, 300) || tooLong(dropoff?.address, 300) || tooLong(childAges, 100)) return res.status(400).json({ error: 'Texte trop long' });
  if (scheduledAt && !(new Date(scheduledAt).getTime() > Date.now() - 3600000)) return res.status(400).json({ error: 'Date invalide' });
  if (!Number.isFinite(Number(pickup.lat)) || !Number.isFinite(Number(dropoff.lat))) return res.status(400).json({ error: 'Adresses invalides' });
  // Le prix affiche par la page n'est pas cru : le serveur le recalcule avec les tarifs de la base.
  let serverPrice;
  try {
    serverPrice = await expectedPrice({
      service_type: isMad ? 'mise_a_disposition' : 'trajet_simple', vehicle_category: vehicleCategory, duration_hours: isMad ? parseFloat(durationHours) : null,
      pickup_lat: Number(pickup.lat), pickup_lng: Number(pickup.lng), dropoff_lat: Number(dropoff.lat), dropoff_lng: Number(dropoff.lng),
      passenger_count: Math.max(1, parseInt(passengerCount, 10) || 1), child_seats: Math.max(0, parseInt(childSeats, 10) || 0), booster_seats: Math.max(0, parseInt(boosterSeats, 10) || 0), stop_addresses: [], scheduled_at: scheduledAt || null, created_at: new Date().toISOString(),
    });
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (serverPrice == null) return res.status(400).json({ error: 'Prix indisponible pour ce trajet : contactez-nous pour un devis.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(clientEmail ?? '').trim())) {
    return res.status(400).json({ error: 'Une adresse email valide est requise.' });
  }
  const { data: ride, error } = await supabaseAdmin
    .from('rides')
    .insert({
      client_id: null,
      client_name: clientName,
      client_phone: clientPhone,
      client_email: clientEmail?.trim() || null,
      terms_accepted_at: new Date().toISOString(),
      vehicle_category: vehicleCategory,
      pickup_address: pickup.address,
      pickup_lat: pickup.lat,
      pickup_lng: pickup.lng,
      dropoff_address: dropoff.address,
      dropoff_lat: dropoff.lat,
      dropoff_lng: dropoff.lng,
      round_trip: !isMad && !!roundTrip,
      return_scheduled_at: !isMad && roundTrip ? returnAt || null : null,
      passenger_count: Math.max(1, parseInt(passengerCount, 10) || 1),
      luggage_count: Math.max(0, parseInt(luggageCount, 10) || 0),
      child_seats: Math.max(0, parseInt(childSeats, 10) || 0),
      booster_seats: Math.max(0, parseInt(boosterSeats, 10) || 0),
      child_ages: childAges?.trim() || null,
      payment_method: paymentMethod,
      service_type: isMad ? 'mise_a_disposition' : 'trajet_simple',
      duration_hours: isMad ? parseFloat(durationHours) : null,
      price: serverPrice,
      created_by: 'web',
      transport_type: transport.type,
      transport_number: transport.number,
      scheduled_at: scheduledAt || null,
      status: 'pending',
    })
    .select()
    .single();
  if (error) return res.status(400).json({ error: error.message });

  autoDispatchPending().catch((e) => console.error('auto-dispatch', e));
  await notifyOwners('Nouvelle demande de course (web)', `${ride.pickup_address} -> ${ride.dropoff_address}`);
  await sendAdminEmail(
    'Nouvelle demande de course (reservation web)',
    `${formatRideRecap(ride)}\n${isMad ? `Mise a disposition : ${parseFloat(durationHours)} h\n` : ''}Client : ${clientName} (${clientPhone})\n\nConnectez-vous a l'espace admin pour dispatcher cette course.`
  );
  if (clientEmail) {
    await sendRideMail({ rideId: ride.id, to: clientEmail, subject: 'Votre demande de course a bien ete recue', kind: 'received', audience: 'client' });
  }
  res.json({ ok: true, id: ride.id });
});

registerDriverOnboarding(app, { supabaseAdmin, requireAdmin, sendEmail, sendAdminEmail, baseUrl: BASE_URL });
registerBackup(app, { supabaseAdmin, requireAdmin, sendAdminEmail });

// Dispatch automatique : si l'admin l'a active, les courses restees en attente au-dela du delai choisi
// partent chez tous les chauffeurs de leur gamme. La verification est aussi relancee toutes les 30 s.
// shortcut: le delai repose sur ce serveur (verification toutes les 30 s) ; il doit rester allume (plan Render payant).
async function autoDispatchPending() {
  const { data: settings } = await supabaseAdmin.from('app_settings').select('auto_dispatch_enabled, auto_dispatch_delay_minutes').eq('id', true).single();
  if (!settings?.auto_dispatch_enabled) return;
  const cutoff = new Date(Date.now() - (settings.auto_dispatch_delay_minutes ?? 0) * 60000).toISOString();
  const { data: rides } = await supabaseAdmin
    .from('rides')
    .select('id, pickup_address, dropoff_address, vehicle_category')
    .eq('status', 'pending')
    .eq('price_checked', true)
    .is('driver_id', null)
    .not('vehicle_category', 'is', null)
    .lte('created_at', cutoff);
  for (const ride of rides ?? []) {
    // La condition sur le statut evite de dispatcher deux fois une course deja traitee par l'admin.
    const { data: updated } = await supabaseAdmin.from('rides').update({ status: 'dispatched', dispatched_to: null }).eq('id', ride.id).eq('status', 'pending').select('id');
    if (!updated?.length) continue;
    const { data: drivers } = await supabaseAdmin.from('profiles').select('push_token').eq('role', 'chauffeur').contains('vehicle_categories', [ride.vehicle_category]);
    await sendPush((drivers ?? []).map((d) => d.push_token), 'Nouvelle course disponible', `${ride.pickup_address} -> ${ride.dropoff_address}`, { channelId: 'courses_v2' });
    await sendAdminEmail('Course dispatchee automatiquement', `${ride.pickup_address} -> ${ride.dropoff_address}\nDispatch automatique vers tous les chauffeurs de la gamme ${ride.vehicle_category}.`);
  }
}
// Taches de fond coupees pour les copies de test (DISABLE_JOBS=1) : elles ne doivent pas tourner en double sur la vraie base.
const JOBS = !process.env.DISABLE_JOBS;
if (JOBS) setInterval(() => autoDispatchPending().catch((e) => console.error('auto-dispatch', e)), 30000);
// Rappel au chauffeur (et aux chauffeurs supplementaires) quand sa course acceptee commence dans moins d'1 h. Une seule fois par course.
async function remindUpcomingRides() {
  const now = new Date();
  const { data: rides } = await supabaseAdmin
    .from('rides')
    .select('id, driver_id, extra_driver_ids, scheduled_at, pickup_address, dropoff_address, client_name')
    .eq('status', 'accepted')
    .in('ride_step', ['not_started'])
    .is('reminder_sent_at', null)
    .gt('scheduled_at', now.toISOString())
    .lte('scheduled_at', new Date(now.getTime() + 3600000).toISOString());
  for (const ride of rides ?? []) {
    // Le marquage conditionnel evite un double rappel si deux cycles se chevauchent.
    const { data: marked } = await supabaseAdmin.from('rides').update({ reminder_sent_at: now.toISOString() }).eq('id', ride.id).is('reminder_sent_at', null).select('id');
    if (!marked?.length) continue;
    const ids = [ride.driver_id, ...(ride.extra_driver_ids ?? [])].filter(Boolean);
    const { data: drivers } = await supabaseAdmin.from('profiles').select('push_token').in('id', ids);
    const minutes = Math.max(1, Math.round((new Date(ride.scheduled_at) - now) / 60000));
    const heure = new Date(ride.scheduled_at).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
    await sendPush((drivers ?? []).map((d) => d.push_token), `Rappel : course dans ${minutes} min (${heure})`, `${ride.client_name ? ride.client_name + ' - ' : ''}${ride.pickup_address} -> ${ride.dropoff_address}`, { channelId: 'courses_v2' });
  }
}
// Arrivee proche : quand le passager (a bord) est a 5 minutes ou moins de la destination, le donneur d'ordre (e-mail) et le client
// (notification) sont prevenus une seule fois. Les temps sont ranges dans rides.step_times : eta_at (arrivee estimee), pos (derniere position vue), near (alerte envoyee).
// Position fraiche = le chauffeur a bouge depuis moins de 3 min ; sinon (appli en arriere-plan, Waze au premier plan...) on se fie a l'heure d'arrivee estimee.
const NEAR_MINUTES = 5;
const kmBetween = (a, b) => {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
let nearRunning = false;
async function checkNearArrival() {
  if (nearRunning) return;
  nearRunning = true;
  try {
    const { data: rides } = await supabaseAdmin.from('rides')
      .select('id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, driver_lat, driver_lng, step_times, client_id')
      .eq('status', 'accepted').eq('ride_step', 'on_board').neq('service_type', 'mise_a_disposition');
    for (const r of rides ?? []) {
      const st = r.step_times ?? {};
      if (st.near || r.dropoff_lat == null || r.pickup_lat == null) continue;
      const now = Date.now();
      const next = { ...st };
      const drop = { lat: r.dropoff_lat, lng: r.dropoff_lng };
      const cur = r.driver_lat != null ? { lat: r.driver_lat, lng: r.driver_lng } : null;
      if (!next.eta_at) {
        const total = await getRouteServer({ lat: r.pickup_lat, lng: r.pickup_lng }, drop).catch(() => null);
        if (!total) continue;
        if (total.durationMin <= NEAR_MINUTES + 1) { await supabaseAdmin.from('rides').update({ step_times: { ...st, near: 'ignore' } }).eq('id', r.id); continue; } // trajet trop court pour une alerte utile
        next.eta_at = new Date((st.on_board ? new Date(st.on_board).getTime() : now) + total.durationMin * 60000).toISOString();
      }
      let fresh = false;
      if (cur) {
        const moved = !st.pos || kmBetween(st.pos, cur) > 0.03;
        if (moved) next.pos = { lat: cur.lat, lng: cur.lng, at: new Date(now).toISOString() };
        fresh = moved || now - new Date(st.pos.at).getTime() < 3 * 60000;
      }
      let remaining = (new Date(next.eta_at).getTime() - now) / 60000;
      if (fresh && kmBetween(cur, drop) <= 12) {
        const left = await getRouteServer(cur, drop).catch(() => null);
        if (left) { remaining = left.durationMin; next.eta_at = new Date(now + left.durationMin * 60000).toISOString(); }
      }
      if (remaining <= NEAR_MINUTES) {
        next.near = new Date(now).toISOString();
        const { data: claimed } = await supabaseAdmin.from('rides').update({ step_times: next }).eq('id', r.id).eq('ride_step', 'on_board').select('id');
        if (!claimed?.length) continue;
        await sendTrackingEmail(r.id, 'near').catch((e) => console.error('arrivee proche (e-mail) :', e.message));
        if (r.client_id) {
          const { data: client } = await supabaseAdmin.from('profiles').select('push_token').eq('id', r.client_id).single();
          await sendPush([client?.push_token], STEP_PUSH.near[0], STEP_PUSH.near[1]).catch(() => {});
        }
      } else {
        await supabaseAdmin.from('rides').update({ step_times: next }).eq('id', r.id).eq('ride_step', 'on_board');
      }
    }
  } finally { nearRunning = false; }
}
if (JOBS) setInterval(() => verifyPendingPrices().catch((e) => console.error('verification des prix', e)), 30000);
if (JOBS) setInterval(() => checkNearArrival().catch((e) => console.error('arrivee-proche', e)), 60000);
if (JOBS) setInterval(() => remindUpcomingRides().catch((e) => console.error('rappel-course', e)), 60000);
if (JOBS) setInterval(() => repeatDispatchAlerts().catch((e) => console.error('relance-dispatch', e)), 60000);
// Google Agenda : mise a jour automatique toutes les 3 heures (et tout de suite apres une course acceptee, ou avec le bouton du back-office).
if (JOBS) setInterval(() => syncGoogleAgenda().catch((e) => console.error('agenda Google', e.message)), 3 * 3600 * 1000);

// Derniere ligne de defense : une erreur imprevue renvoie une reponse propre et ne plante jamais le serveur.
app.use((err, req, res, next) => {
  console.error('erreur de route :', req.method, req.path, err && err.message);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Erreur du serveur' });
});
process.on('unhandledRejection', (e) => console.error('promesse rejetee :', e && e.message));
process.on('uncaughtException', (e) => console.error('exception :', e && e.message));

app.listen(PORT, () => {
  console.log(`Backend demarre sur http://localhost:${PORT}`);
});
