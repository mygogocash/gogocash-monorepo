import {
  Controller,
  Get,
  Optional,
  Put,
  Param,
  Query,
  Body,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import type { AdminV2TransactionsResponse } from '@gogocash/contracts';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AdminActivityService } from '../activity/admin-activity.service';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { RequirePermission } from '../permissions.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  TransactionsService,
  memberIdOfSearch,
  type ReadRow,
} from './transactions.service';
import {
  TransactionQueryDto,
  FlagTransactionDto,
} from './dto/transaction-query.dto';

/** What each Transactions read of a person writes, by how it found them. */
const PERSON_READS = {
  searched: {
    action: 'transaction.member_searched',
    byMemberId: 'Searched transactions by User ID',
    byOwnData: 'Searched transactions by a MyCashback phone or an account name',
  },
  exported: {
    action: 'transaction.member_exported',
    byMemberId: 'Exported transactions searched by User ID',
    byOwnData:
      'Exported transactions searched by a MyCashback phone or an account name',
  },
} as const;

/**
 * #5303, #5341: the one personal-data read entry a Transactions list read or
 * export writes, or null when its search finds no person. A whole User ID
 * names its member as the entity. A search whose returned rows are found by
 * part of a MyCashback phone sub (#5536: by a search that is more than a
 * piece of its `tmn.` prefix) or an account name names the people of those
 * rows as subjects (`personalDataMatchesOf`), and no one as the entity; past
 * the last page, where its count finds such a row, it names no one
 * (`countsPersonalData`, review round 2). Either way the entry keeps the
 * count the read answered (and on the list its page and size) and the kind
 * and length of the search: never the search, a phone number, a name or a
 * row.
 */
function personReadOf(
  read: keyof typeof PERSON_READS,
  search: string | undefined,
  memberId: string | null,
  personal: { subjectIds: string[] } | null,
  pagination: { total: number; page?: number; limit?: number },
): Parameters<typeof recordAdminRead>[2] | null {
  const { action, byMemberId, byOwnData } = PERSON_READS[read];
  if (memberId) {
    return {
      action,
      entity_type: 'user',
      entity_id: memberId,
      summary: byMemberId,
      // The id as the list read it, so `user_id:<id>` is also kind
      // `objectid`, length 24. The search text is never kept.
      search: memberId,
      // buildReadMetadata reads `pagination`; no row goes in the entry.
      result: { data: [], pagination },
    };
  }
  if (personal) {
    return {
      action,
      entity_type: 'user',
      summary: byOwnData,
      // Only the kind and length of the text are kept.
      search,
      // Each person as a row id, for `subject_ids`; no row goes in the entry.
      result: {
        data: personal.subjectIds.map((id) => ({ _id: id })),
        pagination,
      },
    };
  }
  return null;
}

/** #5423: what opening one row that holds a person's own data says it was. */
const RECORD_READ_SUMMARY = {
  conversion: 'Viewed a conversion with a MyCashback phone',
  withdrawal: 'Viewed a withdrawal with its account details',
} as const;

/**
 * #5423: the one personal-data read entry opening a transaction writes, when
 * its stored row holds a person's own data (`personalDataOfRecord`): every
 * person the row names as the subjects, with a count of one row and no
 * search. #5536 (founder decision, 4 Nov 2026, batch 4 item 14): its entity
 * is the record it opened, the conversion or the withdrawal, by the id it is
 * stored under, as the flag events name a row. So an entry whose row names
 * no one still says which record was read. Never a field of the row: no
 * phone, sub, account name, account number, bank or wallet.
 */
function recordReadOf(
  record: { _id: string; type: keyof typeof RECORD_READ_SUMMARY },
  people: { subjectIds: string[] },
): Parameters<typeof recordAdminRead>[2] {
  return {
    action: 'transaction.detail_viewed',
    entity_type: record.type,
    entity_id: record._id,
    summary: RECORD_READ_SUMMARY[record.type],
    // Each person as a row id, for `subject_ids`; no row goes in the entry.
    result: {
      data: people.subjectIds.map((id) => ({ _id: id })),
      pagination: { total: 1 },
    },
  };
}

@ApiTags('Admin Transactions')
@Controller('admin/transactions')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class TransactionsController {
  constructor(
    private readonly transactionsService: TransactionsService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  /**
   * #5341: only a search that is not a whole User ID can find a person by
   * their own data, so only such a search is checked. Review round 1: it is
   * checked against the rows the read returned, so it runs after the read.
   */
  private matchesByOwnData(
    search: string | undefined,
    memberId: string | null,
    rows: readonly ReadRow[],
  ): Promise<{ subjectIds: string[] } | null> {
    return search && !memberId
      ? this.transactionsService.personalDataMatchesOf(search, rows)
      : Promise.resolve(null);
  }

  /**
   * #5341 review round 2: the list's check. A page past the last one sends
   * no row, but its count still says how many rows the search finds. When
   * one of those rows is found by a person's own data (`countsPersonalData`,
   * over the list's own filter at the list's clock), the count is a
   * personal-data read: the entry keeps it and names no one, as no row was
   * sent. Any other page is checked by its rows.
   */
  private async listMatchesByOwnData(
    query: TransactionQueryDto,
    memberId: string | null,
    page: AdminV2TransactionsResponse,
    access: AdminGeoAccess,
    now: Date,
  ): Promise<{ subjectIds: string[] } | null> {
    if (page.data.length > 0 || page.meta.total === 0) {
      return this.matchesByOwnData(query.search, memberId, page.data);
    }
    const counted =
      Boolean(query.search) &&
      !memberId &&
      (await this.transactionsService.countsPersonalData(query, access, now));
    return counted ? { subjectIds: [] } : null;
  }

  /**
   * #5303 (founder decision, 2 Nov 2026): a search by a member's whole User ID
   * is a personal-data read, like opening the member's page. It writes one
   * access-log entry naming the admin and the member id, with the page, size
   * and count the list answered, the kind of search, and none of the rows.
   * The id may be bare or in its stored form, `user_id:<id>`; either is the
   * only way the list finds a member's rows by who they are. A failed read
   * writes nothing; if the entry cannot be written, the search fails.
   *
   * #5341 (founder decision, 3 Nov 2026): so is a search that returns rows
   * found by part of a MyCashback phone sub or an account name. It writes one
   * entry with the same action, naming the people of the returned rows found
   * that way, and no one else, never the search. Review round 2: so is such
   * a search past the last page, when its count finds a row that way; that
   * entry names no one. Other searches and plain list reads write none.
   * #5536: a search that is only a piece of the `tmn.` prefix every phone
   * sub starts with ("n", "T", ".") finds no buyer that way.
   */
  @Roles('viewer')
  @Get()
  async findAll(@Query() query: TransactionQueryDto, @Req() req?: Request) {
    const access = await this.resolveAccess(req);
    // One clock, so a count checked past the last page is read over the
    // window the list read (review round 2).
    const now = new Date();
    const result = await this.transactionsService.findAll(query, access, now);
    const memberId = memberIdOfSearch(query.search);
    const personal = await this.listMatchesByOwnData(
      query,
      memberId,
      result,
      access,
      now,
    );
    const entry = personReadOf(
      'searched',
      query.search,
      memberId,
      personal,
      result.meta,
    );
    if (entry) await recordAdminRead(this.adminActivity, req, entry);
    return result;
  }

  /**
   * Bulk financial-PII export — restrict to support+ (not read-only viewers).
   *
   * #5341 (founder decision, 3 Nov 2026): an export searched by a whole User
   * ID, or one whose rows are found by part of a MyCashback phone sub or an
   * account name, writes one personal-data read entry per file,
   * `transaction.member_exported`: the admin, the member or the people of
   * those rows in the file, and the number of rows in the file, never a row.
   * Any other export writes none. The entry is written after the file is
   * built and checked, and before it is sent: a failed read writes nothing,
   * and if the entry cannot be written nothing is sent.
   *
   * #5423: the file is members' transactions, so no browser or proxy may keep
   * it (`Cache-Control: no-store`, as the conversion and Platform activity
   * exports send).
   */
  @Roles('support')
  @Get('export')
  async exportCsv(
    @Query() query: TransactionQueryDto,
    @Res() res: Response,
    @Req() req?: Request,
  ) {
    const file = await this.transactionsService.exportCsv(
      query,
      await this.resolveAccess(req),
    );
    const memberId = memberIdOfSearch(query.search);
    const personal = await this.matchesByOwnData(
      query.search,
      memberId,
      file.rows,
    );
    const entry = personReadOf('exported', query.search, memberId, personal, {
      total: file.rowCount,
    });
    if (entry) await recordAdminRead(this.adminActivity, req, entry);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename=transactions.csv',
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.csv);
  }

  /**
   * One transaction, with its stored row as `raw`, in the admin's countries.
   *
   * #5423: a row that holds a person's own data (a MyCashback buyer's phone
   * sub, a withdrawal's payout account) is a personal-data read, like a list
   * or export of it (#5341). It writes one entry,
   * `transaction.detail_viewed` (`recordReadOf`), after the read and before
   * the answer: a read that fails writes nothing, and if who the row names
   * cannot be read, or the entry cannot be written, nothing is sent. Any
   * other row writes none.
   */
  @Roles('viewer')
  @Get(':id')
  async findOne(@Param('id') id: string, @Req() req?: Request) {
    const record = await this.transactionsService.findOne(
      id,
      await this.resolveAccess(req),
    );
    const people = await this.transactionsService.personalDataOfRecord(record);
    if (people) {
      await recordAdminRead(
        this.adminActivity,
        req,
        recordReadOf(record, people),
      );
    }
    return record;
  }

  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Put(':id/flag')
  async flagTransaction(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: FlagTransactionDto,
  ) {
    // #1714 — audit identity resolves from the guard's claims and fails closed,
    // so a legacy token with no stable subject cannot flag anonymously.
    const actor = requireAdminActor(req);
    return this.transactionsService.flagTransaction(
      id,
      dto.type,
      dto.flagged,
      dto.reason,
      actor,
      await this.resolveAccess(req),
    );
  }
}
