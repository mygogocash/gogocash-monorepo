import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";

import { getMobileEnv } from "@mobile/config/env";
import { getBundledLegalDocument } from "./bundledLegalDocuments";
import {
  fetchCurrentLegalDocument,
  readLastKnownGoodLegalDocument,
  selectNewerLegalDocument,
  writeLastKnownGoodLegalDocument,
  type RuntimeLegalDocument,
} from "./runtimeLegalDocuments";

export type RuntimeLegalDocumentState = {
  document: RuntimeLegalDocument | null;
  refresh(): void;
  status: "fallback" | "loading" | "ready" | "unavailable";
};

export function useRuntimeLegalDocument(
  slug: string,
): RuntimeLegalDocumentState {
  const fallback = getBundledLegalDocument(slug) ?? null;
  const [document, setDocument] = useState<RuntimeLegalDocument | null>(
    fallback,
  );
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<RuntimeLegalDocumentState["status"]>(
    fallback ? "fallback" : "loading",
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timeout = setTimeout(() => controller.abort(), 8000);
    setDocument(fallback);
    setStatus(fallback ? "fallback" : "loading");

    void (async () => {
      const cached = await readLastKnownGoodLegalDocument(AsyncStorage, slug);
      let selected = fallback;
      if (cached?.document) {
        selected = selected
          ? selectNewerLegalDocument(selected, cached.document)
          : cached.document;
        if (active) {
          setDocument(selected);
          setStatus("ready");
        }
      }
      try {
        const remote = await fetchCurrentLegalDocument({
          baseUrl: getMobileEnv().apiUrl,
          ...(cached?.document ? { cached: cached.document } : {}),
          ...(cached?.etag ? { etag: cached.etag } : {}),
          signal: controller.signal,
          slug,
        });
        const next = selected
          ? selectNewerLegalDocument(selected, remote.document)
          : remote.document;
        if (next === remote.document) {
          await writeLastKnownGoodLegalDocument(
            AsyncStorage,
            next,
            remote.etag,
          );
        }
        if (active) {
          setDocument(next);
          setStatus("ready");
        }
      } catch {
        if (active)
          setStatus(
            selected
              ? selected === fallback
                ? "fallback"
                : "ready"
              : "unavailable",
          );
      }
    })();

    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [fallback, generation, slug]);

  return {
    document,
    refresh: () => setGeneration((value) => value + 1),
    status,
  };
}
