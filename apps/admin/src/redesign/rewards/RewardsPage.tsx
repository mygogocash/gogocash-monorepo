"use client";

/**
 * Rewards and compensation (redesign page 4, #3511 / #4373 slice 1).
 *
 * The frames and Given rewards come from the server (#4177, #3483, #4178).
 * Give gives ONE reward now through `POST /withdraw/create-conversion-reward`,
 * with the member checked as you type (BE-05) and Type, Reference and
 * Reason sent. The list of several rewards and the paid date and time are
 * greyed until #3504 S1 and S2 ship. Only a head-office Super Admin or the
 * Accountant sees Give, as the route allows.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";

import { usePermissions } from "@/hooks/usePermissions";

import PageHeader from "../PageHeader";
import Notice from "../ui/Notice";
import GiveReward from "./GiveReward";
import GivenRewards from "./GivenRewards";
import RewardsFrames from "./RewardsFrames";
import type { GivenRewardsKindFilter } from "./givenRewardsModel";
import { GIVE_RULES, NO_GIVE_WORDS, mayGiveReward } from "./rewardsModel";

export default function RewardsPage() {
  const { data: session, status } = useSession();
  const { role, apiRole, isHq } = usePermissions();
  const queryClient = useQueryClient();
  const ownerId = session?.user?.id ?? "";
  const adminName = session?.user?.name?.trim() ?? "";
  const signedIn = status === "authenticated" && ownerId !== "";
  const mayGive = signedIn && mayGiveReward(role, apiRole, isHq);
  const [kind, setKind] = useState<GivenRewardsKindFilter>("");
  const [highlightId, setHighlightId] = useState<string | null>(null);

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
        {status === "loading" ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0" aria-busy="true">
            Loading…
          </p>
        ) : mayGive ? (
          <GiveReward
            key={ownerId}
            ownerId={ownerId}
            adminName={adminName}
            onGiven={onGiven}
          />
        ) : (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {NO_GIVE_WORDS}
          </p>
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
