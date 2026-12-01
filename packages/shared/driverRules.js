// Regles de l'appli chauffeur, partagees avec le serveur (fonctions pures, testees).

// Reservations de la plus proche a la plus lointaine (sans date = immediate, en tete).
const rideTime = (r) => (r.scheduled_at ? new Date(r.scheduled_at).getTime() : 0);
const byDate = (rides) => [...rides].sort((a, b) => rideTime(a) - rideTime(b));

// Messages recus non lus, par course. `seen[rideId]` = date du dernier message deja ouvert (heure du serveur).
function countUnread(incoming, seen = {}) {
  const out = {};
  for (const m of incoming ?? []) if (!seen[m.ride_id] || m.created_at > seen[m.ride_id]) out[m.ride_id] = (out[m.ride_id] ?? 0) + 1;
  return out;
}

// Notes entre chauffeurs : reservees aux chauffeurs concernes par la course. Jamais au client.
function canSeeDriverNote(ride, userId, profile) {
  if (!ride || !userId || profile?.role !== 'chauffeur') return false;
  if (profile.is_owner || ride.driver_id === userId || (ride.extra_driver_ids ?? []).includes(userId)) return true;
  if (ride.status !== 'dispatched') return false; // course proposee : celui ou ceux a qui elle est proposee
  if (ride.dispatched_to) return ride.dispatched_to === userId;
  return (profile.vehicle_categories ?? [profile.vehicle_category]).includes(ride.vehicle_category) && !(ride.declined_by ?? []).includes(userId);
}

module.exports = { byDate, countUnread, canSeeDriverNote };
