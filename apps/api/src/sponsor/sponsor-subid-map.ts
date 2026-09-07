/**
 * Per-network affiliate subID overlay for sponsored `/go` redirects (#2464).
 *
 * Default maps are **Tee-fill TBD** until Spark launch — cells mirror the
 * plan defaults (Involve aff_sub2, Optimise click_id param, Accesstrade
 * subIds label, Impact subId2). Snapshot the resolved map onto
 * `SponsorLink.subid_map_json` at link issue time so month-close can explain
 * joins even if defaults later change.
 *
 * Fail closed: never overwrite a mint identity slot that already holds a
 * `user_id:` token (aff_sub / uid / subId1 family).
 *
 * Callers: `sponsor.service.ts` (createLink snapshot), `sponsor-go.service.ts`
 * (302 overlay). Spec: `sponsor-subid-map.spec.ts`.
 */

export const SPONSOR_AFFILIATE_NETWORKS = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
] as const;

export type SponsorAffiliateNetwork =
  (typeof SPONSOR_AFFILIATE_NETWORKS)[number];

/**
 * Contracted overlay snapshot. Persisted on SponsorLink; overlayClickId
 * reads `click_id_param` and refuses if that slot already looks like
 * `user_id:…`.
 */
export type SponsorSubidMap = {
  network: SponsorAffiliateNetwork;
  /** Query param that receives click_id. */
  click_id_param: string;
  /**
   * Params that belong to the mint identity path — documented for Tee;
   * overlay never writes these.
   */
  protected_params: readonly string[];
  /** Human note for ops / Tee fill (TBD truncation limits). */
  notes: string;
};

/**
 * Default maps (Tee-fill TBD). Involve: click_id → aff_sub2, never touch
 * aff_sub/aff_sub1. Optimise: append click_id, never overwrite uid.
 * Accesstrade: subIds label carries click_id. Impact: subId2=click_id.
 */
export const DEFAULT_SPONSOR_SUBID_MAPS: Readonly<
  Record<SponsorAffiliateNetwork, SponsorSubidMap>
> = {
  involve: {
    network: 'involve',
    click_id_param: 'aff_sub2',
    protected_params: ['aff_sub', 'aff_sub1'],
    notes:
      'Tee-fill TBD: click_id → aff_sub2; never overwrite aff_sub / aff_sub1 (user_id:<id>).',
  },
  optimise: {
    network: 'optimise',
    click_id_param: 'click_id',
    protected_params: ['uid'],
    notes:
      'Tee-fill TBD: append click_id query param; never overwrite uid from mint.',
  },
  accesstrade: {
    network: 'accesstrade',
    click_id_param: 'subIds',
    protected_params: [],
    notes:
      'Tee-fill TBD: Accesstrade subIds label carries click_id (exact encoding TBD with Tee).',
  },
  impact: {
    network: 'impact',
    click_id_param: 'subId2',
    protected_params: ['subId1'],
    notes:
      'Tee-fill TBD: subId2=click_id; mint keeps subId1=userId. Impact mint may fail closed until Active contract.',
  },
};

export class SubidOverlayError extends Error {
  readonly code = 'SUBID_SLOT_PROTECTED';

  constructor(
    message = 'Refuse to overlay click_id onto a slot that already holds user_id identity',
  ) {
    super(message);
    this.name = 'SubidOverlayError';
  }
}

function isSponsorAffiliateNetwork(
  value: string,
): value is SponsorAffiliateNetwork {
  return (SPONSOR_AFFILIATE_NETWORKS as readonly string[]).includes(value);
}

/** Resolve default map for a network label; unknown → null (caller fails closed). */
export function resolveSubidMap(
  network: string | undefined | null,
): SponsorSubidMap | null {
  const key = String(network ?? '')
    .trim()
    .toLowerCase();
  if (!isSponsorAffiliateNetwork(key)) return null;
  return DEFAULT_SPONSOR_SUBID_MAPS[key];
}

/** True when a query value looks like the mint identity token `user_id:…`. */
export function looksLikeUserIdToken(
  value: string | null | undefined,
): boolean {
  if (typeof value !== 'string') return false;
  return /^user_id:/i.test(value.trim());
}

/**
 * Write click_id into the map's target query param.
 * Fail closed if that slot already looks like `user_id:` (would clobber
 * identity or double-encode a user token into the click slot).
 */
export function overlayClickId(
  url: string,
  map: SponsorSubidMap,
  clickId: string,
): string {
  const trimmedClick = clickId.trim();
  if (!trimmedClick) {
    throw new SubidOverlayError('click_id must be non-empty');
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SubidOverlayError('overlay target URL is not absolute');
  }

  const param = map.click_id_param.trim();
  if (!param) {
    throw new SubidOverlayError('click_id_param must be non-empty');
  }

  const protectedSet = new Set(
    map.protected_params.map((p) => p.trim().toLowerCase()).filter(Boolean),
  );
  if (protectedSet.has(param.toLowerCase())) {
    throw new SubidOverlayError(
      `Refuse to overlay click_id onto protected mint slot "${param}"`,
    );
  }

  const existing = parsed.searchParams.get(param);
  if (looksLikeUserIdToken(existing)) {
    throw new SubidOverlayError(
      `Target slot "${param}" already holds a user_id token`,
    );
  }

  parsed.searchParams.set(param, trimmedClick);
  return parsed.toString();
}
