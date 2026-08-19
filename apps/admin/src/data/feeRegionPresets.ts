/** Quick-add presets for withdrawal fee rows (ISO 3166-1 alpha-2 + ISO 4217). */
export const FEE_REGION_PRESETS: Array<{
  countryCode: string;
  currency: string;
  label: string;
}> = [
  { countryCode: "TH", currency: "THB", label: "Thailand (THB)" },
  { countryCode: "US", currency: "USD", label: "United States (USD)" },
  { countryCode: "SG", currency: "SGD", label: "Singapore (SGD)" },
  { countryCode: "MY", currency: "MYR", label: "Malaysia (MYR)" },
  { countryCode: "ID", currency: "IDR", label: "Indonesia (IDR)" },
  // Launch markets are USD-denominated (#1889). The withdraw resolver
  // matches `(countryCode, USD)` for VN/PH/LA — a VND/PHP quick-add would
  // author a row Availability still flags as missing.
  { countryCode: "VN", currency: "USD", label: "Vietnam (USD)" },
  { countryCode: "PH", currency: "USD", label: "Philippines (USD)" },
  { countryCode: "LA", currency: "USD", label: "Laos (USD)" },
  { countryCode: "GB", currency: "GBP", label: "United Kingdom (GBP)" },
  { countryCode: "DE", currency: "EUR", label: "Germany (EUR)" },
  { countryCode: "JP", currency: "JPY", label: "Japan (JPY)" },
  { countryCode: "AU", currency: "AUD", label: "Australia (AUD)" },
  { countryCode: "HK", currency: "HKD", label: "Hong Kong (HKD)" },
];

export const COMMON_CURRENCIES = [
  "THB",
  "USD",
  "SGD",
  "EUR",
  "GBP",
  "MYR",
  "IDR",
  "VND",
  "PHP",
  "JPY",
  "AUD",
  "HKD",
  "CNY",
  "KRW",
] as const;
