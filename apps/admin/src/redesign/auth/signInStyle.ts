/**
 * Class strings for the classic sign-in form, drawn with the ggc tokens so both
 * themes follow the day and night choice (#5705, ux-audit P3-24). They live in
 * the redesign folder, where the ggc tokens are the design set; the classic
 * form imports them so it looks the same as the redesigned sign-in page.
 */
export const SIGN_IN = {
  field:
    "font-ggc text-ggc-body text-ggc-ink bg-ggc-field border-ggc-line-strong placeholder:text-ggc-ink-faint focus-visible:outline-ggc-focus h-11 w-full rounded-lg border px-3 focus-visible:outline-2 focus-visible:outline-offset-2",
  label: "font-ggc text-ggc-body text-ggc-ink mb-1.5 block",
  main: "font-ggc flex w-full flex-1 flex-col items-center justify-center px-4 py-8 sm:px-6",
  title: "text-ggc-page-title text-ggc-ink m-0 font-bold",
  subtitle: "text-ggc-body text-ggc-ink-muted m-0 mt-2",
  quickBox: "border-ggc-notice-line bg-ggc-notice mb-6 rounded-xl border p-4",
  quickHead:
    "text-ggc-caption text-ggc-notice-ink mb-3 text-center font-medium tracking-wide uppercase",
  quickNote: "text-ggc-caption text-ggc-notice-ink mt-2 text-center",
  divider: "border-ggc-line border-t pt-6",
  dividerText:
    "text-ggc-caption text-ggc-ink-muted mb-4 text-center font-medium tracking-wide uppercase",
  star: "text-ggc-danger",
  eye: "fill-ggc-ink-muted",
  tick: "accent-ggc-accent size-4.5 shrink-0 cursor-pointer",
  remember:
    "font-ggc text-ggc-body text-ggc-ink flex cursor-pointer items-center gap-2",
  quickButton:
    "border-ggc-notice-line bg-ggc-warning-soft text-ggc-notice-ink focus-visible:outline-ggc-focus w-full rounded-lg border px-4 py-3 text-ggc-body font-semibold transition-colors hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
  error:
    "border-ggc-danger bg-ggc-danger-soft text-ggc-danger-strong text-ggc-body mb-4 rounded-lg border p-3",
  eyeButton:
    "focus-visible:outline-ggc-focus absolute top-1/2 right-3 z-30 -translate-y-1/2 cursor-pointer rounded-sm focus-visible:outline-2",
  link: "font-ggc text-ggc-body text-ggc-accent focus-visible:outline-ggc-focus rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2",
  submit:
    "bg-ggc-accent text-ggc-on-accent hover:bg-ggc-accent-strong focus-visible:outline-ggc-focus h-11 w-full rounded-lg px-4 text-ggc-body font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
} as const;
