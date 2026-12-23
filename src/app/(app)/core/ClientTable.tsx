"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createClient } from "@/lib/supabase/client";
import LoginEditor from "@/components/LoginEditor";
import { buildClientRows, type Kind, type LinkRow } from "./clientRows";

type Login = { id: string; username: string | null; email: string | null; scope_owner: string | null };
type Invite = { owner_name: string; role: string; token: string; used_at: string | null; expires_at: string | null };

const copyText = (t: string) => { navigator.clipboard.writeText(t).catch(() => {}); };

// Core List as one table: Owner → Brand → Store, with the owner's login beside it, and "Add new client" to create
// and connect all of them in one step.
export default function ClientTable({ clientId, owners, brands, stores, links, onRename, onDelete, onChanged }: {
  clientId: string; owners: string[]; brands: string[]; stores: string[]; links: LinkRow[];
  onRename: (kind: Kind, oldName: string, newName: string) => Promise<boolean>;
  onDelete: (kind: Kind, name: string) => Promise<void>;
  onChanged: () => void;
}) {
  const [supabase] = useState(() => createClient());
  const [logins, setLogins] = useState<Login[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [now, setNow] = useState(0); // time of the last load (0 before), to tell expired invites apart
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState("");
  const [copied, setCopied] = useState("");
  const [msg, setMsg] = useState("");
  const [form, setForm] = useState<{ owner: string; brand: string; store: string; invite: boolean } | null>(null);
  const [formErr, setFormErr] = useState("");
  const [saving, setSaving] = useState(false);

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
  useEffect(() => { load(); }, [load, links]);

  const loginsOf = (owner: string) => logins.filter((l) => l.scope_owner === owner);
  const pendingOf = (owner: string) => invites.find((i) => i.role === "branch_manager" && i.owner_name === owner && !i.used_at && (!i.expires_at || new Date(i.expires_at).getTime() > now));

  function copyLink(token: string, owner: string) {
    copyText(`${window.location.origin}/join/${token}`);
    setCopied(owner); setTimeout(() => setCopied((c) => (c === owner ? "" : c)), 2500);
  }
  async function invite(owner: string): Promise<boolean> {
    setBusy(owner); setMsg("");
    const res = await fetch("/api/invites", {
      method: "POST", headers: { ...(await auth()), "Content-Type": "application/json" },
      body: JSON.stringify({ owner_name: owner, role: "branch_manager", client_id: clientId, plan_type: "prof", duration_days: 0, lifetime: true }),
    });
    const j = await res.json().catch(() => ({}));
    setBusy("");
    if (!res.ok) { setMsg("✗ " + (j.error || "Could not create the invite link")); return false; }
    copyLink(j.token, owner);
    load();
    return true;
  }

  // Create whatever is new (owner, brand, store) and connect them.
  async function saveClient() {
    if (!form) return;
    const owner = form.owner.trim(), brand = form.brand.trim(), store = form.store.trim();
    if (!owner) return setFormErr("Owner name is required");
    if (store && !brand) return setFormErr("A store needs a brand");
    const brandOwner = links.find((l) => l.brand === brand && l.owner)?.owner;
    if (brand && brandOwner && brandOwner !== owner) return setFormErr(`Brand "${brand}" already belongs to ${brandOwner}`);
    if (store && links.some((l) => l.store_name === store)) return setFormErr(`Store "${store}" is already connected`);
    setSaving(true); setFormErr("");
    const addName = async (kind: Kind, value: string) => {
      const { error } = await supabase.from("master_data").insert({ client_id: clientId, kind, value });
      if (error && error.code !== "23505") throw new Error(error.message);
    };
    const addLink = async (row: LinkRow) => {
      const { error } = await supabase.from("store_links").insert({ client_id: clientId, ...row });
      if (error && error.code !== "23505") throw new Error(error.message);
    };
    try {
      if (!owners.includes(owner)) await addName("owner", owner);
      if (brand) {
        if (!brands.includes(brand)) await addName("brand", brand);
        if (!links.some((l) => l.brand === brand && l.owner === owner && !l.store_name)) await addLink({ owner, brand, store_name: null });
      }
      if (store) {
        if (!stores.includes(store)) await addName("store", store);
        await addLink({ owner, brand, store_name: store });
      }
    } catch (e) {
      setSaving(false);
      return setFormErr(e instanceof Error ? e.message : "Save failed");
    }
    const wantInvite = form.invite && !loginsOf(owner).length && !pendingOf(owner);
    setSaving(false); setForm(null);
    onChanged();
    if (wantInvite && (await invite(owner))) setMsg(`✓ Added ${owner}. Invite link copied — send it to the client.`);
    else setMsg(`✓ Added ${owner}.`);
  }

  const groups = buildClientRows(owners, brands, stores, links, q);
  const small: React.CSSProperties = { padding: "3px 10px", borderRadius: 7, fontSize: 11.5, cursor: "pointer", border: "1px solid rgba(201,162,39,.35)", background: "rgba(201,162,39,.1)", color: "#c9a227" };
  const field: React.CSSProperties = { width: "100%", boxSizing: "border-box", padding: "9px 12px", borderRadius: 10, border: "1px solid rgba(201,162,39,.25)", background: "rgba(10,22,40,.6)", color: "var(--text)", fontSize: 13, outline: "none" };
  const openForm = (owner = "") => { setFormErr(""); setForm({ owner, brand: "", store: "", invite: true }); };
  const name = (kind: Kind, value: string, strong = false) => (
    <NameCell value={value} strong={strong} onRename={(next) => onRename(kind, value, next)}
      onDelete={async () => { if (confirm(`Remove ${kind} "${value}" from the Core List?`)) await onDelete(kind, value); }} />
  );
  const formOwner = form?.owner.trim() || "";
  const formHasLogin = !!formOwner && (loginsOf(formOwner).length > 0 || !!pendingOf(formOwner));

  return (
    <div className="panel">
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search owner, brand or store…" style={{ ...field, width: 280 }} />
        <span style={{ fontSize: 12, color: "var(--muted)", flex: 1 }}>{owners.length} owners · {brands.length} brands · {stores.length} stores</span>
        <button type="button" className="btn-gold" onClick={() => openForm()}>+ Add new client</button>
      </div>
      {msg && <div style={{ fontSize: 12.5, marginBottom: 10, color: msg.startsWith("✓") ? "#86efac" : "#ff9a9a" }}>{msg}</div>}
      <div className="tbl-wrap">
        <table className="tbl">
          <thead><tr><th>Owner</th><th>Login</th><th>Brand</th><th>Store</th></tr></thead>
          <tbody>
            {groups.map((g) => g.rows.map((r, i) => (
              <tr key={`${g.owner}|${r.brand}|${r.store}|${i}`}>
                {i === 0 && (
                  <td rowSpan={g.rows.length} style={{ verticalAlign: "top" }}>
                    {g.owner ? name("owner", g.owner, true) : <span style={{ color: "var(--muted)" }}>Not connected</span>}
                    {g.owner && <button type="button" style={{ ...small, marginTop: 6 }} onClick={() => openForm(g.owner)}>+ Brand / store</button>}
                  </td>
                )}
                {i === 0 && (
                  <td rowSpan={g.rows.length} style={{ verticalAlign: "top" }}>
                    {!g.owner || !now ? <span style={{ color: "var(--muted)" }}>—</span> : loginsOf(g.owner).length ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
                        {loginsOf(g.owner).map((l) => <LoginEditor key={l.id} userId={l.id} username={l.username} fallback={l.email ?? undefined} onSaved={load} />)}
                      </div>
                    ) : pendingOf(g.owner) ? (
                      <span style={{ display: "inline-flex", gap: 8, alignItems: "center", fontSize: 11.5, color: "var(--muted)" }}>
                        Not signed up yet
                        <button type="button" style={small} onClick={() => copyLink(pendingOf(g.owner)!.token, g.owner)}>{copied === g.owner ? "✓ Copied" : "Copy link"}</button>
                      </span>
                    ) : (
                      <button type="button" style={small} disabled={busy === g.owner} onClick={() => invite(g.owner)}>{busy === g.owner ? "…" : copied === g.owner ? "✓ Link copied" : "Invite"}</button>
                    )}
                  </td>
                )}
                <td>{r.brand ? name("brand", r.brand) : <span style={{ color: "var(--muted)" }}>—</span>}</td>
                <td>{r.store ? name("store", r.store) : <span style={{ color: "var(--muted)" }}>—</span>}</td>
              </tr>
            )))}
            {!groups.length && <tr><td colSpan={4} style={{ textAlign: "center", color: "var(--muted)", padding: 24 }}>Nothing found</td></tr>}
          </tbody>
        </table>
      </div>

      {form && createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.6)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
          onKeyDown={(e) => { if (e.key === "Escape" && !saving) setForm(null); }}>
          <form onSubmit={(e) => { e.preventDefault(); saveClient(); }}
            style={{ background: "#0f1930", border: "1px solid rgba(201,162,39,.3)", borderRadius: 14, padding: 22, width: "min(440px,100%)", display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>Add new client</div>
            <label style={{ fontSize: 12, color: "var(--muted)" }}>Owner *
              <input autoFocus list="cl-owners" style={field} value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} placeholder="Client name" />
            </label>
            <label style={{ fontSize: 12, color: "var(--muted)" }}>Brand
              <input list="cl-brands" style={field} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} placeholder="Brand name" />
            </label>
            <label style={{ fontSize: 12, color: "var(--muted)" }}>Store
              <input style={field} value={form.store} onChange={(e) => setForm({ ...form, store: e.target.value })} placeholder="Shop username, exactly as in the uploads" />
            </label>
            <datalist id="cl-owners">{owners.map((o) => <option key={o} value={o} />)}</datalist>
            <datalist id="cl-brands">{Array.from(new Set(links.filter((l) => l.owner === formOwner && l.brand).map((l) => l.brand as string))).map((b) => <option key={b} value={b} />)}</datalist>
            {formHasLogin
              ? <div style={{ fontSize: 12, color: "var(--muted)" }}>This owner already has a login or a pending invite.</div>
              : <label style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center" }}>
                  <input type="checkbox" checked={form.invite} onChange={(e) => setForm({ ...form, invite: e.target.checked })} />
                  Create the client&apos;s login invite link and copy it
                </label>}
            {formErr && <div style={{ fontSize: 12, color: "#f87171" }}>{formErr}</div>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" disabled={saving} onClick={() => setForm(null)} style={{ padding: "8px 16px", borderRadius: 9, border: "1px solid var(--line)", background: "transparent", color: "#cdd9f0", cursor: "pointer" }}>Cancel</button>
              <button type="submit" className="btn-gold" disabled={saving}>{saving ? "Saving…" : "Add client"}</button>
            </div>
          </form>
        </div>, document.body)}
    </div>
  );
}

/* A name with rename (✎) and remove (×). */
function NameCell({ value, strong, onRename, onDelete }: { value: string; strong?: boolean; onRename: (next: string) => Promise<boolean>; onDelete: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  const icon: React.CSSProperties = { background: "none", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 13, lineHeight: 1, padding: "0 2px" };
  async function save() {
    const next = draft.trim();
    if (!next || next === value) { setEditing(false); return; }
    setBusy(true);
    const ok = await onRename(next);
    setBusy(false);
    if (ok) setEditing(false);
  }
  if (editing) {
    return (
      <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
        <input autoFocus value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }}
          style={{ width: 160, padding: "4px 8px", borderRadius: 8, border: "1px solid rgba(201,162,39,.3)", background: "rgba(10,22,40,.6)", color: "var(--text)", fontSize: 13 }} />
        <button type="button" disabled={busy} onClick={save} style={{ ...icon, color: "#4ade80" }}>{busy ? "…" : "Save"}</button>
        <button type="button" disabled={busy} onClick={() => setEditing(false)} style={icon}>Cancel</button>
      </span>
    );
  }
  return (
    <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
      <span style={{ fontWeight: strong ? 700 : 400 }}>{value}</span>
      <button type="button" title="Rename" style={icon} onClick={() => { setDraft(value); setEditing(true); }}>✎</button>
      <button type="button" title="Remove" style={{ ...icon, fontSize: 15 }} onClick={onDelete}>×</button>
    </span>
  );
}
