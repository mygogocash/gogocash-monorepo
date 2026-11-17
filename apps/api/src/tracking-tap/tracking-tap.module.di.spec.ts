import { Injectable, Module } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Offer } from 'src/offer/schemas/offer.schema';

import { TrackingTap } from './schemas/tracking-tap.schema';
import { MongoTrackingTapDropCountAdapter } from './tracking-tap-drop-count.mongo.adapter';
import { TrackingTapDropCountPort } from './tracking-tap-drop-count.port';
import { TrackingTapMemberDataService } from './tracking-tap-member-data.service';
import { MongoTrackingTapAdapter } from './tracking-tap.mongo.adapter';
import { TrackingTapPort } from './tracking-tap.port';
import { TrackingTapModule } from './tracking-tap.module';
import { TrackingTapService } from './tracking-tap.service';

/** What UserModule, PdpaModule and the tap front doors do: import the module and inject its two exports. */
@Injectable()
class Consumer {
  constructor(
    readonly taps: TrackingTapService,
    readonly memberData: TrackingTapMemberDataService,
  ) {}
}

@Module({ imports: [TrackingTapModule], providers: [Consumer] })
class ConsumerModule {}

describe('TrackingTapModule DI compilation (#6398)', () => {
  it('resolves both ports to their MongoDB adapters, and both exports for an importing module, without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConsumerModule],
    })
      .overrideProvider(getModelToken(TrackingTap.name))
      .useValue({})
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      .compile();
    try {
      const tapModule = moduleRef.select(TrackingTapModule);
      expect(tapModule.get(TrackingTapPort)).toBeInstanceOf(
        MongoTrackingTapAdapter,
      );
      expect(tapModule.get(TrackingTapDropCountPort)).toBeInstanceOf(
        MongoTrackingTapDropCountAdapter,
      );
      const consumer = moduleRef.get(Consumer);
      expect(consumer.taps).toBeInstanceOf(TrackingTapService);
      expect(consumer.memberData).toBeInstanceOf(TrackingTapMemberDataService);
    } finally {
      await moduleRef.close();
    }
  });
});
