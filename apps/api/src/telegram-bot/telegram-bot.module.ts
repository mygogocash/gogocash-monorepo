import { Module } from '@nestjs/common';
import { TelegrafModule } from 'nestjs-telegraf';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TelegramBotService } from './telegram-bot.service';
import { TelegramBotUpdate } from './telegram-bot.update';
import { TelegramAuthController } from './telegram-auth.controller';
import { UserModule } from '../user/user.module';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { CacheModule } from '@nestjs/cache-manager';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { TELEGRAM_MEMBER_PORT_PROVIDER } from './telegram-member.mongo.adapter';

// SECURITY: the bot-initiated web-login pages in `TelegramAuthController`
// (`GET/POST /telegram-auth/*`) mint a real JWT from UNVERIFIED, hardcoded mock
// data (`telegramId: 12345`, `user@example.com`) — i.e. anyone who can reach
// `POST /telegram-auth/complete` gets a valid session. That is an auth bypass and
// must never be exposed on a hosted environment. Supported Telegram auth is the
// Login Widget (`POST /auth/log-in/telegram`) and the Mini App initData flow
// (`POST /auth/log-in/telegram-miniapp`) — both verified server-side.
//
// Fail closed: only register these pages for LOCAL development, and only when
// explicitly opted in. Prod/staging (and any env without the opt-in) never load
// them. Full removal / secure rebuild is tracked separately.
const insecureTelegramLoginPagesEnabled =
  process.env.APP_ENV !== 'production' &&
  process.env.NODE_ENV !== 'production' &&
  process.env.TELEGRAM_INSECURE_LOGIN_PAGES === 'true';

@Module({
  imports: [
    DataAccessModule,
    CacheModule.register(),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
    ]),
    TelegrafModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        token: configService.get<string>('TELEGRAM_BOT_TOKEN'),
      }),
      inject: [ConfigService],
    }),
    UserModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET'),
        signOptions: { expiresIn: '1d' },
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: insecureTelegramLoginPagesEnabled
    ? [TelegramAuthController]
    : [],
  providers: [
    TelegramBotService,
    TelegramBotUpdate,
    // #6399 Part 10: the login's member read, behind the data-access layer.
    TELEGRAM_MEMBER_PORT_PROVIDER,
  ],
  exports: [TelegramBotService],
})
export class TelegramBotModule {}
