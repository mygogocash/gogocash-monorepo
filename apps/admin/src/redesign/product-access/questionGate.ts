import { useEffect, useId, useState, useSyncExternalStore } from "react";

/**
 * One modal question at a time on the page (review r4 L1). Each kit dialog
 * traps focus and closes on Escape at the document, so two open together
 * fight over focus and one Escape closes both. A part takes the page's seat
 * when it starts to ask (the question's reads, the question itself, a
 * Remove) and gives it back when the question ends; while one part holds
 * it, another part's question is not asked, and that part says why (review
 * r5 L3).
 */
export type QuestionGate = {
  /** True when `who` may ask now: nobody else is preparing or asking. */
  claim: (who: string, product: string) => boolean;
  /** Frees the page for the next question, when `who` holds it. */
  release: (who: string) => void;
  /** The product whose question holds the page, when a part other than `who` holds it. */
  heldFor: (who: string) => string | null;
  /** Called after every claim and release that changes the holder. */
  subscribe: (listener: () => void) => () => void;
};

function createQuestionGate(): QuestionGate {
  let holder: { who: string; product: string } | null = null;
  const listeners = new Set<() => void>();
  function changed() {
    for (const listener of listeners) listener();
  }
  return {
    claim(who, product) {
      if (holder !== null) return holder.who === who;
      holder = { who, product };
      changed();
      return true;
    },
    release(who) {
      if (holder?.who !== who) return;
      holder = null;
      changed();
    },
    heldFor(who) {
      return holder !== null && holder.who !== who ? holder.product : null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The page's gate, the same object for the page's whole life. */
export function useQuestionGate(): QuestionGate {
  const [gate] = useState(createQuestionGate);
  return gate;
}

/** One part's place at the gate. */
export type GateSeat = {
  /** Takes the page's seat; false while another part holds it. */
  claim: () => boolean;
  /** Gives it back. Called where the question ends, so no effect can run late and free a newer claim. */
  release: () => void;
  /**
   * Why this part's last pick was not asked, while the part that holds the
   * page still holds it; null otherwise. Shown in the part's status line.
   */
  waiting: string | null;
};

/** A part's seat; a part that goes away gives it back. */
export function useGateSeat(gate: QuestionGate, product: string): GateSeat {
  const who = useId();
  useEffect(() => () => gate.release(who), [gate, who]);
  const heldFor = useSyncExternalStore(
    gate.subscribe,
    () => gate.heldFor(who),
    () => null,
  );
  // A pick was not asked. Once the page is free the reason is old news.
  const [refused, setRefused] = useState(false);
  if (refused && heldFor === null) setRefused(false);
  return {
    claim: () => {
      const taken = gate.claim(who, product);
      if (!taken) setRefused(true);
      return taken;
    },
    release: () => gate.release(who),
    waiting:
      refused && heldFor !== null
        ? `Finish or cancel the ${heldFor} question first.`
        : null,
  };
}
