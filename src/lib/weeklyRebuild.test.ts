import { describe, it, expect, vi, beforeEach } from "vitest";

const rpc = vi.fn();
let uploads: unknown[] = [];
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const b: Record<string, unknown> = {};
    b.select = () => b; b.eq = () => b; b.in = () => b;
    b.like = () => Promise.resolve({ data: uploads, error: null });
    return { from: () => b, rpc };
  },
}));
import { rebuildWeek } from "./weeklyRebuild";

const meta = { year: 2026, bulan: "November", week: "Week 1" };

describe("rebuildWeek", () => {
  beforeEach(() => { rpc.mockReset(); rpc.mockResolvedValue({ error: null }); uploads = [{ meta }, { meta }]; });

  it("refreshes that store's week once: three dashboard sources and the ads rollup", async () => {
    expect(await rebuildWeek("onat.hardware", "2026-11-02", 1000)).toBe("ok");
    expect(rpc.mock.calls.map((c) => c[0] + ":" + (c[1].p_source || ""))).toEqual([
      "refresh_dashboard_rollup_slice:perf", "refresh_dashboard_rollup_slice:spos", "refresh_dashboard_rollup_slice:ads", "refresh_ads_rollup_slice:",
    ]);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_store_name: "onat.hardware", p_year: 2026, p_month: "November", p_week: "Week 1" });
  });
  it("reports a database error", async () => {
    rpc.mockResolvedValue({ error: { message: "boom" } });
    expect(await rebuildWeek("s", "2026-11-02", 1000)).toBe("error");
  });
  it("reports a timeout", async () => {
    rpc.mockReturnValue(new Promise(() => {}));
    expect(await rebuildWeek("s", "2026-11-02", 20)).toBe("timeout");
  });
  it("is ok when there is nothing to rebuild", async () => {
    uploads = [];
    expect(await rebuildWeek("s", "2026-11-02", 1000)).toBe("ok");
    expect(rpc).not.toHaveBeenCalled();
  });
});
