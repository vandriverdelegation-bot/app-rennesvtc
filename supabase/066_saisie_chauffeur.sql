-- 066 : qui a saisi la reservation (un chauffeur peut modifier les siennes). Ecrit par le serveur uniquement.
-- A executer dans Supabase > SQL Editor.
alter table rides add column if not exists creator_id uuid references profiles(id) on delete set null;

create or replace function guard_ride_creator() returns trigger as $$
begin
  if auth.uid() is not null then
    if tg_op = 'INSERT' then new.creator_id := null; else new.creator_id := old.creator_id; end if;
  end if;
  return new;
end;
$$ language plpgsql set search_path = public;

drop trigger if exists rides_guard_creator on rides;
create trigger rides_guard_creator before insert or update on rides for each row execute function guard_ride_creator();
