import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { PluginLoader } from '../plugin-loader.service';
import { OrganizationService } from '../../organization/organization.service';
import type {
  VatCodeDirection,
  VatCodeLifecycle,
  VatCodeOwner,
  VatRateBasis,
  VatDirectoryCapabilities,
} from '../vat-directory.types';

/**
 * What one code says on the requested day. The directory supplies the
 * description; `rate.value` comes ONLY from `plugin.getVatRate(code, asOf)`
 * and `return_rows` ONLY from `plugin.classifyKmd(code)` — the kernel neither
 * holds a rate table nor restates the form rows.
 */
export interface VatCodeResponse {
  code: string;
  label: string;
  direction: VatCodeDirection;
  purpose: string;
  lifecycle: VatCodeLifecycle;
  owner: VatCodeOwner;
  rate: { value: number; basis: VatRateBasis };
  return_rows: {
    outputBaseRow: number | null;
    outputSubRow: string | null;
    acquisitionRow: number | 'unresolved' | null;
    vdCode: string | null;
    review: string | null;
  };
}

export interface VatCodesResponse {
  plugin: {
    id: string;
    jurisdiction: string | null;
    statutory: boolean;
    note: string | null;
    capabilities: VatDirectoryCapabilities;
    rateHistory?: { from: string; through: string };
  };
  /** The day the rates answer for (YYYY-MM-DD). */
  as_of: string;
  codes: VatCodeResponse[];
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * A strict calendar day in years 0001–9999.
 *
 * Deliberately NOT a `Date.UTC` round-trip: `Date.UTC` maps years 0–99 into
 * 1900–1999, so `0001-01-01` would validate as 1901 (or be refused) — the
 * supported bound is stated instead (year 1 and up), and the proleptic
 * Gregorian leap rule is computed directly.
 */
function isCalendarDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (m === null) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return d <= (mo === 2 && leap ? 29 : DAYS_IN_MONTH[mo - 1]);
}

/** Today as a UTC calendar day — the directory's default "on". */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * The whole query string, validated for the one parameter this endpoint has.
 *
 * A nested attempt (`?on[x]=…`, `?on.x=…`) may reach Express as a literal key
 * rather than an object — either way it is not the `on` this route accepts,
 * so it is refused instead of silently falling back to today.
 */
export function parseOnQuery(query: Record<string, unknown>): string {
  const nested = Object.keys(query).find((key) => key !== 'on');
  if (nested !== undefined) {
    throw new BadRequestException(
      `Invalid "${nested}" parameter — "on" takes one calendar day as YYYY-MM-DD, and no other query parameters.`,
    );
  }
  return parseOn(query.on);
}

/**
 * `?on=` is optional; ABSENT (not blank) means today. Anything else — a blank
 * value, a repeated parameter (an array), a nested object, a non-string — is
 * a caller error, never a silent default: a request for a day the caller did
 * not get must not look answered.
 */
export function parseOn(on: unknown): string {
  if (on === undefined) return todayUtc();
  if (typeof on !== 'string' || on === '') {
    throw new BadRequestException(
      'Invalid "on" parameter — expected a single calendar day as YYYY-MM-DD.',
    );
  }
  if (!isCalendarDate(on)) {
    throw new BadRequestException(
      `Invalid "on" date "${on}" — expected a real calendar day as YYYY-MM-DD.`,
    );
  }
  return on;
}

/**
 * GET /api/vat-codes?on=YYYY-MM-DD — the plugin-owned VAT directory (ADR-0044,
 * packet 08a).
 *
 * READ ONLY and DESCRIPTIVE: it reports the active plugin's codes with the
 * rate that plugin's own `getVatRate` answers for the requested day. It does
 * not decide applicability, does not authorize assigning a code to a document,
 * and offers no way to create or change a code. `plugin.statutory: false`
 * marks the neutral fallback: its codes stay readable, explicitly non-
 * statutory, and make no jurisdiction claim.
 */
@ApiTags('vat-codes')
@Controller('api/vat-codes')
export class VatDirectoryController {
  constructor(
    private readonly organizationService: OrganizationService,
    private readonly pluginLoader: PluginLoader,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List the active country plugin’s VAT codes',
    description:
      'Descriptive directory of the codes the active plugin recognizes, with ' +
      'each rate read through the plugin for the requested (or current) day. ' +
      'Presence here does not authorize using a code on a document.',
  })
  @ApiQuery({
    name: 'on',
    required: false,
    description:
      'Calendar day the rates answer for (YYYY-MM-DD); defaults to today.',
  })
  async getVatCodes(
    @Query() query: Record<string, unknown>,
  ): Promise<VatCodesResponse> {
    const asOf = parseOnQuery(query);
    const org = await this.organizationService.getOrganization();
    const plugin = this.pluginLoader.resolve(org.country);
    const directory = plugin.getVatCodeDirectory();
    const coverage = directory.plugin.rateHistory;
    if (coverage && (asOf < coverage.from || asOf > coverage.through)) {
      throw new BadRequestException(
        `VAT directory rate history is available from ${coverage.from} through ${coverage.through}; the requested date ${asOf} is outside that coverage.`,
      );
    }
    return {
      plugin: directory.plugin,
      as_of: asOf,
      codes: directory.codes.map((code) => ({
        code: code.code,
        label: code.label,
        direction: code.direction,
        purpose: code.purpose,
        lifecycle: code.lifecycle,
        owner: code.owner,
        rate: {
          value: plugin.getVatRate(code.code, asOf),
          basis: code.rateBasis,
        },
        return_rows: plugin.classifyKmd(code.code),
      })),
    };
  }
}
