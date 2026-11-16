import { Types } from 'mongoose';

import { PlayIntegrityMemberDataService } from './play-integrity-member-data.service';
import { MongoPlayIntegrityAdapter } from './play-integrity.mongo.adapter';

const USER = '64b000000000000000000001';
const CREATED = new Date('2026-09-26T10:00:00.000Z');
const EXPIRES = new Date('2026-12-25T10:00:00.000Z');

function makeModel(rows: Record<string, unknown>[], deletedCount = 0) {
  const lean = jest.fn().mockResolvedValue(rows);
  return {
    lean,
    find: jest.fn(() => ({ lean })),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount }),
  };
}

function makeService(
  options: {
    challenges?: Record<string, unknown>[];
    verdicts?: Record<string, unknown>[];
    deleted?: { challenges?: number; verdicts?: number };
  } = {},
) {
  const challengeModel = makeModel(
    options.challenges ?? [],
    options.deleted?.challenges,
  );
  const verdictModel = makeModel(
    options.verdicts ?? [],
    options.deleted?.verdicts,
  );
  const service = new PlayIntegrityMemberDataService(
    new MongoPlayIntegrityAdapter(
      challengeModel as never,
      verdictModel as never,
    ),
  );
  return { service, challengeModel, verdictModel };
}

const storedVerdict = () => ({
  _id: new Types.ObjectId(),
  __v: 0,
  user_id: new Types.ObjectId(USER),
  action: 'withdraw.bank_transfer',
  idempotency_key: 'bank-key-0001',
  mode: 'enforce',
  outcome: 'fail',
  blocked: true,
  reasons: ['DEVICE_INTEGRITY_MISSING'],
  risk_signals: ['STRONG_INTEGRITY_MISSING'],
  remediation: 'GET_INTEGRITY',
  client_error_code: -12,
  decode_ms: 412,
  signals: {
    app_recognition: 'PLAY_RECOGNIZED',
    app_version_code: '91',
    cert_match: true,
    device_labels: ['MEETS_BASIC_INTEGRITY'],
    device_activity_level: 'LEVEL_1',
    sdk_version: 34,
    licensing: 'LICENSED',
    play_protect: 'NO_ISSUES',
    apps_detected: [],
    location_spoofing: [],
    is_testing_response: false,
  },
  expires_at: EXPIRES,
  createdAt: CREATED,
  updatedAt: CREATED,
  // A column added later must not ride along into an export by default.
  some_future_internal_field: 'must-not-export',
});

const storedChallenge = () => ({
  _id: new Types.ObjectId(),
  user_id: new Types.ObjectId(USER),
  nonce_hash: 'a'.repeat(64),
  action: 'withdraw.method_create',
  idempotency_key: 'method-key-0001',
  status: 'consumed',
  expires_at: EXPIRES,
  consumed_at: CREATED,
  createdAt: CREATED,
  updatedAt: CREATED,
});

describe('PlayIntegrityMemberDataService.gatherForUser (PDPA export)', () => {
  it("queries both collections by the member's ObjectId", async () => {
    const { service, challengeModel, verdictModel } = makeService();
    await service.gatherForUser(USER);
    for (const model of [challengeModel, verdictModel]) {
      expect(model.find).toHaveBeenCalledWith({
        user_id: new Types.ObjectId(USER),
      });
    }
  });

  it('exports every verdict the member produced, allowlisted field by field', async () => {
    const { service } = makeService({ verdicts: [storedVerdict()] });
    const { playIntegrityVerdicts } = await service.gatherForUser(USER);
    expect(playIntegrityVerdicts).toEqual([
      {
        action: 'withdraw.bank_transfer',
        idempotencyKey: 'bank-key-0001',
        mode: 'enforce',
        outcome: 'fail',
        blocked: true,
        reasons: ['DEVICE_INTEGRITY_MISSING'],
        riskSignals: ['STRONG_INTEGRITY_MISSING'],
        remediation: 'GET_INTEGRITY',
        clientErrorCode: -12,
        decodeMs: 412,
        signals: {
          appRecognition: 'PLAY_RECOGNIZED',
          appVersionCode: '91',
          certMatch: true,
          deviceLabels: ['MEETS_BASIC_INTEGRITY'],
          deviceActivityLevel: 'LEVEL_1',
          sdkVersion: 34,
          licensing: 'LICENSED',
          playProtect: 'NO_ISSUES',
          appsDetected: [],
          locationSpoofing: [],
          isTestingResponse: false,
        },
        createdAt: CREATED,
        expiresAt: EXPIRES,
      },
    ]);
  });

  it('exports challenges without the nonce hash (a security fence, not member data)', async () => {
    const { service } = makeService({ challenges: [storedChallenge()] });
    const { playIntegrityChallenges } = await service.gatherForUser(USER);
    expect(playIntegrityChallenges).toEqual([
      {
        action: 'withdraw.method_create',
        status: 'consumed',
        createdAt: CREATED,
        expiresAt: EXPIRES,
        consumedAt: CREATED,
      },
    ]);
    expect(JSON.stringify(playIntegrityChallenges)).not.toContain(
      'a'.repeat(64),
    );
  });

  it('omits absent optional fields instead of exporting undefined keys', async () => {
    const { service } = makeService({
      verdicts: [
        {
          user_id: new Types.ObjectId(USER),
          action: 'withdraw.manual',
          mode: 'shadow',
          outcome: 'missing',
          blocked: false,
          reasons: [],
          risk_signals: [],
          signals: {
            device_labels: [],
            apps_detected: [],
            location_spoofing: [],
          },
          expires_at: EXPIRES,
          createdAt: CREATED,
        },
      ],
    });
    const [row] = (await service.gatherForUser(USER)).playIntegrityVerdicts;
    expect(Object.keys(row).sort()).toEqual(
      [
        'action',
        'blocked',
        'createdAt',
        'expiresAt',
        'mode',
        'outcome',
        'reasons',
        'riskSignals',
        'signals',
      ].sort(),
    );
    expect(row.signals).toEqual({
      deviceLabels: [],
      appsDetected: [],
      locationSpoofing: [],
    });
  });

  it('given an id that is not an ObjectId > then empty sections without querying', async () => {
    const { service, challengeModel, verdictModel } = makeService();
    await expect(service.gatherForUser('not-an-object-id')).resolves.toEqual({
      playIntegrityChallenges: [],
      playIntegrityVerdicts: [],
    });
    expect(challengeModel.find).not.toHaveBeenCalled();
    expect(verdictModel.find).not.toHaveBeenCalled();
  });
});

describe('PlayIntegrityMemberDataService.purgeForUser (account erasure)', () => {
  it("deletes the member's challenges and verdicts by user_id", async () => {
    const { service, challengeModel, verdictModel } = makeService({
      deleted: { challenges: 1, verdicts: 3 },
    });
    const userId = new Types.ObjectId(USER);
    await expect(service.purgeForUser(userId)).resolves.toEqual({
      challenges: 1,
      verdicts: 3,
    });
    expect(challengeModel.deleteMany).toHaveBeenCalledWith({ user_id: userId });
    expect(verdictModel.deleteMany).toHaveBeenCalledWith({ user_id: userId });
  });

  it('given a store failure > then it propagates so erasure retries next run', async () => {
    const { service, verdictModel } = makeService();
    verdictModel.deleteMany.mockRejectedValueOnce(new Error('mongo down'));
    await expect(
      service.purgeForUser(new Types.ObjectId(USER)),
    ).rejects.toThrow('mongo down');
  });
});
