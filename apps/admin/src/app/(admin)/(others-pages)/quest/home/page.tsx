import type { Metadata } from "next";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import QuestHomeRedesignPage from "@/redesign/quest-home/QuestHomePage";

export const metadata: Metadata = {
  title: "Quest home | GoGoCash Admin",
};

/**
 * Quest › Quest home. Redesign tab 57 (#4247) behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-home. Classic stays blank until the piece
 * is on (canvas tab 57 was drawn before the page shipped).
 */
export default function QuestHomePage() {
  if (isAdminDesignMixOn("quest-home")) return <QuestHomeRedesignPage />;
  return null;
}
