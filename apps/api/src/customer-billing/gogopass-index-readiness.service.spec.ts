import { ServiceUnavailableException } from '@nestjs/common';
import { GOGOPASS_REQUIRED_INDEXES } from './gogopass-index.contract';
import { MongoGoGoPassIndexReadinessAdapter } from './gogopass-index-readiness.mongo.adapter';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';

function readyConnection() {
  return {
    db: {
      collection: jest.fn((collection: string) => ({
        indexes: jest.fn().mockResolvedValue(
          GOGOPASS_REQUIRED_INDEXES.filter(
            (required) => required.collection === collection,
          ).map((required) => ({
            key: { ...required.key },
            name: required.name,
            ...(required.unique ? { unique: true } : {}),
            ...(required.partialFilterExpression
              ? {
                  partialFilterExpression: {
                    ...required.partialFilterExpression,
                  },
                }
              : {}),
          })),
        ),
      })),
    },
  };
}

describe('GoGoPassIndexReadinessService', () => {
  it('allows mutations only when every exact index is visible', async () => {
    const service = new GoGoPassIndexReadinessService(
      new MongoGoGoPassIndexReadinessAdapter(readyConnection() as never),
    );

    await expect(service.assertReady()).resolves.toBeUndefined();
  });

  it('fails closed before mutation when Mongo is unavailable or an index drifts', async () => {
    await expect(
      new GoGoPassIndexReadinessService(
        new MongoGoGoPassIndexReadinessAdapter({
          db: undefined,
        } as never),
      ).assertReady(),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    const connection = readyConnection();
    const originalCollection = connection.db.collection;
    connection.db.collection = jest.fn((collection: string) => {
      const result = originalCollection(collection);
      if (collection === 'gogopass_enrollment_permits') {
        result.indexes.mockResolvedValueOnce([]);
      }
      return result;
    });
    await expect(
      new GoGoPassIndexReadinessService(
        new MongoGoGoPassIndexReadinessAdapter(connection as never),
      ).assertReady(),
    ).rejects.toMatchObject({
      message: expect.stringContaining('controlled GoGoPass index migration'),
    });
  });
});
