"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { OPTIONS, formatDate, formatRp } from "@/lib/priceCalc";
import { Modal } from "./Modal";
import s from "./calc.module.css";

type Log = { id: number; at: string; user_name: string | null; action: string; detail: Record<string, unknown> | null };
const FIELD: Record<string, string> = {
  item_name: "name", modal_produk_rp: "Modal", harga_jual_rp: "Harga Jual", weight_kg: "weight", volume_cm3: "volume",
  category: "category", sub_category: "sub category", jenis_product: "jenis product",
};
const value = (k: string, v: unknown) => (v == null || v === "" ? "—" : k.endsWith("_rp") ? `Rp ${formatRp(Number(v))}` : String(v));

function programsOn(platform: unknown, settings: unknown): string {
  const st = settings as { on?: Record<string, boolean>; affiliate_pct?: number; ads_roas?: number } | null;
  const names = (OPTIONS[String(platform)] ?? []).filter((o) => st?.on?.[o.key]).map((o) => o.label);
  if (st?.affiliate_pct) names.push(`Affiliate ${st.affiliate_pct}%`);
  if (st?.ads_roas) names.push(`Ads ROAS ${st.ads_roas}`);
  return names.join(", ") || "no optional programs";
}

function describe(l: Log): string {
  const d = l.detail ?? {};
  switch (l.action) {
    case "created": return "Created this record";
    case "duplicated": {
      const from = d.from as { store?: string; date?: string } | null;
      return from?.date ? `Duplicated from ${from.store} (${formatDate(from.date)})` : "Duplicated from another record";
    }
    case "first_count": return `First count: ${d.platform}, ${d.jenis_toko}. ${programsOn(d.platform, d.settings)}`;
    case "recounted": {
      const b = d.before as { platform?: string; jenis_toko?: string; settings?: unknown } | undefined;
      return `Changed fees: ${d.jenis_toko}, ${programsOn(d.platform, d.settings)} (before: ${b?.jenis_toko}, ${programsOn(b?.platform, b?.settings)})`;
    }
    case "products_added": return `Added ${d.count} product${d.count === 1 ? "" : "s"}: ${(d.names as string[]).join(", ")}${Number(d.count) > 5 ? "…" : ""}`;
    case "product_edited": return `${d.item}: ${Object.entries(d.changes as Record<string, [unknown, unknown]>).map(([k, [a, b]]) => `${FIELD[k] ?? k} ${value(k, a)} → ${value(k, b)}`).join("; ")}`;
    case "product_removed": return `Removed ${d.item}`;
    case "date_changed": return `Changed the record date from ${formatDate(String(d.from))} to ${formatDate(String(d.to))}`;
    default: return l.action;
  }
}

export function HistoryModal({ recordId, onClose }: { recordId: string; onClose: () => void }) {
  const [logs, setLogs] = useState<Log[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    createClient().from("price_record_logs").select("id,at,user_name,action,detail").eq("record_id", recordId)
      .order("at", { ascending: false }).order("id", { ascending: false }).limit(300)
      .then(({ data, error }) => { setLogs((data as Log[]) || []); setErr(error?.message ?? ""); });
  }, [recordId]);
  return (
    <Modal title="History" onClose={onClose}>
      {err && <div className={s.error}>{err}</div>}
      {!logs ? <p className={s.note}>Loading…</p> : !logs.length ? <p className={s.note}>No changes recorded yet.</p> : (
        <ul className={s.logs}>
          {logs.map((l) => (
            <li key={l.id}>
              <div>{describe(l)}</div>
              <small>{l.user_name || "System"}, {formatDate(l.at)} {new Date(l.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</small>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
