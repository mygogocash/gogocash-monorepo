// Native build: the web launch handoffs (alias-host redirect, LINE / Telegram /
// MiniPay Mini App auto-logins, LINE keep-alive and viewport lock, image
// download deterrent) are all no-ops on iOS and Android. Resolving this file
// keeps their modules out of the root layout's native startup path.
export function startWebLaunchHandoffs(): void {}
