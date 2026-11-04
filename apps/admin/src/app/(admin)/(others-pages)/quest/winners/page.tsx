import type { Metadata } from "next";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import QuestWinnersRedesignPage from "@/redesign/quest-winners/QuestWinnersPage";

export const metadata: Metadata = {
  title: "Winners | GoGoCash Admin",
};

/**
 * Page 61 · Winners (#4251). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-winners.
 * Piece off keeps the blank page; classic winners stay inside `/quest/:id/edit`.
 */
export default function QuestWinnersPage() {
  if (isAdminDesignMixOn("quest-winners")) return <QuestWinnersRedesignPage />;
  return null;
}
