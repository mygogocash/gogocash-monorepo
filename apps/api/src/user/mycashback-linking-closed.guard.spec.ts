import { ForbiddenException } from '@nestjs/common';
import {
  MYCASHBACK_LINKING_CLOSED_MESSAGE,
  MyCashbackLinkingClosedGuard,
} from './mycashback-linking-closed.guard';

describe('MyCashbackLinkingClosedGuard', () => {
  it('always returns the permanent transition 403 before request validation', () => {
    const guard = new MyCashbackLinkingClosedGuard();

    expect(() => guard.canActivate()).toThrow(
      new ForbiddenException(MYCASHBACK_LINKING_CLOSED_MESSAGE),
    );
  });
});
