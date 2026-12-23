import { describe, it, expect } from "vitest";
import { planCoreSync } from "./coreSync";

const up = (store_name: string, pic_client?: string, brand?: string) => ({ client_id: "c", meta: { store_name, pic_client, brand } });

describe("planCoreSync", () => {
  it("adds only missing stores and never touches listed ones", () => {
    const links = [{ client_id: "c", owner: "Renamed", brand: "B", store_name: "kyrakidz" }];
    const plan = planCoreSync([up("kyrakidz", "Old name", "Old brand"), up("botanea", "Erick", "Econic")], links);
    expect(plan.links).toEqual([
      { client_id: "c", owner: "Erick", brand: "Econic", store_name: "botanea" },
      { client_id: "c", owner: "Erick", brand: "Econic", store_name: null },
    ]);
    expect(plan.names.map((n) => n.value)).toEqual(["Erick", "Econic", "botanea"]);
  });
  it("takes the newest non-empty owner and brand", () => {
    const plan = planCoreSync([up("s", "A", "X"), up("s", "B", "")], []);
    expect(plan.links[0]).toMatchObject({ owner: "B", brand: "X" });
  });
  it("has nothing to do when everything is listed", () => {
    expect(planCoreSync([up("S", "A", "X")], [{ client_id: "c", owner: "A", brand: "X", store_name: "s" }])).toEqual({ links: [], names: [] });
  });
});
