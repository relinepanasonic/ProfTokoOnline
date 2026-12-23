"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { formatDate } from "@/lib/priceCalc";
import { Modal } from "./Modal";
import s from "./calc.module.css";

type Rec = {
  id: string; owner: string | null; store_name: string | null; record_date: string; platform: string | null; jenis_toko: string | null;
  settings: unknown; counted_at: string | null; counted_by_name: string | null; created_by_name: string | null; created_at: string;
  price_calc_items: { count: number }[];
};
type Link_ = { owner: string | null; store_name: string | null };
const today = () => new Date().toLocaleDateString("sv-SE");

export function RecordList() {
  const [supabase] = useState(() => createClient());
  const router = useRouter();
  const [clientId, setClientId] = useState("");
  const [canEdit, setCanEdit] = useState(false);
  const [myOwner, setMyOwner] = useState<string | null>(null); // set for an Owner login
  const [records, setRecords] = useState<Rec[] | null>(null);
  const [links, setLinks] = useState<Link_[]>([]);
  const [outdated, setOutdated] = useState<Map<string, string>>(new Map()); // record id -> when its fees changed
  const [owner, setOwner] = useState("");
  const [store, setStore] = useState("");
  const [form, setForm] = useState<{ source: Rec | null; owner: string; store: string; date: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async (cid: string) => {
    const [r, l, o] = await Promise.all([
      supabase.from("price_records").select("*,price_calc_items(count)").eq("client_id", cid).order("record_date", { ascending: false }).order("created_at", { ascending: false }).limit(1000),
      supabase.from("store_links").select("owner,store_name").eq("client_id", cid).not("store_name", "is", null),
      supabase.rpc("price_records_outdated"),
    ]);
    if (r.error) setErr(r.error.message);
    setRecords((r.data as Rec[]) || []);
    setLinks((l.data as Link_[]) || []);
    setOutdated(new Map(((o.data as { record_id: string; changed_at: string }[]) || []).map((x) => [x.record_id, x.changed_at])));
  }, [supabase]);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data: p } = await supabase.from("profiles").select("role,client_id,scope_owner").eq("id", user.id).single();
      setCanEdit(["superadmin", "client_admin", "branch_manager"].includes(p?.role || ""));
      if (p?.role === "branch_manager") { setMyOwner(p.scope_owner || ""); setOwner(p.scope_owner || ""); }
      const { data: cs } = await supabase.from("clients").select("id").order("created_at").limit(1);
      const cid = p?.client_id || (cs as { id: string }[])?.[0]?.id || "";
      setClientId(cid);
      load(cid);
    })();
  }, [supabase, load]);

  const uniq = (a: (string | null)[]) => Array.from(new Set(a.filter(Boolean) as string[])).sort((x, y) => x.localeCompare(y));
  const owners = uniq(links.map((l) => l.owner));
  const storesOf = (o: string) => uniq(links.filter((l) => !o || l.owner === o).map((l) => l.store_name));
  const shown = (records ?? []).filter((r) => (!owner || r.owner === owner) && (!store || r.store_name === store));

  function open(source: Rec | null) {
    setErr("");
    setForm({ source, owner: source?.owner || myOwner || owner, store: source?.store_name || store, date: today() });
  }

  async function create() {
    if (!form) return;
    setBusy(true); setErr("");
    const src = form.source;
    const { data, error } = await supabase.from("price_records")
      .insert({ client_id: clientId, owner: form.owner, store_name: form.store, record_date: form.date, source_record_id: src?.id ?? null })
      .select("id").single();
    if (error || !data) { setBusy(false); setErr(error?.message || "Could not create the record."); return; }
    if (src) {
      // Copy the products; the fee choices are offered again in the form before the copy is counted.
      for (let from = 0; ; from += 1000) {
        const { data: rows, error: e1 } = await supabase.from("price_calc_items")
          .select("item_name,category,sub_category,jenis_product,platform,jenis_toko,modal_produk_rp,harga_jual_rp,weight_kg,volume_cm3")
          .eq("record_id", src.id).order("created_at").order("id").range(from, from + 999);
        const e2 = !e1 && rows?.length
          ? (await supabase.from("price_calc_items").insert(rows.map((x) => ({ ...x, client_id: clientId, record_id: data.id })))).error : null;
        if (e1 || e2) {
          await supabase.from("price_records").delete().eq("id", data.id);
          setBusy(false); setErr((e1 || e2)!.message); return;
        }
        if (!rows || rows.length < 1000) break;
      }
    }
    router.push(`/calc/record?id=${data.id}${src ? `&from=${src.id}` : ""}`);
  }

  async function remove(r: Rec) {
    const n = r.price_calc_items[0]?.count ?? 0;
    if (!confirm(`Delete the price record of ${r.store_name}, ${formatDate(r.record_date)}, with its ${n} product(s)? This cannot be undone.`)) return;
    const { error } = await supabase.from("price_records").delete().eq("id", r.id);
    if (error) setErr(error.message);
    load(clientId);
  }

  return (
    <div className="panel">
      <div className={s.head}>
        <div>
          <h3>All price records</h3>
          <div className="hint">Each record is one store’s prices and margins on a date. Duplicate a record when prices change.</div>
        </div>
        {canEdit && <button className="btn-gold" onClick={() => open(null)}>+ Create new price calculator</button>}
      </div>
      <div className={s.filters}>
        {myOwner === null && (
          <label className={s.field}>Owner
            <select value={owner} onChange={(e) => { setOwner(e.target.value); setStore(""); }}>
              <option value="">All owners</option>{owners.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </label>
        )}
        <label className={s.field}>Store
          <select value={store} onChange={(e) => setStore(e.target.value)}>
            <option value="">All stores</option>{storesOf(owner).map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
      </div>
      {err && !form && <div className={s.error}>{err}</div>}

      {outdated.size > 0 && (
        <div className={s.alert} role="status">
          <b>Marketplace fees changed since {formatDate([...outdated.values()].sort().at(-1)!)}.</b>{" "}
          {outdated.size === 1 ? "1 record needs" : `${outdated.size} records need`} a recount with the newest fees. Open it and press Recount.
        </div>
      )}

      {records === null ? <p className={s.note}>Loading…</p> : (
        <div className="tbl-wrap scroll-x" style={{ overflowX: "auto" }}>
          <table className="tbl" style={{ fontSize: 13, width: "100%", whiteSpace: "nowrap" }}>
            <thead>
              <tr><th>Date</th><th>Store</th><th>Owner</th><th className="num">Products</th><th>Marketplace</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const since = outdated.get(r.id);
                return (
                  <tr key={r.id} className={s.row} onClick={() => router.push(`/calc/record?id=${r.id}`)}>
                    <td><Link href={`/calc/record?id=${r.id}`} className={s.dateLink} onClick={(e) => e.stopPropagation()}>{formatDate(r.record_date)}</Link></td>
                    <td>{r.store_name}</td>
                    <td>{r.owner}</td>
                    <td className="num">{(r.price_calc_items[0]?.count ?? 0).toLocaleString("id-ID")}</td>
                    <td>{r.platform ? `${r.platform}, ${r.jenis_toko}` : "—"}</td>
                    <td>
                      {since ? <span className={s.pending}>Fees changed {formatDate(since)}, recount</span>
                        : r.counted_at ? <span className={s.counted}>Counted {formatDate(r.counted_at)} by {r.counted_by_name}</span>
                        : <span className={s.pending}>Not counted yet</span>}
                    </td>
                    <td onClick={(e) => e.stopPropagation()} style={{ textAlign: "right" }}>
                      {canEdit && (
                        <div className={s.recordActions}>
                          <button type="button" className="btn-ghost" onClick={() => open(r)}>Duplicate</button>
                          <button type="button" className={s.close} title="Delete this record" aria-label="Delete this record" onClick={() => remove(r)}>×</button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!shown.length && (
                <tr><td colSpan={7} style={{ textAlign: "center", color: "var(--muted)", padding: 24 }}>
                  No price records yet.{canEdit ? " Press “+ Create new price calculator” to make the first one." : ""}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {form && (
        <Modal title={form.source ? "Duplicate price record" : "Create new price calculator"} busy={busy} onClose={() => setForm(null)}
          footer={<>
            {err && <span className={s.error}>{err}</span>}
            <button className="btn-ghost" onClick={() => setForm(null)} disabled={busy}>Cancel</button>
            <button className="btn-gold" onClick={create} disabled={busy || !form.owner || !form.store || !form.date}>
              {busy ? "Creating…" : form.source ? "Duplicate" : "Create"}
            </button>
          </>}>
          {form.source && <p className={s.note}>Copies the products and prices of {form.source.store_name}, {formatDate(form.source.record_date)}. You can copy to any store of the same owner.</p>}
          {myOwner === null && !form.source && (
            <label className={s.field}>Owner
              <select value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value, store: "" })}>
                <option value="">Pick an owner…</option>{owners.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </label>
          )}
          <label className={s.field}>Store
            <select value={form.store} disabled={!form.owner} onChange={(e) => setForm({ ...form, store: e.target.value })}>
              <option value="">{form.owner ? "Pick a store…" : "Pick an owner first"}</option>{storesOf(form.owner).map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </label>
          <label className={s.field}>Date
            <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          </label>
        </Modal>
      )}
    </div>
  );
}
