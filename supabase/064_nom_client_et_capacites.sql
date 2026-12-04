-- 1) Le client (et le chauffeur) peut modifier son propre nom : l'ecran existait dans l'appli mais la base refusait l'enregistrement.
-- 2) Capacites maximales des reservations saisies par les clients (memes chiffres que packages/shared/capacity.js).
-- A executer dans Supabase > SQL Editor, apres 063_notes_chauffeurs.sql.
grant update (full_name) on profiles to authenticated;

create or replace function guard_ride_capacity() returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Seulement les demandes saisies par un client : le back-office et les chauffeurs gardent la main.
  if auth.uid() is not null and new.created_by = 'client' and coalesce(new.service_type, '') <> 'devis' then
    if (new.vehicle_category in ('confort', 'affaires') and (coalesce(new.passenger_count, 1) > 3 or coalesce(new.luggage_count, 0) > 2))
       or (new.vehicle_category = 'van' and (coalesce(new.passenger_count, 1) > 7 or coalesce(new.luggage_count, 0) > 8)) then
      raise exception 'Capacité dépassée : 3 passagers et 2 bagages au maximum en berline, 7 passagers et 8 bagages en van. Merci de faire une demande de devis.';
    end if;
  end if;
  return new;
end;
$$;

-- « zz » : s'execute apres rides_guard_columns, qui impose created_by = 'client' aux clients.
drop trigger if exists rides_zz_capacity on rides;
create trigger rides_zz_capacity before insert on rides for each row execute function guard_ride_capacity();
