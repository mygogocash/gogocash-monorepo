export const COMPARE_KIT_SHARE_UNLOCK_CLICKS = 20;

export function isCompareKitShareUnlocked(winnerClickCount: number): boolean {
  return (
    Number.isFinite(winnerClickCount) &&
    winnerClickCount >= COMPARE_KIT_SHARE_UNLOCK_CLICKS
  );
}

/** Static LINE/OS share body. Includes city. Never paid UA copy. */
export function compareKitShareTemplate(args: {
  city: string;
  kitTitle: string;
}): string {
  const city = args.city.trim();
  const title = args.kitTitle.trim();
  return `GoGoCash trip kit: ${city}. ${title}`;
}

let winnerClickCount = 0;

export function getCompareWinnerClickCount(): number {
  return winnerClickCount;
}

export function recordCompareWinnerClick(): number {
  winnerClickCount += 1;
  return winnerClickCount;
}

export function resetCompareWinnerClicks(): void {
  winnerClickCount = 0;
}
