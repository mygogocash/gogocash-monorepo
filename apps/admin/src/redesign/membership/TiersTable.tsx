"use client";

import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  tierCashbackWords,
  tierPriceWords,
  type TierRow,
} from "./membershipModel";

const HEADING_ID = "membership-tiers-heading";
const NUMBER = new Intl.NumberFormat("en-US");

type Props = {
  tiers: readonly TierRow[];
  /**
   * Add a tier, Edit and Delete: a Super Admin whose markets include
   * Thailand. Tiers have no country, one THB list, so they are Thailand's
   * (#5287): any other admin only reads them.
   */
  canChange: boolean;
  /** A Super Admin whose markets leave out Thailand: says why there is no change. */
  outsideThailand: boolean;
  onAdd: () => void;
  onEdit: (tier: TierRow) => void;
  onDelete: (tier: TierRow) => void;
};

/** A drawn fact the server does not send: a greyed dash, never 0. */
function Waiting() {
  return (
    <StateBlock variant="waiting">
      <TextCell>—</TextCell>
    </StateBlock>
  );
}

function columns(
  canChange: boolean,
  onEdit: (tier: TierRow) => void,
  onDelete: (tier: TierRow) => void,
): DataTableColumn<TierRow>[] {
  const list: DataTableColumn<TierRow>[] = [
    {
      key: "tier",
      header: "Tier",
      width: "minmax(0, 1.6fr)",
      cell: (tier) => (
        <TextCell
          strong
          sub={tier.gives.length > 0 ? tier.gives.join(" · ") : undefined}
        >
          <span className="flex flex-wrap items-center gap-2">
            {tier.name}
            <StatusPill
              label={tier.isOn ? "On" : "Off"}
              tone={tier.isOn ? "positive" : "neutral"}
            />
          </span>
        </TextCell>
      ),
    },
    {
      key: "month",
      header: "Price a month",
      width: "150px",
      type: "money",
      cell: (tier) => <TextCell>{tierPriceWords(tier)}</TextCell>,
    },
    {
      key: "year",
      header: "Price a year",
      width: "120px",
      type: "money",
      cell: () => <Waiting />,
    },
    {
      key: "cashback",
      header: "Extra cashback",
      width: "110px",
      cell: (tier) => (
        <TextCell>{tierCashbackWords(tier.cashbackPercent)}</TextCell>
      ),
    },
    {
      key: "cap",
      header: "Monthly cap",
      width: "120px",
      type: "money",
      cell: () => <Waiting />,
    },
    {
      key: "members",
      header: "Members",
      width: "120px",
      cell: (tier) =>
        tier.members === null ? (
          <Waiting />
        ) : (
          <TextCell>{NUMBER.format(tier.members)}</TextCell>
        ),
    },
  ];
  if (canChange) {
    list.push({
      key: "actions",
      header: "Actions",
      hideHeader: true,
      width: "180px",
      align: "end",
      cell: (tier) => (
        <span className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Edit ${tier.name}`}
            onClick={() => onEdit(tier)}
          >
            Edit
          </Button>
          <Button
            variant="dangerOutline"
            size="sm"
            aria-label={`Delete ${tier.name}`}
            onClick={() => onDelete(tier)}
          >
            Delete
          </Button>
        </span>
      ),
    });
  }
  return list;
}

/**
 * The Tiers block of board 1A: one row per tier with what it gives, the
 * monthly price, the extra cashback and On or Off. The API keeps no yearly
 * price, monthly cap or member count on a tier, so those cells wait on the
 * server; the admin mock's count shows when the read carries one.
 */
export default function TiersTable({
  tiers,
  canChange,
  outsideThailand,
  onAdd,
  onEdit,
  onDelete,
}: Props) {
  return (
    <section
      aria-labelledby={HEADING_ID}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5">
          <h2
            id={HEADING_ID}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Tiers
          </h2>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            What each paid tier gives. Only a Super Admin can change prices.
          </p>
          {outsideThailand ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              Only admins whose markets include Thailand can change tiers: one
              THB tier list serves every country.
            </p>
          ) : null}
        </div>
        {canChange ? (
          <Button size="header" icon="plus" onClick={onAdd}>
            Add a tier
          </Button>
        ) : null}
      </div>
      {tiers.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No tiers yet"
          text="A tier sets what a paid member gets and its price."
        />
      ) : (
        <DataTable
          title="Tiers"
          columns={columns(canChange, onEdit, onDelete)}
          rows={tiers}
          rowKey={(tier) => tier.id}
          minWidth={920}
          stacked={{
            title: (tier) => `Tier ${tier.name}`,
            // The tier cell carries the On or Off pill, so it is a fact the
            // card shows, not one under More details (#5707 S12).
            facts: ["tier", "month", "cashback", "members"],
            action: canChange ? "actions" : undefined,
          }}
        />
      )}
    </section>
  );
}
