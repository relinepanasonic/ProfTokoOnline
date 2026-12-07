import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { buildReportPdf } from "@/lib/buildReportPdf";
import { monthlyFileName, MAX_PDF_BYTES } from "@/lib/monthlyReport";
import { ERP_CLIENT_ID, NO_STORE_HEADERS, json, requireAdmin, storeInTenant, storeCompleteness, monthFromRequest } from "@/lib/waAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POST /api/wa/client-monthly/pdf  { store, month? }
// Step 1 of "Finish all report": builds the monthly report PDF of one store for the PREVIOUS month (all its weeks,
// the same deck as the Dashboard's Report button, in Indonesian) and returns it to the admin's browser, which keeps
// it and passes it to POST /api/wa/client-monthly. Nothing is sent to the ERP here.
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const auth = await requireAdmin(supabase);
  if ("res" in auth) return auth.res;

  let body: { store?: unknown; month?: unknown } = {};
  try { body = await req.json(); } catch { return json({ error: "bad_request", message: "Invalid JSON" }, 400); }
  const store = typeof body.store === "string" ? body.store.trim() : "";
  if (!store || store.length > 200) return json({ error: "bad_request", message: "store is required" }, 400);
  if (!(await storeInTenant(supabase, store))) return json({ error: "bad_request", message: "Unknown store" }, 400);

  const month = monthFromRequest(typeof body.month === "string" ? body.month : null);
  if (!month) return json({ error: "bad_request", message: "month must be a finished month, as YYYY-MM" }, 400);
  try {
    const comp = await storeCompleteness(supabase, store, month);
    if (!comp.ready) return json({ error: "not_ready", message: `Only ${comp.done} of ${comp.needed} weeks have all 5 files.` }, 409);
  } catch { return json({ error: "server_error", message: "Could not read the uploads." }, 500); }

  const built = await buildReportPdf(supabase, {
    clientId: ERP_CLIENT_ID, owner: "", displayName: auth.admin.displayName, lang: "id",
    filters: { year: String(month.year), month: month.name, store },
  });
  if (!built.ok) return json({ error: "no_data", message: built.error }, 400);
  if (built.buffer.length > MAX_PDF_BYTES) return json({ error: "too_large", message: "The report PDF is larger than 3.5 MB." }, 413);

  return new NextResponse(new Uint8Array(built.buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${monthlyFileName(store, month.key)}"`,
      ...NO_STORE_HEADERS,
    },
  });
}
