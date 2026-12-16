-- 0141_founder_level.sql
-- Founder = the level above Super Admin. A founder is a superadmin in every RLS policy (role stays 'superadmin',
-- so nothing else changes) plus profiles.is_founder = true. Only a founder may create, edit or delete another
-- founder or a superadmin (enforced in /api/users).
alter table profiles add column if not exists is_founder boolean not null default false;

-- Nobody can grant or remove Founder from the app: the flag changes only with the service role / SQL editor.
create or replace function profiles_guard_founder() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (tg_op = 'INSERT' and new.is_founder) or (tg_op = 'UPDATE' and new.is_founder is distinct from old.is_founder) then
    if coalesce(auth.role(), '') not in ('service_role') and current_user not in ('postgres', 'supabase_admin') then
      raise exception 'Founder can only be granted by the database owner';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_guard_founder on profiles;
create trigger profiles_guard_founder before insert or update on profiles
  for each row execute function profiles_guard_founder();
