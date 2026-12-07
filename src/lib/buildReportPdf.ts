import type { SupabaseClient } from "@supabase/supabase-js";
import { renderToBuffer } from "@react-pdf/renderer";
import { fmtDate } from "@/lib/dates";
import { ReportDocument, lastN } from "@/lib/reportPdf";
import { priorMonth, type Summary, type AdsSummary, type Lang } from "@/lib/reportInsights";

// Builds the client-facing performance deck (A4 landscape, vector — no images) from the same RPCs the
// Dashboard uses, so the numbers reconcile exactly. Shared by:
//   - POST /api/reports/pdf          (the Dashboard / Report page download)
//   - POST /api/wa/client-monthly/pdf (the admin's "Finish all report" monthly PDF for a store)
// The caller decides clientId / owner (an Owner is hard-scoped there, before this runs).

export type ReportFilters = { year?: string; month?: string; brand?: string; store?: string };

export type BuildResult =
  | { ok: true; buffer: Buffer }
  | { ok: false; error: string };

export async function buildReportPdf(
  supabase: SupabaseClient,
  opts: { clientId: string; owner: string; displayName: string; filters: ReportFilters; lang: Lang },
): Promise<BuildResult> {
  const { clientId, owner, filters: f, lang } = opts;

  const { data: c } = await supabase.from("clients").select("name,store_label").eq("id", clientId).single();
  const client = c as { name: string | null; store_label: string | null } | null;

  const common = {
    p_client_id: clientId,
    p_year: f.year ? Number(f.year) : null,
    p_city: null,
    p_owner: owner || null,
    p_brand: f.brand || null,
    p_store: f.store || null,
  };
  const prevM = priorMonth(f.month || null);

  const [curR, prevR, baseR, adsR, trendR] = await Promise.all([
    supabase.rpc("dashboard_summary", { ...common, p_month: f.month || null }),
    prevM ? supabase.rpc("dashboard_summary", { ...common, p_month: prevM }) : Promise.resolve({ data: null, error: null }),
    supabase.rpc("dashboard_summary", { ...common, p_month: "Baseline" }),
    supabase.rpc("ads_dashboard_summary", {
      p_year: f.year ? Number(f.year) : null,
      p_month: f.month || null,
      p_owner: owner || null,
      p_brand: f.brand || null,
      p_store: f.store || null,
    }),
    // Trend charts need history: a month-filtered summary only ever holds
    // that one month's bucket, so this call drops the month.
    f.month
      ? supabase.rpc("dashboard_summary", { ...common, p_month: null })
      : Promise.resolve({ data: null, error: null }),
  ]);

  if (curR.error || !curR.data) {
    return { ok: false, error: curR.error?.message || (lang === "id" ? "Tidak ada data untuk filter ini" : "No data for this filter") };
  }

  const current = curR.data as Summary;
  const trendSrc = ((trendR.data as Summary) || current);
  const trend = lastN(trendSrc.monthly_sales || [], 6);
  const costRoasTrend = lastN(trendSrc.cost_roas || [], 6);

  // Partial-month guard: a deck built from 2 of 4 uploaded weeks would
  // understate the client's month and destroy trust in every number on it.
  let partialWeeks: number | null = null;
  if (f.month && f.month !== "Baseline") {
    let q = supabase.from("dashboard_month_completeness")
      .select("week_count").eq("client_id", clientId).eq("month", f.month);
    if (f.store) q = q.eq("store_name", f.store);
    const { data: comp } = await q;
    const rows = (comp as { week_count: number }[]) || [];
    partialWeeks = rows.length ? Math.min(...rows.map((r) => r.week_count)) : null;
  }

  const periodLabel = f.month
    ? `${f.month}${f.year ? " " + f.year : ""}`
    : f.year || (lang === "id" ? "Semua Periode" : "All Periods");

  const buffer = await renderToBuffer(
    ReportDocument({
      clientName: client?.name || "",
      ownerName: owner || opts.displayName || "",
      storeLabel: client?.store_label || "Store",
      storeName: f.store || "",
      periodLabel,
      generatedAt: fmtDate(new Date(), "Asia/Jakarta"),
      current,
      previous: (prevR.data as Summary) || null,
      baseline: (baseR.data as Summary) || null,
      ads: (adsR.data as AdsSummary) || null,
      trend,
      costRoasTrend,
      partialWeeks,
      lang,
    })
  );

  return { ok: true, buffer };
}

/** Safe fragment for file names: letters/digits joined by "-". */
export function safeName(v: string): string {
  return v.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "");
}
