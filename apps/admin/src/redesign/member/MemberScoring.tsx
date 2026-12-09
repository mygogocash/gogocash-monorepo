"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";

import {
  getCreditScoreAudit,
  getCreditScoreConfig,
  getCreditScoreDetail,
  putCreditScoreOverride,
} from "@/lib/api/adminModulesApi";
import { getScoreHistory } from "@/lib/api/adminV2MembersQuestApi";
import { formatDate } from "@/lib/dateFormat";
import { validateBoundedAmount } from "@/lib/formValidation";

import { FrameIcon, type FrameIconName } from "../frame/frameIcons";
import Button from "../ui/Button";
import { countWords } from "../ui/CountBadge";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import ErrorLine from "../ui/ErrorLine";
import { focusLabeled } from "../ui/focusLabeled";
import RangeToggle, { SCORE_RANGES } from "../ui/RangeToggle";
import StatusPill from "../ui/StatusPill";

import {
  auditLines,
  factorBars,
  historyFromScorePoints,
  scoreChart,
  scoreHistoryQuery,
  tierStat,
  type AuditLine,
  type ScoreRange,
} from "./memberBenefits";
import {
  DrillBlock,
  FORM_BOX,
  FORM_CONTROL,
  FORM_FIELD,
  FORM_LABEL,
} from "./MemberDrill";

const REASONS = [
  { value: "support_adjustment", label: "Support adjustment" },
  { value: "fraud_review", label: "Fraud review" },
  { value: "goodwill", label: "Goodwill" },
  { value: "other", label: "Other reason" },
] as const;

const AUDIT_COLUMNS: readonly DataTableColumn<AuditLine>[] = [
  {
    key: "date",
    header: "Date",
    width: "150px",
    cell: (row) => <TextCell sub={row.time}>{row.date}</TextCell>,
  },
  {
    key: "change",
    header: "Change",
    width: "120px",
    cell: (row) => <TextCell strong>{row.change}</TextCell>,
  },
  {
    key: "reason",
    header: "Reason",
    width: "minmax(0, 1fr)",
    cell: (row) => <TextCell>{row.reason}</TextCell>,
  },
  {
    key: "by",
    header: "Changed by",
    width: "190px",
    cell: (row) => <StatusPill label={row.by} tone="neutral" sub={row.byId} />,
  },
];

// control-ok: the board's 36px head button, 12px each side.
const HEAD_BUTTON =
  "inline-flex h-9 shrink-0 items-center rounded-ggc-md border border-ggc-accent bg-ggc-accent px-3 font-ggc text-ggc-body font-medium text-ggc-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

function Stat({
  icon,
  label,
  value,
  sub,
}: {
  icon: FrameIconName;
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="border-ggc-line rounded-ggc-xl bg-ggc-surface flex flex-col gap-1 border px-4 py-3.5">
      <span className="text-ggc-body text-ggc-ink-muted flex items-center gap-1.5">
        <FrameIcon name={icon} size={16} className="shrink-0" />
        {label}
      </span>
      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-ggc-section-title text-ggc-ink font-bold">
          {value}
        </span>
        {sub ? (
          <span className="text-ggc-caption text-ggc-ink-faint">{sub}</span>
        ) : null}
      </span>
    </div>
  );
}

function TwoColumnRows({
  title,
  rows,
}: {
  title: string;
  rows: readonly { label: string; value: string }[];
}) {
  return (
    <div className="border-ggc-line rounded-ggc-xl bg-ggc-surface flex min-w-0 flex-col gap-3 border p-4">
      <span className="text-ggc-body text-ggc-ink font-bold">{title}</span>
      <dl className="m-0 flex flex-col gap-1.5">
        {rows.map((row) => (
          <div key={row.label} className="flex justify-between gap-3">
            <dt className="text-ggc-body text-ggc-ink-muted">{row.label}</dt>
            <dd className="text-ggc-body text-ggc-ink m-0 text-right font-medium">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const percent = (weight: number) =>
  `${Math.round(weight <= 1 ? weight * 100 : weight)}%`;

const OVERRIDE_FIELDS = {
  newScore: "New score",
  reason: "Reason",
} as const;

/** The credit score half of board 3A, from the classic Scoring panel's reads. */
export default function MemberScoring({
  userId,
  listHref,
}: {
  userId: string;
  listHref?: string;
}) {
  const queryClient = useQueryClient();
  const [range, setRange] = useState<ScoreRange>("6M");
  const [score, setScore] = useState("");
  const [reason, setReason] = useState<string>("support_adjustment");
  const [otherReason, setOtherReason] = useState("");
  const [configOpen, setConfigOpen] = useState(false);
  const configRef = useRef<HTMLDivElement>(null);

  const detailQ = useQuery({
    queryKey: ["admin", "credit", "detail", userId],
    queryFn: () => getCreditScoreDetail(userId),
    enabled: Boolean(userId),
  });
  const historyQuery = scoreHistoryQuery(range);
  const historyQ = useQuery({
    queryKey: ["admin", "credit", "history", userId, range],
    queryFn: () => getScoreHistory(userId, historyQuery),
    enabled: Boolean(userId),
    retry: false,
  });
  const auditQ = useQuery({
    queryKey: ["admin", "credit", "audit", userId],
    queryFn: () => getCreditScoreAudit(userId),
    enabled: Boolean(userId),
  });
  const configQ = useQuery({
    queryKey: ["admin", "credit", "config"],
    queryFn: getCreditScoreConfig,
  });
  const override = useMutation({
    mutationFn: () =>
      putCreditScoreOverride(userId, {
        newScore: Number(score),
        reason: reason === "other" ? otherReason.trim() : reason,
      }),
    onSuccess: () => {
      toast.success("Override saved");
      setScore("");
      setOtherReason("");
      void queryClient.invalidateQueries({ queryKey: ["admin", "credit"] });
    },
  });
  const replayOverride = () => {
    if (override.isPending) return;
    override.mutate();
  };

  useEffect(() => {
    if (configOpen) configRef.current?.scrollIntoView({ block: "start" });
  }, [configOpen]);

  const detail = detailQ.data;
  const config = configQ.data;
  const audit = auditLines(auditQ.data ?? []);
  const chart =
    historyQ.data && historyQ.data.points.length > 0
      ? scoreChart(historyFromScorePoints(historyQ.data.points), range, {
          alreadyRanged: true,
        })
      : null;
  const tier = tierStat(detail?.tier, config);
  const factors = factorBars(detail?.factors ?? []);
  const submit = () => {
    const error = validateBoundedAmount(score, "Score", 0, 1000);
    if (error) {
      toast.error(error);
      return;
    }
    if (reason === "other" && !otherReason.trim()) {
      toast.error("Please enter a reason.");
      return;
    }
    override.mutate();
  };

  return (
    <>
      <DrillBlock
        title="Credit score"
        big
        note={
          detail?.lastUpdated
            ? `Last updated ${formatDate(detail.lastUpdated)}`
            : undefined
        }
        aside={
          <button
            type="button"
            aria-expanded={configOpen}
            onClick={() => setConfigOpen((open) => !open)}
            className={HEAD_BUTTON}
          >
            Scoring configuration
          </button>
        }
      >
        {detailQ.isPending || (detailQ.isError && detail == null) ? (
          <>
            {detailQ.isPending ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
            ) : null}
            <ErrorLine
              error={detailQ.isError ? detailQ.error : null}
              op="read"
              about="Could not load this member's credit score."
              onRetry={() => void detailQ.refetch()}
              onReload={() => void detailQ.refetch()}
              listHref={listHref}
            />
          </>
        ) : !detail ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            No score data for this user.
          </p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] items-stretch gap-3">
            <Stat
              icon="chart"
              label="Credit score"
              value={String(detail.currentScore ?? 0)}
            />
            <Stat
              icon="shield"
              label="Tier"
              value={tier.value}
              sub={tier.sub}
            />
          </div>
        )}
      </DrillBlock>
      {detail ? (
        <>
          <DrillBlock
            title="Score history"
            note={chart?.note}
            aside={
              <RangeToggle
                options={SCORE_RANGES}
                value={range}
                onChange={setRange}
                label="Score history range"
              />
            }
          >
            {historyQ.isPending || (historyQ.isError && !historyQ.data) ? (
              <>
                {historyQ.isPending ? (
                  <p className="text-ggc-body text-ggc-ink-muted m-0">
                    Loading score history…
                  </p>
                ) : null}
                <ErrorLine
                  error={historyQ.isError ? historyQ.error : null}
                  op="read"
                  about="Could not load score history."
                  onRetry={() => void historyQ.refetch()}
                  onReload={() => void historyQ.refetch()}
                  listHref={listHref}
                />
              </>
            ) : chart ? (
              <div className="border-ggc-line rounded-ggc-xl grid grid-cols-[40px_minmax(0,1fr)] gap-2 border px-4 pt-4 pb-3">
                <div
                  aria-hidden="true"
                  className="text-ggc-caption text-ggc-ink-faint flex flex-col justify-between pb-[22px] text-right"
                >
                  {chart.yLabels.map((label) => (
                    <span key={label}>{label}</span>
                  ))}
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <svg
                    viewBox="0 0 600 180"
                    width="100%"
                    role="img"
                    aria-label={chart.label}
                    className="block"
                  >
                    <path
                      d={chart.gridPath}
                      fill="none"
                      className="stroke-ggc-line"
                      strokeWidth="1"
                    />
                    <path
                      d={chart.areaPath}
                      className="fill-ggc-accent-soft"
                      stroke="none"
                    />
                    <path
                      d={chart.linePath}
                      fill="none"
                      className="stroke-ggc-accent"
                      strokeWidth="2.5"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                    <path
                      d={chart.dotPath}
                      className="fill-ggc-surface stroke-ggc-accent"
                      strokeWidth="2"
                    />
                  </svg>
                  <div
                    aria-hidden="true"
                    className="text-ggc-caption text-ggc-ink-faint flex justify-between"
                  >
                    {chart.xLabels.map((label, index) => (
                      <span key={`${label}-${index}`}>{label}</span>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                No score history recorded for this user.
              </p>
            )}
          </DrillBlock>
          <DrillBlock
            title="Factors"
            desc="Weight = how much each factor counts · contribution = points it added."
          >
            {factors.length > 0 ? (
              <div className="border-ggc-line rounded-ggc-xl flex flex-col gap-3.5 border p-4">
                {factors.map((factor) => (
                  <div key={factor.name} className="flex flex-col gap-1.5">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="text-ggc-body text-ggc-ink font-medium">
                        {factor.name}
                      </span>
                      <span className="text-ggc-caption text-ggc-ink-muted leading-5">
                        {factor.meta}
                      </span>
                    </div>
                    {/* design-ok: #EEF1EF and #00AA80 are the board's bar track and fill; in dark the track is the subtle ground, as on Withdraw's Expired pill (#5705). */}
                    <div className="rounded-ggc-pill dark:bg-ggc-subtle h-2 overflow-hidden bg-[#EEF1EF]">
                      <div
                        // dark-ok: #00AA80 reads 4.9:1 on the dark track (ggc subtle), above the 3:1 a bar needs.
                        className="rounded-ggc-pill h-full bg-[#00AA80]"
                        style={{ width: factor.pct }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                No score factors recorded for this user.
              </p>
            )}
          </DrillBlock>
        </>
      ) : null}
      <DrillBlock title="Manual override">
        <form
          className={FORM_BOX}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <label className={`${FORM_FIELD} flex-[1_1_160px]`}>
            <span className={FORM_LABEL}>New score</span>
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={1000}
              placeholder="0 to 1000"
              value={score}
              onChange={(event) => setScore(event.target.value)}
              className={`${FORM_CONTROL} px-3`}
            />
          </label>
          <label className={`${FORM_FIELD} flex-[1_1_220px]`}>
            <span className={FORM_LABEL}>Reason</span>
            <select
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className={`${FORM_CONTROL} px-2.5`}
            >
              {REASONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {reason === "other" ? (
            <label className={`${FORM_FIELD} flex-[1_1_220px]`}>
              <span className={FORM_LABEL}>Other reason</span>
              <input
                type="text"
                placeholder="Type the reason"
                value={otherReason}
                onChange={(event) => setOtherReason(event.target.value)}
                className={`${FORM_CONTROL} px-3`}
              />
            </label>
          ) : null}
          <span className="flex flex-wrap gap-2 self-end">
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={
                override.isPending ||
                !score ||
                (reason === "other" && !otherReason.trim())
              }
            >
              Apply override
            </Button>
          </span>
        </form>
        <ErrorLine
          error={override.error}
          op="write"
          about="Could not save this score override."
          fields={OVERRIDE_FIELDS}
          onFixField={(field) => {
            const label =
              OVERRIDE_FIELDS[field as keyof typeof OVERRIDE_FIELDS];
            if (label) focusLabeled(label);
          }}
          onRetry={replayOverride}
          onReload={replayOverride}
          listHref={listHref}
        />
      </DrillBlock>
      <DrillBlock
        title="Audit"
        chip={countWords({
          value: audit.length,
          unit: audit.length === 1 ? "change" : "changes",
          loading: auditQ.isPending,
          failed: auditQ.isError && auditQ.data == null,
        })}
      >
        {auditQ.isPending || (auditQ.isError && auditQ.data == null) ? (
          <>
            {auditQ.isPending ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
            ) : null}
            <ErrorLine
              error={auditQ.isError ? auditQ.error : null}
              op="read"
              about="Could not load the score audit."
              onRetry={() => void auditQ.refetch()}
              onReload={() => void auditQ.refetch()}
              listHref={listHref}
            />
          </>
        ) : audit.length === 0 ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            No overrides yet.
          </p>
        ) : (
          <DataTable
            title="Audit"
            columns={AUDIT_COLUMNS}
            rows={audit}
            rowKey={(row) => row.id}
            minWidth={640}
            stacked={{
              // The change and when: two overrides in one minute still read
              // apart (#5707 S12).
              title: (row) =>
                [`Override ${row.change},`, row.date, row.time]
                  .filter(Boolean)
                  .join(" "),
              facts: ["date", "change", "reason", "by"],
            }}
          />
        )}
      </DrillBlock>
      {configOpen ? (
        <div ref={configRef} className="scroll-mt-24">
          <DrillBlock
            title="Scoring configuration"
            desc="Opened by the Scoring configuration button. Read only here; edit it on the Credit score admin page."
          >
            {configQ.isPending || (configQ.isError && !config) ? (
              <>
                {configQ.isPending ? (
                  <p className="text-ggc-body text-ggc-ink-muted m-0">
                    Loading…
                  </p>
                ) : null}
                <ErrorLine
                  error={configQ.isError ? configQ.error : null}
                  op="read"
                  about="Could not load the scoring configuration."
                  onRetry={() => void configQ.refetch()}
                  onReload={() => void configQ.refetch()}
                  listHref={listHref}
                />
              </>
            ) : config ? (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] items-start gap-4">
                <TwoColumnRows
                  title="Scoring weights (%)"
                  rows={[
                    {
                      label: "Transactions",
                      value: percent(config.transactionWeight),
                    },
                    {
                      label: "Referrals",
                      value: percent(config.referralWeight),
                    },
                    {
                      label: "Membership",
                      value: percent(config.membershipWeight),
                    },
                  ]}
                />
                <TwoColumnRows
                  title="Tier thresholds"
                  rows={config.tiers.map((band) => ({
                    label: `${band.name[0]?.toUpperCase() ?? ""}${band.name.slice(1)}`,
                    value: `${band.min} to ${band.max}`,
                  }))}
                />
              </div>
            ) : (
              <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
            )}
          </DrillBlock>
        </div>
      ) : null}
    </>
  );
}
