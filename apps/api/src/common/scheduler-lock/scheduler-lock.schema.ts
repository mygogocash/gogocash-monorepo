import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * The one record that says which process runs the scheduled jobs (#6357).
 *
 * The lock key IS the document `_id`, so the primary key makes two records for
 * one key impossible and no secondary index has to exist before the lock is
 * safe. The record is never deleted: `counter` is the fencing token and it
 * must survive a release, or a new owner could be handed a number that a
 * stale owner already used.
 */
@Schema({
  collection: 'scheduler_locks',
  timestamps: false,
  autoIndex: false,
  autoCreate: false,
})
export class SchedulerLock {
  /** The lock key, for example `legacy-scheduler:v1`. */
  @Prop({ type: String, required: true })
  _id: string;

  /** A random token minted per service instance, never shared. */
  @Prop({ type: String, required: true })
  owner_token: string;

  /** Rises by one each time a different owner takes the lock. */
  @Prop({ type: Number, required: true, min: 1 })
  counter: number;

  /** Database clock. From this instant on, any other owner may take it. */
  @Prop({ type: Date, required: true })
  expires_at: Date;

  /**
   * A random id set when the record is created, never changed (#6358). A
   * record deleted and made again gets a new one, so a fence captured from
   * the old record cannot pass on the new one, even at the same counter.
   * Records made before #6358 get one at their next take.
   */
  @Prop({ type: String })
  incarnation?: string;

  /**
   * How many fenced transactions checked this lock (#6358, scheduler-fence.ts).
   * The check raises it so that it is a write a takeover conflicts with; the
   * number itself decides nothing. Absent until the first check.
   */
  @Prop({ type: Number, min: 0 })
  fenced_writes?: number;
}

export const SchedulerLockSchema = SchemaFactory.createForClass(SchedulerLock);
