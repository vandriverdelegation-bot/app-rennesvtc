// Lancer : node --test src/driverEmail.test.js (depuis backend). Base factice : rien n'est ecrit en ligne.
const test = require('node:test');
const assert = require('node:assert/strict');
const { changeDriverEmail } = require('./driverEmail');

function fakeDb(profile, authError = null) {
  const calls = [];
  return {
    calls,
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: profile }) }) }),
      update: (v) => ({ eq: async () => { calls.push(['profil', v.email]); return {}; } }),
    }),
    auth: { admin: { updateUserById: async (id, v) => { calls.push(['compte', v.email]); return { error: authError }; } } },
  };
}
const driver = { role: 'chauffeur', email: 'ancien@exemple.fr' };

test('change le compte de connexion puis la fiche', async () => {
  const db = fakeDb(driver);
  assert.deepEqual(await changeDriverEmail(db, 'x', '  Nouveau@Exemple.fr '), { ok: true, email: 'nouveau@exemple.fr' });
  assert.deepEqual(db.calls, [['compte', 'nouveau@exemple.fr'], ['profil', 'nouveau@exemple.fr']]);
});

test('refuse une adresse invalide, un non-chauffeur ; ne touche pas la fiche si le compte refuse', async () => {
  assert.ok((await changeDriverEmail(fakeDb(driver), 'x', 'pas-une-adresse')).error);
  assert.ok((await changeDriverEmail(fakeDb({ role: 'client', email: 'a@b.fr' }), 'x', 'c@d.fr')).error);
  const db = fakeDb(driver, { message: 'A user with this email address has already been registered' });
  assert.match((await changeDriverEmail(db, 'x', 'pris@exemple.fr')).error, /deja utilisee/);
  assert.deepEqual(db.calls, [['compte', 'pris@exemple.fr']]);
});

test('adresse inchangee : rien a ecrire', async () => {
  const db = fakeDb(driver);
  assert.equal((await changeDriverEmail(db, 'x', 'Ancien@exemple.fr')).unchanged, true);
  assert.deepEqual(db.calls, []);
});
