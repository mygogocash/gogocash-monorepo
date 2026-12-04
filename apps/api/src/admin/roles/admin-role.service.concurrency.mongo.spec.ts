import { NotFoundException } from '@nestjs/common';
import { ADMIN_V2_CUSTOM_ROLE_PERMISSIONS } from '@gogocash/contracts';
import mongoose, { type Connection, type Model } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { AdminRoleRecord, AdminRoleRecordSchema } from './admin-role.schema';
import {
  AdminRoleService,
  type AdminRoleChangeRecorder,
} from './admin-role.service';
import { MongoAdminRolesAdapter } from './admin-roles.mongo.adapter';

/**
 * #6402 Part 18: two catalog changes that race, on a REAL MongoDB replica set,
 * through the roles port and the transaction port. Each change is held at its
 * write until the other reaches its own, so both have passed their checks and
 * both transactions are open when they write.
 *
 * - Two creates of the same label: both pick the same role id; the unique role
 *   id fence lets one commit, and the other ends with `DuplicateKeyError` and
 *   leaves no row and no activity row.
 * - An edit and a delete of the same role: whichever commits first, the role
 *   is gone at the end, an edit that lost reports the role as not found, and
 *   only the changes that committed have an activity row.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<any>;

const PERMISSION = ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0];

/** Resolves once `parties` callers have arrived; later arrivals pass at once. */
function barrier(parties: number): () => Promise<void> {
  let arrived = 0;
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return () => {
    arrived += 1;
    if (arrived >= parties) open();
    return opened;
  };
}

describeLocalMongo(
  'AdminRoleService on a real MongoDB: racing catalog changes (#6402 Part 18)',
  () => {
    jest.setTimeout(120_000);
    const database = `admin_roles_race_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let roleModel: AnyModel;
    let activityModel: AnyModel;
    let userAdminModel: AnyModel;
    let activity: AdminActivityService;

    const recordAs =
      (action: string): AdminRoleChangeRecorder =>
      (role, session) =>
        activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: 'hq-admin',
            actor_label: 'hq-admin@example.invalid',
            action,
            entity_type: 'admin_role',
            entity_id: role.id,
            summary: `${action} ${role.label}`,
          },
          session,
        );

    const roleRows = () =>
      roleModel
        .find({ system: false })
        .sort({ roleId: 1 })
        .select({ _id: 0, roleId: 1, label: 1 })
        .lean()
        .exec();
    const activityRows = () =>
      activityModel
        .find()
        .sort({ action: 1 })
        .select({ _id: 0, action: 1, entity_id: 1 })
        .lean()
        .exec();

    /**
     * A service whose port holds each named write until every racer has
     * reached its own write, inside its open transaction.
     */
    const racingService = (held: Array<keyof MongoAdminRolesAdapter>) => {
      const adapter = new MongoAdminRolesAdapter(
        roleModel as never,
        userAdminModel as never,
      );
      const arrive = barrier(2);
      const port = Object.create(adapter) as MongoAdminRolesAdapter;
      for (const name of held) {
        const write = (
          adapter[name] as (...args: unknown[]) => Promise<unknown>
        ).bind(adapter);
        Object.defineProperty(port, name, {
          value: async (...args: unknown[]) => {
            await arrive();
            return write(...args);
          },
        });
      }
      return new AdminRoleService(
        port,
        new MongoTransactionAdapter(connection),
      );
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      if (connection.db!.databaseName !== database) {
        throw new Error('refusing to run outside the throwaway database');
      }
      roleModel = connection.model(AdminRoleRecord.name, AdminRoleRecordSchema);
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      );
      userAdminModel = connection.model(UserAdmin.name, UserAdminSchema);
      // A transaction cannot create a collection on every server version.
      await roleModel.createCollection();
      // The unique role id fence the race depends on, as the schema builds it.
      await roleModel.createIndexes();
      await activityModel.createCollection();
      await userAdminModel.createCollection();
      activity = new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel as never),
      );
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    beforeEach(async () => {
      await roleModel.deleteMany({});
      await activityModel.deleteMany({});
    });

    it('two creates of the same label > both pass the checks > then one role and one activity row are stored, and the other create ends with DuplicateKeyError', async () => {
      const service = racingService(['insertCustomRole']);
      const outcomes = await Promise.allSettled([
        service.create(
          { label: 'QA Lead', permissions: [PERMISSION] },
          recordAs('admin_role.created'),
        ),
        service.create(
          { label: 'QA Lead', permissions: [PERMISSION] },
          recordAs('admin_role.created'),
        ),
      ]);

      const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
      const rejected = outcomes.filter(
        (o): o is PromiseRejectedResult => o.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(DuplicateKeyError);
      expect(await roleRows()).toEqual([
        { roleId: 'qa_lead', label: 'QA Lead' },
      ]);
      expect(await activityRows()).toEqual([
        { action: 'admin_role.created', entity_id: 'qa_lead' },
      ]);
    });

    it('an edit and a delete of the same role > both open their transactions > then the role is gone, a losing edit is not found, and only committed changes have a row', async () => {
      await roleModel.create({
        roleId: 'ops_lead',
        label: 'Ops Lead',
        description: 'Country ops',
        system: false,
        permissions: [PERMISSION],
      });
      const service = racingService(['updateCustomRole', 'deleteCustomRole']);
      const [edit, removal] = await Promise.allSettled([
        service.update(
          'ops_lead',
          { label: 'Ops Head' },
          recordAs('admin_role.updated'),
        ),
        service.remove('ops_lead', recordAs('admin_role.deleted')),
      ]);

      expect(removal.status).toBe('fulfilled');
      expect(await roleRows()).toEqual([]);
      const expected = [
        { action: 'admin_role.deleted', entity_id: 'ops_lead' },
      ];
      if (edit.status === 'fulfilled') {
        expected.push({
          action: 'admin_role.updated',
          entity_id: 'ops_lead',
        });
      } else {
        expect(edit.reason).toBeInstanceOf(NotFoundException);
      }
      expect(await activityRows()).toEqual(expected);
    });
  },
);
