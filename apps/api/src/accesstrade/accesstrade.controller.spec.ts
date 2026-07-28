import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test, TestingModule } from '@nestjs/testing';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { AccesstradePostbackTokenGuard } from './accesstrade-postback-token.guard';
import {
  ACCESSTRADE_POSTBACK_RATE_LIMIT,
  AccesstradeController,
} from './accesstrade.controller';

describe('AccesstradeController', () => {
  let controller: AccesstradeController;
  let ingestService: jest.Mocked<Partial<ConversionIngestService>>;

  const guardsOf = (method: 'handleGetPostback' | 'handlePostPostback') =>
    Reflect.getMetadata(
      GUARDS_METADATA,
      AccesstradeController.prototype[method],
    );

  beforeEach(async () => {
    ingestService = {
      upsertConversion: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AccesstradeController],
      providers: [
        {
          provide: ConversionIngestService,
          useValue: ingestService,
        },
      ],
    }).compile();

    controller = module.get<AccesstradeController>(AccesstradeController);
  });

  it('GET postback > authenticates via token before rate limit, in that order', () => {
    expect(guardsOf('handleGetPostback')).toEqual([
      AccesstradePostbackTokenGuard,
      RateLimitGuard,
    ]);
    expect(
      Reflect.getMetadata(
        RATE_LIMIT_KEY,
        AccesstradeController.prototype.handleGetPostback,
      ),
    ).toEqual(ACCESSTRADE_POSTBACK_RATE_LIMIT);
  });

  it('POST postback > authenticates via token before rate limit, in that order', () => {
    expect(guardsOf('handlePostPostback')).toEqual([
      AccesstradePostbackTokenGuard,
      RateLimitGuard,
    ]);
    expect(
      Reflect.getMetadata(
        RATE_LIMIT_KEY,
        AccesstradeController.prototype.handlePostPostback,
      ),
    ).toEqual(ACCESSTRADE_POSTBACK_RATE_LIMIT);
  });

  it('handles GET postback successfully', async () => {
    const res = await controller.handleGetPostback({
      conversionId: 'AT-100',
      campaignId: '10',
      status: 'success',
      totalAmount: '500',
      reward: '25',
      uid: '66a1b2c3d4e5f67890123456',
    });
    expect(res).toBe('OK');
    expect(ingestService.upsertConversion).toHaveBeenCalledWith(
      expect.objectContaining({
        provider_conversion_id: 'AT-100',
        source: 'accesstrade',
        conversion_status: 'approved',
        aff_sub1: 'user_id:66a1b2c3d4e5f67890123456',
      }),
      { adapter: 'postback', authoritative: false },
    );
  });

  it('handles POST postback successfully', async () => {
    const res = await controller.handlePostPostback(
      {
        conversionId: 'AT-200',
        campaignId: 20,
        status: 'cancel',
        totalAmount: 1000,
        reward: 50,
        subIds: [{ label: 'uid', value: '66a1b2c3d4e5f67890123456' }],
      },
      {},
    );
    expect(res).toBe('OK');
    expect(ingestService.upsertConversion).toHaveBeenCalledWith(
      expect.objectContaining({
        provider_conversion_id: 'AT-200',
        source: 'accesstrade',
        conversion_status: 'rejected',
      }),
      { adapter: 'postback', authoritative: false },
    );
  });

  it('returns SKIPPED when payload is missing conversionId', async () => {
    const res = await controller.handleGetPostback({});
    expect(res).toBe('SKIPPED');
    expect(ingestService.upsertConversion).not.toHaveBeenCalled();
  });
});
