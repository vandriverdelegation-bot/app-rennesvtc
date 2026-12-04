// Capacites maximales par gamme pour les reservations des clients (au-dela : demande de devis).
// Memes chiffres dans le module web (backend/public/reserver) et dans la base (supabase/064).
const CAPACITY = { confort: { passengers: 3, bags: 2 }, affaires: { passengers: 3, bags: 2 }, van: { passengers: 7, bags: 8 } };

const CAPACITY_MESSAGE = 'Capacité dépassée : 3 passagers et 2 bagages au maximum en berline, 7 passagers et 8 bagages en van. Merci de faire une demande de devis.';

const overCapacity = (category, passengers, bags) => {
  const max = CAPACITY[category];
  return !!max && ((Number(passengers) || 1) > max.passengers || (Number(bags) || 0) > max.bags);
};

module.exports = { CAPACITY, CAPACITY_MESSAGE, overCapacity };
