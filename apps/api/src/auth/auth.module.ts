/* eslint-disable prettier/prettier */
import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { ConfigModule } from '@nestjs/config';
import { UserModule } from 'src/user/user.module';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Point } from 'src/point/entities/point.entity';
import { PointSchema } from 'src/point/schemas/point.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { EmailModule } from 'src/email/email.module';
import { OtpService } from './otp.service';
import { SiweNonce, SiweNonceSchema } from './schemas/siwe-nonce.schema';
import {
  TelegramAuthReplay,
  TelegramAuthReplaySchema,
} from './schemas/telegram-auth-replay.schema';
import {
  MobileAuthHandoff,
  MobileAuthHandoffSchema,
} from './schemas/mobile-auth-handoff.schema';
import { RateLimitGuard } from './rate-limit.guard';
import {
  EmailOtpVerification,
  EmailOtpVerificationSchema,
} from './schemas/email-otp.schema';
import { ReauthProof, ReauthProofSchema } from './schemas/reauth-proof.schema';
import { ReauthProofService } from './reauth-proof.service';
import { AnalyticsModule } from 'src/analytics/analytics.module';
import { PdpaModule } from 'src/pdpa/pdpa.module';
import { CrossmintAuthGuard } from './jwt-auth.guard';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { NotificationModule } from 'src/notification/notification.module';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { MemberSignInModule } from 'src/member-sign-in/member-sign-in.module';

@Module({
  imports: [
    // forRoot + isGlobal so config.get('env.*') resolves in generateTempToken/
    // verifyTempToken (a bare ConfigModule import would lose the env namespace).
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    EmailModule, // Provides EmailService (Resend) — used by /auth/email/request-otp
    AnalyticsModule, // Provides AnalyticsService
    PdpaModule, // PdpaConsentService for ACCOUNT_LINK after session minting
    // AuthController injects NotificationService for the security.new_sign_in
    // alert. Asserted by notification.module.spec so a dropped import cannot
    // silently disable sign-in alerts.
    NotificationModule,
    QuestTaskEngineModule,
    LegalDocumentModule,
    UserModule,
    // #3478: AuthController writes the member sign-in log on each sign-in.
    MemberSignInModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Point.name, schema: PointSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: SiweNonce.name, schema: SiweNonceSchema },
      // Single-use ledger for verified Telegram callbacks (#620B).
      { name: TelegramAuthReplay.name, schema: TelegramAuthReplaySchema },
      { name: MobileAuthHandoff.name, schema: MobileAuthHandoffSchema },
      { name: EmailOtpVerification.name, schema: EmailOtpVerificationSchema }, // email-OTP subsystem
      // Single-use "it's really you" proofs for sensitive changes (#3665).
      { name: ReauthProof.name, schema: ReauthProofSchema },
    ]),
    JwtModule.register({
      secret: process.env.JWT_SECRET,
      signOptions: { expiresIn: '60m' },
    }),
    // Email is sent via Resend through EmailService (see EmailModule). The old
    // MailerModule/SMTP transport was retired together with the Gmail nodemailer
    // transport — email OTP now goes through one provider + verified domain.
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtService,
    OtpService,
    ReauthProofService,
    RateLimitGuard,
    CrossmintAuthGuard,
    FirebaseAuthGuard,
  ],
})
export class AuthModule {}
