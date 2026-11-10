import { ValidateIf, IsString } from 'class-validator';

/**
 * #5710 E7: `POST /admin/problem-reports`. Every field carries a type
 * decorator, so an array or a number sent for text is a 400, not a 500. The
 * size cap, the redaction re-check and the shape of the facts are the
 * service's: they answer with a code the admin can act on.
 */
export class SendProblemReportDto {
  @IsString()
  report: string;

  @IsString()
  route: string;

  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  error_code?: string | null;

  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  request_id?: string | null;

  /**
   * #5710 E4: the masked screenshot, a PNG data URL. Only its type is checked
   * here; the size cap and the bytes are the service's
   * (`checkProblemReportScreenshot`), so a refusal carries a code the admin
   * can act on, and the picture is never echoed back in a validation message.
   */
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  screenshot?: string | null;
}

/** `PUT /admin/problem-reports/email`: an address, or null to clear it. */
export class UpdateProblemReportEmailDto {
  @ValidateIf((_, value) => value !== null)
  @IsString()
  email: string | null;
}
