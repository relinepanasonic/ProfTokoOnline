import { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { FILE_LABEL, FILE_KEYS } from "@/lib/monthlyReport";
import { json, requireAdmin, tenantCompleteness, monthFromRequest } from "@/lib/waAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// GET /api/wa/client-monthly/overview?month=YYYY-MM   (default: the previous month; never the current one)
// The "Monthly client report" table: every store with uploads in that month, with W1..W5 (all 5 files / n of 5 /
// nothing), how many weeks are complete, and whether it can be finished (>= 4). The ERP is not called here — each
// row asks for its own group and Sent state.
export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const auth = await requireAdmin(supabase);
  if ("res" in auth) return auth.res;

  // The running month may be looked at too (its weekly reports can be sent); only a finished month can get the monthly report.
  const month = monthFromRequest(req.nextUrl.searchParams.get("month"), true);
  if (!month) return json({ error: "bad_request", message: "month must be YYYY-MM and not in the future" }, 400);
  const finished = !!monthFromRequest(month.key);

  let stores;
  try { stores = await tenantCompleteness(supabase, month); }
  catch { return json({ error: "server_error", message: "Could not read the uploads." }, 500); }

  return json({
    month: { key: month.key, name: month.name, year: month.year, finished },
    needed: 4,
    stores: stores.map((s) => ({
      store: s.store, done: s.done, ready: s.ready,
      // W1..W5 by the week's own number; "total" files present out of 5 and what is missing, for the hover.
      weeks: [1, 2, 3, 4, 5].map((n) => {
        const w = s.weeks.find((x) => x.no === n);
        return w
          ? { no: n, start: w.start, have: w.have.length, total: w.have.length + w.missing.length, missing: w.missing.map((k) => FILE_LABEL[k]) }
          : { no: n, start: null, have: 0, total: FILE_KEYS.length, missing: FILE_KEYS.map((k) => FILE_LABEL[k]) };
      }),
    })),
  }, 200);
}
