import type { Metadata } from "next";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import RankPrizesRedesignPage from "@/redesign/rank-prizes/RankPrizesPage";

export const metadata: Metadata = {
  title: "Rank prizes | GoGoCash Admin",
};

/**
 * Page 62 · Rank prizes (#4252). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=rank-prizes.
 * Piece off keeps the blank page; the classic prize editor stays inside the
 * quest list's rewards panel (`/quest?panel=rewards`).
 */
export default function RankPrizesPage() {
  if (isAdminDesignMixOn("rank-prizes")) return <RankPrizesRedesignPage />;
  return null;
}
