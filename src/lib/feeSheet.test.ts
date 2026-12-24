import { describe, it, expect } from "vitest";
import ExcelJS from "exceljs";
import { buildTemplate, cleanFees } from "./feeSheet";
import { makeFeeMatcher } from "./feeMatch";

const FEES = [
  { platform: "Shopee", jenis_toko: "Regular | Star | Star+", category: "Fashion", sub_category: "Baju", jenis_product: "Kaos" },
  { platform: "Shopee", jenis_toko: "Regular | Star | Star+", category: "Fashion", sub_category: "Baju", jenis_product: "Kemeja" },
  { platform: "Shopee", jenis_toko: "Shopee Mall", category: "Fashion", sub_category: "Baju", jenis_product: "Kaos" },
  { platform: "Tiktok Tokped", jenis_toko: "Tiktok Regular", category: "Elektronik", sub_category: "Kipas", jenis_product: "Kipas meja" },
  { platform: "Shopee", jenis_toko: "Regular | Star | Star+", category: "Fashion", sub_category: "Baju", jenis_product: "Kaos" }, // duplicate
  { platform: "Shopee", jenis_toko: "", category: "x", sub_category: "y", jenis_product: "z" }, // incomplete: dropped
];

describe("cleanFees", () => {
  it("drops duplicates and incomplete rows, sorts", () => {
    const c = cleanFees(FEES);
    expect(c).toHaveLength(4);
    expect(c[0].platform).toBe("Shopee");
    expect(c[3].platform).toBe("Tiktok Tokped");
  });
});

describe("buildTemplate", () => {
  it("makes a readable workbook with cascading dropdowns and a fee check", async () => {
    const buf = await buildTemplate(FEES);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Products", "How to fill", "Lists", "Fees", "Search"]);
    expect(wb.getWorksheet("Lists")!.state).toBe("hidden");

    const ws = wb.getWorksheet("Products")!;
    // no shop type column: it is chosen in the app
    expect(ws.getRow(1).values).toEqual([undefined, "Item Product", "Platform", "Harga Jual", "Modal Produk", "Berat (Kg)", "Volume (cm3)", "Category", "Sub Category", "Jenis Product", "Fee check", "Match row"]);
    // the example row is a REAL fee row
    expect(ws.getCell("A2").value).toBe("[Sample] Kipas Angin");
    expect(ws.getCell("A2").protection?.locked).not.toBe(false);
    expect(ws.getCell("A2").font?.color?.argb).toBe("FF9CA3AF");
    expect(ws.getCell("A3").protection?.locked).toBe(false);
    expect(ws.getCell("J3").protection?.locked).not.toBe(false);
    expect((ws as unknown as { sheetProtection?: unknown }).sheetProtection).toBeTruthy();
    // empty rows start on Shopee so Category opens at once
    expect(ws.getCell("B3").value).toBe("Shopee");
    expect(ws.getCell("B2").value).toBe("Shopee");

    // dropdowns: platform from the Lists sheet, the others narrowed by what is chosen before them
    const dv = (a: string) => ws.getCell(a).dataValidation;
    expect(dv("B5")).toMatchObject({ type: "list", formulae: ["Lists!$A$2:$A$3"], showErrorMessage: true, errorStyle: "stop" });
    expect(dv("G5")!.formulae[0]).toContain("$B5");
    expect(dv("H5")!.formulae[0]).toContain('$B5&"|"&$G5');
    expect(dv("I5")!.formulae[0]).toContain('$B5&"|"&$G5&"|"&$H5');
    expect(dv("C5")).toMatchObject({ type: "decimal" });
    expect(dv("B5001")).toBeTruthy();

    // the product name finds the Jenis Product: the three fee cells are formulas on rows 3+, not on the sample
    const fx = (a: string) => (ws.getCell(a).value as { formula?: string } | null)?.formula || "";
    expect(fx("K3")).toContain("SEARCH(Search!$A$2:$A$");
    expect(fx("K3")).toContain("$A3");
    expect(fx("G3")).toContain("INDEX(Search!$C$2:$C$");
    expect(fx("H3")).toContain("$G3=INDEX(Search!$C$");
    expect(fx("I3")).toContain("$H3=INDEX(Search!$D$");
    expect(fx("G2")).toBe("");
    expect(ws.getColumn(11).hidden).toBe(true);
    // long text wraps inside its own column
    expect(ws.getCell("I3").alignment?.wrapText).toBe(true);
    expect(ws.getRow(3).height).toBe(31);
    const search = wb.getWorksheet("Search")!;
    const types: string[] = []; search.getColumn(1).eachCell((c, r) => { if (r > 1 && c.value != null) types.push(String(c.value)); });
    expect(types.every((t) => t.startsWith(" ") && t.endsWith(" "))).toBe(true);
    // each product type of a Jenis Product cell is its own searchable row (here every cell is one type)
    expect(types).toContain(" Kipas meja ");

    // the check column compares platform and the three fee levels to the hidden Fees sheet
    const k = ws.getCell("J3").value as { formula: string };
    expect(k.formula).toContain("SUMPRODUCT");
    expect(k.formula).toContain("Fees!$A$2:$A$5");

    // the cascade lists hold exactly the distinct combinations, merged over the shop types
    const lists = wb.getWorksheet("Lists")!;
    const col = (n: number) => { const o: string[] = []; lists.getColumn(n).eachCell((c, r) => { if (r > 1 && c.value != null) o.push(String(c.value)); }); return o; };
    expect(col(1)).toEqual(["Shopee", "Tiktok Tokped"]);
    expect(col(12)).toEqual(["Shopee|Fashion|Baju", "Shopee|Fashion|Baju", "Tiktok Tokped|Elektronik|Kipas"]);
    expect(col(13)).toEqual(["Kaos", "Kemeja", "Kipas meja"]);
  }, 30000);
});

describe("makeFeeMatcher", () => {
  const m = makeFeeMatcher(FEES);
  it("respells to the table's own spelling and finds the combination", () => {
    const row: Record<string, unknown> = { platform: " shopee ", jenis_toko: "regular | star | star+", category: "FASHION", sub_category: "baju", jenis_product: "kaos" };
    m.fix(row);
    expect(row).toMatchObject({ platform: "Shopee", jenis_toko: "Regular | Star | Star+", category: "Fashion", sub_category: "Baju", jenis_product: "Kaos" });
    expect(m.has(row)).toBe(true);
  });
  it("ignores the shop type for a row that has none yet", () => {
    expect(m.has({ platform: "Shopee", jenis_toko: "", category: "Fashion", sub_category: "Baju", jenis_product: "Kaos" })).toBe(true);
  });
  it("flags a combination that is not in the fee table, even when each value exists", () => {
    expect(m.has({ platform: "Tiktok Tokped", jenis_toko: "Tiktok Regular", category: "Fashion", sub_category: "Baju", jenis_product: "Kaos" })).toBe(false);
    expect(m.has({ platform: "Shopee", jenis_toko: "Regular", category: "Fashion", sub_category: "Baju", jenis_product: "Kaos" })).toBe(false);
  });
});
