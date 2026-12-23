"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createClient } from "@/lib/supabase/client";
import LoginEditor from "@/components/LoginEditor";
import { buildClientRows, type Kind, type LinkRow } from "./clientRows";
import ui from "./core.module.css";

type Login = { id: string; username: string | null; email: string | null; scope_owner: string | null };
type Invite = { id: string; owner_name: string; username: string | null; role: string; token: string; used_at: string | null; expires_at: string | null };
type Mode = "client" | "brand" | "store" | "user";
type Form = { mode: Mode; owner: string; brand: string; store: string; username: string; invite: boolean };

type Status = "active" | "invited" | "none" | "loose";

const copyText = (t: string) => { navigator.clipboard.writeText(t).catch(() => {}); };

// Core List as one directory: a row per owner with their brands and stores and ONE login action. Renaming and
// removing live behind "Edit" so the list stays calm. "Add new client" creates and connects everything in one step.
export default function ClientTable({ clientId, owners, brands, stores, links, onRename, onDelete, onChanged, extraAction }: {
  clientId: string; owners: string[]; brands: string[]; stores: string[]; links: LinkRow[];
  onRename: (kind: Kind, oldName: string, newName: string) => Promise<boolean>;
  onDelete: (kind: Kind, name: string) => Promise<void>;
  onChanged: () => void;
  extraAction?: React.ReactNode;
}) {
  const [filter, setFilter] = useState<Status | "all">("all");
  const [open, setOpen] = useState<string | null>(null); // owner whose row is being edited
  const [supabase] = useState(() => createClient());
  const [logins, setLogins] = useState<Login[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [now, setNow] = useState(0); // time of the last load (0 before), to tell expired invites apart
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState("");
  const [copied, setCopied] = useState("");
  const [msg, setMsg] = useState("");
  const [form, setForm] = useState<Form | null>(null);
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
  const pendingAll = (owner: string) => invites.filter((i) => i.role === "branch_manager" && i.owner_name === owner && !i.used_at && (!i.expires_at || new Date(i.expires_at).getTime() > now));
  const pendingOf = (owner: string) => pendingAll(owner)[0];

  function copyLink(token: string, key: string) {
    copyText(`${window.location.origin}/join/${token}`);
    setCopied(key); setTimeout(() => setCopied((c) => (c === key ? "" : c)), 2500);
  }
  // One invite = one person's username. An owner can have several (owner, admin, accounting…).
  async function invite(owner: string, username = ""): Promise<boolean> {
    setBusy(owner); setMsg("");
    const res = await fetch("/api/invites", {
      method: "POST", headers: { ...(await auth()), "Content-Type": "application/json" },
      body: JSON.stringify({ owner_name: owner, role: "branch_manager", client_id: clientId, username: username || null, plan_type: "prof", duration_days: 0, lifetime: true }),
    });
    const j = await res.json().catch(() => ({}));
    setBusy("");
    if (!res.ok) { setMsg("✗ " + (j.error || "Could not create the invite link")); return false; }
    copyLink(j.token, owner);
    load();
    return true;
  }
  async function revoke(i: Invite) {
    if (!confirm("Cancel this invite link? It stops working.")) return;
    const res = await fetch("/api/invites", { method: "DELETE", headers: { ...(await auth()), "Content-Type": "application/json" }, body: JSON.stringify({ id: i.id }) });
    if (!res.ok) setMsg("✗ Could not cancel the invite");
    load();
  }
  async function removeLogin(l: Login) {
    if (!confirm(`Remove the login "${l.username || l.email}"? That person can no longer sign in.`)) return;
    const res = await fetch("/api/users", { method: "DELETE", headers: { ...(await auth()), "Content-Type": "application/json" }, body: JSON.stringify({ id: l.id }) });
    if (!res.ok) setMsg("✗ " + ((await res.json().catch(() => ({}))).error || "Could not remove the login"));
    load();
  }

  // Create whatever is new (owner, brand, store) and connect them.
  async function saveClient() {
    if (!form) return;
    const owner = form.owner.trim(), brand = form.brand.trim(), store = form.store.trim();
    if (!owner) return setFormErr("Owner name is required");
    if (form.mode === "user") {
      const username = form.username.trim();
      if (username && !/^[a-zA-Z0-9_.-]+$/.test(username)) return setFormErr("Username may only contain letters, numbers, _ . and -");
      setSaving(true); setFormErr("");
      const ok = await invite(owner, username);
      setSaving(false);
      if (ok) { setForm(null); setMsg("✓ Invite link copied. Send it to the person who will use this username."); }
      else setFormErr("Could not create the invite link");
      return;
    }
    if (form.mode === "brand" && !brand) return setFormErr("Brand name is required");
    if (form.mode === "store" && (!brand || !store)) return setFormErr("Choose a brand and type the store name");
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
    const wantInvite = form.mode === "client" && form.invite && !loginsOf(owner).length && !pendingOf(owner);
    setSaving(false); setForm(null);
    onChanged();
    if (wantInvite && (await invite(owner))) setMsg(`✓ Added ${owner}. Invite link copied — send it to the client.`);
    else setMsg(`✓ Added ${form.mode === "client" ? owner : form.mode === "brand" ? brand : store}.`);
  }

  const statusOf = (owner: string): Status => (!owner ? "loose" : loginsOf(owner).length ? "active" : pendingOf(owner) ? "invited" : "none");
  const all = buildClientRows(owners, brands, stores, links, q);
  const count = (f: Status | "all") => (f === "all" ? all.filter((g) => g.owner).length : all.filter((g) => statusOf(g.owner) === f).length);
  const groups = filter === "all" ? all : all.filter((g) => statusOf(g.owner) === filter);
  const filters: [Status | "all", string][] = [["all", "All clients"], ["none", "No login"], ["invited", "Invited"], ["active", "Has login"], ["loose", "Not connected"]];
  const openForm = (mode: Mode, owner = "") => { setFormErr(""); setForm({ mode, owner, brand: "", store: "", username: "", invite: true }); };
  const name = (kind: Kind, value: string) => (
    <NameCell value={value} onRename={(next) => onRename(kind, value, next)}
      onDelete={async () => { if (confirm(`Remove ${kind} "${value}" from the Core List?`)) await onDelete(kind, value); }} />
  );
  const field: React.CSSProperties = { width: "100%", boxSizing: "border-box", padding: "9px 12px", borderRadius: 10, border: "1px solid rgba(201,162,39,.25)", background: "rgba(10,22,40,.6)", color: "var(--text)", fontSize: 13, outline: "none" };
  const formOwner = form?.owner.trim() || "";
  const formHasLogin = !!formOwner && (loginsOf(formOwner).length > 0 || !!pendingOf(formOwner));
  const ownerBrands = Array.from(new Set(links.filter((l) => l.owner === formOwner && l.brand).map((l) => l.brand as string))).sort();
  const titles: Record<Mode, string> = { client: "Add new client", brand: `Add a brand for ${formOwner}`, store: `Add a store for ${formOwner}`, user: `Add a username for ${formOwner}` };

  return (
    <div className="panel">
      <div className={ui.toolbar}>
        <input className={ui.search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search owner, brand or store" aria-label="Search owner, brand or store" />
        <div className={ui.toolbarActions}>
          {extraAction}
          <button type="button" className="btn-gold" onClick={() => openForm("client")}>+ Add new client</button>
        </div>
      </div>
      <div className={ui.filters} role="group" aria-label="Show">
        {filters.map(([key, label]) => (
          <button key={key} type="button" className={ui.filter} aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {label} <span>{now || key === "all" || key === "loose" ? count(key) : "…"}</span>
          </button>
        ))}
      </div>
      {msg && <div role="status" className={msg.startsWith("✓") ? ui.ok : ui.err}>{msg}</div>}

      <div className={ui.head} aria-hidden="true"><span>Client</span><span>Username</span><span>Brand</span><span>Store</span><span /></div>
      <ul className={ui.list}>
        {groups.map((g) => {
          const status = statusOf(g.owner);
          const editing = open === g.owner;
          const mine = g.owner ? loginsOf(g.owner) : [];
          const waiting = g.owner ? pendingAll(g.owner) : [];
          return (
            <li key={g.owner || "_loose"} className={editing ? `${ui.row} ${ui.rowOpen}` : ui.row}>
              <div className={ui.who}>
                <div className={ui.owner}>{g.owner || "Not connected"}</div>
                <div className={ui.status} data-status={now ? status : "loading"}>
                  {!g.owner ? "No owner yet" : !now ? "Checking login…" : status === "active" ? "Can sign in" : status === "invited" ? "Invited, not signed up" : "No login"}
                </div>
              </div>

              <ul className={ui.users}>
                {mine.map((l) => <li key={l.id}>{l.username || l.email}</li>)}
                {waiting.map((i) => (
                  <li key={i.id} className={ui.waiting}>
                    {i.username || "Invite"} (waiting) <CopyIcon done={copied === i.id} onClick={() => copyLink(i.token, i.id)} />
                  </li>
                ))}
                {!mine.length && !waiting.length && <li className={ui.store}>—</li>}
              </ul>

              <ul className={ui.shops}>
                {g.rows.filter((r) => r.brand || r.store).map((r) => (
                  <li key={`${r.brand}|${r.store}`}>
                    <span className={ui.brand}>{r.brand || "No brand"}</span>
                    <span className={ui.store}>{r.store || "No store yet"}</span>
                  </li>
                ))}
                {!g.rows.some((r) => r.brand || r.store) && <li><span className={ui.store}>No brand or store yet</span></li>}
              </ul>

              <div className={ui.actions}>
                {g.owner && now > 0 && (
                  <button type="button" className={ui.primary} disabled={busy === g.owner} onClick={() => invite(g.owner)}>
                    {busy === g.owner ? "Creating…" : copied === g.owner ? "✓ Link copied" : "Invite"}
                  </button>
                )}
                <button type="button" className={ui.ghost} aria-expanded={editing} onClick={() => setOpen(editing ? null : g.owner)}>{editing ? "Done" : "Edit"}</button>
              </div>

              {editing && (
                <div className={ui.editor}>
                  <section>{g.owner && name("owner", g.owner)}</section>
                  <section>
                    {mine.map((l) => (
                      <div key={l.id} className={ui.login}>
                        <LoginEditor userId={l.id} username={l.username} fallback={l.email ?? undefined} onSaved={load} />
                        <button type="button" className={ui.x} title="Remove this login" onClick={() => removeLogin(l)}>×</button>
                      </div>
                    ))}
                    {waiting.map((i) => (
                      <div key={i.id} className={ui.login}>
                        <span className={ui.waiting}>{i.username || "Invite"} (waiting)</span>
                        <CopyIcon done={copied === i.id} onClick={() => copyLink(i.token, i.id)} />
                        <button type="button" className={ui.x} title="Cancel this invite" onClick={() => revoke(i)}>×</button>
                      </div>
                    ))}
                    {g.owner && <button type="button" className={`${ui.ghost} ${ui.add}`} onClick={() => openForm("user", g.owner)}>+ Add username</button>}
                  </section>
                  <section>
                    {Array.from(new Set(g.rows.map((r) => r.brand).filter(Boolean))).map((b) => <div key={b}>{name("brand", b)}</div>)}
                    {g.owner && <button type="button" className={`${ui.ghost} ${ui.add}`} onClick={() => openForm("brand", g.owner)}>+ Add brand</button>}
                  </section>
                  <section>
                    {g.rows.filter((r) => r.store).map((r) => <div key={r.store}>{name("store", r.store)}</div>)}
                    {g.owner && <button type="button" className={`${ui.ghost} ${ui.add}`} onClick={() => openForm("store", g.owner)}>+ Add store</button>}
                  </section>
                </div>
              )}
            </li>
          );
        })}
        {!groups.length && <li className={ui.empty}>Nothing here. Change the filter or the search, or add a new client.</li>}
      </ul>

      {form && createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.6)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
          onKeyDown={(e) => { if (e.key === "Escape" && !saving) setForm(null); }}>
          <form onSubmit={(e) => { e.preventDefault(); saveClient(); }}
            style={{ background: "#0f1930", border: "1px solid rgba(201,162,39,.3)", borderRadius: 14, padding: 22, width: "min(440px,100%)", display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>{titles[form.mode]}</div>
            {form.mode === "client" && (
              <label style={{ fontSize: 12, color: "var(--muted)" }}>Owner *
                <input autoFocus list="cl-owners" style={field} value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} placeholder="Client name" />
              </label>
            )}
            {(form.mode === "client" || form.mode === "brand") && (
              <label style={{ fontSize: 12, color: "var(--muted)" }}>Brand{form.mode === "brand" ? " *" : ""}
                <input autoFocus={form.mode === "brand"} list="cl-brands" style={field} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} placeholder="Brand name" />
              </label>
            )}
            {form.mode === "store" && (
              <label style={{ fontSize: 12, color: "var(--muted)" }}>Brand *
                <select autoFocus style={field} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })}>
                  <option value="">{ownerBrands.length ? "Choose a brand" : "Add a brand first"}</option>
                  {ownerBrands.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </label>
            )}
            {(form.mode === "client" || form.mode === "store") && (
              <label style={{ fontSize: 12, color: "var(--muted)" }}>Store{form.mode === "store" ? " *" : ""}
                <input style={field} value={form.store} onChange={(e) => setForm({ ...form, store: e.target.value })} placeholder="Shop username, exactly as in the uploads" />
              </label>
            )}
            {form.mode === "user" && (
              <>
                <label style={{ fontSize: 12, color: "var(--muted)" }}>Username (optional)
                  <input autoFocus style={field} value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder="e.g. hengky_admin" autoComplete="off" />
                </label>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>You get a link to send. The person opens it and sets their own e-mail and password. They see all of {formOwner}&apos;s brands and stores.</div>
              </>
            )}
            <datalist id="cl-owners">{owners.map((o) => <option key={o} value={o} />)}</datalist>
            <datalist id="cl-brands">{ownerBrands.map((b) => <option key={b} value={b} />)}</datalist>
            {form.mode === "client" && (formHasLogin
              ? <div style={{ fontSize: 12, color: "var(--muted)" }}>This owner already has a login or a pending invite.</div>
              : <label style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center" }}>
                  <input type="checkbox" checked={form.invite} onChange={(e) => setForm({ ...form, invite: e.target.checked })} />
                  Create the client&apos;s login invite link and copy it
                </label>)}
            {formErr && <div style={{ fontSize: 12, color: "#f87171" }}>{formErr}</div>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" disabled={saving} onClick={() => setForm(null)} style={{ padding: "8px 16px", borderRadius: 9, border: "1px solid var(--line)", background: "transparent", color: "#cdd9f0", cursor: "pointer" }}>Cancel</button>
              <button type="submit" className="btn-gold" disabled={saving}>{saving ? "Saving…" : form.mode === "user" ? "Create invite link" : form.mode === "client" ? "Add client" : "Add"}</button>
            </div>
          </form>
        </div>, document.body)}
    </div>
  );
}

/* Small "copy the invite link" icon that sits beside a waiting username. */
function CopyIcon({ done, onClick }: { done: boolean; onClick: () => void }) {
  return (
    <button type="button" className={ui.link} title={done ? "Link copied" : "Copy invite link"} aria-label={done ? "Link copied" : "Copy invite link"} onClick={onClick}>
      {done ? "✓" : (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" />
        </svg>
      )}
    </button>
  );
}

/* A name with rename (✎) and remove (×). */
function NameCell({ value, onRename, onDelete }: { value: string; onRename: (next: string) => Promise<boolean>; onDelete: () => void }) {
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
      <span>{value}</span>
      <button type="button" title="Rename" style={icon} onClick={() => { setDraft(value); setEditing(true); }}>✎</button>
      <button type="button" title="Remove" style={{ ...icon, fontSize: 15 }} onClick={onDelete}>×</button>
    </span>
  );
}
