import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const state = {
  user: { id: "u1" } as { id: string } | null,
  profile: { role: "client_admin", display_name: "Vani", email: null } as { role: string; display_name: string | null; email: string | null },
  uploads: [] as unknown[],
};
function from(table: string) {
  const b: Record<string, unknown> = {};
  b.select = () => b; b.eq = () => b; b.in = () => b; b.order = () => b;
  b.single = () => Promise.resolve({ data: state.profile, error: null });
  b.range = () => Promise.resolve({ data: table === "uploads" ? state.uploads : [], error: null });
  return b;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) }, from }),
}));

const up = (store: string, source: string, week: string, level?: string) => ({
  source, meta: { store_name: store, bulan: "November", year: 2026, week, ...(level ? { ads_level: level } : {}) },
});
const full = (store: string, w: string) => [up(store, "perf", w), up(store, "spos", w), up(store, "ads", w), up(store, "ads_group", w, "incubation"), up(store, "ads_group", w, "hero")];
const get = (q = "") => new NextRequest(new URL(`/api/wa/client-monthly/overview${q}`, "http://localhost"));

describe("GET /api/wa/client-monthly/overview", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T05:00:00Z"));
    state.user = { id: "u1" };
    state.profile = { role: "client_admin", display_name: "Vani", email: null };
    state.uploads = [
      ...full("B Store", "Week 1"), ...full("B Store", "Week 2"), ...full("B Store", "Week 3"), ...full("B Store", "Week 4"),
      ...full("A Store", "Week 1"), up("A Store", "perf", "Week 2"), up("A Store", "spos", "Week 2"), up("A Store", "ads", "Week 2"),
    ];
  });
  afterEach(() => vi.useRealTimers());

  it("401 / 403", async () => {
    const { GET } = await import("./route");
    state.user = null;
    expect((await GET(get())).status).toBe(401);
    state.user = { id: "u1" }; state.profile = { role: "branch_manager", display_name: null, email: null };
    expect((await GET(get())).status).toBe(403);
  });

  it("lists stores for the previous month with W1..W5, complete count and ready", async () => {
    const { GET } = await import("./route");
    const d = await (await GET(get())).json();
    expect(d.month.key).toBe("2026-11");
    expect(d.stores.map((s: { store: string }) => s.store)).toEqual(["A Store", "B Store"]);
    const [a, b] = d.stores;
    expect(a).toMatchObject({ done: 1, ready: false });
    expect(a.weeks[1]).toMatchObject({ have: 3, total: 5, missing: ["GMV Auto", "Group Ads"] });
    expect(a.weeks[2]).toMatchObject({ have: 0 });
    expect(b).toMatchObject({ done: 4, ready: true });
    expect(b.weeks[4]).toMatchObject({ have: 0 });
  });

  it("shows the running month (to send its weekly reports) but marks it not finished, and refuses a future month", async () => {
    const { GET } = await import("./route");
    const cur = await GET(get("?month=2026-12"));
    expect(cur.status).toBe(200);
    expect((await cur.json()).month).toMatchObject({ key: "2026-12", finished: false });
    expect((await (await GET(get("?month=2026-11"))).json()).month.finished).toBe(true);
    expect((await GET(get("?month=2027-01"))).status).toBe(400);
  });
});
