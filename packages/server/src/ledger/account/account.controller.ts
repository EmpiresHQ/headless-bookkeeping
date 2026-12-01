import { Controller, Get, Param, NotFoundException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam } from '@nestjs/swagger';
import { AccountService } from './account.service';
import { Account } from './types';

/**
 * The authoritative chart of accounts (ADR-0044).
 *
 * The rows are KERNEL-OWNED: every account comes from a kernel migration, and
 * no country plugin adds one — a plugin only REFERENCES account codes in its
 * category/treatment mappings. The chart also carries no activity or
 * selectability metadata, so this API deliberately invents none: it returns the
 * stored rows, and a referenced-but-unknown code is a 404.
 *
 * Read-only by design: changing the chart needs a separately designed,
 * validated backend operation (there is none in this packet).
 */
@ApiTags('accounts')
@Controller('api/accounts')
export class AccountController {
  constructor(private readonly accountService: AccountService) {}

  @Get()
  @ApiOperation({
    summary: 'List accounts',
    description: 'Return the chart of accounts.',
  })
  async getAccounts(): Promise<{ accounts: Account[] }> {
    return { accounts: await this.accountService.getAccounts() };
  }

  @Get(':code')
  @ApiOperation({
    summary: 'Get an account by code',
    description: 'Fetch a single account.',
  })
  @ApiParam({ name: 'code', description: 'Account code' })
  async getAccount(@Param('code') code: string): Promise<Account> {
    const account = await this.accountService.getAccountByCode(code);
    if (!account) {
      throw new NotFoundException(`Account '${code}' not found`);
    }
    return account;
  }
}
