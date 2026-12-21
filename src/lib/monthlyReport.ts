// Rules behind the admin's "Finish all report" (monthly client report) button.
//
// Stages: weekly files (5 per week) -> weekly report sent -> month finished (the PREVIOUS month) ->
// Finish all report -> sent to Oli. This file holds the pure parts: which month is offered, and how many
// weeks of it have all 5 files for a store.

export const MONTHS_ID = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

/** A month with 5 weeks still needs only 4 complete weeks. */
export const WEEKS_NEEDED = 4;
/** The PDF must stay under this (the ERP and the host body limit are tight). */
export const MAX_PDF_BYTES = 3.5 * 1024 * 1024;

export type MonthRef = { year: number; month: number; name: string; key: string };

/** The previous calendar month of `today` (YYYY-MM-DD, Asia/Jakarta). Never the current month. */
export function previousMonth(today: string): MonthRef {
  const [y, m] = today.split("-").map(Number);
  const year = m === 1 ? y - 1 : y;
  const month = m === 1 ? 12 : m - 1;
  return { year, month, name: MONTHS_ID[month - 1], key: `${year}-${String(month).padStart(2, "0")}` };
}

/** "2026-11" -> MonthRef, or null when malformed. */
export function parseMonthKey(key: string | null | undefined): MonthRef | null {
  const m = /^(\d{4})-(\d{2})$/.exec(key || "");
  if (!m) return null;
  const year = Number(m[1]), month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return { year, month, name: MONTHS_ID[month - 1], key: `${year}-${m[2]}` };
}

/** The month asked for (default: the previous one). Only FINISHED months are valid: never the current or a future month. */
export function resolveMonth(today: string, key?: string | null, allowCurrent = false): MonthRef | null {
  if (!key) return previousMonth(today);
  const ref = parseMonthKey(key);
  if (!ref) return null;
  const cur = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7));
  return ref.year * 12 + ref.month < cur + (allowCurrent ? 1 : 0) ? ref : null;
}

export const FILE_KEYS = ["perf", "spos", "ads", "gmv", "group"] as const;
export type FileKey = (typeof FILE_KEYS)[number];
export const FILE_LABEL: Record<FileKey, string> = {
  perf: "Performa", spos: "SPOS", ads: "Ads", gmv: "GMV Auto", group: "Group Ads",
};

/** Which of the 5 weekly files an uploads row is. GMV Auto = ads_group at level "incubation"; every other ads_group file is Group Ads. */
export function fileKeyOf(source: string, adsLevel?: string | null): FileKey | null {
  if (source === "perf") return "perf";
  if (source === "spos") return "spos";
  if (source === "ads") return "ads";
  if (source === "ads_group") return adsLevel === "incubation" ? "gmv" : "group";
  return null;
}

export type UploadLite = {
  source: string;
  meta: { store_name?: string; bulan?: string; week?: string; year?: number | string; tanggal_mulai?: string; ads_level?: string } | null;
};

export type WeekStatus = { week: string; no: number; start: string | null; have: FileKey[]; missing: FileKey[]; complete: boolean };
export type Completeness = { weeks: WeekStatus[]; done: number; needed: number; ready: boolean };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Weeks of `target` for ONE store, with which of the 5 files each has. A week is keyed like the weekly
 * ERP feed keys it (year + bulan + week label); it belongs to the month of its Monday (tanggal_mulai),
 * or, for an old upload without dates, to the month it was uploaded under. The "Baseline" is not a week.
 */
export function weekCompleteness(rows: UploadLite[], target: { year: number; month: number }): Completeness {
  type G = { week: string; start: string | null; year: number; bulan: string; have: Set<FileKey> };
  const groups = new Map<string, G>();
  for (const u of rows) {
    const key = fileKeyOf(u.source, u.meta?.ads_level);
    const bulan = u.meta?.bulan || "";
    const week = u.meta?.week || "";
    const year = Number(u.meta?.year);
    if (!key || !bulan || !week || !Number.isFinite(year) || bulan.trim().toLowerCase() === "baseline") continue;
    const gk = `${year}|${bulan}|${week}`;
    let g = groups.get(gk);
    if (!g) { g = { week, start: null, year, bulan, have: new Set() }; groups.set(gk, g); }
    g.have.add(key);
    const s = (u.meta?.tanggal_mulai || "").slice(0, 10);
    if (DATE_RE.test(s) && (!g.start || s > g.start)) g.start = s;
  }

  const inMonth = Array.from(groups.values()).filter((g) => {
    let y = g.year, m = MONTHS_ID.indexOf(g.bulan) + 1;
    if (g.start) { y = Number(g.start.slice(0, 4)); m = Number(g.start.slice(5, 7)); }
    return y === target.year && m === target.month;
  });
  // A store that runs no Group Ads (no Group Ads file in any week of the month) is complete with the other 4 files.
  const needed = inMonth.some((g) => g.have.has("group")) ? FILE_KEYS : FILE_KEYS.filter((k) => k !== "group");
  const weeks: WeekStatus[] = [];
  for (const g of inMonth) {
    const have = needed.filter((k) => g.have.has(k));
    const missing = needed.filter((k) => !g.have.has(k));
    weeks.push({ week: g.week, no: Number(/\d+/.exec(g.week)?.[0] || 0), start: g.start, have, missing, complete: missing.length === 0 });
  }
  weeks.sort((a, b) => (a.start || a.week).localeCompare(b.start || b.week));
  const done = weeks.filter((w) => w.complete).length;
  return { weeks, done, needed: WEEKS_NEEDED, ready: done >= WEEKS_NEEDED };
}

/** File name the ERP receives: Laporan-Bulanan-{store}-{YYYY-MM}.pdf */
export function monthlyFileName(store: string, monthKey: string): string {
  const s = store.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "Store";
  return `Laporan-Bulanan-${s}-${monthKey}.pdf`;
}

/** Indonesian "10 Nov 2026" style date for the Sent state. */
export function sentOnLabel(iso: string | undefined): string {
  if (!iso) return "an earlier date";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "an earlier date";
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Jakarta" }).format(d);
}
