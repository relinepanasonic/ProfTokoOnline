import { describe, it, expect } from "vitest";
import { inviteSlug, inviteToken } from "./inviteToken";

describe("invite token", () => {
  it("starts with the brand, safe for a URL", () => {
    expect(inviteSlug("Sari Kue")).toBe("sari-kue");
    expect(inviteSlug("  Studio Blair & Co. ")).toBe("studio-blair-co");
    expect(inviteSlug("Café 88")).toBe("cafe-88");
    expect(inviteSlug("x".repeat(80)).length).toBe(32);
  });
  it("adds a long random part, different every time", () => {
    const a = inviteToken("Arvian"), b = inviteToken("Arvian");
    expect(a).toMatch(/^arvian-[0-9a-f]{24}$/);
    expect(a).not.toBe(b);
    expect(inviteToken("***")).toMatch(/^[0-9a-f]{24}$/);
  });
});
