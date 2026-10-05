import { Linking, Pressable } from "react-native";

import type { WalletTxRow } from "@mobile/api/walletTransactions";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { solanaWithdrawCopy } from "@mobile/withdraw/solana/solanaWithdrawCopy";
import { isSolanaExplorerUrl } from "@mobile/withdraw/solana/solanaWithdrawFormat";

/**
 * "View on Solana Explorer" for a paid Solana USDC withdrawal row (#2997).
 * Renders nothing for any other row, and never opens a URL outside
 * https://explorer.solana.com/.
 */
export function WalletTxExplorerLink({
  row,
}: {
  row: Pick<WalletTxRow, "explorerUrl">;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const url = row.explorerUrl;
  if (!isSolanaExplorerUrl(url)) return null;
  const label = tc(solanaWithdrawCopy.explorerCta);
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="link"
      hitSlop={8}
      onPress={() => {
        void Linking.openURL(url);
      }}
      testID="wallet-tx-explorer-link"
    >
      <Text style={{ color: colors.accent, textDecorationLine: "underline" }}>
        {label}
      </Text>
    </Pressable>
  );
}
