import { useEffect, useId, useState } from "react";

/**
 * One modal question at a time on the page (review r4 L1). Each kit dialog
 * traps focus and closes on Escape at the document, so two open together
 * fight over focus and one Escape closes both. A part takes the page's seat
 * when it starts to ask (the 1B question's reads, the Off question, a
 * Remove) and gives it back when the question ends; while one part holds
 * it, another part's question is not asked.
 */
export type QuestionGate = {
  /** True when `who` may ask now: nobody else is preparing or asking. */
  claim: (who: string) => boolean;
  /** Frees the page for the next question, when `who` holds it. */
  release: (who: string) => void;
};

function createQuestionGate(): QuestionGate {
  let holder: string | null = null;
  return {
    claim(who) {
      if (holder !== null && holder !== who) return false;
      holder = who;
      return true;
    },
    release(who) {
      if (holder === who) holder = null;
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
};

/** A part's seat; a part that goes away gives it back. */
export function useGateSeat(gate: QuestionGate): GateSeat {
  const who = useId();
  useEffect(() => () => gate.release(who), [gate, who]);
  return {
    claim: () => gate.claim(who),
    release: () => gate.release(who),
  };
}
