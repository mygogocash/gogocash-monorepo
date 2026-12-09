import { Global, Module } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { UserDataModule } from 'src/user/user-data.module';
import { MongoLegalDocumentsAdapter } from './legal-documents.mongo.adapter';
import { LegalDocumentsPort } from './legal-documents.port';
import { PostgresLegalDocumentsAdapter } from './legal-documents.postgres.adapter';
import { LegalDocumentAdminController } from './legal-document-admin.controller';
import { LegalDocumentController } from './legal-document.controller';
import { LegalDocumentService } from './legal-document.service';
import { TermsAcceptanceGuard } from './terms-acceptance.guard';
import {
  LegalDocument,
  LegalDocumentSchema,
} from './schemas/legal-document.schema';
import {
  LegalDocumentRevision,
  LegalDocumentRevisionSchema,
} from './schemas/legal-document-revision.schema';
import {
  TermsAcceptance,
  TermsAcceptanceSchema,
} from './schemas/terms-acceptance.schema';
import {
  TermsDecision,
  TermsDecisionSchema,
} from './schemas/terms-decision.schema';

@Global()
@Module({
  imports: [
    DataAccessModule,
    AdminActivityModule,
    AdminRoleModule,
    AdminScopeModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    UserDataModule,
    MongooseModule.forFeature([
      { name: LegalDocument.name, schema: LegalDocumentSchema },
      { name: LegalDocumentRevision.name, schema: LegalDocumentRevisionSchema },
      { name: TermsAcceptance.name, schema: TermsAcceptanceSchema },
      { name: TermsDecision.name, schema: TermsDecisionSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [LegalDocumentController, LegalDocumentAdminController],
  providers: [
    ...createStorePortProvider(
      LegalDocumentsPort,
      MongoLegalDocumentsAdapter,
      (pool) => new PostgresLegalDocumentsAdapter(pool),
    ),
    TRANSACTION_PORT_PROVIDER,
    LegalDocumentService,
    TermsAcceptanceGuard,
    FirebaseAuthGuard,
    RateLimitGuard,
    AuthAdminGuard,
    RolesGuard,
    JwtService,
  ],
  exports: [LegalDocumentService, TermsAcceptanceGuard],
})
export class LegalDocumentModule {}
