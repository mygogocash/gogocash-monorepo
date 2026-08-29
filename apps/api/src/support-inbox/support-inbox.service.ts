import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';

import { MissionOrder } from '../offer/schemas/missing-order.schema';
import { User } from '../user/schemas/user.schema';
import { Conversion } from '../withdraw/schemas/conversion.schema';

import {
  SupportMessage,
  type SupportMessageDocument,
} from './schemas/support-message.schema';
import {
  SupportThread,
  type SupportChannel,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import {
  isMessengerWindowOpen,
  messengerWindowEndsAt,
  pushLineText,
  sendMessengerText,
  type SupportHttpPost,
} from './support-provider-client';
import {
  SupportWebhookSignatureError,
  verifyFacebookMessengerSignature,
  verifyLineMessagingSignature,
} from './support-webhook-signature';

const BODY_MAX = 5000;

function clipBody(value: string): string {
  return value.slice(0, BODY_MAX);
}

export type SupportInboxEnv = {
  lineChannelSecret: string;
  lineChannelToken: string;
  facebookVerifyToken: string;
  facebookAppSecret: string;
  facebookPageAccessToken: string;
};

@Injectable()
export class SupportInboxService {
  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(SupportMessage.name)
    private readonly messages: Model<SupportMessageDocument>,
    @InjectModel(User.name)
    private readonly users: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversions: Model<Conversion>,
    @InjectModel(MissionOrder.name)
    private readonly missingOrders: Model<MissionOrder>,
  ) {}

  private env(): SupportInboxEnv {
    return {
      lineChannelSecret: process.env.LINE_MESSAGING_CHANNEL_SECRET ?? '',
      lineChannelToken: process.env.LINE_MESSAGING_CHANNEL_TOKEN ?? '',
      facebookVerifyToken: process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN ?? '',
      facebookAppSecret: process.env.FACEBOOK_MESSENGER_APP_SECRET ?? '',
      facebookPageAccessToken: process.env.FACEBOOK_PAGE_ACCESS_TOKEN ?? '',
    };
  }

  facebookVerifyChallenge(input: {
    mode?: string;
    token?: string;
    challenge?: string;
  }): string {
    const expected = this.env().facebookVerifyToken.trim();
    if (!expected) {
      throw new ServiceUnavailableException(
        'Facebook Messenger is not configured.',
      );
    }
    if (input.mode !== 'subscribe' || input.token !== expected) {
      throw new ForbiddenException('Facebook Messenger verify failed.');
    }
    if (!input.challenge) {
      throw new BadRequestException('Facebook Messenger challenge is missing.');
    }
    return input.challenge;
  }

  async ingestLineWebhook(input: {
    rawBody: Buffer;
    signature?: string;
    payload: unknown;
  }): Promise<{ accepted: number }> {
    const secret = this.env().lineChannelSecret;
    try {
      verifyLineMessagingSignature({
        rawBody: input.rawBody,
        secret,
        signature: input.signature ?? '',
      });
    } catch (error) {
      if (error instanceof SupportWebhookSignatureError) {
        throw new UnauthorizedException('Invalid LINE Messaging signature.');
      }
      throw error;
    }
    const events = extractLineEvents(input.payload);
    let accepted = 0;
    for (const event of events) {
      const stored = await this.storeInbound({
        channel: 'line_oa',
        channelUserId: event.userId,
        providerMessageId: event.messageId,
        body: event.text,
        inboundAt: event.at,
        messagingWindowEndsAt: null,
      });
      if (stored) accepted += 1;
    }
    return { accepted };
  }

  async ingestFacebookWebhook(input: {
    rawBody: Buffer;
    signature?: string;
    payload: unknown;
  }): Promise<{ accepted: number }> {
    const secret = this.env().facebookAppSecret;
    try {
      verifyFacebookMessengerSignature({
        rawBody: input.rawBody,
        secret,
        signature: input.signature ?? '',
      });
    } catch (error) {
      if (error instanceof SupportWebhookSignatureError) {
        throw new UnauthorizedException('Invalid Messenger signature.');
      }
      throw error;
    }
    const events = extractMessengerEvents(input.payload);
    let accepted = 0;
    for (const event of events) {
      if (event.direction === 'outbound') {
        await this.storeOutboundEcho({
          channel: 'messenger',
          channelUserId: event.userId,
          providerMessageId: event.messageId,
          body: event.text,
          at: event.at,
        });
        continue;
      }
      const stored = await this.storeInbound({
        channel: 'messenger',
        channelUserId: event.userId,
        providerMessageId: event.messageId,
        body: event.text,
        inboundAt: event.at,
        messagingWindowEndsAt: messengerWindowEndsAt(event.at),
      });
      if (stored) accepted += 1;
    }
    return { accepted };
  }

  async listThreads(limit = 50) {
    const rows = await this.threads
      .find({})
      .sort({ last_inbound_at: -1 })
      .limit(Math.min(Math.max(limit, 1), 100))
      .lean();
    return rows.map((row) => this.serializeThread(row));
  }

  async getThread(threadId: string) {
    const thread = await this.requireThread(threadId);
    const messages = await this.messages
      .find({ thread_id: thread._id })
      .sort({ createdAt: 1 })
      .lean();
    return {
      thread: this.serializeThread(thread),
      messages: messages.map((row) => ({
        id: String(row._id),
        direction: row.direction,
        body: row.body,
        createdAt: row.createdAt,
        sentByAdminId: row.sent_by_admin_id,
      })),
      snapshot: await this.snapshotForThread(thread),
    };
  }

  async linkThread(threadId: string, userId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('userId is invalid.');
    }
    const user = await this.users.findById(userId).select({ _id: 1 }).lean();
    if (!user) {
      throw new NotFoundException('User not found.');
    }
    const thread = await this.requireThread(threadId);
    thread.gogocash_user_id = user._id as Types.ObjectId;
    thread.linked_how = 'admin';
    await thread.save();
    return this.getThread(threadId);
  }

  async sendReply(
    threadId: string,
    body: string,
    actor: { id: string },
    options?: { now?: Date; post?: SupportHttpPost },
  ) {
    const text = clipBody(body.trim());
    if (!text) {
      throw new BadRequestException('Reply body is required.');
    }
    const thread = await this.requireThread(threadId);
    const now = options?.now ?? new Date();
    if (
      thread.channel === 'messenger' &&
      !isMessengerWindowOpen(thread.last_inbound_at, now)
    ) {
      throw new ForbiddenException('Messenger 24-hour window has closed.');
    }
    if (thread.channel === 'line_oa') {
      await pushLineText({
        channelToken: this.env().lineChannelToken,
        to: thread.channel_user_id,
        text,
        post: options?.post,
      });
    } else {
      await sendMessengerText({
        pageAccessToken: this.env().facebookPageAccessToken,
        recipientId: thread.channel_user_id,
        text,
        post: options?.post,
      });
    }
    const providerMessageId = `out:${randomUUID()}`;
    await this.messages.create({
      thread_id: thread._id,
      channel: thread.channel,
      provider_message_id: providerMessageId,
      direction: 'outbound',
      body: text,
      sent_by_admin_id: actor.id,
    });
    thread.status = 'waiting_customer';
    await thread.save();
    return { ok: true as const, providerMessageId };
  }

  async gatherForUser(userId: string): Promise<{
    supportThreads: Record<string, unknown>[];
    supportMessages: Record<string, unknown>[];
  }> {
    if (!Types.ObjectId.isValid(userId)) {
      return { supportThreads: [], supportMessages: [] };
    }
    const oid = new Types.ObjectId(userId);
    const threads = await this.threads.find({ gogocash_user_id: oid }).lean();
    const ids = threads.map((row) => row._id);
    const messages = ids.length
      ? await this.messages.find({ thread_id: { $in: ids } }).lean()
      : [];
    return {
      supportThreads: threads.map((row) => ({
        channel: row.channel,
        status: row.status,
        lastInboundAt: row.last_inbound_at,
      })),
      supportMessages: messages.map((row) => ({
        direction: row.direction,
        body: row.body,
        createdAt: row.createdAt,
      })),
    };
  }

  async deleteForUser(userId: string): Promise<void> {
    if (!Types.ObjectId.isValid(userId)) return;
    const oid = new Types.ObjectId(userId);
    const threads = await this.threads
      .find({ gogocash_user_id: oid })
      .select({ _id: 1 })
      .lean();
    const ids = threads.map((row) => row._id);
    if (ids.length === 0) return;
    await this.messages.deleteMany({ thread_id: { $in: ids } });
    await this.threads.deleteMany({ _id: { $in: ids } });
  }

  private async requireThread(
    threadId: string,
  ): Promise<SupportThreadDocument> {
    if (!Types.ObjectId.isValid(threadId)) {
      throw new NotFoundException('Support thread not found.');
    }
    const thread = await this.threads.findById(threadId);
    if (!thread) {
      throw new NotFoundException('Support thread not found.');
    }
    return thread;
  }

  private serializeThread(row: {
    _id: Types.ObjectId;
    channel: SupportChannel;
    channel_user_id: string;
    gogocash_user_id?: Types.ObjectId | null;
    linked_how?: string | null;
    status: string;
    last_inbound_at: Date;
    messaging_window_ends_at?: Date | null;
  }) {
    return {
      id: String(row._id),
      channel: row.channel,
      channelUserId: row.channel_user_id,
      gogocashUserId: row.gogocash_user_id
        ? String(row.gogocash_user_id)
        : null,
      linked: Boolean(row.gogocash_user_id),
      linkedHow: row.linked_how ?? null,
      status: row.status,
      lastInboundAt: row.last_inbound_at,
      messagingWindowEndsAt: row.messaging_window_ends_at ?? null,
    };
  }

  private async snapshotForThread(thread: SupportThreadDocument): Promise<{
    linked: boolean;
    country: string | null;
    lastConversion: { status: string; at: Date | null } | null;
    openMissingOrders: number;
  }> {
    const userId = thread.gogocash_user_id;
    if (!userId) {
      return {
        linked: false,
        country: null,
        lastConversion: null,
        openMissingOrders: 0,
      };
    }
    const [user, lastConversion, openMissingOrders] = await Promise.all([
      this.users.findById(userId).select({ country: 1 }).lean(),
      this.conversions
        .findOne({ user_id: userId })
        .sort({ datetime_conversion: -1, createdAt: -1 })
        .select({ conversion_status: 1, datetime_conversion: 1 })
        .lean(),
      this.missingOrders.countDocuments({
        user_id: userId,
        status: { $in: ['pending', 'under_review'] },
      }),
    ]);
    return {
      linked: true,
      country:
        typeof user?.country === 'string' && user.country.trim()
          ? user.country.trim().toUpperCase()
          : null,
      lastConversion: lastConversion
        ? {
            status: String(lastConversion.conversion_status ?? ''),
            at:
              lastConversion.datetime_conversion instanceof Date
                ? lastConversion.datetime_conversion
                : lastConversion.datetime_conversion
                  ? new Date(String(lastConversion.datetime_conversion))
                  : null,
          }
        : null,
      openMissingOrders,
    };
  }

  private async tryAutoLink(thread: SupportThreadDocument): Promise<void> {
    if (thread.gogocash_user_id) return;
    if (thread.channel !== 'line_oa') return;
    const user = await this.users
      .findOne({ id_line: thread.channel_user_id })
      .select({ _id: 1 })
      .lean();
    if (!user) return;
    thread.gogocash_user_id = user._id as Types.ObjectId;
    thread.linked_how = 'id_line';
    await thread.save();
  }

  private async storeInbound(input: {
    channel: SupportChannel;
    channelUserId: string;
    providerMessageId: string;
    body: string;
    inboundAt: Date;
    messagingWindowEndsAt: Date | null;
  }): Promise<boolean> {
    const existing = await this.messages.findOne({
      channel: input.channel,
      provider_message_id: input.providerMessageId,
    });
    if (existing) return false;

    const thread = await this.threads.findOneAndUpdate(
      { channel: input.channel, channel_user_id: input.channelUserId },
      {
        $set: {
          last_inbound_at: input.inboundAt,
          messaging_window_ends_at: input.messagingWindowEndsAt,
          status: 'open',
        },
        $setOnInsert: {
          channel: input.channel,
          channel_user_id: input.channelUserId,
          gogocash_user_id: null,
          linked_how: null,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    try {
      await this.messages.create({
        thread_id: thread._id,
        channel: input.channel,
        provider_message_id: input.providerMessageId,
        direction: 'inbound',
        body: clipBody(input.body),
        sent_by_admin_id: null,
      });
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
    await this.tryAutoLink(thread);
    return true;
  }

  private async storeOutboundEcho(input: {
    channel: SupportChannel;
    channelUserId: string;
    providerMessageId: string;
    body: string;
    at: Date;
  }): Promise<void> {
    const thread = await this.threads.findOne({
      channel: input.channel,
      channel_user_id: input.channelUserId,
    });
    if (!thread) return;
    try {
      await this.messages.create({
        thread_id: thread._id,
        channel: input.channel,
        provider_message_id: input.providerMessageId,
        direction: 'outbound',
        body: clipBody(input.body),
        sent_by_admin_id: null,
      });
    } catch (error) {
      if (isDuplicateKey(error)) return;
      throw error;
    }
  }
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}

function extractLineEvents(payload: unknown): Array<{
  userId: string;
  messageId: string;
  text: string;
  at: Date;
}> {
  if (!payload || typeof payload !== 'object') return [];
  const events = (payload as { events?: unknown }).events;
  if (!Array.isArray(events)) return [];
  const out: Array<{
    userId: string;
    messageId: string;
    text: string;
    at: Date;
  }> = [];
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    const rec = event as Record<string, unknown>;
    if (rec.type !== 'message') continue;
    const source = rec.source as { userId?: string } | undefined;
    const message = rec.message as
      { id?: string; type?: string; text?: string } | undefined;
    if (!source?.userId || message?.type !== 'text' || !message.id) continue;
    const text = typeof message.text === 'string' ? message.text : '';
    const ts =
      typeof rec.timestamp === 'number' ? new Date(rec.timestamp) : new Date();
    out.push({
      userId: source.userId,
      messageId: message.id,
      text,
      at: ts,
    });
  }
  return out;
}

function extractMessengerEvents(payload: unknown): Array<{
  userId: string;
  messageId: string;
  text: string;
  at: Date;
  direction: 'inbound' | 'outbound';
}> {
  if (!payload || typeof payload !== 'object') return [];
  const entries = (payload as { entry?: unknown }).entry;
  if (!Array.isArray(entries)) return [];
  const out: Array<{
    userId: string;
    messageId: string;
    text: string;
    at: Date;
    direction: 'inbound' | 'outbound';
  }> = [];
  for (const entry of entries) {
    const messaging = (entry as { messaging?: unknown })?.messaging;
    if (!Array.isArray(messaging)) continue;
    for (const item of messaging) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const message = rec.message as
        { mid?: string; text?: string; is_echo?: boolean } | undefined;
      if (!message?.mid) continue;
      const isEcho = Boolean(message.is_echo);
      const sender = rec.sender as { id?: string } | undefined;
      const recipient = rec.recipient as { id?: string } | undefined;
      const userId = isEcho ? recipient?.id : sender?.id;
      if (!userId) continue;
      const ts =
        typeof rec.timestamp === 'number'
          ? new Date(rec.timestamp)
          : new Date();
      out.push({
        userId,
        messageId: message.mid,
        text: typeof message.text === 'string' ? message.text : '',
        at: ts,
        direction: isEcho ? 'outbound' : 'inbound',
      });
    }
  }
  return out;
}
