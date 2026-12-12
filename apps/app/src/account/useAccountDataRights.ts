import { useCallback, useEffect, useRef, useState } from "react";

import { useAccountClosurePayoutStep } from "@mobile/account/useAccountClosurePayoutStep";
import { isGoGoPassSubscriptionStatus } from "@mobile/api/billingTypes";
import type { UserProfileResponse } from "@mobile/api/profileTypes";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { maskEmailForDisplay } from "@mobile/auth/maskEmail";
import { forgetRememberedSignIn } from "@mobile/auth/rememberedSignIn";
import {
  type MobileSessionIdentity,
  mobileSessionMatchesIdentity,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { useMobileLogout } from "@mobile/auth/useMobileLogout";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { createCustomerBillingApi } from "@mobile/billing/api";
import { getMobileEnv } from "@mobile/config/env";
import { useToast } from "@mobile/hooks/useToast";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import { createPdpaApi, pdpaExportErrorMessage } from "@mobile/pdpa/api";

/**
 * #1429 — the word a member must type to confirm account deletion.
 *
 * Case-sensitive on purpose: "delete" is what someone types by habit, "DELETE"
 * is what they type because they read the instruction and meant it. Not
 * translated — the member types these exact latin characters regardless of
 * locale, so translating it would make the gate unpassable for anyone whose
 * keyboard does not produce the localised word.
 */
export const ACCOUNT_DELETION_CONFIRM_WORD = "DELETE";

export type DeletionBillingCheck = "active" | "idle" | "inactive" | "unknown";

/**
 * Where the deletion warning's "manage subscription" pointer goes. Today's page
 * links the server-verified management URL, or nothing; v2's per-store
 * `elsewhere` note needs its newer billing contract, so it is never produced here.
 */
export type GoGoPassManageLink =
  | { readonly kind: "link"; readonly url: string }
  | { readonly kind: "elsewhere" }
  | { readonly kind: "none" };

/** A page's own words for two confirmations, already in the member's language; today's words otherwise. */
export type DataRightsWords = {
  deletionScheduled: string;
  exportSent: (maskedEmail: string | null) => string;
};

/** A purge date and the account it belongs to. */
type DeletionSchedule = { readonly date: string; readonly owner: MobileSessionIdentity };

function scheduledDate(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/**
 * PDPA data portability + erasure, shared by today's page and the design-mix
 * page so both run one set of rules. The account settings screen calls it once,
 * above its width switch, and hands the result to whichever page shows, so a
 * typed DELETE, an open confirm step and a request in flight survive crossing
 * the desktop line (slice 1.4). Export posts to Nest POST /pdpa/data-export.
 * Deletion is REAL (Google Play policy, 2026-07-11): a two-step confirm POSTs
 * /user/account-deletion — the backend schedules a 30-day anonymizing purge,
 * cancellable within the window — then the session signs out.
 */
export function useAccountDataRights(words?: DataRightsWords) {
  const tc = useCopy();
  const { locale } = useLocale();
  const toast = useToast();
  const { logout } = useMobileLogout();
  // #3113 decision 17: the balance step's read; today's page runs the same hook.
  const { read: readClosurePayout, reset: resetClosurePayout, state: closurePayoutState } = useAccountClosurePayoutStep();
  const [confirmingDeletion, setConfirmingDeletion] = useState(false);
  const [deletionBillingCheck, setDeletionBillingCheck] = useState<DeletionBillingCheck>("idle");
  const [deletionManageLink, setDeletionManageLink] = useState<GoGoPassManageLink>({ kind: "none" });
  const [deletionCheckPending, setDeletionCheckPending] = useState(false);
  /*
   * #1429 — the typed confirmation.
   *
   * Deleting an account is irreversible and takes the member's cashback balance
   * and history with it, but the guard was a second press of the SAME button in
   * the SAME position: an accidental double tap, a fat-finger while scrolling,
   * or a curious tap to see what happens all reached the same outcome as a
   * deliberate decision. A word no mis-tap can produce is the cheapest guard
   * that actually separates intent from accident.
   */
  const [deletionConfirmText, setDeletionConfirmText] = useState("");
  const [deletionPending, setDeletionPending] = useState(false);
  /*
   * The deletion request is on its way and has not answered; the sign-out after
   * it is not counted. One change to the deletion goes to the server at a time
   * (#9048 review): Keep my account waits while this is true and a deletion
   * waits while a Keep is on its way, so the server takes the two in the order
   * they were pressed and the answer filed last is the newest. Keep opens again
   * once the answer is in, even while sign-out runs (#9044 review).
   */
  const [deletionSending, setDeletionSending] = useState(false);
  /*
   * The scheduled purge date, read from GET /user/profile.
   *
   * `POST /user/account-deletion/cancel` shipped without a caller, so the 30-day
   * grace window was real on the server and unreachable in the app — a member
   * who changed their mind had to open a support ticket. Requesting deletion
   * signs the session out, so this state is what a member sees when they sign
   * back in during the window.
   *
   * Absent means no deletion pending: Mongo omits unset fields, so a profile
   * response without the key is the normal case and must render nothing.
   *
   * Kept with its account (#9044 review): it shows only while that account is
   * signed in, so another account signing in under an open page never sees it.
   */
  const [deletionSchedule, setDeletionSchedule] = useState<DeletionSchedule | null>(null);
  const deletionReadRef = useRef<"failed" | "idle" | "loaded" | "reading">("idle");
  // Moves on when a deletion or a cancel files the schedule itself, so a
  // profile read that started before it cannot overwrite it when it lands.
  const deletionReadGenerationRef = useRef(0);
  const [deletionReadAttempt, setDeletionReadAttempt] = useState(0);
  const [cancelPending, setCancelPending] = useState(false);
  const [exportPending, setExportPending] = useState(false);
  const exportPendingRef = useRef(false);
  // The deletion guards read refs, as export does. A second call from the same
  // render reads the state as it was before the first call, so both would pass
  // (#9050 review). Each ref is set before the first await and cleared with its state.
  const deletionPendingRef = useRef(false);
  const deletionSendingRef = useRef(false);
  const cancelPendingRef = useRef(false);
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(sessionSnapshot);
  const sectionOwnerRef = useRef(snapshotIdentity);
  if (!sectionOwnerRef.current && snapshotIdentity) {
    sectionOwnerRef.current = snapshotIdentity;
  }
  const sectionReady = Boolean(sectionOwnerRef.current);
  const deletionConfirmed = !confirmingDeletion || deletionConfirmText === ACCOUNT_DELETION_CONFIRM_WORD;
  const deletionOwnerRef = useRef(sectionOwnerRef.current);
  const deletionScheduledFor =
    deletionSchedule && mobileSessionMatchesIdentity(sessionSnapshot, deletionSchedule.owner) ? deletionSchedule.date : null;

  useEffect(() => {
    if (
      confirmingDeletion &&
      deletionOwnerRef.current &&
      snapshotIdentity &&
      !mobileSessionMatchesIdentity(sessionSnapshot, deletionOwnerRef.current)
    ) {
      deletionOwnerRef.current = null;
      setConfirmingDeletion(false);
      setDeletionConfirmText("");
      setDeletionBillingCheck("idle");
      setDeletionManageLink({ kind: "none" });
      resetClosurePayout();
    }
  }, [confirmingDeletion, resetClosurePayout, sessionSnapshot, snapshotIdentity]);

  // Read the pending-deletion state so the grace window is visible and
  // cancellable. Best-effort: a failed profile read must not block the export or
  // deletion actions, so it simply leaves the notice hidden until a retry.
  // It is the section owner's read: the client refuses it once another account
  // holds the session, so an answer is never filed under the wrong account.
  // The owner is set once, so sectionReady turning true is the owner arriving.
  useEffect(() => {
    const sectionOwner = sectionOwnerRef.current;
    if (!sectionReady || !sectionOwner) {
      return;
    }
    let cancelled = false;
    const generation = deletionReadGenerationRef.current;
    deletionReadRef.current = "reading";
    const readDeletionState = async () => {
      try {
        const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
        if (!client) {
          throw new Error("No session client");
        }
        const profile = (await client.get("/user/profile", { expectedSessionIdentity: sectionOwner })) as
          | UserProfileResponse
          | null
          | undefined;
        if (cancelled || generation !== deletionReadGenerationRef.current) {
          return;
        }
        const date = scheduledDate(profile?.deletion_scheduled_for);
        setDeletionSchedule(date ? { date, owner: sectionOwner } : null);
        deletionReadRef.current = "loaded";
      } catch {
        // Leave the notice hidden rather than guessing at deletion state.
        if (!cancelled && generation === deletionReadGenerationRef.current) {
          deletionReadRef.current = "failed";
        }
      }
    };
    void readDeletionState();
    return () => {
      cancelled = true;
    };
  }, [deletionReadAttempt, sectionReady]);

  /**
   * Reads the deletion state again, but only after a read failed: a read that
   * worked or is still on its way is left alone, and nothing the member typed
   * or sent is touched. The screen calls it when the width crosses the desktop
   * line, the moment a remount used to repeat the read (#9044 review).
   */
  const retryDeletionStateRead = useCallback(() => {
    if (deletionReadRef.current === "failed") {
      setDeletionReadAttempt((attempt) => attempt + 1);
    }
  }, []);

  /**
   * Files the schedule a deletion or a cancel has just set on the server. It
   * stands in for a read, so a read still on its way is set aside and no retry
   * follows (#9044 review).
   */
  const commitDeletionSchedule = (schedule: DeletionSchedule | null) => {
    deletionReadGenerationRef.current += 1;
    deletionReadRef.current = "loaded";
    setDeletionSchedule(schedule);
  };

  const submitExportRequest = async () => {
    if (exportPendingRef.current) {
      return;
    }
    exportPendingRef.current = true;
    setExportPending(true);
    try {
      const env = getMobileEnv();
      const sessionStore = await getSharedSessionStore();
      const initiatingSession = await sessionStore?.getSession();
      const requestIdentity = sectionOwnerRef.current;
      if (
        !sessionStore ||
        !initiatingSession ||
        !requestIdentity ||
        !mobileSessionMatchesIdentity(initiatingSession, requestIdentity)
      ) {
        throw new Error("No authenticated session is available.");
      }
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        toast.show(tc(toastErrorMessages.submitRequestFailed));
        return;
      }
      await createPdpaApi(client, requestIdentity).requestDataExport({
        // The PDPA export email ships in en/th only; other locales (vi, M2)
        // receive the English export until a translated template exists.
        locale: locale === "th" ? "th" : "en",
      });
      const currentSession = await sessionStore.getSession();
      if (!mobileSessionMatchesIdentity(currentSession, requestIdentity)) {
        throw new Error("The signed-in account changed during data export.");
      }
      const email = typeof initiatingSession.email === "string" ? initiatingSession.email.trim() : "";
      const masked = email ? maskEmailForDisplay(email) : null;
      toast.show(
        words
          ? words.exportSent(masked)
          : masked
            ? `${tc("Request submitted")} — we'll email ${masked}`
            : tc("Request submitted"),
      );
    } catch (error) {
      toast.show(tc(pdpaExportErrorMessage(error)));
    } finally {
      exportPendingRef.current = false;
      setExportPending(false);
    }
  };

  const requestAccountDeletion = async () => {
    if (!confirmingDeletion) {
      // Shut too while a deletion's sign-out runs: Keep can end the step under it,
      // and a new step would belong to that sign-out (#9050 review).
      if (deletionCheckPending || deletionPendingRef.current) {
        return;
      }
      setDeletionCheckPending(true);
      try {
        const sessionStore = await getSharedSessionStore();
        const ownerIdentity = sectionOwnerRef.current;
        if (
          !sessionStore ||
          !ownerIdentity ||
          !mobileSessionMatchesIdentity(await sessionStore.getSession(), ownerIdentity)
        ) {
          toast.show(tc(toastErrorMessages.submitRequestFailed));
          return;
        }
        // #3113 decision 17: the balance read runs beside the GoGoPass check and is
        // never awaited, so it can neither block nor slow a deletion.
        void readClosurePayout(ownerIdentity);
        let billingCheck: "active" | "inactive" | "unknown" = "unknown";
        let manageLink: GoGoPassManageLink = { kind: "none" };
        try {
          const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
          if (client) {
            const status = await createCustomerBillingApi(client, ownerIdentity).getGoGoPassStatus();
            if (isGoGoPassSubscriptionStatus(status)) {
              // As today's page: the verified management URL when the server sent one.
              manageLink = status.managementUrl ? { kind: "link", url: status.managementUrl } : { kind: "none" };
              billingCheck = status.enabled ? (status.isActive ? "active" : "inactive") : "unknown";
            } else {
              billingCheck = "unknown";
            }
          }
        } catch {
          billingCheck = "unknown";
        }
        deletionOwnerRef.current = ownerIdentity;
        setDeletionBillingCheck(billingCheck);
        setDeletionManageLink(manageLink);
        setConfirmingDeletion(true);
      } catch {
        resetClosurePayout();
        toast.show(tc(toastErrorMessages.submitRequestFailed));
      } finally {
        setDeletionCheckPending(false);
      }
      return;
    }
    // #1429 — the word is the gate. Enforced here as well as on the button's
    // `disabled` prop, so a replayed or programmatic press cannot slip past a
    // guard that is only visual.
    if (deletionConfirmText !== ACCOUNT_DELETION_CONFIRM_WORD) {
      return;
    }
    if (deletionPendingRef.current || cancelPendingRef.current) {
      return;
    }
    deletionPendingRef.current = true;
    deletionSendingRef.current = true;
    setDeletionPending(true);
    setDeletionSending(true);
    try {
      const sessionStore = await getSharedSessionStore();
      const initiatingSession = await sessionStore?.getSession();
      const requestIdentity = deletionOwnerRef.current;
      if (!sessionStore || !requestIdentity || !mobileSessionMatchesIdentity(initiatingSession, requestIdentity)) {
        deletionOwnerRef.current = null;
        setConfirmingDeletion(false);
        setDeletionConfirmText("");
        throw new Error("No authenticated session is available.");
      }
      const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
      if (!client) {
        throw new Error("No session client");
      }
      const response = await client.post<{ deletionScheduledFor?: unknown } | null | undefined>(
        "/user/account-deletion",
        undefined,
        undefined,
        { expectedSessionIdentity: requestIdentity },
      );
      // The date the server set, kept for this account before sign-out starts,
      // so Keep my account shows even if sign-out never finishes (#9044 review).
      const committed = scheduledDate(response?.deletionScheduledFor);
      if (committed) {
        commitDeletionSchedule({ date: committed, owner: requestIdentity });
      }
      deletionSendingRef.current = false;
      setDeletionSending(false);
      // Sign-in B1: Welcome back must not greet a deleted account by name.
      // Forgotten whoever is signed in by now: the phone holds one memory.
      await forgetRememberedSignIn();
      toast.show(words?.deletionScheduled ?? tc("Deletion scheduled. Your account will be permanently removed in 30 days."));
      const currentSession = await sessionStore.getSession();
      if (!mobileSessionMatchesIdentity(currentSession, requestIdentity)) {
        return;
      }
      const currentAccessToken = resolveMobileSessionIdentity(currentSession)?.accessToken;
      if (currentAccessToken) {
        await logout({ expectedAccessToken: currentAccessToken });
      }
    } catch {
      toast.show(tc("Could not complete your request. Please try again."));
    } finally {
      deletionPendingRef.current = false;
      deletionSendingRef.current = false;
      setDeletionPending(false);
      setDeletionSending(false);
      setConfirmingDeletion(false);
      setDeletionConfirmText("");
      setDeletionBillingCheck("idle");
      setDeletionManageLink({ kind: "none" });
      resetClosurePayout();
    }
  };

  /** Ends the confirm step: its owner, the typed word, the GoGoPass check and the balance box. */
  const endDeletionStep = () => {
    deletionOwnerRef.current = null;
    setConfirmingDeletion(false);
    setDeletionConfirmText("");
    setDeletionBillingCheck("idle");
    setDeletionManageLink({ kind: "none" });
    resetClosurePayout();
  };

  /** Leaves the confirm step without deleting (the design-mix page's ยกเลิก and back arrow). */
  const closeDeletion = () => {
    if (deletionPendingRef.current) {
      return;
    }
    endDeletionStep();
  };

  const cancelScheduledDeletion = async () => {
    if (cancelPendingRef.current || deletionSendingRef.current) {
      return;
    }
    cancelPendingRef.current = true;
    setCancelPending(true);
    try {
      const requestIdentity = deletionOwnerRef.current ?? sectionOwnerRef.current;
      const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
      if (!client) {
        throw new Error("No session client");
      }
      await client.post(
        "/user/account-deletion/cancel",
        undefined,
        undefined,
        requestIdentity ? { expectedSessionIdentity: requestIdentity } : undefined,
      );
      // Clear locally rather than refetching: the member needs immediate
      // confirmation that the account is staying, and the server has already
      // cleared both deletion fields.
      commitDeletionSchedule(null);
      // Keeping the account also ends a delete step still open from the wide
      // page, so the phone does not open it the moment the date goes. It ends
      // even while the sign-out a deletion started is still on its way, which
      // Cancel waits for: the phone would otherwise open the delete page, its
      // DELETE still typed, until sign-out settles (#9048 review).
      endDeletionStep();
      toast.show(tc("Your account will not be deleted."));
    } catch {
      // Leave the notice in place on failure — clearing it would tell the member
      // the deletion is cancelled when it is still scheduled.
      toast.show(tc("Could not complete your request. Please try again."));
    } finally {
      cancelPendingRef.current = false;
      setCancelPending(false);
    }
  };

  return {
    cancelPending,
    cancelScheduledDeletion,
    closeDeletion,
    closurePayout: closurePayoutState,
    confirmingDeletion,
    deletionBillingCheck,
    deletionCheckPending,
    deletionConfirmText,
    deletionConfirmed,
    deletionManageLink,
    deletionPending,
    deletionScheduledFor,
    deletionSending,
    exportPending,
    requestAccountDeletion,
    retryDeletionStateRead,
    sectionReady,
    setDeletionConfirmText,
    submitExportRequest,
  };
}

/** One owner's export and deletion state and actions, as a page receives them. */
export type AccountDataRights = ReturnType<typeof useAccountDataRights>;
