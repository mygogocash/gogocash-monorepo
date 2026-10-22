/**
 * English source strings for the widget Customize screen (design "Customize
 * home screen widget", owner approval 2026-10-22).
 *
 * Never reword these in place: `translateCopy` is keyed by the English string,
 * so an edit orphans the Thai and Vietnamese entries in
 * `src/messages/mobile-overlay.{en,th,vi}.json`. One table lets the i18n test
 * check every string the screen shows. "Profile", "Light" and "Dark" already
 * have reviewed translations in the shared catalog.
 */
export const WIDGET_CUSTOMIZE_COPY = {
  title: "Home screen widget",
  preview: "Widget preview",
  style: "Style",
  green: "Green",
  auto: "Match phone",
  hideAmounts: "Hide amounts",
  hideAmountsSub: "Shows ฿•••• instead of your balance",
  howToAdd: "How to add it",
  howToAddAndroid:
    "Touch and hold an empty spot on your home screen, tap Widgets, then find GoGoCash and drag GoGoCash Wallet onto the screen.",
  howToAddIos:
    "Touch and hold an empty spot on your home screen, tap Edit, then Add Widget. Search for GoGoCash and add GoGoCash Wallet.",
  footer: "Settings apply to every GoGoCash widget on this phone",
} as const;

/** The Customize page's route (`app/widget.tsx`). */
export const WIDGET_CUSTOMIZE_HREF = "/widget";
