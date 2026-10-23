import { SYSTEM_CONSENT_GOTOTRACK_COPY } from "@mobile/consent/systemConsentCopy";

/**
 * English source strings for the GoGoTrack page (design approved 2026-10-23:
 * Off, Allow usage access, On, and the store build's catalog), plus the two
 * states the boards imply (paused by the server, and an empty shop list).
 *
 * Never reword these in place: `translateCopy` is keyed by the English string,
 * so an edit orphans the Thai and Vietnamese entries (`gototrackGuide*` keys in
 * `src/messages/mobile-overlay.{en,th,vi}.json`). One table lets the i18n test
 * check every string the page shows. "Back", "Loading", "Try again", "Up to
 * {rate}" and the denied title already have reviewed translations; "GoGoTrack" and "GoGoCash"
 * are brand names and stay as they are.
 */
export const GOTOTRACK_GUIDE_COPY = {
  back: "Back",
  loading: "Loading",
  /** The member's settings did not load: shown with a retry, never as Off. */
  loadFailed: "GoGoTrack can't load right now.",
  retry: "Try again",
  // Off
  exampleLabel: "Example: GoGoCash asks to activate cashback when Shopee opens",
  exampleTitle: "Cashback available at Shopee",
  exampleLine: "Activate before you shop",
  exampleButton: "Activate",
  offTitle: "Never miss cashback",
  offBody: "Turn on GoGoTrack and we remind you to activate cashback when you open a supported shopping app.",
  step1: "Open Shopee, Lazada or another supported app",
  step2: "GoGoCash asks: Activate cashback?",
  step3: "Tap Activate and shop as usual",
  privacy: "We only see which app is open. Never what you type, view or buy. Turn it off any time.",
  moreShops: "+{count} shops",
  seeShops: "See supported shops",
  turnOn: "Turn on GoGoTrack",
  turnOnNote: "Android asks you to allow usage access next.",
  // Allow usage access (the sheet over Off)
  allowTitle: "One last step",
  allowBody: "Android keeps this setting on its own screen. Turn on GoGoCash there, then come back. We bring you straight here.",
  allowPictureLabel: "What you will see in Android settings: GoGoCash with Allow usage access switched on",
  allowPictureTitle: "In Android settings",
  allowSwitch: "Allow usage access",
  allowButton: "Open Android settings",
  allowPrivacy: "We only see which app is open, never what you type, view or buy.",
  /** Back from Android settings without the grant. Its body names the old three-step list, so only the title shows. */
  allowDenied: SYSTEM_CONSENT_GOTOTRACK_COPY.deniedTitle,
  // On
  onTitle: "GoGoTrack is on",
  onBody: "We remind you when you open one of {count} supported shopping apps.",
  remind: "Remind me with a notification",
  remindSub: "Even when GoGoCash is closed",
  shops: "Supported shops",
  recent: "Recently activated",
  activated: "Activated",
  today: "Today, {time}",
  yesterday: "Yesterday, {time}",
  turnOff: "Turn off GoGoTrack",
  // Store build (catalog)
  soonTitle: "Automatic reminders are coming soon",
  soonBody: "Until then, start cashback yourself with GoGoLink before you shop.",
  search: "Search supported shops",
  shopsCount: "Supported shops ({count})",
  rate: "Up to {rate}",
  goLink: "Start cashback with GoGoLink",
  noMatch: "No shops match your search",
  // Neutral on purpose: the shop list cannot tell a failed load from an empty one.
  noShops: "No supported shops to show right now.",
  // Paused by the server kill switch
  pausedTitle: "GoGoTrack is paused",
  pausedBody: "Reminders are off for a short while. Start cashback with GoGoLink before you shop.",
} as const;
