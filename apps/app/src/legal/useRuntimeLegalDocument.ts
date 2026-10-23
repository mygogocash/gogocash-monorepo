import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";

import { getMobileEnv } from "@mobile/config/env";
import {
  getBundledLegalDocumentRevision,
  loadBundledLegalDocument,
} from "./bundledLegalDocuments";
import {
  fetchCurrentLegalDocument,
  readLastKnownGoodLegalDocument,
  selectNewerLegalDocument,
  writeLastKnownGoodLegalDocument,
  type LegalDocumentRevision,
  type RuntimeLegalDocument,
} from "./runtimeLegalDocuments";

type RuntimeLegalStatus = "fallback" | "loading" | "ready" | "unavailable";

export type RuntimeLegalDocumentState = {
  document: RuntimeLegalDocument | null;
  refresh(): void;
  status: RuntimeLegalStatus;
};

export type RuntimeLegalRevisionState = {
  refresh(): void;
  revision: LegalDocumentRevision | null;
  status: RuntimeLegalStatus;
};

/**
 * The newest copy of a legal document, with its text, for a page that shows it.
 * The bundled copy's text is loaded on demand (#3929), so `document` is null and
 * `status` is "loading" until it, the device cache or the API answers.
 */
export function useRuntimeLegalDocument(
  slug: string,
): RuntimeLegalDocumentState {
  const { refresh, status, value } = useNewestLegalDocument(slug, {
    initial: null,
    load: loadBundledLegalDocument,
    project: keepText,
  });
  return { document: value, refresh, status };
}

/**
 * The newest revision of a legal document, without its text, for code that
 * accepts or cites it. The bundled revision is there on the first render and
 * this never loads the bundled text.
 */
export function useRuntimeLegalRevision(
  slug: string,
): RuntimeLegalRevisionState {
  const { refresh, status, value } = useNewestLegalDocument(slug, {
    initial: getBundledLegalDocumentRevision(slug) ?? null,
    load: null,
    project: dropText,
  });
  return { refresh, revision: value, status };
}

function keepText(document: RuntimeLegalDocument): RuntimeLegalDocument {
  return document;
}

function dropText(document: RuntimeLegalDocument): LegalDocumentRevision {
  const { markdown: _markdown, ...revision } = document;
  return revision;
}

function useNewestLegalDocument<T extends LegalDocumentRevision>(
  slug: string,
  bundled: {
    /** The bundled copy available on the first render, if any. */
    initial: T | null;
    /** Loads the bundled copy when it is not available up front. */
    load: ((slug: string) => Promise<T | undefined>) | null;
    project(document: RuntimeLegalDocument): T;
  },
) {
  const { initial, load, project } = bundled;
  const [value, setValue] = useState<T | null>(initial);
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<RuntimeLegalStatus>(
    initial ? "fallback" : "loading",
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timeout = setTimeout(() => controller.abort(), 8000);
    setValue(initial);
    setStatus(initial ? "fallback" : "loading");

    // Three sources, merged as each answers: the bundled copy, the device
    // cache, the API. A slow bundled-text chunk holds up neither of the others.
    let fallback = initial;
    let selected = initial;
    let bundledPending = Boolean(load);
    let confirmed = false; // the cache or the API supplied a copy
    let remote: "pending" | "failed" | "ok" = "pending";

    const statusNow = (): RuntimeLegalStatus => {
      if (!selected) {
        return bundledPending || remote === "pending" ? "loading" : "unavailable";
      }
      if (remote === "ok") return "ready";
      if (remote === "failed") return selected === fallback ? "fallback" : "ready";
      return confirmed ? "ready" : "fallback";
    };
    const publish = () => {
      if (!active) return;
      setValue(selected);
      setStatus(statusNow());
    };

    if (load) {
      void load(slug)
        .catch(() => undefined)
        .then((bundledCopy) => {
          bundledPending = false;
          if (bundledCopy) {
            fallback = bundledCopy;
            // The bundled copy stays "first" in a same-version digest conflict,
            // as it was when it was always present before the others.
            selected = selected
              ? selectNewerLegalDocument(bundledCopy, selected)
              : bundledCopy;
          }
          publish();
        });
    }

    void (async () => {
      const cached = await readLastKnownGoodLegalDocument(AsyncStorage, slug);
      if (cached?.document) {
        const cachedValue = project(cached.document);
        selected = selected
          ? selectNewerLegalDocument(selected, cachedValue)
          : cachedValue;
        confirmed = true;
        publish();
      }
      try {
        const fetched = await fetchCurrentLegalDocument({
          baseUrl: getMobileEnv().apiUrl,
          ...(cached?.document ? { cached: cached.document } : {}),
          ...(cached?.etag ? { etag: cached.etag } : {}),
          signal: controller.signal,
          slug,
        });
        const remoteValue = project(fetched.document);
        selected = selected
          ? selectNewerLegalDocument(selected, remoteValue)
          : remoteValue;
        if (selected === remoteValue) {
          await writeLastKnownGoodLegalDocument(
            AsyncStorage,
            fetched.document,
            fetched.etag,
          );
        }
        remote = "ok";
        confirmed = true;
      } catch {
        remote = "failed";
      }
      publish();
    })();

    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
    // `initial` is a module constant per slug; `load` and `project` are module
    // functions. None of them changes between renders.
  }, [generation, initial, load, project, slug]);

  return {
    refresh: () => setGeneration((current) => current + 1),
    status,
    value,
  };
}
