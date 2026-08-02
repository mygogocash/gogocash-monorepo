import { CanActivate, ForbiddenException, Injectable } from '@nestjs/common';

export const MYCASHBACK_LINKING_CLOSED_MESSAGE =
  'New MyCashBack account linking is closed from 2 August 2026.';

@Injectable()
export class MyCashbackLinkingClosedGuard implements CanActivate {
  canActivate(): never {
    throw new ForbiddenException(MYCASHBACK_LINKING_CLOSED_MESSAGE);
  }
}
