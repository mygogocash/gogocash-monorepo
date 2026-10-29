import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import axios from 'axios';
import {
  impactActionCurrency,
  mapImpactActionToConversionPayload,
} from './impact.mappers';

/** Impact Partner API host (Partner API reference v16, production server). */
const IMPACT_API_BASE = 'https://api.impact.com';
const IMPACT_TIMEOUT_MS = 20_000;
/** Orders asked for per page; the API default is 1,000 and may differ. */
const IMPACT_ACTIONS_PAGE_SIZE = 500;
/** StartDate and EndDate may be at most 45 days apart (Actions list). */
const IMPACT_MAX_WINDOW_MS = 45 * 24 * 60 * 60 * 1000;
/** Contracts asked for per page (160 active contracts in the 6 Sep export). */
const IMPACT_CONTRACTS_PAGE_SIZE = 1000;
/** Contract pages one refresh reads at most. */
const IMPACT_CONTRACTS_MAX_PAGES = 5;
/**
 * The Partner API version asked for: conditional payout groups are returned
 * only from IrVersion 15 (Partner API reference v16), and the refresh must see
 * them to skip such a contract.
 */
const IMPACT_IR_VERSION = 16;

type ImpactContractsPage = { Contracts?: unknown; '@numpages'?: unknown };

type ImpactActionsPage = { Actions?: unknown; '@numpages'?: unknown };

/**
 * What one Impact month read left out (#3111). `droppedNoCurrency` counts the
 * Actions Impact sent without a currency: a count, never their ids or amounts.
 */
export type ImpactReadReport = { droppedNoCurrency: number };

/** ISO-8601 to the second, the date-time form the Partner API documents. */
function isoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * The page count Impact declares in `@numpages` (a string in its JSON), or
 * null when the response declares none that is a positive whole number.
 */
function declaredPageCount(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const count = Number(value);
  return Number.isInteger(count) && count >= 1 ? count : null;
}

/**
 * #3111: reads from the Impact Partner API with the account's own
 * credentials (HTTP Basic: Account SID and Auth Token), asking for JSON
 * because the API answers XML by default. The nightly order re-read uses
 * it, and the refresh-only catalogue sync reads contracts through it (#3111
 * slice 3).
 *
 * Leak-safe: a failure carries a code and the upstream status only, never the
 * URL (it holds the Account SID), a header or the token.
 */
@Injectable()
export class ImpactService {
  private readonly logger = new Logger(ImpactService.name);

  private credentials(): { sid: string; token: string } {
    const sid = process.env.IMPACT_ACCOUNT_SID?.trim() ?? '';
    const token = process.env.IMPACT_AUTH_TOKEN?.trim() ?? '';
    if (!sid || !token) {
      throw new ServiceUnavailableException({ code: 'IMPACT_NOT_CONFIGURED' });
    }
    return { sid, token };
  }

  private async getActionsPage(
    params: Record<string, string | number>,
  ): Promise<ImpactActionsPage> {
    const { sid, token } = this.credentials();
    let data: unknown;
    try {
      const res = await axios.get<unknown>(
        `${IMPACT_API_BASE}/Mediapartners/${encodeURIComponent(sid)}/Actions`,
        {
          params,
          auth: { username: sid, password: token },
          headers: { Accept: 'application/json' },
          timeout: IMPACT_TIMEOUT_MS,
        },
      );
      data = res.data;
    } catch (error) {
      const status =
        (error as { response?: { status?: number } })?.response?.status ?? 0;
      throw new BadGatewayException({
        code: 'IMPACT_UPSTREAM_ERROR',
        upstreamStatusCode: status,
      });
    }
    // The documented body is an object holding an `Actions` array. Anything
    // else (an XML string, an error page) is a failed read, never "no orders".
    if (
      !data ||
      typeof data !== 'object' ||
      !Array.isArray((data as ImpactActionsPage).Actions)
    ) {
      throw new BadGatewayException({ code: 'IMPACT_UNEXPECTED_RESPONSE' });
    }
    return data as ImpactActionsPage;
  }

  private async getContractsPage(page: number): Promise<ImpactContractsPage> {
    const { sid, token } = this.credentials();
    let data: unknown;
    try {
      const res = await axios.get<unknown>(
        `${IMPACT_API_BASE}/Mediapartners/${encodeURIComponent(sid)}/Contracts`,
        {
          params: {
            Page: page,
            PageSize: IMPACT_CONTRACTS_PAGE_SIZE,
            IrVersion: IMPACT_IR_VERSION,
          },
          auth: { username: sid, password: token },
          headers: { Accept: 'application/json' },
          timeout: IMPACT_TIMEOUT_MS,
        },
      );
      data = res.data;
    } catch (error) {
      const status =
        (error as { response?: { status?: number } })?.response?.status ?? 0;
      throw new BadGatewayException({
        code: 'IMPACT_UPSTREAM_ERROR',
        upstreamStatusCode: status,
      });
    }
    // The documented body is an object holding a `Contracts` array. Anything
    // else is a failed read, never "no contracts".
    if (
      !data ||
      typeof data !== 'object' ||
      !Array.isArray((data as ImpactContractsPage).Contracts)
    ) {
      throw new BadGatewayException({ code: 'IMPACT_UNEXPECTED_RESPONSE' });
    }
    return data as ImpactContractsPage;
  }

  /**
   * #3111: the Impact orders last updated between `startDate` and `endDate`
   * (YYYY-MM-DD, whole UTC days), mapped for the authoritative ingest. The
   * nightly re-read asks month by month over its 4-month window. Reading by
   * last update means an order approved or reversed in the window is read
   * again; an order with no change since is already as stored. The window
   * never ends in the future.
   *
   * `options.maxPages` caps the pages read: when Impact still has more, this
   * throws `IMPACT_CONVERSIONS_PAGE_CAP` and returns nothing, so a capped
   * month is a failed month, never a silent partial one.
   *
   * Paging follows the page count Impact declares (`@numpages`); a short page
   * ends the month only when no count is given. An Action with no Currency is
   * not mapped, and a month where every Action lacks one throws
   * `IMPACT_ACTION_NO_CURRENCY`. Each such Action is counted in `options.report`
   * and in a warn line (count only), however the month ends.
   */
  async getConversions(
    startDate: string,
    endDate: string,
    options: { maxPages?: number; report?: ImpactReadReport } = {},
  ): Promise<Record<string, unknown>[]> {
    const start = new Date(`${startDate}T00:00:00Z`);
    const lastSecond = new Date(`${endDate}T23:59:59Z`);
    const end = lastSecond.getTime() > Date.now() ? new Date() : lastSecond;
    if (
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      end.getTime() < start.getTime() ||
      end.getTime() - start.getTime() > IMPACT_MAX_WINDOW_MS
    ) {
      throw new Error('IMPACT_CONVERSIONS_BAD_WINDOW');
    }
    const all: Record<string, unknown>[] = [];
    let actionsRead = 0;
    let actionsWithoutCurrency = 0;
    try {
      for (let page = 1; ; page += 1) {
        if (options.maxPages !== undefined && page > options.maxPages) {
          throw new Error('IMPACT_CONVERSIONS_PAGE_CAP');
        }
        const data = await this.getActionsPage({
          StartDate: isoSeconds(start),
          EndDate: isoSeconds(end),
          Page: page,
          PageSize: IMPACT_ACTIONS_PAGE_SIZE,
        });
        const rows = data.Actions as unknown[];
        for (const row of rows) {
          if (!row || typeof row !== 'object') continue;
          const action = row as Record<string, unknown>;
          actionsRead += 1;
          if (!impactActionCurrency(action)) actionsWithoutCurrency += 1;
          const mapped = mapImpactActionToConversionPayload(action);
          if (mapped) all.push(mapped);
        }
        // A short page is not the last one while Impact declares more pages.
        const declaredPages = declaredPageCount(data['@numpages']);
        if (declaredPages !== null) {
          if (page >= declaredPages) break;
        } else if (rows.length < IMPACT_ACTIONS_PAGE_SIZE) {
          break;
        }
      }
      if (actionsRead > 0 && actionsWithoutCurrency === actionsRead) {
        throw new Error('IMPACT_ACTION_NO_CURRENCY');
      }
    } finally {
      // Count only: the warn names the month and how many Actions were dropped,
      // never their ids or amounts. It runs however the month ends.
      if (actionsWithoutCurrency > 0) {
        this.logger.warn(
          `impact_actions_dropped_no_currency month=${startDate.slice(0, 7)} count=${actionsWithoutCurrency}`,
        );
      }
      if (options.report) {
        options.report.droppedNoCurrency += actionsWithoutCurrency;
      }
    }
    return all;
  }

  /**
   * #3111 slice 3: every ACTIVE contract of the account (the list's default
   * when no Status is sent), for the refresh-only catalogue sync. Paging
   * follows the page count Impact declares (`@numpages`). A full page with no
   * declared count throws `IMPACT_CONTRACTS_PAGING_UNKNOWN`, and more pages
   * than `maxPages` throws `IMPACT_CONTRACTS_PAGE_CAP`: either way nothing is
   * returned, so a partial list never reads as the whole one.
   */
  async getActiveContracts(
    options: { maxPages?: number } = {},
  ): Promise<Record<string, unknown>[]> {
    const maxPages = options.maxPages ?? IMPACT_CONTRACTS_MAX_PAGES;
    const all: Record<string, unknown>[] = [];
    for (let page = 1; ; page += 1) {
      const data = await this.getContractsPage(page);
      const rows = data.Contracts as unknown[];
      for (const row of rows) {
        if (row && typeof row === 'object' && !Array.isArray(row)) {
          all.push(row as Record<string, unknown>);
        }
      }
      const declaredPages = declaredPageCount(data['@numpages']);
      if (declaredPages === null) {
        if (rows.length >= IMPACT_CONTRACTS_PAGE_SIZE) {
          throw new Error('IMPACT_CONTRACTS_PAGING_UNKNOWN');
        }
        break;
      }
      if (page >= declaredPages) break;
      if (page >= maxPages) throw new Error('IMPACT_CONTRACTS_PAGE_CAP');
    }
    return all;
  }
}
