import { createAdminClient } from "@/lib/supabase/admin";
import { ERP_CLIENT_ID } from "@/lib/waAdmin";

// The ERP builds the weekly report from our feed, which reads the pre-summed tables (dashboard_rollup, ads_rollup).
// They are refreshed after each upload, but a refresh can fail or be cut off — so rebuild the store's week before
// asking the ERP. Slice-scoped and idempotent: only that store and week are recomputed.
//   "ok"      rebuilt (or there is nothing to rebuild)
//   "timeout" not finished in time: do NOT call the ERP, ask the admin to press again
//   "error"   the database refused: do NOT send possibly stale numbers
export async function rebuildWeek(store: string, monday: string, budgetMs: number): Promise<"ok" | "timeout" | "error"> {
  const admin = createAdminClient();
  const work = (async (): Promise<"ok" | "error"> => {
    const { data, error } = await admin.from("uploads")
      .select("meta")
      .eq("client_id", ERP_CLIENT_ID)
      .in("source", ["perf", "spos", "ads", "ads_group"])
      .eq("meta->>store_name", store)
      .like("meta->>tanggal_mulai", `${monday}%`);
    if (error) return "error";
    const slices = new Map<string, { p_year: number; p_month: string; p_week: string }>();
    for (const u of (data as { meta: { year?: number | string; bulan?: string; week?: string } | null }[]) || []) {
      const year = Number(u.meta?.year);
      const month = u.meta?.bulan, week = u.meta?.week;
      if (year && month && week) slices.set(`${year}|${month}|${week}`, { p_year: year, p_month: month, p_week: week });
    }
    for (const s of slices.values()) {
      const base = { p_client_id: ERP_CLIENT_ID, p_store_name: store, ...s };
      const results = await Promise.all([
        ...["perf", "spos", "ads"].map((p_source) => admin.rpc("refresh_dashboard_rollup_slice", { ...base, p_source })),
        admin.rpc("refresh_ads_rollup_slice", base),
      ]);
      const bad = results.find((r) => r.error);
      if (bad) { console.error("weekly rebuild failed:", bad.error?.message); return "error"; }
    }
    return "ok";
  })().catch((e) => { console.error("weekly rebuild crashed:", e instanceof Error ? e.message : e); return "error" as const; });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"timeout">((res) => { timer = setTimeout(() => res("timeout"), budgetMs); });
  try { return await Promise.race([work, late]); }
  finally { clearTimeout(timer); }
}
