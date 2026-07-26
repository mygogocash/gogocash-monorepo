import {
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

export class AuthorizeLearnSsoDto {
  @IsString()
  @Length(16, 256)
  state: string;

  @IsString()
  @Length(43, 43)
  @Matches(BASE64URL_PATTERN)
  codeChallenge: string;

  @IsString()
  @MaxLength(2048)
  redirectUri: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{2}(?:-[A-Za-z0-9]{2,8})?$/)
  locale?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9-]{2,8}$/)
  region?: string;
}

export class ExchangeLearnSsoDto {
  @IsString()
  @Length(32, 256)
  @Matches(BASE64URL_PATTERN)
  code: string;

  @IsString()
  @Length(43, 128)
  @Matches(BASE64URL_PATTERN)
  codeVerifier: string;

  @IsString()
  @MaxLength(2048)
  redirectUri: string;
}

export class RevokeLearnSessionDto {
  @IsString()
  @MaxLength(2048)
  returnTo: string;
}

export class ConsumeLearnLogoutDto {
  @IsString()
  @Length(32, 256)
  @Matches(BASE64URL_PATTERN)
  state: string;

  @IsString()
  @MaxLength(2048)
  returnTo: string;
}
