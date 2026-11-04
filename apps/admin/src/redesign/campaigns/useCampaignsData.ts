"use client";

import type {
  NotificationCampaignAudience,
  NotificationCampaignInput,
} from "@gogocash/contracts";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { fetchAdminEmailMembers } from "@/lib/adminEmailsApi";
import {
  approveNotificationCampaign,
  cancelNotificationCampaign,
  createNotificationCampaign,
  fetchAdminNotificationCampaigns,
  previewNotificationCampaignAudience,
  sendNotificationCampaign,
  updateNotificationCampaign,
} from "@/lib/notificationCampaignApi";

import { MEMBER_EMAILS_PAGE_SIZE } from "./campaignsModel";

/** Every read on this page sits under this key. */
const ROOT = ["admin", "campaigns"] as const;
/** Every write carries this key, so the page can tell one is running. */
const WRITE_KEY = [...ROOT, "write"] as const;
/** One queue for every write: a save, a send, an approval or a cancel never overlaps another. */
const WRITE_SCOPE = { id: "admin-campaigns-write" };

function listKey(market: string) {
  return [...ROOT, "list", market] as const;
}

/**
 * GET /admin/notification-campaigns (viewer): the newest 200 campaigns and
 * the sending and In-app switches. Another admin can approve, send or switch
 * sending off, so every visit reads the server.
 */
export function useCampaignList(market: string) {
  return useQuery({
    queryKey: listKey(market),
    queryFn: () => fetchAdminNotificationCampaigns(market),
    retry: false,
    refetchOnMount: "always",
  });
}

/**
 * POST /admin/notification-campaigns/preview for the number only: no
 * options, so `list_emails` is false and no member email is listed or
 * written to the access log (notification-campaign-admin.controller.ts).
 */
export function useCountRecipients(market: string) {
  return useMutation({
    mutationFn: (audience: NotificationCampaignAudience) =>
      previewNotificationCampaignAudience(audience, market),
  });
}

/** Save, send, approve and cancel: one queue, and the list is read again after each. */
export function useCampaignWrites(market: string) {
  const queryClient = useQueryClient();
  const reread = () => {
    void queryClient.invalidateQueries({ queryKey: listKey(market) });
  };
  const save = useMutation({
    mutationKey: WRITE_KEY,
    scope: WRITE_SCOPE,
    mutationFn: ({
      id,
      input,
    }: {
      id: string | null;
      input: NotificationCampaignInput;
    }) =>
      id === null
        ? createNotificationCampaign(input, market)
        : updateNotificationCampaign(id, input, market),
    onSettled: reread,
  });
  const send = useMutation({
    mutationKey: WRITE_KEY,
    scope: WRITE_SCOPE,
    // The count and the version on screen: the API refuses a send whose
    // audience or campaign changed since (#5265).
    mutationFn: ({
      id,
      count,
      shownVersion,
    }: {
      id: string;
      count: number;
      shownVersion: string | undefined;
    }) => sendNotificationCampaign(id, count, market, shownVersion),
    onSettled: reread,
  });
  const approve = useMutation({
    mutationKey: WRITE_KEY,
    scope: WRITE_SCOPE,
    mutationFn: ({
      id,
      shownVersion,
    }: {
      id: string;
      shownVersion: string | undefined;
    }) => approveNotificationCampaign(id, shownVersion, market),
    onSettled: reread,
  });
  const cancel = useMutation({
    mutationKey: WRITE_KEY,
    scope: WRITE_SCOPE,
    mutationFn: (id: string) => cancelNotificationCampaign(id, market),
    onSettled: reread,
  });
  return { save, send, approve, cancel };
}

export type CampaignWrites = ReturnType<typeof useCampaignWrites>;

/** True while any campaign write runs. */
export function useWriting(): boolean {
  return useIsMutating({ mutationKey: WRITE_KEY }) > 0;
}

/**
 * GET /admin/emails/members (board 1E). Every answered read writes one
 * access-log entry on the API (admin-emails.controller.ts), so the page
 * reads only while the list is open, once per opening and per page: never
 * from a cache, never again behind the admin's back, never retried.
 */
export function useMemberEmails(market: string, page: number) {
  return useQuery({
    queryKey: [...ROOT, "member-emails", market, page],
    queryFn: () =>
      fetchAdminEmailMembers(market, page, MEMBER_EMAILS_PAGE_SIZE),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}
