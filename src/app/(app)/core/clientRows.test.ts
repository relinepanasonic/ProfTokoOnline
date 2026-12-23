import { describe, it, expect } from "vitest";
import { buildClientRows } from "./clientRows";

describe("buildClientRows", () => {
  const links = [
    { owner: "Irwan", brand: "Arta", store_name: null },
    { owner: "Irwan", brand: "Arta", store_name: "akstronik" },
    { owner: "Irwan", brand: "Jaya", store_name: "angkasa" },
    { owner: "Lusi", brand: "Amiado", store_name: null },
  ];
  const g = buildClientRows(["Irwan", "Lusi", "Afuk"], ["Arta", "Jaya", "Amiado", "Loose"], ["akstronik", "angkasa", "orphan"], links);

  it("groups stores under their owner, A to Z, not-connected last", () => {
    expect(g.map((x) => x.owner)).toEqual(["Afuk", "Irwan", "Lusi", ""]);
    expect(g[1].rows).toEqual([{ brand: "Arta", store: "akstronik" }, { brand: "Jaya", store: "angkasa" }]);
  });
  it("keeps brands without a store, owners without anything, and unconnected names", () => {
    expect(g[0].rows).toEqual([{ brand: "", store: "" }]);
    expect(g[2].rows).toEqual([{ brand: "Amiado", store: "" }]);
    expect(g[3].rows).toEqual([{ brand: "", store: "orphan" }, { brand: "Loose", store: "" }]);
  });
  it("searches owner, brand and store", () => {
    expect(buildClientRows([], [], [], links, "angkasa").map((x) => x.rows.length)).toEqual([1]);
  });
});
