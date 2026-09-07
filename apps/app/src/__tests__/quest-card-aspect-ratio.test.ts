import { describe, expect, it } from "vitest";
import { questMediaAspectRatio } from "@gogocash/contracts";

import { QUEST_CARD_ASPECT_RATIO } from "@mobile/components/QuestListCard";

/**
 * The card computes its shape when the module loads.
 *
 * That used to call straight into the shared media registry, which THROWS for
 * an unregistered surface. The card is rendered inside the navigator, so the
 * throw did not break one card — it unmounted every screen in the app. It was
 * seen doing exactly that when a stale bundle held a contracts build without
 * the card slot.
 *
 * The component now falls back to the drawn shape instead. This keeps the
 * fallback honest: if the registry ever declares a different shape, the two
 * must not silently disagree.
 */
describe("QUEST_CARD_ASPECT_RATIO", () => {
  it("matches the shape the shared media registry declares for the card", () => {
    expect(QUEST_CARD_ASPECT_RATIO).toBe(questMediaAspectRatio("card"));
  });

  it("is the Facebook cover shape the card art is cut to", () => {
    expect(QUEST_CARD_ASPECT_RATIO).toBe(851 / 315);
  });
});
