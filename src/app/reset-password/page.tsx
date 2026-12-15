"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";

// Second half of "Forgot password": the e-mail link lands here. The Supabase browser client turns the link's
// code into a short recovery session by itself; then the user chooses a new password.
export default function ResetPasswordPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [expired, setExpired] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const supabase = createClient();
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" || (event === "SIGNED_IN" && session)) setReady(true);
    });
    // The link may already have been turned into a session before this effect ran.
    supabase.auth.getSession().then(({ data }) => { if (data.session) setReady(true); });
    const t = setTimeout(() => setExpired(true), 6000);
    return () => { sub.subscription.unsubscribe(); clearTimeout(t); };
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 6) { setError("Password must be at least 6 characters"); return; }
    if (password !== confirm) { setError("Passwords do not match"); return; }
    setLoading(true);
    const { error: err } = await createClient().auth.updateUser({ password });
    setLoading(false);
    if (err) { setError(err.message); return; }
    setDone(true);
    setTimeout(() => { router.replace("/"); router.refresh(); }, 1500);
  }

  const fieldStyle: React.CSSProperties = { background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.08)", color: "#e8edf8" };
  const label = "text-[11px] font-medium uppercase tracking-widest";

  return (
    <div className="flex min-h-screen items-center justify-center p-4" style={{ background: "linear-gradient(135deg, #0a1628 0%, #0f2040 50%, #1a3461 100%)" }}>
      <div className="glass relative w-full max-w-xs rounded-2xl p-6" style={{ boxShadow: "0 25px 60px rgba(0,0,0,0.5), 0 0 0 1px rgba(201,162,39,0.1)" }}>
        <div className="mb-5 flex flex-col items-center gap-2">
          <Image src="/logo.png" alt="ProfTokoOnline" width={64} height={64} style={{ objectFit: "contain" }} priority />
          <h1 className="text-lg font-bold tracking-wide" style={{ color: "#e8edf8" }}>New password</h1>
        </div>
        <div style={{ height: 1, background: "linear-gradient(90deg, transparent, rgba(201,162,39,0.3), transparent)", marginBottom: 18 }} />

        {done ? (
          <p className="text-center text-sm" style={{ color: "#e8c84a" }}>✓ Password changed. Signing you in…</p>
        ) : !ready ? (
          expired ? (
            <div className="space-y-3 text-center">
              <p className="text-xs" style={{ color: "#fca5a5" }}>This reset link is invalid or has expired. Open the newest e-mail in the same browser where you asked for it, or ask for a new link.</p>
              <Link href="/login" className="text-xs underline" style={{ color: "#e8c84a" }}>Back to sign in</Link>
            </div>
          ) : (
            <p className="text-center text-xs" style={{ color: "#7b8db0" }}>Checking your link…</p>
          )
        ) : (
          <form onSubmit={onSubmit} className="space-y-3.5">
            <div className="space-y-1.5">
              <label className={label} style={{ color: "#7b8db0" }}>New password</label>
              <input type={showPass ? "text" : "password"} required autoComplete="new-password" autoFocus value={password}
                onChange={(e) => setPassword(e.target.value)} placeholder="at least 6 characters"
                className="w-full rounded-lg px-3.5 py-2 text-sm outline-none" style={fieldStyle} />
            </div>
            <div className="space-y-1.5">
              <label className={label} style={{ color: "#7b8db0" }}>Repeat password</label>
              <input type={showPass ? "text" : "password"} required autoComplete="new-password" value={confirm}
                onChange={(e) => setConfirm(e.target.value)} placeholder="repeat password"
                className="w-full rounded-lg px-3.5 py-2 text-sm outline-none" style={fieldStyle} />
            </div>
            <label className="flex items-center gap-2 text-xs" style={{ color: "#7b8db0" }}>
              <input type="checkbox" checked={showPass} onChange={(e) => setShowPass(e.target.checked)} /> Show password
            </label>
            {error && (
              <div className="rounded-lg px-3.5 py-2 text-xs" style={{ background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.2)", color: "#fca5a5" }}>{error}</div>
            )}
            <button type="submit" disabled={loading} className="w-full rounded-lg py-2.5 text-sm font-semibold tracking-wide"
              style={{ background: loading ? "rgba(201,162,39,0.5)" : "linear-gradient(135deg, #c9a227, #e8c84a)", color: "#0a1628" }}>
              {loading ? "Saving…" : "Save new password"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
