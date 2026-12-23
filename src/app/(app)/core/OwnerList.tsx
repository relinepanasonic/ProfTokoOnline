"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import LoginEditor from "@/components/LoginEditor";

const copyText = (t: string) => { navigator.clipboard.writeText(t).catch(() => {}); };

type Login = { id: string; username: string | null; email: string | null; scope_owner: string | null };
type Invite = { owner_name: string; role: string; token: string; used_at: string | null; expires_at: string | null };

// The Core List "Owner" card with each client's login next to the name: change username / password, copy a pending
// invite link, or invite in one click. No trip to the Users page needed.
export default function OwnerList({ owners, clientId, onRename, onDel }: {
  owners: { id: string; value: string }[]; clientId: string;
  onRename: (oldName: string, newName: string) => Promise<boolean>;
  onDel: (id: string, name: string) => void;
}) {
  const [supabase] = useState(() => createClient());
  const [logins, setLogins] = useState<Login[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [now, setNow] = useState(0); // time of the last load, to tell expired invites apart (0 before loading)
  const [busy, setBusy] = useState("");
  const [copied, setCopied] = useState("");
  const [msg, setMsg] = useState("");
  const [q, setQ] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const auth = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    return { Authorization: `Bearer ${session?.access_token ?? ""}` };
  }, [supabase]);

  const load = useCallback(async () => {
    if (!clientId) return;
    const [{ data }, res] = await Promise.all([
      supabase.from("profiles").select("id,username,email,scope_owner").eq("role", "branch_manager").eq("client_id", clientId),
      fetch("/api/invites", { headers: await auth() }),
    ]);
    setLogins((data as Login[]) || []);
    if (res.ok) setInvites((await res.json()).invites || []);
    setNow(Date.now());
  }, [supabase, clientId, auth]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load, owners.length]);

  const link = (token: string) => `${window.location.origin}/join/${token}`;
  function copy(token: string, owner: string) {
    copyText(link(token));
    setCopied(owner); setTimeout(() => setCopied((c) => (c === owner ? "" : c)), 2000);
  }
  async function invite(owner: string) {
    setBusy(owner); setMsg("");
    const res = await fetch("/api/invites", {
      method: "POST", headers: { ...(await auth()), "Content-Type": "application/json" },
      body: JSON.stringify({ owner_name: owner, role: "branch_manager", client_id: clientId, plan_type: "prof", duration_days: 0, lifetime: true }),
    });
    const j = await res.json().catch(() => ({}));
    setBusy("");
    if (!res.ok) { setMsg(j.error || "Could not create the invite link"); return; }
    copy(j.token, owner);
    load();
  }
  async function saveName(old: string) {
    const next = draft.trim();
    if (!next || next === old) { setRenaming(null); return; }
    setBusy(old);
    const ok = await onRename(old, next);
    setBusy("");
    if (ok) { setRenaming(null); load(); }
  }

  const pending = (owner: string) => invites.find((i) => i.role === "branch_manager" && i.owner_name === owner && !i.used_at && (!i.expires_at || new Date(i.expires_at).getTime() > now));
  const shown = owners.filter((o) => o.value.toLowerCase().includes(q.trim().toLowerCase()));
  const small: React.CSSProperties = { padding: "2px 9px", borderRadius: 7, fontSize: 11, cursor: "pointer", border: "1px solid rgba(201,162,39,.35)", background: "rgba(201,162,39,.1)", color: "#c9a227" };
  const icon: React.CSSProperties = { background: "none", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 14, lineHeight: 1, padding: "0 2px" };

  return (
    <>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search owner…"
        style={{ padding: "7px 10px", borderRadius: 9, border: "1px solid var(--line)", background: "rgba(10,22,40,.6)", color: "var(--text)", fontSize: 12.5, outline: "none" }} />
      {msg && <div style={{ fontSize: 11, color: "#ff9a9a" }}>{msg}</div>}
      <div style={{ maxHeight: 420, overflowY: "auto", display: "flex", flexDirection: "column", gap: 5 }}>
        {shown.map((o) => {
          const mine = logins.filter((l) => l.scope_owner === o.value);
          const inv = pending(o.value);
          return (
            <div key={o.id} style={{ background: "rgba(10,22,40,.55)", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 12px" }}>
              {renaming === o.value ? (
                <div style={{ display: "flex", gap: 6 }}>
                  <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveName(o.value); if (e.key === "Escape") setRenaming(null); }}
                    style={{ flex: 1, minWidth: 0, padding: "5px 8px", borderRadius: 8, border: "1px solid rgba(201,162,39,.3)", background: "rgba(10,22,40,.6)", color: "var(--text)", fontSize: 13 }} />
                  <button type="button" style={small} disabled={busy === o.value} onClick={() => saveName(o.value)}>{busy === o.value ? "…" : "Save"}</button>
                  <button type="button" style={icon} onClick={() => setRenaming(null)}>×</button>
                </div>
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{o.value}</span>
                  <button type="button" title="Rename owner" style={icon} onClick={() => { setDraft(o.value); setRenaming(o.value); }}>✎</button>
                  <button type="button" title="Remove" style={{ ...icon, fontSize: 16 }} onClick={() => { if (confirm(`Remove owner "${o.value}" from the Core List?`)) onDel(o.id, o.value); }}>×</button>
                </div>
              )}
              {now > 0 && (
                <div style={{ marginTop: 5, display: "flex", flexDirection: "column", gap: 4 }}>
                  {mine.map((l) => <LoginEditor key={l.id} userId={l.id} username={l.username} fallback={l.email ?? undefined} onSaved={load} />)}
                  {!mine.length && (
                    <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "var(--muted)" }}>
                      <span style={{ flex: 1 }}>{inv ? "Invited, not signed up yet" : "No login yet"}</span>
                      {inv
                        ? <button type="button" style={small} onClick={() => copy(inv.token, o.value)}>{copied === o.value ? "✓ Copied" : "Copy link"}</button>
                        : <button type="button" style={small} disabled={busy === o.value} onClick={() => invite(o.value)}>{busy === o.value ? "…" : copied === o.value ? "✓ Link copied" : "Invite"}</button>}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {!shown.length && <div style={{ color: "var(--muted)", fontSize: 12, textAlign: "center", padding: 8 }}>No owners</div>}
      </div>
    </>
  );
}
