"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState, type RefObject } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import apiClient from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import { REFERRAL_COPY_ROWS } from "@/lib/referralProgrammeCopy";

import PageHeader from "../PageHeader";
import BilingualFields, { type BilingualValue } from "../ui/BilingualFields";
import Button, { ButtonLink } from "../ui/Button";
import KeyValueList from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import PhonePreview from "../ui/PhonePreview";
import RangeToggle from "../ui/RangeToggle";
import StateBlock from "../ui/StateBlock";
import Toast, { type ToastMessage } from "../ui/Toast";
import UnsavedBar from "../ui/UnsavedBar";
import {
  REFERRAL_OFFER_ENDPOINT,
  cardNotice,
  cardPreview,
  changedLines,
  draftFromCopy,
  lineErrorsFrom,
  lineMessage,
  otherPageFacts,
  parseReferralOffer,
  previewWords,
  readRefused,
  saveBody,
  saveProblems,
  type ReferralCardText,
  type ReferralDraft,
  type ReferralLineError,
  type ReferralOfferRead,
  type ReferralRefusal,
  type ReferralSaveBody,
} from "./referralOfferModel";

const QUERY_KEY = ["admin", "referral-programme"] as const;

/** The preview's two languages, as the board names them. */
const PREVIEW_LANGUAGES = ["English", "ไทย"] as const;
type PreviewLanguage = (typeof PREVIEW_LANGUAGES)[number];

/** English, then Thai: the page 45 boards. */
const LANGUAGES = [{ code: "en" }, { code: "th" }] as const;

const LANGUAGE_NAME = { en: "English", th: "Thai" } as const;

/**
 * Referral offer (redesign tab 45, #4234). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=referral-offer.
 *
 * The words members read on the app's referral card, in English and Thai,
 * beside the card as members will see it. Same read and save as the classic
 * Referral programme page: `GET`/`PATCH /point/admin-referral-programme`,
 * which only a Super Admin may call. Any other role gets the server's own
 * refusal where the page would be, and never a box or Save wording.
 */
export default function ReferralOfferPage() {
  const queryClient = useQueryClient();
  const { apiRole, ready } = usePermissions();
  // The route is `@Roles('superadmin')` with no permission to fall back on,
  // so a custom role is refused there too.
  const canEdit = meetsApiRoleFloor(apiRole, "superadmin");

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
  const [language, setLanguage] = useState<PreviewLanguage>("English");
  const [refusal, setRefusal] = useState<
    (ReferralRefusal & { message: string }) | null
  >(null);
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
    mutationFn: async (input: {
      body: ReferralSaveBody;
      draft: ReferralDraft;
    }) =>
      parseReferralOffer(
        await apiClient.saveReferralProgramme<unknown>(input.body),
      ),
    onSuccess: (next) => {
      queryClient.setQueryData(QUERY_KEY, next);
      setEdits(null);
      wordingHeading.current?.focus();
      setToast({
        title: "Card wording saved",
        text: "Members read the new words the next time they open the referral card.",
      });
    },
    onError: (error, input) => {
      setRefusal({
        message: getApiErrorMessage(
          error,
          "The referral card wording was not saved.",
        ),
        errors: lineErrorsFrom(error),
        draft: input.draft,
      });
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
  } else if (offerQuery.isError && readRefused(offerQuery.error)) {
    // The server's refusal in its own words, and no Try again: it cannot
    // change the answer.
    body = (
      <Notice tone="rule">
        {getApiErrorMessage(offerQuery.error, "The server refused the read.")}
      </Notice>
    );
  } else if (offerQuery.isError || !read || !saved || !draft) {
    body = (
      <StateBlock
        variant="error"
        what="the referral offer"
        reason={getApiErrorMessage(
          offerQuery.error,
          "the server did not answer.",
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
        saving={saveMutation.isPending}
        refusal={refusal}
        language={language}
        wordingHeading={wordingHeading}
        onLanguage={setLanguage}
        onEdit={(next) => {
          setEdits(next);
          setToast(null);
        }}
        onDiscard={() => {
          setEdits(null);
          setRefusal(null);
          wordingHeading.current?.focus();
        }}
        onSave={(sendBody) => {
          if (saveInFlight.current) return;
          saveInFlight.current = true;
          // Clears a refused save's words as the next save starts.
          if (refusal) setRefusal(null);
          saveMutation.mutate({ body: sendBody, draft });
        }}
      />
    );
  }

  return (
    <div className="relative mx-auto flex w-full max-w-[1200px] flex-col gap-6">
      <PageHeader
        title="Referral offer"
        icon="tag"
        tile="accent"
        subtitle="Change the words members read on the app's referral card, in English and Thai, and see the card as they will."
      />
      {body}
      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}

type OfferBodyProps = {
  read: ReferralOfferRead;
  saved: ReferralDraft;
  draft: ReferralDraft;
  canEdit: boolean;
  saving: boolean;
  refusal: (ReferralRefusal & { message: string }) | null;
  language: PreviewLanguage;
  wordingHeading: RefObject<HTMLHeadingElement | null>;
  onLanguage: (language: PreviewLanguage) => void;
  onEdit: (draft: ReferralDraft) => void;
  onDiscard: () => void;
  onSave: (body: ReferralSaveBody) => void;
};

function OfferBody({
  read,
  saved,
  draft,
  canEdit,
  saving,
  refusal,
  language,
  wordingHeading,
  onLanguage,
  onEdit,
  onDiscard,
  onSave,
}: OfferBodyProps) {
  const wordingId = useId();
  const changes = changedLines(draft, saved);
  const sendBody = saveBody(draft, read.copy);
  const problems = saveProblems(sendBody);
  const problemLines = REFERRAL_COPY_ROWS.filter(
    (row) => problems[row.en] || problems[row.th],
  ).length;
  const canSave = canEdit && changes > 0 && problemLines === 0 && !saving;

  // A reason the server gave for a field that is not one of the eight boxes.
  const known = new Set<string>(
    REFERRAL_COPY_ROWS.flatMap((row) => [row.en, row.th]),
  );
  const otherErrors: ReferralLineError[] = [
    ...read.errors,
    ...(refusal?.errors ?? []),
  ].filter((error) => !known.has(error.field));

  const previewCode = language === "ไทย" ? "th" : "en";
  const shown = previewWords(draft, saved, read);
  const card = cardPreview(shown.draft, previewCode, {
    percent: read.percent,
    limit: read.firstPurchases,
  });
  const notShown = cardNotice(read);

  function save() {
    if (canSave) onSave(sendBody);
  }

  return (
    <>
      {/* The right column is the phone's width: 390px screen and a 12px bezel. */}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_414px]">
        {canEdit ? (
          <section
            aria-labelledby={wordingId}
            className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex min-w-0 flex-col gap-6 border px-5 py-5"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <h2
                id={wordingId}
                ref={wordingHeading}
                tabIndex={-1}
                className="text-ggc-section-title text-ggc-ink m-0 font-bold"
              >
                Card wording
              </h2>
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                Four lines, in English and Thai. Empty both boxes of a line to
                go back to the app&apos;s own sentence.
              </p>
            </div>

            {refusal ? (
              <p role="alert" className="text-ggc-body text-ggc-danger m-0">
                {refusal.message}
              </p>
            ) : null}
            {otherErrors.map((error) => (
              <p
                key={`${error.field}:${error.reason}`}
                className="text-ggc-body text-ggc-danger m-0"
              >
                {error.reason}
              </p>
            ))}

            {REFERRAL_COPY_ROWS.map((row) => {
              const value: BilingualValue = {
                en: draft[row.en],
                th: draft[row.th],
              };
              const messages = (["en", "th"] as const).flatMap((code) => {
                const text = lineMessage(
                  row[code],
                  draft,
                  saved,
                  problems,
                  refusal,
                  read.errors,
                );
                return text ? [{ code, text }] : [];
              });
              return (
                <div key={row.en} className="flex min-w-0 flex-col gap-1.5">
                  <BilingualFields
                    label={row.label}
                    hint={row.hint}
                    languages={LANGUAGES}
                    value={value}
                    placeholders={row.slot ? [`{${row.slot}}`] : []}
                    multiline={row.lines > 1}
                    // Half again the classic page's rows: the boxes sit two
                    // to a line, so each is half as wide.
                    rows={row.lines + Math.ceil(row.lines / 2)}
                    disabled={saving}
                    onChange={(next) =>
                      onEdit({
                        ...draft,
                        [row.en]: next.en ?? "",
                        [row.th]: next.th ?? "",
                      })
                    }
                  />
                  {/* Always drawn, so a problem that appears is announced. The
                      kit cannot tie it to its box yet. */}
                  <div role="status" className="flex min-w-0 flex-col gap-1.5">
                    {messages.map((message) => (
                      <p
                        key={message.code}
                        className="text-ggc-caption text-ggc-danger m-0"
                      >
                        {`${LANGUAGE_NAME[message.code]}: ${message.text}`}
                      </p>
                    ))}
                  </div>
                </div>
              );
            })}

            <div className="flex flex-wrap items-center gap-3">
              <Button disabled={!canSave} onClick={save}>
                {saving ? "Saving…" : "Save wording"}
              </Button>
              {changes > 0 && problemLines > 0 ? (
                <>
                  <p role="alert" className="text-ggc-body text-ggc-danger m-0">
                    {problemLines === 1
                      ? "1 line needs fixing before the wording can be saved."
                      : `${problemLines} lines need fixing before the wording can be saved.`}
                  </p>
                  <Button variant="text" onClick={onDiscard}>
                    Discard changes
                  </Button>
                </>
              ) : null}
            </div>
          </section>
        ) : (
          <Notice tone="rule">
            Read only. Changing the card wording needs a Super Admin.
          </Notice>
        )}

        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
              The card as members see it
            </h2>
            <RangeToggle
              options={PREVIEW_LANGUAGES}
              value={language}
              onChange={onLanguage}
              label="Preview language"
            />
          </div>
          {notShown ? <Notice tone="rule">{notShown}</Notice> : null}
          {/* A flex row, so the phone keeps its own width in the column. */}
          <div className="flex">
            <PhonePreview
              label={`Referral card preview, ${LANGUAGE_NAME[previewCode]}`}
            >
              <ReferralCardArt card={card} code={previewCode} />
            </PhonePreview>
          </div>
          {shown.note ? (
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              {shown.note}
            </p>
          ) : null}
          <SetOnOtherPages read={read} />
        </div>
      </div>

      {canEdit && problemLines === 0 ? (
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

/** The referral screen's cash card, at the app's order: the number, the key sentence, then View more. */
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
      className="bg-ggc-subtle flex h-full w-full flex-col gap-3 p-5"
    >
      <p className="text-ggc-caption text-ggc-ink-muted m-0 font-medium">
        {code === "th" ? "ชวนเพื่อน" : "Invite friends"}
      </p>
      <div className="rounded-ggc-xl border-ggc-accent-tint-line bg-ggc-accent-tint flex flex-col gap-3 border p-4">
        <div className="flex items-start gap-3">
          <div className="flex shrink-0 flex-col gap-0.5">
            <span className="text-ggc-stat-large text-ggc-accent-strong font-bold tabular-nums">
              {card.value}
            </span>
            <span className="text-ggc-caption text-ggc-ink-muted">
              {card.tag}
            </span>
          </div>
          <p className="text-ggc-body text-ggc-ink m-0 font-medium">
            {card.lead}
          </p>
        </div>
        <hr className="border-ggc-accent-tint-line m-0 border-t" />
        <p className="text-ggc-body text-ggc-ink m-0">{card.body}</p>
        <p className="text-ggc-caption text-ggc-ink-muted m-0">{card.fine}</p>
      </div>
    </div>
  );
}

/** The one grey box: the numbers the card quotes, read only, and where they are set. */
function SetOnOtherPages({ read }: { read: ReferralOfferRead }) {
  const headingId = useId();
  const facts = otherPageFacts(read);
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-ggc-xl bg-ggc-subtle flex min-w-0 flex-col gap-3 px-4 py-4"
    >
      <div className="flex flex-col gap-0.5">
        <h2
          id={headingId}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Set on other pages
        </h2>
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          The payout engine pays on these, and the card fills them in. Change
          them on Referral program.
        </p>
      </div>
      <KeyValueList
        labelWidth={140}
        parts={[
          {
            items: facts.map((fact) => ({
              label: fact.label,
              value: fact.value,
              tone: fact.muted ? "muted" : undefined,
            })),
          },
        ]}
      />
      <div>
        <ButtonLink href="/referral" size="sm">
          Open Referral program
        </ButtonLink>
      </div>
    </section>
  );
}
