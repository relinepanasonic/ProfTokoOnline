-- APPLIED to the live database on 23 Dec 2026, approved by the owner.
-- Sources, read 23 Dec 2026:
--   Shopee  https://seller.shopee.co.id/edu/article/27684 (Gratis Ongkir XTRA), /3489 (fee summary)
--   TikTok  https://seller-id.tokopedia.com/university/essay?knowledge_id=6385751723132688 (Komisi Dinamis)
-- Fee table used by the calculator: client 92213048-a91b-4202-9b47-8d1c38671082

begin;

-- 1) Shopee non-Mall Gratis Ongkir XTRA, in force since 1 Dec 2026. Old percentage -> new percentage, per the official tier table.
update market_fees set
  min_gratis_ongkir_biasa_pct = case min_gratis_ongkir_biasa_pct when 1 then 1.5 when 2 then 5 when 3.5 then 6.5 when 5.5 then 8.5 when 6 then 9 when 6.5 then 9.5 when 7.5 then 10.5 when 8 then 11 else min_gratis_ongkir_biasa_pct end,
  min_gratis_ongkir_khusus_pct = case min_gratis_ongkir_khusus_pct when 2.5 then 3.5 when 3.5 then 7 when 5 then 8.5 when 7 then 10.5 when 7.5 then 11 when 8 then 11.5 when 9 then 12.5 when 9.5 then 13 else min_gratis_ongkir_khusus_pct end,
  max_gratis_ongkir_biasa_rp = 60000,
  max_gratis_ongkir_khusus_rp = 80000,
  updated_month = 'Desember 2026', updated_by = 'Official rate check'
where client_id = '92213048-a91b-4202-9b47-8d1c38671082' and platform = 'Shopee' and jenis_toko = 'Regular | Star | Star+'
  and max_gratis_ongkir_biasa_rp = 40000; -- never applied twice
-- Shopee Mall gets the same new rates from 1 Jan 2027: run the same update then, with jenis_toko = 'Shopee Mall'.

-- 2) TikTok dynamic commission: the maximum per item is Rp60.000 since 16 Sep 2026 (the table has Rp80.000).
update market_fees set max_gratis_ongkir_biasa_rp = 60000, max_gratis_ongkir_khusus_rp = 60000,
  updated_month = 'Desember 2026', updated_by = 'Official rate check'
where client_id = '92213048-a91b-4202-9b47-8d1c38671082' and platform = 'Tiktok Tokped' and max_gratis_ongkir_biasa_rp = 80000;

-- 3) Shopee program rates that are empty today.
update market_programs set pct = v.pct, cap_rp = v.cap, checked_on = '2026-12-23', updated_by = 'Official rate check', updated_at = now(),
       source_url = 'https://seller.shopee.co.id/edu/article/3489'
  from (values ('promo_xtra_plus', 6.5, 80000), ('live_xtra', 3, 20000), ('video_xtra', 3, 20000), ('preorder', 3, null)) v(key, pct, cap)
 where market_programs.platform = 'Shopee' and market_programs.key = v.key;

commit;
