import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useEffect, useState } from "react";

export type ProductAccessMe = {
  spend: boolean;
  compare: boolean;
};

const ACCESS_TIMEOUT_MS = 2_500;
const DENIED: ProductAccessMe = { spend: false, compare: false };

let lastGood: ProductAccessMe = DENIED;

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
  if (!apiUrl) return lastGood;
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
    if (!response.ok) return lastGood;
    const parsed = parseProductAccessMe(await response.json());
    if (!parsed) return lastGood;
    lastGood = parsed;
    return parsed;
  } catch {
    return lastGood;
  } finally {
    clearTimeout(timeout);
  }
}

export function resetProductAccessMeForTests(): void {
  lastGood = DENIED;
}

export function useProductAccessMe(): ProductAccessMe {
  const session = useMobileSessionSnapshot();
  const token =
    typeof session?.access_token === "string" ? session.access_token : "";
  const [access, setAccess] = useState<ProductAccessMe>(lastGood);

  useEffect(() => {
    let cancelled = false;
    void fetchProductAccessMe(getMobileEnv().apiUrl, token).then((next) => {
      if (!cancelled) setAccess(next);
    });
    return () => {
      cancelled = true;
    };
  }, [token]);

  return access;
}
