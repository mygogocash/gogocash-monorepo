"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";

import { isLastPageResumeOn, lastPageCookie } from "@/lib/lastAdminPage";

/** On the local preview, saves the page you are on so the front door reopens it. */
export default function RememberLastPage() {
  const pathname = usePathname();
  const search = useSearchParams().toString();

  useEffect(() => {
    if (!isLastPageResumeOn() || !pathname) return;
    document.cookie = lastPageCookie(
      search ? `${pathname}?${search}` : pathname,
    );
  }, [pathname, search]);

  return null;
}
