import mongoose from 'mongoose';
import { BadRequestException } from '@nestjs/common';
import type { PipelineStage } from 'mongoose';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { USER_ADMIN_COLLECTION } from '../user-admin/schemas/user-admin.schema';

/**
 * #4178: the Given by filter (`given_by`) and the search box (`q`) of the
 * Rewards history (`GET /admin/rewards`), and its Given by list
 * (`GET /admin/rewards/givers`).
 *
 * `q` reaches Mongo only as escaped text, so every character matches itself
 * and it never works as a pattern or an operator. It is at most 100
 * characters, and every rewards read stops after REWARDS_READ_MAX_TIME_MS.
 */

/** Each rewards read stops after this long instead of scanning on. */
export const REWARDS_READ_MAX_TIME_MS = 5_000;

const REWARD_SEARCH_MAX = 100;
const ADMIN_ID_PATTERN = /^[a-f0-9]{24}$/i;
/** The Given by list is short (admins who gave a reward); bounded anyway. */
const MAX_GIVERS = 200;

/** One admin in the Given by list: the account ID and its username. */
export type RewardGiver = { id: string; name: string };

/**
 * C0 controls, DEL and the C1 range. Mongo refuses a NUL in a pattern with a
 * server error, so a search holding one is a 400 instead. A code-point scan,
 * as in `point/admin-point-grant.ts`, because a regex over control
 * characters trips `no-control-regex`.
 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** `given_by`: the 24-character ID of the admin who gave the reward. */
export function optionalGiverId(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  const id = typeof value === 'string' ? value.trim() : '';
  if (!ADMIN_ID_PATTERN.test(id)) {
    throw new BadRequestException('given_by must be a 24-character admin ID');
  }
  // Stored lowercase: the session subject is the account's _id.
  return id.toLowerCase();
}

/**
 * `q`: trimmed, at most 100 characters, no control characters. Returned
 * escaped, so every character matches itself. A blank search is no search.
 */
export function optionalSearchPattern(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new BadRequestException('q must be text');
  }
  const text = value.trim();
  if (!text) return undefined;
  if (text.length > REWARD_SEARCH_MAX) {
    throw new BadRequestException(
      `q must be at most ${REWARD_SEARCH_MAX} characters`,
    );
  }
  if (hasControlCharacter(text)) {
    throw new BadRequestException('q must not contain control characters');
  }
  return escapeRegexLiteral(text);
}

/**
 * The search box: part of the member's username, the member ID, the reason or
 * the reference, ignoring case. The caller places it after the geo scope, so
 * a member outside the admin's markets is never found, not even by a whole
 * member ID.
 */
export function rewardSearchStage(pattern: string): PipelineStage {
  const like = mongoose.trusted({ $regex: pattern, $options: 'i' });
  const match: Record<string, unknown> = {
    $or: [
      { 'member.username': like },
      { reason: like },
      { reference: like },
      {
        $expr: {
          $regexMatch: {
            input: mongoose.trusted({
              $convert: {
                input: '$user_id',
                to: 'string',
                onError: '',
                onNull: '',
              },
            }),
            regex: pattern,
            options: 'i',
          },
        },
      },
    ],
  };
  return mongoose.trusted({ $match: match });
}

/**
 * The stages that turn the reward rows' admin IDs into the Given by list: one
 * row per ID that still has an admin account, sorted by username. The account
 * read projects `username` only, so an email never leaves the database.
 */
export function rewardGiverStages(): PipelineStage[] {
  return [
    { $group: { _id: '$giver_id' } },
    {
      $match: {
        _id: mongoose.trusted({
          $regex: ADMIN_ID_PATTERN.source,
          $options: 'i',
        }),
      },
    },
    {
      $lookup: {
        from: USER_ADMIN_COLLECTION,
        let: {
          giver: mongoose.trusted({
            $convert: {
              input: '$_id',
              to: 'objectId',
              onError: null,
              onNull: null,
            },
          }),
        },
        pipeline: [
          { $match: { $expr: { $eq: ['$_id', '$$giver'] } } },
          { $project: { _id: 0, username: 1 } },
        ],
        as: 'admin',
      },
    },
    { $unwind: '$admin' },
    {
      $project: {
        _id: 0,
        id: mongoose.trusted({ $toLower: '$_id' }),
        username: '$admin.username',
      },
    },
    { $sort: { username: 1, id: 1 } },
    { $limit: MAX_GIVERS },
  ];
}

/**
 * Rows of `rewardGiverStages` as the Given by list. Invites take the username
 * from the email's local part (`user-admin-service.ts`); a username saved as a
 * whole email shows only that part, so the list never shows an email.
 */
export function rewardGiversFrom(
  rows: ReadonlyArray<{ id?: unknown; username?: unknown }>,
): RewardGiver[] {
  return rows.flatMap((row) => {
    const name =
      typeof row.username === 'string'
        ? row.username.split('@', 1)[0].trim()
        : '';
    return typeof row.id === 'string' && name ? [{ id: row.id, name }] : [];
  });
}
