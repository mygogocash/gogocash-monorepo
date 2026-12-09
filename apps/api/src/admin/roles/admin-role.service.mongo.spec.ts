import { ADMIN_V2_CUSTOM_ROLE_PERMISSIONS } from '@gogocash/contracts';
import mongoose, { type Connection, type Model } from 'mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';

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
  type AdminRoleChange,
  type AdminRoleChangeRecorder,
} from './admin-role.service';
import { MongoAdminRolesAdapter } from './admin-roles.mongo.adapter';

/**
 * #5862 R-M2 on a REAL MongoDB replica set: a custom role change and its
 * Platform activity row commit together. When the row is lost (here, the
 * recorder throws after `appendRequired` wrote it inside the transaction),
 * Mongo aborts both: the catalog is as it was and no activity row is left.
 * When the row is written, both are there.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<any>;

const PERMISSION = ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0];

describeLocalMongo(
  'AdminRoleService on a real MongoDB: a change commits with its activity row (#5862 R-M2)',
  () => {
    jest.setTimeout(60_000);
    const database = `admin_roles_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let roleModel: AnyModel;
    let activityModel: AnyModel;
    let activity: AdminActivityService;
    let service: AdminRoleService;

    /** Writes the activity row in the change's transaction, as the controller does. */
    const recordAs =
      (action: string): AdminRoleChangeRecorder =>
      (role: AdminRoleChange, tx: TransactionToken) =>
        activity.appendRequiredInTx(
          {
            actor_type: 'admin',
            actor_id: 'hq-admin',
            actor_label: 'hq-admin@gogocash.co',
            action,
            entity_type: 'admin_role',
            entity_id: role.id,
            summary: `${action} ${role.label}`,
          },
          tx,
        );
    /** Writes the row, then loses the transaction, as a failed write would. */
    const recordThenFail =
      (action: string): AdminRoleChangeRecorder =>
      async (role, session) => {
        await recordAs(action)(role, session);
        throw new Error('activity write failed');
      };

    const customRoles = () =>
      roleModel
        .find({ system: false })
        .sort({ roleId: 1 })
        .select({ _id: 0, roleId: 1, label: 1, permissions: 1 })
        .lean()
        .exec();
    const activityRows = () =>
      activityModel.find().select({ _id: 0, action: 1, entity_id: 1 }).lean();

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
      const userAdminModel = connection.model(UserAdmin.name, UserAdminSchema);
      // A transaction cannot create a collection on every server version.
      await roleModel.createCollection();
      await activityModel.createCollection();
      await userAdminModel.createCollection();
      activity = new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel as never),
      );
      service = new AdminRoleService(
        new MongoAdminRolesAdapter(roleModel as never, userAdminModel as never),
        new MongoTransactionAdapter(connection),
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
      await roleModel.create({
        roleId: 'ops_lead',
        label: 'Ops Lead',
        description: 'Country ops',
        system: false,
        permissions: [PERMISSION],
      });
    });

    const SEED = [
      { roleId: 'ops_lead', label: 'Ops Lead', permissions: [PERMISSION] },
    ];

    it('create > given the activity row is written > then the role and its row are both stored', async () => {
      await service.create(
        { label: 'QA Lead', permissions: [PERMISSION] },
        recordAs('admin_role.created'),
      );

      expect(await customRoles()).toEqual([
        ...SEED,
        { roleId: 'qa_lead', label: 'QA Lead', permissions: [PERMISSION] },
      ]);
      expect(await activityRows()).toEqual([
        { action: 'admin_role.created', entity_id: 'qa_lead' },
      ]);
    });

    it('create > given the activity write fails > then no role and no row are stored', async () => {
      await expect(
        service.create(
          { label: 'QA Lead', permissions: [PERMISSION] },
          recordThenFail('admin_role.created'),
        ),
      ).rejects.toThrow('activity write failed');

      expect(await customRoles()).toEqual(SEED);
      expect(await activityRows()).toEqual([]);
    });

    it('update > given the activity write fails > then the role keeps its name and no row is stored', async () => {
      await expect(
        service.update(
          'ops_lead',
          { label: 'Ops Head' },
          recordThenFail('admin_role.updated'),
        ),
      ).rejects.toThrow('activity write failed');

      expect(await customRoles()).toEqual(SEED);
      expect(await activityRows()).toEqual([]);
    });

    it('update > given the activity row is written > then the new name and its row are both stored', async () => {
      await service.update(
        'ops_lead',
        { label: 'Ops Head' },
        recordAs('admin_role.updated'),
      );

      expect(await customRoles()).toEqual([{ ...SEED[0], label: 'Ops Head' }]);
      expect(await activityRows()).toEqual([
        { action: 'admin_role.updated', entity_id: 'ops_lead' },
      ]);
    });

    it('remove > given the activity write fails > then the role is still there and no row is stored', async () => {
      await expect(
        service.remove('ops_lead', recordThenFail('admin_role.deleted')),
      ).rejects.toThrow('activity write failed');

      expect(await customRoles()).toEqual(SEED);
      expect(await activityRows()).toEqual([]);
    });

    it('remove > given the activity row is written > then the role is gone and its row is stored', async () => {
      await service.remove('ops_lead', recordAs('admin_role.deleted'));

      expect(await customRoles()).toEqual([]);
      expect(await activityRows()).toEqual([
        { action: 'admin_role.deleted', entity_id: 'ops_lead' },
      ]);
    });
  },
);
