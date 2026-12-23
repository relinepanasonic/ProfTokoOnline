-- "Marketplace fees changed, recount": stamp rate changes and compare them with when each price record was counted.
alter table market_fees add column if not exists changed_at timestamptz;
alter table market_programs add column if not exists changed_at timestamptz;
alter table price_records add column if not exists rated_at timestamptz;

create or replace function stamp_rate_change() returns trigger language plpgsql set search_path = public as $$
declare meta text[] := array['id','client_id','created_at','updated_at','updated_by','updated_month','checked_on','source_url','changed_at','label'];
begin
  if tg_op = 'INSERT' or (to_jsonb(new) - meta) is distinct from (to_jsonb(old) - meta) then new.changed_at := now(); end if;
  return new;
end $$;
drop trigger if exists stamp_rate_change on market_fees;
create trigger stamp_rate_change before insert or update on market_fees for each row execute function stamp_rate_change();
drop trigger if exists stamp_rate_change on market_programs;
create trigger stamp_rate_change before insert or update on market_programs for each row execute function stamp_rate_change();

update market_programs set changed_at = updated_at where updated_by = 'Official rate check' and changed_at is null;
alter table market_fees disable trigger stamp_rate_change;
update market_fees set changed_at = (select max(updated_at) from market_programs where updated_by = 'Official rate check')
 where updated_by = 'Official rate check' and changed_at is null;
alter table market_fees enable trigger stamp_rate_change;

update price_records r set rated_at = (select max(at) from price_record_logs l where l.record_id = r.id and l.action in ('first_count','recounted'))
 where r.counted_at is not null and r.rated_at is null;

do $$ declare def text; begin
  select pg_get_functiondef(oid) into def from pg_proc where proname='save_price_count';
  if def not like '%rated_at%' then
    def := replace(def, 'rates = rates_,', 'rates = rates_, rated_at = now(),');
    execute def;
  end if;
  select pg_get_functiondef(oid) into def from pg_proc where proname='price_records_guard';
  if def not like '%rated_at%' then
    def := replace(def, 'new.counted_at := old.counted_at;', 'new.rated_at := old.rated_at; new.counted_at := old.counted_at;');
    def := replace(def, 'new.counted_at := null;', 'new.rated_at := null; new.counted_at := null;');
    execute def;
  end if;
end $$;

create or replace function price_records_outdated() returns table (record_id uuid, changed_at timestamptz)
language sql stable set search_path = public as $$
  select r.id, max(x.changed_at)
    from price_records r
    cross join lateral (
      select f.changed_at from market_fees f
       where f.client_id = r.client_id and f.platform = r.platform and f.jenis_toko = r.jenis_toko and f.changed_at > r.rated_at
         and exists (select 1 from price_calc_items i where i.record_id = r.id
                      and coalesce(i.category,'') = coalesce(f.category,'') and coalesce(i.sub_category,'') = coalesce(f.sub_category,'')
                      and coalesce(i.jenis_product,'') = coalesce(f.jenis_product,''))
      union all
      select p.changed_at from market_programs p
       where p.platform = r.platform and p.changed_at > r.rated_at and coalesce((r.settings -> 'on' ->> p.key)::boolean, false)
    ) x
   where r.rated_at is not null
   group by r.id
$$;
revoke all on function price_records_outdated() from public, anon;
grant execute on function price_records_outdated() to authenticated;
