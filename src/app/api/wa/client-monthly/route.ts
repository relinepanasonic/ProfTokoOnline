import { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { monthlyFileName, MAX_PDF_BYTES } from "@/lib/monthlyReport";
import { ERP_BASE_URL, ERP_TIMEOUT_MS, json, requireAdmin, storeInTenant, storeCompleteness, monthFromRequest } from "@/lib/waAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// =====================================================================
// The admin's "Finish all report" (monthly client report) button, server side. The ERP key never
// reaches the browser: every ERP call is made here.
//
//   GET  /api/wa/client-monthly?store=...            status (?month=YYYY-MM, default previous): weeks done + the ERP's {group, status, sentAt, canSend}
//   POST /api/wa/client-monthly  (multipart)         store, month=YYYY-MM, resend=1?, file=<the PDF>  -> ERP
//
// Only only a FINISHED month (default: the previous one) is ever offered, and a send needs at least 4 complete weeks (5 files each)
// — checked again here, not just on the screen. Never retries; a person clicks.
// NOT under /api/erp/* (that prefix skips the login check).
// =====================================================================

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const auth = await requireAdmin(supabase);
  if ("res" in auth) return auth.res;

  const store = (req.nextUrl.searchParams.get("store") || "").trim();
  if (!store || store.length > 200) return json({ error: "bad_request", message: "store is required" }, 400);
  if (!(await storeInTenant(supabase, store))) return json({ error: "bad_request", message: "Unknown store" }, 400);

  const month = monthFromRequest(req.nextUrl.searchParams.get("month"));
  if (!month) return json({ error: "bad_request", message: "month must be a finished month, as YYYY-MM" }, 400);
  let comp;
  try { comp = await storeCompleteness(supabase, store, month); }
  catch { return json({ error: "server_error", message: "Could not read the uploads." }, 500); }

  const out: Record<string, unknown> = {
    month: { key: month.key, name: month.name, year: month.year },
    weeks: { done: comp.done, needed: comp.needed, list: comp.weeks },
    ready: comp.ready,
    erp: null,
  };

  const key = process.env.ERP_API_KEY;
  if (!key) { out.erpError = "ERP connection is not configured"; return json(out, 200); }

  const url = new URL(`${ERP_BASE_URL}/api/v1/erp/wa/client-monthly`);
  url.searchParams.set("source", "dashboard");
  url.searchParams.set("store", store);
  url.searchParams.set("workspace", "");
  url.searchParams.set("month", month.key);
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${key}` }, redirect: "manual", cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 200) {
      const d = (await res.json()) as Record<string, unknown>;
      const status = d.status === "sent" || d.status === "failed" ? d.status : "not_sent";
      out.erp = { group: str(d.group) ?? null, status, sentAt: str(d.sentAt) ?? null, canSend: d.canSend !== false };
    } else if (res.status === 401) {
      console.error("client-monthly: the ERP rejected ERP_API_KEY");
      out.erpError = "The ERP rejected the connection key. Ask the admin to check ERP_API_KEY.";
    } else {
      out.erpError = `The ERP could not give the status (${res.status}).`;
    }
  } catch (e) {
    console.error("client-monthly: ERP status unreachable:", e instanceof Error ? e.message : e);
    out.erpError = "Could not reach the ERP for the status.";
  }
  return json(out, 200);
}

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const auth = await requireAdmin(supabase);
  if ("res" in auth) return auth.res;

  let form: FormData;
  try { form = await req.formData(); } catch { return json({ error: "bad_request", message: "Invalid form data" }, 400); }

  const store = str(form.get("store"))?.trim() || "";
  if (!store || store.length > 200) return json({ error: "bad_request", message: "store is required" }, 400);
  const monthKey = str(form.get("month")) || "";
  const resend = str(form.get("resend")) === "1";
  const file = form.get("file");

  const month = monthFromRequest(monthKey || "none");
  if (!month) return json({ error: "bad_request", message: "Only a finished month can be sent." }, 400);
  if (!(file instanceof File)) return json({ error: "bad_request", message: "The PDF is missing." }, 400);
  if (file.size === 0) return json({ error: "bad_request", message: "The PDF is empty." }, 400);
  if (file.size > MAX_PDF_BYTES) return json({ error: "too_large", message: "The PDF is larger than 3.5 MB." }, 413);
  const head = new TextDecoder().decode(new Uint8Array(await file.slice(0, 5).arrayBuffer()));
  if (head !== "%PDF-") return json({ error: "bad_request", message: "The file is not a PDF." }, 400);

  if (!(await storeInTenant(supabase, store))) return json({ error: "bad_request", message: "Unknown store" }, 400);
  try {
    const comp = await storeCompleteness(supabase, store, month);
    if (!comp.ready) return json({ error: "not_ready", message: `Only ${comp.done} of ${comp.needed} weeks have all 5 files.` }, 409);
  } catch { return json({ error: "server_error", message: "Could not read the uploads." }, 500); }

  const key = process.env.ERP_API_KEY;
  if (!key) {
    console.error("client-monthly: ERP_API_KEY is not set");
    return json({ error: "not_configured", message: "ERP connection is not configured" }, 500);
  }

  // Exactly the documented fields — nothing else.
  const fd = new FormData();
  fd.append("source", "dashboard");
  fd.append("store", store);
  fd.append("workspace", "");
  fd.append("month", month.key);
  fd.append("sentBy", auth.admin.sentBy);
  if (resend) fd.append("resend", "1");
  fd.append("file", new Blob([await file.arrayBuffer()], { type: "application/pdf" }), monthlyFileName(store, month.key));

  let res: Response;
  try {
    res = await fetch(`${ERP_BASE_URL}/api/v1/erp/wa/client-monthly`, {
      method: "POST", headers: { Authorization: `Bearer ${key}` }, body: fd,
      redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(ERP_TIMEOUT_MS),
    });
  } catch (e) {
    console.error("client-monthly: ERP unreachable:", e instanceof Error ? e.message : e);
    return json({ error: "erp_unreachable", message: "Could not reach the ERP. Nothing was sent — try again." }, 502);
  }

  let data: Record<string, unknown> = {};
  try { data = (await res.json()) as Record<string, unknown>; } catch { /* empty body or not JSON */ }

  if (res.status === 200 && data.ok === true && data.sent === true) {
    return json({ ok: true, sent: true, group: str(data.group), sentAt: str(data.sentAt) }, 200);
  }
  if (res.status === 401) {
    console.error("client-monthly: the ERP rejected ERP_API_KEY");
    return json({ error: "erp_auth", message: "The ERP rejected the connection key. Ask the admin to check ERP_API_KEY." }, 502);
  }
  if (res.status === 409 && data.error === "already_sent") return json({ error: "already_sent", sentAt: str(data.sentAt) }, 409);
  if (res.status === 409 && data.error === "pdf_off") return json({ error: "pdf_off" }, 409);
  if (res.status === 409) return json({ error: "no_group" }, 409);
  if (res.status === 413) return json({ error: "too_large", message: str(data.message) || "The PDF is too large." }, 413);
  if (res.status === 400) return json({ error: "bad_request", message: str(data.message) || "Bad request" }, 400);
  if (res.status === 502) return json({ error: "send_failed", message: str(data.message) || "WhatsApp refused the file." }, 502);

  console.error("client-monthly: unexpected ERP answer", res.status);
  return json({ error: "erp_error", message: `Unexpected answer from the ERP (${res.status}).` }, 502);
}
