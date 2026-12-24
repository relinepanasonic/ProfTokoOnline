import { describe, it, expect } from "vitest";
import { templateProblem, REQUIRED_HEADERS } from "./calcTemplate";

describe("templateProblem", () => {
  it("accepts the template with a product", () => {
    expect(templateProblem([REQUIRED_HEADERS, ["Kipas"]])).toBeNull();
  });
  it("rejects another spreadsheet", () => {
    expect(templateProblem([["No", "Store Name"], [1, "Toko"]])).toMatch(/not the Massive Calculator template/);
    expect(templateProblem([])).toMatch(/not the Massive Calculator template/);
  });
  it("rejects a template that only has the sample row", () => {
    expect(templateProblem([REQUIRED_HEADERS, ["[Sample] Kipas Angin"]])).toMatch(/no products/);
  });
});
