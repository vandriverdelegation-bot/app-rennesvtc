// Changement de l'adresse e-mail (= identifiant de connexion) d'un chauffeur, reserve a l'administrateur.
// Le compte de connexion d'abord (il refuse une adresse deja prise), puis la fiche.
async function changeDriverEmail(db, driverId, rawEmail) {
  const email = String(rawEmail ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Adresse e-mail invalide.' };
  const { data: profile } = await db.from('profiles').select('role, email').eq('id', driverId).single();
  if (profile?.role !== 'chauffeur') return { error: 'Chauffeur introuvable' };
  if (String(profile.email ?? '').toLowerCase() === email) return { ok: true, email, unchanged: true };
  const { error } = await db.auth.admin.updateUserById(driverId, { email, email_confirm: true });
  if (error) return { error: /already|registered|exists/i.test(error.message) ? 'Cette adresse est deja utilisee par un autre compte.' : error.message };
  const { error: profileError } = await db.from('profiles').update({ email }).eq('id', driverId);
  if (profileError) return { error: profileError.message };
  return { ok: true, email };
}

module.exports = { changeDriverEmail };
