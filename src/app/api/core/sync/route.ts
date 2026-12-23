import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import { planCoreSync, type ExistingLink, type UploadRow } from "@/lib/coreSync";

export const dynamic = "force-dynamic";

// Adds to master_data (owner, brand, store) and store_links what the uploads mention and the Core List lacks.
// Business brand = uploads.meta.brand, owner = uploads.meta.pic_client, store = uploads.meta.store_name.
// It NEVER deletes (the old "clear and rebuild" read only the first 1000 uploads and wiped half the list).
export async function POST() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: profile } = await supabase
    .from("profiles").select("role").eq("id", user.id).single();
  if ((profile as { role?: string } | null)?.role !== "superadmin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const admin = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  // Read every row: one request returns at most 1000.
  async function readAll<T>(table: string, columns: string, order: string): Promise<T[]> {
    const rows: T[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from(table).select(columns).order(order).order("id").range(from, from + 999);
      if (error) throw new Error(`${table}: ${error.message}`);
      rows.push(...(data as unknown as T[]));
      if (data.length < 1000) return rows;
    }
  }

  try {
    const uploads = await readAll<UploadRow>("uploads", "id, client_id, meta", "created_at");
    const links = await readAll<ExistingLink>("store_links", "id, client_id, owner, brand, store_name", "id");
    const plan = planCoreSync(uploads, links);

    if (plan.links.length) {
      const { error } = await admin.from("store_links").insert(plan.links);
      if (error) throw new Error("store_links: " + error.message);
    }
    if (plan.names.length) {
      const { error } = await admin.from("master_data").upsert(plan.names, { onConflict: "client_id,kind,value", ignoreDuplicates: true });
      if (error) throw new Error("master_data: " + error.message);
    }
    return NextResponse.json({ ok: true, added: plan.links.filter((l) => l.store_name).length });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Sync failed" }, { status: 500 });
  }
}
