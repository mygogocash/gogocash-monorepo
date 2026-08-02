import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Length, Matches } from 'class-validator';

export class RequestMyCashbackEmailClaimDto {
  @ApiProperty({
    description:
      'The email registered with MyCashBack. The code is sent to this address, not to the address on the GoGoCash profile.',
    example: 'someone@example.com',
  })
  @IsString()
  @IsNotEmpty()
  email: string;
}

export class VerifyMyCashbackEmailClaimDto {
  @ApiProperty({ example: 'someone@example.com' })
  @IsString()
  @IsNotEmpty()
  email: string;

  @ApiProperty({
    description: 'The 6-digit code emailed to that address.',
    example: '123456',
  })
  @IsString()
  @Length(6, 6)
  // Digits only: the code is generated with randomInt(100000, 1000000).
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code: string;
}

export class ClaimMyCashbackByPhoneDto {
  @ApiProperty({
    description:
      'A Firebase ID token from a phone sign-in for the number registered with MyCashBack. Firebase sends the SMS; the API only checks the resulting claim.',
  })
  @IsString()
  @IsNotEmpty()
  idToken: string;
}
