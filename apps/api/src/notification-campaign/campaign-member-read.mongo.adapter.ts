import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';

import {
  CampaignMemberReadPort,
  type CampaignAudiencePageQuery,
  type CampaignAudienceQuery,
  type CampaignDeliverableEmailPageQuery,
  type CampaignEmailMemberPage,
  type CampaignEmailMemberRow,
  type CampaignMemberEmailRow,
  type CampaignMemberLocaleRow,
  type CampaignReachCounts,
  type CampaignReachQuery,
} from './campaign-member-read.port';
import {
  buildCampaignAudienceFilter,
  emailDeliverableUserMatch,
} from './notification-campaign-audience';

/**
 * `CampaignMemberReadPort` on MongoDB, the `users` collection (#6400
 * Part 24b). The user module owns the collection; this module reads it in
 * its own adapter (#6402 question 2, option A). Each query is the one the
 * service sent on main, call for call:
 * - `listAudiencePage` and `findEmailRows`:
 *   `CampaignOutboxConsumerService.readPage` and `.emailEligibleById`;
 * - `findLocale`: `CampaignUpdatesService.resolveLocale`;
 * - `listEmailMembersPage`: `AdminEmailsService.listMembers`;
 * - `countAudience`, `countReachable` and `listDeliverableEmailPage`:
 *   `NotificationCampaignService`'s three audience counts (the preview, the
 *   send and the due schedule), `.countReachable` and
 *   `.listDeliverableEmails` (Part 24c).
 */
@Injectable()
export class MongoCampaignMemberReadAdapter extends CampaignMemberReadPort {
  constructor(@InjectModel(User.name) private readonly userModel: Model<User>) {
    super();
  }

  async listAudiencePage({
    market,
    audience,
    cursorAfter,
    limit,
  }: CampaignAudiencePageQuery): Promise<Types.ObjectId[]> {
    const filter = buildCampaignAudienceFilter(market, audience);
    const cursor =
      cursorAfter && Types.ObjectId.isValid(cursorAfter)
        ? { _id: { $gt: new Types.ObjectId(cursorAfter) } }
        : {};

    const rows = (await this.userModel
      .find({ ...filter, ...cursor })
      .select({ _id: 1 })
      .sort({ _id: 1 })
      .limit(limit)
      .lean()) as unknown as { _id: Types.ObjectId }[];

    return (rows ?? []).map((row) => row._id);
  }

  async findEmailRows(
    ids: readonly Types.ObjectId[],
  ): Promise<CampaignMemberEmailRow[]> {
    const rows = (await this.userModel
      .find({
        _id: { $in: [...ids] },
        ...emailDeliverableUserMatch(),
      })
      .select({ email: 1, locale: 1 })
      .lean()) as CampaignMemberEmailRow[] | null;
    return rows ?? [];
  }

  async findLocale(
    userId: Types.ObjectId,
  ): Promise<CampaignMemberLocaleRow | null> {
    return (await this.userModel
      .findById(userId)
      .select({ locale: 1 })
      .lean()) as CampaignMemberLocaleRow | null;
  }

  async listEmailMembersPage({
    market,
    skip,
    limit,
  }: {
    market: string;
    skip: number;
    limit: number;
  }): Promise<CampaignEmailMemberPage> {
    const filter = {
      ...buildCampaignAudienceFilter(market, {}),
      ...emailDeliverableUserMatch(),
    };

    const [facet] = await this.userModel.aggregate<{
      total?: Array<{ count?: number }>;
      page?: CampaignEmailMemberRow[];
    }>([
      { $match: filter },
      {
        $lookup: {
          from: 'notificationpreferences',
          let: { userId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$user_id', '$$userId'] },
                    { $eq: ['$email_enabled', true] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'emailPreference',
        },
      },
      { $match: { 'emailPreference.0': { $exists: true } } },
      {
        $facet: {
          total: [{ $count: 'count' }],
          page: [
            { $sort: { _id: 1 } },
            { $skip: skip },
            { $limit: limit },
            {
              $project: {
                email: 1,
                market: 1,
                country: 1,
                membership_tier: 1,
              },
            },
          ],
        },
      },
    ]);

    return {
      total: Number(facet?.total?.[0]?.count ?? 0),
      page: facet?.page ?? [],
    };
  }

  async countAudience({
    market,
    audience,
  }: CampaignAudienceQuery): Promise<number> {
    return this.userModel.countDocuments(
      buildCampaignAudienceFilter(market, audience),
    );
  }

  async countReachable({
    market,
    audience,
    promotional,
    optOut,
  }: CampaignReachQuery): Promise<CampaignReachCounts> {
    const filter = buildCampaignAudienceFilter(market, audience);
    const preferenceLookup = (
      enabledField: 'push_enabled' | 'email_enabled',
    ) => ({
      $lookup: {
        from: 'notificationpreferences',
        let: { userId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$user_id', '$$userId'] },
                  { $eq: [`$${enabledField}`, true] },
                ],
              },
            },
          },
          { $limit: 1 },
        ],
        as: 'pref',
      },
    });

    const [facet] = await this.userModel.aggregate<{
      push?: Array<{ count?: number }>;
      email?: Array<{ count?: number }>;
      inbox_promo?: Array<{ count?: number }>;
    }>([
      { $match: filter },
      {
        $facet: {
          push: [
            preferenceLookup('push_enabled'),
            { $match: { 'pref.0': { $exists: true } } },
            {
              $lookup: {
                from: 'pushdevices',
                let: { userId: '$_id' },
                pipeline: [
                  { $match: { $expr: { $eq: ['$user_id', '$$userId'] } } },
                  { $limit: 1 },
                ],
                as: 'pushDevice',
              },
            },
            { $match: { 'pushDevice.0': { $exists: true } } },
            { $count: 'count' },
          ],
          email: [
            { $match: emailDeliverableUserMatch() },
            preferenceLookup('email_enabled'),
            { $match: { 'pref.0': { $exists: true } } },
            { $count: 'count' },
          ],
          ...(promotional
            ? {
                // opt_in: members who said yes. opt_out: members who said no.
                inbox_promo: [
                  {
                    $lookup: {
                      from: 'notificationpreferences',
                      let: { userId: '$_id' },
                      pipeline: [
                        {
                          $match: {
                            $expr: {
                              $and: [
                                { $eq: ['$user_id', '$$userId'] },
                                {
                                  $eq: ['$marketing_in_app_enabled', !optOut],
                                },
                              ],
                            },
                          },
                        },
                        { $limit: 1 },
                      ],
                      as: 'promoPref',
                    },
                  },
                  { $match: { 'promoPref.0': { $exists: true } } },
                  { $count: 'count' },
                ],
              }
            : {}),
        },
      },
    ]);

    return {
      push: Number(facet?.push?.[0]?.count ?? 0),
      email: Number(facet?.email?.[0]?.count ?? 0),
      inboxPromo: Number(facet?.inbox_promo?.[0]?.count ?? 0),
    };
  }

  async listDeliverableEmailPage({
    market,
    audience,
    cursorAfter,
    limit,
  }: CampaignDeliverableEmailPageQuery): Promise<CampaignEmailMemberRow[]> {
    const filter = buildCampaignAudienceFilter(market, audience);
    const after =
      cursorAfter && Types.ObjectId.isValid(cursorAfter)
        ? { _id: { $gt: new Types.ObjectId(cursorAfter) } }
        : {};

    const rows = await this.userModel.aggregate<CampaignEmailMemberRow>([
      { $match: { ...filter, ...emailDeliverableUserMatch(), ...after } },
      {
        $lookup: {
          from: 'notificationpreferences',
          let: { userId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$user_id', '$$userId'] },
                    { $eq: ['$email_enabled', true] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'emailPreference',
        },
      },
      { $match: { 'emailPreference.0': { $exists: true } } },
      { $sort: { _id: 1 } },
      { $limit: limit },
      {
        $project: {
          email: 1,
          market: 1,
          country: 1,
          membership_tier: 1,
        },
      },
    ]);
    return rows;
  }
}

/** The campaign member read port, on MongoDB, for a module's providers. */
export const CAMPAIGN_MEMBER_READ_PORT_PROVIDER: Provider = {
  provide: CampaignMemberReadPort,
  useClass: MongoCampaignMemberReadAdapter,
};
