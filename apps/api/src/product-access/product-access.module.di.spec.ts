import { Global, Module } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AppChromeModule } from 'src/app-chrome/app-chrome.module';
import { AppChromeService } from 'src/app-chrome/app-chrome.service';
import { User } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';
import { UserReadPort } from 'src/user/user-read.port';

import { ProductAccessGate } from './product-access-gate';
import { ProductAccessSummaryService } from './product-access-summary.service';
import { MongoProductAccessAdapter } from './product-access.mongo.adapter';
import { ProductAccessModule } from './product-access.module';
import { ProductAccessPort } from './product-access.port';
import { ProductAccessService } from './product-access.service';
import { ProductAccessGrant } from './schemas/product-access-grant.schema';
import { ProductAccess } from './schemas/product-access.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

@Module({
  providers: [{ provide: AdminScopeService, useValue: {} }],
  exports: [AdminScopeService],
})
class FakeAdminScopeModule {}

@Module({
  providers: [{ provide: AdminActivityService, useValue: {} }],
  exports: [AdminActivityService],
})
class FakeAdminActivityModule {}

@Module({
  providers: [{ provide: AppChromeService, useValue: {} }],
  exports: [AppChromeService],
})
class FakeAppChromeModule {}

@Module({
  providers: [{ provide: UserReadPort, useValue: {} }],
  exports: [UserReadPort],
})
class FakeUserDataModule {}

describe('ProductAccessModule DI compilation', () => {
  it('resolves ProductAccessPort to MongoProductAccessAdapter and the services without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        ProductAccessModule,
      ],
    })
      .overrideModule(AdminScopeModule)
      .useModule(FakeAdminScopeModule)
      .overrideModule(AdminActivityModule)
      .useModule(FakeAdminActivityModule)
      .overrideModule(AppChromeModule)
      .useModule(FakeAppChromeModule)
      .overrideModule(UserDataModule)
      .useModule(FakeUserDataModule)
      .overrideProvider(getModelToken(ProductAccess.name))
      .useValue({})
      .overrideProvider(getModelToken(ProductAccessGrant.name))
      .useValue({})
      .overrideProvider(getModelToken(User.name))
      .useValue({})
      .compile();

    try {
      expect(moduleRef.get(ProductAccessPort)).toBeInstanceOf(
        MongoProductAccessAdapter,
      );
      expect(moduleRef.get(ProductAccessService)).toBeInstanceOf(
        ProductAccessService,
      );
      expect(moduleRef.get(ProductAccessSummaryService)).toBeInstanceOf(
        ProductAccessSummaryService,
      );
      expect(moduleRef.get(ProductAccessGate)).toBeInstanceOf(
        ProductAccessGate,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
