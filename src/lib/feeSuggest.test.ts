import { describe, it, expect } from "vitest";
import { suggestTypes, splitTypes, words } from "./feeSuggest";

const R = "Regular | Star | Star+";
const FEES = [
  { platform: "Shopee", jenis_toko: R, category: "Electronic", sub_category: "Peralatan Listrik Besar", jenis_product: "Water Heater, Kipas Angin, Kulkas" },
  { platform: "Shopee", jenis_toko: "Shopee Mall", category: "Electronic", sub_category: "Peralatan Listrik Besar", jenis_product: "Water Heater, Kipas Angin, Kulkas" },
  { platform: "Shopee", jenis_toko: R, category: "Perlengkapan Rumah", sub_category: "Dekorasi", jenis_product: "Bunga" },
  { platform: "Shopee", jenis_toko: R, category: "Perlengkapan Rumah", sub_category: "Alat Tulis", jenis_product: "Pulpen & Pensil, Buku Tulis" },
  { platform: "Tiktok Tokped", jenis_toko: "Tiktok Regular", category: "Elektronik", sub_category: "Kipas", jenis_product: "Kipas Angin" },
];

describe("splitTypes / words", () => {
  it("splits on commas and drops tiny parts", () => {
    expect(splitTypes("Water Heater, Kipas Angin,  ,Ab")).toEqual(["Water Heater", "Kipas Angin"]);
  });
  it("lowercases and keeps digits", () => { expect(words("Kipas Angin 16-inch!")).toEqual(["kipas", "angin", "16", "inch"]); });
});

describe("suggestTypes", () => {
  it("finds the fee row whose product type is inside the typed name, with its category and sub category", () => {
    const s = suggestTypes(FEES, "Kipas angin meja 16 inch", "Shopee", R);
    expect(s[0]).toMatchObject({ item: "Kipas Angin", category: "Electronic", sub_category: "Peralatan Listrik Besar", strong: true });
    expect(s[0].jenis_product).toBe("Water Heater, Kipas Angin, Kulkas");
  });
  it("only looks at the chosen platform and shop type", () => {
    expect(suggestTypes(FEES, "Kipas angin meja", "Tiktok Tokped", "")[0].category).toBe("Elektronik");
    expect(suggestTypes(FEES, "Kipas angin meja", "Shopee", "Shopee Mall")[0].jenis_toko).toBe("Shopee Mall");
  });
  it("does not match a part of a word", () => {
    expect(suggestTypes(FEES, "Bungalow kayu", "Shopee", R)).toEqual([]);
  });
  it("falls back to shared words when the full type is not in the name", () => {
    const s = suggestTypes(FEES, "Pensil warna 12 pcs", "Shopee", R);
    expect(s[0]).toMatchObject({ category: "Perlengkapan Rumah", sub_category: "Alat Tulis", strong: false });
  });
  it("returns nothing for a too-short or unrelated name", () => {
    expect(suggestTypes(FEES, "ab", "Shopee", R)).toEqual([]);
    expect(suggestTypes(FEES, "xyzzy qwerty", "Shopee", R)).toEqual([]);
  });
});
