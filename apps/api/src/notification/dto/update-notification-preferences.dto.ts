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
}
