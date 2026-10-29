import mongoose from 'mongoose';
import {
  FxRateSnapshot,
  FxRateSnapshotSchema,
} from './fx-rate-snapshot.schema';

describe('FxRateSnapshot schema (#3097)', () => {
  const SnapshotModel = (mongoose.models[FxRateSnapshot.name] ??
    mongoose.model(
      FxRateSnapshot.name,
      FxRateSnapshotSchema,
    )) as mongoose.Model<any>;

  it('keeps the Bank of Thailand day stored beside a table', () => {
    const doc = new SnapshotModel({
      _id: 'MYR',
      rates: { USD: 0.2 },
      fetched_at: new Date('2026-10-20T01:00:00.000Z'),
      source: 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE',
      bot_day: '2026-10-02',
    });

    expect(doc.bot_day).toBe('2026-10-02');
  });
});
