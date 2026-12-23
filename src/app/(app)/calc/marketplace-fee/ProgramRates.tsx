"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { formatDate } from "@/lib/priceCalc";

type Row = { platform: string; key: string; label: string; pct: number | null; cap_rp: number | null; flat_rp: number | null; updated_by: string | null; updated_at: string };
const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")) || 0);
const input: React.CSSProperties = { width: 110, textAlign: "right", background: "rgba(10,22,40,.5)", border: "1px solid rgba(201,162,39,.25)", borderRadius: 6, padding: "5px 8px", color: "var(--text)", fontSize: 12.5 };

// Program rates that are the same for every category. Per-category rates live in the table below.
export function ProgramRates({ canEdit, myName }: { canEdit: boolean; myName: string }) {
  const [supabase] = useState(() => createClient());
  const [rows, setRows] = useState<Row[]>([]);
  const [err, setErr] = useState("");
  const load = useCallback(() => {
    supabase.from("market_programs").select("*").order("platform").order("label").then(({ data, error }) => {
      setRows((data as Row[]) || []); setErr(error?.message ?? "");
    });
  }, [supabase]);
  useEffect(load, [load]);

  async function save(r: Row, field: "pct" | "cap_rp" | "flat_rp", value: number | null) {
    if (value === r[field]) return;
    const { data, error } = await supabase.from("market_programs")
      .update({ [field]: value, updated_by: myName, updated_at: new Date().toISOString() })
      .eq("platform", r.platform).eq("key", r.key).select("key");
    if (error || !data?.length) setErr(error?.message ?? "You are not allowed to change this rate.");
    load();
  }

  return (
    <div className="panel" style={{ marginBottom: 18 }}>
      <h3 style={{ margin: 0 }}>Optional program rates</h3>
      <div className="hint">One rate per marketplace. An empty rate is not counted. A saved price record keeps the rate it was counted with.</div>
      {err && <div style={{ color: "#f87171", fontSize: 12.5, marginTop: 6 }}>{err}</div>}
      <div className="tbl-wrap" style={{ marginTop: 12, overflowX: "auto" }}>
        <table className="tbl" style={{ fontSize: 12.5, whiteSpace: "nowrap" }}>
          <thead><tr><th>Platform</th><th>Program</th><th className="num">% of price</th><th className="num">Max Rp per item</th><th className="num">Flat Rp per order</th><th>Last edited</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.platform + r.key}>
                <td>{r.platform}</td>
                <td>{r.label}</td>
                {(["pct", "cap_rp", "flat_rp"] as const).map((field) => (
                  <td className="num" key={field}>
                    {canEdit ? (
                      <input key={String(r[field])} style={input} inputMode="decimal" defaultValue={r[field] == null ? "" : Number(r[field])}
                        aria-label={`${r.platform} ${r.label} ${field}`} onBlur={(e) => save(r, field, num(e.target.value))} />
                    ) : (r[field] == null ? "—" : Number(r[field]).toLocaleString("id-ID"))}
                  </td>
                ))}
                <td style={{ color: "var(--muted)" }}>{r.updated_by ? `${r.updated_by}, ${formatDate(r.updated_at)}` : "not filled yet"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
