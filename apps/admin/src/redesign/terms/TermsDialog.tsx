"use client";

import { useEffect, useId, useRef, type ChangeEvent } from "react";

import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
import FormField from "../ui/FormField";
import ImageUpload, { type ImageType } from "../ui/ImageUpload";
import StateBlock from "../ui/StateBlock";
import {
  TERMS_MAX_CHARACTERS,
  languageName,
  type TermsDraft,
  type TermsLocale,
  type TooLongField,
} from "./termsModel";

/** The brand count from the #4361 summary: never drawn as 0 unless the server said 0. */
export type BrandCountState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; count: number | null };

export type TermsDialogProps = {
  categoryName: string;
  draft: TermsDraft;
  onDraftChange: (next: TermsDraft) => void;
  locale: TermsLocale;
  onLocaleChange: (locale: TermsLocale) => void;
  brandCount: BrandCountState;
  /** The saved banner picture's address, or null when there is none. */
  currentBanner: string | null;
  /** Board 1E: set after Save found a box over the limit. */
  tooLong: TooLongField | null;
  onBackToText: () => void;
  /** How many boxes differ from the saved ones; 0 keeps Save off. */
  changes: number;
  busy: boolean;
  /** Our own check or the server's refusal, shown as it came. */
  error: string | null;
  onSave: () => void;
  /** Close, Cancel and Escape: the page keeps any unsaved text (board 1C). */
  onClose: () => void;
  /**
   * Where focus goes on close when the opener has left the page: the 1C
   * bar's Save is hidden while the pop-up is open, so a pop-up it opened
   * hands focus to whatever the page names here.
   */
  returnFocus?: () => HTMLElement | null;
};

// Board 1B: "1216 × 400 px, under 2 MB" (the same rule as Category, page 33).
const BANNER_TYPES: readonly ImageType[] = [
  "image/webp",
  "image/png",
  "image/jpeg",
];
const BANNER_MAX_BYTES = 2 * 1024 * 1024;

const LANGUAGE_BUTTONS: readonly { code: TermsLocale; label: string }[] = [
  { code: "th", label: "ไทย · Thai" },
  { code: "en", label: "English" },
];

const NUMBER = new Intl.NumberFormat("en-US");

function countHelp(length: number, locale: TermsLocale): string {
  const line = `${NUMBER.format(length)} of ${NUMBER.format(TERMS_MAX_CHARACTERS)} characters for ${languageName(locale)}.`;
  const over = length - TERMS_MAX_CHARACTERS;
  return over > 0 ? `${line} ${NUMBER.format(over)} too many.` : line;
}

function brandCountLine(state: BrandCountState): string {
  if (state.status === "loading") return "Counting the brands on these terms…";
  if (state.status === "error") return "Brands on these terms: could not load";
  if (state.count === null) return "Brands on these terms: —";
  return `${NUMBER.format(state.count)} ${state.count === 1 ? "brand" : "brands"} on these terms`;
}

/**
 * Boards 1B (Terms on edit mode) and 1E (Text too long): a pop-up over the
 * list with the language switch, the terms in Markdown with the server's
 * character count, the banner text and the banner picture. Drawn in the kit
 * Dialog (#5210), which holds the shell's rules: focus moves to the terms on
 * open, Tab stays inside, Escape closes (never while it saves), focus rests on
 * the pop-up while it saves, and focus goes back to the opener or to
 * `returnFocus`. This pop-up adds its own two: 1E takes focus to "Back to the
 * text" and going back returns it to the long box, and after a refusal focus
 * goes back to Save.
 */
export default function TermsDialog({
  categoryName,
  draft,
  onDraftChange,
  locale,
  onLocaleChange,
  brandCount,
  currentBanner,
  tooLong,
  onBackToText,
  changes,
  busy,
  error,
  onSave,
  onClose,
  returnFocus,
}: TermsDialogProps) {
  const termsId = useId();
  const bannerId = useId();
  const backRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const wasBusy = useRef(false);
  const lastTooLong = useRef<TooLongField | null>(null);

  // 1E takes focus to "Back to the text"; going back returns to the long box.
  useEffect(() => {
    if (tooLong) {
      lastTooLong.current = tooLong;
      backRef.current?.focus();
      return;
    }
    const previous = lastTooLong.current;
    lastTooLong.current = null;
    if (previous) {
      document
        .getElementById(previous.field === "terms" ? termsId : bannerId)
        ?.focus();
    }
  }, [tooLong, termsId, bannerId]);

  // While it saves, the kit rests focus on the pop-up (Save is off). After a
  // refusal, focus goes from there back to Save (review round 2, finding 4).
  useEffect(() => {
    const save = saveRef.current;
    const active = document.activeElement;
    const resting =
      active === document.body || active === save?.closest('[role="dialog"]');
    if (!busy && wasBusy.current && resting) save?.focus();
    wasBusy.current = busy;
  }, [busy]);

  const terms = draft.terms[locale];
  const banner = draft.banner[locale];
  const termsOver = terms.length > TERMS_MAX_CHARACTERS;
  const bannerOver = banner.length > TERMS_MAX_CHARACTERS;
  const language = languageName(locale);

  const title = `Terms: ${categoryName}`;
  const subtitle = tooLong
    ? `The ${languageName(tooLong.locale)} ${
        tooLong.field === "terms" ? "text" : "banner text"
      } is too long to save.`
    : "A brand gets these terms when its program page picks this category (tab 6). Brands that picked it earlier keep their saved copy.";

  return (
    <Dialog
      title={title}
      subtitle={
        tooLong ? (
          subtitle
        ) : (
          <>
            {subtitle}
            <span className="text-ggc-caption text-ggc-ink-faint mt-1 block tabular-nums">
              {brandCountLine(brandCount)}
            </span>
          </>
        )
      }
      width={tooLong ? 560 : 760}
      closeLabel="Close"
      busy={busy}
      onClose={onClose}
      returnFocus={returnFocus}
      // The terms box, under the language switch; 1E has none, so its one
      // button takes focus.
      initialFocus={() => document.getElementById(termsId)}
      footer={
        tooLong ? (
          <Button ref={backRef} onClick={onBackToText}>
            Back to the text
          </Button>
        ) : (
          <>
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button
              ref={saveRef}
              disabled={busy || changes === 0}
              onClick={onSave}
            >
              {busy ? "Saving…" : "Save terms"}
            </Button>
          </>
        )
      }
    >
      {tooLong ? (
        <div className="flex flex-col gap-1">
          <h3 className="text-ggc-body text-ggc-danger m-0 font-bold">
            Too long
          </h3>
          <p className="text-ggc-body text-ggc-ink m-0 tabular-nums">
            {`${NUMBER.format(tooLong.length)} characters. The limit is ${NUMBER.format(TERMS_MAX_CHARACTERS)} for each language. ${
              tooLong.field === "terms"
                ? "Shorten it, or move the long parts to the brand's own page."
                : "Shorten it."
            }`}
          </p>
        </div>
      ) : (
        <>
          <div
            role="group"
            aria-label="Language"
            className="flex flex-wrap items-start gap-2"
          >
            {LANGUAGE_BUTTONS.map(({ code, label }) => (
              <Button
                key={code}
                size="sm"
                variant={code === locale ? "primary" : "secondary"}
                aria-pressed={code === locale}
                disabled={busy}
                onClick={() => onLocaleChange(code)}
              >
                {label}
              </Button>
            ))}
            <StateBlock variant="waiting">
              <Button size="sm" variant="secondary" disabled>
                Tiếng Việt
              </Button>
            </StateBlock>
          </div>

          <FormField
            as="textarea"
            id={termsId}
            label="Terms members read (Markdown)"
            lang={locale}
            rows={14}
            value={terms}
            disabled={busy}
            state={termsOver ? "invalid" : "default"}
            helpTone="faint"
            help={countHelp(terms.length, locale)}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
              onDraftChange({
                ...draft,
                terms: { ...draft.terms, [locale]: event.target.value },
              })
            }
          />

          <FormField
            id={bannerId}
            label="Banner text"
            lang={locale}
            value={banner}
            disabled={busy}
            state={bannerOver ? "invalid" : "default"}
            help={
              bannerOver
                ? countHelp(banner.length, locale)
                : `Shown above the brands of this category, in ${language}.`
            }
            onChange={(event: ChangeEvent<HTMLInputElement>) =>
              onDraftChange({
                ...draft,
                banner: { ...draft.banner, [locale]: event.target.value },
              })
            }
          />

          <ImageUpload
            label="Banner picture"
            types={BANNER_TYPES}
            maxBytes={BANNER_MAX_BYTES}
            hint="1216 × 400 px. The same picture in every country."
            current={
              currentBanner
                ? { src: currentBanner, name: "Saved banner" }
                : null
            }
            file={draft.bannerFile}
            disabled={busy}
            onFile={(file) => onDraftChange({ ...draft, bannerFile: file })}
          />

          {error ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {error}
            </p>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
