-- Notes entre chauffeurs sur une course. Table separee de « rides » : le client lit sa course, il ne doit jamais lire ces notes.
-- Aucune politique RLS : la table n'est accessible que par le serveur (cle service), qui controle les droits.
-- A executer dans Supabase > SQL Editor, apres 062_zones_au_km.sql.
create table if not exists ride_driver_notes (
  ride_id uuid primary key references rides(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  updated_by uuid references profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table ride_driver_notes enable row level security;
