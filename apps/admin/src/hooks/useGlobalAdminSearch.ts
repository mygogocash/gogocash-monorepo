"use client";

import { useApi } from "@/hooks/useApi";
import { listMyCashbackUsers } from "@/lib/api/myCashbackUsersApi";
import { universalSearch } from "@/lib/api/universalSearchApi";
import {
  createSearchGenerationGate,
  resolveGlobalSearchHref,
  searchGlobalAdminCatalog,
  type GlobalDashboardSearchResults,
} from "@/lib/globalDashboardSearch";
import { useRouter } from "next/navigation";
import {
  startTransition,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";

const SEARCH_DEBOUNCE_MS = 300;
const PREVIEW_LIMIT = 5;

export type GlobalAdminSearch = {
  searchQuery: string;
  setSearchQuery: (v: string) => void;
  previewOpen: boolean;
  setPreviewOpen: (open: boolean) => void;
  searchLoading: boolean;
  previewResults: GlobalDashboardSearchResults;
  /** Wrap the search box(es) and the preview: a press outside closes it. */
  boundaryRef: RefObject<HTMLDivElement | null>;
  onSubmit: (e: FormEvent) => void;
};

function emptyResults(): GlobalDashboardSearchResults {
  return {
    users: [],
    mycashbackUsers: [],
    offers: [],
    withdraws: [],
    universal: null,
  };
}

/**
 * The header's global search (the ⌘K box): debounced catalog search with a
 * generation gate so a slow older answer never replaces a newer one, the
 * preview's open state, close-on-press-outside, and submit to the best page.
 * Shared by the current header and the redesign frame's breadcrumb bar; each
 * owns its own markup and focus shortcut.
 */
export function useGlobalAdminSearch(): GlobalAdminSearch {
  const [searchQuery, setSearchQuery] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [previewResults, setPreviewResults] =
    useState<GlobalDashboardSearchResults>(emptyResults);
  const boundaryRef = useRef<HTMLDivElement>(null);
  const previewOpenRef = useRef(previewOpen);
  const { getUsers, getOffers, getWithdraws } = useApi();
  const apiRef = useRef({
    getUsers,
    getOffers,
    getWithdraws,
    listMyCashbackUsers,
    universalSearch,
  });
  const router = useRouter();

  useEffect(() => {
    apiRef.current = {
      getUsers,
      getOffers,
      getWithdraws,
      listMyCashbackUsers,
      universalSearch,
    };
  }, [getUsers, getOffers, getWithdraws]);

  useEffect(() => {
    previewOpenRef.current = previewOpen;
  }, [previewOpen]);

  const searchGenerationRef = useRef(createSearchGenerationGate());

  // Debounced search and fetch preview results (use apiRef to avoid effect re-running on every render)
  useEffect(() => {
    const seq = searchGenerationRef.current.begin();
    if (!searchQuery.trim()) {
      startTransition(() => {
        setPreviewResults(emptyResults());
        setPreviewOpen(false);
        setSearchLoading(false);
      });
      return;
    }

    const t = setTimeout(() => {
      const api = apiRef.current;
      setSearchLoading(true);
      setPreviewOpen(true);

      void searchGlobalAdminCatalog(searchQuery, api, { limit: PREVIEW_LIMIT })
        .then((results) => {
          if (searchGenerationRef.current.isCurrent(seq)) {
            setPreviewResults(results);
          }
        })
        .catch(() => {
          if (searchGenerationRef.current.isCurrent(seq)) {
            setPreviewResults(emptyResults());
          }
        })
        .finally(() => {
          if (searchGenerationRef.current.isCurrent(seq)) {
            setSearchLoading(false);
          }
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(t);
    };
  }, [searchQuery]);

  // Close preview on click outside (use ref to avoid stale closure and only set when open)
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        !boundaryRef.current?.contains(e.target as Node) &&
        previewOpenRef.current
      ) {
        setPreviewOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const onSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const trimmed = searchQuery.trim();
      if (trimmed) {
        router.push(resolveGlobalSearchHref(trimmed, previewResults));
      }
      setPreviewOpen(false);
    },
    [previewResults, router, searchQuery],
  );

  return {
    searchQuery,
    setSearchQuery,
    previewOpen,
    setPreviewOpen,
    searchLoading,
    previewResults,
    boundaryRef,
    onSubmit,
  };
}
