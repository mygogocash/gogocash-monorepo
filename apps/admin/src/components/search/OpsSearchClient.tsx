"use client";

import { useSearchParams } from "next/navigation";
import UniversalSearchResults from "@/components/search/UniversalSearchResults";

export default function OpsSearchClient() {
  const searchParams = useSearchParams();
  const q = searchParams.get("q") ?? "";

  return (
    <div className="space-y-4">
      {q.trim() ? (
        <p className="text-page-desc text-gray-600 dark:text-gray-300">
          Results for <span className="font-medium">&quot;{q}&quot;</span>
        </p>
      ) : null}
      <UniversalSearchResults query={q} />
    </div>
  );
}
