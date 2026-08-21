"use client";

import { useEffect, useState } from "react";
import { isAdminOverlayNav } from "@/context/SidebarContext";

/**
 * True below 1024px (`lg`): lists render stacked cards instead of a table.
 * Matches the overlay-nav cutoff so phone and tablet share one layout.
 */
export function useAdminCardList(): boolean {
  const [cardList, setCardList] = useState(false);

  useEffect(() => {
    const update = () => {
      setCardList(isAdminOverlayNav(window.innerWidth));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  return cardList;
}
