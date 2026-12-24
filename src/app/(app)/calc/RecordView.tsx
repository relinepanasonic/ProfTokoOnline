"use client";

import Link from "next/link";
import { createPortal } from "react-dom";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { FEE_SOURCE_CLIENT_ID } from "@/lib/feeSource";
import { suggestTypes } from "@/lib/feeSuggest";
import { OPTIONS, KHUSUS_WEIGHT_KG, KHUSUS_VOLUME_CM3, computeBiaya, feeKey, formatDate, formatRp, parseRp, signedRp,
  type Fee, type Rates, type Result as Calc, type Settings } from "@/lib/priceCalc";
import { templateProblem } from "@/lib/calcTemplate";
import SortableHeader from "@/components/SortableHeader";
import { useTableSort } from "@/hooks/useTableSort";
import { FeeForm, type ProgramRow } from "./FeeForm";
import { HistoryModal } from "./HistoryModal";
import { Modal } from "./Modal";
import ui from "./calc.module.css";

type Item = {
  id: string; item_name: string;
  owner: string | null; store_name: string | null;
  category: string | null; sub_category: string | null; jenis_product: string | null;
  platform: string | null; jenis_toko: string | null;
  modal_produk_rp: number; harga_jual_rp: number;
  weight_kg: number; volume_cm3: number;
};
type Rec = {
  id: string; owner: string | null; store_name: string | null; record_date: string;
  platform: string | null; jenis_toko: string | null; settings: Settings | null; rates: Rates | null;
  counted_at: string | null; counted_by_name: string | null; created_by_name: string | null;
};
/** The count of one product, or null while it cannot be counted (fees not chosen, or no matching fee row). */
type CountOf = (item: Item) => Calc | null;
type StoreLink = { owner: string | null; brand: string | null; store_name: string | null };
type Toast = { kind: "ok" | "err"; text: string } | null;
type View = "all" | "loss" | "nofee";

async function fetchAll<T>(supabase: ReturnType<typeof createClient>, table: string, clientId: string, select = "*", column = "client_id"): Promise<T[]> {
  const PAGE = 1000;
  let from = 0;
  let all: T[] = [];
  for (;;) {
    const { data, error } = await supabase.from(table).select(select).eq(column, clientId).order("id").range(from, from + PAGE - 1);
    if (error || !data || !data.length) break;
    all = all.concat(data as T[]);
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return all;
}

export function RecordView({ recordId, fromId }: { recordId: string; fromId: string }) {
  const [supabase] = useState(() => createClient());
  const [clientId, setClientId] = useState("");
  // Which tenant's market_fees to read — Owners read the master fee table
  // (see lib/feeSource.ts), staff read their own tenant. A ref, not state,
  // so every reload(clientId) call site keeps using the right source.
  const feeCidRef = useRef("");
  const [role, setRole] = useState("");
  const [scopeOwner, setScopeOwner] = useState("");
  const [record, setRecord] = useState<Rec | null>(null);
  const [programs, setPrograms] = useState<ProgramRow[]>([]);
  const [sourceFees, setSourceFees] = useState<{ platform: string | null; jenis_toko: string | null; settings: Settings | null } | null>(null);
  const [showFees, setShowFees] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [feesChangedAt, setFeesChangedAt] = useState(""); // newest marketplace fee change after the count
  const [canEdit, setCanEdit] = useState(false);
  const [fees, setFees] = useState<Fee[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [links, setLinks] = useState<StoreLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<View>("all");
  const [showAdd, setShowAdd] = useState(false);
  const [showBulk, setShowBulk] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState("");
  const [toast, setToast] = useState<Toast>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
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
    const [feeRows, itemRows, linkRows, rec, progs] = await Promise.all([
      // "*" (not a column list) so the page keeps working before migration
      // 0128 adds pajak_pct — a missing column just reads as undefined (0).
      fetchAll<Fee>(supabase, "market_fees", feeCidRef.current || cid),
      fetchAll<Item>(supabase, "price_calc_items", recordId, "*", "record_id"),
      supabase.from("store_links").select("owner,brand,store_name").eq("client_id", cid).order("owner").then((r) => (r.data as StoreLink[]) || []),
      supabase.from("price_records").select("*").eq("id", recordId).maybeSingle().then((r) => (r.data as Rec) || null),
      supabase.from("market_programs").select("platform,key,label,pct,cap_rp,flat_rp").then((r) => (r.data as ProgramRow[]) || []),
    ]);
    setFees(feeRows);
    setItems(itemRows);
    setLinks(linkRows);
    setRecord(rec);
    setPrograms(progs);
    const { data: outdated } = await supabase.rpc("price_records_outdated");
    setFeesChangedAt((outdated as { record_id: string; changed_at: string }[] | null)?.find((x) => x.record_id === recordId)?.changed_at ?? "");
    setLoading(false);
  }, [supabase, recordId]);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data: profile } = await supabase.from("profiles").select("role,client_id,scope_owner").eq("id", user.id).single();
      const r = profile?.role || "";
      setRole(r);
      setScopeOwner(profile?.scope_owner || "");
      setCanEdit(r === "superadmin" || r === "client_admin" || r === "branch_manager");
      const { data: cs } = await supabase.from("clients").select("id").order("created_at").limit(1);
      const cid = profile?.client_id || (cs as { id: string }[])?.[0]?.id || "";
      setClientId(cid);
      feeCidRef.current = r === "branch_manager" ? FEE_SOURCE_CLIENT_ID : cid;
      reload(cid);
      if (fromId) {
        const { data } = await supabase.from("price_records").select("platform,jenis_toko,settings").eq("id", fromId).maybeSingle();
        setSourceFees(data);
      }
    })();
  }, [supabase, reload, fromId]);

  const counted = !!record?.counted_at;
  const countOf: CountOf = useCallback((item: Item) => {
    if (!record?.counted_at || !record.settings) return null;
    const key = feeKey({ ...item, platform: record.platform, jenis_toko: record.jenis_toko });
    // The rates saved with the count; a category added afterwards reads today's table.
    const fee = record.rates?.fees[key] ?? feeMap.get(key);
    return fee ? computeBiaya(item, fee, record.settings, record.rates?.programs ?? {}) : null;
  }, [record, feeMap]);
  const hasFee = useCallback((item: Item) => {
    const key = feeKey({ ...item, platform: record?.platform ?? item.platform, jenis_toko: record?.jenis_toko ?? item.jenis_toko });
    return !!(record?.rates?.fees[key] ?? feeMap.get(key));
  }, [record, feeMap]);

  async function saveFees(platform: string, jenisToko: string, settings: Settings): Promise<string | null> {
    const { error } = await supabase.rpc("save_price_count", { p_record: recordId, p_platform: platform, p_jenis_toko: jenisToko, p_settings: settings });
    if (error) return error.message;
    setShowFees(false);
    flash("ok", "✓ Counted");
    reload(clientId);
    return null;
  }

  // A copy that has products but no count yet asks for the fees right away.
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current && !loading && record && !record.counted_at && items.length > 0 && canEdit && (!fromId || sourceFees)) {
      asked.current = true;
      setShowFees(true);
    }
  }, [loading, record, items.length, canEdit, fromId, sourceFees]);

  async function patchItem(id: string, patch: Partial<Item>) {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
    const { error } = await supabase.from("price_calc_items").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) { flash("err", `Couldn't save: ${error.message}`); reload(clientId); return; }
    flash("ok", "✓ Saved");
  }

  // Returns an error message (the dialog stays open and shows it) or null on success.
  async function addItem(row: Omit<Item, "id">): Promise<string | null> {
    // Owner and Store come from the record (the database fills them in).
    const { error } = await supabase.from("price_calc_items").insert({ client_id: clientId, ...row, record_id: recordId });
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

  async function uploadCsv(file: File): Promise<string | null> {
    setUploading(true);
    setUploadMsg("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const fd = new FormData();
      fd.append("file", file);
      fd.append("record_id", recordId);
      const res = await fetch("/api/pricecalc/import", {
        method: "POST",
        headers: { Authorization: `Bearer ${session?.access_token ?? ""}` },
        body: fd,
      });
      const j = await res.json();
      if (!res.ok) return String(j.error || "Upload failed.");
      setUploadMsg(`✓ Imported ${j.imported.toLocaleString("id-ID")} rows` +
        (j.no_fee > 0 ? ` — ⚠ ${j.no_fee} row${j.no_fee === 1 ? "" : "s"} do not match a fee row (see "No fee matched"). Fix them in the table.` : ""));
      await reload(clientId);
      asked.current = true;
      setShowFees(true); // fees first, then the prices are counted
      return null;
    } catch {
      return "Upload failed. Check the connection and try again.";
    } finally {
      setUploading(false);
    }
  }

  // The Excel template with dropdowns built from the fee table (served by /api/pricecalc/template).
  function downloadTemplate() {
    const a = document.createElement("a");
    a.href = "/api/pricecalc/template"; a.download = "massive-calculator-template.xlsx"; a.click();
  }

  // Search first; the Loss-making / No-fee chips then narrow that further.
  const scoped = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? items.filter((it) => [it.item_name, it.category].filter(Boolean).some((v) => (v as string).toLowerCase().includes(q))) : items;
  }, [items, search]);

  const stats = useMemo(() => {
    let loss = 0, noFee = 0, profitSum = 0, salesSum = 0;
    for (const it of scoped) {
      if (!hasFee(it)) { noFee++; continue; }
      const c = countOf(it);
      if (c && it.harga_jual_rp > 0) { profitSum += c.profit; salesSum += it.harga_jual_rp; if (c.profit < 0) loss++; }
    }
    return { count: scoped.length, loss, noFee, avgMargin: salesSum > 0 ? (profitSum / salesSum) * 100 : null };
  }, [scoped, countOf, hasFee]);

  const filtered = useMemo(() => {
    if (view === "all") return scoped;
    return scoped.filter((it) => {
      if (view === "nofee") return !hasFee(it);
      const c = countOf(it);
      return !!c && it.harga_jual_rp > 0 && c.profit < 0;
    });
  }, [scoped, view, countOf, hasFee]);

  // Every column the header can sort by; a value that is not counted stays at the bottom.
  const rows = useMemo<SortRow[]>(() => filtered.map((item) => {
    const c = countOf(item);
    return {
      item, item_name: item.item_name, category: item.category || null, sub_category: item.sub_category || null, jenis_product: item.jenis_product || null,
      weight_kg: item.weight_kg, volume_cm3: item.volume_cm3, modal_produk_rp: item.modal_produk_rp, harga_jual_rp: item.harga_jual_rp,
      margin: c?.margin ?? null, pajak: c?.pajak ?? null, total_biaya: c?.totalBiaya ?? null, bep_roas: c?.breakEvenRoas ?? null, profit: c?.profit ?? null,
    };
  }), [filtered, countOf]);
  const { sortedData, sortConfig, requestSort } = useTableSort<SortRow>(rows);
  // Only ticked rows that are on screen count, so a filter never hides something that then gets deleted.
  const selected = filtered.filter((it) => picked.has(it.id));
  const allPicked = filtered.length > 0 && selected.length === filtered.length;
  const sortHead = (key: keyof SortRow, label: string, extra?: { className?: string; style?: React.CSSProperties; title?: string }) => (
    <SortableHeader<SortRow> label={label} sortKey={key} currentSort={sortConfig} onRequestSort={requestSort}
      className={extra?.className} style={{ ...stickyTh, ...extra?.style }} title={extra?.title} />
  );
  function pick(id: string, on: boolean) {
    setPicked((prev) => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next; });
  }

  async function delSelected() {
    const ids = selected.map((it) => it.id);
    if (!ids.length || !confirm(`Delete ${ids.length} selected product${ids.length === 1 ? "" : "s"}? This cannot be undone.`)) return;
    setDeleting(true);
    let failed = "";
    for (let i = 0; i < ids.length && !failed; i += 200) {
      const { error } = await supabase.from("price_calc_items").delete().in("id", ids.slice(i, i + 200));
      if (error) failed = error.message;
    }
    if (failed) flash("err", `Couldn't delete: ${failed}`);
    else flash("ok", `Deleted ${ids.length} product${ids.length === 1 ? "" : "s"}`);
    setPicked(new Set());
    await reload(clientId);
    setDeleting(false);
  }

  const programsOn = record?.counted_at
    ? [...(OPTIONS[record.platform || ""] ?? []).filter((o) => record.settings?.on[o.key]).map((o) => o.label),
       ...(record.settings?.affiliate_pct ? [`Affiliate ${record.settings.affiliate_pct}%`] : []),
       ...(record.settings?.ads_roas ? [`Perkiraan ads ROAS ${record.settings.ads_roas}`] : [])]
    : [];
  const missingRates = programsOn.length
    ? (OPTIONS[record?.platform || ""] ?? []).filter((o) => o.from === "program" && record?.settings?.on[o.key])
        .filter((o) => { const p = record?.rates?.programs[o.key]; return !p || (p.pct == null && p.flat_rp == null); }).map((o) => o.label)
    : [];

  if (!loading && !record) {
    return <div className="panel"><Link href="/calc" className={ui.back}>← All price records</Link><p className={ui.note}>This price record does not exist, or you cannot open it.</p></div>;
  }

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
        .calc-tbl tr.loss td:first-child{box-shadow:inset 3px 0 0 #f87171}
        .calc-help summary{cursor:pointer;color:var(--gold);font-size:12px;font-weight:700;list-style:none}
        .calc-help summary::-webkit-details-marker{display:none}
        .badge-nofee{display:inline-block;padding:2px 8px;border-radius:999px;background:rgba(251,191,36,.12);border:1px solid rgba(251,191,36,.35);color:#fbbf24;font-size:11px;font-weight:700}
        .calc-cell:focus{outline:none;border-color:var(--gold)!important;box-shadow:0 0 0 2px rgba(201,162,39,.18)}
        @media (max-width:640px){.calc-actions{width:100%}.calc-actions>*{flex:1;text-align:center;justify-content:center}}
      `}</style>
      <div className="panel">
        <Link href="/calc" className={ui.back}>← All price records</Link>
        <header className={ui.recordHead}>
          <div className={ui.recordTitle}>
            <h3>{record?.store_name ?? "Price record"}</h3>
            {record && <p>{formatDate(record.record_date)}<span>{record.owner}</span><span>Created by {record.created_by_name}</span></p>}
          </div>
          <div className={ui.toolbar}>
            <button type="button" className={`btn-ghost ${ui.tool}`} onClick={() => setShowHistory(true)}>History</button>
            {/* an empty record offers these in its empty state instead */}
            {canEdit && items.length > 0 && (
              <>
                <button type="button" className={`btn-ghost ${ui.tool}`} disabled={uploading} onClick={() => setShowBulk(true)}
                  title="CSV or Excel. Products are added to this record.">
                  {uploading ? "Importing…" : "⬆ Upload Bulk"}
                </button>
                <button type="button" className={`btn-gold ${ui.tool}`} onClick={() => setShowAdd(true)}>+ Add Product</button>
              </>
            )}
          </div>
        </header>
        {uploadMsg && (
          <div style={{ marginTop: 10, fontSize: 13, color: uploadMsg.startsWith("✓") ? "var(--gold)" : "#f87171" }}>{uploadMsg}</div>
        )}

        {/* nothing to count yet: the fee prompt appears once the record has products */}
        {record && (counted || items.length > 0) && (
          <div className={ui.summary}>
            {counted ? (
              <>
                <b>{record.platform}, {record.jenis_toko}</b>
                <span>{programsOn.join(", ") || "No optional programs"}</span>
                <span style={{ color: "var(--muted)" }}>First counted {formatDate(record.counted_at!)} by {record.counted_by_name}</span>
                {missingRates.length > 0 && <span style={{ color: "#fbbf24" }}>Not counted, no rate filled: {missingRates.join(", ")}</span>}
              </>
            ) : (
              <span style={{ color: "#fbbf24" }}>Prices and margins are not counted until you choose the fees for this store.</span>
            )}
            {canEdit && <button type="button" className={counted ? "btn-ghost" : "btn-gold"} style={{ marginLeft: "auto" }} onClick={() => setShowFees(true)}>{counted ? "Change fees" : "Choose fees and count"}</button>}
          </div>
        )}

        {feesChangedAt && (
          <div className={ui.alert} role="status">
            <b>Marketplace fees changed on {formatDate(feesChangedAt)}.</b> This record still uses the old fees.
            To keep it as it is, duplicate it from the list instead.
            {canEdit && <button type="button" className="btn-gold" onClick={() => setShowFees(true)}>Recount with newest fees</button>}
          </div>
        )}

        {items.length > 0 && (
        <>
        <div className="calc-chips" role="group" aria-label="Quick filters">
          <button type="button" className={`calc-chip${view === "all" ? " on" : ""}`} onClick={() => setView("all")}>
            <b>{stats.count.toLocaleString("id-ID")}</b> products
          </button>
          <button type="button" className={`calc-chip red${view === "loss" ? " on" : ""}`} onClick={() => setView(view === "loss" ? "all" : "loss")}
            title="Products whose profit is below zero" disabled={!counted}>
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

        <details className="calc-help" style={{ marginTop: 10 }}>
          <summary>How is Profit calculated? ▾</summary>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6, lineHeight: 1.6, maxWidth: 640 }}>
            <b style={{ color: "var(--text)" }}>Profit</b> = Harga Jual − Modal Produk − Total Biaya.<br />
            <b style={{ color: "var(--text)" }}>Total Biaya</b> = admin fee + order processing + Mall fee + tax + the programs switched on for this record + estimated ads (Harga Jual ÷ ROAS).
            <b style={{ color: "var(--text)" }}> BEP ROAS</b> is the lowest ads ROAS that does not lose money.
            Products over {KHUSUS_WEIGHT_KG} kg or {KHUSUS_VOLUME_CM3.toLocaleString("id-ID")} cm³ use the “khusus” shipping tier.
          </div>
        </details>

        <div className="filterbar" style={{ marginTop: 14, marginBottom: 4 }}>
          <div className="fld" style={{ minWidth: 260 }}>
            <label htmlFor="calc-search">Search</label>
            <input id="calc-search" type="search" placeholder="Product name or category…"
              value={search} onChange={(e) => setSearch(e.target.value)} style={inputStyle} />
          </div>
          {(search || view !== "all") && (
            <button type="button" className="btn-ghost calc-btn" style={{ alignSelf: "flex-end" }} onClick={() => { setSearch(""); setView("all"); }}>
              Clear filters
            </button>
          )}
        </div>
        </>
        )}

        {!loading && items.length === 0 ? (
          <EmptyState canEdit={canEdit} onAdd={() => setShowAdd(true)} onTemplate={downloadTemplate} onUpload={() => setShowBulk(true)} />
        ) : (
          <>
            <div style={{ fontSize: 12, color: "var(--muted)", margin: "10px 2px 0" }}>
              Showing {filtered.length.toLocaleString("id-ID")} of {items.length.toLocaleString("id-ID")} products
              {canEdit && <> · edits save automatically when you leave a field</>}
            </div>
            {selected.length > 0 && (
              <div className={ui.bulk} role="status">
                <b>{selected.length} selected</b>
                <button type="button" className="btn-ghost" onClick={() => setPicked(new Set())} disabled={deleting}>Clear</button>
                <button type="button" className={ui.danger} onClick={delSelected} disabled={deleting}>{deleting ? "Deleting…" : "🗑 Delete selected"}</button>
              </div>
            )}
            <div className="tbl-wrap scroll-x" style={{ marginTop: 8, maxHeight: "min(640px, 66vh)", overflow: "auto" }}>
              <table className="tbl calc-tbl" style={{ fontSize: 12.5, width: "max-content", minWidth: "100%" }}>
                <thead>
                  <tr>
                    {canEdit && (
                      <th className="stk" style={{ ...stickyTh, ...checkCol }}>
                        <input type="checkbox" className={ui.check} aria-label="Select all products shown" checked={allPicked}
                          ref={(el) => { if (el) el.indeterminate = selected.length > 0 && !allPicked; }}
                          onChange={(e) => setPicked(e.target.checked ? new Set(filtered.map((it) => it.id)) : new Set())} />
                      </th>
                    )}
                    <th className="stk" style={{ ...stickyTh, left: canEdit ? CHECK_W : 0, width: NO_W, minWidth: NO_W, padding: "10px 8px" }}>No</th>
                    {sortHead("item_name", "Item Product", { className: "stk", style: { left: (canEdit ? CHECK_W : 0) + NO_W, width: ITEM_W, minWidth: ITEM_W } })}
                    {sortHead("category", "Category")}
                    {sortHead("sub_category", "Sub Category")}
                    {sortHead("jenis_product", "Jenis Product")}
                    {sortHead("weight_kg", "Berat (Kg)", { className: "num" })}
                    {sortHead("volume_cm3", "Volume (cm³)", { className: "num" })}
                    {sortHead("modal_produk_rp", "Modal Produk", { className: "num" })}
                    {sortHead("harga_jual_rp", "Harga Jual (Rp)", { className: "num" })}
                    {sortHead("margin", "Margin", { className: "num", title: "Profit as a share of Harga Jual" })}
                    {sortHead("pajak", "Pajak", { className: "num" })}
                    {sortHead("total_biaya", "Total Biaya", { className: "num" })}
                    {sortHead("bep_roas", "BEP ROAS", { className: "num", title: "Lowest ads ROAS that does not lose money" })}
                    {sortHead("profit", "Profit", { className: "num stk", style: { right: canEdit ? DEL_W : 0, minWidth: PROFIT_W } })}
                    <th style={stickyTh}>Matched fee</th>
                    {canEdit && <th className="stk" style={{ ...stickyTh, right: 0, width: DEL_W, minWidth: DEL_W }}></th>}
                  </tr>
                </thead>
                <tbody>
                  {sortedData.map(({ item }, i) => (
                    <ItemRow key={item.id} no={i + 1} checked={picked.has(item.id)} onCheck={(on) => pick(item.id, on)} item={item} fees={record?.platform ? fees.filter((f) => f.platform === record.platform && f.jenis_toko === record.jenis_toko) : fees}
                      canEdit={canEdit} countOf={countOf} hasFee={hasFee(item)}
                      onPatch={(patch) => patchItem(item.id, patch)} onDelete={() => delItem(item)} />
                  ))}
                  {!loading && filtered.length === 0 && (
                    <tr><td colSpan={17} style={{ textAlign: "center", color: "var(--muted)", padding: 24 }}>
                      No products match these filters.
                    </td></tr>
                  )}
                  {loading && (
                    <tr><td colSpan={17} style={{ textAlign: "center", color: "var(--muted)", padding: 24 }}>Loading…</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {showBulk && typeof document !== "undefined" && createPortal(
        <BulkUploadModal busy={uploading}
          onTemplate={downloadTemplate} onUpload={uploadCsv} onClose={() => setShowBulk(false)} />,
        document.body,
      )}

      {showAdd && typeof document !== "undefined" && createPortal(
        <AddProductModal fees={fees} platform={record?.platform ?? null} jenisToko={record?.jenis_toko ?? null} countOf={countOf} onAdd={addItem} onClose={() => setShowAdd(false)} />,
        document.body,
      )}

      {showFees && record && (
        <FeeForm fees={fees} programs={programs}
          platform={record.platform ?? sourceFees?.platform ?? items[0]?.platform ?? null}
          jenisToko={record.jenis_toko ?? sourceFees?.jenis_toko ?? null}
          settings={record.settings ?? sourceFees?.settings ?? null}
          onSave={saveFees} onClose={() => setShowFees(false)} />
      )}
      {showHistory && <HistoryModal recordId={recordId} onClose={() => setShowHistory(false)} />}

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

function EmptyState({ canEdit, onAdd, onTemplate, onUpload }: { canEdit: boolean; onAdd: () => void; onTemplate: () => void; onUpload: () => void }) {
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
          <button className="btn-ghost calc-btn" onClick={onUpload}>⬆ Upload Bulk</button>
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

function ItemRow({ no, checked, onCheck, item, fees, canEdit, countOf, hasFee, onPatch, onDelete }: {
  no: number; checked: boolean; onCheck: (on: boolean) => void; item: Item; fees: Fee[]; canEdit: boolean; countOf: CountOf; hasFee: boolean;
  onPatch: (patch: Partial<Item>) => void; onDelete: () => void;
}) {
  const [name, setName] = useState(item.item_name);
  const [modal, setModal] = useState(formatRp(item.modal_produk_rp));
  const [harga, setHarga] = useState(formatRp(item.harga_jual_rp));
  const [berat, setBerat] = useState(String(item.weight_kg || 0));
  const [volume, setVolume] = useState(String(item.volume_cm3 || 0));

  const sel = { category: item.category || "", sub_category: item.sub_category || "", jenis_product: item.jenis_product || "", platform: "", jenis_toko: "" };
  const cascade = useFeeCascade(fees, sel);

  // Live preview from the not-yet-saved inputs.
  const liveItem: Item = { ...item, modal_produk_rp: parseRp(modal), harga_jual_rp: parseRp(harga), weight_kg: Number(berat) || 0, volume_cm3: Number(volume) || 0 };
  const c = countOf(liveItem);
  const isLoss = !!c && liveItem.harga_jual_rp > 0 && c.profit < 0;

  // Changing a fee level clears the levels below it.
  function selectField(field: "category" | "sub_category" | "jenis_product") {
    return (v: string) => {
      const patch: Partial<Item> = { [field]: v || null };
      if (field === "category") { patch.sub_category = null; patch.jenis_product = null; }
      if (field === "sub_category") patch.jenis_product = null;
      onPatch(patch);
    };
  }

  return (
    <tr className={isLoss ? "loss" : undefined}>
      {canEdit && (
        <td className="stk" style={checkCol}>
          <input type="checkbox" className={ui.check} checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label={`Select ${item.item_name}`} />
        </td>
      )}
      <td className="num stk no" style={{ left: canEdit ? CHECK_W : 0, width: NO_W, minWidth: NO_W, padding: "10px 8px", color: "var(--muted)" }}>{no}</td>
      <td className="stk stk-l2" style={{ left: (canEdit ? CHECK_W : 0) + NO_W, width: ITEM_W, minWidth: ITEM_W }}>
        {canEdit ? (
          <input type="text" className="calc-cell" value={name} onChange={(e) => setName(e.target.value)} aria-label="Item product"
            onBlur={() => name.trim() && name !== item.item_name ? onPatch({ item_name: name.trim() }) : setName(item.item_name)}
            style={{ ...textCellStyle, width: ITEM_W - 24 }} />
        ) : item.item_name}
      </td>
      {(["category", "sub_category", "jenis_product"] as const).map((field) => (
        <td key={field}>
          {canEdit ? (
            <select className="calc-cell" value={sel[field]} aria-label={field.replace("_", " ")} onChange={(e) => selectField(field)(e.target.value)} style={{ ...textCellStyle, width: 150 }}>
              <option value="">—</option>
              {cascade[field === "category" ? "categories" : field === "sub_category" ? "subCategories" : "jenisProducts"].map((o) => (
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
      <td className="num" style={{ color: c && c.margin < 0 ? "#f87171" : "var(--muted)" }}>{c ? `${c.margin.toFixed(1)}%` : "—"}</td>
      <td className="num">{c ? `Rp ${formatRp(c.pajak)}` : "—"}</td>
      <td className="num" title={c ? c.lines.map((l) => `${l.label}: ${l.missing ? "no rate filled" : "Rp " + formatRp(l.rp)}`).join("\n") : undefined}>{c ? `Rp ${formatRp(c.totalBiaya)}` : "—"}</td>
      <td className="num">{!c ? "—" : c.breakEvenRoas ? c.breakEvenRoas.toFixed(2) : <span style={{ color: "#f87171" }}>loss</span>}</td>
      <td className="num stk stk-r" style={{ right: canEdit ? DEL_W : 0, minWidth: PROFIT_W, fontWeight: 700, fontSize: 13.5, color: !c ? "var(--muted)" : c.profit >= 0 ? "var(--gold)" : "#f87171" }}>
        {c ? signedRp(c.profit) : "—"}
      </td>
      <td style={{ fontSize: 11.5 }}>
        {hasFee ? <span style={{ color: "var(--muted)" }}>{item.category}</span> : <span className="badge-nofee" title="Pick a Category, Sub Category and Jenis Product that exist for this marketplace and shop type">Pick a fee category</span>}
      </td>
      {canEdit && <td className="stk" style={{ right: 0, width: DEL_W, minWidth: DEL_W, textAlign: "center" }}>
        <button onClick={onDelete} style={delBtnStyle} aria-label={`Delete ${item.item_name}`} title="Delete this product">🗑</button>
      </td>}
    </tr>
  );
}

function AddProductModal({ fees, platform, jenisToko, countOf, onAdd, onClose }: {
  fees: Fee[]; platform: string | null; jenisToko: string | null; countOf: CountOf;
  onAdd: (row: Omit<Item, "id">) => Promise<string | null>;
  onClose: () => void;
}) {
  const [f, setF] = useState({
    item_name: "",
    category: "", sub_category: "", jenis_product: "", platform: platform || "Shopee",
    // Shop type starts on the platform's first one (Shopee: Regular | Star | Star+), so the product name can already be matched.
    jenis_toko: jenisToko || fees.filter((x) => x.platform === (platform || "Shopee")).map((x) => x.jenis_toko || "").filter(Boolean).sort()[0] || "",
    modal_produk_rp: 0, harga_jual_rp: 0, weight_kg: 0, volume_cm3: 0,
  });
  // Once the user picks Category / Sub Category / Jenis Product by hand, typing the name stops overwriting them.
  const [feeTouched, setFeeTouched] = useState(false);
  const [autoNote, setAutoNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const cascade = usePlatformFirstCascade(fees, f);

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
  const draft: Item = { id: "", ...f, owner: null, store_name: null, category: f.category || null, sub_category: f.sub_category || null,
    jenis_product: f.jenis_product || null, platform: f.platform || null, jenis_toko: f.jenis_toko || null };
  const res = countOf(draft);
  const canAdd = f.item_name.trim().length > 0 && !busy;

  async function submit() {
    if (!canAdd) return;
    setBusy(true); setErr("");
    const msg = await onAdd({ ...draft, id: undefined, item_name: f.item_name.trim() } as unknown as Omit<Item, "id">);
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
          </Section>

          <Section title="Fee category" hint="Categories differ per marketplace and shop type, so the lists below only show those that exist.">
            <ModalField id="ap-plat" label="Platform">
              <select id="ap-plat" style={inputStyle} value={f.platform} disabled={!!platform}
                onChange={(e) => { setFeeTouched(false); setAutoNote(""); setF({ ...f, platform: e.target.value, jenis_toko: "", category: "", sub_category: "", jenis_product: "" }); }}>
                <option value="">Pick a platform…</option>{cascade.platforms.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </ModalField>
            <ModalField id="ap-jt" label="Jenis Toko">
              <select id="ap-jt" style={inputStyle} value={f.jenis_toko} disabled={!f.platform || !!jenisToko}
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
            {res ? (
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "baseline" }}>
                <Result label="Total Biaya" value={`Rp ${formatRp(res.totalBiaya)}`} />
                <Result label="Pajak" value={`Rp ${formatRp(res.pajak)}`} />
                <Result label="Profit" value={signedRp(res.profit)} tone={res.profit < 0 ? "bad" : "good"} big />
                <Result label="Margin" value={f.harga_jual_rp > 0 ? `${res.margin.toFixed(1)}%` : "—"} tone={f.harga_jual_rp > 0 && res.margin < 0 ? "bad" : undefined} />
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: "#fbbf24" }}>
                {platform ? "Pick a fee category to see profit." : "Profit is counted after you choose the fees for this record."}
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

// "Upload Bulk": the products go into the record that is open; the fees are asked for right after.
function BulkUploadModal({ busy, onTemplate, onUpload, onClose }: {
  busy: boolean; onTemplate: () => void; onUpload: (file: File) => Promise<string | null>; onClose: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState("");
  const [checking, setChecking] = useState(false);
  const [over, setOver] = useState(false); // a file is being dragged over the box
  const can = !!file && !busy && !checking && !problem;
  const picked = useRef<File | null>(null);

  // Say at once when the chosen file is not the template.
  async function choose(f: File | null) {
    picked.current = f;
    setFile(f); setProblem("");
    if (!f) return;
    setChecking(true);
    let found: string | null;
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
      found = templateProblem(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "" }));
    } catch {
      found = "This file cannot be read. Upload the Massive Calculator template as Excel or CSV.";
    }
    if (picked.current !== f) return; // another file was chosen meanwhile
    setProblem(found ?? "");
    setChecking(false);
  }

  async function go() {
    if (!can || !file) return;
    const error = await onUpload(file);
    if (error) setProblem(error); else onClose();
  }

  return (
    <Modal title="Upload products" busy={busy} onClose={onClose}
      footer={<>
        <button type="button" className={ui.linkButton} onClick={onTemplate}>⬇ Download template</button>
        <button className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn-gold" disabled={!can} onClick={go}>{busy ? "Importing…" : "Upload"}</button>
      </>}>
      <label className={`${ui.drop} ${over ? ui.dropOver : ""} ${problem ? ui.dropBad : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) choose(e.dataTransfer.files?.[0] ?? null); }}>
        <input type="file" accept=".csv,.xlsx,.xls" disabled={busy} onChange={(e) => choose(e.target.files?.[0] ?? null)} />
        {file ? (
          <>
            <b>{file.name}</b>
            <small>{checking ? "Checking the file…" : problem ? "Choose another file" : "Ready to upload. Click to change."}</small>
          </>
        ) : (
          <>
            <b>Choose your Excel file</b>
            <small>or drop it here</small>
          </>
        )}
      </label>
      {problem && <div role="alert" className={ui.problem}>{problem}</div>}
    </Modal>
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
const CHECK_W = 40;
const checkCol: React.CSSProperties = { left: 0, width: CHECK_W, minWidth: CHECK_W, maxWidth: CHECK_W, padding: 0, textAlign: "center" };
type SortRow = {
  item: Item; item_name: string; category: string | null; sub_category: string | null; jenis_product: string | null;
  weight_kg: number; volume_cm3: number; modal_produk_rp: number; harga_jual_rp: number;
  margin: number | null; pajak: number | null; total_biaya: number | null; bep_roas: number | null; profit: number | null;
};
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
