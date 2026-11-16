import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';

import { hashSecret } from './partner-crypto';
import { PartnerCredentialService } from './partner-credential.service';
import { MongoPartnerCredentialAdapter } from './partner-credential.mongo.adapter';
import { PartnerCredentialPort } from './partner-credential.port';

/**
 * In-memory stand-in for the PartnerCredential collection. Persists rows
 * across `create`/`findOne`/`updateOne`/`countDocuments`/`select`, which is
 * exactly the surface the service uses. Simpler than mongodb-memory-server
 * for tests that only need the service's own logic (rotation cap, timing-
 * safe verify, revoke idempotency) — the storage rules are already covered
 * by the schema spec.
 */
class InMemoryModel {
  public readonly rows: Array<Record<string, unknown>> = [];

  create = jest.fn(async (arg: Record<string, unknown>) => {
    const row = { ...arg, created_at: new Date() };
    this.rows.push(row);
    return {
      ...row,
      toObject: () => ({ ...row }),
      save: async () => row,
    };
  });

  countDocuments = jest.fn(async (filter: Record<string, unknown>) => {
    return this.matching(filter).length;
  });

  find = jest.fn((filter: Record<string, unknown>) => {
    // Chain shape used by listForPartner: find(filter).sort(...).lean()
    const docs = this.matching(filter);
    return {
      sort: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(docs),
      }),
    };
  });

  findOne = jest.fn((filter: Record<string, unknown>) => {
    const match = this.matching(filter)[0];
    // Mongoose's chain: findOne(...).select(...).exec()
    // Some callers `await findOne(...)` directly; the returned object must
    // support both.
    const doc = match
      ? {
          ...match,
          toObject: () => ({ ...match }),
          save: async () => {
            Object.assign(match, doc);
            return doc;
          },
        }
      : null;
    return {
      select: jest.fn().mockReturnValue({ exec: async () => doc }),
      then: (resolve: (v: unknown) => unknown) => resolve(doc),
    };
  });

  updateOne = jest.fn(async () => ({ modifiedCount: 1 }));

  private matching(filter: Record<string, unknown>) {
    return this.rows.filter((r) =>
      Object.entries(filter).every(([k, v]) => r[k] === v),
    );
  }
}

async function makeService(
  model: InMemoryModel,
): Promise<PartnerCredentialService> {
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      PartnerCredentialService,
      {
        provide: PartnerCredentialPort,
        useValue: new MongoPartnerCredentialAdapter(model as never),
      },
    ],
  }).compile();
  return moduleRef.get(PartnerCredentialService);
}

describe('PartnerCredentialService', () => {
  let model: InMemoryModel;
  let service: PartnerCredentialService;

  beforeEach(async () => {
    model = new InMemoryModel();
    service = await makeService(model);
  });

  describe('issue', () => {
    it('returns plaintext exactly once and stores only a hash', async () => {
      // The single most important assertion in this suite: the plaintext
      // secret leaves the API on the response of the ISSUE call, and
      // never again. Anything that puts it back on the wire (a "get" that
      // returns it, a fresh field surfaced from the schema) MUST make
      // this fail.
      const issued = await service.issue('minipay', 'sandbox');
      expect(issued.plaintext_secret).toMatch(/^sk_/);
      const stored = model.rows[0] as {
        secret_hash: string;
        secret_salt: string;
      };
      expect(stored.secret_hash).toBeDefined();
      expect(stored.secret_salt).toBeDefined();
      expect(stored.secret_hash).not.toEqual(issued.plaintext_secret);

      // Metadata list must never leak either hash or salt.
      const list = await service.listForPartner('minipay');
      expect(list).toHaveLength(1);
      for (const meta of list) {
        const opaque = meta as unknown as Record<string, unknown>;
        expect(opaque.secret_hash).toBeUndefined();
        expect(opaque.secret_salt).toBeUndefined();
        expect(opaque.plaintext_secret).toBeUndefined();
      }
    });

    it('allows two active credentials per (partner, env) and rejects the third', async () => {
      // Rotation is the reason we permit 2 active credentials, not 1: a
      // partner needs a window where the new key is verifying before the
      // old key is revoked, or every rotation is a hard cutover with
      // partner-side downtime.
      await service.issue('minipay', 'sandbox');
      await service.issue('minipay', 'sandbox');
      await expect(service.issue('minipay', 'sandbox')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('counts active credentials per env independently', async () => {
      // Two sandbox + two live must be allowed — different envs, different
      // rotation cycles. If the count query is missing the env filter,
      // this test flags it.
      await service.issue('minipay', 'sandbox');
      await service.issue('minipay', 'sandbox');
      await expect(service.issue('minipay', 'live')).resolves.toBeDefined();
      await expect(service.issue('minipay', 'live')).resolves.toBeDefined();
    });
  });

  describe('verify', () => {
    it('returns partner metadata when the secret matches an active credential', async () => {
      const issued = await service.issue('minipay', 'sandbox');
      // The service's internal find uses `.select('+secret_hash +secret_salt').exec()`,
      // which our in-memory `select` respects; the stored row includes both.
      const result = await service.verify(
        issued.credential_id,
        issued.plaintext_secret,
      );
      expect(result).toEqual({
        partner_key: 'minipay',
        credential_id: issued.credential_id,
        env: 'sandbox',
      });
    });

    it('verifies BOTH of two active credentials during rotation', async () => {
      // Rotation is a money-path concern: if only one of the two active
      // credentials verified, the partner's rotation window would be
      // silently broken and traffic on the old key would 403 mid-cutover.
      const a = await service.issue('minipay', 'sandbox');
      const b = await service.issue('minipay', 'sandbox');
      await expect(
        service.verify(a.credential_id, a.plaintext_secret),
      ).resolves.toMatchObject({ credential_id: a.credential_id });
      await expect(
        service.verify(b.credential_id, b.plaintext_secret),
      ).resolves.toMatchObject({ credential_id: b.credential_id });
    });

    it('returns null for the wrong secret against a known credential', async () => {
      const issued = await service.issue('minipay', 'sandbox');
      await expect(
        service.verify(issued.credential_id, 'sk_definitely-wrong'),
      ).resolves.toBeNull();
    });

    it('returns null for a revoked credential even with the correct secret', async () => {
      const issued = await service.issue('minipay', 'sandbox');
      // Flip status directly on the stored row — revoked credentials must
      // NEVER verify, regardless of whether the plaintext still matches.
      const row = model.rows[0] as Record<string, unknown>;
      row.status = 'revoked';
      await expect(
        service.verify(issued.credential_id, issued.plaintext_secret),
      ).resolves.toBeNull();
    });

    it('returns null (never throws) when the credential id is not found', async () => {
      await expect(
        service.verify('pk_unknown', 'sk_unknown'),
      ).resolves.toBeNull();
    });

    it('returns null when credential_id or secret is empty', async () => {
      // Empty-string short-circuit protects against a caller that
      // accidentally passes `""` instead of undefined — an empty scrypt
      // pass would burn CPU AND produce a comparable hash for the empty
      // string, which is a subtle way to make timing attacks easier.
      await expect(service.verify('', 'sk_x')).resolves.toBeNull();
      await expect(service.verify('pk_x', '')).resolves.toBeNull();
    });
  });

  describe('revoke', () => {
    it('flips status to revoked and is idempotent on a second call', async () => {
      const issued = await service.issue('minipay', 'sandbox');
      const first = await service.revoke('minipay', issued.credential_id);
      expect(first.status).toBe('revoked');
      // Second revoke must not throw NotFound — the runbook re-runs are
      // legitimate.
      const second = await service.revoke('minipay', issued.credential_id);
      expect(second.status).toBe('revoked');
    });

    it('throws NotFound when the credential does not exist for that partner', async () => {
      await expect(
        service.revoke('minipay', 'pk_never-issued'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('hash contract with partner-crypto', () => {
    it('a hash produced by partner-crypto verifies through the service', async () => {
      // Cross-check: the service must use partner-crypto's hashSecret so
      // the same (secret, salt) → hash mapping works both directions. A
      // future refactor that swaps in bcrypt or forgets the base64url
      // encoding would fail this immediately.
      const { secretHash, secretSalt } = await hashSecret('sk_synthetic');
      model.rows.push({
        partner_key: 'minipay',
        credential_id: 'pk_synthetic',
        env: 'live',
        secret_hash: secretHash,
        secret_salt: secretSalt,
        status: 'active',
      });
      await expect(
        service.verify('pk_synthetic', 'sk_synthetic'),
      ).resolves.toEqual({
        partner_key: 'minipay',
        credential_id: 'pk_synthetic',
        env: 'live',
      });
    });
  });
});
