"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";

// A client's login, shown as its username with a pencil: change the username and/or set a new password in place.
// The server (/api/users PATCH) decides who may change whom.
export default function LoginEditor({ userId, username, fallback, onSaved }: {
  userId: string; username: string | null; fallback?: string; onSaved: () => void;
}) {
  const [supabase] = useState(() => createClient());
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(username ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);

  async function save() {
    const next = name.trim();
    if (!next) { setErr("Username can't be empty"); return; }
    if (password && password.length < 6) { setErr("Password needs at least 6 characters"); return; }
    setBusy(true); setErr("");
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch("/api/users", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${session?.access_token ?? ""}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: userId, ...(next !== username ? { username: next } : {}), ...(password ? { password } : {}) }),
    });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setErr(j.error || "Save failed"); return; }
    setEditing(false); setPassword(""); setDone(true); setTimeout(() => setDone(false), 2000);
    onSaved();
  }

  if (!editing) {
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, maxWidth: "100%" }}>
        <span style={{ color: "#c9a227", fontFamily: "monospace", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {username || fallback || "no username"}
        </span>
        <button type="button" title="Change username or password" onClick={() => { setName(username ?? ""); setPassword(""); setErr(""); setEditing(true); }}
          style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 12, padding: 0 }}>✎ Edit login</button>
        {done && <span style={{ fontSize: 11, color: "#4ade80" }}>✓ Saved</span>}
      </span>
    );
  }
  const field: React.CSSProperties = { width: "100%", boxSizing: "border-box", padding: "6px 9px", borderRadius: 8, border: "1px solid rgba(201,162,39,.3)", background: "rgba(10,22,40,.6)", color: "var(--text)", fontSize: 12.5 };
  const keys = (e: React.KeyboardEvent) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
      <input autoFocus style={field} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={keys} placeholder="Username" autoComplete="off" />
      <input style={field} value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={keys} placeholder="New password (leave empty to keep)" autoComplete="new-password" />
      <div style={{ display: "flex", gap: 6 }}>
        <button type="button" onClick={save} disabled={busy} style={{ padding: "4px 12px", borderRadius: 7, border: "1px solid rgba(34,197,94,.4)", background: "rgba(34,197,94,.15)", color: "#4ade80", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>{busy ? "…" : "Save"}</button>
        <button type="button" onClick={() => setEditing(false)} disabled={busy} style={{ padding: "4px 10px", borderRadius: 7, border: "1px solid var(--line)", background: "none", color: "var(--muted)", fontSize: 12, cursor: "pointer" }}>Cancel</button>
      </div>
      {err && <div style={{ fontSize: 11, color: "#ff9a9a" }}>{err}</div>}
    </div>
  );
}
