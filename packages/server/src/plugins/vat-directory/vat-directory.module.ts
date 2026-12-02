import { Module } from '@nestjs/common';
import { OrganizationModule } from '../../organization/organization.module';
import { PluginsModule } from '../plugins.module';
import { VatDirectoryController } from './vat-directory.controller';

/**
 * The read-only VAT directory endpoint. It needs the ORGANIZATION (whose
 * country selects the active plugin) and the plugin loader — no ledger access,
 * no writes, no rate table of its own.
 *
 * Accounts are NOT exposed here: the authoritative persisted chart stays on the
 * existing GET /api/accounts routes (kernel migrations own the rows; a country
 * plugin references codes, it does not add accounts).
 */
@Module({
  imports: [OrganizationModule, PluginsModule],
  controllers: [VatDirectoryController],
})
export class VatDirectoryModule {}
