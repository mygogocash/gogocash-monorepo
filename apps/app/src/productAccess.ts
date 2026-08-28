import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useEffect, useState } from "react";

export type ProductAccessMe = {
  spend: boolean;
  compare: boolean;
};

const ACCESS_TIMEOUT_MS = 2_500;
const DENIED: ProductAccessMe = { spend: false, compare: false };

const lastGoodBySession = new Map<string, ProductAccessMe>();

/** Session-scoped cache key. Never stores the token. */
export function productAccessSessionKey(accessToken?: string | null): string {
  const token = accessToken?.trim() ?? "";
  if (!token) return "guest";
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `auth:${token.length}:${(hash >>> 0).toString(16)}`;
}

function cachedAccess(sessionKey: string): ProductAccessMe {
  return lastGoodBySession.get(sessionKey) ?? DENIED;
}

export function parseProductAccessMe(payload: unknown): ProductAccessMe | null {
  if (typeof payload !== "object" || payload === null) return null;
  const body = payload as { spend?: unknown; compare?: unknown };
  if (typeof body.spend !== "boolean" || typeof body.compare !== "boolean") {
    return null;
  }
  return { spend: body.spend, compare: body.compare };
}

export async function fetchProductAccessMe(
  apiUrl: string,
  accessToken?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<ProductAccessMe> {
  const sessionKey = productAccessSessionKey(accessToken);
  const cached = cachedAccess(sessionKey);
  if (!apiUrl) return cached;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ACCESS_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    const token = accessToken?.trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchImpl(
      `${apiUrl.replace(/\/+$/, "")}/product-access/me`,
      { headers, signal: controller.signal },
    );
    if (!response.ok) return cached;
    const parsed = parseProductAccessMe(await response.json());
    if (!parsed) return cached;
    lastGoodBySession.set(sessionKey, parsed);
    return parsed;
  } catch {
    return cached;
  } finally {
    clearTimeout(timeout);
  }
}

export function resetProductAccessMeForTests(): void {
  lastGoodBySession.clear();
}

export function useProductAccessMe(): ProductAccessMe {
  const session = useMobileSessionSnapshot();
  const token =
    typeof session?.access_token === "string" ? session.access_token : "";
  const sessionKey = productAccessSessionKey(token);
  const [access, setAccess] = useState<ProductAccessMe>(() =>
    cachedAccess(sessionKey),
  );
  const [seenKey, setSeenKey] = useState(sessionKey);
  if (seenKey !== sessionKey) {
    setSeenKey(sessionKey);
    setAccess(cachedAccess(sessionKey));
  }

  useEffect(() => {
    let cancelled = false;
    void fetchProductAccessMe(getMobileEnv().apiUrl, token).then((next) => {
      if (!cancelled) setAccess(next);
    });
    return () => {
      cancelled = true;
    };
  }, [sessionKey, token]);

  return access;
}
