/**
 * Kill switch for the three-step quest editor.
 *
 * Quest authoring is the only surface for setting up a month's campaign and
 * its prize money, so a layout regression found on the 1st has to be
 * revertible without waiting on a deploy. Default ON, because a flag nobody
 * turns on ships nothing; only the literal "false" falls back to the single
 * page, matching the idiom used by QUEST_AUTO_CLOSE_ENABLED and its siblings.
 *
 * Read as its own literal rather than through a passed-in env object so Next
 * inlines it into the client bundle.
 */
export function isQuestStepperEnabled(
  raw: string | undefined = process.env.NEXT_PUBLIC_QUEST_STEPPER_ENABLED,
): boolean {
  return raw !== "false";
}
