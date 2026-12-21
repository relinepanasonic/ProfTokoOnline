import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NO_STORE } from "@/lib/erpAuth";
import { jakartaToday } from "@/lib/weeklyReport";
import { weekCompleteness, resolveMonth, type Completeness, type UploadLite, type MonthRef } from "@/lib/monthlyReport";

// Shared by the admin-only /api/wa/client-monthly routes (the "Finish all report" button).

export const ERP_BASE_URL = (process.env.ERP_BASE_URL || "https://erp.profesoronline.id").replace(/\/+$/, "");
export const ERP_CLIENT_ID = process.env.ERP_CLIENT_ID || "92213048-a91b-4202-9b47-8d1c38671082"; // Prof Toko Online
export const ALLOWED_ROLES = ["superadmin", "client_admin", "advertiser"];
export const ERP_TIMEOUT_MS = 50_000;

export const NO_STORE_HEADERS = NO_STORE;
export const json =(body: unknown, status: number) => NextResponse.json(body, { status, headers: NO_STORE });

export type Admin = { sentBy: string; displayName: string };

/** The signed-in staff user, or the error response to return. Staff only; a store must belong to the tenant (see storeInTenant). */
export async function requireAdmin(supabase: SupabaseClient): Promise<{ admin: Admin } | { res: NextResponse }> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { res: json({ error: "AUTH_REQUIRED" }, 401) };
  const { data: p } = await supabase.from("profiles").select("role,display_name,email").eq("id", user.id).single();
  const profile = p as { role: string; display_name: string | null; email: string | null } | null;
  if (!profile || !ALLOWED_ROLES.includes(profile.role)) return { res: json({ error: "FORBIDDEN" }, 403) };
  return {
    admin: {
      sentBy: (profile.display_name || profile.email?.split("@")[0] || "Admin").slice(0, 80),
      displayName: profile.display_name || "",
    },
  };
}

export async function storeInTenant(supabase: SupabaseClient, store: string): Promise<boolean> {
  const { data } = await supabase.from("store_links")
    .select("store_name").eq("client_id", ERP_CLIENT_ID).eq("store_name", store).limit(1);
  return !!data && data.length > 0;
}

/** All upload rows of one store (paged past the 1000-row cap) -> weeks with all 5 files in `month`. */
export async function storeCompleteness(supabase: SupabaseClient, store: string, month: MonthRef): Promise<Completeness> {
  const rows: UploadLite[] = [];
  for (let from = 0; from < 10_000; from += 1000) {
    const { data, error } = await supabase.from("uploads")
      .select("source,meta")
      .eq("client_id", ERP_CLIENT_ID)
      .in("source", ["perf", "spos", "ads", "ads_group"])
      .eq("meta->>store_name", store)
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data as UploadLite[]) || [];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return weekCompleteness(rows, month);
}

/** The month a request asks for (?month= / form field), default the previous one; null when it is not a finished month. */
export function monthFromRequest(key: string | null | undefined, allowCurrent = false): MonthRef | null {
  return resolveMonth(jakartaToday(), key, allowCurrent);
}

export type StoreMonth = { store: string } & Completeness;

/** Every store with uploads in `month`, with its weeks (one paged read of the tenant's weekly uploads). */
export async function tenantCompleteness(supabase: SupabaseClient, month: MonthRef): Promise<StoreMonth[]> {
  const byStore = new Map<string, UploadLite[]>();
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await supabase.from("uploads")
      .select("source,meta")
      .eq("client_id", ERP_CLIENT_ID)
      .in("source", ["perf", "spos", "ads", "ads_group"])
      .in("meta->>year", [String(month.year), String(month.year - 1)])
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data as UploadLite[]) || [];
    for (const u of page) {
      const s = u.meta?.store_name;
      if (!s) continue;
      const arr = byStore.get(s); if (arr) arr.push(u); else byStore.set(s, [u]);
    }
    if (page.length < 1000) break;
  }
  const out: StoreMonth[] = [];
  for (const [store, rows] of byStore) {
    const c = weekCompleteness(rows, month);
    if (c.weeks.length > 0) out.push({ store, ...c });
  }
  return out.sort((a, b) => a.store.localeCompare(b.store));
}
