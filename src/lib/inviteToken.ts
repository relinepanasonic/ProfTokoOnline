import { randomBytes } from "node:crypto";

// Invite links read "/join/<brand>-<random>", so you can tell whose link it is before sending it.
// The random part (96 bits) is what protects the link; the brand is only a label.
export function inviteSlug(label: string): string {
  return label.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "");
}

export function inviteToken(label: string): string {
  const random = randomBytes(12).toString("hex");
  const slug = inviteSlug(label);
  return slug ? `${slug}-${random}` : random;
}
