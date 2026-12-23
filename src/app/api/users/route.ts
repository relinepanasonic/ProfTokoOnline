import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

type Caller = { id: string; role: string; client_id: string | null; founder: boolean };

// Verify the caller and return their profile, or null if not allowed to manage users.
async function getManager(): Promise<Caller | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: p } = await supabase
    .from("profiles").select("role, client_id, is_founder").eq("id", user.id).single();
  if (!p) return null;
  if (!["superadmin", "client_admin"].includes(p.role)) return null;
  return { id: user.id, role: p.role, client_id: p.client_id, founder: !!p.is_founder };
}

// Only branch_manager / store_user are client-scoped. superadmin & client_admin
// are global (see/edit all clients) so they carry no client_id.
function isScopedRole(role?: string) {
  return role === "branch_manager" || role === "store_user";
}

// Resolve which client the new/edited user belongs to + guard role escalation.
function resolveClient(mgr: Caller, bodyClientId?: string, targetRole?: string): string | null | "ERR" {
  // a superadmin (or the founder) may create another superadmin; the founder flag is never set from the app
  if (targetRole === "superadmin" && mgr.role !== "superadmin") return "ERR";
  if (!isScopedRole(targetRole)) return null; // global roles carry no client
  if (mgr.role === "superadmin") return bodyClientId ?? null;
  return bodyClientId ?? mgr.client_id;
}

export async function POST(req: NextRequest) {
  const mgr = await getManager();
  if (!mgr) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });

  const b = await req.json();
  const { email, password, display_name, role, scope_city, scope_store } = b;
  if (!email || !password || !role)
    return NextResponse.json({ error: "Missing email, password or role" }, { status: 400 });

  const clientId = resolveClient(mgr, b.client_id, role);
  if (clientId === "ERR") return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  if (isScopedRole(role) && !clientId)
    return NextResponse.json({ error: "client_id required" }, { status: 400 });

  const admin = createAdminClient();
  const { data: created, error: cErr } = await admin.auth.admin.createUser({
    email, password, email_confirm: true,
  });
  if (cErr || !created.user)
    return NextResponse.json({ error: cErr?.message || "create failed" }, { status: 400 });

  const { error: pErr } = await admin.from("profiles").insert({
    id: created.user.id,
    email,
    display_name: display_name || null,
    role,
    client_id: isScopedRole(role) ? clientId : null,
    scope_city: role === "branch_manager" ? scope_city || null : null,
    scope_store: role === "store_user" ? scope_store || null : null,
  });
  if (pErr) {
    await admin.auth.admin.deleteUser(created.user.id); // rollback
    return NextResponse.json({ error: pErr.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true, id: created.user.id });
}

export async function PATCH(req: NextRequest) {
  const mgr = await getManager();
  if (!mgr) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });

  const b = await req.json();
  const { id, display_name, role, scope_city, scope_store, password, contacted, username } = b;
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  const admin = createAdminClient();

  // The founder account can only be changed by the founder.
  if (!mgr.founder) {
    const { data: target } = await admin.from("profiles").select("is_founder").eq("id", id).single();
    if (!target || target.is_founder)
      return NextResponse.json({ error: "Only the Founder can change this account" }, { status: 403 });
  }

  // client_admin is global but may never touch superadmins (neither target nor target role)
  if (mgr.role === "client_admin") {
    const { data: target } = await admin.from("profiles").select("role").eq("id", id).single();
    if (!target || target.role === "superadmin" || role === "superadmin")
      return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }

  const patch: Record<string, unknown> = {};
  if (display_name !== undefined) patch.display_name = display_name;
  if (username !== undefined) {
    const name = String(username).trim();
    // "@" would be read as an e-mail on the login page.
    if (!name || name.length > 60 || name.includes("@"))
      return NextResponse.json({ error: "Username can't be empty, contain @, or be longer than 60 characters" }, { status: 400 });
    patch.username = name;
  }
  if (role !== undefined) {
    patch.role = role;
    patch.scope_city = role === "branch_manager" ? scope_city || null : null;
    patch.scope_store = role === "store_user" ? scope_store || null : null;
  }
  // "To Contact" tracking during a new signup's trial — who reached out and when.
  if (contacted !== undefined) {
    patch.contacted = !!contacted;
    patch.contacted_at = contacted ? new Date().toISOString() : null;
    patch.contacted_by = contacted ? mgr.id : null;
  }
  if (Object.keys(patch).length) {
    const { error } = await admin.from("profiles").update(patch).eq("id", id);
    if (error) return NextResponse.json({ error: error.code === "23505" ? "That username is already taken" : error.message }, { status: 400 });
  }
  if (password) {
    const { error } = await admin.auth.admin.updateUserById(id, { password });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}

// PUT /api/users — set an Owner's subscription plan + duration. Superadmin only.
// Each plan has a fixed default duration (Lapak/Sultan = 30d, King = 395d,
// Prof = lifetime); the caller may override with an explicit `days` (custom
// free days). days = 0 → unlimited (no expiry).
const PLAN_DAYS: Record<string, number> = { lapak: 30, sultan: 30, king: 395, prof: 0, calc: 30 };
export async function PUT(req: NextRequest) {
  const mgr = await getManager();
  if (!mgr || mgr.role !== "superadmin")
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });

  const { id, plan_type, days } = await req.json() as { id: string; plan_type: string; days?: number };
  if (!id || !(plan_type in PLAN_DAYS))
    return NextResponse.json({ error: "id and a valid plan_type (lapak/sultan/king/prof/calc) are required" }, { status: 400 });

  const admin = createAdminClient();
  const { data: target } = await admin.from("profiles").select("role").eq("id", id).single();
  if (!target || target.role !== "branch_manager")
    return NextResponse.json({ error: "Subscriptions apply to Owner accounts only" }, { status: 400 });

  // Recalculate subscription_end from now: use the override days if provided,
  // else the plan's default; days === 0 means unlimited.
  const dur = days === undefined ? PLAN_DAYS[plan_type] : days;
  const subscription_end = dur > 0 ? new Date(Date.now() + dur * 86_400_000).toISOString() : null;

  const { error } = await admin.from("profiles").update({ plan_type, subscription_end }).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const mgr = await getManager();
  if (!mgr) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const { id } = await req.json();
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  if (id === mgr.id) return NextResponse.json({ error: "Cannot delete yourself" }, { status: 400 });

  const admin = createAdminClient();
  if (!mgr.founder) {
    const { data: target } = await admin.from("profiles").select("role, is_founder").eq("id", id).single();
    if (!target || target.is_founder || target.role === "superadmin")
      return NextResponse.json({ error: "Only a Founder can delete this account" }, { status: 403 });
  }
  const { error } = await admin.auth.admin.deleteUser(id); // cascades profile
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}
