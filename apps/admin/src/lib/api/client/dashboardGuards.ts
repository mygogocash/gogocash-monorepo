export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function hasFiniteNumbers(
  value: unknown,
  keys: readonly string[],
): boolean {
  return isRecord(value) && keys.every((key) => isFiniteNumber(value[key]));
}

export function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

export function isPeriod(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.from === "string" &&
    typeof value.to === "string"
  );
}

function isWithdrawBucket(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasFiniteNumbers(value, ["count", "total"]) &&
    (value.oldestAt === undefined ||
      value.oldestAt === null ||
      typeof value.oldestAt === "string")
  );
}

export function isWithdrawByStatus(value: unknown): boolean {
  return (
    isRecord(value) &&
    isWithdrawBucket(value.pending) &&
    isWithdrawBucket(value.approved) &&
    isWithdrawBucket(value.rejected)
  );
}

function isAvailabilityEntry(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.available === "boolean" &&
    typeof value.reason === "string"
  );
}

export function isDashboardAvailability(value: unknown): boolean {
  return (
    isRecord(value) &&
    isAvailabilityEntry(value.clicks) &&
    isAvailabilityEntry(value.commissionHealth) &&
    isAvailabilityEntry(value.quests)
  );
}

function isKpiSnapshot(value: unknown): boolean {
  return hasFiniteNumbers(value, [
    "gogocashUsers",
    "mycashbackUsers",
    "conversionCount",
    "conversionTotalPayout",
    "conversionTotalSaleAmount",
  ]);
}

export function isKpiBlock(value: unknown): boolean {
  return (
    isRecord(value) &&
    isKpiSnapshot(value.current) &&
    (value.prior === null || isKpiSnapshot(value.prior)) &&
    isFiniteNumber(value.newUsersInPeriod)
  );
}

function isStatisticsBundle(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !Array.isArray(value.categories) ||
    !value.categories.every((category) => typeof category === "string") ||
    !Array.isArray(value.series) ||
    typeof value.description !== "string"
  ) {
    return false;
  }
  const expectedSeries = [
    "Clicks",
    "Conversions",
    "Sale Amount",
    "Estimated Earnings",
  ];
  const categoryCount = value.categories.length;
  return (
    value.series.length === expectedSeries.length &&
    value.series.every(
      (series, index) =>
        isRecord(series) &&
        series.name === expectedSeries[index] &&
        Array.isArray(series.data) &&
        series.data.length === categoryCount &&
        series.data.every(isFiniteNumber),
    )
  );
}

export function isStatisticsByTab(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["day", "week", "month", "quarter", "year"].every((tab) =>
      isStatisticsBundle(value[tab]),
    )
  );
}

export function isNumberRecord(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every(isFiniteNumber);
}

export function isDashboardAlert(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    ["low", "medium", "high"].includes(String(value.severity)) &&
    typeof value.title === "string" &&
    typeof value.body === "string" &&
    typeof value.href === "string" &&
    (value.category === undefined ||
      ["commercial", "withdrawals", "catalog", "data-quality"].includes(
        String(value.category),
      )) &&
    (value.metric === undefined || typeof value.metric === "string") &&
    (value.evidence === undefined || typeof value.evidence === "string") &&
    (value.deltaPct === undefined || isFiniteNumber(value.deltaPct))
  );
}

export function isDashboardTopOffer(value: unknown): boolean {
  return (
    isRecord(value) &&
    isFiniteNumber(value.offerId) &&
    typeof value.offerName === "string" &&
    isFiniteNumber(value.merchantId) &&
    typeof value.networkId === "string" &&
    typeof value.providerAccount === "string" &&
    hasFiniteNumbers(value, ["conversions", "gmv", "payout"]) &&
    value.currency === "THB"
  );
}

export function isDashboardNetwork(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.networkId === "string" &&
    typeof value.networkName === "string" &&
    hasFiniteNumbers(value, ["offersCount", "conversions", "gmv", "payout"]) &&
    value.currency === "THB"
  );
}

export function isOptionalDashboardBlock(
  value: unknown,
  validator: (candidate: unknown) => boolean,
): boolean {
  return value === undefined || validator(value);
}

function isStringCountRows(
  value: unknown,
  label: string,
  count: string,
): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (row) =>
        isRecord(row) &&
        typeof row[label] === "string" &&
        isFiniteNumber(row[count]),
    )
  );
}

export function isDashboardGrowth(value: unknown): boolean {
  return (
    isRecord(value) &&
    isFiniteNumber(value.newGoGoCashUsers) &&
    isNullableFiniteNumber(value.newMyCashbackReach) &&
    isStringCountRows(value.registrations, "date", "users") &&
    isStringCountRows(value.providerMix, "provider", "users") &&
    isStringCountRows(value.countryMix, "country", "users")
  );
}

export function isDashboardConversionHealth(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNullableFiniteNumber(value.approvedRatePct) &&
    isNullableFiniteNumber(value.pendingRatePct) &&
    isNullableFiniteNumber(value.rejectedRatePct) &&
    (value.latestConversionAt === null ||
      typeof value.latestConversionAt === "string") &&
    isFiniteNumber(value.attributedConversions) &&
    isNullableFiniteNumber(value.attributionCoveragePct)
  );
}

export function isDashboardCurrencyBreakdown(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (row) =>
        isRecord(row) &&
        typeof row.currency === "string" &&
        hasFiniteNumbers(row, ["conversions", "gmv", "payout"]),
    )
  );
}

export function isDashboardIntent(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasFiniteNumbers(value, ["clicks", "uniqueClickers"]) &&
    (value.latestClickAt === null || typeof value.latestClickAt === "string") &&
    Array.isArray(value.topClickedOffers) &&
    value.topClickedOffers.every(
      (row) =>
        isRecord(row) &&
        hasFiniteNumbers(row, ["offerId", "merchantId", "clicks"]) &&
        typeof row.networkId === "string" &&
        typeof row.offerName === "string",
    ) &&
    Array.isArray(value.topFavoritedOffers) &&
    value.topFavoritedOffers.every(
      (row) =>
        isRecord(row) &&
        typeof row.offerId === "string" &&
        typeof row.offerName === "string" &&
        isFiniteNumber(row.favorites),
    )
  );
}

export function isDashboardRewards(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasFiniteNumbers(value, ["events", "pointsIssued", "uniqueEarners"]) &&
    (value.revokedEvents === undefined ||
      isFiniteNumber(value.revokedEvents)) &&
    (value.pointsRevoked === undefined ||
      isFiniteNumber(value.pointsRevoked)) &&
    Array.isArray(value.byCategory) &&
    value.byCategory.every(
      (row) =>
        isRecord(row) &&
        typeof row.category === "string" &&
        hasFiniteNumbers(row, ["events", "pointsIssued"]),
    )
  );
}

export function isDashboardCatalogHealth(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasFiniteNumbers(value, [
      "totalOffers",
      "liveOffers",
      "disabledOffers",
      "missingLogo",
      "missingBanner",
      "missingTrackingLink",
      "missingCommission",
    ]) &&
    // #1835 — checked as optional, NOT added to the list above. An admin deploy
    // that lands before the API would otherwise fail this validator outright
    // and blank the entire catalog block rather than omit two new numbers.
    (value.mintableOffers === undefined ||
      isFiniteNumber(value.mintableOffers)) &&
    (value.missingMerchantDomains === undefined ||
      isFiniteNumber(value.missingMerchantDomains)) &&
    Array.isArray(value.sources) &&
    value.sources.every(
      (row) =>
        isRecord(row) &&
        typeof row.source === "string" &&
        hasFiniteNumbers(row, ["total", "live"]),
    ) &&
    Array.isArray(value.categories) &&
    value.categories.every(
      (row) =>
        isRecord(row) &&
        typeof row.category === "string" &&
        hasFiniteNumbers(row, ["total", "live"]),
    )
  );
}

export function isDashboardWithdrawQueue(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasFiniteNumbers(value.pendingAgeBuckets, [
      "under24h",
      "from24To48h",
      "over48h",
    ]) &&
    (value.oldestPendingAt === null ||
      typeof value.oldestPendingAt === "string") &&
    hasFiniteNumbers(value, [
      "pendingGross",
      "pendingNet",
      "approvedGross",
      "approvedNet",
      "feesCollected",
    ])
  );
}

export function isDashboardDataQuality(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["high", "limited"].includes(String(value.level)) &&
    Array.isArray(value.notices) &&
    value.notices.every((notice) => typeof notice === "string") &&
    (value.latestConversionAt === null ||
      typeof value.latestConversionAt === "string") &&
    (value.latestClickAt === null || typeof value.latestClickAt === "string") &&
    hasFiniteNumbers(value, [
      "attributedConversions",
      "unknownConversionStatuses",
      "unknownWithdrawalStatuses",
    ]) &&
    isNullableFiniteNumber(value.attributionCoveragePct)
  );
}

function isQuestFunnel(value: unknown): boolean {
  return hasFiniteNumbers(value, [
    "viewed",
    "joined",
    "tasksStarted",
    "fullyCompleted",
  ]);
}

function isQuestLifecycle(value: unknown): boolean {
  return ["live", "scheduled", "ended"].includes(String(value));
}

function isQuestRow(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["id", "status", "rewardStatus", "startDate", "endDate"].every(
      (key) => typeof value[key] === "string",
    ) &&
    hasFiniteNumbers(value, [
      "taskCount",
      "participantCount",
      "activeParticipants",
      "pointsIssued",
      "taskOfferCount",
      "taskMerchantCount",
      "conditionalTaskCount",
      "attributedConversions",
      "attributedGmv",
      "attributedPayout",
    ]) &&
    isQuestLifecycle(value.lifecycle) &&
    typeof value.overlapsSelectedRange === "boolean" &&
    isQuestFunnel(value.funnel) &&
    typeof value.channelFacebook === "boolean" &&
    typeof value.channelLine === "boolean" &&
    typeof value.channelBanner === "boolean" &&
    isNullableFiniteNumber(value.daysUntilEnd)
  );
}

function isQuestTimelineRow(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["id", "shortId", "startDate", "endDate"].every(
      (key) => typeof value[key] === "string",
    ) &&
    isQuestLifecycle(value.lifecycle) &&
    isFiniteNumber(value.progressThroughSchedulePct)
  );
}

function isQuestLeaderboard(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.questId === "string" &&
    typeof value.questShortId === "string" &&
    Array.isArray(value.rows) &&
    value.rows.every(
      (row) =>
        isRecord(row) &&
        isFiniteNumber(row.rank) &&
        typeof row.label === "string" &&
        isFiniteNumber(row.points),
    )
  );
}

export function isQuestMetrics(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasFiniteNumbers(value, [
      "totalQuests",
      "liveNow",
      "scheduled",
      "ended",
      "overlappingSelectedRange",
      "totalParticipantsInOverlapping",
    ]) ||
    !Array.isArray(value.rows) ||
    !value.rows.every(isQuestRow) ||
    !Array.isArray(value.timeline) ||
    !value.timeline.every(isQuestTimelineRow) ||
    !hasFiniteNumbers(value.engagement, [
      "enrolledInOverlapping",
      "activeInOverlapping",
      "fullCompletesInOverlapping",
      "pointsIssuedInOverlapping",
    ]) ||
    !isRecord(value.attribution) ||
    !hasFiniteNumbers(value.attribution, [
      "attributedConversionsInPeriod",
      "attributedGmvInPeriod",
      "attributedPayoutInPeriod",
    ]) ||
    !isNullableFiniteNumber(value.attribution.shareOfPeriodConversionsPct) ||
    !isQuestFunnel(value.funnelTotals) ||
    !hasFiniteNumbers(value.taskMix, [
      "offerTasks",
      "merchantTasks",
      "conditionalTasks",
    ]) ||
    !hasFiniteNumbers(value.channels, [
      "questsWithFacebook",
      "questsWithLine",
      "questsWithBanner",
    ])
  ) {
    return false;
  }
  return (
    value.leaderboardPreview === null ||
    isQuestLeaderboard(value.leaderboardPreview)
  );
}
