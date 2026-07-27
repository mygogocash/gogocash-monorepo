// TypeScript + Metro fallback — platform files override on web (.web.tsx) and
// native (.native.tsx). Default is web (posthog-js start/stop gate).
export { SessionReplayGate } from "./SessionReplayGate.web";
