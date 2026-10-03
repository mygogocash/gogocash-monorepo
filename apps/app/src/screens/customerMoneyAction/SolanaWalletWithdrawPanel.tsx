import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Linking, Pressable, View } from "react-native";

import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { mobileWalletPlatformClient } from "@mobile/solana/mobileWallet";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { resolveWithdrawCommandUserScope } from "@mobile/withdraw/withdrawCommandStorage";
import {
  createSolanaWithdrawApi,
  type SolanaWithdrawConfig,
} from "@mobile/withdraw/solana/solanaWithdrawApi";
import {
  solanaWithdrawBoundCopy,
  solanaWithdrawCopy,
  solanaWithdrawErrorCopy,
} from "@mobile/withdraw/solana/solanaWithdrawCopy";
import {
  formatThbMinor,
  formatThbPerUsdE8,
  formatUsdcAtomic,
  isSolanaExplorerUrl,
} from "@mobile/withdraw/solana/solanaWithdrawFormat";
import {
  restartsSolanaSessionA,
  solanaConfirmSecondsLeft,
  type SolanaWithdrawState,
} from "@mobile/withdraw/solana/solanaWithdrawMachine";
import {
  useSolanaWithdraw,
  type SolanaWithdrawDeps,
  type SolanaWithdrawRefreshTarget,
} from "@mobile/withdraw/solana/useSolanaWithdraw";
import { lazySharedSolanaClient } from "@mobile/withdraw/solana/useSolanaWithdrawOption";

import { createMoneyActionScreenStyles } from "./moneyActionStyles";

const c = solanaWithdrawCopy;

export type SolanaWithdrawActions = {
  connect: (useDifferentWallet?: boolean) => void;
  confirm: () => void;
  continueInWallet: () => void;
  retry: () => void;
  reset: () => void;
};

function monotonicNow(): number {
  const perf = (globalThis as { performance?: { now?: () => number } })
    .performance;
  return typeof perf?.now === "function" ? perf.now() : Date.now();
}

/** Bug-class failures: the code only, never address, signature or amounts. */
function reportSolanaWithdrawBug(code: string | null): void {
  void import("@mobile/observability/client")
    .then(({ captureHandledException }) => {
      captureHandledException(new Error("Solana withdraw refused"), {
        surface: "solana_withdraw",
        solana_error_code: code,
      });
    })
    .catch(() => {
      // Best effort; the member already sees the generic copy.
    });
}

function Busy({ label, testID }: { label: string; testID: string }) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{ alignItems: "center", flexDirection: "row", gap: 10 }}
      testID={testID}
    >
      <ActivityIndicator color={colors.primary} />
      <Text style={styles.body}>{label}</Text>
    </View>
  );
}

function Button({
  disabled = false,
  label,
  onPress,
  primary = true,
  testID,
}: {
  disabled?: boolean;
  label: string;
  onPress: () => void;
  primary?: boolean;
  testID: string;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        primary ? styles.primaryAction : styles.secondaryAction,
        disabled ? { opacity: 0.5 } : null,
      ]}
      testID={testID}
    >
      <Text
        style={primary ? styles.primaryActionText : styles.secondaryActionText}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function Row({
  label,
  testID,
  value,
}: {
  label: string;
  testID: string;
  value: string;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  return (
    <View style={{ gap: 2 }} testID={testID}>
      <Text style={styles.minText}>{label}</Text>
      <Text selectable style={styles.rowText}>
        {value}
      </Text>
    </View>
  );
}

/** Recoveries that start a new withdrawal (a wallet prompt, a challenge). */
const NEW_WITHDRAWAL_RECOVERIES = new Set<string>([
  "connect",
  "different_wallet",
  "new_challenge",
]);

/**
 * Presentational view of every machine state (#2997). Exported so each state
 * renders in isolation in the render suite; the container below wires it.
 *
 * `acceptingNew` is false while GET config does not offer the rail (paused,
 * maintenance, disabled): the panel then only follows a withdrawal already
 * in progress (§7.1 active_withdrawal_id), and every way into a new one,
 * Connect or a Retry that would quote again, is hidden.
 */
export function SolanaWalletWithdrawView({
  acceptingNew = true,
  actions,
  config,
  nowMs,
  state,
}: {
  acceptingNew?: boolean;
  actions: SolanaWithdrawActions;
  config: SolanaWithdrawConfig;
  nowMs: number;
  state: SolanaWithdrawState;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const [copied, setCopied] = useState(false);

  const devnetBadge =
    config.cluster === "devnet" ? (
      <Text
        style={[
          styles.minText,
          {
            alignSelf: "flex-start",
            borderColor: colors.borderStrong,
            borderRadius: 999,
            borderWidth: 1,
            paddingHorizontal: 8,
            paddingVertical: 2,
          },
        ]}
        testID="solana-withdraw-devnet-badge"
      >
        {tc(c.devnetBadge)}
      </Text>
    ) : null;

  const boundsLine =
    config.min_payout_atomic && config.max_payout_atomic ? (
      <Text style={styles.minText} testID="solana-withdraw-bounds">
        {tc(c.bounds, {
          min: formatUsdcAtomic(config.min_payout_atomic),
          max: formatUsdcAtomic(config.max_payout_atomic),
        })}
      </Text>
    ) : null;

  let body: ReactNode;
  switch (state.step) {
    case "connect":
      if (!acceptingNew) {
        body = (
          <View
            accessibilityLiveRegion="polite"
            style={styles.errorBanner}
            testID="solana-withdraw-unavailable"
          >
            <Text style={styles.errorText}>
              {tc(
                solanaWithdrawErrorCopy[
                  config.unavailable_reason === "paused"
                    ? "paused"
                    : "unavailable"
                ],
              )}
            </Text>
          </View>
        );
        break;
      }
      body = (
        <>
          <Text accessibilityRole="header" style={styles.infoTitle}>
            {tc(c.connectTitle)}
          </Text>
          <Text style={styles.body}>{tc(c.connectBody)}</Text>
          {boundsLine}
          <Button
            label={tc(c.connectCta)}
            onPress={() => actions.connect(false)}
            testID="solana-withdraw-connect"
          />
          <Button
            label={tc(c.differentWallet)}
            onPress={() => actions.connect(true)}
            primary={false}
            testID="solana-withdraw-different-wallet"
          />
        </>
      );
      break;
    case "connecting":
      body = <Busy label={tc(c.connecting)} testID="solana-withdraw-busy" />;
      break;
    case "quoting":
      body = <Busy label={tc(c.quoting)} testID="solana-withdraw-busy" />;
      break;
    case "signing":
      body = <Busy label={tc(c.signing)} testID="solana-withdraw-busy" />;
      break;
    case "submitting":
      body = <Busy label={tc(c.submitting)} testID="solana-withdraw-busy" />;
      break;
    case "recovering":
      body = <Busy label={tc(c.recovering)} testID="solana-withdraw-busy" />;
      break;
    case "locating":
      body = <Busy label={tc(c.locating)} testID="solana-withdraw-busy" />;
      break;
    case "confirm": {
      const { quote } = state.challenge;
      body = (
        <>
          <Text accessibilityRole="header" style={styles.infoTitle}>
            {tc(c.confirmTitle)}
          </Text>
          <Row
            label={tc(c.walletLabel)}
            testID="solana-withdraw-wallet-label"
            value={state.connection.walletLabel ?? tc(c.unnamedWallet)}
          />
          {/* §10.3: the FULL address, exactly as the wallet returned it. */}
          <Row
            label={tc(c.addressLabel)}
            testID="solana-withdraw-address"
            value={state.connection.address}
          />
          <Row
            label={tc(c.receiveLabel)}
            testID="solana-withdraw-receive"
            value={`${formatUsdcAtomic(quote.payout_amount_atomic)} USDC`}
          />
          <Row
            label={tc(c.feeLabel)}
            testID="solana-withdraw-fee"
            value={`${formatThbMinor(quote.fee_minor)} THB`}
          />
          <Row
            label={tc(c.deductedLabel)}
            testID="solana-withdraw-deducted"
            value={`${formatThbMinor(quote.deducted_minor)} THB`}
          />
          <Row
            label={tc(c.rateLabel)}
            testID="solana-withdraw-rate"
            value={tc(c.rateValue, {
              rate: formatThbPerUsdE8(quote.fx.thb_per_usd_e8),
            })}
          />
          <Text
            accessibilityLiveRegion="polite"
            style={styles.minText}
            testID="solana-withdraw-countdown"
          >
            {tc(c.countdown, {
              seconds: solanaConfirmSecondsLeft(state, nowMs),
            })}
          </Text>
          <Button
            label={tc(c.confirmCta)}
            onPress={actions.confirm}
            testID="solana-withdraw-confirm"
          />
          <Button
            label={tc(c.cancel)}
            onPress={actions.reset}
            primary={false}
            testID="solana-withdraw-cancel"
          />
        </>
      );
      break;
    }
    case "tap_again":
      body = (
        <>
          <Text style={styles.body}>{tc(c.tapAgainBody)}</Text>
          <Button
            label={tc(c.tapAgainCta)}
            onPress={actions.continueInWallet}
            testID="solana-withdraw-continue"
          />
          <Button
            label={tc(c.cancel)}
            onPress={actions.reset}
            primary={false}
            testID="solana-withdraw-cancel"
          />
        </>
      );
      break;
    case "pending": {
      const amount = state.status?.payout_amount_atomic;
      body = (
        <View accessibilityLiveRegion="polite" style={{ gap: 8 }}>
          <Text accessibilityRole="header" style={styles.infoTitle}>
            {tc(c.pendingTitle)}
          </Text>
          {state.resumed ? (
            <Text style={styles.body} testID="solana-withdraw-resumed">
              {tc(c.pendingResumed)}
            </Text>
          ) : null}
          {amount ? (
            <Text style={styles.body}>
              {tc(c.pendingBody, { amount: formatUsdcAtomic(amount) })}
            </Text>
          ) : null}
          {state.stillProcessing ? (
            <Text style={styles.body} testID="solana-withdraw-still-processing">
              {tc(c.stillProcessing)}
            </Text>
          ) : (
            <ActivityIndicator color={colors.primary} />
          )}
        </View>
      );
      break;
    }
    case "paid": {
      const { status } = state;
      const explorerUrl = isSolanaExplorerUrl(status.explorer_url)
        ? status.explorer_url
        : null;
      body = (
        <View accessibilityLiveRegion="polite" style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={styles.infoTitle}>
            {tc(c.paidTitle)}
          </Text>
          <Text style={styles.body} testID="solana-withdraw-paid-amount">
            {tc(c.paidBody, {
              amount: formatUsdcAtomic(status.payout_amount_atomic),
            })}
          </Text>
          {explorerUrl ? (
            <Button
              label={tc(c.explorerCta)}
              onPress={() => {
                void Linking.openURL(explorerUrl);
              }}
              primary={false}
              testID="solana-withdraw-explorer"
            />
          ) : null}
          {status.signature ? (
            <Button
              label={copied ? tc(c.copied) : tc(c.copyTxCta)}
              onPress={() => {
                void copyToClipboard(status.signature ?? "").then((ok) =>
                  setCopied(ok),
                );
              }}
              primary={false}
              testID="solana-withdraw-copy-tx"
            />
          ) : null}
          <Button
            label={tc(c.done)}
            onPress={actions.reset}
            testID="solana-withdraw-done"
          />
        </View>
      );
      break;
    }
    case "released":
      body = (
        <View accessibilityLiveRegion="polite" style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={styles.infoTitle}>
            {tc(c.releasedTitle)}
          </Text>
          <Text style={styles.body}>{tc(c.releasedBody)}</Text>
          <Button
            label={tc(c.done)}
            onPress={actions.reset}
            testID="solana-withdraw-done"
          />
        </View>
      );
      break;
    case "error": {
      // below_minimum never names the USDC bound: the FeeRate THB minimum
      // refuses with the same code and reason (§6.4). The USDC range sits
      // beside it, and the THB minimum is already under the method field.
      const message =
        state.error === "above_maximum" && state.maxPayoutAtomic
          ? tc(solanaWithdrawBoundCopy.aboveMaximum, {
              max: formatUsdcAtomic(state.maxPayoutAtomic),
            })
          : tc(solanaWithdrawErrorCopy[state.error]);
      const canRetry =
        state.recovery !== "none" &&
        (acceptingNew || !NEW_WITHDRAWAL_RECOVERIES.has(state.recovery));
      const retryInSeconds =
        state.retryAtMs !== null && nowMs < state.retryAtMs
          ? Math.ceil((state.retryAtMs - nowMs) / 1000)
          : 0;
      const retryLabel =
        state.recovery === "retry_submit"
          ? c.retry
          : state.recovery === "different_wallet"
            ? c.differentWallet
            : state.error === "expired" || state.error === "quote_changed"
              ? c.newQuote
              : restartsSolanaSessionA(state.error)
                ? c.connectAgain
                : c.tryAgain;
      body = (
        <>
          <View
            accessibilityLiveRegion="assertive"
            accessibilityRole="alert"
            style={styles.errorBanner}
            testID={`solana-withdraw-error-${state.error}`}
          >
            <Text style={styles.errorText}>{message}</Text>
          </View>
          {state.error === "below_minimum" ? boundsLine : null}
          {canRetry ? (
            <Button
              disabled={retryInSeconds > 0}
              label={
                retryInSeconds > 0
                  ? tc(c.retryIn, { seconds: retryInSeconds })
                  : tc(retryLabel)
              }
              onPress={actions.retry}
              testID="solana-withdraw-retry"
            />
          ) : null}
          <Button
            label={tc(canRetry ? c.cancel : c.done)}
            onPress={actions.reset}
            primary={false}
            testID="solana-withdraw-cancel"
          />
        </>
      );
      break;
    }
  }

  return (
    <View
      style={{ gap: 12 }}
      testID={`solana-withdraw-step-${state.step}`}
    >
      {devnetBadge}
      {body}
    </View>
  );
}

/**
 * "Withdraw to my Solana wallet (USDC)" inside the withdraw screen (#2997).
 * Mounted while the method is selected and either offered, resumable (an
 * active withdrawal in GET config) or past its first step; the wallet address
 * stays in this component's memory and on the server row (#951).
 */
export function SolanaWalletWithdrawPanel({
  acceptingNew = true,
  amount,
  config,
  deps,
  onActiveChange,
  onRefresh,
}: {
  /** GET config offers new withdrawals (useSolanaWithdrawOption `offered`). */
  acceptingNew?: boolean;
  amount: string;
  config: SolanaWithdrawConfig;
  deps?: Partial<SolanaWithdrawDeps>;
  /**
   * True while the flow is past its first step, so the screen keeps the
   * panel mounted even if GET config stops offering the rail meanwhile.
   */
  onActiveChange?: (active: boolean) => void;
  /** Invalidates the screen's balance, history and config queries. */
  onRefresh?: (target: SolanaWithdrawRefreshTarget) => void;
}) {
  const session = useMobileSessionSnapshot();
  const identity = useMemo(
    () => resolveMobileSessionIdentity(session),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session?._id, session?.access_token],
  );
  const userId =
    typeof session?._id === "string" ? session._id.trim() : "";
  const userScope = useMemo(() => {
    try {
      return resolveWithdrawCommandUserScope(session);
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?._id, session?.access_token]);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const resolvedDeps = useMemo<SolanaWithdrawDeps>(
    () => ({
      api:
        deps?.api ??
        createSolanaWithdrawApi(
          lazySharedSolanaClient(),
          identity ?? undefined,
        ),
      wallet: deps?.wallet ?? mobileWalletPlatformClient,
      now: deps?.now ?? monotonicNow,
      report: deps?.report ?? reportSolanaWithdrawBug,
      ...(deps?.commandStorage ? { commandStorage: deps.commandStorage } : {}),
      refresh: (target) => (deps?.refresh ?? onRefreshRef.current)?.(target),
    }),
    [deps, identity],
  );
  const { state, nowMs, ...actions } = useSolanaWithdraw({
    amount,
    config,
    userId,
    userScope,
    deps: resolvedDeps,
  });

  const active = state.step !== "connect";
  const onActiveChangeRef = useRef(onActiveChange);
  onActiveChangeRef.current = onActiveChange;
  useEffect(() => {
    onActiveChangeRef.current?.(active);
  }, [active]);
  useEffect(() => () => onActiveChangeRef.current?.(false), []);

  return (
    <View testID="solana-withdraw-panel">
      <SolanaWalletWithdrawView
        acceptingNew={acceptingNew}
        actions={actions}
        config={config}
        nowMs={nowMs}
        state={state}
      />
    </View>
  );
}
