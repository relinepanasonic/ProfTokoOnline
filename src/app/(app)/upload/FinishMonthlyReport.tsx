"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { safeJson } from "@/lib/safeJson";
import { sentOnLabel, monthlyFileName, MAX_PDF_BYTES } from "@/lib/monthlyReport";

type Status = {
  month: { key: string; name: string; year: number };
  weeks: { done: number; needed: number };
  ready: boolean;
  erp: { group: string | null; status: "not_sent" | "sent" | "failed"; sentAt: string | null; canSend: boolean } | null;
  erpError?: string;
};
type Note = { kind: "ok" | "err" | "warn"; text: string; erpLink?: boolean } | null;

const ERP_LINK = "https://erp.profesoronline.id";
const NO_GROUP = "This client has no WhatsApp group yet. Link it in the ERP (Optimizing > Clients).";

// "Finish all report": the monthly client report of one store, for the PREVIOUS month. Stages: weekly files ->
// weekly report sent -> month finished -> this button -> sent to Oli. The button is enabled when at least 4 weeks of
// that month have all 5 files. Click = build the PDF (our server), then send it (our server -> the ERP; the key never
// reaches the browser). A person clicks every time; nothing is sent automatically or retried by itself.
// The parent gives it key={store|month}, so choosing another store or month mounts it fresh.
// variant "row": the compact cell of the Monthly client report table (group name above the button).
export default function FinishMonthlyReport({ store, month, variant = "block" }: { store: string; month?: string; variant?: "block" | "row" }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [busy, setBusy] = useState<"" | "build" | "send">("");
  const [note, setNote] = useState<Note>(null);
  const [offerAgain, setOfferAgain] = useState(false); // the ERP said already_sent
  const [kept, setKept] = useState(false); // a built PDF is being kept for "Try again"
  const pdf = useRef<{ blob: Blob; key: string } | null>(null); // kept after an error: "Try again" does not rebuild it
  const lock = useRef(false);

  const load = useCallback(async () => {
    if (!store) return;
    try {
      const res = await fetch(`/api/wa/client-monthly?store=${encodeURIComponent(store)}${month ? `&month=${month}` : ""}`, { cache: "no-store" });
      const d = await safeJson(res);
      if (!res.ok) { setLoadErr(typeof d.message === "string" ? d.message : `Could not load the status (${res.status}).`); return; }
      setLoadErr(""); setStatus(d as unknown as Status);
    } catch { setLoadErr("Network error while loading the monthly status."); }
  }, [store, month]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load]);

  async function run(resend: boolean) {
    if (lock.current || !status) return; // one request at a time: a double click can never send twice
    lock.current = true;
    setNote(null); setOfferAgain(false);
    try {
      // 1. Build (skipped when an earlier error left the PDF here).
      if (!pdf.current || pdf.current.key !== status.month.key) {
        setBusy("build");
        const res = await fetch("/api/wa/client-monthly/pdf", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store, month: status.month.key }),
        });
        if (!res.ok) {
          const d = await safeJson(res).catch(() => ({} as Record<string, unknown>));
          setNote({ kind: "err", text: res.status === 401 ? "Your session has expired — sign in again." : (typeof d.message === "string" ? d.message : `Could not build the report (${res.status}).`) });
          return;
        }
        const blob = await res.blob();
        if (blob.size > MAX_PDF_BYTES) { setNote({ kind: "err", text: "The report PDF is larger than 3.5 MB, so it was not sent." }); return; }
        pdf.current = { blob, key: status.month.key };
        setKept(true);
      }

      // 2. Send.
      setBusy("send");
      const fd = new FormData();
      fd.append("store", store);
      fd.append("month", status.month.key);
      if (resend) fd.append("resend", "1");
      fd.append("file", pdf.current.blob, monthlyFileName(store, status.month.key));
      const res = await fetch("/api/wa/client-monthly", { method: "POST", body: fd });
      const d = await safeJson(res).catch((e) => ({ message: e instanceof Error ? e.message : "Unexpected answer" } as Record<string, unknown>));
      const msg = typeof d.message === "string" ? d.message : "";

      if (res.ok && d.ok === true && d.sent === true) {
        pdf.current = null; setKept(false);
        setNote({ kind: "ok", text: `✓ Sent to ${typeof d.group === "string" && d.group ? d.group : (status.erp?.group || "the client group")}` });
        await load(); // the Sent state comes from the ERP's own answer
      } else if (res.status === 409 && d.error === "no_group") {
        setNote({ kind: "warn", text: NO_GROUP, erpLink: true });
        await load();
      } else if (res.status === 409 && d.error === "already_sent") {
        setNote({ kind: "warn", text: `Already sent on ${sentOnLabel(typeof d.sentAt === "string" ? d.sentAt : undefined)}.` });
        setOfferAgain(true);
        await load();
      } else if (res.status === 409 && d.error === "pdf_off") {
        setNote({ kind: "warn", text: "Sending PDF is switched off in the ERP (WA Control > Founder). Ask the founder." });
      } else if (res.status === 409 && d.error === "not_ready") {
        setNote({ kind: "err", text: msg || "This month is not ready yet." });
        await load();
      } else if (res.status === 502 && d.error === "send_failed") {
        setNote({ kind: "err", text: `WhatsApp refused it: ${msg || "no reason given"}. Try again.` });
      } else if (res.status === 401) {
        setNote({ kind: "err", text: "Your session has expired — sign in again." });
      } else {
        setNote({ kind: "err", text: msg || `Something went wrong (${res.status}).` });
      }
    } catch {
      setNote({ kind: "err", text: "Network error. Nothing was sent — check the connection and try again." });
    } finally {
      lock.current = false;
      setBusy("");
    }
  }

  function sendAgain() {
    if (!confirm(`Send the ${status?.month.name} ${status?.month.year} report to the client group again?`)) return;
    run(true);
  }

  const erp = status?.erp;
  const sent = erp?.status === "sent";
  const noGroup = !!erp && !erp.canSend && !sent;
  const done = status?.weeks.done ?? 0;
  const needed = status?.weeks.needed ?? 4;
  const retry = kept && !!note && note.kind === "err";
  const disabled = !store || !status || !status.ready || noGroup || !!busy;

  let label = "Finish all report";
  if (busy === "build") label = "Generating the report…";
  else if (busy === "send") label = "Sending to Oli…";
  else if (status && !status.ready) label = `Finish all report (${done} of ${needed} weeks)`;
  else if (retry) label = "Try again";

  const monthLabel = status ? `${status.month.name} ${status.month.year}` : "";

  if (variant === "row") {
    const small = (c: string): React.CSSProperties => ({ marginTop: 6, fontSize: 11.5, lineHeight: 1.4, color: c });
    return (
      <div style={{ minWidth: 230, maxWidth: 300 }}>
        {(erp?.group) && <div style={{ fontSize: 12, color: "#4ade80", marginBottom: 6 }}>● {erp.group}</div>}
        {sent ? (
          <div style={{ fontSize: 12.5, color: "var(--gold)", fontWeight: 700 }}>
            ✓ Sent on {sentOnLabel(erp?.sentAt || undefined)}{" "}
            <button type="button" onClick={sendAgain} disabled={!!busy}
              style={{ background: "none", border: "none", padding: 0, color: "var(--gold)", textDecoration: "underline", cursor: busy ? "default" : "pointer", fontSize: 11.5, fontWeight: 600 }}>
              {busy ? "…" : "Send again"}
            </button>
          </div>
        ) : (
          <button className="btn-gold" type="button" disabled={disabled} onClick={() => run(false)}
            title={status && !status.ready ? `Needs ${needed} weeks with all 5 files (Performa, SPOS, Ads, GMV Auto, Group Ads)` : undefined}
            style={{ padding: "7px 14px", fontSize: 12.5, borderRadius: 9, whiteSpace: "nowrap" }}>
            {label}
          </button>
        )}
        {loadErr && <div style={small("#f87171")}>{loadErr}</div>}
        {status?.erpError && <div style={small("#fbbf24")}>{status.erpError}</div>}
        {noGroup && <div style={small("#fbbf24")}>{NO_GROUP} <a href={ERP_LINK} target="_blank" rel="noreferrer" style={{ color: "var(--gold)" }}>Open the ERP</a></div>}
        {note && (
          <div style={small(note.kind === "ok" ? "var(--gold)" : note.kind === "warn" ? "#fbbf24" : "#f87171")}>
            {note.text}
            {note.erpLink && <> <a href={ERP_LINK} target="_blank" rel="noreferrer" style={{ color: "var(--gold)" }}>Open the ERP</a></>}
            {offerAgain && !sent && (
              <> <button type="button" onClick={sendAgain} disabled={!!busy}
                style={{ background: "none", border: "none", padding: 0, color: "var(--gold)", textDecoration: "underline", cursor: "pointer", fontSize: 11.5, fontWeight: 600 }}>Send again</button></>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{ marginTop: 14, padding: 16, border: "1px dashed rgba(201,162,39,.35)", borderRadius: 14, background: "rgba(15,32,64,.4)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        {sent ? (
          <div style={{ fontSize: 14, color: "var(--gold)", fontWeight: 700 }}>
            ✓ Sent to {erp?.group || "the client group"} on {sentOnLabel(erp?.sentAt || undefined)}
            {" "}
            <button type="button" onClick={sendAgain} disabled={!!busy}
              style={{ background: "none", border: "none", padding: 0, color: "var(--gold)", textDecoration: "underline", cursor: busy ? "default" : "pointer", fontSize: 12.5, fontWeight: 600 }}>
              {busy ? "…" : "Send again"}
            </button>
          </div>
        ) : (
          <button className="btn-gold" type="button" disabled={disabled} onClick={() => run(false)}
            title={status && !status.ready ? `Needs ${needed} weeks with all 5 files (Performa, SPOS, Ads, GMV Auto, Group Ads)` : undefined}
            style={{ padding: "10px 22px", fontSize: 14 }}>
            {label}
          </button>
        )}
        <span style={{ fontSize: 12, color: "var(--muted)" }}>
          {!store ? "Select a store first." : monthLabel ? `Monthly report · ${monthLabel}` : "Monthly report"}
          {erp?.group && !sent ? ` · to ${erp.group}` : ""}
        </span>
      </div>

      {loadErr && <div style={{ marginTop: 10, fontSize: 13, color: "#f87171" }}>{loadErr}</div>}
      {status?.erpError && <div style={{ marginTop: 10, fontSize: 12.5, color: "#fbbf24" }}>{status.erpError}</div>}
      {noGroup && <div style={{ marginTop: 10, fontSize: 13, color: "#fbbf24" }}>{NO_GROUP} <a href={ERP_LINK} target="_blank" rel="noreferrer" style={{ color: "var(--gold)" }}>Open the ERP</a></div>}
      {note && (
        <div style={{ marginTop: 10, fontSize: 13, color: note.kind === "ok" ? "var(--gold)" : note.kind === "warn" ? "#fbbf24" : "#f87171" }}>
          {note.text}
          {note.erpLink && <> <a href={ERP_LINK} target="_blank" rel="noreferrer" style={{ color: "var(--gold)" }}>Open the ERP</a></>}
          {offerAgain && !sent && (
            <> <button type="button" onClick={sendAgain} disabled={!!busy}
              style={{ background: "none", border: "none", padding: 0, color: "var(--gold)", textDecoration: "underline", cursor: "pointer", fontSize: 12.5, fontWeight: 600 }}>Send again</button></>
          )}
        </div>
      )}
    </div>
  );
}
