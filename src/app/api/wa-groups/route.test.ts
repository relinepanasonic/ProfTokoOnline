import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const KEY = "test-only-erp-key-do-not-use";
const state = { user: { id: "u1" } as { id: string } | null, role: "superadmin" };
function from() {
  const b: Record<string, unknown> = {};
  b.select = () => b; b.eq = () => b;
  b.single = () => Promise.resolve({ data: { role: state.role, display_name: "Vani", email: null }, error: null });
  return b;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) }, from }),
}));
const fetchMock = vi.fn();
const erp = (status: number, body: unknown) => fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));

describe("GET /api/wa-groups", () => {
  beforeEach(() => {
    process.env.ERP_API_KEY = KEY;
    state.user = { id: "u1" }; state.role = "superadmin";
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("401 / 403 and never calls the ERP", async () => {
    const { GET } = await import("./route");
    state.user = null;
    expect((await GET()).status).toBe(401);
    state.user = { id: "u1" }; state.role = "branch_manager";
    expect((await GET()).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for fresh dashboard groups and returns them keyed by store, https links only", async () => {
    erp(200, { rows: [
      { store: "akstronik", client: "AKS", group: "AKS Elektronik - Medan", erpUrl: "https://erp.example/c/1" },
      { store: "amiadoshop", client: "Amiado", group: null, erpUrl: "javascript:alert(1)" },
    ] });
    const { GET } = await import("./route");
    const d = await (await GET()).json();
    expect(d.ok).toBe(true);
    expect(d.groups.akstronik).toEqual({ client: "AKS", group: "AKS Elektronik - Medan", erpUrl: "https://erp.example/c/1" });
    expect(d.groups.amiadoshop).toEqual({ client: "Amiado", group: null, erpUrl: null });
    const [url, init] = fetchMock.mock.calls[0];
    expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({ source: "dashboard", workspace: "", fresh: "1" });
    expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(init.redirect).toBe("manual");
  });

  it.each([[500, {}], [401, {}], [200, { nope: 1 }]])("answers ok:false on a bad ERP reply %i %j", async (status, body) => {
    erp(status as number, body);
    const { GET } = await import("./route");
    expect(await (await GET()).json()).toEqual({ ok: false, groups: {} });
  });

  it("answers ok:false when the ERP is unreachable", async () => {
    fetchMock.mockRejectedValue(new Error("down"));
    const { GET } = await import("./route");
    expect(await (await GET()).json()).toEqual({ ok: false, groups: {} });
  });
});
