"use client";

import {
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

import Button, { IconButton } from "../ui/Button";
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
const FOCUSABLE = "textarea, input, button, a[href]";
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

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
 * character count, the banner text and the banner picture. Focus moves in on
 * open, Tab stays inside, Escape closes, and focus goes back to the opener.
 *
 * The shell (portal, trap, Escape, focus) is page code until the kit has a
 * general Dialog; #5210 moves it there with ConfirmDialog and BestRateDialog.
 */
export default function TermsDialog(props: TermsDialogProps) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  if (!mounted) return null;
  return createPortal(<OpenTermsDialog {...props} />, document.body);
}

function OpenTermsDialog({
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
  const titleId = useId();
  const termsId = useId();
  const bannerId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const wasBusy = useRef(false);
  const lastTooLong = useRef<TooLongField | null>(null);
  const returnFocusRef = useRef(returnFocus);
  useEffect(() => {
    returnFocusRef.current = returnFocus;
  }, [returnFocus]);

  // Opening moves focus to the terms; closing hands it back to the opener,
  // or to the page's fallback when the opener is gone.
  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const first =
      dialogRef.current?.querySelector<HTMLElement>("textarea") ??
      dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) {
        opener.focus();
        return;
      }
      returnFocusRef.current?.()?.focus();
    };
  }, []);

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

  // A save turns off the focused Save, and a browser then drops focus to
  // <body>, outside the trap. Focus waits on the pop-up while it saves and
  // goes back to Save after a refusal (review round 2, finding 4).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const active = document.activeElement;
    const lost = !active || active === document.body || active === dialog;
    if (busy) {
      if (lost || dialog.contains(active)) dialog.focus();
    } else if (wasBusy.current && lost) {
      saveRef.current?.focus();
    }
    wasBusy.current = busy;
  }, [busy]);

  // Capture phase: runs before any handler on the page behind.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!busy) onClose();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onClose]);

  function onTrapKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const nodes = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [],
    ).filter(
      (node) =>
        !(node as HTMLButtonElement).disabled && !node.closest("[inert]"),
    );
    if (nodes.length === 0) {
      event.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const onDialog = document.activeElement === dialogRef.current;
    if (event.shiftKey && (onDialog || document.activeElement === first)) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (onDialog || document.activeElement === last)
    ) {
      event.preventDefault();
      first.focus();
    }
  }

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
    <div
      // A press on the dimmed page would move focus behind the dialog.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
      className="bg-ggc-ink/55 fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy || undefined}
        tabIndex={-1}
        onKeyDown={onTrapKeyDown}
        className={`rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog font-ggc flex max-h-full w-full flex-col overflow-y-auto outline-none ${
          tooLong ? "max-w-[560px]" : "max-w-[760px]"
        }`}
      >
        <div className="border-ggc-line flex items-start gap-3 border-b px-6 py-4">
          <div className="flex min-w-0 flex-auto flex-col gap-1">
            <h2
              id={titleId}
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              {title}
            </h2>
            <p className="text-ggc-body text-ggc-ink-muted m-0">{subtitle}</p>
            {tooLong ? null : (
              <p className="text-ggc-caption text-ggc-ink-faint m-0 tabular-nums">
                {brandCountLine(brandCount)}
              </p>
            )}
          </div>
          <IconButton
            label="Close"
            icon="close"
            size={36}
            disabled={busy}
            onClick={onClose}
          />
        </div>

        {tooLong ? (
          <>
            <div className="flex flex-col gap-1 px-6 py-4">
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
            <div className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4">
              <Button ref={backRef} onClick={onBackToText}>
                Back to the text
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-4 px-6 py-4">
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
            </div>

            <div className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4">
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
            </div>
          </>
        )}
      </div>
    </div>
  );
}
