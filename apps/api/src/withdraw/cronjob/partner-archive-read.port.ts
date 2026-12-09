import type { PartnerRereadArchiveRow } from './partner-reread-archive';

export type PartnerArchiveMonthRead = {
  rows: PartnerRereadArchiveRow[];
  found: { conversions: number; taps: number; claims: number };
  tooMany: string[];
};

/**
 * Reads one calendar month of partner re-read archive records (conversions,
 * tracking taps, and mission-order claims) for `PartnerArchiveUploadService`.
 */
export abstract class PartnerArchiveReadPort {
  abstract readMonth(
    month: string,
    limit?: number,
  ): Promise<PartnerArchiveMonthRead>;
}
