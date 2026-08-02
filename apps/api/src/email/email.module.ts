import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EmailService } from './email.service';
import { BrandedEmailRenderer } from './branded-email.renderer';
import { resendClientProvider } from './resend.provider';

@Module({
  imports: [ConfigModule],
  providers: [resendClientProvider, EmailService, BrandedEmailRenderer],
  // Export both so consuming modules can send (EmailService) and build branded
  // bodies (BrandedEmailRenderer).
  exports: [EmailService, BrandedEmailRenderer],
})
export class EmailModule {}
