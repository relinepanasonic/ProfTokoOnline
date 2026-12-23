"use client";

import { fmtDate } from "@/lib/dates";
import { useEffect, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import { createClient } from "@/lib/supabase/client";
import Dropdown from "@/components/Dropdown";
import LoginEditor from "@/components/LoginEditor";

export const dynamic = "force-dynamic";

type Profile = {
  id: string; email: string | null; display_name: string | null;
  username: string | null; is_founder?: boolean | null; role: string; scope_store: string | null; scope_owner: string | null;
  plan_type: string | null; subscription_end: string | null;
  brand: string | null; nama_toko: string | null; phone: string | null;
  contacted: boolean; created_at: string;
};
type Invite = {
  id: string; token: string; owner_name: string;
  store_name: string | null; role: string;
  created_at: string; expires_at: string | null; used_at: string | null;
};
type StoreLink = { owner: string | null; brand: string | null; store_name: string | null };
// Owners present in the Core List (store_links) with no branch_manager
// account yet — from get_unclaimed_owners() (migration 0095).
type UnclaimedOwner = { owner_name: string; client_id: string; invite_status: "No Link" | "Pending Signup"; token: string | null };

const INVITE_ROLES = [
  { v: "branch_manager", l: "Owner" },
  { v: "client_admin",   l: "Admin" },
  { v: "advertiser",     l: "Advertiser" },
  { v: "superadmin",     l: "Superadmin" },
];
const ROLE_LABEL: Record<string, string> = {
  superadmin:     "Super Admin",
  branch_manager: "Owner",
  client_admin:   "Admin",
  store_user:     "Store",
  advertiser:     "Advertiser",
};
const roleColor: Record<string, string> = {
  superadmin:     "#22c55e",
  branch_manager: "#3b82f6",
  client_admin:   "#f59e0b",
  store_user:     "#a78bfa",
  advertiser:     "#ec4899",
};

// Owner subscription plans. `days` is the default duration auto-filled when
// the plan is picked (superadmin can override with custom free days; 0 = unlimited).
// "prof" is not a self-serve SaaS plan — it's our agency-managed real-client
// tier (see Unclaimed Owners below), always lifetime.
const PLANS = [
  { v: "lapak",  l: "Juragan · Basic (30d)",  days: 30,  color: "#94a3b8" },
  { v: "sultan", l: "Sultan · Premium (30d)", days: 30,  color: "#3b82f6" },
  { v: "king",   l: "King · Premium (395d)",  days: 395, color: "#c9a227" },
  { v: "prof",   l: "Client · Lifetime",      days: 0,   color: "#8b5cf6" },
  { v: "calc",   l: "Price Calculator (30d)", days: 30,  color: "#06b6d4" },
];
const PLAN_META: Record<string, { l: string; color: string }> = {
  lapak:  { l: "Juragan", color: "#94a3b8" },
  sultan: { l: "Sultan",  color: "#3b82f6" },
  king:   { l: "King",    color: "#c9a227" },
  prof:   { l: "Client",  color: "#8b5cf6" },
  calc:   { l: "Calculator", color: "#06b6d4" },
};
function daysLeft(expires: string | null): number | null {
  if (!expires) return null;
  return Math.ceil((new Date(expires).getTime() - Date.now()) / 86_400_000);
}

const inp: React.CSSProperties = {
  width: "100%", padding: "9px 11px", borderRadius: 10,
  border: "1px solid rgba(201,162,39,.25)", background: "rgba(10,22,40,.6)",
  color: "var(--text)", fontSize: 13,
};
const overlay: React.CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(2,6,16,.75)", backdropFilter: "blur(6px)",
  display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9000, padding: 16,
};
const modal: React.CSSProperties = {
  background: "rgba(13,26,54,.98)", border: "1px solid rgba(201,162,39,.25)", borderRadius: 18,
  padding: 28, width: "min(92vw,440px)", maxHeight: "90vh", overflowY: "auto",
  boxShadow: "0 30px 80px rgba(0,0,0,.7)",
};

function Fld({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "grid", gap: 5 }}>
      <label style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.07em", color: "#7b8db0" }}>{label}</label>
      {children}
    </div>
  );
}

function copyText(t: string) { navigator.clipboard.writeText(t).catch(() => {}); }

export default function UsersPage() {
  const [supabase] = useState(() => createClient());
  const [myRole,  setMyRole]  = useState<string>("");
  const isClientAdmin = myRole === "client_admin";
  const [isFounder, setIsFounder] = useState(false);
  const [wsList, setWsList] = useState<{ id: string; name: string; users: number; uploads: number; stores: number }[]>([]);
  const [wsDel, setWsDel] = useState<{ id: string; name: string } | null>(null);
  const [wsConfirm, setWsConfirm] = useState("");
  const [wsBusy, setWsBusy] = useState(false);
  const [wsMsg, setWsMsg] = useState("");
  const loadWs = useCallback(async () => {
    const r = await fetch("/api/clients", { cache: "no-store" });
    if (r.ok) setWsList((await r.json()).clients ?? []);
  }, []);
  async function deleteWs() {
    if (!wsDel) return;
    setWsBusy(true); setWsMsg("");
    const r = await fetch("/api/clients", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: wsDel.id, confirm: wsConfirm }) });
    const j = await r.json().catch(() => ({}));
    setWsBusy(false);
    if (r.ok) { setWsDel(null); setWsConfirm(""); setWsMsg(`Deleted ${j.deleted}.`); loadWs(); reload(); }
    else setWsMsg(j.error || "Delete failed");
  }
  const [rows,    setRows]    = useState<Profile[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [unclaimed, setUnclaimed] = useState<UnclaimedOwner[]>([]);
  const [genBusy, setGenBusy] = useState<string | null>(null); // owner_name currently generating
  const [stores,  setStores]  = useState<StoreLink[]>([]);
  const [token,   setToken]   = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ owner_name: "", role: "branch_manager", username: "" });
  // Brand/Store checklist for an Owner invite — informational only (stored
  // on the invite's store_name for reference on the Pending Invites list);
  // the created login still sees every Brand & Store under this Owner, same
  // as today. Keyed "brand::store" so duplicate store names across brands
  // don't collide.
  const [pickedStores, setPickedStores] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg,  setMsg]  = useState("");
  const [copied, setCopied] = useState(false);
  // Which "Copy Link" button (by invite id / token) most recently copied —
  // shows "Copied!" briefly instead of leaving the click with no feedback.
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  function copyLink(t: string, key: string) {
    copyText(`${typeof window !== "undefined" ? window.location.origin : ""}/join/${t}`);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1800);
  }
  const [planUser, setPlanUser] = useState<Profile | null>(null);
  const [planForm, setPlanForm] = useState({ plan_type: "sultan", days: 30 });
  const [nowTs, setNowTs] = useState<number | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setNowTs(Date.now()); }, []);

  const getAuthHeader = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    return { Authorization: `Bearer ${session?.access_token ?? ""}` };
  }, [supabase]);

  const reload = useCallback(async () => {
    const [{ data: p }, h] = await Promise.all([
      supabase.from("profiles").select("id,email,display_name,username,is_founder,role,scope_store,scope_owner,plan_type,subscription_end,brand,nama_toko,phone,contacted,created_at").order("display_name"),
      getAuthHeader(),
    ]);
    setRows((p as Profile[]) || []);
    const r = await fetch("/api/invites", { headers: h });
    if (r.ok) { const j = await r.json(); setInvites(j.invites || []); }
    const { data: u } = await supabase.rpc("get_unclaimed_owners");
    setUnclaimed((u as UnclaimedOwner[]) || []);
  }, [supabase, getAuthHeader]);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data: mp } = await supabase.from("profiles").select("role, is_founder").eq("id", user.id).single();
        if (mp) { setMyRole(mp.role); if (mp.is_founder) { setIsFounder(true); loadWs(); } }
      }
      const { data: sl } = await supabase.from("store_links").select("owner,brand,store_name").order("owner");
      setStores((sl as StoreLink[]) || []);
      reload();
    })();
  }, [supabase, reload, loadWs]);

  const distinctOwners = Array.from(new Set(stores.map((s) => s.owner).filter(Boolean) as string[])).sort();
  const isOwnerRole = form.role === "branch_manager";
  // Admin (client_admin) logins can only generate Owner (Client Owner) invite
  // links — never Superadmin, Admin, or Advertiser.
  const inviteRoleOptions = isClientAdmin ? INVITE_ROLES.filter((r) => r.v === "branch_manager") : INVITE_ROLES;
  const ownerStorePairs = stores.filter((s) => s.owner === form.owner_name && s.store_name);
  function toggleStore(key: string) {
    setPickedStores((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  async function createInvite() {
    if (!form.owner_name.trim()) { setMsg(isOwnerRole ? "Select an owner" : "Name is required"); return; }
    setBusy(true); setMsg(""); setToken(null);
    try {
      const h = await getAuthHeader();
      const storeLabel = isOwnerRole && pickedStores.size
        ? ownerStorePairs
            .filter((s) => pickedStores.has(`${s.brand ?? ""}::${s.store_name}`))
            .map((s) => (s.brand ? `${s.brand} · ${s.store_name}` : s.store_name))
            .join(", ")
        : null;
      const res = await fetch("/api/invites", {
        method: "POST", headers: { ...h, "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, store_name: storeLabel, username: form.username.trim() || null }),
      });
      const j = await res.json();
      if (!res.ok) { setMsg(j.error || "Failed"); setBusy(false); return; }
      setToken(j.token as string);
      reload();
    } catch (e) { setMsg(String(e)); }
    setBusy(false);
  }

  async function revokeInvite(id: string) {
    if (!confirm("Revoke this invite?")) return;
    const h = await getAuthHeader();
    await fetch("/api/invites", { method: "DELETE", headers: { ...h, "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    reload();
  }

  // Unclaimed Owners: lifetime Prof invite — our team uploads the 5 core
  // files for these real clients (see UploadHere.tsx's isProf lock).
  async function generateUnclaimedInvite(o: UnclaimedOwner) {
    setGenBusy(o.owner_name);
    try {
      const h = await getAuthHeader();
      const res = await fetch("/api/invites", {
        method: "POST", headers: { ...h, "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_name: o.owner_name, role: "branch_manager", client_id: o.client_id,
          plan_type: "prof", duration_days: 0, lifetime: true,
        }),
      });
      const j = await res.json();
      if (!res.ok) { alert(j.error || "Failed to generate invite"); return; }
      if (typeof window !== "undefined") copyText(`${window.location.origin}/join/${j.token}`);
      await reload();
    } finally {
      setGenBusy(null);
    }
  }
  async function deleteUser(p: Profile) {
    if (!confirm(`Delete user "${p.display_name || p.email}"? This cannot be undone.`)) return;
    const h = await getAuthHeader();
    const res = await fetch("/api/users", { method: "DELETE", headers: { ...h, "Content-Type": "application/json" }, body: JSON.stringify({ id: p.id }) });
    const j = await res.json();
    if (!res.ok) { alert(j.error); return; }
    reload();
  }

  function openPlan(p: Profile) {
    const plan = p.plan_type && p.plan_type in PLAN_META ? p.plan_type : "sultan";
    const cur = PLANS.find((t) => t.v === plan);
    setPlanForm({ plan_type: plan, days: cur ? cur.days : 30 });
    setPlanUser(p);
  }
  async function savePlan() {
    if (!planUser) return;
    setBusy(true); setMsg("");
    const h = await getAuthHeader();
    const res = await fetch("/api/users", {
      method: "PUT", headers: { ...h, "Content-Type": "application/json" },
      body: JSON.stringify({ id: planUser.id, plan_type: planForm.plan_type, days: Number(planForm.days) || 0 }),
    });
    const j = await res.json();
    setBusy(false);
    if (!res.ok) { setMsg(j.error || "Failed"); return; }
    setPlanUser(null); reload();
  }

  async function toggleContacted(p: Profile) {
    const h = await getAuthHeader();
    const res = await fetch("/api/users", {
      method: "PATCH", headers: { ...h, "Content-Type": "application/json" },
      body: JSON.stringify({ id: p.id, contacted: !p.contacted }),
    });
    if (res.ok) reload();
  }

  const inviteUrl = token && typeof window !== "undefined" ? `${window.location.origin}/join/${token}` : "";
  const pending = invites.filter((i) => !i.used_at && (!i.expires_at || new Date(i.expires_at) > new Date()));
  // Self-registered trial owners not yet reached out to — surfaced so a
  // Superadmin can work through new signups during their 30-day window.
  const toContact = rows
    .filter((r) => r.role === "branch_manager" && r.plan_type === "sultan" && !r.contacted)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  return (
    <div className="panel">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 18 }}>
        <div>
          <h3 style={{ margin: 0 }}>User Management</h3>
          <div className="hint">Invite owners and admins · they set their own credentials</div>
        </div>
        <button className="btn-gold" onClick={() => { setShowForm(true); setToken(null); setMsg(""); setForm({ owner_name: "", role: "branch_manager", username: "" }); setPickedStores(new Set()); }}>
          + Invite User
        </button>
      </div>

      {/* ── To Contact: new trial signups not yet reached out to ── */}
      {toContact.length > 0 && (
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: "#fbbf24", marginBottom: 10, display: "flex", alignItems: "center", gap: 8 }}>
            📞 To Contact
            <span style={{ fontSize: 11, fontWeight: 700, background: "rgba(251,191,36,0.15)", border: "1px solid rgba(251,191,36,0.3)", borderRadius: 999, padding: "1px 8px" }}>
              {toContact.length}
            </span>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {toContact.map((r) => {
              const dl = daysLeft(r.subscription_end);
              return (
                <div key={r.id} style={{ background: "rgba(251,191,36,0.05)", border: "1px solid rgba(251,191,36,0.15)", borderRadius: 12, padding: "12px 16px", display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 160 }}>
                    <div style={{ fontWeight: 700, fontSize: 14, color: "#e8edf8" }}>{r.display_name || r.email}</div>
                    <div style={{ fontSize: 12, color: "#7b8db0" }}>
                      {r.brand || "—"} · {r.nama_toko || "—"}{r.phone ? ` · ${r.phone}` : ""}
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)", whiteSpace: "nowrap" }}>
                    Joined {fmtDate(r.created_at)}
                  </div>
                  <div style={{ fontSize: 11, fontWeight: 700, color: dl != null && dl <= 7 ? "#f87171" : "#34d399", whiteSpace: "nowrap" }}>
                    {dl != null ? `${dl}d left` : "unlimited"}
                  </div>
                  <button onClick={() => toggleContacted(r)}
                    style={{ padding: "5px 12px", borderRadius: 8, border: "1px solid rgba(52,211,153,0.35)", background: "rgba(52,211,153,0.1)", color: "#34d399", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
                    Mark Contacted
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Active Users ── */}
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr><th>Name</th><th>Username</th><th>Role</th><th>Plan</th><th>Scope</th><th></th></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const isOwner = r.role === "branch_manager";
              const pm = r.plan_type ? PLAN_META[r.plan_type] : null;
              const dl = daysLeft(r.subscription_end);
              const expired = dl != null && dl <= 0;
              return (
              <tr key={r.id}>
                <td>{r.display_name || "—"}</td>
                <td><LoginEditor userId={r.id} username={r.username} onSaved={reload} /></td>
                <td>
                  <span style={{ padding: "3px 10px", borderRadius: 999, fontSize: 11, fontWeight: 700,
                    background: `${r.is_founder ? "#c9a227" : roleColor[r.role] ?? "#888"}22`, color: r.is_founder ? "#c9a227" : roleColor[r.role] ?? "#888",
                    border: `1px solid ${r.is_founder ? "#c9a227" : roleColor[r.role] ?? "#888"}44` }}>
                    {r.is_founder ? "Founder" : ROLE_LABEL[r.role] || r.role}
                  </span>
                </td>
                <td>
                  {isOwner ? (
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      {pm && <span style={{ padding: "3px 9px", borderRadius: 999, fontSize: 11, fontWeight: 700,
                        background: `${pm.color}22`, color: pm.color, border: `1px solid ${pm.color}44` }}>{pm.l}</span>}
                      <span style={{ fontSize: 11, fontWeight: 700, color: expired ? "#f87171" : dl != null && dl <= 7 ? "#fbbf24" : "var(--muted)" }}>
                        {!r.plan_type ? "no plan" : r.subscription_end == null ? "unlimited" : expired ? "expired" : `${dl}d left`}
                      </span>
                      <button onClick={() => openPlan(r)}
                        style={{ padding: "3px 9px", borderRadius: 7, border: "1px solid rgba(201,162,39,0.35)", background: "rgba(201,162,39,0.1)", color: "#c9a227", fontSize: 11, cursor: "pointer" }}>
                        Manage
                      </button>
                      <button onClick={() => toggleContacted(r)} title="Toggle whether you've reached out to this owner"
                        style={{ padding: "3px 9px", borderRadius: 7, fontSize: 11, cursor: "pointer",
                          border: r.contacted ? "1px solid rgba(52,211,153,0.35)" : "1px solid rgba(255,255,255,0.12)",
                          background: r.contacted ? "rgba(52,211,153,0.1)" : "rgba(255,255,255,0.04)",
                          color: r.contacted ? "#34d399" : "var(--muted)" }}>
                        {r.contacted ? "✓ Contacted" : "Not contacted"}
                      </button>
                    </div>
                  ) : <span style={{ color: "var(--muted)", fontSize: 12 }}>—</span>}
                </td>
                <td style={{ fontSize: 12 }}>{r.scope_owner || r.scope_store || "—"}</td>
                <td>
                  <button onClick={() => deleteUser(r)}
                    style={{ padding: "4px 10px", borderRadius: 7, border: "1px solid rgba(239,68,68,0.35)", background: "rgba(239,68,68,0.1)", color: "#f87171", fontSize: 12, cursor: "pointer" }}>
                    Delete
                  </button>
                </td>
              </tr>
              );
            })}
            {rows.length === 0 && (
              <tr><td colSpan={6} style={{ textAlign: "center", color: "var(--muted)", padding: 24 }}>No users yet</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {/* ── Unclaimed Owners: Core List owners with no login yet ── */}
      {unclaimed.length > 0 && (
        <div style={{ marginTop: 28 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: "#7b8db0", marginBottom: 10, textTransform: "uppercase", letterSpacing: "0.06em" }}>
            Unclaimed Owners
          </div>
          <div className="hint" style={{ marginBottom: 10 }}>Owners in the Core List with no account yet — generate a lifetime Prof invite link.</div>
          <div style={{ display: "grid", gap: 8 }}>
            {unclaimed.map((o) => (
              <div key={`${o.client_id}::${o.owner_name}`} style={{ background: "rgba(201,162,39,0.05)", border: "1px solid rgba(201,162,39,0.15)", borderRadius: 12, padding: "12px 16px", display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 140, fontWeight: 600, fontSize: 14, color: "#e8edf8" }}>{o.owner_name}</div>
                {o.invite_status === "Pending Signup" ? (
                  <>
                    <span style={{ fontSize: 11, fontWeight: 700, padding: "3px 10px", borderRadius: 999, background: "rgba(245,158,11,0.15)", border: "1px solid rgba(245,158,11,0.35)", color: "#f59e0b" }}>
                      Not Signed Up Yet
                    </span>
                    <button onClick={() => o.token && copyLink(o.token, `u:${o.token}`)}
                      style={{ padding: "5px 12px", borderRadius: 8, border: "1px solid rgba(201,162,39,0.3)", background: "rgba(201,162,39,0.1)", color: "#c9a227", fontSize: 12, cursor: "pointer" }}>
                      {copiedKey === `u:${o.token}` ? "Copied!" : "Copy Link"}
                    </button>
                  </>
                ) : (
                  <button disabled={genBusy === o.owner_name} onClick={() => generateUnclaimedInvite(o)}
                    style={{ padding: "5px 12px", borderRadius: 8, border: "1px solid rgba(59,130,246,0.3)", background: "rgba(59,130,246,0.1)", color: "#60a5fa", fontSize: 12, cursor: genBusy === o.owner_name ? "default" : "pointer", opacity: genBusy === o.owner_name ? 0.6 : 1 }}>
                    {genBusy === o.owner_name ? "Generating…" : "Generate Invite Link"}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Pending Invites ── */}
      {pending.length > 0 && (
        <div style={{ marginTop: 28 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: "#7b8db0", marginBottom: 10, textTransform: "uppercase", letterSpacing: "0.06em" }}>
            Pending Invites
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {pending.map((inv) => {
              return (
                <div key={inv.id} style={{ background: "rgba(201,162,39,0.05)", border: "1px solid rgba(201,162,39,0.15)", borderRadius: 12, padding: "12px 16px", display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 140 }}>
                    <div style={{ fontWeight: 600, fontSize: 14, color: "#e8edf8" }}>{inv.owner_name}</div>
                    <div style={{ fontSize: 12, color: "#7b8db0" }}>{ROLE_LABEL[inv.role] || inv.role}{inv.store_name ? ` · ${inv.store_name}` : ""}</div>
                  </div>
                  <div style={{ fontSize: 11, color: "#7b8db0" }}>{inv.expires_at ? `Expires ${fmtDate(inv.expires_at)}` : "Never expires"}</div>
                  <button onClick={() => copyLink(inv.token, `p:${inv.id}`)}
                    style={{ padding: "5px 12px", borderRadius: 8, border: "1px solid rgba(201,162,39,0.3)", background: "rgba(201,162,39,0.1)", color: "#c9a227", fontSize: 12, cursor: "pointer" }}>
                    {copiedKey === `p:${inv.id}` ? "Copied!" : "Copy Link"}
                  </button>
                  <button onClick={() => revokeInvite(inv.id)}
                    style={{ padding: "5px 12px", borderRadius: 8, border: "1px solid rgba(239,68,68,0.3)", background: "rgba(239,68,68,0.08)", color: "#f87171", fontSize: 12, cursor: "pointer" }}>
                    Revoke
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {isFounder && (
        <div className="panel" style={{ marginTop: 20, borderColor: "rgba(239,68,68,0.35)" }}>
          <div style={{ fontWeight: 700, color: "#f87171", marginBottom: 4 }}>Founder only · Client workspaces</div>
          <div style={{ fontSize: 12, color: "#7b8db0", marginBottom: 10 }}>Deleting a client removes all its data (stores, uploads, sales, ads) and its Owner/Admin logins. It cannot be undone. Super Admin and Founder logins are never deleted.</div>
          <table className="tbl">
            <thead><tr><th>Client</th><th>Logins</th><th>Stores</th><th>Uploads</th><th></th></tr></thead>
            <tbody>
              {wsList.map((w) => (
                <tr key={w.id}>
                  <td>{w.name}</td><td>{w.users}</td><td>{w.stores}</td><td>{w.uploads}</td>
                  <td style={{ textAlign: "right" }}>
                    <button onClick={() => { setWsDel({ id: w.id, name: w.name }); setWsConfirm(""); setWsMsg(""); }}
                      style={{ padding: "5px 12px", borderRadius: 8, border: "1px solid rgba(239,68,68,0.3)", background: "rgba(239,68,68,0.08)", color: "#f87171", fontSize: 12, cursor: "pointer" }}>Delete client</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {wsMsg && !wsDel && <div style={{ marginTop: 8, fontSize: 12, color: "#c9a227" }}>{wsMsg}</div>}
        </div>
      )}
      {wsDel && createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.6)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "#0f1930", border: "1px solid rgba(239,68,68,.4)", borderRadius: 14, padding: 22, width: "min(440px,100%)" }}>
            <div style={{ fontWeight: 700, color: "#f87171", fontSize: 16 }}>Delete “{wsDel.name}” for good?</div>
            <p style={{ fontSize: 13, color: "#9fb0d0", margin: "10px 0" }}>Every store, upload, sale and ad of this client and its Owner/Admin logins will be erased. This cannot be undone. Type the client name to confirm.</p>
            <input value={wsConfirm} onChange={(e) => setWsConfirm(e.target.value)} placeholder={wsDel.name} autoFocus
              style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "1px solid rgba(255,255,255,.15)", background: "transparent", color: "#fff" }} />
            {wsMsg && <div style={{ marginTop: 8, fontSize: 12, color: "#f87171" }}>{wsMsg}</div>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
              <button disabled={wsBusy} onClick={() => setWsDel(null)} style={{ padding: "7px 14px", borderRadius: 8, border: "1px solid rgba(255,255,255,.2)", background: "transparent", color: "#cdd9f0", cursor: "pointer" }}>Cancel</button>
              <button disabled={wsBusy || wsConfirm.trim() !== wsDel.name} onClick={deleteWs}
                style={{ padding: "7px 14px", borderRadius: 8, border: "none", background: wsConfirm.trim() === wsDel.name ? "#dc2626" : "#5b2323", color: "#fff", cursor: "pointer", fontWeight: 700 }}>{wsBusy ? "Deleting…" : "Delete forever"}</button>
            </div>
          </div>
        </div>, document.body)}

      {/* ── Modal ── */}
      {showForm && typeof document !== "undefined" && createPortal(
        <div onClick={() => { if (!token) setShowForm(false); }} style={overlay}>
          <div onClick={(e) => e.stopPropagation()} style={modal}>
            {token ? (
              /* ── Link generated ── */
              <div style={{ display: "grid", gap: 16 }}>
                <h3 style={{ margin: 0, color: "#e8edf8" }}>Invite Created ✅</h3>
                <p style={{ margin: 0, fontSize: 13, color: "#7b8db0" }}>
                  Share this link with <strong style={{ color: "#e8edf8" }}>{form.owner_name}</strong>.
                  They will set their own email, username, and password. Link expires in 7 days.
                </p>
                <div style={{ background: "rgba(201,162,39,0.07)", border: "1px solid rgba(201,162,39,0.2)", borderRadius: 10, padding: "10px 14px", wordBreak: "break-all", fontSize: 13, color: "#c9a227", fontFamily: "monospace" }}>
                  {inviteUrl}
                </div>
                <div style={{ display: "flex", gap: 10 }}>
                  <button className="btn-gold" style={{ flex: 1 }}
                    onClick={() => { copyText(inviteUrl); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
                    {copied ? "Copied!" : "Copy Link"}
                  </button>
                  <button onClick={() => { setShowForm(false); setToken(null); }}
                    style={{ flex: 1, padding: "9px 0", borderRadius: 10, border: "1px solid rgba(255,255,255,0.1)", background: "transparent", color: "var(--muted)", cursor: "pointer" }}>
                    Close
                  </button>
                </div>
              </div>
            ) : (
              /* ── Invite form ── */
              <div style={{ display: "grid", gap: 16 }}>
                <h3 style={{ margin: 0, color: "#e8edf8" }}>Invite New User</h3>
                <p style={{ margin: 0, fontSize: 13, color: "#7b8db0" }}>
                  A link will be sent for the user to create their own account.
                </p>

                <Fld label="Role">
                  {isClientAdmin ? (
                    <div style={{ ...inp, display: "flex", alignItems: "center", color: "var(--muted)" }}>
                      Owner (Client Owner)
                    </div>
                  ) : (
                    <Dropdown
                      value={form.role}
                      options={inviteRoleOptions.map((r) => ({ value: r.v, label: r.l }))}
                      placeholder="Select role"
                      onChange={(v) => { setForm({ ...form, role: v, owner_name: "" }); setPickedStores(new Set()); }}
                    />
                  )}
                </Fld>

                {isOwnerRole ? (
                  <>
                    <Fld label="Owner (from Core List)">
                      <Dropdown
                        value={form.owner_name}
                        options={distinctOwners}
                        placeholder="Select owner"
                        emptyText="No owners in Core List yet"
                        onChange={(v) => { setForm({ ...form, owner_name: v }); setPickedStores(new Set()); }}
                      />
                      <p style={{ margin: "4px 0 0", fontSize: 11.5, color: "#7b8db0" }}>
                        This login will see every Brand &amp; Store linked to this Owner in Core List.
                      </p>
                    </Fld>

                    {form.owner_name && ownerStorePairs.length > 0 && (
                      <Fld label="Brand / Store (optional — for reference on the invite)">
                        <div style={{ display: "grid", gap: 6, maxHeight: 160, overflowY: "auto",
                          border: "1px solid rgba(201,162,39,.2)", borderRadius: 10, padding: "8px 11px", background: "rgba(10,22,40,.4)" }}>
                          {ownerStorePairs.map((s) => {
                            const key = `${s.brand ?? ""}::${s.store_name}`;
                            return (
                              <label key={key} style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 12.5, color: "#cdd9f0", cursor: "pointer" }}>
                                <input type="checkbox" checked={pickedStores.has(key)} onChange={() => toggleStore(key)} />
                                {s.brand ? <span>{s.brand} <span style={{ color: "#7b8db0" }}>·</span> {s.store_name}</span> : s.store_name}
                              </label>
                            );
                          })}
                        </div>
                        <p style={{ margin: "4px 0 0", fontSize: 11.5, color: "#7b8db0" }}>
                          Doesn&apos;t restrict access — the login still sees everything above. Just noted on the invite for your own reference.
                        </p>
                      </Fld>
                    )}
                  </>
                ) : (
                  <Fld label="Name">
                    <input style={inp} placeholder="e.g. Yunita" value={form.owner_name}
                      onChange={(e) => setForm({ ...form, owner_name: e.target.value })} />
                  </Fld>
                )}

                <Fld label="Username (optional — user can set their own)">
                  <input style={inp} placeholder="e.g. yunita_owner"
                    value={form.username}
                    onChange={(e) => setForm({ ...form, username: e.target.value })} />
                </Fld>

                {msg && (
                  <div style={{ background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.2)", borderRadius: 9, padding: "10px 14px", color: "#fca5a5", fontSize: 13 }}>
                    {msg}
                  </div>
                )}

                <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
                  <button className="btn-gold" style={{ flex: 1 }} disabled={busy} onClick={createInvite}>
                    {busy ? "Generating…" : "Generate Invite Link"}
                  </button>
                  <button onClick={() => setShowForm(false)}
                    style={{ flex: 1, padding: "9px 0", borderRadius: 10, border: "1px solid rgba(255,255,255,0.1)", background: "transparent", color: "var(--muted)", cursor: "pointer", fontSize: 14 }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>,
        document.body
      )}

      {/* ── Manage Plan modal ── */}
      {planUser && typeof document !== "undefined" && createPortal(
        <div onClick={() => setPlanUser(null)} style={overlay}>
          <div onClick={(e) => e.stopPropagation()} style={modal}>
            <div style={{ display: "grid", gap: 16 }}>
              <div>
                <h3 style={{ margin: 0, color: "#e8edf8" }}>Manage Plan</h3>
                <p style={{ margin: "4px 0 0", fontSize: 13, color: "#7b8db0" }}>
                  {planUser.display_name || planUser.email} · <strong style={{ color: "#c9a227" }}>{planUser.scope_owner}</strong>
                </p>
              </div>

              <Fld label="Plan">
                <Dropdown
                  value={planForm.plan_type}
                  options={PLANS.map((t) => ({ value: t.v, label: t.l }))}
                  placeholder="Select plan"
                  onChange={(v) => {
                    const meta = PLANS.find((t) => t.v === v);
                    setPlanForm({ plan_type: v, days: meta ? meta.days : 30 });
                  }}
                />
              </Fld>

              <Fld label="Days (0 = unlimited · override for custom free days)">
                <input style={inp} type="number" min={0} value={planForm.days}
                  onChange={(e) => setPlanForm({ ...planForm, days: Number(e.target.value) })} />
                <p style={{ margin: "4px 0 0", fontSize: 11.5, color: "#7b8db0" }}>
                  {Number(planForm.days) > 0
                    ? `Countdown starts now — expires ${nowTs != null ? fmtDate(new Date(nowTs + Number(planForm.days) * 86_400_000)) : "—"}.`
                    : "No expiry (unlimited access)."}
                </p>
              </Fld>

              {msg && (
                <div style={{ background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.2)", borderRadius: 9, padding: "10px 14px", color: "#fca5a5", fontSize: 13 }}>
                  {msg}
                </div>
              )}

              <div style={{ display: "flex", gap: 10 }}>
                <button className="btn-gold" style={{ flex: 1 }} disabled={busy} onClick={savePlan}>
                  {busy ? "Saving…" : "Activate"}
                </button>
                <button onClick={() => setPlanUser(null)}
                  style={{ flex: 1, padding: "9px 0", borderRadius: 10, border: "1px solid rgba(255,255,255,0.1)", background: "transparent", color: "var(--muted)", cursor: "pointer" }}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
