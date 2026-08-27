import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { cappedConversionNet } from 'src/withdraw/withdraw-conversion-cap';

export type CompareQuote = {
  merchant_id: number;
  offer_name: string;
  href: string;
  rate_percent: number;
  estimated_net_minor: number | null;
};

@Injectable()
export class CompareService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
  ) {}

  async quotes(query: string, amountMinor?: number): Promise<CompareQuote[]> {
    const term = query.trim();
    if (term.length < 2) return [];
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const offers = await this.offerModel
      .find({
        status: 'approved',
        disabled: { $ne: true },
        $or: [
          { offer_name: { $regex: escaped, $options: 'i' } },
          { offer_name_display: { $regex: escaped, $options: 'i' } },
          {
            merchant_domains: {
              $elemMatch: { $regex: escaped, $options: 'i' },
            },
          },
        ],
      })
      .select({
        offer_name: 1,
        offer_name_display: 1,
        merchant_id: 1,
        commission_store: 1,
        max_cap: 1,
        merchant_domains: 1,
      })
      .limit(20)
      .lean();
    const fee = await this.feeRateModel
      .findOne()
      .select({ system: 1, max_cap: 1 })
      .lean();
    const system = Number(fee?.system) || 0;
    const feeCap = Number(fee?.max_cap);
    const rows = offers.map((offer) => {
      const rate = Number(offer.commission_store) || 0;
      const capBaht =
        typeof offer.max_cap === 'number' && Number.isFinite(offer.max_cap)
          ? offer.max_cap
          : Number.isFinite(feeCap)
            ? feeCap
            : Number.POSITIVE_INFINITY;
      let estimated_net_minor: number | null = null;
      if (typeof amountMinor === 'number' && amountMinor > 0 && rate > 0) {
        const payoutBaht = (amountMinor / 100) * (rate / 100);
        const netBaht = cappedConversionNet(payoutBaht, system, capBaht);
        estimated_net_minor = Math.max(0, Math.round(netBaht * 100));
      }
      return {
        merchant_id: offer.merchant_id,
        offer_name: String(offer.offer_name_display || offer.offer_name),
        href: `/offer/${offer.merchant_id}`,
        rate_percent: rate,
        estimated_net_minor,
      };
    });
    return rows.sort((a, b) => {
      const an = a.estimated_net_minor ?? a.rate_percent;
      const bn = b.estimated_net_minor ?? b.rate_percent;
      return bn - an;
    });
  }
}
