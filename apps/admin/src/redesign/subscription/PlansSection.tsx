"use client";

import { useId, type ReactNode, type Ref } from "react";

import type { SubscriptionPlan } from "@/types/adminModules";

import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { daysWords, planStatusPill, priceWords } from "./subscriptionModel";

type Props = {
  plans: readonly SubscriptionPlan[];
  /**
   * Add a plan and each Edit: a Super Admin whose markets include Thailand.
   * The plans are one THB list, so they are Thailand's (#5287).
   */
  mayEdit: boolean;
  /** A Super Admin whose markets leave out Thailand: says why there is no change. */
  outsideThailand: boolean;
  onAdd: () => void;
  onEdit: (plan: SubscriptionPlan) => void;
  /** The Plans heading, so the page can move focus to it. */
  headingRef?: Ref<HTMLHeadingElement>;
};

const COUNT = new Intl.NumberFormat("en-US");

/**
 * Board 1A's Plans card: one row per plan with its name and Active or
 * Inactive, the price, free trial, the subscribers in the admin's markets and
 * Edit; Add a plan in the head. No grace days: no record stores them (#5286).
 */
export default function PlansSection({
  plans,
  mayEdit,
  outsideThailand,
  onAdd,
  onEdit,
  headingRef,
}: Props) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-ggc-2xl border-ggc-line bg-ggc-surface flex min-w-0 flex-col border px-6 pt-5 pb-1"
    >
      <div className="flex flex-wrap items-center gap-3 pb-3">
        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-0.5">
          <h2
            ref={headingRef}
            id={headingId}
            tabIndex={-1}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Plans
          </h2>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            What members can subscribe to.
          </p>
          {outsideThailand ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              Only admins whose markets include Thailand can change plans: one
              THB plan list serves every country.
            </p>
          ) : null}
        </div>
        {mayEdit ? (
          <Button variant="secondary" size="header" icon="plus" onClick={onAdd}>
            Add a plan
          </Button>
        ) : null}
      </div>
      {plans.length === 0 ? (
        <p className="border-ggc-line text-ggc-body text-ggc-ink-muted m-0 border-t py-4">
          No plans yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <ul className="m-0 flex min-w-[760px] list-none flex-col p-0">
            {plans.map((plan, index) => (
              <PlanRow
                // A plan read with no ID keeps a key.
                key={plan.id || `plan-${index}`}
                plan={plan}
                mayEdit={mayEdit}
                onEdit={onEdit}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function PlanRow({
  plan,
  mayEdit,
  onEdit,
}: {
  plan: SubscriptionPlan;
  mayEdit: boolean;
  onEdit: (plan: SubscriptionPlan) => void;
}) {
  const nameId = useId();
  const reasonId = useId();
  // A plan read with no ID has nothing to save to: Edit is off, and says
  // why, until the server sends one.
  const editable = Boolean(plan.id);
  return (
    <li
      aria-labelledby={nameId}
      className="border-ggc-line grid grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))_96px] items-center gap-4 border-t py-4"
    >
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <span
          id={nameId}
          className="text-ggc-body text-ggc-ink font-bold [overflow-wrap:anywhere]"
        >
          {plan.name}
        </span>
        <StatusPill {...planStatusPill(plan.status)} />
      </span>
      <Fact label="Price" value={priceWords(plan)} />
      <Fact label="Free trial" value={daysWords(plan.trialDays)} />
      {/* A read with no count (an older server) waits on the server. */}
      <Fact
        label="Subscribers"
        value={
          plan.subscriberCount === null
            ? null
            : COUNT.format(plan.subscriberCount)
        }
      />
      <span className="flex flex-col items-end gap-1">
        {mayEdit ? (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Edit ${plan.name}`}
            disabled={!editable}
            aria-describedby={editable ? undefined : reasonId}
            onClick={() => onEdit(plan)}
          >
            Edit
          </Button>
        ) : null}
        {mayEdit && !editable ? (
          <span
            id={reasonId}
            className="text-ggc-caption text-ggc-ink-muted text-right"
          >
            Waiting on the server
          </span>
        ) : null}
      </span>
    </li>
  );
}

/** One fact of a plan; null is a fact with no server yet, drawn waiting. */
function Fact({ label, value }: { label: string; value: string | null }) {
  const figure = (text: ReactNode) => (
    <span className="text-ggc-body text-ggc-ink font-medium tabular-nums">
      {text}
    </span>
  );
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-ggc-caption text-ggc-ink-faint">{label}</span>
      {value === null ? (
        <StateBlock variant="waiting">{figure(EMPTY_VALUE)}</StateBlock>
      ) : (
        figure(value)
      )}
    </div>
  );
}
