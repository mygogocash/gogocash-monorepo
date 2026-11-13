"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import AuthProviderAvailabilityMatrix from "@/components/auth-provider-config/AuthProviderAvailabilityMatrix";
import AppMenuPanel from "@/components/market/AppMenuPanel";
import HomeLayoutPanel from "@/components/market/HomeLayoutPanel";
import MarketCmsOccupancy from "@/components/market/MarketCmsOccupancy";
import MarketSupplyPanel from "@/components/market/MarketSupplyPanel";
import { countryCodeToFlagEmoji } from "@/data/feeCountrySelectOptions";
import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { marketDisplayName } from "@/lib/marketFilter";
import { isHqCountrySet } from "@/lib/rbac/geoScope";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import { formatDateTimeLine } from "../format";
import { ButtonLink } from "../ui/Button";
import KeyValueList from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import {
  FeeRuleText,
  SignupsControl,
  WithdrawalsControl,
  useMarketSwitchFlow,
} from "./MarketSwitches";
import {
  COUNTRY_TABS,
  buildMarketRows,
  canSwitchMarket,
  countryTabHref,
  legalWords,
  parseCountryTab,
  type CountryTab,
  type MarketRow,
} from "./marketsModel";
import { useMarketsOverview } from "./useMarketsOverview";

/**
 * 1B, a country opened (`/markets/<code>`), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=markets. Sign-up and payouts is drawn on the
 * kit with the same switches and questions as the list. App menu, Home
 * layout, Sign-in options and Brands and shops keep the editors the classic
 * country page has today, unchanged, so turning the piece on loses no tool.
 * Those four are head office settings (founder decision, 2 Nov): an admin
 * limited to some countries sees them read only, in every country. Their
 * writes are Super Admin only on the server, so every other role (a viewer
 * can open the page with the piece on, #4263) reads them too.
 */
export default function MarketCountryPage({ market }: { market: string }) {
  // `useSearchParams` needs the boundary on a route with generateStaticParams.
  return (
    <Suspense
      fallback={
        <StateBlock
          variant="loading"
          shape="lines"
          label="Loading the country"
        />
      }
    >
      <CountryView market={market} />
    </Suspense>
  );
}

const HEAD_OFFICE_ONLY = "Read only. Only head office changes these settings.";
const SUPER_ADMIN_ONLY = "Read only. Changing markets needs a Super Admin.";

/**
 * A line the board draws whose server is not live yet: greyed "Waiting on the
 * server", never hidden and never a made-up value.
 */
function WaitingOnServer() {
  return <StateBlock variant="waiting">—</StateBlock>;
}

/**
 * The classic editor under the tab, with one line saying what it changes.
 * Read only, the editor sits in a disabled fieldset: every button, field and
 * switch in it is off without changing the classic editor itself, and its
 * links still go to the pages they name.
 */
function ClassicTab({
  intro,
  readOnly,
  children,
}: {
  intro: string;
  /** Why this admin cannot change these settings; null when they can. */
  readOnly: string | null;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <p className="text-ggc-body text-ggc-ink-muted m-0">{intro}</p>
      {readOnly ? (
        <>
          <Notice tone="rule">{readOnly}</Notice>
          <fieldset
            disabled
            className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
          >
            {children}
          </fieldset>
        </>
      ) : (
        children
      )}
    </section>
  );
}

function SignupTab({
  row,
  readOnly,
  onAsk,
}: {
  row: MarketRow;
  /** Why this admin cannot flip the switches; null when they can. */
  readOnly: string | null;
  onAsk: Parameters<typeof SignupsControl>[0]["onAsk"];
}) {
  const canEdit = readOnly === null;
  // The server keeps the admin's id (the JWT sub), so it reads as an ID with Copy.
  const setBy = row.setBy
    ? [
        {
          label: "Set by",
          value: row.setBy,
          mono: true,
          copy: { text: row.setBy, label: `Copy admin ID ${row.setBy}` },
        },
      ]
    : [];
  return (
    <div className="flex flex-col gap-4">
      {readOnly ? <Notice tone="rule">{readOnly}</Notice> : null}
      <KeyValueList
        labelWidth={140}
        parts={[
          {
            title: "Switches",
            items: [
              {
                label: "New sign-ups",
                value: (
                  <SignupsControl row={row} canEdit={canEdit} onAsk={onAsk} />
                ),
              },
              {
                label: "Withdrawals",
                value: (
                  <WithdrawalsControl
                    row={row}
                    canEdit={canEdit}
                    onAsk={onAsk}
                  />
                ),
              },
            ],
          },
          {
            title: "Set-up",
            items: [
              { label: "Fee rule", value: <FeeRuleText row={row} /> },
              {
                label: "Legal documents",
                value:
                  row.legalVariants === null
                    ? "—"
                    : legalWords(row.legalVariants),
              },
              { label: "App menu tabs", value: row.menu ?? "—" },
              { label: "Time zone", value: row.timezone },
              // Board 1B's three lines. Languages are what the server keeps
              // for the country; no server sends Money or Terms of use yet.
              {
                label: "Languages",
                value: row.languages ?? <WaitingOnServer />,
              },
              { label: "Money", value: <WaitingOnServer /> },
              { label: "Terms of use", value: <WaitingOnServer /> },
            ],
          },
          {
            title: "Last change",
            items: [
              {
                label: "Set",
                value: row.setAt
                  ? formatDateTimeLine(row.setAt)
                  : "Never set: the default state applies",
              },
              ...setBy,
              ...(row.holdReason
                ? [{ label: "Last reason given", value: row.holdReason }]
                : []),
            ],
          },
        ]}
      />
      <div className="flex flex-wrap gap-2">
        <ButtonLink href="/fee" size="sm">
          Open Fee structure
        </ButtonLink>
        <ButtonLink href="/legal" size="sm">
          Open Legal
        </ButtonLink>
      </div>
    </div>
  );
}

function CountryView({ market }: { market: string }) {
  const searchParams = useSearchParams();
  const tab: CountryTab = parseCountryTab(searchParams.get("tab"));
  const { apiRole, countrySet, ready } = usePermissions();
  // The server writes are @Roles('superadmin'); the mock sign-in reads
  // super_admin. A Super Admin limited to some countries switches only those.
  const canEditCode = (code: string) =>
    canSwitchMarket({ apiRole, countrySet }, code);

  // Read again on every visit; nothing is drawn from the cache until it answers.
  const { overview, current } = useMarketsOverview();
  const flow = useMarketSwitchFlow(overview, canEditCode);

  const row = overview.data
    ? buildMarketRows(
        overview.data.countries,
        overview.data.view,
        overview.data.chrome,
      ).find((item) => item.code === market)
    : undefined;
  const name = row?.name ?? marketDisplayName(market);
  const superAdmin = isSuperadminApiRole(apiRole);
  const readOnly = canEditCode(market)
    ? null
    : superAdmin
      ? `Read only. Your access does not cover ${name}.`
      : SUPER_ADMIN_ONLY;
  // The other four tabs are head office settings, and the server takes their
  // changes from a Super Admin only (`@Roles('superadmin')`), so anyone else,
  // a viewer included, reads them.
  const classicReadOnly = !superAdmin
    ? SUPER_ADMIN_ONLY
    : isHqCountrySet(countrySet)
      ? null
      : HEAD_OFFICE_ONLY;
  const loading = (
    <StateBlock
      variant="loading"
      shape="lines"
      count={6}
      label="Loading the country"
    />
  );

  let body: ReactNode;
  if (!ready) {
    // Until the admin's access is known, no editor or switch is drawn.
    body = loading;
  } else if (tab === "app-menu") {
    body = (
      <ClassicTab
        intro={`The bottom bar and the features members in ${name} see.`}
        readOnly={classicReadOnly}
      >
        <AppMenuPanel lockedMarket={market} />
      </ClassicTab>
    );
  } else if (tab === "home-layout") {
    body = (
      <ClassicTab
        intro={`The order of the home page sections in ${name}.`}
        readOnly={classicReadOnly}
      >
        <HomeLayoutPanel market={market} />
      </ClassicTab>
    );
  } else if (tab === "sign-in") {
    body = (
      <ClassicTab
        intro={`The social sign-ins members in ${name} see.`}
        readOnly={classicReadOnly}
      >
        <AuthProviderAvailabilityMatrix market={market} />
      </ClassicTab>
    );
  } else if (tab === "brands") {
    body = (
      <ClassicTab
        intro={`The brands, shops and home artwork set up for ${name}.`}
        readOnly={classicReadOnly}
      >
        <MarketCmsOccupancy market={market} />
        <MarketSupplyPanel market={market} />
      </ClassicTab>
    );
  } else if (overview.isPending || !current) {
    body = loading;
  } else if (overview.isError) {
    // 1F on the country page: no switch is drawn, nothing reads as closed.
    body = (
      <>
        <StateBlock
          variant="error"
          what={name}
          reason={getApiErrorMessage(
            overview.error,
            "The server did not answer. Try again in a moment.",
          )}
          onRetry={() => void overview.refetch()}
        />
        <Notice tone="rule">
          {`The switches stay hidden until ${name} loads, so it never looks closed by mistake.`}
        </Notice>
      </>
    );
  } else if (!row) {
    body = (
      <StateBlock
        variant="empty"
        title={`${market} is not in the country list`}
        text="Add it on Markets first."
        action={
          <ButtonLink href="/markets" size="sm">
            All markets
          </ButtonLink>
        }
      />
    );
  } else {
    body = <SignupTab row={row} readOnly={readOnly} onAsk={flow.ask} />;
  }

  return (
    <div className="font-ggc text-ggc-body text-ggc-ink relative flex w-full flex-col gap-6">
      <PageHeader
        title={`${countryCodeToFlagEmoji(market)} ${name}`}
        icon="globe"
        subtitle={[market, row?.isHome ? "Home country" : null, row?.timezone]
          .filter(Boolean)
          .join(" · ")}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        actions={
          <ButtonLink href="/markets" size="header" icon="arrowLeft">
            All markets
          </ButtonLink>
        }
        tabs={COUNTRY_TABS.map((item) => ({
          label: item.label,
          href: countryTabHref(market, item.key),
          current: item.key === tab,
        }))}
        tabsLabel={`${name} views`}
      />
      {body}
      {flow.ui}
    </div>
  );
}
