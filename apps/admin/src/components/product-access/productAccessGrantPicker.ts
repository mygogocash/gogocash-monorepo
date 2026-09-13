import type { RegularUser } from "@/types/api";

/** 24-char hex Mongo ObjectId (same shape product-access grants store). */
const MONGO_OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/;

export const PRODUCT_ACCESS_USER_SEARCH_DEBOUNCE_MS = 300;
export const PRODUCT_ACCESS_USER_SEARCH_LIMIT = 10;
const PRODUCT_ACCESS_USER_SEARCH_MIN_CHARS = 2;

export function isMongoObjectId(value: string): boolean {
  return MONGO_OBJECT_ID_RE.test(value.trim());
}

/** Fire directory search for ≥2 chars, or a full pasted ObjectId. */
export function shouldSearchProductAccessUsers(rawQuery: string): boolean {
  const search = rawQuery.trim();
  if (!search) return false;
  if (isMongoObjectId(search)) return true;
  return search.length >= PRODUCT_ACCESS_USER_SEARCH_MIN_CHARS;
}

export function productAccessUserPrimaryLabel(user: RegularUser): string {
  const email = user.email?.trim();
  if (email) return email;
  const username = user.username?.trim();
  if (username) return username;
  return user._id;
}

export function productAccessUserSecondaryLabel(user: RegularUser): string {
  const parts: string[] = [];
  if (user.market?.trim()) parts.push(user.market.trim());
  parts.push(user._id);
  return parts.join(" · ");
}

export function productAccessUserOptionLabel(user: RegularUser): string {
  return `${productAccessUserPrimaryLabel(user)} · ${user._id}`;
}

/**
 * Resolve the user_id to POST: selected hit first, else raw 24-hex paste.
 * Empty / incomplete free text → null (Add stays disabled).
 */
export function resolveProductAccessGrantUserId(
  selected: RegularUser | null,
  rawInput: string,
): string | null {
  if (selected?._id) return selected._id;
  const trimmed = rawInput.trim();
  if (isMongoObjectId(trimmed)) return trimmed;
  return null;
}
