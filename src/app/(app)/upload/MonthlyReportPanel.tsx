"use client";

import { useEffect, useState } from "react";
import { safeJson } from "@/lib/safeJson";
import { MONTHS_ID, FILE_KEYS } from "@/lib/monthlyReport";
import FinishMonthlyReport from "./FinishMonthlyReport";
import SendWeeklyReport from "./SendWeeklyReport";

type Week = { no: number; start: string | null; have: number; total: number; missing: string[] };
type StoreRow = { store: string; done: number; ready: boolean; weeks: Week[] };
type Overview = { month: { key: string; name: string; year: number; finished?: boolean }; needed: number; stores: StoreRow[] };

// "Weekly and monthly client report": every store with uploads in a finished month — W1..W5 (all 5 files / n of 5 / nothing),
// the number of complete weeks, "Send weekly" under every week that has files, and the "Finish all report" button of each store. Nothing is sent without a click.
// Defaults to the previous month. The running month can be picked too, only to send its weekly reports; its monthly report waits until the month is over. Admin screen only.
export default function MonthlyReportPanel({ refreshKey }: { refreshKey?: number }) {
  // "Today" is only used to pick the default and the selectable range (the server re-checks every request).
  const [now] = useState(() => new Date(Date.now() + 7 * 3_600_000)); // Asia/Jakarta
  const curY = now.getUTCFullYear(), curM = now.getUTCMonth() + 1;
  const prevY = curM === 1 ? curY - 1 : curY, prevM = curM === 1 ? 12 : curM - 1;
  // Opens on the previous month (the monthly report), but the running month can be picked to send its weekly reports.
  const [year, setYear] = useState(prevY);
  const [month, setMonth] = useState(prevM);
  const [data, setData] = useState<Overview | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [groups, setGroups] = useState<Record<string, { group: string | null; erpUrl: string | null }>>({});
  const [stamp, setStamp] = useState(0); // +1 each time the browser tab gets focus again

  useEffect(() => {
    const onFocus = () => setStamp((n) => n + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  // The ERP's group list. A failure keeps what we had and shows nothing extra.
  useEffect(() => {
    let off = false;
    (async () => {
      try {
        const res = await fetch("/api/wa-groups", { cache: "no-store" });
        const d = await safeJson(res);
        if (!off && res.ok && d.ok === true) setGroups(d.groups as unknown as Record<string, { group: string | null; erpUrl: string | null }>);
      } catch { /* nothing extra */ }
    })();
    return () => { off = true; };
  }, [stamp]);

  // Months of `year` that can be picked: the finished ones and the running one (never a future month).
  const maxMonth = year < curY ? 12 : year === curY ? curM : 0;
  const years = Array.from({ length: 4 }, (_, i) => curY - i);
  const running = year === curY && month === curM;
  const key = `${year}-${String(month).padStart(2, "0")}`;

  function pickYear(y: number) {
    setYear(y);
    const max = y < curY ? 12 : curM;
    setMonth((m) => Math.min(m, Math.max(max, 1)));
  }

  useEffect(() => {
    let off = false;
    (async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/wa/client-monthly/overview?month=${key}`, { cache: "no-store" });
        const d = await safeJson(res);
        if (off) return;
        if (!res.ok) { setErr(typeof d.message === "string" ? d.message : `Could not load (${res.status}).`); setData(null); }
        else { setErr(""); setData(d as unknown as Overview); }
      } catch { if (!off) { setErr("Network error while loading the monthly report."); setData(null); } }
      finally { if (!off) setLoading(false); }
    })();
    return () => { off = true; };
  }, [key, refreshKey]);

  const readyCount = data?.stores.filter((s) => s.ready).length ?? 0;
  const th: React.CSSProperties = { textAlign: "left", fontSize: 11, letterSpacing: ".06em", textTransform: "uppercase", padding: "13px 14px", background: "rgba(30,64,120,.55)" };
  const td: React.CSSProperties = { padding: "14px", borderTop: "1px solid var(--line)", verticalAlign: "middle" };

  return (
    <div className="panel" style={{ marginTop: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 16, marginBottom: 14 }}>
        <div style={{ maxWidth: 720 }}>
          <h3 style={{ margin: 0 }}>Weekly and monthly client report</h3>
          <div className="hint" style={{ marginTop: 4 }}>
            Send each week’s report under its week (it appears as soon as a week has files), and when the month is over send its
            monthly report here, once per store. A store needs at least 4 weeks with all 5 files (Performa, SPOS, Ads, GMV Auto, Group Ads); weeks run Monday to Sunday
            and belong to the month of their Monday. Nothing is sent without your click.
          </div>
        </div>
        <div style={{ display: "flex", gap: 12 }}>
          <label style={{ fontSize: 12, color: "var(--muted)" }}>Year
            <select value={year} onChange={(e) => pickYear(Number(e.target.value))} style={{ display: "block", marginTop: 4, minWidth: 110 }}>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </label>
          <label style={{ fontSize: 12, color: "var(--muted)" }}>Month
            <select value={month} onChange={(e) => setMonth(Number(e.target.value))} style={{ display: "block", marginTop: 4, minWidth: 150 }}>
              {MONTHS_ID.slice(0, Math.max(maxMonth, 0)).map((m, i) => <option key={m} value={i + 1}>{m}{year === curY && i + 1 === curM ? " (running)" : ""}</option>)}
            </select>
          </label>
        </div>
      </div>

      <div style={{ fontSize: 14, marginBottom: 12 }}>
        <b>{MONTHS_ID[month - 1]} {year}</b>
        {data && <span style={{ color: "var(--muted)" }}> · {data.stores.length} store{data.stores.length === 1 ? "" : "s"} with uploads · <b style={{ color: "#4ade80" }}>{readyCount}</b> ready to send</span>}
        {loading && <span style={{ color: "var(--muted)" }}> · loading…</span>}
      </div>

      {err && <div style={{ fontSize: 13, color: "#f87171", marginBottom: 10 }}>{err}</div>}

      {data && data.stores.length === 0 && !loading && (
        <div style={{ fontSize: 13, color: "var(--muted)", padding: "18px 0" }}>No store uploaded weekly files for this month.</div>
      )}

      {data && data.stores.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1080 }}>
            <thead>
              <tr>
                <th style={th}>Store</th>
                {[1, 2, 3, 4, 5].map((n) => <th key={n} style={{ ...th, textAlign: "left" }}>W{n}</th>)}
                <th style={{ ...th, textAlign: "right" }}>Complete</th>
                <th style={th}>Monthly report</th>
              </tr>
            </thead>
            <tbody>
              {data.stores.map((s) => (
                <tr key={s.store}>
                  <td style={{ ...td, fontWeight: 700 }}>{s.store}</td>
                  {s.weeks.map((w) => {
                    const complete = w.have === w.total;
                    const none = w.have === 0;
                    return (
                      <td key={w.no} style={{ ...td, textAlign: "right", verticalAlign: "top" }}>
                        <div style={{ fontWeight: 700, fontSize: complete || none ? 18 : 14, color: complete ? "#4ade80" : none ? "#f87171" : "#fbbf24" }}
                          title={complete ? "All 5 files" : none ? "Nothing uploaded" : `Missing: ${w.missing.join(", ")}`}>
                          {complete ? "✓" : none ? "✗" : `${w.have}/${w.total}`}
                        </div>
                        {!none && <SendWeeklyReport key={`${s.store}|${w.start || w.no}`} store={s.store} week={w.start || ""} group={groups[s.store]?.group} />}
                      </td>
                    );
                  })}
                  <td style={{ ...td, textAlign: "right", fontWeight: 700 }}>{s.done}</td>
                  <td style={td}>
                    {data.month.finished === false
                      ? <span style={{ fontSize: 12, color: "var(--muted)" }}>After the month ends</span>
                      : <FinishMonthlyReport key={`${s.store}|${data.month.key}`} store={s.store} month={data.month.key} listed={groups[s.store]} stamp={stamp} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="hint" style={{ marginTop: 12 }}>
        ✓ all {FILE_KEYS.length} files · 3/5 = three of the five files uploaded · ✗ nothing uploaded. Hover a mark to see what is missing. “Send weekly” sends that week’s report to the client group (Oli).
      </div>
    </div>
  );
}
