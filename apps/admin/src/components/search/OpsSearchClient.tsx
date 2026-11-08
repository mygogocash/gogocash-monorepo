"use client";

import { useSearchParams } from "next/navigation";
import UniversalSearchResults from "@/components/search/UniversalSearchResults";
import {
  LINKED_SEARCH_NOT_KEPT,
  readLinkedSearch,
} from "@/lib/linkedSearchHandoff";

/**
 * The search comes from the address only as an exact ID; anything else the
 * top search box hands over in memory (#5796 L4).
 */
export default function OpsSearchClient() {
  const searchParams = useSearchParams();
  const { q, lost } = readLinkedSearch(searchParams);

  return (
    <div className="space-y-4">
      {q ? (
        <p className="text-page-desc text-gray-600 dark:text-gray-300">
          Results for <span className="font-medium">&quot;{q}&quot;</span>
        </p>
      ) : null}
      {lost ? (
        <p className="text-page-desc text-gray-600 dark:text-gray-300">
          {LINKED_SEARCH_NOT_KEPT}
        </p>
      ) : null}
      <UniversalSearchResults query={q} />
    </div>
  );
}
