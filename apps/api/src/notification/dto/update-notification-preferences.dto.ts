import { IsBoolean, IsOptional } from 'class-validator';

/**
 * Channel toggles only. The subject is never in the body — it comes from the
 * verified token in the controller, so no caller can flip another member's
 * preferences.
 */
export class UpdateNotificationPreferencesDto {
  @IsOptional()
  @IsBoolean()
  email?: boolean;

  @IsOptional()
  @IsBoolean()
  line?: boolean;

  /**
   * Push opt-in. Accepted and stored ahead of the transport so the choice is
   * already on record when the device registry lands; the response reports the
   * channel as unavailable until then.
   */
  @IsOptional()
  @IsBoolean()
  push?: boolean;

  /**
   * Promotional "GoGoCash updates" consent, stored as
   * `marketing_in_app_enabled`. Service updates do not depend on it; only
   * promotional campaigns do.
   */
  @IsOptional()
  @IsBoolean()
  marketingInApp?: boolean;
}
