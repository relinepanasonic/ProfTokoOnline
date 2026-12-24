"use client";

import { useState } from "react";
import { OPTIONS, type Fee, type Program, type Settings } from "@/lib/priceCalc";
import { Modal } from "./Modal";
import s from "./calc.module.css";

export type ProgramRow = Program & { platform: string; key: string };

const CHOICES: { label: string; hint: string; options: [key: string, text: string][] }[] = [
  { label: "Promo XTRA", hint: "XTRA+ is the higher level", options: [["promo_xtra", "XTRA"], ["promo_xtra_plus", "XTRA+"]] },
  { label: "SPayLater XTRA 0%", hint: "charged by the buyer's instalment length", options: [["spaylater_3", "3 months"], ["spaylater_6", "6 months"]] },
];

// "Which fees apply to this store?" — asked before any price or margin is counted.
export function FeeForm({ fees, programs, platform: p0, jenisToko: j0, settings, onSave, onClose }: {
  fees: Fee[]; programs: ProgramRow[]; platform: string | null; jenisToko: string | null; settings: Settings | null;
  onSave: (platform: string, jenisToko: string, settings: Settings) => Promise<string | null>;
  onClose: () => void;
}) {
  const [platform, setPlatform] = useState(p0 || "");
  const [toko, setToko] = useState(j0 || "");
  const [on, setOn] = useState<Record<string, boolean>>(settings?.on ?? {});
  const [aff, setAff] = useState(String(settings?.affiliate_pct || ""));
  const [roas, setRoas] = useState(String(settings?.ads_roas || ""));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const platforms = Array.from(new Set(fees.map((f) => f.platform))).sort();
  const tokos = Array.from(new Set(fees.filter((f) => f.platform === platform).map((f) => f.jenis_toko || "").filter(Boolean))).sort();
  const options = OPTIONS[platform] ?? [];

  const toggle = (key: string, value: boolean) => setOn({ ...on, [key]: value });

  function rate(key: string, from: "table" | "program"): string {
    if (from === "table") return "rate by category";
    const p = programs.find((x) => x.platform === platform && x.key === key);
    if (!p || (p.pct == null && p.flat_rp == null)) return "rate not filled yet";
    const bits = [];
    if (p.pct != null) bits.push(`${Number(p.pct)}%${p.cap_rp ? `, max Rp ${Number(p.cap_rp).toLocaleString("id-ID")}` : ""}`);
    if (p.flat_rp != null) bits.push(`Rp ${Number(p.flat_rp).toLocaleString("id-ID")} per order`);
    return bits.join(" + ");
  }

  async function save() {
    setBusy(true); setErr("");
    const clean: Record<string, boolean> = {};
    for (const o of options) clean[o.key] = !!on[o.key];
    const msg = await onSave(platform, toko, { on: clean, affiliate_pct: Number(aff) || 0, ads_roas: Number(roas) || 0 });
    setBusy(false);
    if (msg) setErr(msg);
  }

  return (
    <Modal title="Which fees apply to this store?" busy={busy} onClose={onClose}
      footer={<>
        {err && <span className={s.error}>{err}</span>}
        <button className="btn-ghost" onClick={onClose} disabled={busy}>Not now</button>
        <button className="btn-gold" disabled={busy || !platform || !toko} onClick={save}>{busy ? "Counting…" : "Save and count"}</button>
      </>}>
      <p className={s.note}>Switch on the programs this store has joined. Fixed fees and tax are always counted.</p>
      <div className={s.two}>
        <label className={s.field}>Marketplace
          <select value={platform} onChange={(e) => { setPlatform(e.target.value); setToko(""); setOn({}); }}>
            <option value="">Pick one…</option>{platforms.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
        <label className={s.field}>Shop type
          <select value={toko} disabled={!platform} onChange={(e) => setToko(e.target.value)}>
            <option value="">{platform ? "Pick one…" : "Pick a marketplace first"}</option>{tokos.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
      </div>

      {options.map((o) => {
        // Two levels of the same thing are one choice, so both can never be on.
        if (CHOICES.some((c) => c.options.some(([key], i) => i > 0 && key === o.key))) return null;
        const choice = CHOICES.find((c) => c.options[0][0] === o.key && c.options.every(([key]) => options.some((x) => x.key === key)));
        if (!choice) {
          return (
            <label key={o.key} className={s.toggle}>
              <span>{o.label}<small>{rate(o.key, o.from)}</small></span>
              <input type="checkbox" role="switch" checked={!!on[o.key]} onChange={(e) => toggle(o.key, e.target.checked)} />
            </label>
          );
        }
        const picked = choice.options.find(([key]) => on[key])?.[0] ?? "";
        return (
          <div key={choice.label} className={s.toggle}>
            <span>{choice.label}<small>{picked ? rate(picked, options.find((x) => x.key === picked)!.from) : choice.hint}</small></span>
            <div className={s.segment} role="radiogroup" aria-label={choice.label}>
              {[["", "Off"] as [string, string], ...choice.options].map(([key, text]) => (
                <button key={text} type="button" role="radio" aria-checked={picked === key}
                  onClick={() => setOn({ ...on, ...Object.fromEntries(choice.options.map(([k]) => [k, k === key])) })}>{text}</button>
              ))}
            </div>
          </div>
        );
      })}
      {platform && (
        <label className={s.toggle}>
          <span>Affiliate commission<small>your own percentage, leave empty if none</small></span>
          <input className={s.pct} type="text" inputMode="decimal" value={aff} placeholder="%" onChange={(e) => setAff(e.target.value.replace(/[^0-9.]/g, ""))} />
        </label>
      )}
      {platform && (
        <label className={s.toggle}>
          <span>Perkiraan ads ROAS<small>{Number(roas) > 0 ? `ads cost ${(100 / Number(roas)).toFixed(1)}% of the price` : "leave empty to count without ads"}</small></span>
          <input className={s.pct} type="text" inputMode="decimal" value={roas} placeholder="e.g. 10" onChange={(e) => setRoas(e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""))} />
        </label>
      )}
    </Modal>
  );
}
