// The Price Calculator maths: mandatory marketplace fees plus the optional programs switched on for a price record.

export type Fee = {
  category: string; sub_category: string | null; jenis_product: string | null;
  platform: string; jenis_toko: string | null;
  platform_fee_pct: number; biaya_proses_pesanan_rp: number; biaya_layanan_mall_pct: number;
  min_gratis_ongkir_biasa_pct: number; max_gratis_ongkir_biasa_rp: number;
  min_gratis_ongkir_khusus_pct: number; max_gratis_ongkir_khusus_rp: number;
  min_promo_xtra_pct?: number; max_promo_xtra_rp?: number;
  spaylater_xtra_3mo_pct?: number; spaylater_xtra_6mo_pct?: number;
  pajak_pct?: number;
};
export type Program = { label: string; pct: number | null; cap_rp: number | null; flat_rp: number | null };
export type Settings = { on: Record<string, boolean>; affiliate_pct?: number; ads_roas?: number };
export type Rates = { programs: Record<string, Program>; fees: Record<string, Fee> };
export type CalcItem = { modal_produk_rp: number; harga_jual_rp: number; weight_kg: number; volume_cm3: number };

// Shipping tier: either condition makes the product "khusus".
export const KHUSUS_WEIGHT_KG = 5;
export const KHUSUS_VOLUME_CM3 = 20000;

export const feeKey = (x: { category: string | null; sub_category: string | null; jenis_product: string | null; platform: string | null; jenis_toko: string | null }) =>
  [x.category || "", x.sub_category || "", x.jenis_product || "", x.platform || "", x.jenis_toko || ""].join("::");

export type Option = { key: string; label: string; from: "table" | "program" };

/** The optional programs a platform offers. "table" rates differ per category (market_fees); "program" rates are one per platform. */
export const OPTIONS: Record<string, Option[]> = {
  Shopee: [
    { key: "gratis_ongkir", label: "Gratis Ongkir XTRA", from: "table" },
    { key: "promo_xtra", label: "Promo XTRA", from: "table" },
    { key: "promo_xtra_plus", label: "Promo XTRA+", from: "program" },
    { key: "spaylater_3", label: "SPayLater XTRA (3 months)", from: "table" },
    { key: "spaylater_6", label: "SPayLater XTRA (6 months)", from: "table" },
    { key: "live_xtra", label: "Live XTRA", from: "program" },
    { key: "video_xtra", label: "Video XTRA", from: "program" },
    { key: "hemat_kirim", label: "Hemat Biaya Kirim", from: "program" },
    { key: "preorder", label: "Pre-order", from: "program" },
  ],
  "Tiktok Tokped": [
    { key: "promo_xtra", label: "Promo / Voucher XTRA", from: "table" },
    { key: "growth_xtra", label: "Growth XTRA", from: "program" },
    { key: "preorder", label: "Pre-order", from: "program" },
    { key: "logistics", label: "Biaya Layanan Logistik", from: "program" },
  ],
};

const n = (v: unknown) => Number(v) || 0;
const capped = (amount: number, cap: unknown) => (n(cap) > 0 ? Math.min(amount, n(cap)) : amount);

export type Line = { key: string; label: string; rp: number; missing?: boolean };
/** breakEvenRoas: the lowest ads ROAS that does not lose money, or null when the product loses even without ads. */
export type Result = { lines: Line[]; totalBiaya: number; pajak: number; profit: number; margin: number; breakEvenRoas: number | null };

export function computeBiaya(item: CalcItem, fee: Fee, settings: Settings, programs: Record<string, Program>): Result {
  const hj = n(item.harga_jual_rp);
  const lines: Line[] = [
    { key: "platform", label: "Biaya admin platform", rp: (n(fee.platform_fee_pct) / 100) * hj },
    { key: "proses", label: "Biaya proses pesanan", rp: n(fee.biaya_proses_pesanan_rp) },
  ];
  const mall = (n(fee.biaya_layanan_mall_pct) / 100) * hj;
  if (mall) lines.push({ key: "mall", label: "Biaya layanan Mall", rp: mall });

  const khusus = n(item.weight_kg) > KHUSUS_WEIGHT_KG || n(item.volume_cm3) > KHUSUS_VOLUME_CM3;
  const table: Record<string, [pct: unknown, cap: unknown]> = {
    gratis_ongkir: khusus ? [fee.min_gratis_ongkir_khusus_pct, fee.max_gratis_ongkir_khusus_rp] : [fee.min_gratis_ongkir_biasa_pct, fee.max_gratis_ongkir_biasa_rp],
    promo_xtra: [fee.min_promo_xtra_pct, fee.max_promo_xtra_rp],
    spaylater_3: [fee.spaylater_xtra_3mo_pct, 0],
    spaylater_6: [fee.spaylater_xtra_6mo_pct, 0],
  };
  // TikTok's dynamic commission is charged to every seller. Its per-category rates sit in the table's "gratis ongkir" columns.
  if (fee.platform === "Tiktok Tokped") {
    const [pct, cap] = table.gratis_ongkir;
    lines.push({ key: "komisi_dinamis", label: "Komisi Dinamis", rp: capped((n(pct) / 100) * hj, cap) });
  }
  // Shopee: Live / Video XTRA cost 2% instead of 3% for sellers in Promo XTRA or XTRA+.
  const inPromo = settings.on.promo_xtra || settings.on.promo_xtra_plus;
  for (const o of OPTIONS[fee.platform] ?? []) {
    if (!settings.on[o.key]) continue;
    if (o.from === "table") {
      const [pct, cap] = table[o.key];
      lines.push({ key: o.key, label: o.label, rp: capped((n(pct) / 100) * hj, cap) });
    } else {
      const p = programs[o.key];
      const missing = !p || (p.pct == null && p.flat_rp == null);
      const pct = inPromo && (o.key === "live_xtra" || o.key === "video_xtra") ? Math.min(n(p?.pct), 2) : n(p?.pct);
      lines.push({ key: o.key, label: o.label, rp: missing ? 0 : capped((pct / 100) * hj, p.cap_rp) + n(p.flat_rp), missing });
    }
  }
  if (n(settings.affiliate_pct) > 0) lines.push({ key: "affiliate", label: `Komisi afiliasi ${settings.affiliate_pct}%`, rp: (n(settings.affiliate_pct) / 100) * hj });

  // Estimated ad spend: at ROAS x, each sale costs price / x in ads.
  const ads = n(settings.ads_roas) > 0 ? hj / n(settings.ads_roas) : 0;
  if (ads) lines.push({ key: "ads", label: `Perkiraan iklan (ROAS ${settings.ads_roas})`, rp: ads });

  const pajak = (n(fee.pajak_pct) / 100) * hj;
  lines.push({ key: "pajak", label: "Pajak", rp: pajak });
  const totalBiaya = lines.reduce((s, l) => s + l.rp, 0);
  const profit = hj - n(item.modal_produk_rp) - totalBiaya;
  const beforeAds = profit + ads;
  return { lines, totalBiaya, pajak, profit, margin: hj > 0 ? (profit / hj) * 100 : 0, breakEvenRoas: beforeAds > 0 && hj > 0 ? hj / beforeAds : null };
}

export const formatRp = (v: number) => Math.round(v || 0).toLocaleString("id-ID");
export const parseRp = (s: string) => Number(s.replace(/[^\d-]/g, "")) || 0;
export const signedRp = (v: number) => (v < 0 ? "−" : "") + "Rp " + formatRp(Math.abs(v));
export const formatDate = (d: string) => new Date(d.length === 10 ? d + "T00:00:00" : d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
