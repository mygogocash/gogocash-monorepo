/**
 * Modal pop-ups redesign (#4243 / tab 54): status words, draft rows, and
 * dirty counting for the replace-set save.
 */

import {
  getAppOpenPopupUiStatus,
  hasAppOpenPopupArtwork,
  type AppOpenPopup,
  type AppOpenPopupDuration,
  type AppOpenPopupInput,
  type AppOpenPopupUiStatus,
} from "@gogocash/contracts";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import type { StatusTone } from "../ui/statusTones";

/** Board words for the pop-ups list (1A). */
export type PopupStatusLabel =
  "Showing" | "Starts later" | "Needs a picture" | "Switched off" | "Ended";

const STATUS_WORDS: Record<AppOpenPopupUiStatus, PopupStatusLabel> = {
  Active: "Showing",
  Scheduled: "Starts later",
  "Needs image": "Needs a picture",
  Disabled: "Switched off",
  Ended: "Ended",
};

const STATUS_TONES: Record<PopupStatusLabel, StatusTone> = {
  Showing: "positive",
  "Starts later": "info",
  "Needs a picture": "warning",
  "Switched off": "neutral",
  Ended: "returned",
};

export const POPUP_DURATION_OPTIONS: ReadonlyArray<{
  value: AppOpenPopupDuration;
  label: string;
}> = [
  { value: "3", label: "3 seconds" },
  { value: "5", label: "5 seconds" },
  { value: "until_close", label: "Until closed" },
];

export function popupDurationLabel(duration: AppOpenPopupDuration): string {
  return (
    POPUP_DURATION_OPTIONS.find((option) => option.value === duration)?.label ??
    duration
  );
}

export function popupStatusLabel(
  status: AppOpenPopupUiStatus,
): PopupStatusLabel {
  return STATUS_WORDS[status];
}

function popupStatusTone(label: PopupStatusLabel): StatusTone {
  return STATUS_TONES[label];
}

/**
 * One pop-up as the page edits it. `key` is local React identity; `persistedId`
 * is the server id (empty until first save).
 */
export type PopupDraft = {
  key: string;
  persistedId: string;
  imageDesktop: string;
  imageMobile: string;
  duration: AppOpenPopupDuration;
  link: string;
  startDate: string;
  endForever: boolean;
  endDate: string;
  enabled: boolean;
};

export type PopupRow = {
  key: string;
  label: string;
  imageDesktop: string;
  imageMobile: string;
  opensLabel: string;
  staysLabel: string;
  status: PopupStatusLabel;
  statusTone: StatusTone;
  scheduleLine: string;
  outlined: boolean;
};

function makePopupKey(): string {
  return `popup-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function defaultPopupDraft(): PopupDraft {
  return {
    key: makePopupKey(),
    persistedId: "",
    imageDesktop: "",
    imageMobile: "",
    duration: "5",
    link: "",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
  };
}

export function serverPopupToDraft(popup: AppOpenPopup): PopupDraft {
  return {
    key: popup.id || makePopupKey(),
    persistedId: popup.id,
    imageDesktop: popup.imageDesktop,
    imageMobile: popup.imageMobile,
    duration: popup.duration,
    link: popup.link,
    startDate: popup.startDate,
    endForever: popup.endForever,
    endDate: popup.endForever ? "" : popup.endDate,
    enabled: popup.enabled,
  };
}

function draftToInput(draft: PopupDraft): AppOpenPopupInput {
  return {
    ...(draft.persistedId ? { id: draft.persistedId } : {}),
    imageDesktop: draft.imageDesktop,
    imageMobile: draft.imageMobile,
    link: draft.link.trim(),
    duration: draft.duration,
    startDate: draft.startDate.trim(),
    endForever: draft.endForever,
    endDate: draft.endForever ? "" : draft.endDate.trim(),
    enabled: draft.enabled,
  };
}

function draftAsPopup(draft: PopupDraft, order: number): AppOpenPopup {
  return {
    id: draft.persistedId || draft.key,
    order,
    imageDesktop: draft.imageDesktop,
    imageMobile: draft.imageMobile,
    link: draft.link,
    duration: draft.duration,
    startDate: draft.startDate,
    endForever: draft.endForever,
    endDate: draft.endDate,
    enabled: draft.enabled,
  };
}

function scheduleLine(draft: PopupDraft): string {
  const start = draft.startDate.trim();
  if (!start && draft.endForever) return "";
  const startWords = start ? formatDateTimeLine(start) : EMPTY_VALUE;
  const endWords = draft.endForever
    ? "No end"
    : draft.endDate.trim()
      ? formatDateTimeLine(draft.endDate)
      : EMPTY_VALUE;
  return `${startWords} – ${endWords}`;
}

export function popupRows(
  drafts: readonly PopupDraft[],
  now: Date,
  timezone: string,
): PopupRow[] {
  return drafts.map((draft, index) => {
    const popup = draftAsPopup(draft, index + 1);
    const status = getAppOpenPopupUiStatus(popup, now, timezone);
    const label = popupStatusLabel(status);
    const link = draft.link.trim();
    return {
      key: draft.key,
      label: `Pop-up ${index + 1}`,
      imageDesktop: draft.imageDesktop,
      imageMobile: draft.imageMobile,
      opensLabel: link || EMPTY_VALUE,
      staysLabel: popupDurationLabel(draft.duration),
      status: label,
      statusTone: popupStatusTone(label),
      scheduleLine: scheduleLine(draft),
      outlined: hasAppOpenPopupArtwork(draft),
    };
  });
}

/** Wire snapshot for dirty checks — order matters. */
export function popupSnapshot(
  drafts: readonly PopupDraft[],
): AppOpenPopupInput[] {
  return drafts.map(draftToInput);
}

/**
 * Count of values that differ from the saved snapshot (UnsavedBar `changes`).
 * Order changes count as one value per moved row position mismatch.
 */
export function countPopupChanges(
  current: readonly PopupDraft[],
  saved: readonly AppOpenPopupInput[],
): number {
  const now = popupSnapshot(current);
  let changes = 0;
  const len = Math.max(now.length, saved.length);
  for (let i = 0; i < len; i++) {
    const a = now[i];
    const b = saved[i];
    if (!a || !b) {
      changes += 1;
      continue;
    }
    for (const key of Object.keys(a) as (keyof AppOpenPopupInput)[]) {
      if (a[key] !== b[key]) changes += 1;
    }
  }
  return changes;
}
