import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const maxDuration = 300;

// Client workspaces (the "projects" of this app). Listing and deleting is for the FOUNDER only, nobody else.
async function founderId(): Promise<string | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: p } = await supabase.from("profiles").select("role, is_founder").eq("id", user.id).single();
  return p && p.role === "superadmin" && p.is_founder ? user.id : null;
}

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  if (!(await founderId())) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const admin = createAdminClient();
  const { data: clients } = await admin.from("clients").select("id, name, created_at").order("created_at");
  const out = [];
  for (const c of clients ?? []) {
    const [u, up, st] = await Promise.all([
      admin.from("profiles").select("id", { count: "exact", head: true }).eq("client_id", c.id),
      admin.from("uploads").select("id", { count: "exact", head: true }).eq("client_id", c.id),
      admin.from("store_links").select("id", { count: "exact", head: true }).eq("client_id", c.id),
    ]);
    out.push({ id: c.id, name: c.name, users: u.count ?? 0, uploads: up.count ?? 0, stores: st.count ?? 0 });
  }
  return NextResponse.json({ clients: out }, { headers: NO_STORE });
}

// DELETE { id, confirm } — wipes a whole client workspace: every row of its data, its users' logins and the client itself.
// `confirm` must equal the client's exact name. Cannot be undone.
export async function DELETE(req: NextRequest) {
  const me = await founderId();
  if (!me) return NextResponse.json({ error: "Only the Founder can delete a client" }, { status: 403 });
  const { id, confirm } = (await req.json().catch(() => ({}))) as { id?: string; confirm?: string };
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  const admin = createAdminClient();
  const { data: c } = await admin.from("clients").select("id, name").eq("id", id).single();
  if (!c) return NextResponse.json({ error: "Client not found" }, { status: 404 });
  if ((confirm ?? "").trim() !== c.name)
    return NextResponse.json({ error: "Type the client name exactly to confirm" }, { status: 400 });

  // Never delete the logins of a founder / superadmin through a client wipe.
  const { data: people } = await admin.from("profiles").select("id, role, is_founder").eq("client_id", id);
  const keep = (people ?? []).filter((p) => p.is_founder || p.role === "superadmin").map((p) => p.id);
  const drop = (people ?? []).filter((p) => !keep.includes(p.id)).map((p) => p.id);
  if (keep.length) await admin.from("profiles").update({ client_id: null }).in("id", keep);

  // Heavy tables first, in slices, so one huge cascade does not hit the statement timeout.
  const started = Date.now();
  for (;;) {
    if (Date.now() - started > 240_000) return NextResponse.json({ error: "Still deleting. Press Delete again to continue.", partial: true }, { status: 202 });
    const { data: ups } = await admin.from("uploads").select("id").eq("client_id", id).limit(25);
    if (!ups?.length) break;
    const { error } = await admin.from("uploads").delete().in("id", ups.map((u) => u.id));
    if (error) return NextResponse.json({ error: `Delete failed: ${error.message}. Press Delete again to continue.`, partial: true }, { status: 500 });
  }
  const { error } = await admin.from("clients").delete().eq("id", id);
  if (error) return NextResponse.json({ error: `Delete failed: ${error.message}. Press Delete again to continue.`, partial: true }, { status: 500 });

  for (const uid of drop) await admin.auth.admin.deleteUser(uid);
  return NextResponse.json({ ok: true, deleted: c.name, users_removed: drop.length });
}
