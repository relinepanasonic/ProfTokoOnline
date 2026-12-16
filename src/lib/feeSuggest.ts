// "Type the product name, find its Jenis Product": a Jenis Product cell of the fee table is a list of product types
// ("Kipas Angin, Kipas Dinding, ..."). Matching the typed name against those types gives the fee row, and with it the
// Category and Sub Category — so the three follow the product name.

export type FeeRowLite = { platform: string; jenis_toko: string | null; category: string; sub_category: string | null; jenis_product: string | null };

const STOP = new Set(["dan", "atau", "untuk", "dengan", "yang", "set", "pcs", "isi", "paket", "murah", "original", "ori", "new", "baru", "the", "for", "and"]);

/** Lowercase words of a text (letters and digits only). */
export function words(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter(Boolean);
}

/** The product types inside a Jenis Product cell. */
export function splitTypes(jp: string | null | undefined): string[] {
  return String(jp ?? "").split(",").map((t) => t.trim()).filter((t) => t.length >= 4);
}

function containsPhrase(hay: string[], needle: string[]): boolean {
  if (!needle.length || needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) { ok = false; break; }
    if (ok) return true;
  }
  return false;
}

export type Suggestion = {
  item: string; category: string; sub_category: string; jenis_product: string; jenis_toko: string;
  /** The whole product type (every word) is inside the name. */
  strong: boolean; score: number;
};

export function suggestTypes(fees: FeeRowLite[], name: string, platform: string, jenisToko: string, limit = 5): Suggestion[] {
  const nameWords = words(name);
  if (nameWords.filter((w) => w.length >= 3).length === 0) return [];
  const nameSet = new Set(nameWords);
  const best = new Map<string, Suggestion>();
  for (const f of fees) {
    if (f.platform !== platform) continue;
    if (jenisToko && f.jenis_toko !== jenisToko) continue;
    if (!f.category || !f.sub_category || !f.jenis_product) continue;
    for (const item of splitTypes(f.jenis_product)) {
      const iw = words(item);
      if (!iw.length) continue;
      let score = 0, strong = false;
      if (containsPhrase(nameWords, iw)) { strong = true; score = 1000 + iw.length * 20 + item.length; }
      else {
        const sig = iw.filter((w) => w.length >= 4 && !STOP.has(w));
        const hit = sig.filter((w) => nameSet.has(w)).length;
        if (sig.length && hit / sig.length >= 0.5 && hit >= 1) score = (hit / sig.length) * 100 + hit * 5;
      }
      if (score <= 0) continue;
      const key = [f.category, f.sub_category, f.jenis_product].join("\u0001");
      const cur = best.get(key);
      if (!cur || score > cur.score) {
        best.set(key, { item, category: f.category, sub_category: f.sub_category, jenis_product: f.jenis_product, jenis_toko: f.jenis_toko || "", strong, score });
      }
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.item.localeCompare(b.item)).slice(0, limit);
}
