import { useQuery } from '@tanstack/react-query';
import { getAccount, getAccounts, getVatCodes } from './api';

/**
 * Read-only reference reads. Keys are local to these routes (no other screen
 * shares them), and nothing polls: a directory changes when the server changes
 * it, not while an operator reads it.
 */
export const referenceKeys = {
  accounts: ['reference', 'accounts'] as const,
  account: (code: string) => ['reference', 'accounts', code] as const,
  /** The requested DAY is part of the key: a new date is a new read, never a
   *  stale answer relabelled with the new date. */
  vatCodes: (on: string) => ['reference', 'vat-codes', on] as const,
};

export const useAccounts = () =>
  useQuery({ queryKey: referenceKeys.accounts, queryFn: getAccounts });

export const useAccount = (code: string) =>
  useQuery({
    queryKey: referenceKeys.account(code),
    queryFn: () => getAccount(code),
    enabled: code !== '',
  });

export const useVatCodes = (on: string) =>
  useQuery({
    queryKey: referenceKeys.vatCodes(on),
    queryFn: () => getVatCodes(on),
  });
