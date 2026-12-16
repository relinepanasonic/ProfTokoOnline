"use client";

import Link from "next/link";
import { createPortal } from "react-dom";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { FEE_SOURCE_CLIENT_ID } from "@/lib/feeSource";
import { suggestTypes } from "@/lib/feeSuggest";

export const dynamic = "force-dynamic";

type Fee = {
  category: string; sub_category: string | null; jenis_product: string | null;
  platform: string; jenis_toko: string | null;
  platform_fee_pct: number; biaya_proses_pesanan_rp: number; biaya_layanan_mall_pct: number;
  min_gratis_ongkir_biasa_pct: number; max_gratis_ongkir_biasa_rp: number;
  min_gratis_ongkir_khusus_pct: number; max_gratis_ongkir_khusus_rp: number;
  pajak_pct?: number; // 0128 — absent until that migration has run
};
type Item = {
  id: string; item_name: string;
  owner: string | null; store_name: string | null;
  category: string | null; sub_category: string | null; jenis_product: string | null;
  platform: string | null; jenis_toko: string | null;
  modal_produk_rp: number; harga_jual_rp: number;
  weight_kg: number; volume_cm3: number;
};
type StoreLink = { owner: string | null; brand: string | null; store_name: string | null };
type Toast = { kind: "ok" | "err"; text: string } | null;
type View = "all" | "loss" | "nofee";

// Shipping-weight threshold that flips a product from the "biasa" to the
// "khusus" Gratis Ongkir tier (either condition triggers it, per the
// business rule as given — not derived from any dimension table).
const KHUSUS_WEIGHT_KG = 5;
const KHUSUS_VOLUME_CM3 = 20000;

// Header names the bulk upload (/api/pricecalc/import) matches by name.
const TEMPLATE_HEADERS = ["Item Product", "Category", "Sub Category", "Jenis Product", "Platform", "Jenis Toko", "Modal Produk", "Harga Jual", "Berat (Kg)", "Volume (cm3)"];

function feeKey(x: { category: string | null; sub_category: string | null; jenis_product: string | null; platform: string | null; jenis_toko: string | null }): string {
  return [x.category || "", x.sub_category || "", x.jenis_product || "", x.platform || "", x.jenis_toko || ""].join("::");
}

// Total Biaya = Platform Fee % + Biaya Proses Pesanan (flat) + Biaya
// Layanan Mall % (0 for non-mall rows already, no extra branching needed)
// + Gratis Ongkir subsidy, capped: MIN(ongkir_pct% x Harga Jual, ongkir_max_rp)
// + Pajak % x Harga Jual.
// Ongkir tier (biasa vs khusus) is picked from the product's own
// weight/volume, not from the matched fee row.
function computeBiaya(item: Item, fee: Fee | null): { totalBiaya: number; pajak: number; profit: number; ongkirTier: "biasa" | "khusus" | null } {
  const hj = item.harga_jual_rp || 0;
  if (!fee) return { totalBiaya: 0, pajak: 0, profit: hj - (item.modal_produk_rp || 0), ongkirTier: null };

  const isKhusus = (item.weight_kg || 0) > KHUSUS_WEIGHT_KG || (item.volume_cm3 || 0) > KHUSUS_VOLUME_CM3;
  const ongkirPct = isKhusus ? fee.min_gratis_ongkir_khusus_pct : fee.min_gratis_ongkir_biasa_pct;
  const ongkirMaxRp = isKhusus ? fee.max_gratis_ongkir_khusus_rp : fee.max_gratis_ongkir_biasa_rp;
  const ongkirCost = Math.min((ongkirPct / 100) * hj, ongkirMaxRp);

  const platformFee = (fee.platform_fee_pct / 100) * hj;
  const mallFee = (fee.biaya_layanan_mall_pct / 100) * hj;
  const pajak = ((fee.pajak_pct || 0) / 100) * hj;
  const totalBiaya = platformFee + fee.biaya_proses_pesanan_rp + mallFee + Math.max(ongkirCost, 0) + pajak;
  return { totalBiaya, pajak, profit: hj - (item.modal_produk_rp || 0) - totalBiaya, ongkirTier: isKhusus ? "khusus" : "biasa" };
}

function formatRp(n: number): string { return Math.round(n || 0).toLocaleString("id-ID"); }
function parseRp(s: string): number { return Number(s.replace(/[^\d-]/g, "")) || 0; }
function signedRp(n: number): string { return (n < 0 ? "−" : "") + "Rp " + formatRp(Math.abs(n)); }

async function fetchAll<T>(supabase: ReturnType<typeof createClient>, table: string, clientId: string, select = "*"): Promise<T[]> {
  const PAGE = 1000;
  let from = 0;
  let all: T[] = [];
  for (;;) {
    const { data, error } = await supabase.from(table).select(select).eq("client_id", clientId).range(from, from + PAGE - 1);
    if (error || !data || !data.length) break;
    all = all.concat(data as T[]);
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return all;
}

export default function Page() {
  const [supabase] = useState(() => createClient());
  const [clientId, setClientId] = useState("");
  // Which tenant's market_fees to read — Owners read the master fee table
  // (see lib/feeSource.ts), staff read their own tenant. A ref, not state,
  // so every reload(clientId) call site keeps using the right source.
  const feeCidRef = useRef("");
  const [role, setRole] = useState("");
  const [scopeOwner, setScopeOwner] = useState("");
  const [canEdit, setCanEdit] = useState(false);
  const [fees, setFees] = useState<Fee[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [links, setLinks] = useState<StoreLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  // Store filter — an Owner login is hard-scoped by RLS already (this is
  // just a within-their-own-stores narrowing); staff use it to look at one
  // store at a time across the whole tenant.
  const [ownerFilter, setOwnerFilter] = useState("");
  const [storeFilter, setStoreFilter] = useState("");
  const [view, setView] = useState<View>("all");
  const [showAdd, setShowAdd] = useState(false);
  const [showBulk, setShowBulk] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState("");
  const [toast, setToast] = useState<Toast>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isOwnerLogin = role === "branch_manager";

  function flash(kind: "ok" | "err", text: string) {
    setToast({ kind, text });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), kind === "err" ? 6000 : 2200);
  }

  const feeMap = useMemo(() => {
    const m = new Map<string, Fee>();
    for (const f of fees) m.set(feeKey(f), f);
    return m;
  }, [fees]);

  const reload = useCallback(async (cid: string) => {
    if (!cid) { setItems([]); setLoading(false); return; }
    setLoading(true);
    const [feeRows, itemRows, linkRows] = await Promise.all([
      // "*" (not a column list) so the page keeps working before migration
      // 0128 adds pajak_pct — a missing column just reads as undefined (0).
      fetchAll<Fee>(supabase, "market_fees", feeCidRef.current || cid),
      fetchAll<Item>(supabase, "price_calc_items", cid),
      supabase.from("store_links").select("owner,brand,store_name").eq("client_id", cid).order("owner").then((r) => (r.data as StoreLink[]) || []),
    ]);
    setFees(feeRows);
    setItems(itemRows);
    setLinks(linkRows);
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data: profile } = await supabase.from("profiles").select("role,client_id,scope_owner").eq("id", user.id).single();
      const r = profile?.role || "";
      setRole(r);
      setScopeOwner(profile?.scope_owner || "");
      setCanEdit(r === "superadmin" || r === "client_admin" || r === "branch_manager");
      if (r === "branch_manager") setOwnerFilter(profile?.scope_owner || "");
      const { data: cs } = await supabase.from("clients").select("id").order("created_at").limit(1);
      const cid = profile?.client_id || (cs as { id: string }[])?.[0]?.id || "";
      setClientId(cid);
      feeCidRef.current = r === "branch_manager" ? FEE_SOURCE_CLIENT_ID : cid;
      reload(cid);
    })();
  }, [supabase, reload]);

  async function patchItem(id: string, patch: Partial<Item>) {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
    const { error } = await supabase.from("price_calc_items").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) { flash("err", `Couldn't save: ${error.message}`); reload(clientId); return; }
    flash("ok", "✓ Saved");
  }

  // Returns an error message (the dialog stays open and shows it) or null on success.
  async function addItem(row: Omit<Item, "id">): Promise<string | null> {
    // An Owner is hard-locked to their own scope regardless of what the
    // modal shows, mirroring every other upload/add flow in this app.
    const owner = isOwnerLogin ? scopeOwner : row.owner;
    const { error } = await supabase.from("price_calc_items").insert({ client_id: clientId, ...row, owner });
    if (error) return error.message;
    setShowAdd(false);
    flash("ok", `✓ Added “${row.item_name}”`);
    reload(clientId);
    return null;
  }

  async function delItem(item: Item) {
    if (!confirm(`Delete “${item.item_name}”?`)) return;
    const { error } = await supabase.from("price_calc_items").delete().eq("id", item.id);
    if (error) { flash("err", `Couldn't delete: ${error.message}`); return; }
    flash("ok", "Deleted");
    reload(clientId);
  }

  async function uploadCsv(file: File, owner: string, store: string) {
    setUploading(true);
    setUploadMsg("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const fd = new FormData();
      fd.append("file", file);
      fd.append("owner", owner);
      fd.append("store_name", store);
      const res = await fetch("/api/pricecalc/import", {
        method: "POST",
        headers: { Authorization: `Bearer ${session?.access_token ?? ""}` },
        body: fd,
      });
      const j = await res.json();
      if (!res.ok) { setUploadMsg(`✗ ${j.error}`); return false; }
      setUploadMsg(`✓ Imported ${j.imported.toLocaleString("id-ID")} rows for ${store}` +
        (j.no_fee > 0 ? ` — ⚠ ${j.no_fee} row${j.no_fee === 1 ? "" : "s"} do not match a fee row (see "No fee matched"). Fix them in the table.` : ""));
      reload(clientId);
      return true;
    } catch {
      setUploadMsg("✗ Upload failed — check the connection and try again");
      return false;
    } finally {
      setUploading(false);
    }
  }

  // The Excel template with dropdowns built from the fee table (served by /api/pricecalc/template).
  function downloadTemplate() {
    const a = document.createElement("a");
    a.href = "/api/pricecalc/template"; a.download = "massive-calculator-template.xlsx"; a.click();
  }

  // Plain CSV (no dropdowns) for people who prefer it.
  function downloadCsvTemplate() {
    const example = ["Kipas angin meja 16 inch", "Peralatan Rumah Tangga", "", "", "Shopee", "Regular | Star | Star+", "85000", "129000", "1.2", "9000"];
    const csv = [TEMPLATE_HEADERS, example].map((r) => r.map((c) => `"${c}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = "massive-calculator-template.csv"; a.click();
    URL.revokeObjectURL(url);
  }

  const owners = useMemo(() => Array.from(new Set(links.map((l) => l.owner).filter(Boolean) as string[])).sort(), [links]);
  const storesForOwner = useMemo(() => {
    const base = ownerFilter ? links.filter((l) => l.owner === ownerFilter) : links;
    return Array.from(new Set(base.map((l) => l.store_name).filter(Boolean) as string[])).sort();
  }, [links, ownerFilter]);

  // Search / owner / store narrowing first; the Loss-making / No-fee chips then narrow that further.
  const scoped = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (ownerFilter && it.owner !== ownerFilter) return false;
      if (storeFilter && it.store_name !== storeFilter) return false;
      if (!q) return true;
      return [it.item_name, it.category, it.platform, it.jenis_toko].filter(Boolean).some((v) => (v as string).toLowerCase().includes(q));
    });
  }, [items, search, ownerFilter, storeFilter]);

  const stats = useMemo(() => {
    let loss = 0, noFee = 0, profitSum = 0, salesSum = 0;
    for (const it of scoped) {
      const fee = feeMap.get(feeKey(it)) || null;
      if (!fee) { noFee++; continue; }
      const { profit } = computeBiaya(it, fee);
      if (it.harga_jual_rp > 0) { profitSum += profit; salesSum += it.harga_jual_rp; if (profit < 0) loss++; }
    }
    return { count: scoped.length, loss, noFee, avgMargin: salesSum > 0 ? (profitSum / salesSum) * 100 : null };
  }, [scoped, feeMap]);

  const filtered = useMemo(() => {
    if (view === "all") return scoped;
    return scoped.filter((it) => {
      const fee = feeMap.get(feeKey(it)) || null;
      if (view === "nofee") return !fee;
      return !!fee && it.harga_jual_rp > 0 && computeBiaya(it, fee).profit < 0;
    });
  }, [scoped, view, feeMap]);

  return (
    <>
      <style>{`
        .mode-tab{padding:7px 16px;border-radius:9px;border:1px solid var(--card-border);background:var(--glass);
          color:var(--text-2);font-weight:700;font-size:13px;cursor:pointer;text-decoration:none;display:inline-block}
        .mode-tab.on{background:linear-gradient(135deg,var(--gold),var(--gold-soft));color:var(--navy-deep);border-color:transparent}
        .calc-chips{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
        .calc-chip{display:flex;align-items:baseline;gap:8px;padding:8px 14px;border-radius:12px;border:1px solid var(--line);
          background:rgba(10,22,40,.45);color:var(--text);font-size:12.5px;cursor:pointer;text-align:left;font-family:inherit}
        .calc-chip b{font-size:17px;font-weight:800}
        .calc-chip.on{border-color:var(--gold);background:rgba(201,162,39,.12)}
        .calc-chip.red b{color:#f87171}.calc-chip.amber b{color:#fbbf24}
        .calc-chip.static{cursor:default}
        .calc-chip:focus-visible,.calc-btn:focus-visible{outline:2px solid var(--gold);outline-offset:2px}
        .calc-tbl th,.calc-tbl td{white-space:nowrap}
        .calc-tbl td.stk,.calc-tbl th.stk{position:sticky;background:var(--navy-deep)}
        .calc-tbl th.stk{background:linear-gradient(90deg,var(--navy2),var(--navy3));z-index:30}
        .calc-tbl td.stk{z-index:2}
        .calc-tbl td.stk-l2{border-right:1px solid rgba(201,162,39,.3)}
        .calc-tbl td.stk-r{border-left:1px solid rgba(201,162,39,.3)}
        .calc-tbl tr:hover td.stk{background:#122a4f}
        .calc-tbl tr.loss td.no{box-shadow:inset 3px 0 0 #f87171}
        .calc-help summary{cursor:pointer;color:var(--gold);font-size:12px;font-weight:700;list-style:none}
        .calc-help summary::-webkit-details-marker{display:none}
        .badge-nofee{display:inline-block;padding:2px 8px;border-radius:999px;background:rgba(251,191,36,.12);border:1px solid rgba(251,191,36,.35);color:#fbbf24;font-size:11px;font-weight:700}
        .calc-cell:focus{outline:none;border-color:var(--gold)!important;box-shadow:0 0 0 2px rgba(201,162,39,.18)}
        @media (max-width:640px){.calc-actions{width:100%}.calc-actions>*{flex:1;text-align:center;justify-content:center}}
      `}</style>
      <div style={{ display: "flex", gap: 8, marginBottom: 18 }}>
        <span className="mode-tab on">Massive Calculator</span>
        <Link href="/calc/marketplace-fee" className="mode-tab">Marketplace Fee</Link>
      </div>

      <div className="panel">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0 }}>Massive Calculator</h3>
            <div className="hint">Work out the real profit of every product after marketplace fees, shipping subsidy and tax.</div>
            <details className="calc-help" style={{ marginTop: 6 }}>
              <summary>How is Profit calculated? ▾</summary>
              <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6, lineHeight: 1.6, maxWidth: 640 }}>
                <b style={{ color: "var(--text)" }}>Profit</b> = Harga Jual − Modal Produk − Total Biaya.<br />
                <b style={{ color: "var(--text)" }}>Total Biaya</b> = platform fee % + biaya proses pesanan + biaya layanan Mall % + gratis ongkir (capped) + pajak %.
                Pick the fee category (Category → Sub Category → Jenis Product → Platform → Jenis Toko) so the right fee row is matched.
                Products over {KHUSUS_WEIGHT_KG} kg or {KHUSUS_VOLUME_CM3.toLocaleString("id-ID")} cm³ use the “khusus” shipping tier.
              </div>
            </details>
          </div>
          {canEdit && (
            <div className="calc-actions" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <button className="btn-ghost" disabled={uploading} onClick={() => setShowBulk(true)}
                title="Choose the client (Owner + Store) first, then a CSV or Excel file.">
                {uploading ? "Importing…" : "⬆ Upload Bulk"}
              </button>
              <button className="btn-gold calc-btn" onClick={() => setShowAdd(true)}>+ Add Product</button>
            </div>
          )}
        </div>
        {uploadMsg && (
          <div style={{ marginTop: 10, fontSize: 13, color: uploadMsg.startsWith("✓") ? "var(--gold)" : "#f87171" }}>{uploadMsg}</div>
        )}

        <div className="calc-chips" role="group" aria-label="Quick filters">
          <button type="button" className={`calc-chip${view === "all" ? " on" : ""}`} onClick={() => setView("all")}>
            <b>{stats.count.toLocaleString("id-ID")}</b> products
          </button>
          <button type="button" className={`calc-chip red${view === "loss" ? " on" : ""}`} onClick={() => setView(view === "loss" ? "all" : "loss")}
            title="Products whose profit is below zero">
            <b>{stats.loss.toLocaleString("id-ID")}</b> loss-making
          </button>
          <button type="button" className={`calc-chip amber${view === "nofee" ? " on" : ""}`} onClick={() => setView(view === "nofee" ? "all" : "nofee")}
            title="Products whose fee category doesn't match any fee row, so fees are not counted">
            <b>{stats.noFee.toLocaleString("id-ID")}</b> need a fee category
          </button>
          <div className="calc-chip static">
            Average margin <b style={{ color: stats.avgMargin != null && stats.avgMargin < 0 ? "#f87171" : "var(--gold)" }}>
              {stats.avgMargin == null ? "—" : `${stats.avgMargin.toFixed(1)}%`}
            </b>
          </div>
        </div>

        <div className="filterbar" style={{ marginTop: 14, marginBottom: 4 }}>
          <div className="fld" style={{ minWidth: 260 }}>
            <label htmlFor="calc-search">Search</label>
            <input id="calc-search" type="search" placeholder="Product name, category, platform…"
              value={search} onChange={(e) => setSearch(e.target.value)} style={inputStyle} />
          </div>
          {/* An Owner login is already RLS-scoped to their own owner — this
              renders read-only instead of a dropdown so it can't imply they
              could pick someone else's data (same convention as
              Dashboard/Ads/Finance's own read-only Owner field). */}
          {isOwnerLogin ? (
            <div className="fld">
              <label>Owner</label>
              <div style={{ padding: "9px 12px", borderRadius: 10, border: "1px solid var(--line)", background: "rgba(255,255,255,.03)", color: "#cdd9f0", fontSize: 13.5, minHeight: 38, display: "flex", alignItems: "center" }}>
                {scopeOwner || "—"}
              </div>
            </div>
          ) : owners.length > 0 && (
            <div className="fld">
              <label htmlFor="calc-owner">Owner</label>
              <select id="calc-owner" value={ownerFilter} onChange={(e) => { setOwnerFilter(e.target.value); setStoreFilter(""); }}>
                <option value="">All Owners</option>
                {owners.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </div>
          )}
          <div className="fld">
            <label htmlFor="calc-store">Store</label>
            <select id="calc-store" value={storeFilter} onChange={(e) => setStoreFilter(e.target.value)}>
              <option value="">All Stores</option>
              {storesForOwner.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          {(search || storeFilter || (!isOwnerLogin && ownerFilter) || view !== "all") && (
            <button type="button" className="btn-ghost calc-btn" style={{ alignSelf: "flex-end" }}
              onClick={() => { setSearch(""); setStoreFilter(""); if (!isOwnerLogin) setOwnerFilter(""); setView("all"); }}>
              Clear filters
            </button>
          )}
        </div>

        {!loading && items.length === 0 ? (
          <EmptyState canEdit={canEdit} onAdd={() => setShowAdd(true)} onTemplate={downloadTemplate} />
        ) : (
          <>
            <div style={{ fontSize: 12, color: "var(--muted)", margin: "10px 2px 0" }}>
              Showing {filtered.length.toLocaleString("id-ID")} of {items.length.toLocaleString("id-ID")} products
              {canEdit && <> · edits save automatically when you leave a field</>}
            </div>
            <div className="tbl-wrap scroll-x" style={{ marginTop: 8, maxHeight: "min(640px, 66vh)", overflow: "auto" }}>
              <table className="tbl calc-tbl" style={{ fontSize: 12.5, width: "max-content", minWidth: "100%" }}>
                <thead>
                  <tr>
                    <th className="stk" style={{ ...stickyTh, left: 0, width: NO_W, minWidth: NO_W }}>No</th>
                    <th className="stk" style={{ ...stickyTh, left: NO_W, width: ITEM_W, minWidth: ITEM_W }}>Item Product</th>
                    <th style={stickyTh}>Owner</th>
                    <th style={stickyTh}>Store</th>
                    <th style={stickyTh}>Category</th>
                    <th style={stickyTh}>Sub Category</th>
                    <th style={stickyTh}>Jenis Product</th>
                    <th style={stickyTh}>Platform</th>
                    <th style={stickyTh}>Jenis Toko</th>
                    <th className="num" style={stickyTh}>Berat (Kg)</th>
                    <th className="num" style={stickyTh}>Volume (cm³)</th>
                    <th className="num" style={stickyTh}>Modal Produk</th>
                    <th className="num" style={stickyTh}>Harga Jual (Rp)</th>
                    <th className="num" style={stickyTh} title="Profit as a share of Harga Jual">Margin</th>
                    <th className="num" style={stickyTh}>Pajak</th>
                    <th className="num" style={stickyTh}>Total Biaya</th>
                    <th className="num stk" style={{ ...stickyTh, right: canEdit ? DEL_W : 0, minWidth: PROFIT_W }}>Profit</th>
                    <th style={stickyTh}>Matched fee</th>
                    {canEdit && <th className="stk" style={{ ...stickyTh, right: 0, width: DEL_W, minWidth: DEL_W }}></th>}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((item, i) => (
                    <ItemRow key={item.id} no={i + 1} item={item} fees={fees} feeMap={feeMap} links={links}
                      canEdit={canEdit} isOwnerLogin={isOwnerLogin} scopeOwner={scopeOwner}
                      onPatch={(patch) => patchItem(item.id, patch)} onDelete={() => delItem(item)} />
                  ))}
                  {!loading && filtered.length === 0 && (
                    <tr><td colSpan={19} style={{ textAlign: "center", color: "var(--muted)", padding: 24 }}>
                      No products match these filters.
                    </td></tr>
                  )}
                  {loading && (
                    <tr><td colSpan={19} style={{ textAlign: "center", color: "var(--muted)", padding: 24 }}>Loading…</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {showBulk && typeof document !== "undefined" && createPortal(
        <BulkUploadModal links={links} isOwnerLogin={isOwnerLogin} scopeOwner={scopeOwner} busy={uploading}
          onTemplate={downloadTemplate} onCsvTemplate={downloadCsvTemplate} onUpload={uploadCsv} onClose={() => setShowBulk(false)} />,
        document.body,
      )}

      {showAdd && typeof document !== "undefined" && createPortal(
        <AddProductModal fees={fees} feeMap={feeMap} links={links} isOwnerLogin={isOwnerLogin} scopeOwner={scopeOwner}
          onAdd={addItem} onClose={() => setShowAdd(false)} />,
        document.body,
      )}

      {toast && typeof document !== "undefined" && createPortal(
        <div role="status" aria-live="polite"
          style={{ position: "fixed", left: "50%", bottom: 28, transform: "translateX(-50%)", zIndex: 9500, maxWidth: "min(92vw, 520px)",
            padding: "10px 18px", borderRadius: 12, fontSize: 13.5, fontWeight: 600, boxShadow: "0 12px 40px rgba(0,0,0,.55)",
            background: toast.kind === "ok" ? "#14301f" : "#3a1515", color: toast.kind === "ok" ? "#86efac" : "#fca5a5",
            border: `1px solid ${toast.kind === "ok" ? "rgba(34,197,94,.45)" : "rgba(239,68,68,.5)"}` }}>
          {toast.text}
        </div>,
        document.body,
      )}
    </>
  );
}

function EmptyState({ canEdit, onAdd, onTemplate }: { canEdit: boolean; onAdd: () => void; onTemplate: () => void }) {
  return (
    <div style={{ textAlign: "center", padding: "44px 16px 30px", border: "1px dashed rgba(201,162,39,.3)", borderRadius: 14, marginTop: 16 }}>
      <div style={{ fontSize: 34, marginBottom: 6 }}>🧮</div>
      <div style={{ fontSize: 16, fontWeight: 700 }}>No products yet</div>
      <div style={{ fontSize: 13, color: "var(--muted)", margin: "6px auto 18px", maxWidth: 460, lineHeight: 1.6 }}>
        {canEdit
          ? "Add a product to see its real profit after marketplace fees, or upload many at once from a spreadsheet."
          : "Products added by your account manager will show up here."}
      </div>
      {canEdit && (
        <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
          <button className="btn-gold calc-btn" onClick={onAdd}>+ Add your first product</button>
          <button className="btn-ghost calc-btn" onClick={onTemplate}>⬇ Download bulk template (Excel)</button>
        </div>
      )}
    </div>
  );
}

// Cascading Category -> Sub Category -> Jenis Product -> Platform -> Jenis
// Toko dropdowns, options always filtered to combinations that actually
// exist in market_fees — "pick" a fee row, not type one that won't match.
function useFeeCascade(fees: Fee[], sel: { category: string; sub_category: string; jenis_product: string; platform: string; jenis_toko: string }) {
  return useMemo(() => {
    const by = (pred: (f: Fee) => boolean, key: keyof Fee) =>
      Array.from(new Set(fees.filter(pred).map((f) => (f[key] as string) || "").filter(Boolean))).sort();
    const categories = by(() => true, "category");
    const subCategories = by((f) => !sel.category || f.category === sel.category, "sub_category");
    const jenisProducts = by((f) => (!sel.category || f.category === sel.category) && (!sel.sub_category || f.sub_category === sel.sub_category), "jenis_product");
    const platforms = by((f) => (!sel.category || f.category === sel.category) && (!sel.sub_category || f.sub_category === sel.sub_category) && (!sel.jenis_product || f.jenis_product === sel.jenis_product), "platform");
    const jenisTokos = by((f) =>
      (!sel.category || f.category === sel.category) && (!sel.sub_category || f.sub_category === sel.sub_category) &&
      (!sel.jenis_product || f.jenis_product === sel.jenis_product) && (!sel.platform || f.platform === sel.platform), "jenis_toko");
    return { categories, subCategories, jenisProducts, platforms, jenisTokos };
  }, [fees, sel.category, sel.sub_category, sel.jenis_product, sel.platform, sel.jenis_toko]);
}

// Platform-first cascade for the Add Product form: Platform -> Jenis Toko -> Category -> Sub Category -> Jenis Product.
// Categories, sub categories and product types differ per platform, so each list only offers what the chosen
// platform (and shop type) really has in market_fees — Shopee never shows TikTok or Tokopedia categories.
function usePlatformFirstCascade(fees: Fee[], sel: { platform: string; jenis_toko: string; category: string; sub_category: string }) {
  return useMemo(() => {
    const uniq = (rows: Fee[], key: keyof Fee) => Array.from(new Set(rows.map((f) => (f[key] as string) || "").filter(Boolean))).sort();
    const onPlatform = fees.filter((f) => f.platform === sel.platform);
    const onToko = onPlatform.filter((f) => !sel.jenis_toko || f.jenis_toko === sel.jenis_toko);
    const onCategory = onToko.filter((f) => !sel.category || f.category === sel.category);
    const onSub = onCategory.filter((f) => !sel.sub_category || f.sub_category === sel.sub_category);
    return {
      platforms: uniq(fees, "platform"),
      jenisTokos: uniq(onPlatform, "jenis_toko"),
      categories: uniq(onToko, "category"),
      subCategories: uniq(onCategory, "sub_category"),
      jenisProducts: uniq(onSub, "jenis_product"),
    };
  }, [fees, sel.platform, sel.jenis_toko, sel.category, sel.sub_category]);
}

// Owner -> Store cascade sourced from store_links, same Core List every
// other upload/add flow in this app uses.
function useStoreCascade(links: StoreLink[], owner: string) {
  return useMemo(() => {
    const owners = Array.from(new Set(links.map((l) => l.owner).filter(Boolean) as string[])).sort();
    const stores = Array.from(new Set(links.filter((l) => !owner || l.owner === owner).map((l) => l.store_name).filter(Boolean) as string[])).sort();
    return { owners, stores };
  }, [links, owner]);
}

function ItemRow({ no, item, fees, feeMap, links, canEdit, isOwnerLogin, scopeOwner, onPatch, onDelete }: {
  no: number; item: Item; fees: Fee[]; feeMap: Map<string, Fee>; links: StoreLink[];
  canEdit: boolean; isOwnerLogin: boolean; scopeOwner: string;
  onPatch: (patch: Partial<Item>) => void; onDelete: () => void;
}) {
  const [name, setName] = useState(item.item_name);
  const [modal, setModal] = useState(formatRp(item.modal_produk_rp));
  const [harga, setHarga] = useState(formatRp(item.harga_jual_rp));
  const [berat, setBerat] = useState(String(item.weight_kg || 0));
  const [volume, setVolume] = useState(String(item.volume_cm3 || 0));

  const sel = {
    category: item.category || "", sub_category: item.sub_category || "", jenis_product: item.jenis_product || "",
    platform: item.platform || "", jenis_toko: item.jenis_toko || "",
  };
  const cascade = useFeeCascade(fees, sel);
  const storeCascade = useStoreCascade(links, item.owner || "");

  // Live preview from local (not-yet-saved) input state — this is what
  // makes Total Biaya/Profit "update live" as you type, independent of
  // whether the blur-triggered save to the DB has landed yet.
  const liveItem: Item = { ...item, modal_produk_rp: parseRp(modal), harga_jual_rp: parseRp(harga), weight_kg: Number(berat) || 0, volume_cm3: Number(volume) || 0 };
  const fee = feeMap.get(feeKey(item)) || null;
  const { totalBiaya, pajak, profit } = computeBiaya(liveItem, fee);
  const marginPct = liveItem.harga_jual_rp > 0 ? (profit / liveItem.harga_jual_rp) * 100 : 0;
  const isLoss = !!fee && liveItem.harga_jual_rp > 0 && profit < 0;

  // Changing a fee level clears the levels below it (they belonged to the old choice and would
  // silently leave the row on "No fee matched"); the dropdowns below then only offer valid options.
  function selectField(field: "category" | "sub_category" | "jenis_product" | "platform" | "jenis_toko") {
    return (v: string) => {
      const patch: Partial<Item> = { [field]: v || null };
      if (field === "category") { patch.sub_category = null; patch.jenis_product = null; }
      if (field === "sub_category") patch.jenis_product = null;
      if (field === "platform") patch.jenis_toko = null;
      onPatch(patch);
    };
  }
  // An Owner can only ever move a row between their OWN stores — the
  // dropdown is limited to storeCascade.stores (already owner-filtered),
  // and owner itself is never editable inline for an Owner login (an
  // Owner can't reassign a product to another owner, that's exactly the
  // isolation this filter exists for).
  const canEditOwnerStore = canEdit;

  return (
    <tr className={isLoss ? "loss" : undefined}>
      <td className="num stk no" style={{ left: 0, width: NO_W, minWidth: NO_W, color: "var(--muted)" }}>{no}</td>
      <td className="stk stk-l2" style={{ left: NO_W, width: ITEM_W, minWidth: ITEM_W }}>
        {canEdit ? (
          <input type="text" className="calc-cell" value={name} onChange={(e) => setName(e.target.value)} aria-label="Item product"
            onBlur={() => name.trim() && name !== item.item_name ? onPatch({ item_name: name.trim() }) : setName(item.item_name)}
            style={{ ...textCellStyle, width: ITEM_W - 24 }} />
        ) : item.item_name}
      </td>
      <td>
        {isOwnerLogin ? (item.owner || scopeOwner) : canEditOwnerStore ? (
          <select className="calc-cell" value={item.owner || ""} aria-label="Owner" onChange={(e) => onPatch({ owner: e.target.value || null, store_name: null })} style={{ ...textCellStyle, width: 110 }}>
            <option value="">—</option>
            {storeCascade.owners.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : (item.owner || "—")}
      </td>
      <td>
        {canEditOwnerStore ? (
          <select className="calc-cell" value={item.store_name || ""} aria-label="Store" onChange={(e) => onPatch({ store_name: e.target.value || null })} style={{ ...textCellStyle, width: 110 }}>
            <option value="">—</option>
            {storeCascade.stores.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        ) : (item.store_name || "—")}
      </td>
      {(["category", "sub_category", "jenis_product", "platform", "jenis_toko"] as const).map((field) => (
        <td key={field}>
          {canEdit ? (
            <select className="calc-cell" value={sel[field]} aria-label={field.replace("_", " ")} onChange={(e) => selectField(field)(e.target.value)} style={{ ...textCellStyle, width: 130 }}>
              <option value="">—</option>
              {cascade[field === "category" ? "categories" : field === "sub_category" ? "subCategories" : field === "jenis_product" ? "jenisProducts" : field === "platform" ? "platforms" : "jenisTokos"].map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          ) : (sel[field] || "—")}
        </td>
      ))}
      <td className="num">
        {canEdit ? (
          <input type="text" className="calc-cell" inputMode="decimal" value={berat} aria-label="Berat (Kg)" onChange={(e) => setBerat(e.target.value.replace(/[^0-9.]/g, ""))}
            onBlur={() => Number(berat) !== item.weight_kg && onPatch({ weight_kg: Number(berat) || 0 })}
            style={{ ...numCellStyle, width: 56 }} />
        ) : item.weight_kg}
      </td>
      <td className="num">
        {canEdit ? (
          <input type="text" className="calc-cell" inputMode="decimal" value={volume} aria-label="Volume (cm³)" onChange={(e) => setVolume(e.target.value.replace(/[^0-9.]/g, ""))}
            onBlur={() => Number(volume) !== item.volume_cm3 && onPatch({ volume_cm3: Number(volume) || 0 })}
            style={{ ...numCellStyle, width: 70 }} />
        ) : item.volume_cm3}
      </td>
      <td className="num">
        {canEdit ? (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span style={{ color: "var(--muted)" }}>Rp</span>
            <input type="text" className="calc-cell" inputMode="numeric" value={modal} aria-label="Modal Produk"
              onChange={(e) => setModal(formatRp(parseRp(e.target.value)))}
              onBlur={() => parseRp(modal) !== item.modal_produk_rp && onPatch({ modal_produk_rp: parseRp(modal) })}
              style={{ ...numCellStyle, width: 84 }} />
          </span>
        ) : "Rp " + formatRp(item.modal_produk_rp)}
      </td>
      <td className="num">
        {canEdit ? (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span style={{ color: "var(--muted)" }}>Rp</span>
            <input type="text" className="calc-cell" inputMode="numeric" value={harga} aria-label="Harga Jual"
              onChange={(e) => setHarga(formatRp(parseRp(e.target.value)))}
              onBlur={() => parseRp(harga) !== item.harga_jual_rp && onPatch({ harga_jual_rp: parseRp(harga) })}
              style={{ ...numCellStyle, width: 90 }} />
          </span>
        ) : "Rp " + formatRp(item.harga_jual_rp)}
      </td>
      <td className="num" style={{ color: fee ? (marginPct < 0 ? "#f87171" : "var(--muted)") : "var(--muted)" }}>{fee ? `${marginPct.toFixed(1)}%` : "—"}</td>
      <td className="num">{fee ? `Rp ${formatRp(pajak)}` : "—"}</td>
      <td className="num">{fee ? `Rp ${formatRp(totalBiaya)}` : "—"}</td>
      <td className="num stk stk-r" style={{ right: canEdit ? DEL_W : 0, minWidth: PROFIT_W, fontWeight: 700, fontSize: 13.5, color: !fee ? "var(--muted)" : profit >= 0 ? "var(--gold)" : "#f87171" }}
        title={fee ? undefined : "Fees are not counted until a fee category is matched"}>
        {signedRp(profit)}
      </td>
      <td style={{ fontSize: 11.5 }}>
        {fee ? <span style={{ color: "var(--muted)" }}>{fee.category}</span> : <span className="badge-nofee" title="Pick Category → Platform → Jenis Toko to match a fee row">Pick a fee category</span>}
      </td>
      {canEdit && <td className="stk" style={{ right: 0, width: DEL_W, minWidth: DEL_W, textAlign: "center" }}>
        <button onClick={onDelete} style={delBtnStyle} aria-label={`Delete ${item.item_name}`} title="Delete this product">🗑</button>
      </td>}
    </tr>
  );
}

function AddProductModal({ fees, feeMap, links, isOwnerLogin, scopeOwner, onAdd, onClose }: {
  fees: Fee[]; feeMap: Map<string, Fee>; links: StoreLink[]; isOwnerLogin: boolean; scopeOwner: string;
  onAdd: (row: Omit<Item, "id">) => Promise<string | null>;
  onClose: () => void;
}) {
  const [f, setF] = useState({
    item_name: "", owner: isOwnerLogin ? scopeOwner : "", store_name: "",
    category: "", sub_category: "", jenis_product: "", platform: "Shopee",
    // Shop type starts on the platform's first one (Shopee: Regular | Star | Star+), so the product name can already be matched.
    jenis_toko: fees.filter((x) => x.platform === "Shopee").map((x) => x.jenis_toko || "").filter(Boolean).sort()[0] || "",
    modal_produk_rp: 0, harga_jual_rp: 0, weight_kg: 0, volume_cm3: 0,
  });
  // Once the user picks Category / Sub Category / Jenis Product by hand, typing the name stops overwriting them.
  const [feeTouched, setFeeTouched] = useState(false);
  const [autoNote, setAutoNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const cascade = usePlatformFirstCascade(fees, f);
  const storeCascade = useStoreCascade(links, isOwnerLogin ? scopeOwner : f.owner);

  // The product name -> the fee row (Jenis Product), and with it the Category and Sub Category.
  const suggestions = useMemo(() => suggestTypes(fees, f.item_name, f.platform, f.jenis_toko), [fees, f.item_name, f.platform, f.jenis_toko]);
  function applySuggestion(s: { item: string; category: string; sub_category: string; jenis_product: string }) {
    setF((x) => ({ ...x, category: s.category, sub_category: s.sub_category, jenis_product: s.jenis_product }));
    setAutoNote(s.item);
  }
  function onName(name: string) {
    const next = { ...f, item_name: name };
    const top = !feeTouched ? suggestTypes(fees, name, f.platform, f.jenis_toko, 1)[0] : undefined;
    if (top?.strong) { next.category = top.category; next.sub_category = top.sub_category; next.jenis_product = top.jenis_product; setAutoNote(top.item); }
    else if (!feeTouched) { next.category = ""; next.sub_category = ""; next.jenis_product = ""; setAutoNote(""); }
    setF(next);
  }

  // Escape closes, the page behind stops scrolling, the name field is focused.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    nameRef.current?.focus();
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose, busy]);

  // Live result while filling the form — the same maths as the table.
  const draft: Item = { id: "", ...f, owner: f.owner || null, store_name: f.store_name || null, category: f.category || null, sub_category: f.sub_category || null,
    jenis_product: f.jenis_product || null, platform: f.platform || null, jenis_toko: f.jenis_toko || null };
  const fee = feeMap.get(feeKey(draft)) || null;
  const res = computeBiaya(draft, fee);
  const margin = f.harga_jual_rp > 0 ? (res.profit / f.harga_jual_rp) * 100 : 0;
  const canAdd = f.item_name.trim().length > 0 && !busy;

  async function submit() {
    if (!canAdd) return;
    setBusy(true); setErr("");
    const msg = await onAdd({ ...draft, item_name: f.item_name.trim(), owner: isOwnerLogin ? scopeOwner : f.owner || null, store_name: f.store_name || null });
    setBusy(false);
    if (msg) setErr(msg);
  }

  return (
    <div style={overlay} onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="add-product-title" style={dialog}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px 12px" }}>
          <h3 id="add-product-title" style={{ margin: 0 }}>Add Product</h3>
          <button onClick={onClose} aria-label="Close" disabled={busy}
            style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 22, lineHeight: 1, cursor: "pointer", padding: 4 }}>×</button>
        </div>

        <div style={{ padding: "0 22px 8px", overflowY: "auto", flex: 1 }}>
          <Section title="Product">
            <ModalField id="ap-name" label="Item Product *" full>
              <input id="ap-name" ref={nameRef} style={inputStyle} value={f.item_name} placeholder="e.g. Kipas angin meja 16 inch"
                onChange={(e) => onName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} />
              {autoNote && !feeTouched && f.category && (
                <div style={{ marginTop: 6, fontSize: 12, color: "var(--gold)" }}>
                  ✓ Found “{autoNote}” → {f.category} › {f.sub_category}. Change it below if it is wrong.
                </div>
              )}
              {suggestions.length > 0 && (!f.category || feeTouched || suggestions.length > 1) && (
                <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 12 }}>
                  <span style={{ color: "var(--muted)" }}>Product type:</span>
                  {suggestions.map((s) => {
                    const on = f.jenis_product === s.jenis_product && f.category === s.category && f.sub_category === s.sub_category;
                    return (
                      <button key={s.category + s.sub_category + s.jenis_product} type="button" onClick={() => { applySuggestion(s); setFeeTouched(false); }}
                        title={`${s.category} › ${s.sub_category}`}
                        style={{ padding: "3px 10px", borderRadius: 999, cursor: "pointer", fontSize: 12, border: `1px solid ${on ? "var(--gold)" : "rgba(201,162,39,.3)"}`, background: on ? "rgba(201,162,39,.18)" : "transparent", color: on ? "var(--gold)" : "#cdd9f0" }}>
                        {s.item} <span style={{ color: "var(--muted)" }}>· {s.category}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </ModalField>
            {isOwnerLogin ? (
              <ModalField id="ap-owner" label="Owner"><div style={{ ...inputStyle, display: "flex", alignItems: "center" }}>{scopeOwner || "—"}</div></ModalField>
            ) : (
              <ModalField id="ap-owner" label="Owner">
                <select id="ap-owner" style={inputStyle} value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value, store_name: "" })}>
                  <option value="">—</option>{storeCascade.owners.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </ModalField>
            )}
            <ModalField id="ap-store" label="Store">
              <select id="ap-store" style={inputStyle} value={f.store_name} onChange={(e) => setF({ ...f, store_name: e.target.value })}>
                <option value="">—</option>{storeCascade.stores.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </ModalField>
          </Section>

          <Section title="Platform & fee category" hint="Pick the platform first — categories and fees are different on each platform, so the lists below only show that platform's choices.">
            <ModalField id="ap-plat" label="Platform">
              <select id="ap-plat" style={inputStyle} value={f.platform}
                onChange={(e) => { setFeeTouched(false); setAutoNote(""); setF({ ...f, platform: e.target.value, jenis_toko: "", category: "", sub_category: "", jenis_product: "" }); }}>
                <option value="">Pick a platform…</option>{cascade.platforms.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </ModalField>
            <ModalField id="ap-jt" label="Jenis Toko">
              <select id="ap-jt" style={inputStyle} value={f.jenis_toko} disabled={!f.platform}
                onChange={(e) => {
                  const toko = e.target.value;
                  const top = !feeTouched ? suggestTypes(fees, f.item_name, f.platform, toko, 1)[0] : undefined;
                  setAutoNote(top?.strong ? top.item : "");
                  setF({ ...f, jenis_toko: toko, category: top?.strong ? top.category : "", sub_category: top?.strong ? top.sub_category : "", jenis_product: top?.strong ? top.jenis_product : "" });
                }}>
                <option value="">{f.platform ? "—" : "Pick a platform first"}</option>{cascade.jenisTokos.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </ModalField>
            <ModalField id="ap-cat" label="Category">
              <select id="ap-cat" style={inputStyle} value={f.category} disabled={!f.platform}
                onChange={(e) => { setFeeTouched(true); setF({ ...f, category: e.target.value, sub_category: "", jenis_product: "" }); }}>
                <option value="">{f.platform ? "—" : "Pick a platform first"}</option>{cascade.categories.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </ModalField>
            <ModalField id="ap-sub" label="Sub Category">
              <select id="ap-sub" style={inputStyle} value={f.sub_category} disabled={!f.category}
                onChange={(e) => { setFeeTouched(true); setF({ ...f, sub_category: e.target.value, jenis_product: "" }); }}>
                <option value="">{f.category ? "—" : "Pick a category first"}</option>{cascade.subCategories.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </ModalField>
            <ModalField id="ap-jp" label="Jenis Product">
              <select id="ap-jp" style={inputStyle} value={f.jenis_product} disabled={!f.category}
                onChange={(e) => { setFeeTouched(true); setF({ ...f, jenis_product: e.target.value }); }}>
                <option value="">{f.category ? "—" : "Pick a category first"}</option>{cascade.jenisProducts.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </ModalField>
          </Section>

          <Section title="Price & size">
            <ModalField id="ap-modal" label="Modal Produk (Rp)">
              <input id="ap-modal" type="text" inputMode="numeric" style={inputStyle} value={formatRp(f.modal_produk_rp)} onChange={(e) => setF({ ...f, modal_produk_rp: parseRp(e.target.value) })} />
            </ModalField>
            <ModalField id="ap-harga" label="Harga Jual (Rp)">
              <input id="ap-harga" type="text" inputMode="numeric" style={inputStyle} value={formatRp(f.harga_jual_rp)} onChange={(e) => setF({ ...f, harga_jual_rp: parseRp(e.target.value) })} />
            </ModalField>
            <ModalField id="ap-kg" label="Berat (Kg)">
              <input id="ap-kg" type="text" inputMode="decimal" style={inputStyle} value={f.weight_kg} onChange={(e) => setF({ ...f, weight_kg: Number(e.target.value.replace(/[^0-9.]/g, "")) || 0 })} />
            </ModalField>
            <ModalField id="ap-vol" label="Volume (cm³)">
              <input id="ap-vol" type="text" inputMode="decimal" style={inputStyle} value={f.volume_cm3} onChange={(e) => setF({ ...f, volume_cm3: Number(e.target.value.replace(/[^0-9.]/g, "")) || 0 })} />
            </ModalField>
          </Section>

          {/* Live result */}
          <div style={{ margin: "6px 0 12px", padding: "12px 14px", borderRadius: 12, border: "1px solid rgba(201,162,39,.3)", background: "rgba(201,162,39,.06)" }}>
            {fee ? (
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "baseline" }}>
                <Result label="Total Biaya" value={`Rp ${formatRp(res.totalBiaya)}`} />
                <Result label="Pajak" value={`Rp ${formatRp(res.pajak)}`} />
                <Result label="Profit" value={signedRp(res.profit)} tone={res.profit < 0 ? "bad" : "good"} big />
                <Result label="Margin" value={f.harga_jual_rp > 0 ? `${margin.toFixed(1)}%` : "—"} tone={f.harga_jual_rp > 0 && margin < 0 ? "bad" : undefined} />
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: "#fbbf24" }}>
                No fee row matches this selection yet, so fees are not counted. Choose Platform → Jenis Toko → Category to see Total Biaya and Profit live.
              </div>
            )}
          </div>
        </div>

        <div style={{ padding: "12px 22px 18px", borderTop: "1px solid var(--line)", display: "flex", gap: 10, alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap" }}>
          {err && <span style={{ marginRight: "auto", fontSize: 12.5, color: "#f87171" }}>✗ {err}</span>}
          {!err && !f.item_name.trim() && <span style={{ marginRight: "auto", fontSize: 12, color: "var(--muted)" }}>Enter the product name to continue.</span>}
          <button className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn-gold" disabled={!canAdd} onClick={submit}>{busy ? "Adding…" : "Add Product"}</button>
        </div>
      </div>
    </div>
  );
}

// "Upload Bulk": the client (Owner + Store) is chosen here once and applies to every row of the file,
// so the sheet itself has no Owner / Store columns.
function BulkUploadModal({ links, isOwnerLogin, scopeOwner, busy, onTemplate, onCsvTemplate, onUpload, onClose }: {
  links: StoreLink[]; isOwnerLogin: boolean; scopeOwner: string; busy: boolean;
  onTemplate: () => void; onCsvTemplate: () => void; onUpload: (file: File, owner: string, store: string) => Promise<boolean | void>; onClose: () => void;
}) {
  const [owner, setOwner] = useState(isOwnerLogin ? scopeOwner : "");
  const [store, setStore] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const cascade = useStoreCascade(links, owner);
  const ownerOk = isOwnerLogin ? !!scopeOwner : !!owner;
  const can = ownerOk && !!store && !!file && !busy;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  async function go() {
    if (!can || !file) return;
    const ok = await onUpload(file, isOwnerLogin ? scopeOwner : owner, store);
    if (ok) onClose();
  }

  return (
    <div style={overlay} onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="bulk-title" style={{ ...dialog, width: "min(96vw,560px)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px 8px" }}>
          <h3 id="bulk-title" style={{ margin: 0 }}>Upload Bulk</h3>
          <button onClick={onClose} aria-label="Close" disabled={busy}
            style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 22, lineHeight: 1, cursor: "pointer", padding: 4 }}>×</button>
        </div>
        <div style={{ padding: "0 22px 18px", overflowY: "auto" }}>
          <Section title="1. Which client?" hint="Every product in the file is added to this store.">
            {isOwnerLogin ? (
              <ModalField id="bk-owner" label="Owner"><div style={{ ...inputStyle, display: "flex", alignItems: "center" }}>{scopeOwner || "—"}</div></ModalField>
            ) : (
              <ModalField id="bk-owner" label="Owner">
                <select id="bk-owner" style={inputStyle} value={owner} onChange={(e) => { setOwner(e.target.value); setStore(""); }}>
                  <option value="">Pick an owner…</option>{cascade.owners.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </ModalField>
            )}
            <ModalField id="bk-store" label="Store">
              <select id="bk-store" style={inputStyle} value={store} disabled={!ownerOk} onChange={(e) => setStore(e.target.value)}>
                <option value="">{ownerOk ? "Pick a store…" : "Pick an owner first"}</option>{cascade.stores.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </ModalField>
          </Section>
          <Section title="2. The file" hint="CSV or Excel. Columns are matched by header name; there is no Owner or Store column.">
            <ModalField id="bk-file" label="File" full>
              <input id="bk-file" type="file" accept=".csv,.xlsx,.xls" style={inputStyle} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </ModalField>
          </Section>
          <button type="button" onClick={onTemplate}
            style={{ background: "none", border: "none", padding: 0, color: "var(--gold)", textDecoration: "underline", cursor: "pointer", fontSize: 12.5 }}>
            ⬇ Download the Excel template (with dropdowns)
          </button>
          <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>
            Category, Sub Category and Jenis Product are dropdowns taken from the fee table, so the system can always read them.
            Works in Excel; in Google Sheets use File → Import.{" "}
            <button type="button" onClick={onCsvTemplate}
              style={{ background: "none", border: "none", padding: 0, color: "var(--muted)", textDecoration: "underline", cursor: "pointer", fontSize: 11.5 }}>Plain CSV instead</button>
          </div>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, padding: "12px 22px", borderTop: "1px solid var(--line)" }}>
          <button className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn-gold" disabled={!can} onClick={go}>{busy ? "Importing…" : "Upload"}</button>
        </div>
      </div>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset style={{ border: "none", padding: 0, margin: "0 0 14px" }}>
      <legend style={{ fontSize: 12, fontWeight: 800, color: "var(--gold)", textTransform: "uppercase", letterSpacing: ".6px", padding: 0, marginBottom: hint ? 2 : 8 }}>{title}</legend>
      {hint && <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 8 }}>{hint}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>{children}</div>
    </fieldset>
  );
}

function Result({ label, value, tone, big }: { label: string; value: string; tone?: "good" | "bad"; big?: boolean }) {
  return (
    <div>
      <div style={{ fontSize: 10, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".5px" }}>{label}</div>
      <div style={{ fontSize: big ? 20 : 15, fontWeight: 800, color: tone === "bad" ? "#f87171" : tone === "good" ? "var(--gold)" : "var(--text)" }}>{value}</div>
    </div>
  );
}

function ModalField({ id, label, full, children }: { id: string; label: string; full?: boolean; children: React.ReactNode }) {
  return (
    <div className="fld" style={{ gridColumn: full ? "1 / -1" : undefined }}>
      <label htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

const NO_W = 44;
const ITEM_W = 220;
const DEL_W = 52;
const PROFIT_W = 120;
const stickyTh: React.CSSProperties = { position: "sticky", top: 0, zIndex: 1 };
const textCellStyle: React.CSSProperties = { background: "rgba(10,22,40,.5)", border: "1px solid rgba(201,162,39,.25)", borderRadius: 6, padding: "4px 6px", color: "var(--text)", fontSize: 12.5 };
const numCellStyle: React.CSSProperties = { textAlign: "right", background: "rgba(10,22,40,.5)", border: "1px solid rgba(201,162,39,.25)", borderRadius: 6, padding: "4px 6px", color: "var(--text)", fontSize: 12.5 };
const inputStyle: React.CSSProperties = { background: "rgba(10,22,40,.5)", border: "1px solid rgba(201,162,39,.2)", borderRadius: 8, padding: "9px 11px", color: "#e8edf8", fontSize: 13.5, width: "100%", boxSizing: "border-box" };
const delBtnStyle: React.CSSProperties = { background: "rgba(255,80,80,.1)", border: "1px solid rgba(255,90,90,.3)", color: "#ff9a9a", borderRadius: 7, padding: "3px 8px", cursor: "pointer", fontSize: 13 };
// Rendered in a portal on document.body: .panel has overflow + backdrop-filter, which would clip / re-anchor a fixed dialog.
const overlay: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(2,6,16,.82)", backdropFilter: "blur(4px)", zIndex: 9000, display: "flex", alignItems: "center", justifyContent: "center", padding: "20px 14px" };
const dialog: React.CSSProperties = { width: "min(96vw,780px)", maxHeight: "calc(100vh - 40px)", display: "flex", flexDirection: "column", background: "var(--card,#0d1a36)", border: "1px solid var(--card-border,rgba(201,162,39,.2))", borderRadius: 18, boxShadow: "0 30px 80px rgba(0,0,0,.7)" };
