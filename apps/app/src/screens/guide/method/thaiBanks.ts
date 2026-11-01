/**
 * Thai banks for the payout page's bank list (owner picked B, 2026-10-09;
 * Option A, built into the app, D23 on #3415). Members pick instead of typing;
 * the pick is saved as `en`, so every record the accountant reads names a bank
 * the same way. `short` (3 letters at most, to fit the 32 circle) and `colour`
 * draw a plain round mark until the banks' own logos arrive with their owners'
 * OK. SME D Bank's colour is a neutral placeholder, not its brand colour.
 */
export type ThaiBank = {
  id: string;
  short: string;
  th: string;
  en: string;
  colour: string;
  /** Other names members search by; search only, never used to recognise a saved name. */
  aliases?: readonly string[];
};

export const THAI_BANKS: readonly ThaiBank[] = [
  { id: "kbank", short: "K", th: "กสิกรไทย", en: "Kasikorn Bank", colour: "#138F2D" },
  { id: "scb", short: "SCB", th: "ไทยพาณิชย์", en: "Siam Commercial Bank", colour: "#4E2A84" },
  { id: "bbl", short: "BBL", th: "กรุงเทพ", en: "Bangkok Bank", colour: "#1E4598" },
  { id: "ktb", short: "KTB", th: "กรุงไทย", en: "Krungthai Bank", colour: "#00A4E4" },
  { id: "bay", short: "BAY", th: "กรุงศรีอยุธยา", en: "Krungsri (Bank of Ayudhya)", colour: "#FEC43B" },
  { id: "ttb", short: "ttb", th: "ทหารไทยธนชาต", en: "TMBThanachart Bank", colour: "#0050F0" },
  { id: "gsb", short: "GSB", th: "ออมสิน", en: "Government Savings Bank", colour: "#EB198D" },
  { id: "baac", short: "ธกส", th: "ธ.ก.ส.", en: "Bank for Agriculture and Agricultural Cooperatives", colour: "#4B9B2F" },
  { id: "ghb", short: "GHB", th: "อาคารสงเคราะห์", en: "Government Housing Bank", colour: "#F57F20" },
  { id: "smebank", short: "SME", th: "เอสเอ็มอีดีแบงก์ (ธพว.)", en: "SME D Bank", colour: "#3A4A5C", aliases: ["SME Bank", "SME Development Bank"] },
  { id: "uob", short: "UOB", th: "ยูโอบี", en: "UOB", colour: "#0B3979" },
  { id: "cimb", short: "CMB", th: "ซีไอเอ็มบี ไทย", en: "CIMB Thai", colour: "#7E2F36" },
  { id: "kkp", short: "KKP", th: "เกียรตินาคินภัทร", en: "Kiatnakin Phatra Bank", colour: "#635AA6" },
  { id: "lhb", short: "LHB", th: "แลนด์ แอนด์ เฮ้าส์", en: "LH Bank", colour: "#6D6E71" },
  { id: "tisco", short: "TSC", th: "ทิสโก้", en: "TISCO Bank", colour: "#12549F" },
  { id: "icbc", short: "ICB", th: "ไอซีบีซี (ไทย)", en: "ICBC (Thai)", colour: "#C4161C" },
  { id: "ibank", short: "IBT", th: "อิสลามแห่งประเทศไทย", en: "Islamic Bank of Thailand", colour: "#184D2C" },
  { id: "tcrb", short: "TCR", th: "ไทยเครดิต", en: "Thai Credit Bank", colour: "#FF6F00" },
];

function fold(value: string): string {
  return value.trim().toLowerCase();
}

/** Thai, English, short or alias name, any case; blank lists every bank. */
export function searchBanks(query: string): readonly ThaiBank[] {
  const needle = fold(query);
  if (!needle) return THAI_BANKS;
  return THAI_BANKS.filter((bank) =>
    [bank.th, bank.en, bank.short, ...(bank.aliases ?? [])].some((name) =>
      fold(name).includes(needle),
    ),
  );
}

/** The bank a saved name came from; null for a name a member typed before the list. */
export function findBankBySavedName(saved: string): ThaiBank | null {
  const needle = fold(saved);
  if (!needle) return null;
  return (
    THAI_BANKS.find(
      (bank) => fold(bank.en) === needle || fold(bank.th) === needle,
    ) ?? null
  );
}
