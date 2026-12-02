"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  adminV2SupportAiDraftPath,
  type AdminV2SupportAiDraftResult,
  type AdminV2SupportAiDraftView,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";
import { serverWordsOf } from "@/redesign/ui/errorCases";

/**
 * Support AI stage 3: the Customer Inbox's AI draft. Both inbox pages (the
 * classic one and the redesign) draw it from this hook, so they ask, read
 * and fail the same way. Nothing here sends anything to a customer: "Use
 * draft" only fills the reply box.
 */

export const supportAiDraftKey = (threadId: string) =>
  ["support-ai-draft", threadId] as const;

export async function fetchSupportAiDraft(
  threadId: string,
): Promise<AdminV2SupportAiDraftView> {
  const res = await client.get<AdminV2SupportAiDraftView>(
    adminV2SupportAiDraftPath(threadId),
  );
  return res.data;
}

export async function requestSupportAiDraft(
  threadId: string,
): Promise<AdminV2SupportAiDraftResult> {
  const res = await client.post<AdminV2SupportAiDraftResult>(
    adminV2SupportAiDraftPath(threadId),
  );
  return res.data;
}

/**
 * The newest draft for the chat, and the Draft button's action. While drafts
 * are off and the chat has no stored draft, `show` is false and the pages
 * draw nothing.
 */
export function useSupportAiDraft(threadId: string) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: supportAiDraftKey(threadId),
    queryFn: () => fetchSupportAiDraft(threadId),
    staleTime: 30_000,
    // An older API answers 404 for the route: hide the panel, no retries.
    retry: false,
  });
  const ask = useMutation({
    mutationFn: () => requestSupportAiDraft(threadId),
    onSuccess: (result) => {
      queryClient.setQueryData<AdminV2SupportAiDraftView>(
        supportAiDraftKey(threadId),
        { enabled: result.enabled, draft: result.draft },
      );
    },
  });
  const view = query.data;
  const problem = ask.error
    ? (serverWordsOf(ask.error) ??
      "Couldn't get a draft. Write the reply yourself, or try again.")
    : null;
  return {
    show: Boolean(view && (view.enabled || view.draft)),
    enabled: view?.enabled ?? false,
    draft: view?.draft ?? null,
    asking: ask.isPending,
    ask: () => ask.mutate(),
    problem,
  };
}
