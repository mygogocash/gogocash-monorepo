"use client";

import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

import { recentCalls } from "@/lib/diagnostics/problemLog";

import Button from "./Button";
import type { ErrorCase, ErrorOp } from "./errorCases";
import { CopyButton } from "./IdCopy";
import {
  captureMaskedScreenshot,
  type MaskedScreenshot,
} from "./maskedCapture";
import { captureFailureWords } from "./maskedCaptureError";
import { isMaskedCaptureEnabled } from "./maskedCaptureFlag";
import {
  buildProblemReport,
  loadBuildSha,
  readReportEnvironment,
} from "./problemReport";
import {
  describeSendFailure,
  knownProblemReportAvailability,
  loadProblemReportAvailability,
  sendProblemReport,
  type SendFailure,
} from "./problemReportSend";
import { ReportOutcomeSlot } from "./reportOutcomeSlot";
import { useReportAdmin } from "./useReportAdmin";

type CopyState = "idle" | "copied" | "failed";
type SendState = "idle" | "sending" | "sent" | "failed";
/** What the screenshot step last said: nothing, or what just happened. */
type ShotNote = "none" | "capturing" | "added" | "removed" | "failed";

/** What Send to Super Admin says, while it runs and once it is done. */
const SEND_WORDS: Record<Exclude<SendState, "failed">, string> = {
  idle: "",
  sending: "Sending to a Super Admin…",
  sent: "Sent to a Super Admin.",
};

/** What the screenshot step says while it runs and once it is done (E4). */
const SHOT_WORDS: Record<Exclude<ShotNote, "failed">, string> = {
  none: "",
  capturing: "Capturing the page…",
  added:
    "Screenshot added. It is sent only with the report, when you press Send to Super Admin.",
  removed: "Screenshot removed.",
};

export type ReportProblemProps = {
  /** The failure, as the client rejected it. */
  error: unknown;
  /** The case the line or toast shows. */
  shown: ErrorCase;
  op?: ErrorOp;
  /** A toast's subject: what failed. */
  subject?: string;
};

const STATUS_WORDS: Record<CopyState, string> = {
  idle: "",
  copied: "Copied. Paste it into your AI chat.",
  failed: "Could not copy. Select the report below and copy it.",
};

/**
 * "Ref: <id>" for a send that did not go through (E7): the failed call's
 * correlation id, which support finds on the server's log lines, and a 36px
 * "Copy reference" button that copies exactly the id. The same two parts the
 * error line draws under its support code (E2).
 */
function SendRef({ id }: { id: string }) {
  const textId = useId();
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <p
        id={textId}
        className="text-ggc-caption text-ggc-ink-muted m-0 min-w-0 [overflow-wrap:anywhere]"
      >
        {`Ref: ${id}`}
      </p>
      <CopyButton
        value={id}
        label="Copy reference"
        describedBy={textId}
        size={36}
      />
    </div>
  );
}

/**
 * "Report this problem" (#5710 E3), under every error line and in every
 * error toast of the kit: a disclosure that offers Copy for AI, which copies
 * the redacted problem report (`problemReport.ts`) to the clipboard. Nothing
 * is sent anywhere by Copy. E4's Capture screen joins the same panel.
 *
 * Add a screenshot (E4) is Send's optional companion: a picture of the visible
 * page with every element the pages mark as personal data covered, made in the
 * browser (`maskedCapture.ts`) only when pressed and kept in memory until Send
 * is pressed. The admin sees it first and can retake or remove it. Copy for AI
 * never includes it. It is offered only where Send is, because Send is the only
 * place it can go.
 *
 * Send to Super Admin (E7) emails that same report, only when pressed, to the
 * address a head-office Super Admin set. It is offered only while the server
 * says an address is set (asked each time the panel opens; any failure reads
 * as not set, so Copy for AI is then the only button). While it runs and once
 * it has sent, the button stays focused and says so (`aria-disabled`, never
 * `disabled`, so focus never drops to the page); a failed send says what the
 * server said, the support code and "Ref: <id>" of the failed call, and can
 * be pressed again.
 *
 * - The toggle is a text button with a 36px target; the panel opens under it
 *   in the flow, so it fits a phone-width toast and a dialog alike.
 * - The outcome is said in a status that is on the panel from when it opens.
 *   Inside a live region (a toast, a wait line), the part is
 *   `aria-live="off"` and the status sits outside the region
 *   (`ReportOutcomeSlot`), so nothing of the panel is read as an alert and
 *   no status nests in one. When the browser refuses the clipboard, the
 *   report is shown in a read-only box, focused and selected, to copy by hand.
 * - Escape closes the panel and puts focus back on the toggle, inside a
 *   `Dialog` too (`data-owns-escape` while open); the next Escape is the
 *   dialog's or the side panel's.
 * - A new error on the same line forgets "Copied".
 * - The report lists the API calls as they were when this error came, so the
 *   refetches that follow a failed write never push the failing call out.
 */
export default function ReportProblem({
  error,
  shown,
  op,
  subject,
}: ReportProblemProps) {
  const admin = useReportAdmin();
  const region = useContext(ReportOutcomeSlot);
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const addShotRef = useRef<HTMLButtonElement>(null);
  const reportRef = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  // Whether an address is set: the last answer at once, then asked again on
  // every open. Null until the first answer; Send shows only on true.
  const [available, setAvailable] = useState<boolean | null>(
    knownProblemReportAvailability,
  );
  const alive = useRef(true);
  const sendingNow = useRef(false);
  const capturingNow = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // The calls as they were when this error arrived (the failing call is the
  // newest of them), read again only for a new error: React's "adjust state
  // when a prop changes" pattern, so no effect paints the old list first.
  const [atError, setAtError] = useState(() => ({
    error,
    calls: recentCalls(),
  }));
  if (atError.error !== error) setAtError({ error, calls: recentCalls() });
  const [copy, setCopy] = useState<{
    error: unknown;
    state: CopyState;
    text: string;
  }>({ error, state: "idle", text: "" });
  // A copy belongs to the error it was made for.
  const current =
    copy.error === error ? copy : { error, state: "idle" as const, text: "" };
  // So does a send.
  const [send, setSend] = useState<{
    error: unknown;
    state: SendState;
    failure: SendFailure | null;
  }>({ error, state: "idle", failure: null });
  const currentSend =
    send.error === error
      ? send
      : { error, state: "idle" as const, failure: null };
  // So does a screenshot: it is a picture of the page as it was for this error.
  const [shot, setShot] = useState<{
    error: unknown;
    note: ShotNote;
    image: MaskedScreenshot | null;
    failure: string | null;
  }>({ error, note: "none", image: null, failure: null });
  const currentShot =
    shot.error === error
      ? shot
      : { error, note: "none" as const, image: null, failure: null };

  useEffect(() => {
    if (current.state !== "failed") return;
    reportRef.current?.focus();
    reportRef.current?.select();
  }, [current.state, current.text]);

  // Removing the picture takes Remove away, so focus goes to the button that adds one.
  useEffect(() => {
    if (currentShot.note === "removed") addShotRef.current?.focus();
  }, [currentShot.note]);

  const toggle = () => {
    if (!open) {
      void loadBuildSha();
      void loadProblemReportAvailability().then((value) => {
        if (alive.current) setAvailable(value);
      });
    }
    setOpen(!open);
  };

  const copyForAi = async () => {
    // The screenshot's words belong to its own button; Copy starts a new line.
    setShot({ ...currentShot, note: "none" });
    const { text } = buildProblemReport(
      { error, shown, op, subject },
      readReportEnvironment(admin, { error, calls: atError.calls }),
    );
    try {
      if (!navigator.clipboard?.writeText) throw new Error("No clipboard");
      await navigator.clipboard.writeText(text);
      setCopy({ error, state: "copied", text });
    } catch {
      setCopy({ error, state: "failed", text });
    }
  };

  const sendToSuperAdmin = async () => {
    // One send at a time, and nothing after it went: a press while it runs or
    // once it has sent is ignored (the button is `aria-disabled`, not off). Nor
    // while the picture is still being taken: the report would go without it.
    if (
      sendingNow.current ||
      capturingNow.current ||
      currentSend.state === "sent"
    ) {
      return;
    }
    sendingNow.current = true;
    // The copy outcome belongs to the other button: Send starts a new line.
    setCopy({ error, state: "idle", text: "" });
    setShot({ ...currentShot, note: "none" });
    setSend({ error, state: "sending", failure: null });
    try {
      const report = buildProblemReport(
        { error, shown, op, subject, delivery: "send" },
        readReportEnvironment(admin, { error, calls: atError.calls }),
      );
      await sendProblemReport(report, currentShot.image?.dataUrl);
      if (alive.current) setSend({ error, state: "sent", failure: null });
    } catch (failure) {
      if (alive.current) {
        setSend({
          error,
          state: "failed",
          failure: describeSendFailure(failure),
        });
      }
    } finally {
      sendingNow.current = false;
    }
  };

  const addScreenshot = async () => {
    // One picture at a time (the button is `aria-disabled`, not off, so focus stays).
    if (capturingNow.current) return;
    capturingNow.current = true;
    const kept = currentShot.image;
    // The page is read here, in the press itself, before the panel says
    // "Capturing…": the picture shows the page as it was when the admin pressed.
    const taking = captureMaskedScreenshot();
    setCopy({ error, state: "idle", text: "" });
    setShot({ error, note: "capturing", image: kept, failure: null });
    try {
      const image = await taking;
      if (alive.current) {
        setShot({ error, note: "added", image, failure: null });
      }
    } catch (failure) {
      // A retake that fails keeps the picture the admin already has.
      if (alive.current) {
        setShot({
          error,
          note: "failed",
          image: kept,
          failure: captureFailureWords(failure),
        });
      }
    } finally {
      capturingNow.current = false;
    }
  };

  const removeScreenshot = () =>
    setShot({ error, note: "removed", image: null, failure: null });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    toggleRef.current?.focus();
  };

  const sendOutcome =
    currentSend.state === "failed"
      ? `Could not send. ${currentSend.failure?.words ?? ""}`.trim()
      : SEND_WORDS[currentSend.state];
  const shotOutcome =
    currentShot.note === "failed"
      ? `Could not add a screenshot. ${currentShot.failure ?? ""}`.trim()
      : SHOT_WORDS[currentShot.note];
  const outcome = [shotOutcome, sendOutcome, STATUS_WORDS[current.state]]
    .filter(Boolean)
    .join(" ");
  const outcomeClass = "text-ggc-caption text-ggc-ink m-0";
  const shotBusy = currentShot.note === "capturing";
  const sendBusy =
    currentSend.state === "sending" || currentSend.state === "sent" || shotBusy;
  // Off unless the build says exactly "1" (review of #6098, H1): until then
  // the panel is the E7 panel, and Send never carries a picture.
  const captureOn = available === true && isMaskedCaptureEnabled();
  const refId = currentSend.failure?.requestId ?? null;

  return (
    <div
      className="flex w-full min-w-0 flex-col items-start gap-1"
      onKeyDown={onKeyDown}
      aria-live={region ? "off" : undefined}
      data-owns-escape={open ? "" : undefined}
    >
      <Button
        ref={toggleRef}
        variant="text"
        icon="flag"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
        className="min-h-9"
      >
        Report this problem
      </Button>
      {open ? (
        <div id={panelId} className="flex w-full min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon="copy"
              onClick={() => void copyForAi()}
            >
              Copy for AI
            </Button>
            {captureOn ? (
              <Button
                ref={addShotRef}
                variant="secondary"
                size="sm"
                icon="image"
                aria-disabled={shotBusy || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                onClick={() => void addScreenshot()}
              >
                {shotBusy
                  ? "Capturing…"
                  : currentShot.image
                    ? "Retake screenshot"
                    : "Add a screenshot"}
              </Button>
            ) : null}
            {available === true ? (
              <Button
                variant="secondary"
                size="sm"
                icon="chat"
                aria-disabled={sendBusy || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                onClick={() => void sendToSuperAdmin()}
              >
                {currentSend.state === "sending"
                  ? "Sending…"
                  : "Send to Super Admin"}
              </Button>
            ) : null}
          </div>
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {available === true
              ? "Copy for AI copies a report with personal data removed; nothing is sent. Send to Super Admin emails that same report to the address head office set. Nothing is sent unless you press it."
              : "Copies a report for an AI to read, with personal data removed. Nothing is sent."}
          </p>
          {captureOn ? (
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              Add a screenshot is optional. Personal data the pages mark is
              covered, pictures are left out, and the screenshot is sent only
              with the report when you press Send to Super Admin. Copy for AI
              never includes it.
            </p>
          ) : null}
          {currentShot.image ? (
            <figure className="m-0 flex w-full min-w-0 flex-col items-start gap-1">
              {/* eslint-disable-next-line @next/next/no-img-element -- a picture made in this browser, shown only to the admin who made it */}
              <img
                src={currentShot.image.dataUrl}
                alt="Screenshot of this page with personal data covered"
                className="rounded-ggc-md border-ggc-line box-border max-h-48 w-full min-w-0 border object-contain object-left-top"
              />
              <figcaption className="text-ggc-caption text-ggc-ink-muted m-0">
                {currentShot.image.coveredCount === 0
                  ? "Nothing on this page is marked as personal data, so nothing was covered. Check the picture before you send it."
                  : `Personal data is covered in ${currentShot.image.coveredCount} ${currentShot.image.coveredCount === 1 ? "place" : "places"}. Check it before you send.`}{" "}
                Nothing is sent until you press Send to Super Admin.
              </figcaption>
              <Button
                variant="text"
                icon="close"
                className="min-h-9"
                onClick={removeScreenshot}
              >
                Remove screenshot
              </Button>
            </figure>
          ) : null}
          {region ? (
            // Shown here, said once by the status in the region's slot.
            <p aria-hidden="true" className={outcomeClass}>
              {outcome}
            </p>
          ) : (
            <p role="status" className={outcomeClass}>
              {outcome}
            </p>
          )}
          {currentSend.state === "failed" && currentSend.failure ? (
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="text-ggc-caption text-ggc-ink-muted m-0">
                {currentSend.failure.code}
              </p>
              {refId ? <SendRef id={refId} /> : null}
            </div>
          ) : null}
          {current.state === "failed" ? (
            <textarea
              ref={reportRef}
              readOnly
              aria-label="Problem report"
              value={current.text}
              rows={8}
              className="rounded-ggc-md border-ggc-line bg-ggc-surface-raised text-ggc-caption text-ggc-ink font-ggc-mono focus-visible:outline-ggc-focus box-border w-full min-w-0 resize-y border px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2"
            />
          ) : null}
        </div>
      ) : null}
      {open && region?.slot
        ? createPortal(
            <p role="status" className="sr-only">
              {outcome}
            </p>,
            region.slot,
          )
        : null}
    </div>
  );
}
