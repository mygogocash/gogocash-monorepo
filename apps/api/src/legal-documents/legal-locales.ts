import { SUPPORTED_MARKETS, type Market } from 'src/utils/market';
import type { LegalDocumentType } from './legal-document.contract';

/**
 * Locale table for market-variant legal documents (#1907).
 *
 * Every legal document is bilingual: the English rendition plus the launch
 * market's local-language rendition. Before #1907 the second half was
 * hard-coded to Thai in two independent places — the script pairing check and
 * the version/heading parity check — so the market-variant slugs that
 * `getCurrentForMarket` already serves could never be authored in the first
 * place. Parameterising both on this table is what makes them authorable;
 * a base (Thai) document still validates through exactly the same strings.
 *
 * `script` is the context-free proof that the local rendition is present. It
 * is null for Filipino, which shares the Latin script with English and so
 * cannot be told apart by codepoint; for that market the pairing rests on
 * `versionLabel` and `headings`, which the parity check enforces at create,
 * update and publish.
 *
 * `versionLabel` and `headings` are the canonical localized anchors. Counsel
 * confirms the exact copy when a market's document is commissioned, and this
 * table is the one place it is recorded.
 */
export type LegalLocale = {
  /** English name of the local language, used in the validator's message. */
  language: string;
  script: RegExp | null;
  /** Localized counterpart of `**Version:**`, without the colon or markers. */
  versionLabel: string;
  headings: Record<Exclude<LegalDocumentType, 'general'>, string>;
};

const THAI: LegalLocale = {
  language: 'Thai',
  script: /[\u0E00-\u0E7F]/u,
  versionLabel: 'เวอร์ชัน',
  headings: {
    terms_of_service: '# เงื่อนไขการใช้งาน',
    privacy_notice: '# ประกาศความเป็นส่วนตัว',
  },
};

const LEGAL_LOCALES: Record<Market, LegalLocale> = {
  TH: THAI,
  VN: {
    language: 'Vietnamese',
    // Latin Extended Additional plus the Vietnamese-only letters of Latin
    // Extended-A/B. Latin-1 accents are deliberately excluded so an English
    // document carrying "café" cannot pass as its own second rendition.
    script: /[\u1EA0-\u1EF9\u0102\u0103\u0110\u0111\u01A0\u01A1\u01AF\u01B0]/u,
    versionLabel: 'Phiên bản',
    headings: {
      terms_of_service: '# Điều khoản dịch vụ',
      privacy_notice: '# Thông báo quyền riêng tư',
    },
  },
  PH: {
    language: 'Filipino',
    script: null,
    versionLabel: 'Bersyon',
    headings: {
      terms_of_service: '# Mga Tuntunin ng Serbisyo',
      privacy_notice: '# Paunawa sa Pagkapribado',
    },
  },
  LA: {
    language: 'Lao',
    script: /[\u0E80-\u0EFF]/u,
    versionLabel: 'ເວີຊັນ',
    headings: {
      terms_of_service: '# ເງື່ອນໄຂການໃຫ້ບໍລິການ',
      privacy_notice: '# ແຈ້ງການຄວາມເປັນສ່ວນຕົວ',
    },
  },
};

/** The base document is the Thai one; a market with no variant falls back to it. */
export const BASE_LEGAL_LOCALE = THAI;

/**
 * Matches the `-<market>` suffix of a variant slug. Only launched markets are
 * listed, so `about-us` stays a base document rather than becoming a US
 * variant that quietly claims its own singleton slot.
 */
export const LEGAL_MARKET_VARIANT_SLUG_PATTERN = new RegExp(
  `-(${SUPPORTED_MARKETS.map((market) => market.toLowerCase()).join('|')})$`,
);

/** Launch market a `<slug>-<market>` variant serves; undefined for the base. */
export function legalMarketForSlug(slug: string): Market | undefined {
  const match = LEGAL_MARKET_VARIANT_SLUG_PATTERN.exec(slug);
  return match ? (match[1].toUpperCase() as Market) : undefined;
}

/**
 * Locale a document's second rendition must be written in. An absent slug and
 * an unlaunched suffix both resolve to the base locale, so the context-free
 * `assertLegalMarkdown(markdown)` call keeps its pre-#1907 Thai behaviour.
 */
export function legalLocaleForSlug(slug?: string): LegalLocale {
  const market = slug ? legalMarketForSlug(slug) : undefined;
  return market ? LEGAL_LOCALES[market] : BASE_LEGAL_LOCALE;
}
