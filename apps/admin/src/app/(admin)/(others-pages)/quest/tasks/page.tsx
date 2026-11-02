import type { Metadata } from "next";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import QuestTasksRedesignPage from "@/redesign/quest-tasks/QuestTasksPage";

export const metadata: Metadata = {
  title: "Quest tasks | GoGoCash Admin",
};

/**
 * Page 60 · Quest tasks (#4250). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-tasks.
 * Piece off keeps the blank page; classic tasks stay inside `/quest/:id/edit`.
 */
export default function QuestTasksPage() {
  if (isAdminDesignMixOn("quest-tasks")) return <QuestTasksRedesignPage />;
  return null;
}
