import { describe, it, expect } from "vitest";
import { previousMonth, resolveMonth, parseMonthKey, weekCompleteness, fileKeyOf, monthlyFileName, type UploadLite } from "./monthlyReport";

describe("previousMonth", () => {
  it("is the month before today, never the current one", () => {
    expect(previousMonth("2026-12-07")).toMatchObject({ year: 2026, month: 11, name: "November", key: "2026-11" });
    expect(previousMonth("2026-03-31")).toMatchObject({ month: 2, name: "Februari", key: "2026-02" });
  });
  it("rolls back over the new year", () => {
    expect(previousMonth("2027-01-02")).toMatchObject({ year: 2026, month: 12, key: "2026-12" });
  });
});

describe("fileKeyOf", () => {
  it("maps the 5 weekly files", () => {
    expect(fileKeyOf("perf")).toBe("perf");
    expect(fileKeyOf("spos")).toBe("spos");
    expect(fileKeyOf("ads")).toBe("ads");
    expect(fileKeyOf("ads_group", "incubation")).toBe("gmv");
    expect(fileKeyOf("ads_group", "hero")).toBe("group");
    expect(fileKeyOf("ads_group", undefined)).toBe("group");
    expect(fileKeyOf("finance")).toBeNull();
    expect(fileKeyOf("orders")).toBeNull();
  });
});

const up = (source: string, week: string, extra: Partial<NonNullable<UploadLite["meta"]>> = {}): UploadLite => ({
  source,
  meta: { store_name: "S", bulan: "November", year: 2026, week, ...extra },
});
const fullWeek = (week: string, start?: string): UploadLite[] => [
  up("perf", week, { tanggal_mulai: start }), up("spos", week, { tanggal_mulai: start }), up("ads", week, { tanggal_mulai: start }),
  up("ads_group", week, { ads_level: "incubation", tanggal_mulai: start }), up("ads_group", week, { ads_level: "regular", tanggal_mulai: start }),
];
const NOV = { year: 2026, month: 11 };

describe("weekCompleteness", () => {
  it("is ready with 4 complete weeks", () => {
    const rows = [...fullWeek("Week 1"), ...fullWeek("Week 2"), ...fullWeek("Week 3"), ...fullWeek("Week 4")];
    const c = weekCompleteness(rows, NOV);
    expect(c).toMatchObject({ done: 4, needed: 4, ready: true });
  });
  it("a 5-week month still needs only 4", () => {
    const rows = [...fullWeek("Week 1"), ...fullWeek("Week 2"), ...fullWeek("Week 3"), ...fullWeek("Week 4"), ...fullWeek("Week 5")];
    expect(weekCompleteness(rows, NOV)).toMatchObject({ done: 5, ready: true });
  });
  it("a week missing one of the 5 files does not count, and says which", () => {
    const w4 = fullWeek("Week 4").filter((r) => r.meta?.ads_level !== "incubation"); // no GMV Auto
    const c = weekCompleteness([...fullWeek("Week 1"), ...fullWeek("Week 2"), ...fullWeek("Week 3"), ...w4], NOV);
    expect(c.done).toBe(3);
    expect(c.ready).toBe(false);
    expect(c.weeks[3]).toMatchObject({ complete: false, missing: ["gmv"] });
  });
  it("Group Ads of any level counts as the Group Ads file, but GMV Auto is separate", () => {
    const rows = [up("perf", "Week 1"), up("spos", "Week 1"), up("ads", "Week 1"), up("ads_group", "Week 1", { ads_level: "hero" })];
    expect(weekCompleteness(rows, NOV).weeks[0].missing).toEqual(["gmv"]);
  });
  it("two group files of the same week do not stand in for each other", () => {
    const rows = [up("perf", "Week 1"), up("spos", "Week 1"), up("ads", "Week 1"), up("ads_group", "Week 1", { ads_level: "hero" }), up("ads_group", "Week 1", { ads_level: "regular" })];
    expect(weekCompleteness(rows, NOV).weeks[0].complete).toBe(false);
  });
  it("a week belongs to the month of its Monday", () => {
    // Uploaded under "Desember Week 1" but starting Monday 30 Nov -> counts for November.
    const rows = fullWeek("Week 1", "2026-11-30").map((r) => ({ ...r, meta: { ...r.meta, bulan: "Desember" } }));
    expect(weekCompleteness(rows, NOV).done).toBe(1);
    expect(weekCompleteness(rows, { year: 2026, month: 12 }).done).toBe(0);
  });
  it("ignores other months, the Baseline, other years and unrelated files", () => {
    const oct = fullWeek("Week 1").map((r) => ({ ...r, meta: { ...r.meta, bulan: "Oktober" } }));
    const base = fullWeek("Baseline (Week 0)").map((r) => ({ ...r, meta: { ...r.meta, bulan: "Baseline" } }));
    const y25 = fullWeek("Week 1").map((r) => ({ ...r, meta: { ...r.meta, year: 2025 } }));
    const fin = [up("finance", "Week 1")];
    expect(weekCompleteness([...oct, ...base, ...y25, ...fin], NOV)).toMatchObject({ done: 0, weeks: [] });
  });
  it("an empty store has 0 of 4", () => {
    expect(weekCompleteness([], NOV)).toMatchObject({ done: 0, needed: 4, ready: false });
  });
});

describe("monthlyFileName", () => {
  it("is Laporan-Bulanan-{store}-{YYYY-MM}.pdf with a safe store part", () => {
    expect(monthlyFileName("onat.hardware", "2026-11")).toBe("Laporan-Bulanan-onat-hardware-2026-11.pdf");
    expect(monthlyFileName("Toko A/B ", "2026-11")).toBe("Laporan-Bulanan-Toko-A-B-2026-11.pdf");
  });
});

describe("resolveMonth", () => {
  it("defaults to the previous month and accepts any finished month", () => {
    expect(resolveMonth("2026-12-07")?.key).toBe("2026-11");
    expect(resolveMonth("2026-12-07", "2026-03")?.name).toBe("Maret");
    expect(resolveMonth("2026-12-07", "2025-12")?.key).toBe("2025-12");
  });
  it("refuses the current month, the future and junk", () => {
    expect(resolveMonth("2026-12-07", "2026-12")).toBeNull();
    expect(resolveMonth("2026-12-07", "2027-01")).toBeNull();
    expect(resolveMonth("2026-12-07", "2026-13")).toBeNull();
    expect(resolveMonth("2026-12-07", "nope")).toBeNull();
    expect(parseMonthKey("2026-00")).toBeNull();
  });
});
