import { describe, it, expect } from "vitest";
import { computeBiaya, type Fee } from "./priceCalc";

const fee: Fee = {
  category: "c", sub_category: "s", jenis_product: "j", platform: "Shopee", jenis_toko: "Star",
  platform_fee_pct: 10, biaya_proses_pesanan_rp: 1250, biaya_layanan_mall_pct: 0,
  min_gratis_ongkir_biasa_pct: 8, max_gratis_ongkir_biasa_rp: 40000, min_gratis_ongkir_khusus_pct: 9.5, max_gratis_ongkir_khusus_rp: 60000,
  min_promo_xtra_pct: 4.5, max_promo_xtra_rp: 60000, spaylater_xtra_3mo_pct: 2.5, spaylater_xtra_6mo_pct: 4, pajak_pct: 0.5,
};
const item = { modal_produk_rp: 50000, harga_jual_rp: 100000, weight_kg: 1, volume_cm3: 1000 };

describe("computeBiaya", () => {
  it("counts only mandatory fees when no program is on", () => {
    const r = computeBiaya(item, fee, { on: {} }, {});
    expect(r.totalBiaya).toBe(10000 + 1250 + 500);
    expect(r.profit).toBe(50000 - 11750);
  });
  it("adds the switched-on programs, capped", () => {
    const r = computeBiaya({ ...item, harga_jual_rp: 2_000_000 }, fee, { on: { gratis_ongkir: true, promo_xtra: true } }, {});
    expect(r.lines.find((l) => l.key === "gratis_ongkir")!.rp).toBe(40000);
    expect(r.lines.find((l) => l.key === "promo_xtra")!.rp).toBe(60000);
  });
  it("takes the ad spend from the estimated ROAS and gives the break-even ROAS", () => {
    const r = computeBiaya(item, fee, { on: {}, ads_roas: 5 }, {});
    expect(r.lines.find((l) => l.key === "ads")!.rp).toBe(20000);
    expect(r.profit).toBe(50000 - 11750 - 20000);
    expect(r.breakEvenRoas).toBeCloseTo(100000 / 38250, 5);
    expect(computeBiaya({ ...item, modal_produk_rp: 99000 }, fee, { on: {} }, {}).breakEvenRoas).toBeNull();
  });
  it("always charges TikTok's dynamic commission", () => {
    const r = computeBiaya(item, { ...fee, platform: "Tiktok Tokped" }, { on: {} }, {});
    expect(r.lines.find((l) => l.key === "komisi_dinamis")!.rp).toBe(8000);
  });
  it("charges 2% for Live XTRA with Promo XTRA on", () => {
    const r = computeBiaya(item, fee, { on: { live_xtra: true, promo_xtra: true } }, { live_xtra: { label: "Live", pct: 3, cap_rp: 20000, flat_rp: null } });
    expect(r.lines.find((l) => l.key === "live_xtra")!.rp).toBe(2000);
  });
  it("uses platform program rates and affiliate, and flags a rate nobody filled", () => {
    const r = computeBiaya(item, fee, { on: { live_xtra: true, hemat_kirim: true }, affiliate_pct: 5 },
      { live_xtra: { label: "Live", pct: 3, cap_rp: 2000, flat_rp: null }, hemat_kirim: { label: "H", pct: null, cap_rp: null, flat_rp: null } });
    expect(r.lines.find((l) => l.key === "live_xtra")!.rp).toBe(2000);
    expect(r.lines.find((l) => l.key === "affiliate")!.rp).toBe(5000);
    expect(r.lines.find((l) => l.key === "hemat_kirim")!.missing).toBe(true);
  });
});
