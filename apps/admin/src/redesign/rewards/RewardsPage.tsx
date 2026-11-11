"use client";

/**
 * Rewards and compensation (redesign page 4, #3511 / #4373).
 *
 * The frames and Given rewards come from the server (#4177, #3483, #4178).
 * Give gives ONE reward now through `POST /withdraw/create-conversion-reward`
 * (slice 1), or, while the server reports `reward_list` on, a list of up to
 * 50 rewards through `POST /admin/rewards/give` (slices 2a and 2b, #3504 S1
 * and S2), each paying on its own, now or, while `reward_schedule` is on, at
 * a later date and time. A single reward still waiting for an answer comes
 * first, then a list kept in this browser, always. Only a head-office Super
 * Admin or the Accountant sees Give, as both routes allow.
 *
 * What this browser holds is read at mount, again on every `storage` event
 * (another tab), when the single reward drawn before a kept list gets its
 * answer, and when the kept list closes (the 2a money review, LOW-1 and
 * LOW-3). When that single reward stops waiting with nothing saved, its
 * Retry was refused and not given: the kept list comes back with a focused
 * notice that says so (the 2b-1 review, round 2; #5421).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";

import { usePermissions } from "@/hooks/usePermissions";
import { useFeatureStatus } from "@/lib/api/featureStatusApi";
import { readDurableRewardGrantCommand } from "@/lib/rewardGrantCommand";
import { readRewardListCommand } from "@/lib/rewardListCommand";

import PageHeader from "../PageHeader";
import Notice from "../ui/Notice";
import GiveList from "./GiveList";
import GiveReward from "./GiveReward";
import GivenRewards from "./GivenRewards";
import RewardsFrames from "./RewardsFrames";
import type { GivenRewardsKindFilter } from "./givenRewardsModel";
import {
  LIST_AFTER_SINGLE,
  LIST_SCHEDULE_RULES,
  SINGLE_FIRST,
  SINGLE_FIRST_LIST_KEPT,
  SINGLE_REFUSED,
  giveMode,
  rewardListSwitch,
  rewardScheduleSwitch,
} from "./rewardListModel";
import { GIVE_RULES, NO_GIVE_WORDS, mayGiveReward } from "./rewardsModel";
import PageContainer from "../ui/PageContainer";

function subscribeToClientReady(): () => void {
  return () => undefined;
}

function clientReadySnapshot(): boolean {
  return true;
}

function serverReadySnapshot(): boolean {
  return false;
}

type Held = {
  key: string;
  singlePending: boolean;
  /** Any single reward command saved: pending, or confirmed with its receipt. */
  singleSaved: boolean;
  listSaved: boolean;
};

/**
 * What this browser holds: a single reward with no clear answer, and a kept
 * list. One that cannot be verified counts as held, so its own give shows
 * why.
 */
function readHeld(key: string, ready: boolean): Held {
  if (!ready || typeof window === "undefined") {
    return { key, singlePending: false, singleSaved: false, listSaved: false };
  }
  let singlePending: boolean;
  let singleSaved: boolean;
  try {
    const single = readDurableRewardGrantCommand(window.localStorage);
    singlePending = single?.status === "pending";
    singleSaved = single !== null;
  } catch {
    singlePending = true;
    singleSaved = true;
  }
  let listSaved: boolean;
  try {
    listSaved = readRewardListCommand(window.localStorage) !== null;
  } catch {
    listSaved = true;
  }
  return { key, singlePending, singleSaved, listSaved };
}

/**
 * The single reward drawn before a kept list stopped waiting with nothing
 * saved: a proven answer leaves its receipt saved, so this is a Retry that
 * was refused and released, not given (the 2b-1 review, round 2).
 */
function singleRefusedBetween(before: Held, after: Held): boolean {
  return (
    before.key === after.key &&
    before.singlePending &&
    before.listSaved &&
    !after.singlePending &&
    !after.singleSaved &&
    after.listSaved
  );
}

export default function RewardsPage() {
  const { data: session, status } = useSession();
  const { role, apiRole, isHq } = usePermissions();
  const queryClient = useQueryClient();
  const featureStatus = useFeatureStatus();
  const clientReady = useSyncExternalStore(
    subscribeToClientReady,
    clientReadySnapshot,
    serverReadySnapshot,
  );
  const ownerId = session?.user?.id ?? "";
  const adminName = session?.user?.name?.trim() ?? "";
  const signedIn = status === "authenticated" && ownerId !== "";
  const mayGive = signedIn && mayGiveReward(role, apiRole, isHq);
  const [kind, setKind] = useState<GivenRewardsKindFilter>("");
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [listAfterSingle, setListAfterSingle] = useState(false);
  // A count, so each refused single takes focus again.
  const [singleRefused, setSingleRefused] = useState(0);
  const giveHeadingRef = useRef<HTMLHeadingElement>(null);
  const listAfterSingleRef = useRef<HTMLDivElement>(null);
  const singleRefusedRef = useRef<HTMLDivElement>(null);
  const heldKey = `${clientReady}:${ownerId}`;
  const [held, setHeld] = useState<Held>(() => readHeld(heldKey, clientReady));
  if (held.key !== heldKey) {
    setHeld(readHeld(heldKey, clientReady));
  }
  // Adjusted during render, as the held key is (lint forbids setState in an
  // effect): a refused single while a list is kept says so, and takes back
  // the "list after single" line an earlier proven single left.
  const [heldSeen, setHeldSeen] = useState<Held>(held);
  if (heldSeen !== held) {
    setHeldSeen(held);
    if (singleRefusedBetween(heldSeen, held)) {
      setSingleRefused((count) => count + 1);
      setListAfterSingle(false);
    }
  }
  const listSwitch = rewardListSwitch(featureStatus);
  // #5421 review round 2, L1: on, off, or unknown while the read is loading
  // or failed; a later reward is held back unless it is on.
  const schedule = rewardScheduleSwitch(featureStatus.data);
  const scheduleOn = schedule === "on";
  const mode = giveMode({
    ready: clientReady,
    listSwitch,
    singlePending: held.singlePending,
    listSaved: held.listSaved,
  });

  // Another tab saved, answered or closed a reward command (the 2a money
  // review, LOW-1): read what this browser holds again, so the give drawn
  // here is the one that may act.
  useEffect(() => {
    if (!clientReady) return;
    function reread() {
      setHeld(readHeld(heldKey, true));
    }
    window.addEventListener("storage", reread);
    return () => window.removeEventListener("storage", reread);
  }, [clientReady, heldKey]);

  // Both held (the 2b-1 money review, LOW-2): a refused Retry discards the
  // single without a proven answer, and a storage event never fires in the
  // tab that wrote. Read again every second until one of them clears, so
  // the kept list is drawn as soon as the single stops waiting.
  useEffect(() => {
    if (!clientReady || !(held.singlePending && held.listSaved)) return;
    const timer = window.setInterval(() => {
      setHeld((previous) => {
        const next = readHeld(heldKey, true);
        return next.key === previous.key &&
          next.singlePending === previous.singlePending &&
          next.singleSaved === previous.singleSaved &&
          next.listSaved === previous.listSaved
          ? previous
          : next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [clientReady, heldKey, held.singlePending, held.listSaved]);

  useEffect(() => {
    if (listAfterSingle) listAfterSingleRef.current?.focus();
  }, [listAfterSingle]);
  useEffect(() => {
    if (singleRefused) singleRefusedRef.current?.focus();
  }, [singleRefused]);

  async function onGiven(recordId: string | null) {
    setHighlightId(recordId);
    // The server's list and totals, read again before the page says it worked.
    await queryClient.invalidateQueries({ queryKey: ["admin", "rewards"] });
    // A list kept in this browser waited behind this single reward; that
    // reward has its answer now, so the list is drawn without a reload.
    if (mode === "single" && held.listSaved) {
      setListAfterSingle(true);
      setSingleRefused(0);
      setHeld(readHeld(heldKey, clientReady));
    }
  }

  function onListClosed() {
    const next = readHeld(heldKey, clientReady);
    const nextMode = giveMode({
      ready: clientReady,
      listSwitch,
      singlePending: next.singlePending,
      listSaved: next.listSaved,
    });
    setListAfterSingle(false);
    setSingleRefused(0);
    // The list goes away (its switch is off): focus stays in this section.
    if (nextMode !== "list") giveHeadingRef.current?.focus();
    setHeld(next);
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Rewards and compensation"
        icon="gift"
        tile="plus"
        subtitle="Give members a giveaway, a prize or compensation. Each goes to their wallet and is logged with who gave it and why."
      />
      <RewardsFrames kind={kind} onKindChange={setKind} />
      <section
        aria-labelledby="give-reward-heading"
        className="flex flex-col gap-4"
      >
        <h2
          id="give-reward-heading"
          ref={giveHeadingRef}
          tabIndex={-1}
          className="text-ggc-section-title text-ggc-ink m-0 font-bold"
        >
          Give a reward
        </h2>
        <Notice tone="rule">
          {mode === "list" && scheduleOn ? LIST_SCHEDULE_RULES : GIVE_RULES}
        </Notice>
        {status === "loading" || (mayGive && mode === "loading") ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0" aria-busy="true">
            Loading…
          </p>
        ) : !mayGive ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {NO_GIVE_WORDS}
          </p>
        ) : mode === "list" ? (
          <>
            {listAfterSingle ? (
              <Notice
                ref={listAfterSingleRef}
                tabIndex={-1}
                tone="confirmation"
              >
                {LIST_AFTER_SINGLE}
              </Notice>
            ) : null}
            {singleRefused ? (
              <Notice ref={singleRefusedRef} tabIndex={-1} tone="rule">
                {SINGLE_REFUSED}
              </Notice>
            ) : null}
            <GiveList
              key={ownerId}
              ownerId={ownerId}
              adminName={adminName}
              listOn={listSwitch === "on"}
              schedule={schedule}
              onGiven={onGiven}
              onClosed={onListClosed}
            />
          </>
        ) : (
          <>
            {held.singlePending && held.listSaved ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                {SINGLE_FIRST_LIST_KEPT}
              </p>
            ) : listSwitch === "on" && held.singlePending ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                {SINGLE_FIRST}
              </p>
            ) : null}
            <GiveReward
              key={ownerId}
              ownerId={ownerId}
              adminName={adminName}
              onGiven={onGiven}
            />
          </>
        )}
      </section>
      <GivenRewards
        kind={kind}
        onKindChange={setKind}
        highlightId={highlightId}
      />
    </PageContainer>
  );
}
