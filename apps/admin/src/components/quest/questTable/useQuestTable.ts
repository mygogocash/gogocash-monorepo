import type { QuestTableView } from "./questTableDrafts";
import { questEditorCapabilities } from "./questEditorCapabilities";
import { useQuestDraftEditors } from "./useQuestDraftEditors";
import { useQuestSaveMutations } from "./useQuestSaveMutations";
import { useQuestTableState } from "./useQuestTableState";

/**
 * All of QuestTable's state, queries, derived permissions, saves and draft
 * editors.
 *
 * Composes the pieces in a fixed order (state first, then what reads it) and
 * returns one flat model that the list and each editor section destructure.
 * State still lives in the one QuestTable component, so lifetimes and save
 * behaviour are unchanged.
 */
export function useQuestTable(props: {
  view: QuestTableView;
  questId?: string;
}) {
  const state = useQuestTableState(props);
  const capabilities = questEditorCapabilities(state);
  const mutations = useQuestSaveMutations({ ...state, ...capabilities });
  const editors = useQuestDraftEditors({ ...state, ...capabilities });
  return { ...state, ...capabilities, ...mutations, ...editors };
}

export type QuestTableModel = ReturnType<typeof useQuestTable>;
