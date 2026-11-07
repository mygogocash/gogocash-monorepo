import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EmailService } from './email.service';
import { BrandedEmailRenderer } from './branded-email.renderer';
import { RESEND_CLIENT, resendClientProvider } from './resend.provider';

@Module({
  imports: [ConfigModule],
  providers: [resendClientProvider, EmailService, BrandedEmailRenderer],
  // Export both so consuming modules can send (EmailService) and build branded
  // bodies (BrandedEmailRenderer). The client itself is exported for the Resend
  // webhook's signature check (#5724 slice 3.1), never for sending.
  exports: [EmailService, BrandedEmailRenderer, RESEND_CLIENT],
})
export class EmailModule {}
