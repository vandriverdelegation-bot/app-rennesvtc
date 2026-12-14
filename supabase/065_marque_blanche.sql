-- 065 : suivi en marque blanche (sans l'identite de la societe). Reserve a l'admin, comme le donneur d'ordre.
-- A executer dans Supabase > SQL Editor.
alter table rides add column if not exists white_label boolean not null default false;

create or replace function restrict_orderer() returns trigger as $$
begin
  if auth.uid() is not null and not exists (select 1 from profiles where id = auth.uid() and (role = 'admin' or is_owner)) then
    if tg_op = 'INSERT' then
      new.orderer_name := null;
      new.orderer_email := null;
      new.orderer_phone := null;
      new.white_label := false;
    else
      new.orderer_name := old.orderer_name;
      new.orderer_email := old.orderer_email;
      new.orderer_phone := old.orderer_phone;
      new.white_label := old.white_label;
    end if;
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public;
