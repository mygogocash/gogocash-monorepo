"use client";

/**
 * Rewards and compensation (redesign page 4, #3511 / #4373).
 *
 * The frames and Given rewards come from the server (#4177, #3483, #4178).
 * Give gives ONE reward now through `POST /withdraw/create-conversion-reward`
 * (slice 1), or, while the server reports `reward_list` on, a list of up to
 * 50 rewards through `POST /admin/rewards/give` (slice 2a, #3504 S1), each
 * paying on its own. A list kept in this browser is always drawn, and a
 * single reward still waiting for an answer comes before a new list. Only a
 * head-office Super Admin or the Accountant sees Give, as both routes allow.
 */
import { useState, useSyncExternalStore } from "react";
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
import { SINGLE_FIRST, giveMode, rewardListSwitch } from "./rewardListModel";
import { GIVE_RULES, NO_GIVE_WORDS, mayGiveReward } from "./rewardsModel";

function subscribeToClientReady(): () => void {
  return () => undefined;
}

function clientReadySnapshot(): boolean {
  return true;
}

function serverReadySnapshot(): boolean {
  return false;
}

type Held = { key: string; singlePending: boolean; listSaved: boolean };

/**
 * What this browser holds, read once per mount: a single reward with no
 * clear answer, and a kept list. One that cannot be verified counts as held,
 * so its own give shows why.
 */
function readHeld(key: string, ready: boolean): Held {
  if (!ready || typeof window === "undefined") {
    return { key, singlePending: false, listSaved: false };
  }
  let singlePending: boolean;
  try {
    singlePending =
      readDurableRewardGrantCommand(window.localStorage)?.status === "pending";
  } catch {
    singlePending = true;
  }
  let listSaved: boolean;
  try {
    listSaved = readRewardListCommand(window.localStorage) !== null;
  } catch {
    listSaved = true;
  }
  return { key, singlePending, listSaved };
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
  const heldKey = `${clientReady}:${ownerId}`;
  const [held, setHeld] = useState<Held>(() => readHeld(heldKey, clientReady));
  if (held.key !== heldKey) {
    setHeld(readHeld(heldKey, clientReady));
  }
  const listSwitch = rewardListSwitch(featureStatus);
  const mode = giveMode({
    ready: clientReady,
    listSwitch,
    singlePending: held.singlePending,
    listSaved: held.listSaved,
  });

  async function onGiven(recordId: string | null) {
    setHighlightId(recordId);
    // The server's list and totals, read again before the page says it worked.
    await queryClient.invalidateQueries({ queryKey: ["admin", "rewards"] });
  }

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6">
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
          className="text-ggc-section-title text-ggc-ink m-0 font-bold"
        >
          Give a reward
        </h2>
        <Notice tone="rule">{GIVE_RULES}</Notice>
        {status === "loading" || (mayGive && mode === "loading") ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0" aria-busy="true">
            Loading…
          </p>
        ) : !mayGive ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {NO_GIVE_WORDS}
          </p>
        ) : mode === "list" ? (
          <GiveList
            key={ownerId}
            ownerId={ownerId}
            adminName={adminName}
            listOn={listSwitch === "on"}
            onGiven={onGiven}
          />
        ) : (
          <>
            {listSwitch === "on" && held.singlePending ? (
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
    </div>
  );
}
