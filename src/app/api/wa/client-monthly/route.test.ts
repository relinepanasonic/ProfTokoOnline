import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const KEY = "test-only-erp-key-do-not-use";
const state = {
  user: { id: "u1" } as { id: string } | null,
  profile: { role: "client_admin", display_name: "Vani", email: "vani@example.com" } as { role: string; display_name: string | null; email: string | null } | null,
  storeKnown: true,
  uploads: [] as unknown[],
};

function from(table: string) {
  const b: Record<string, unknown> = {};
  b.select = () => b;
  b.eq = () => b;
  b.in = () => b;
  b.order = () => b;
  b.single = () => Promise.resolve({ data: state.profile, error: null });
  b.limit = () => Promise.resolve({ data: state.storeKnown ? [{ store_name: "onat.hardware" }] : [], error: null });
  b.range = () => Promise.resolve({ data: table === "uploads" ? state.uploads : [], error: null });
  return b;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) }, from }),
}));

const fetchMock = vi.fn();
const erp = (status: number, body?: unknown) =>
  fetchMock.mockResolvedValue(new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

// "Today" is 2026-12-07 (Jakarta), so the previous month is November 2026.
const up = (source: string, week: string, level?: string) => ({
  source, meta: { store_name: "onat.hardware", bulan: "November", year: 2026, week, ...(level ? { ads_level: level } : {}) },
});
const fullWeek = (w: string) => [up("perf", w), up("spos", w), up("ads", w), up("ads_group", w, "incubation"), up("ads_group", w, "regular")];
const FOUR = [...fullWeek("Week 1"), ...fullWeek("Week 2"), ...fullWeek("Week 3"), ...fullWeek("Week 4")];

const PDF = () => new File([new TextEncoder().encode("%PDF-1.7\n...")], "x.pdf", { type: "application/pdf" });
function postForm(fields: Record<string, string>, file: File | null = PDF()) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append("file", file);
  return new NextRequest(new URL("/api/wa/client-monthly", "http://localhost"), { method: "POST", body: fd });
}
const okFields = { store: "onat.hardware", month: "2026-11" };
const getReq = (store = "onat.hardware") => new NextRequest(new URL(`/api/wa/client-monthly?store=${encodeURIComponent(store)}`, "http://localhost"));

describe("/api/wa/client-monthly", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T05:00:00Z"));
    process.env.ERP_API_KEY = KEY;
    state.user = { id: "u1" };
    state.profile = { role: "client_admin", display_name: "Vani", email: "vani@example.com" };
    state.storeKnown = true;
    state.uploads = FOUR;
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  describe("GET status", () => {
    it("401 without a session, 403 for non-staff, 400 for an unknown store; the ERP is never called", async () => {
      const { GET } = await import("./route");
      state.user = null;
      expect((await GET(getReq())).status).toBe(401);
      state.user = { id: "u1" }; state.profile = { role: "branch_manager", display_name: null, email: null };
      expect((await GET(getReq())).status).toBe(403);
      state.profile = { role: "client_admin", display_name: null, email: null }; state.storeKnown = false;
      expect((await GET(getReq())).status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("returns weeks done, ready, and the ERP status; asks the ERP with the Bearer key and the documented query", async () => {
      erp(200, { group: "Onat x Prof Toko", status: "not_sent", sentAt: null, canSend: true });
      const { GET } = await import("./route");
      const res = await GET(getReq());
      const d = await res.json();
      expect(res.status).toBe(200);
      expect(d.month).toEqual({ key: "2026-11", name: "November", year: 2026 });
      expect(d.weeks).toMatchObject({ done: 4, needed: 4 });
      expect(d.ready).toBe(true);
      expect(d.erp).toEqual({ group: "Onat x Prof Toko", status: "not_sent", sentAt: null, canSend: true });
      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toContain("/api/v1/erp/wa/client-monthly?");
      const u = new URL(String(url));
      expect(Object.fromEntries(u.searchParams)).toEqual({ source: "dashboard", store: "onat.hardware", workspace: "", month: "2026-11" });
      expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
    });

    it("takes ?month= for a finished month and refuses the current one", async () => {
      erp(200, { group: "G", status: "not_sent", sentAt: null, canSend: true });
      const { GET } = await import("./route");
      const ok = await GET(new NextRequest(new URL("/api/wa/client-monthly?store=onat.hardware&month=2026-10", "http://localhost")));
      expect(ok.status).toBe(200);
      expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get("month")).toBe("2026-10");
      const bad = await GET(new NextRequest(new URL("/api/wa/client-monthly?store=onat.hardware&month=2026-12", "http://localhost")));
      expect(bad.status).toBe(400);
    });

    it("not ready with 2 weeks", async () => {
      state.uploads = [...fullWeek("Week 1"), ...fullWeek("Week 2")];
      erp(200, { group: null, status: "not_sent", sentAt: null, canSend: false });
      const { GET } = await import("./route");
      const d = await (await GET(getReq())).json();
      expect(d.ready).toBe(false);
      expect(d.weeks.done).toBe(2);
      expect(d.erp.canSend).toBe(false);
    });

    it("still answers (weeks only) when the ERP fails", async () => {
      fetchMock.mockRejectedValue(new Error("down"));
      const { GET } = await import("./route");
      const d = await (await GET(getReq())).json();
      expect(d.ready).toBe(true);
      expect(d.erp).toBeNull();
      expect(d.erpError).toMatch(/reach the ERP/);
    });

    it("passes on only the documented ERP fields", async () => {
      erp(200, { group: "G", status: "sent", sentAt: "2026-12-02T03:00:00Z", canSend: true, secret: "x" });
      const { GET } = await import("./route");
      const d = await (await GET(getReq())).json();
      expect(d.erp).toEqual({ group: "G", status: "sent", sentAt: "2026-12-02T03:00:00Z", canSend: true });
    });
  });

  describe("POST send", () => {
    it("401/403 and never calls the ERP", async () => {
      const { POST } = await import("./route");
      state.user = null;
      expect((await POST(postForm(okFields))).status).toBe(401);
      state.user = { id: "u1" }; state.profile = { role: "branch_manager", display_name: null, email: null };
      expect((await POST(postForm(okFields))).status).toBe(403);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("rejects the current month, a missing/empty/non-PDF file and an unknown store", async () => {
      const { POST } = await import("./route");
      expect((await POST(postForm({ ...okFields, month: "2026-12" }))).status).toBe(400);
      expect((await POST(postForm(okFields, null))).status).toBe(400);
      expect((await POST(postForm(okFields, new File([], "e.pdf")))).status).toBe(400);
      expect((await POST(postForm(okFields, new File(["not a pdf"], "e.pdf")))).status).toBe(400);
      state.storeKnown = false;
      expect((await POST(postForm(okFields))).status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("413 for a file over 3.5 MB", async () => {
      const big = new File([new Uint8Array(3.6 * 1024 * 1024).fill(65)], "b.pdf");
      const { POST } = await import("./route");
      expect((await POST(postForm(okFields, big))).status).toBe(413);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("409 not_ready when fewer than 4 weeks have all 5 files", async () => {
      state.uploads = [...fullWeek("Week 1"), ...fullWeek("Week 2")];
      const { POST } = await import("./route");
      const res = await POST(postForm(okFields));
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe("not_ready");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends exactly the documented multipart fields with the Bearer key", async () => {
      erp(200, { ok: true, sent: true, group: "Onat x Prof Toko" });
      const { POST } = await import("./route");
      const res = await POST(postForm({ ...okFields, evil: "x" }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, sent: true, group: "Onat x Prof Toko" });
      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toBe("https://erp.profesoronline.id/api/v1/erp/wa/client-monthly");
      expect(init.method).toBe("POST");
      expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
      expect(init.redirect).toBe("manual");
      const sent = init.body as FormData;
      expect([...sent.keys()].sort()).toEqual(["file", "month", "sentBy", "source", "store", "workspace"]);
      expect(sent.get("source")).toBe("dashboard");
      expect(sent.get("store")).toBe("onat.hardware");
      expect(sent.get("workspace")).toBe("");
      expect(sent.get("month")).toBe("2026-11");
      expect(sent.get("sentBy")).toBe("Vani");
      expect((sent.get("file") as File).name).toBe("Laporan-Bulanan-onat-hardware-2026-11.pdf");
    });

    it("adds resend=1 only for Send again", async () => {
      erp(200, { ok: true, sent: true });
      const { POST } = await import("./route");
      await POST(postForm({ ...okFields, resend: "1" }));
      expect((fetchMock.mock.calls[0][1].body as FormData).get("resend")).toBe("1");
    });

    it.each([
      [409, { error: "no_group" }, "no_group"],
      [409, { error: "already_sent", sentAt: "2026-12-02T03:00:00Z" }, "already_sent"],
      [409, { error: "pdf_off" }, "pdf_off"],
      [413, { message: "too big" }, "too_large"],
      [400, { message: "bad month" }, "bad_request"],
      [502, { message: "wa said no" }, "send_failed"],
      [401, undefined, "erp_auth"],
    ])("maps ERP %i %j to %s", async (status, body, code) => {
      erp(status as number, body);
      const { POST } = await import("./route");
      const res = await POST(postForm(okFields));
      const d = await res.json();
      expect(d.error).toBe(code);
      expect(res.status).toBe(status === 401 ? 502 : status);
    });

    it("never retries: one ERP call even when it fails", async () => {
      erp(502, { message: "x" });
      const { POST } = await import("./route");
      await POST(postForm(okFields));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("502 erp_unreachable when the ERP cannot be reached", async () => {
      fetchMock.mockRejectedValue(new Error("down"));
      const { POST } = await import("./route");
      const res = await POST(postForm(okFields));
      expect(res.status).toBe(502);
      expect((await res.json()).error).toBe("erp_unreachable");
    });
  });
});
