/**
 * First name only, and never an email or phone number — a handle that looks
 * like contact data is not a greeting. Shared by the v2 header greeting row
 * and the hero band (kept separate so the two files never import each other).
 */
export function resolveHomeGreetingName(name?: string): string | undefined {
  const first = typeof name === "string" ? name.trim().split(/\s+/)[0] : "";
  if (!first || first.length > 20) return undefined;
  if (first.includes("@") || /^\+?[\d-]+$/.test(first)) return undefined;
  return first;
}
