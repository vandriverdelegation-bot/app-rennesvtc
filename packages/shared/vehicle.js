// Vehicule d'un chauffeur pour une course (appli chauffeur et serveur : le client voit le meme).
// Gamme demandee ; une course Confort sans berline confort se fait en Affaires ; sinon le premier vehicule.
function chooseVehicle(vehicles, category) {
  const all = vehicles ?? [];
  const pool = all.some((v) => v.active) ? all.filter((v) => v.active) : all;
  const of = (c) => pool.find((v) => v.vehicle_category === c);
  return of(category) ?? (category === 'confort' ? of('affaires') : undefined) ?? pool[0] ?? null;
}

module.exports = { chooseVehicle };
