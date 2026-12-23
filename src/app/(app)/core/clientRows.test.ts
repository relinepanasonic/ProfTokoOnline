import { describe, it, expect } from "vitest";
import { buildBrandRows } from "./clientRows";

describe("buildBrandRows", () => {
  const links = [
    { owner: "Irwan", brand: "Arta", store_name: null },
    { owner: "Irwan", brand: "Arta", store_name: "akstronik" },
    { owner: "Irwan", brand: "jaya", store_name: "angkasa" },
    { owner: "Lusi", brand: "Amiado", store_name: null },
  ];
  const rows = buildBrandRows(["Irwan", "Lusi", "Afuk"], ["Arta", "jaya", "Amiado", "Loose"], ["akstronik", "angkasa", "orphan"], links);

  it("has one row per brand, A to Z by brand (not by owner)", () => {
    expect(rows.filter((r) => r.brand).map((r) => [r.brand, r.owner])).toEqual([["Amiado", "Lusi"], ["Arta", "Irwan"], ["jaya", "Irwan"], ["Loose", ""]]);
    expect(rows[1].stores).toEqual(["akstronik"]);
  });
  it("puts owners and stores without a brand at the end", () => {
    expect(rows.slice(4).map((r) => r.key)).toEqual(["s:orphan", "o:Afuk"]);
  });
  it("searches brand, owner and store", () => {
    expect(buildBrandRows([], [], [], links, "angkasa").map((r) => r.brand)).toEqual(["jaya"]);
    expect(buildBrandRows([], [], [], links, "irwan").map((r) => r.brand)).toEqual(["Arta", "jaya"]);
  });
});
