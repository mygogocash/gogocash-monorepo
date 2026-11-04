import { ForbiddenException } from '@nestjs/common';

import {
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_SWITCH,
} from '@gogocash/contracts';

import {
  MemberMergeSwitchGuard,
  isMemberMergeEnabled,
} from './member-merge-switch';

/**
 * #4336 slice A, D9 (#4348): MEMBER_MERGE_ENABLED is off unless it is the
 * literal `1`, and it is read on every call (no restart, no cache).
 */
describe('MEMBER_MERGE_ENABLED (#4336)', () => {
  const saved = process.env.MEMBER_MERGE_ENABLED;
  afterEach(() => {
    if (saved === undefined) delete process.env.MEMBER_MERGE_ENABLED;
    else process.env.MEMBER_MERGE_ENABLED = saved;
  });

  it('is the variable the contract names', () => {
    expect(ADMIN_V2_MEMBER_MERGE_SWITCH).toBe('MEMBER_MERGE_ENABLED');
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['0', '0'],
    ['true', 'true'],
    ['TRUE', 'TRUE'],
    ['yes', 'yes'],
    ['a leading space', ' 1'],
    ['a trailing space', '1 '],
    ['11', '11'],
  ])('stays off when %s', (_name, value) => {
    if (value === undefined) delete process.env.MEMBER_MERGE_ENABLED;
    else process.env.MEMBER_MERGE_ENABLED = value;
    expect(isMemberMergeEnabled()).toBe(false);
    expect(() => new MemberMergeSwitchGuard().canActivate()).toThrow(
      new ForbiddenException(ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE),
    );
  });

  it('turns on only for the literal 1, and is read again on every call', () => {
    const guard = new MemberMergeSwitchGuard();
    process.env.MEMBER_MERGE_ENABLED = '1';
    expect(isMemberMergeEnabled()).toBe(true);
    expect(guard.canActivate()).toBe(true);
    delete process.env.MEMBER_MERGE_ENABLED;
    expect(isMemberMergeEnabled()).toBe(false);
    expect(() => guard.canActivate()).toThrow(ForbiddenException);
    process.env.MEMBER_MERGE_ENABLED = '1';
    expect(guard.canActivate()).toBe(true);
  });
});
