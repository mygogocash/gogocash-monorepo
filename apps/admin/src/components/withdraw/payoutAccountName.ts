import { parseBilingualAccountName } from "@gogocash/contracts";

export type PayoutAccountNameRow = {
  copyTitle: string;
  label: string;
  value: string;
};

/**
 * Rows an operator copies into a mobile-banking form.
 *
 * A joined `Thai | English` account_name cannot be pasted as a beneficiary
 * name. Split it. Legacy single-name rows stay one "Account Name" line.
 */
export function payoutAccountNameRows(
  accountName: string | null | undefined,
): PayoutAccountNameRow[] {
  const raw = accountName?.trim() ?? "";
  if (!raw) {
    return [
      { copyTitle: "Copy account name", label: "Account Name", value: "N/A" },
    ];
  }

  const { englishName, thaiName } = parseBilingualAccountName(raw);
  const thai = thaiName.trim();
  const english = englishName.trim();

  if (!english) {
    return [
      {
        copyTitle: "Copy account name",
        label: "Account Name",
        value: thai || "N/A",
      },
    ];
  }

  return [
    {
      copyTitle: "Copy Thai name",
      label: "Thai Name",
      value: thai || "N/A",
    },
    {
      copyTitle: "Copy English name",
      label: "English Name",
      value: english,
    },
  ];
}
