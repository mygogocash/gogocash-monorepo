import { Types } from 'mongoose';

import { MongoPartnerAdapter } from '../partner.mongo.adapter';
import type {
  PartnerContractHarness,
  PartnerStoreFault,
} from '../partner.port.contract';

type Doc = Record<string, unknown>;

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, value]) => {
    const current = doc[key];
    if (value === null) return current === null || current === undefined;
    if (
      key === 'createdAt' &&
      value &&
      typeof value === 'object' &&
      '$gte' in (value as object)
    ) {
      const since = (value as { $gte: Date }).$gte;
      return current instanceof Date && current >= since;
    }
    return current === value;
  });
}

class MemoryCollection {
  constructor(
    public readonly docs: Doc[],
    private readonly uniqueKeys: string[][] = [],
    private fail: 'read' | 'write' | null = null,
  ) {}

  failOn(op: 'read' | 'write' | null): void {
    this.fail = op;
  }

  find(filter: Doc = {}): {
    sort: (spec: Doc) => { lean: () => Promise<Doc[]> };
    lean: () => Promise<Doc[]>;
  } {
    if (this.fail === 'read') {
      return {
        sort: () => ({
          lean: async () => {
            throw new Error('partner read down');
          },
        }),
        lean: async () => {
          throw new Error('partner read down');
        },
      };
    }
    const rows = this.docs.filter((d) => matches(d, filter));
    return {
      sort: (spec: Doc) => ({
        lean: async () => {
          const key = Object.keys(spec)[0];
          const dir = spec[key] as number;
          return [...rows].sort((a, b) => {
            const av = String(a[key] ?? '');
            const bv = String(b[key] ?? '');
            return dir >= 0 ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        },
      }),
      lean: async () => rows,
    };
  }

  findOne(filter: Doc = {}): {
    select: (fields: string) => {
      exec: () => Promise<Doc | null>;
    };
    lean: () => Promise<Doc | null>;
    then: (resolve: (v: Doc | null) => unknown) => Promise<unknown>;
  } {
    const row = this.docs.find((d) => matches(d, filter)) ?? null;
    if (row) {
      (row as Doc & { save?: () => Promise<Doc> }).save = async () => {
        if (this.fail === 'write') throw new Error('partner write down');
        return row;
      };
      (row as Doc & { toObject?: () => Doc }).toObject = () => ({ ...row });
    }
    const hydrated = row;
    const rejectRead = () => Promise.reject(new Error('partner read down'));
    return {
      select: () => ({
        exec: async () => {
          if (this.fail === 'read') throw new Error('partner read down');
          return hydrated;
        },
      }),
      lean: async () => {
        if (this.fail === 'read') throw new Error('partner read down');
        return row;
      },
      then: (resolve) =>
        this.fail === 'read'
          ? rejectRead()
          : Promise.resolve(resolve(hydrated)),
    };
  }

  async create(doc: Doc): Promise<Doc> {
    if (this.fail === 'write') throw new Error('partner write down');
    for (const keys of this.uniqueKeys) {
      const clash = this.docs.find((existing) =>
        keys.every((k) => existing[k] === doc[k]),
      );
      if (clash) {
        const err = new Error('E11000 duplicate key') as Error & {
          code: number;
        };
        err.code = 11000;
        throw err;
      }
    }
    const row = {
      ...doc,
      _id: doc._id ?? new Types.ObjectId(),
      createdAt: doc.createdAt ?? new Date(),
    };
    this.docs.push(row);
    return {
      ...row,
      toObject: () => ({ ...row }),
    };
  }

  async countDocuments(filter: Doc): Promise<number> {
    if (this.fail === 'read') throw new Error('partner read down');
    return this.docs.filter((d) => matches(d, filter)).length;
  }

  updateOne(
    filter: Doc,
    update: { $set?: Doc },
  ): {
    exec: () => Promise<{ modifiedCount: number }>;
    then: (
      resolve: (v: { modifiedCount: number }) => unknown,
      reject?: (e: unknown) => unknown,
    ) => Promise<unknown>;
  } {
    const exec = async () => {
      if (this.fail === 'write') throw new Error('partner write down');
      const row = this.docs.find((d) => matches(d, filter));
      if (!row) return { modifiedCount: 0 };
      Object.assign(row, update.$set ?? {});
      return { modifiedCount: 1 };
    };
    return {
      exec,
      then: (resolve, reject) => exec().then(resolve, reject),
    };
  }

  async findOneAndUpdate(
    filter: Doc,
    update: { $set?: Doc },
  ): Promise<Doc | null> {
    if (this.fail === 'write') throw new Error('partner write down');
    const row = this.docs.find((d) => matches(d, filter));
    if (!row) return null;
    Object.assign(row, update.$set ?? {});
    return { ...row, toObject: () => ({ ...row }) };
  }
}

export function createPartnerContractHarness(): PartnerContractHarness {
  const apps = new MemoryCollection([], [['partner_key']]);
  const credentials = new MemoryCollection([], [['credential_id']]);
  const receipts = new MemoryCollection([], [['partner_key', 'event_id']]);
  const breaker = new MemoryCollection([]);
  const chainClaims = new MemoryCollection(
    [],
    [['chain_id', 'tx_hash', 'log_index']],
  );

  const port = new MongoPartnerAdapter(
    apps as never,
    credentials as never,
    receipts as never,
    breaker as never,
    chainClaims as never,
  );

  const faultMap: Record<PartnerStoreFault, MemoryCollection> = {
    'app-read': apps,
    'app-write': apps,
    'credential-read': credentials,
    'credential-write': credentials,
    'receipt-read': receipts,
    'receipt-write': receipts,
    'breaker-write': breaker,
    'chain-claim-write': chainClaims,
  };

  return {
    port: () => port,
    reset: async () => {
      apps.docs.length = 0;
      credentials.docs.length = 0;
      receipts.docs.length = 0;
      breaker.docs.length = 0;
      chainClaims.docs.length = 0;
      for (const col of [apps, credentials, receipts, breaker, chainClaims]) {
        col.failOn(null);
      }
    },
    seedApp: async (doc) => {
      apps.docs.push({
        ...doc,
        _id: doc._id ?? new Types.ObjectId(),
        ingest_limits: doc.ingest_limits ?? {
          max_batch: 100,
          max_body_bytes: 262_144,
          replay_window_hours: 24,
        },
      });
    },
    seedCredential: async (doc) => {
      credentials.docs.push({
        ...doc,
        _id: doc._id ?? new Types.ObjectId(),
        created_at: doc.created_at ?? new Date(),
      });
    },
    seedReceipt: async (doc) => {
      receipts.docs.push({
        ...doc,
        _id: doc._id ?? new Types.ObjectId(),
        createdAt: doc.createdAt ?? new Date(),
      });
    },
    apps: async () => [...apps.docs],
    credentials: async () => [...credentials.docs],
    receipts: async () => [...receipts.docs],
    breakerEvents: async () => [...breaker.docs],
    chainClaims: async () => chainClaims.docs.map((row) => ({ ...row })),
    broken: (fault) => {
      for (const col of [apps, credentials, receipts, breaker, chainClaims]) {
        col.failOn(null);
      }
      const target = faultMap[fault];
      if (fault.endsWith('-read')) target.failOn('read');
      else target.failOn('write');
      return port;
    },
  };
}
