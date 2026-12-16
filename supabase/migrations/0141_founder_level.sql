-- 0141_founder_level.sql
-- Founder = the level above Super Admin. A founder is a superadmin in every RLS policy (role stays 'superadmin',
-- so nothing else changes) plus profiles.is_founder = true. A superadmin can create another superadmin but only the Founder can delete a superadmin or the Founder;
-- only one Founder can exist.
alter table profiles add column if not exists is_founder boolean not null default false;

-- Nobody can grant or remove Founder from the app: the flag changes only with the service role / SQL editor.
create or replace function profiles_guard_founder() returns trigger
language plpgsql set search_path = public as $$
begin
  if (tg_op = 'INSERT' and new.is_founder) or (tg_op = 'UPDATE' and new.is_founder is distinct from old.is_founder) then
    -- NOT security definer: current_user is the caller's database role. App users are 'authenticated'/'anon';
    -- the service role and the SQL editor are not, so they can grant it.
    if current_user in ('authenticated', 'anon') then
      raise exception 'Founder can only be granted by the database owner';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_guard_founder on profiles;
create trigger profiles_guard_founder before insert or update on profiles
  for each row execute function profiles_guard_founder();

-- There is exactly one Founder.
create unique index if not exists profiles_one_founder on profiles (is_founder) where is_founder;
