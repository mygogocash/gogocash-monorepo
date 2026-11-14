"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState, type RefObject } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import apiClient from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import {
  REFERRAL_COPY_ROWS,
  type ReferralCopyField,
} from "@/lib/referralProgrammeCopy";

import PageHeader from "../PageHeader";
import BilingualFields, { type BilingualValue } from "../ui/BilingualFields";
import Button, { ButtonLink } from "../ui/Button";
import Notice from "../ui/Notice";
import RangeToggle from "../ui/RangeToggle";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import Toast, { type ToastMessage } from "../ui/Toast";
import UnsavedBar from "../ui/UnsavedBar";
import {
  REFERRAL_OFFER_ENDPOINT,
  cardNotice,
  cardPreview,
  changedLines,
  draftFromCopy,
  lineMessage,
  otherPageLines,
  parseReferralOffer,
  previewWords,
  recordAfterSave,
  saveBody,
  saveProblems,
  unchangedHalves,
  wordingHelper,
  type ReferralCardText,
  type ReferralDraft,
  type ReferralOfferRead,
  type ReferralSaveBody,
  type ReferralTicks,
} from "./referralOfferModel";
import PageContainer from "../ui/PageContainer";

const QUERY_KEY = ["admin", "referral-programme"] as const;

/** The preview's two languages, as the board names them. */
const PREVIEW_LANGUAGES = ["English", "ไทย"] as const;
type PreviewLanguage = (typeof PREVIEW_LANGUAGES)[number];

/** English, then Thai: the page 45 boards. */
const LANGUAGES = [{ code: "en" }, { code: "th" }] as const;

const LANGUAGE_NAME = { en: "English", th: "Thai" } as const;

/** In place of the wording boxes, for any role below Super Admin. */
const SUPER_ADMIN_NOTE =
  "Read only. Changing the card wording needs a Super Admin.";

/** In place of the wording boxes, for a Super Admin outside head office (#5326). */
const HEAD_OFFICE_NOTE =
  "The card wording is set by head office for every country, so it is read only here.";

/**
 * What each line is for, in the 1A board's words, by the line's English box.
 * The tag's line says "at the foot" where the board says "on top": the app
 * draws the tag at the foot of the card, and the preview follows the app.
 */
const LINE_HINT: Partial<Record<ReferralCopyField, string>> = {
  cash_tag_en: "The small tag at the foot of the card.",
  cash_lead_en: "Next to the big percentage.",
  cash_body_en: "{percent} is filled in for you.",
  cash_fine_en: "{limit} is filled in for you.",
};

/**
 * Referral offer (redesign tab 45, #4234). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=referral-offer.
 *
 * The words members read on the app's referral card, in English and Thai,
 * beside the card as members will see it. Same read and save as the classic
 * Referral programme page: `GET`/`PATCH /point/admin-referral-programme`,
 * which only a Super Admin may call. Any other role gets the server's own
 * refusal where the page would be, and never a box or Save wording.
 *
 * The card is one offer for every country, so its wording is head office's
 * (founder decision, 2 Nov 2026, #5326): a Super Admin who is a region lead
 * or assigned to countries reads the card with a note, and gets no box or
 * Save wording. The server refuses their save too (`requireGlobalSettingWrite`).
 */
export default function ReferralOfferPage() {
  const queryClient = useQueryClient();
  const { apiRole, canChangeGlobalSetting, ready } = usePermissions();
  // The route is `@Roles('superadmin')` with no permission to fall back on,
  // so a custom role is refused there too.
  const isSuperAdmin = meetsApiRoleFloor(apiRole, "superadmin");
  const canEdit = isSuperAdmin && canChangeGlobalSetting;

  const offerQuery = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () =>
      parseReferralOffer(await apiClient.get<unknown>(REFERRAL_OFFER_ENDPOINT)),
    // The rate and the switch change on Referral program, and the words can
    // change under another admin: every visit reads again, as the classic
    // page does, instead of the admin's two-minute cache.
    refetchOnMount: "always",
  });

  const [edits, setEdits] = useState<ReferralDraft | null>(null);
  // Per line, the words its tick confirmed (`unchangedHalves`). They go with
  // the edits on Save and on Discard.
  const [ticks, setTicks] = useState<ReferralTicks>({});
  const [language, setLanguage] = useState<PreviewLanguage>("English");
  // A refused save is one message. The API's global filter
  // (SanitisedExceptionFilter) passes `message` and drops the service's
  // per-line `errors`, so no line reason ever reaches the page.
  const [refusal, setRefusal] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // Save and Discard take their own button away; focus goes here instead.
  const wordingHeading = useRef<HTMLHeadingElement>(null);
  // One save at a time. The page draws Save off only once the mutation
  // reports, a tick later, so a second click in between would send again.
  const saveInFlight = useRef(false);

  const read = offerQuery.data;
  const saved = useMemo(() => (read ? draftFromCopy(read.copy) : null), [read]);
  const draft = edits ?? saved;

  const saveMutation = useMutation({
    mutationFn: async (body: ReferralSaveBody) => {
      // #5263: the version this page read, so a save made after another admin's is refused (409).
      const version =
        queryClient.getQueryData<ReferralOfferRead>(QUERY_KEY)?.updatedAt;
      return parseReferralOffer(
        await apiClient.saveReferralProgramme<unknown>(
          version ? { ...body, expected_updated_at: version } : body,
        ),
      );
    },
    onSuccess: (next) => {
      queryClient.setQueryData(QUERY_KEY, next);
      setEdits(null);
      setTicks({});
      wordingHeading.current?.focus();
      setToast({
        title: "Wording saved",
        text: "Members read it on the referral screen from their next app open.",
      });
    },
    onError: (error) => {
      setRefusal(
        getApiErrorMessage(error, "The referral card wording was not saved."),
      );
    },
    onSettled: () => {
      saveInFlight.current = false;
    },
  });

  // A read from an earlier visit is never drawn while this visit's is on its way.
  const staleRead = !offerQuery.isFetchedAfterMount && offerQuery.isFetching;

  let body;
  if (!ready || offerQuery.isPending || staleRead) {
    body = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={6}
        label="Loading the referral offer"
      />
    );
  } else if (offerQuery.isError && isRefusal(offerQuery.error)) {
    // The server's refusal in its own words, and no Try again: it cannot
    // change the answer.
    body = (
      <Notice tone="rule">
        {getApiErrorMessage(offerQuery.error, "The server refused the read.")}
      </Notice>
    );
  } else if (offerQuery.isError || !read || !saved || !draft) {
    // The 1E board's words when the server gives no reason of its own.
    body = (
      <StateBlock
        variant="error"
        what="the referral wording"
        reason={getApiErrorMessage(
          offerQuery.error,
          "The server did not answer. Try again in a moment.",
        )}
        onRetry={() => void offerQuery.refetch()}
      />
    );
  } else {
    body = (
      <OfferBody
        read={read}
        saved={saved}
        draft={draft}
        canEdit={canEdit}
        readOnlyNote={isSuperAdmin ? HEAD_OFFICE_NOTE : SUPER_ADMIN_NOTE}
        saving={saveMutation.isPending}
        refusal={refusal}
        language={language}
        ticks={ticks}
        wordingHeading={wordingHeading}
        onLanguage={setLanguage}
        onEdit={(next) => {
          setEdits(next);
          setToast(null);
        }}
        onTick={(line, words) =>
          setTicks((current) => ({ ...current, [line]: words ?? undefined }))
        }
        onDiscard={() => {
          setEdits(null);
          setTicks({});
          setRefusal(null);
          wordingHeading.current?.focus();
        }}
        onSave={(sendBody) => {
          if (saveInFlight.current) return;
          saveInFlight.current = true;
          // Clears a refused save's words as the next save starts.
          if (refusal) setRefusal(null);
          saveMutation.mutate(sendBody);
        }}
      />
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Referral offer"
        icon="referral"
        tile="accent"
        subtitle="The words members read on the referral card in the app, in English and Thai. The numbers come from the Referral program and fill in on their own."
      />
      {body}
      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}

type OfferBodyProps = {
  read: ReferralOfferRead;
  saved: ReferralDraft;
  draft: ReferralDraft;
  canEdit: boolean;
  /** Why the wording is read only, when it is: the role, or head office's. */
  readOnlyNote: string;
  saving: boolean;
  /** A refused save's message: the API sends no per-line reasons. */
  refusal: string | null;
  language: PreviewLanguage;
  ticks: ReferralTicks;
  wordingHeading: RefObject<HTMLHeadingElement | null>;
  onLanguage: (language: PreviewLanguage) => void;
  onEdit: (draft: ReferralDraft) => void;
  /** The line's words to tick, or null to untick. */
  onTick: (line: ReferralCopyField, words: string | null) => void;
  onDiscard: () => void;
  onSave: (body: ReferralSaveBody) => void;
};

function OfferBody({
  read,
  saved,
  draft,
  canEdit,
  readOnlyNote,
  saving,
  refusal,
  language,
  ticks,
  wordingHeading,
  onLanguage,
  onEdit,
  onTick,
  onDiscard,
  onSave,
}: OfferBodyProps) {
  const wordingId = useId();
  const changes = changedLines(draft, saved);
  // Judged on the record the save would leave, as the server judges it; the
  // save sends only the changed lines.
  const after = recordAfterSave(draft, read.copy);
  const problems = saveProblems(after);
  // A line changed in one language keeps Save off until its other box is
  // edited or its tick is set.
  const halves = unchangedHalves(draft, read, ticks);
  const blocked =
    Object.values(problems).some(Boolean) ||
    halves.some((half) => !half.ticked);
  const canSave = canEdit && changes > 0 && !blocked && !saving;
  const numbers = { percent: read.percent, limit: read.firstPurchases };
  const lineContext = {
    draft,
    saved,
    problems,
    readErrors: read.errors,
    numbers,
    halves,
  };

  // A reason the read gave for a field that is not one of the eight boxes.
  const known = new Set<string>(
    REFERRAL_COPY_ROWS.flatMap((row) => [row.en, row.th]),
  );
  const otherErrors = read.errors.filter((error) => !known.has(error.field));

  const previewCode = language === "ไทย" ? "th" : "en";
  const shown = previewWords(draft, saved, read);
  const card = cardPreview(shown.draft, previewCode, numbers);
  const notShown = cardNotice(read);

  function save() {
    if (canSave) onSave(saveBody(draft, read.copy));
  }

  return (
    <>
      {/* The 1A board: the wording beside a 340px column for the card. */}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        {canEdit ? (
          <section
            aria-labelledby={wordingId}
            className="rounded-ggc-2xl border-ggc-line bg-ggc-surface flex min-w-0 flex-col border px-6 py-5"
          >
            <div className="flex min-w-0 flex-col gap-0.5 pb-3">
              <h2
                id={wordingId}
                ref={wordingHeading}
                tabIndex={-1}
                className="text-ggc-card-title text-ggc-ink m-0 font-bold"
              >
                Card wording
              </h2>
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                {wordingHelper(problems, after, halves)}
              </p>
            </div>

            {refusal ? (
              <p
                role="alert"
                className="text-ggc-body text-ggc-danger m-0 pb-3"
              >
                {refusal}
              </p>
            ) : null}
            {otherErrors.map((error) => (
              <p
                key={`${error.field}:${error.reason}`}
                className="text-ggc-body text-ggc-danger m-0 pb-3"
              >
                {error.reason}
              </p>
            ))}

            {REFERRAL_COPY_ROWS.map((row) => {
              const value: BilingualValue = {
                en: draft[row.en],
                th: draft[row.th],
              };
              const half = halves.find(
                (candidate) => candidate.line === row.en,
              );
              return (
                <div
                  key={row.en}
                  className="border-ggc-line min-w-0 border-t py-4"
                >
                  <BilingualFields
                    label={row.label}
                    hint={LINE_HINT[row.en]}
                    languages={LANGUAGES}
                    value={value}
                    placeholders={row.slot ? [`{${row.slot}}`] : []}
                    // The board's sizes: one-line boxes, and three rows for
                    // the full explanation.
                    multiline={row.en === "cash_body_en"}
                    disabled={saving}
                    errors={{
                      en: lineMessage(row.en, lineContext),
                      th: lineMessage(row.th, lineContext),
                    }}
                    onChange={(next) =>
                      onEdit({
                        ...draft,
                        [row.en]: next.en ?? "",
                        [row.th]: next.th ?? "",
                      })
                    }
                  />
                  {half ? (
                    // The warning sits on the box that was not changed; the
                    // tick lets the line go as it is. Named with its line, as
                    // two lines can ask the same.
                    <label className="flex cursor-pointer items-start gap-2.5 pt-3">
                      <input
                        type="checkbox"
                        checked={half.ticked}
                        disabled={saving}
                        onChange={(event) =>
                          onTick(
                            row.en,
                            event.target.checked ? half.words : null,
                          )
                        }
                        className="accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                      />
                      <span className="text-ggc-body text-ggc-ink">
                        {half.tick}
                        <span className="sr-only">{` (${row.label})`}</span>
                      </span>
                    </label>
                  ) : null}
                </div>
              );
            })}

            <div className="flex flex-wrap items-center gap-3 pt-4">
              <Button disabled={!canSave} onClick={save}>
                {saving ? "Saving…" : "Save wording"}
              </Button>
              {changes === 0 && !blocked ? (
                <p className="text-ggc-body text-ggc-ink-muted m-0">
                  Save turns on when a line changes.
                </p>
              ) : null}
              {/* The unsaved bar stays away while a line needs fixing, so the
                  way back sits here. */}
              {changes > 0 && blocked ? (
                <Button variant="text" onClick={onDiscard}>
                  Discard changes
                </Button>
              ) : null}
            </div>
          </section>
        ) : (
          <Notice tone="rule">{readOnlyNote}</Notice>
        )}

        <div className="flex min-w-0 flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-ggc-caption text-ggc-ink-muted m-0 font-normal">
              {`How members see it (${LANGUAGE_NAME[previewCode]})`}
            </h2>
            <RangeToggle
              options={PREVIEW_LANGUAGES}
              value={language}
              onChange={onLanguage}
              label="Preview language"
            />
          </div>
          {notShown ? <Notice tone="rule">{notShown}</Notice> : null}
          <figure
            aria-label={`Referral card preview, ${LANGUAGE_NAME[previewCode]}`}
            className="m-0"
          >
            <ReferralCardArt card={card} code={previewCode} />
          </figure>
          {shown.note ? (
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              {shown.note}
            </p>
          ) : null}
          <SetOnOtherPages read={read} />
        </div>
      </div>

      {canEdit && !blocked ? (
        <UnsavedBar
          changes={changes}
          saveWhat="wording"
          saving={saving}
          onSave={save}
          onDiscard={onDiscard}
        />
      ) : null}
    </>
  );
}

/**
 * The referral screen's cash card, opened, in the app's order: the number with
 * the key sentence, the full explanation, the condition, and the tag at the
 * card's foot. The 1A board's sizes; no phone frame.
 */
function ReferralCardArt({
  card,
  code,
}: {
  card: ReferralCardText;
  code: "en" | "th";
}) {
  return (
    <div
      lang={code}
      className="rounded-ggc-2xl border-ggc-line bg-ggc-surface flex flex-col gap-2 border p-4"
    >
      <p className="m-0 flex items-baseline gap-2">
        <span className="text-ggc-stat-large text-ggc-accent font-bold tabular-nums">
          {card.value}
        </span>
        <span className="text-ggc-body text-ggc-ink font-medium">
          {card.lead}
        </span>
      </p>
      <p className="text-ggc-control-sm text-ggc-ink-muted m-0">{card.body}</p>
      <p className="text-ggc-caption text-ggc-ink-faint m-0">{card.fine}</p>
      <p className="m-0">
        <span className="rounded-ggc-pill bg-ggc-accent-soft text-ggc-caption text-ggc-accent-strong inline-flex px-2 py-0.5 font-bold">
          {card.tag}
        </span>
      </p>
    </div>
  );
}

/** The one grey box (1A): where the numbers the card quotes are set. */
function SetOnOtherPages({ read }: { read: ReferralOfferRead }) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-ggc-xl bg-ggc-subtle flex min-w-0 flex-col gap-1.5 px-4 py-3.5"
    >
      <h2 id={headingId} className="text-ggc-body text-ggc-ink m-0 font-bold">
        Set on other pages
      </h2>
      {otherPageLines(read).map((text) => (
        <p key={text} className="text-ggc-body text-ggc-ink-muted m-0">
          {text}
        </p>
      ))}
      <div className="pt-1.5">
        <ButtonLink href="/referral" size="sm">
          Open Referral program
        </ButtonLink>
      </div>
    </section>
  );
}
