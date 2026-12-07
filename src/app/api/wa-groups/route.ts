import { createClient } from "@/lib/supabase/server";
import { ERP_BASE_URL, json, requireAdmin } from "@/lib/waAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/wa-groups — which WhatsApp group the ERP has for each of our stores.
// Calls the ERP's client-groups list from the server (fresh=1 skips its 5-minute cache).
// Answer: { ok: true, groups: { [store]: { client, group, erpUrl } } }.
// On ANY failure: { ok: false, groups: {} } — the screen then shows nothing extra, never "no group".
export async function GET() {
  const supabase = await createClient();
  const auth = await requireAdmin(supabase);
  if ("res" in auth) return auth.res;

  const fail = () => json({ ok: false, groups: {} }, 200);
  const key = process.env.ERP_API_KEY;
  if (!key) return fail();

  const url = new URL(`${ERP_BASE_URL}/api/v1/erp/wa/client-groups`);
  url.searchParams.set("source", "dashboard");
  url.searchParams.set("workspace", "");
  url.searchParams.set("fresh", "1");
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${key}` }, redirect: "manual", cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (res.status !== 200) { console.error("wa-groups: ERP answered", res.status); return fail(); }
    const d = (await res.json()) as { rows?: unknown };
    if (!Array.isArray(d.rows)) return fail();
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    const groups: Record<string, { client: string | null; group: string | null; erpUrl: string | null }> = {};
    for (const r of d.rows as Record<string, unknown>[]) {
      const store = str(r?.store);
      if (!store) continue;
      const erpUrl = str(r.erpUrl);
      groups[store] = { client: str(r.client), group: str(r.group), erpUrl: erpUrl?.startsWith("https://") ? erpUrl : null };
    }
    return json({ ok: true, groups }, 200);
  } catch (e) {
    console.error("wa-groups: ERP unreachable:", e instanceof Error ? e.message : e);
    return fail();
  }
}
