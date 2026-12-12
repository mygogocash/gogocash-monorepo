import { useMemo, useState, type Dispatch, type SetStateAction } from "react";

import type { AddressDraft, MyInfoDraft } from "./ProfileInfoGuideEdit";

/** Design H's two cards that open for editing: My info and Address. */
export type ProfileInfoEditCard = "info" | "address";

type CardValues = { address: AddressDraft; info: MyInfoDraft };

/** Every field Personal Information edits, across both cards. */
type ProfileInfoEditFields = MyInfoDraft & AddressDraft;
type ProfileInfoEditField = keyof ProfileInfoEditFields;

/**
 * An open edit of Personal Information: the card design H's page shows open,
 * and each field the member changed, against the saved value it started from.
 * A field the member did not change is never here, so a page that takes the
 * edit over can only send what the member typed.
 */
export type ProfileInfoEditDraft = {
  card: ProfileInfoEditCard;
  changes: Partial<ProfileInfoEditFields>;
};

const CARD_FIELDS: Record<ProfileInfoEditCard, readonly ProfileInfoEditField[]> = {
  address: ["country", "zip", "state", "city", "address"],
  info: ["username", "birthdate", "gender"],
};

const otherCard = (card: ProfileInfoEditCard): ProfileInfoEditCard => (card === "info" ? "address" : "info");

function withoutCard(changes: Partial<ProfileInfoEditFields>, card: ProfileInfoEditCard): Partial<ProfileInfoEditFields> {
  const rest = { ...changes };
  for (const field of CARD_FIELDS[card]) delete rest[field];
  return rest;
}

function holdsTyping(changes: Partial<ProfileInfoEditFields>, card: ProfileInfoEditCard): boolean {
  return CARD_FIELDS[card].some((field) => field in changes);
}

/** What a card shows: its saved values, with the member's changes on top. */
export function draftedValues<C extends ProfileInfoEditCard>(card: C, saved: CardValues[C], changes: Partial<ProfileInfoEditFields>): CardValues[C] {
  const shown: Record<string, string> = { ...saved };
  for (const field of CARD_FIELDS[card]) {
    const typed = changes[field];
    if (typed !== undefined) shown[field] = typed;
  }
  return shown as CardValues[C];
}

/** The card's fields where `next` differs from `saved`, kept as typed (spaces too). */
function changedFields(card: ProfileInfoEditCard, next: Record<string, string>, saved: Record<string, string>): Partial<ProfileInfoEditFields> {
  const changed: Partial<Record<ProfileInfoEditField, string>> = {};
  for (const field of CARD_FIELDS[card]) {
    if (next[field] !== saved[field]) changed[field] = next[field];
  }
  return changed as Partial<ProfileInfoEditFields>;
}

export type ProfileInfoEditDraftControl = {
  /** The open edit, or null while no card is open. */
  draft: ProfileInfoEditDraft | null;
  /** Opens a card. The card it replaces keeps its typing, for when it opens again. */
  open(card: ProfileInfoEditCard): void;
  /** A change typed or picked in an open card; `saved` is what that card shows untouched. */
  change<C extends ProfileInfoEditCard>(card: C, saved: CardValues[C], change: Partial<CardValues[C]>): void;
  /**
   * A card saved or cancelled: its typing goes. If it was the open card and
   * the other card still holds typing, that card opens with it; otherwise the
   * edit ends.
   */
  settle(card: ProfileInfoEditCard): void;
};

type HeldEdit = { account: string | null; draft: ProfileInfoEditDraft | null };

function editActions(setHeld: Dispatch<SetStateAction<HeldEdit>>): Omit<ProfileInfoEditDraftControl, "draft"> {
  return {
    change: (card, saved, change) =>
      setHeld((current) => {
        // A change that lands after the edit ended (a postcode list arriving late) goes nowhere.
        if (!current.draft) return current;
        const next = { ...draftedValues(card, saved, current.draft.changes), ...change };
        const changes = { ...withoutCard(current.draft.changes, card), ...changedFields(card, next, saved) };
        return { ...current, draft: { ...current.draft, changes } };
      }),
    open: (card) => setHeld((current) => ({ ...current, draft: { card, changes: current.draft?.changes ?? {} } })),
    settle: (card) =>
      setHeld((current) => {
        if (!current.draft) return current;
        const changes = withoutCard(current.draft.changes, card);
        // A save that lands after the member opened the other card leaves that card open.
        if (current.draft.card !== card) return { ...current, draft: { ...current.draft, changes } };
        const other = otherCard(card);
        return { ...current, draft: holdsTyping(changes, other) ? { card: other, changes } : null };
      }),
  };
}

/**
 * Personal Information's open edit (D3, the founder, 12 Dec 2026: "Above the
 * layout switch, keep typing"). The screen keeps it above its desktop-line
 * switch, so a fold or a rotation across that line keeps the open card and
 * what is typed in it. It lives in memory only, never in device or browser
 * storage: it goes when the page closes, and a new account, or a sign-out,
 * starts with no open edit. Design H's page keeps its own when no screen
 * hands it one.
 */
export function useProfileInfoEditDraft(account: string | null = null): ProfileInfoEditDraftControl {
  const [held, setHeld] = useState<HeldEdit>({ account, draft: null });
  if (held.account !== account) {
    // Nothing typed for one account carries over to the next, or past a sign-out.
    setHeld({ account, draft: null });
  }
  // The actions reach the edit only through `setHeld`, so they stay the same from render to render.
  const actions = useMemo(() => editActions(setHeld), []);
  return { ...actions, draft: held.account === account ? held.draft : null };
}
