-- Price records (one dated price count per store), optional marketplace programs, and a change log.

create table if not exists market_programs (
  platform text not null,
  key text not null,
  label text not null,
  pct numeric,            -- % of Harga Jual
  cap_rp numeric,         -- maximum per item for the % part
  flat_rp numeric,        -- flat Rp per order
  source_url text,
  checked_on date,
  updated_by text,
  updated_at timestamptz not null default now(),
  primary key (platform, key)
);
alter table market_programs enable row level security;
drop policy if exists market_programs_read on market_programs;
create policy market_programs_read on market_programs for select to authenticated using (true);
drop policy if exists market_programs_write on market_programs;
create policy market_programs_write on market_programs for all to authenticated
  using (my_role()::text = 'superadmin' or (my_role()::text = 'client_admin' and my_client_id() = '92213048-a91b-4202-9b47-8d1c38671082'))
  with check (my_role()::text = 'superadmin' or (my_role()::text = 'client_admin' and my_client_id() = '92213048-a91b-4202-9b47-8d1c38671082'));

-- Rates are left empty on purpose: staff fill them on the Marketplace Fee page.
insert into market_programs (platform, key, label) values
  ('Shopee', 'promo_xtra_plus', 'Promo XTRA+'),
  ('Shopee', 'live_xtra', 'Live XTRA'),
  ('Shopee', 'hemat_kirim', 'Hemat Biaya Kirim'),
  ('Shopee', 'preorder', 'Pre-order'),
  ('Tiktok Tokped', 'komisi_dinamis', 'Komisi Dinamis'),
  ('Tiktok Tokped', 'growth_xtra', 'Growth XTRA'),
  ('Tiktok Tokped', 'preorder', 'Pre-order'),
  ('Tiktok Tokped', 'logistics', 'Biaya Layanan Logistik')
on conflict do nothing;

create table if not exists price_records (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  owner text,
  store_name text,
  record_date date not null default current_date,
  platform text,
  jenis_toko text,
  settings jsonb,          -- {"on": {"gratis_ongkir": true, ...}, "affiliate_pct": 0}
  rates jsonb,             -- the fee rows and program rates used when the count was saved
  counted_at timestamptz,
  counted_by_name text,
  source_record_id uuid,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index if not exists price_records_client on price_records (client_id, record_date desc);
alter table price_calc_items add column if not exists record_id uuid references price_records(id) on delete cascade;
create index if not exists price_calc_items_record on price_calc_items (record_id);

-- No foreign key: the history stays even when a record is deleted.
create table if not exists price_record_logs (
  id bigint generated always as identity primary key,
  client_id uuid not null,
  record_id uuid not null,
  owner text,
  store_name text,
  at timestamptz not null default now(),
  user_id uuid,
  user_name text,
  action text not null,
  detail jsonb
);
create index if not exists price_record_logs_record on price_record_logs (record_id, at desc);

alter table price_records enable row level security;
alter table price_record_logs enable row level security;
do $$
declare staff text := $q$((select my_role())::text = 'superadmin' or (client_id = (select my_client_id()) and ((select my_role())::text = 'client_admin')))$q$;
begin
  execute 'drop policy if exists price_records_read on price_records';
  execute format('create policy price_records_read on price_records for select using (%s or (client_id = (select my_client_id()) and (select my_role())::text = ''branch_manager'' and owner = (select my_scope_owner())))', staff);
  execute 'drop policy if exists price_records_write on price_records';
  execute format('create policy price_records_write on price_records for all using (%1$s or (client_id = (select my_client_id()) and (select my_role())::text = ''branch_manager'' and owner = (select my_scope_owner()) and (select my_sub_active()))) with check (%1$s or (client_id = (select my_client_id()) and (select my_role())::text = ''branch_manager'' and owner = (select my_scope_owner()) and (select my_sub_active())))', staff);
  execute 'drop policy if exists price_record_logs_read on price_record_logs';
  execute format('create policy price_record_logs_read on price_record_logs for select using (%s or (client_id = (select my_client_id()) and (select my_role())::text = ''branch_manager'' and owner = (select my_scope_owner())))', staff);
end $$;

create or replace function price_actor() returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(display_name, ''), nullif(username, ''), email, 'System') from profiles where id = auth.uid()
$$;
revoke all on function price_actor() from public, anon;
grant execute on function price_actor() to authenticated;

create or replace function price_log(p_record uuid, p_action text, p_detail jsonb) returns void
language sql security definer set search_path = public as $$
  insert into price_record_logs (client_id, record_id, owner, store_name, user_id, user_name, action, detail)
  select client_id, id, owner, store_name, auth.uid(), coalesce(price_actor(), 'System'), p_action, p_detail
    from price_records where id = p_record
$$;
revoke all on function price_log(uuid, text, jsonb) from public, anon, authenticated;

-- Only save_price_count() may set the count stamp and the rates used.
create or replace function price_records_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare via_rpc boolean := coalesce(current_setting('app.price_count', true), '') = '1';
begin
  if tg_op = 'INSERT' then
    new.created_by_name := coalesce(price_actor(), 'System');
    new.created_at := now();
    if not via_rpc then new.counted_at := null; new.counted_by_name := null; new.rates := null; end if;
  elsif not via_rpc and auth.uid() is not null then
    new.counted_at := old.counted_at; new.counted_by_name := old.counted_by_name; new.rates := old.rates;
    new.settings := old.settings; new.platform := old.platform; new.jenis_toko := old.jenis_toko;
    new.created_at := old.created_at; new.created_by_name := old.created_by_name;
    new.client_id := old.client_id;
  end if;
  return new;
end $$;
drop trigger if exists price_records_guard on price_records;
create trigger price_records_guard before insert or update on price_records for each row execute function price_records_guard();

create or replace function price_records_audit() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform price_log(new.id, case when new.source_record_id is null then 'created' else 'duplicated' end,
      jsonb_build_object('record_date', new.record_date, 'from', (select jsonb_build_object('store', store_name, 'date', record_date) from price_records where id = new.source_record_id)));
  elsif tg_op = 'DELETE' then
    insert into price_record_logs (client_id, record_id, owner, store_name, user_id, user_name, action, detail)
    values (old.client_id, old.id, old.owner, old.store_name, auth.uid(), coalesce(price_actor(), 'System'), 'deleted', jsonb_build_object('record_date', old.record_date));
    return old;
  else
    if old.counted_at is null and new.counted_at is not null then
      perform price_log(new.id, 'first_count', jsonb_build_object('platform', new.platform, 'jenis_toko', new.jenis_toko, 'settings', new.settings));
    elsif new.rates is distinct from old.rates or new.settings is distinct from old.settings then
      perform price_log(new.id, 'recounted', jsonb_build_object('platform', new.platform, 'jenis_toko', new.jenis_toko, 'settings', new.settings,
        'before', jsonb_build_object('platform', old.platform, 'jenis_toko', old.jenis_toko, 'settings', old.settings)));
    end if;
    if new.record_date is distinct from old.record_date then
      perform price_log(new.id, 'date_changed', jsonb_build_object('from', old.record_date, 'to', new.record_date));
    end if;
  end if;
  return new;
end $$;
drop trigger if exists price_records_audit_iu on price_records;
create trigger price_records_audit_iu after insert or update on price_records for each row execute function price_records_audit();
drop trigger if exists price_records_audit_d on price_records;
create trigger price_records_audit_d before delete on price_records for each row execute function price_records_audit();

-- A product always belongs to its record's client, owner and store.
create or replace function price_items_from_record() returns trigger language plpgsql security definer set search_path = public as $$
declare r price_records;
begin
  if new.record_id is not null then
    select * into r from price_records where id = new.record_id;
    if auth.uid() is not null and my_role()::text <> 'superadmin' and r.client_id is distinct from my_client_id() then
      raise exception 'not allowed';
    end if;
    if auth.uid() is not null and my_role()::text = 'branch_manager' and r.owner is distinct from my_scope_owner() then
      raise exception 'not allowed';
    end if;
    new.client_id := r.client_id; new.owner := r.owner; new.store_name := r.store_name;
    if r.platform is not null then new.platform := r.platform; new.jenis_toko := r.jenis_toko; end if;
  end if;
  return new;
end $$;
drop trigger if exists price_items_from_record on price_calc_items;
create trigger price_items_from_record before insert or update on price_calc_items for each row execute function price_items_from_record();

create or replace function price_items_added() returns trigger language plpgsql security definer set search_path = public as $$
declare x record;
begin
  for x in select record_id, count(*) n, (array_agg(item_name order by item_name))[1:5] names from added where record_id is not null group by record_id loop
    perform price_log(x.record_id, 'products_added', jsonb_build_object('count', x.n, 'names', x.names));
  end loop;
  return null;
end $$;
drop trigger if exists price_items_added on price_calc_items;
create trigger price_items_added after insert on price_calc_items referencing new table as added for each statement execute function price_items_added();

create or replace function price_items_changed() returns trigger language plpgsql security definer set search_path = public as $$
declare changes jsonb := '{}'; k text;
begin
  if tg_op = 'DELETE' then
    if old.record_id is not null then
      perform price_log(old.record_id, 'product_removed', jsonb_build_object('item', old.item_name, 'modal_produk_rp', old.modal_produk_rp, 'harga_jual_rp', old.harga_jual_rp));
    end if;
    return old;
  end if;
  foreach k in array array['item_name','modal_produk_rp','harga_jual_rp','weight_kg','volume_cm3','category','sub_category','jenis_product'] loop
    if to_jsonb(old) -> k is distinct from to_jsonb(new) -> k then
      changes := changes || jsonb_build_object(k, jsonb_build_array(to_jsonb(old) -> k, to_jsonb(new) -> k));
    end if;
  end loop;
  if new.record_id is not null and changes <> '{}' then
    perform price_log(new.record_id, 'product_edited', jsonb_build_object('item', old.item_name, 'changes', changes));
  end if;
  return new;
end $$;
drop trigger if exists price_items_changed on price_calc_items;
create trigger price_items_changed after update or delete on price_calc_items for each row execute function price_items_changed();

-- The fee form: store the choices and take a copy of today's rates for every product in the record.
create or replace function save_price_count(p_record uuid, p_platform text, p_jenis_toko text, p_settings jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare r price_records; role_ text := my_role()::text; master uuid := '92213048-a91b-4202-9b47-8d1c38671082'; fee_client uuid; rates_ jsonb;
begin
  select * into r from price_records where id = p_record;
  if r.id is null or not coalesce(
       role_ = 'superadmin'
    or (role_ = 'client_admin' and r.client_id = my_client_id())
    or (role_ = 'branch_manager' and r.client_id = my_client_id() and r.owner = my_scope_owner() and my_sub_active()), false) then
    raise exception 'not allowed';
  end if;
  if coalesce(p_platform, '') = '' or coalesce(p_jenis_toko, '') = '' then raise exception 'pick a platform and shop type'; end if;
  fee_client := case when role_ <> 'branch_manager' and exists (select 1 from market_fees where client_id = r.client_id) then r.client_id else master end;

  perform set_config('app.price_count', '1', true);
  select jsonb_build_object(
    'programs', coalesce((select jsonb_object_agg(key, jsonb_build_object('label', label, 'pct', pct, 'cap_rp', cap_rp, 'flat_rp', flat_rp))
                            from market_programs where platform = p_platform), '{}'),
    'fees', coalesce((select jsonb_object_agg(concat_ws('::', coalesce(f.category,''), coalesce(f.sub_category,''), coalesce(f.jenis_product,''), f.platform, coalesce(f.jenis_toko,'')),
                                              to_jsonb(f) - 'id' - 'client_id' - 'created_at' - 'updated_by')
                        from market_fees f
                       where f.client_id = fee_client and f.platform = p_platform and f.jenis_toko = p_jenis_toko
                         and exists (select 1 from price_calc_items i where i.record_id = p_record
                                      and coalesce(i.category,'') = coalesce(f.category,'') and coalesce(i.sub_category,'') = coalesce(f.sub_category,'')
                                      and coalesce(i.jenis_product,'') = coalesce(f.jenis_product,''))), '{}'))
  into rates_;
  update price_records set platform = p_platform, jenis_toko = p_jenis_toko, settings = p_settings, rates = rates_,
         counted_at = coalesce(counted_at, now()), counted_by_name = coalesce(counted_by_name, price_actor())
   where id = p_record;
  update price_calc_items set platform = p_platform, jenis_toko = p_jenis_toko where record_id = p_record;
  perform set_config('app.price_count', '', true);
end $$;
revoke all on function save_price_count(uuid, text, text, jsonb) from public, anon;
grant execute on function save_price_count(uuid, text, text, jsonb) to authenticated;

-- Existing products: one (not yet counted) record per store.
do $$
declare g record; rid uuid;
begin
  for g in select client_id, owner, store_name, min(created_at) t from price_calc_items where record_id is null group by 1,2,3 loop
    insert into price_records (client_id, owner, store_name, record_date) values (g.client_id, g.owner, g.store_name, g.t::date) returning id into rid;
    update price_calc_items set record_id = rid where record_id is null and client_id = g.client_id
       and owner is not distinct from g.owner and store_name is not distinct from g.store_name;
  end loop;
end $$;

-- Renaming an owner or store in the Core List carries over to price records.
do $$
declare def text;
begin
  select pg_get_functiondef(oid) into def from pg_proc where proname = 'rename_core_entity' limit 1;
  if def not like '%update price_records%' then
    def := regexp_replace(def, 'update price_calc_items set owner = p_new_value', E'update price_records set owner = p_new_value\n     where client_id = p_client_id and owner = p_old_value;\n    update price_calc_items set owner = p_new_value');
    def := regexp_replace(def, 'update price_calc_items set store_name = p_new_value', E'update price_records set store_name = p_new_value\n     where client_id = p_client_id and store_name = p_old_value;\n    update price_calc_items set store_name = p_new_value');
    execute def;
  end if;
end $$;
