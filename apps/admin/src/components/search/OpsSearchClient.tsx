"use client";

import { useSearchParams } from "next/navigation";
import UniversalSearchResults from "@/components/search/UniversalSearchResults";
import { useLinkedSearch } from "@/hooks/useHandedSearch";
import { LINKED_SEARCH_NOT_KEPT } from "@/lib/linkedSearchHandoff";

/**
 * The search comes from the address only as an exact ID; anything else the
 * top search box hands over in memory (#5796 L4). It is read once per
 * address, so a search the tab later drops from memory stays on screen
 * (#5862 review L2).
 */
export default function OpsSearchClient() {
  const searchParams = useSearchParams();
  const { q, lost } = useLinkedSearch(searchParams);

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
