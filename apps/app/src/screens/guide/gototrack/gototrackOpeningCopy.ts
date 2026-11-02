/**
 * English source strings for the shared GoGoTrack "opening the shop" frame
 * (drawing A for /go/{code}, reused on the GoGoTrack shop hand-off).
 *
 * Never reword these in place: `translateCopy` is keyed by the English string,
 * so an edit orphans the Thai and Vietnamese entries (`gototrackOpening*` keys
 * in `src/messages/mobile-overlay.{en,th,vi}.json`).
 */
export const GOTOTRACK_OPENING_COPY = {
  openingTitle: "Opening the shop",
  openingBody: "Cashback is on. Shop and pay as usual",
  failedTitle: "Could not open this sponsored shop link.",
  retry: "Try again",
  backToQuest: "Back to Quest",
} as const;
