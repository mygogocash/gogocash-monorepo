"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import Button from "../ui/Button";
import RefusalLine from "../ui/RefusalLine";
import { isRefusal } from "../ui/refusal";
import { readQuests, useNeedsRead } from "./editQuestHeld";

/**
 * Shown once for the whole quest after a save that answered but could not
 * be read afterwards: every step's writes stay off until a read comes back
 * (#7484 review). Reading never sends the save again. The words sit in a
 * status region that is always on the page, with the button outside it;
 * after each read, focus lands on the words, since a good read takes the
 * button away. A refusal shows the server's words with no retry.
 */
export default function EditQuestReadAgain({ questId }: { questId: string }) {
  const queryClient = useQueryClient();
  const needsRead = useNeedsRead(questId);
  const [reading, setReading] = useState<"reading" | "failed" | null>(null);
  const [refused, setRefused] = useState<unknown>(null);
  const [readDone, setReadDone] = useState(false);
  // Bumped after each read: the words take focus once they are drawn.
  const [focusTick, setFocusTick] = useState(0);
  const wordsRef = useRef<HTMLDivElement>(null);
  // A newer save that could not be read starts over.
  if (needsRead && readDone) {
    setReadDone(false);
    setRefused(null);
    setReading(null);
  }
  useEffect(() => {
    if (focusTick > 0) wordsRef.current?.focus();
  }, [focusTick]);

  async function readAgain() {
    if (reading === "reading") return;
    setReading("reading");
    const read = await readQuests(queryClient);
    if (read.rows) {
      setReading(null);
      setReadDone(true);
    } else if (isRefusal(read.error)) {
      // Reading again cannot change a refusal: say why, with no retry.
      setReading(null);
      setRefused(read.error);
    } else {
      setReading("failed");
    }
    setFocusTick((tick) => tick + 1);
  }

  let words: string | null = null;
  if (needsRead && refused === null) {
    words =
      reading === "failed"
        ? "The quest still could not be read, so nothing can be saved yet. Try again in a moment."
        : "The quest has not been read since the save. Nothing can be saved until it is read again.";
  } else if (!needsRead && readDone) {
    words = "The quest was read again. Changes can be saved.";
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <div
        ref={wordsRef}
        tabIndex={-1}
        role="status"
        className="text-ggc-body text-ggc-ink"
      >
        {words}
      </div>
      {needsRead && refused !== null ? (
        <RefusalLine error={refused} about="Could not read the quest again." />
      ) : null}
      {needsRead && refused === null ? (
        <Button
          type="button"
          variant="secondary"
          disabled={reading === "reading"}
          onClick={() => void readAgain()}
        >
          {reading === "reading" ? "Reading…" : "Read the quest again"}
        </Button>
      ) : null}
    </div>
  );
}
