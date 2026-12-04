import { createHash } from 'node:crypto';

import { Types } from 'mongoose';

import {
  ReauthProofService,
  hashReauthProof,
  hashReauthSubject,
} from './reauth-proof.service';
import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';
import {
  REAUTH_PROOF_TTL_MS,
  ReauthProofSchema,
} from './schemas/reauth-proof.schema';

const USER = '64b000000000000000000001';
const OTHER_USER = '64b000000000000000000002';
const PHONE = '+66812345678';
const NOW = new Date('2026-10-20T10:00:00.000Z');

type Row = Record<string, unknown>;

function asTime(value: unknown): number | undefined {
  return value instanceof Date ? value.getTime() : undefined;
}

/**
 * Evaluates exactly the operators the service sends (equality, ObjectId by
 * value, and `$gt` / `$gte` on dates), so each refusal below comes from the
 * FILTER, not from a hard-coded stub result.
 */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const value = row[key];
    if (condition instanceof Types.ObjectId) {
      return value instanceof Types.ObjectId && value.equals(condition);
    }
    if (condition && typeof condition === 'object') {
      const time = asTime(value);
      if (time === undefined) return false;
      if ('$gt' in condition) {
        return time > (condition as { $gt: Date }).$gt.getTime();
      }
      if ('$gte' in condition) {
        return time >= (condition as { $gte: Date }).$gte.getTime();
      }
      return false;
    }
    return value === condition;
  });
}

function makeModel() {
  const rows: Row[] = [];
  const model = {
    rows,
    create: jest.fn(async (doc: Row) => {
      const row = { ...doc, user_id: new Types.ObjectId(String(doc.user_id)) };
      rows.push(row);
      return row;
    }),
    findOneAndUpdate: jest.fn(
      (filter: Row, update: { $set: Row }, options?: Row) => {
        const exec = async () => {
          const row = rows.find((candidate) => matches(candidate, filter));
          if (!row) return null;
          Object.assign(row, update.$set);
          return options?.returnDocument === 'after' ? { ...row } : null;
        };
        return { exec };
      },
    ),
  };
  return model;
}

function makeService() {
  const model = makeModel();
  const service = new ReauthProofService(
    new MongoReauthProofAdapter(model as never),
  );
  return { service, model };
}

async function issueOne(service: ReauthProofService, now = NOW) {
  return service.issue({
    userId: USER,
    purpose: 'phone_change',
    method: 'phone_code',
    subject: PHONE,
    now,
  });
}

describe('hashReauthProof / hashReauthSubject', () => {
  it('hashes the trimmed proof with SHA-256', () => {
    const proof = 'p'.repeat(43);
    const expected = createHash('sha256').update(proof).digest('hex');
    expect(hashReauthProof(` ${proof} `)).toBe(expected);
  });

  it('hashes the subject case- and padding-insensitively', () => {
    expect(hashReauthSubject(' Member@GoGoCash.co ')).toBe(
      hashReauthSubject('member@gogocash.co'),
    );
    expect(hashReauthSubject(PHONE)).not.toBe(
      hashReauthSubject('+66899999999'),
    );
  });
});

describe('ReauthProofService.issue', () => {
  it('returns a 256-bit proof and stores only hashes of it and the subject', async () => {
    const { service, model } = makeService();

    const { proof, expiresAt } = await issueOne(service);

    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expiresAt).toEqual(new Date(NOW.getTime() + REAUTH_PROOF_TTL_MS));
    const [row] = model.rows;
    expect(row).toMatchObject({
      proof_hash: hashReauthProof(proof),
      subject_hash: hashReauthSubject(PHONE),
      purpose: 'phone_change',
      method: 'phone_code',
      status: 'issued',
      issued_at: NOW,
      expires_at: expiresAt,
    });
    expect((row.user_id as Types.ObjectId).toHexString()).toBe(USER);
    // Neither the proof nor the phone number is stored in the clear.
    expect(JSON.stringify(model.rows)).not.toContain(proof);
    expect(JSON.stringify(model.rows)).not.toContain(PHONE);
  });

  it('keeps the TTL a few minutes, and the schema stores no raw proof field', () => {
    expect(REAUTH_PROOF_TTL_MS).toBeGreaterThanOrEqual(5 * 60_000);
    expect(REAUTH_PROOF_TTL_MS).toBeLessThanOrEqual(15 * 60_000);
    const paths = Object.keys(ReauthProofSchema.paths);
    expect(paths).toEqual(
      expect.arrayContaining(['proof_hash', 'subject_hash']),
    );
    expect(
      paths.filter((p) => /^(proof|token|phone|subject)$/i.test(p)),
    ).toEqual([]);
    const indexes = ReauthProofSchema.indexes().map(([fields, options]) => ({
      fields,
      options,
    }));
    expect(indexes).toEqual(
      expect.arrayContaining([
        {
          fields: { proof_hash: 1 },
          options: expect.objectContaining({ unique: true }),
        },
        {
          fields: { expires_at: 1 },
          options: expect.objectContaining({ expireAfterSeconds: 0 }),
        },
      ]),
    );
  });
});

describe('ReauthProofService.consume', () => {
  it('spends a valid proof once for its member, purpose and subject', async () => {
    const { service } = makeService();
    const { proof } = await issueOne(service);

    await expect(
      service.consume({
        proof,
        userId: USER,
        purpose: 'phone_change',
        subject: PHONE,
        now: new Date(NOW.getTime() + 60_000),
      }),
    ).resolves.toEqual({ ok: true, method: 'phone_code' });
  });

  it('refuses a reused proof', async () => {
    const { service } = makeService();
    const { proof } = await issueOne(service);
    const input = {
      proof,
      userId: USER,
      purpose: 'phone_change' as const,
      subject: PHONE,
      now: NOW,
    };

    await expect(service.consume(input)).resolves.toMatchObject({ ok: true });
    await expect(service.consume(input)).resolves.toEqual({
      ok: false,
      reason: 'PROOF_INVALID',
    });
  });

  it('refuses a wrong proof and leaves the real one spendable', async () => {
    const { service } = makeService();
    const { proof } = await issueOne(service);

    await expect(
      service.consume({
        proof: 'x'.repeat(43),
        userId: USER,
        purpose: 'phone_change',
        subject: PHONE,
        now: NOW,
      }),
    ).resolves.toEqual({ ok: false, reason: 'PROOF_INVALID' });
    await expect(
      service.consume({
        proof,
        userId: USER,
        purpose: 'phone_change',
        subject: PHONE,
        now: NOW,
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('refuses an expired proof', async () => {
    const { service } = makeService();
    const { proof } = await issueOne(service);

    await expect(
      service.consume({
        proof,
        userId: USER,
        purpose: 'phone_change',
        subject: PHONE,
        now: new Date(NOW.getTime() + REAUTH_PROOF_TTL_MS),
      }),
    ).resolves.toEqual({ ok: false, reason: 'PROOF_INVALID' });
  });

  it("refuses another member's proof and does not burn it for its owner", async () => {
    const { service } = makeService();
    const { proof } = await issueOne(service);

    await expect(
      service.consume({
        proof,
        userId: OTHER_USER,
        purpose: 'phone_change',
        subject: PHONE,
        now: NOW,
      }),
    ).resolves.toEqual({ ok: false, reason: 'PROOF_INVALID' });
    await expect(
      service.consume({
        proof,
        userId: USER,
        purpose: 'phone_change',
        subject: PHONE,
        now: NOW,
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('refuses and burns a proof whose subject the account no longer holds', async () => {
    const { service } = makeService();
    const { proof } = await issueOne(service);
    const base = {
      proof,
      userId: USER,
      purpose: 'phone_change' as const,
      now: NOW,
    };

    await expect(
      service.consume({ ...base, subject: '+66899999999' }),
    ).resolves.toEqual({ ok: false, reason: 'PROOF_SUBJECT_MISMATCH' });
    await expect(service.consume({ ...base, subject: PHONE })).resolves.toEqual(
      { ok: false, reason: 'PROOF_INVALID' },
    );
  });

  it('refuses a proof issued before the last sign-out everywhere', async () => {
    const { service } = makeService();
    const { proof } = await issueOne(service);

    await expect(
      service.consume({
        proof,
        userId: USER,
        purpose: 'phone_change',
        subject: PHONE,
        issuedAfter: new Date(NOW.getTime() + 1_000),
        now: new Date(NOW.getTime() + 2_000),
      }),
    ).resolves.toEqual({ ok: false, reason: 'PROOF_INVALID' });
  });

  it('refuses a blank proof or a malformed member id without a store call', async () => {
    const { service, model } = makeService();

    await expect(
      service.consume({
        proof: '  ',
        userId: USER,
        purpose: 'phone_change',
        subject: PHONE,
      }),
    ).resolves.toEqual({ ok: false, reason: 'PROOF_INVALID' });
    await expect(
      service.consume({
        proof: 'p'.repeat(43),
        userId: 'not-an-id',
        purpose: 'phone_change',
        subject: PHONE,
      }),
    ).resolves.toEqual({ ok: false, reason: 'PROOF_INVALID' });
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
