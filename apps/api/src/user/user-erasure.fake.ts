import type { Types } from 'mongoose';

import { UserErasurePort, type ErasureDeleteCount } from './user-erasure.port';

type Row = Record<string, unknown>;
type Rows = Row[] | undefined;

export class FakeUserErasure extends UserErasurePort {
  fail: Error | null = null;

  constructor(
    private readonly questActivity: Row[],
    private readonly withdrawMethods: Row[],
    private readonly claims?: Rows,
    private readonly deliveries?: Rows,
    private readonly devices?: Rows,
    private readonly preferences?: Rows,
    private readonly retries?: Rows,
  ) {
    super();
  }

  async deleteQuestActivity(actorKey: string) {
    return this.remove(this.questActivity, (row) => row.actor_key === actorKey);
  }

  async deleteWithdrawMethods(userId: Types.ObjectId) {
    return this.remove(this.withdrawMethods, (row) =>
      this.sameId(row.user_id, userId),
    );
  }

  async deleteDataExportClaim(userId: Types.ObjectId) {
    return this.remove(this.claims ?? [], (row) =>
      this.sameId(row._id, userId),
    );
  }

  async deleteNotificationLedger(userId: Types.ObjectId) {
    return this.remove(this.deliveries ?? [], (row) =>
      this.sameId(row.user_id, userId),
    );
  }

  async deletePushDevices(userId: Types.ObjectId) {
    return this.remove(this.devices ?? [], (row) =>
      this.sameId(row.user_id, userId),
    );
  }

  async deleteNotificationPreferences(userId: Types.ObjectId) {
    return this.remove(this.preferences ?? [], (row) =>
      this.sameId(row.user_id, userId),
    );
  }

  async deletePushRetries(userId: Types.ObjectId) {
    return this.remove(this.retries ?? [], (row) =>
      this.sameId(row.user_id, userId),
    );
  }

  private sameId(value: unknown, id: Types.ObjectId): boolean {
    return (
      typeof value === 'object' &&
      value !== null &&
      '_bsontype' in value &&
      value._bsontype === 'ObjectId' &&
      id.equals(value as Types.ObjectId)
    );
  }

  private remove(
    rows: Row[],
    matches: (row: Row) => boolean,
  ): ErasureDeleteCount {
    if (this.fail) throw this.fail;
    const kept = rows.filter((row) => !matches(row));
    const deletedCount = rows.length - kept.length;
    rows.splice(0, rows.length, ...kept);
    return { deletedCount };
  }
}
