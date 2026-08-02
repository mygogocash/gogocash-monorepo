import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { getMobileEnv } from "@mobile/config/env";
import { bundledLegalDocuments } from "./bundledLegalDocuments";
import {
  fetchLegalDocumentIndex,
  type LegalDocumentSummary,
} from "./runtimeLegalDocuments";

const fallbackIndex: LegalDocumentSummary[] = Object.values(
  bundledLegalDocuments,
).map((document, index) => ({
  contentSha256: document.contentSha256,
  effectiveAt: document.effectiveAt,
  navigation: {
    footer: true,
    labelEn: document.title ?? document.slug,
    labelTh:
      document.slug === "terms-of-service"
        ? "เงื่อนไขการใช้บริการ"
        : "ประกาศความเป็นส่วนตัว",
    order: index,
    profile: true,
  },
  publishedAt: document.publishedAt,
  slug: document.slug,
  title: document.title ?? document.slug,
  type: document.type ?? "general",
  version: document.version,
}));

export function useLegalDocumentIndex(): LegalDocumentSummary[] {
  const [documents, setDocuments] = useState(fallbackIndex);
  useEffect(() => {
    let active = true;
    const baseUrl = getMobileEnv().apiUrl;
    const update = (force = false) => void loadLegalDocumentIndex(baseUrl, force).then((next) => {
      if (active) setDocuments(next);
    });
    update();
    const interval = setInterval(update, LEGAL_INDEX_TTL_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") update(true);
    });
    return () => {
      active = false;
      clearInterval(interval);
      subscription.remove();
    };
  }, []);
  return documents;
}

export const LEGAL_INDEX_TTL_MS = 60_000;
const sharedIndexRequests = new Map<
  string,
  { expiresAt: number; promise: Promise<LegalDocumentSummary[]> }
>();

export function loadLegalDocumentIndex(
  baseUrl: string,
  force = false,
): Promise<LegalDocumentSummary[]> {
  const now = Date.now();
  const cached = sharedIndexRequests.get(baseUrl);
  if (!force && cached && cached.expiresAt > now) return cached.promise;
  const stale = cached?.promise;
  const promise = fetchLegalDocumentIndex({ baseUrl }).catch(async () => {
    sharedIndexRequests.delete(baseUrl);
    return stale ? await stale : fallbackIndex;
  });
  sharedIndexRequests.set(baseUrl, {
    expiresAt: now + LEGAL_INDEX_TTL_MS,
    promise,
  });
  return promise;
}

export function resetLegalDocumentIndexCacheForTests(): void {
  sharedIndexRequests.clear();
}
