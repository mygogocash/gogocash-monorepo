import { trimTrailingChar } from "@/lib/securityPrimitives";

/** Normalize an admin API base URL before using it as either a URL or mode flag. */
export function normalizeAdminApiUrl(
  value: string | null | undefined,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = trimTrailingChar(value.trim(), "/");
  return normalized || undefined;
}

export function isAdminApiConfigured(
  value: string | null | undefined,
): boolean {
  return normalizeAdminApiUrl(value) !== undefined;
}
