"use client";

import type {
  AdminV2MemberLookupHit,
  AdminV2PointGrantRequest,
  AdminV2PointGrantResponse,
} from "@gogocash/contracts";
import { useEffect, useId, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { grantPoints } from "@/lib/api/adminV2MembersQuestApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { formatDateTimeLine } from "../format";
import PageHeader from "../PageHeader";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, {
  type DataTableColumn,
  type DataTablePagerProps,
} from "../ui/DataTable";
import FormField from "../ui/FormField";
import MemberLookupField from "../ui/MemberLookupField";
import Notice from "../ui/Notice";
import RangeToggle from "../ui/RangeToggle";
import StateBlock from "../ui/StateBlock";
import TickConfirm from "../ui/TickConfirm";
import Toast, { type ToastMessage } from "../ui/Toast";
import {
  DISABLED_ACCOUNT_RULE,
  GIVE_POINTS_SUBTITLE,
  GIVE_POINTS_TITLE,
  canGivePoints,
  failureKind,
  giveLabel,
  grantRequest,
  isAlreadyGiven,
  isDisabled,
  memberWords,
  pointsCheck,
  pointsNameCheck,
  pointsWords,
} from "./givePointsModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import PageContainer from "../ui/PageContainer";

const NO_GIVER =
  "Giving points needs a Super Admin or the Accountant at head office.";
const MEMBER_HINT =
  "An email, a phone number or a member ID. The name shows when you stop typing.";
const NAME_HINT =
  "The name stored with the points, for example Quest bonus 2026-10.";
const CHECK = "I checked the member and the points";
const NO_ANSWER = "The server did not answer. Try again in a moment.";

/** Only Give now has a server today; the other two wait on #4970 (BE-13, parked). */
const GIVE_NOW = ["Give now"] as const;
const WAITING_WHEN: readonly string[] = ["Wait for approval", "Give later"];

const FAILURE_WORDS = {
  refused: {
    title: "The points were not given",
    consequence: "Nothing was added.",
  },
  unknown: {
    title: "The points may not have been given",
    consequence:
      "We could not confirm the result, so they may have been given. Try again: the same form is never given twice.",
  },
} as const;

/**
 * The grant that did not go through, kept so Try again sends the same form:
 * if the first one landed after all, the API answers that it was already
 * given, never gives it twice.
 */
type Failure = {
  kind: "refused" | "unknown";
  words: string;
  body: AdminV2PointGrantRequest;
  member: AdminV2MemberLookupHit;
};

type FocusRequest = { to: "member" | "tick"; n: number };

/** Board 1D: the points went to the member now. */
function givenToast(
  reply: AdminV2PointGrantResponse,
  member: AdminV2MemberLookupHit,
): ToastMessage {
  return {
    title: `${pointsWords(reply.point)} given to ${memberWords(member)}`,
    text: `${reply.point_name} · ${formatDateTimeLine(new Date())}`,
  };
}

/**
 * The same member, name and amount were given before (the API's 409, or a
 * replay): nothing was added this time.
 */
function alreadyGivenToast(
  request: AdminV2PointGrantRequest,
  member: AdminV2MemberLookupHit,
): ToastMessage {
  return {
    title: `These points were already given to ${memberWords(member)}`,
    text: `${request.point_name} · ${pointsWords(request.point_amount)}. Nothing was added this time. To give them again on purpose, use another points name.`,
  };
}

/**
 * Changes keep the drawn state honest: the toggle only ever holds Give now,
 * and the greyed pager has one empty page.
 */
function keepGiveNow() {
  return undefined;
}

/** Boards 1A to 1E: the member, the points, when, the tick and Give. */
function GiveForm() {
  const headingId = useId();
  const [memberText, setMemberText] = useState("");
  const [member, setMember] = useState<AdminV2MemberLookupHit | null>(null);
  const [pointName, setPointName] = useState("");
  const [points, setPoints] = useState("");
  const [sending, setSending] = useState(false);
  // A second press can land before React draws the first one's lock.
  const inFlight = useRef(false);
  // Any change to the form unticks the box: the tick confirms what is on
  // screen. A count of changes, never the values, so a form typed back to
  // what was ticked, or to the form just given, never brings the tick back by
  // itself (review round 2, L1). Closing a failure and a grant count too.
  const [changes, setChanges] = useState(0);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  // After the dialog's own close hands focus back: the tick for another go,
  // or the member box for the next grant (the button pressed is off by then).
  useEffect(() => {
    if (!focusRequest) return;
    const selector =
      focusRequest.to === "tick" ? 'input[type="checkbox"]' : "input";
    formRef.current?.querySelector<HTMLInputElement>(selector)?.focus();
  }, [focusRequest]);

  const name = pointsNameCheck(pointName);
  const amount = pointsCheck(points);
  const body = grantRequest(member, { pointName, points });

  function changed() {
    setChanges((count) => count + 1);
  }

  function focusNext(to: FocusRequest["to"]) {
    setFocusRequest((last) => ({ to, n: (last?.n ?? 0) + 1 }));
  }

  /** Given now or before: the toast, and a fresh form for the next grant. */
  function finish(message: ToastMessage) {
    setFailure(null);
    setToast(message);
    setMemberText("");
    setMember(null);
    setPointName("");
    setPoints("");
    changed();
    focusNext("member");
  }

  /**
   * One grant, with no Idempotency-Key: the API keys it by the member, the
   * name and the amount (`isAlreadyGiven`), so the same form is never given
   * twice from anywhere.
   */
  async function send(
    request: AdminV2PointGrantRequest,
    who: AdminV2MemberLookupHit,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      const reply = await grantPoints(request);
      finish(
        reply.duplicate
          ? alreadyGivenToast(request, who)
          : givenToast(reply, who),
      );
    } catch (error) {
      if (isAlreadyGiven(error)) {
        finish(alreadyGivenToast(request, who));
      } else {
        setFailure({
          kind: failureKind(error),
          words: getApiErrorMessage(error, NO_ANSWER),
          body: request,
          member: who,
        });
      }
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  function give() {
    if (!body || !member) return;
    void send(body, member);
  }

  function tryAgain() {
    if (!failure) return;
    void send(failure.body, failure.member);
  }

  function closeFailure() {
    setFailure(null);
    changed();
    focusNext("tick");
  }

  const words = failure ? FAILURE_WORDS[failure.kind] : null;

  return (
    <>
      <section
        aria-labelledby={headingId}
        className="border-ggc-line bg-ggc-surface rounded-ggc-xl flex flex-col gap-4 border px-6 py-5"
      >
        <h2
          id={headingId}
          className="text-ggc-section-title text-ggc-ink m-0 font-bold"
        >
          Member and points
        </h2>
        <div ref={formRef} className="flex flex-col gap-4">
          <div className="w-full max-w-[360px]">
            <MemberLookupField
              label="Member email or phone"
              value={memberText}
              onValueChange={(text) => {
                setMemberText(text);
                changed();
              }}
              onMemberChange={(hit) => {
                setMember(hit);
                changed();
              }}
              hint={MEMBER_HINT}
              frozenNote="Unfreeze it before giving points."
              disabled={sending}
            />
          </div>
          {/* #5325 (founder, 2 Nov 2026): the API refuses a disabled
              account, so the button stays off and this says why. */}
          {isDisabled(member) ? (
            <Notice tone="rule">{DISABLED_ACCOUNT_RULE}</Notice>
          ) : null}
          <div className="flex flex-wrap items-start gap-4">
            <FormField
              className="w-full max-w-[360px]"
              label="Points name"
              autoComplete="off"
              value={pointName}
              disabled={sending}
              state={name.problem ? "invalid" : "default"}
              help={name.problem ?? NAME_HINT}
              live
              onChange={(event) => {
                setPointName(event.target.value);
                changed();
              }}
            />
            <FormField
              className="w-[200px]"
              label="Points"
              inputMode="numeric"
              autoComplete="off"
              value={points}
              disabled={sending}
              state={amount.problem ? "invalid" : "default"}
              help={amount.problem ?? "Whole points."}
              live
              onChange={(event) => {
                setPoints(event.target.value);
                changed();
              }}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span
              aria-hidden="true"
              className="font-ggc text-ggc-body text-ggc-ink font-medium"
            >
              When
            </span>
            <div className="flex flex-wrap items-start gap-3">
              <RangeToggle
                options={GIVE_NOW}
                value={GIVE_NOW[0]}
                onChange={keepGiveNow}
                label="When"
              />
              {/* Boards 1A and 1B: Wait for approval, Give later and its date
                  wait on #4970 (BE-13, parked 1 Nov): the API gives at once
                  and keeps no status. */}
              <StateBlock variant="waiting">
                <div className="flex flex-wrap items-start gap-3">
                  <RangeToggle
                    options={WAITING_WHEN}
                    value=""
                    onChange={keepGiveNow}
                    label="Wait for approval or give later"
                  />
                  <FormField
                    className="w-[220px]"
                    label="Give on"
                    icon="calendar"
                    placeholder="dd/mm/yyyy · hh:mm"
                    value=""
                    readOnly
                    disabled
                  />
                </div>
              </StateBlock>
            </div>
          </div>
          <TickConfirm
            mode="unlocks"
            text={CHECK}
            actionLabel={sending ? "Giving…" : giveLabel(amount.value)}
            onAction={give}
            resetKey={changes}
            disabled={!body || sending}
          />
        </div>
      </section>
      <ConfirmDialog
        open={failure !== null}
        title={words?.title ?? ""}
        consequence={words?.consequence ?? ""}
        confirmLabel="Try again"
        busy={sending}
        error={failure?.words ?? null}
        onConfirm={tryAgain}
        onCancel={closeFailure}
      />
      <Toast message={toast} onClose={() => setToast(null)} />
    </>
  );
}

/** Never filled: the columns as drawn, under Waiting on the server. */
function emptyCell(): null {
  return null;
}

const GIVEN_COLUMNS: readonly DataTableColumn<never>[] = [
  {
    key: "name",
    header: "Points name",
    width: "minmax(0, 1fr)",
    cell: emptyCell,
  },
  { key: "member", header: "Member", width: "minmax(0, 1fr)", cell: emptyCell },
  { key: "points", header: "Points", width: "80px", cell: emptyCell },
  { key: "status", header: "Status", width: "170px", cell: emptyCell },
  { key: "made", header: "Made", width: "130px", cell: emptyCell },
  { key: "given", header: "Given", width: "130px", cell: emptyCell },
];

/** Paging as drawn on board 1A, greyed with the list: never hidden. */
const GIVEN_PAGER: DataTablePagerProps = {
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
  total: 0,
  onPageChange: keepGiveNow,
};

/**
 * The list of points given from this page, greyed. The API keeps no grant
 * list or status (#4970, parked), and the classic page's list lives in one
 * browser's storage, so neither is copied here.
 */
function GivenList() {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2
          id={headingId}
          className="text-ggc-section-title text-ggc-ink m-0 font-bold"
        >
          Points given from this page
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">Newest first.</p>
      </div>
      <StateBlock variant="waiting">
        <DataTable
          title="Points given"
          columns={GIVEN_COLUMNS}
          rows={[]}
          rowKey={emptyRowKey}
          minWidth={760}
          pager={GIVEN_PAGER}
        />
      </StateBlock>
    </section>
  );
}

function emptyRowKey(): string {
  return "";
}

/**
 * Give points, redesign page 63 (#4253), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=give-points on `/points`.
 *
 * Boards: 1A Give points; 1B Give later with a date; 1C No account found;
 * 1D Given; 1E Could not give. Give now works end to end through
 * `POST /point/admin-create-point`: the member is found as you type (BE-05),
 * the name shows before the tick and the button turn on, and the grant names
 * that member by ID. It sends no Idempotency-Key, so the API keys the grant by
 * the member, the name and the amount, as it does the classic page's: a
 * double click, a Try again, a reload, a second tab, a second admin or the
 * classic page giving the same form gives the points once, and the API's 409
 * for it reads "These points were already given". A frozen wallet keeps the
 * button off (decision A on #3504, #5137), and so does a disabled account,
 * with a rule saying why (founder, 2 Nov 2026, #5325). The API's refusals (a
 * frozen wallet, a closed or a disabled account found at the write, no
 * member, the money-approval switch) show in their own words. Wait for
 * approval, Give later and the list of points given are drawn greyed
 * "Waiting on the server" (#4970, parked).
 *
 * Only a Super Admin or the Accountant at head office sees the form; every
 * other admin sees the rule and the greyed list.
 */
export default function GivePointsPage() {
  const { role, apiRole, isHq, ready } = usePermissions();
  const mayGive = isHq && canGivePoints(role, apiRole);

  return (
    <PageContainer width="wide">
      <PageHeader
        title={GIVE_POINTS_TITLE}
        icon="coins"
        subtitle={GIVE_POINTS_SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {!ready ? (
        <StateBlock
          variant="loading"
          shape="lines"
          label="Loading who may give points"
        />
      ) : mayGive ? (
        <GiveForm />
      ) : (
        <Notice tone="rule">{NO_GIVER}</Notice>
      )}
      <GivenList />
    </PageContainer>
  );
}
