import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { deleteEntity, type Entity } from '../api';
import { signedMoney } from '../lib/money';
import { useSheet } from '../lib/useSheet';
import {
  aliasesOf,
  classificationMemory,
  entityStats,
  identifierOf,
  invalidateEntities,
  ROLE_LABEL,
  ROLE_TONE,
  useEntityDetail,
} from '../queries/settings';
import { useExpenses, useInvoices } from '../queries/shared';
import { ScreenHeader } from '../shell/Headers';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { EmptyState, SkeletonRows } from '../ui/Feedback';
import { KeyValue, ListRow } from '../ui/List';
import { LoadError, RefetchError } from '../ui/LoadError';
import { toastErr, toastOk } from '../ui/toast';
import { AddAliasSheet } from './AddAliasSheet';
import { EditEntitySheet } from './EditEntitySheet';
import { usePendingOperation } from '../lib/pendingOperation';
import { useScreenEntry } from '../lib/screenEntry';

/** /settings/entities/:id — the counterparty's own card (packet 05a): its
 *  identity and tax facts, the books it already appears in, its aliases and
 *  the Edit/Delete actions, grouped in bounded white sections. */
/** Labels for entity.tax_status — 'unknown' (and a never-recorded NULL) reads
 *  as "Not recorded", never as "Consumer". */
const TAX_STATUS_LABEL: Record<string, string> = {
  taxable_business: 'Business (taxable person)',
  non_taxable: 'Consumer (non-taxable)',
  unknown: 'Not recorded',
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2">
        {title}
      </h2>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        {children}
      </div>
    </section>
  );
}

export function EntityScreen() {
  const { id: idParam } = useParams();
  const valid = idParam !== undefined && /^\d+$/.test(idParam);
  const id = valid ? Number(idParam) : 0;
  const entityQ = useEntityDetail(id, valid);
  // A new entry starts at its top with focus on the page title once the
  // record has settled (issue #357) — loading, error and detail alike.
  useScreenEntry(!valid || entityQ.data !== undefined || entityQ.isError);

  if (!valid) {
    return (
      <Frame>
        <EmptyState icon="❓" title="This counterparty does not exist" />
      </Frame>
    );
  }
  if (entityQ.isPending) {
    return (
      <Frame>
        <SkeletonRows count={4} />
      </Frame>
    );
  }
  if (entityQ.isError && entityQ.data === undefined) {
    return (
      <Frame>
        <LoadError
          message={
            entityQ.error instanceof Error ? entityQ.error.message : 'Failed'
          }
          onRetry={() => void entityQ.refetch()}
        />
      </Frame>
    );
  }
  return (
    <Frame>
      <RefetchError query={entityQ} />
      <EntityCard entity={entityQ.data} />
    </Frame>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto max-w-4xl pb-8">
      <ScreenHeader
        title="Counterparty"
        heading="Counterparty"
        backTo="/settings/entities"
      />
      {children}
    </div>
  );
}

function EntityCard({ entity }: { entity: Entity }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const edit = useSheet();
  const alias = useSheet();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const op = usePendingOperation('Entity');
  const deleting = op.pending;
  const expensesQ = useExpenses();
  const invoicesQ = useInvoices();

  const regKey = identifierOf(entity, 'registration_key');
  const email = identifierOf(entity, 'email');
  const tg = identifierOf(entity, 'tg_user_id');
  const aliases = aliasesOf(entity);
  // Bookings row (P04 dishonest-transient rule): the relevant shared list
  // (expenses for a supplier, invoices for a customer) must have SETTLED
  // before entityStats runs — otherwise the `?? []` fallback below renders
  // a transient "Expenses · 0 / −0.00 €" while the list is still pending.
  const bookingsListReady =
    entity.role === 'supplier'
      ? expensesQ.data !== undefined
      : entity.role === 'customer'
        ? invoicesQ.data !== undefined
        : true;
  const stats = bookingsListReady
    ? entityStats(expensesQ.data ?? [], invoicesQ.data ?? [], entity)
    : null;
  const memory =
    entity.role === 'supplier'
      ? classificationMemory(expensesQ.data ?? [], entity.id)
      : null;
  const isTeam = entity.role === 'employee' || entity.role === 'director';
  // A supplier/customer always has a tax-status fact to state; a team
  // member only when an identifier is recorded.
  const hasIdentity =
    regKey !== null ||
    email !== null ||
    tg !== null ||
    entity.role === 'supplier' ||
    entity.role === 'customer';

  const onDelete = () => {
    const { id, name } = entity;
    op.run(() => deleteEntity(id), {
      onSuccess: () => {
        toastOk(`Deleted — ${name}`);
        setDeleteOpen(false);
        navigate('/settings/entities');
        void invalidateEntities(qc);
      },
      onError: (e) => {
        // The server's 409 sentence is already human (Reality #5).
        toastErr(e instanceof Error ? e.message : String(e));
        setDeleteOpen(false);
      },
    });
  };

  const bookingsQuery = `counterparty=${entity.id}`;

  return (
    <>
      <header className="px-4 pb-3 pt-1 sm:px-5">
        <h2 className="text-[21px] font-semibold leading-tight [overflow-wrap:anywhere]">
          {entity.name}
        </h2>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
          <Chip tone={ROLE_TONE[entity.role]}>{ROLE_LABEL[entity.role]}</Chip>
          <span>
            {entity.country}
            {entity.goods_vs_services != null &&
            entity.goods_vs_services !== 'unknown'
              ? ` · ${entity.goods_vs_services}`
              : ''}
          </span>
        </p>
      </header>

      <div className="space-y-4 px-4 pb-5 sm:px-5">
        {hasIdentity && (
          <Section title="Identity">
            {regKey !== null && <KeyValue k="Registration key" v={regKey} />}
            {(entity.role === 'customer' || entity.role === 'supplier') && (
              <KeyValue
                k="Tax status"
                v={
                  TAX_STATUS_LABEL[entity.tax_status ?? 'unknown'] ?? 'Unknown'
                }
              />
            )}
            {email !== null && <KeyValue k="Email" v={email} />}
            {tg !== null && <KeyValue k="Telegram id" v={tg} />}
            {regKey !== null && (
              <p className="border-t border-line px-3.5 py-2.5 text-[12px] text-ink-2">
                The registration key is the strong identity documents and bank
                lines match against — it cannot be changed.
              </p>
            )}
            {(email !== null || tg !== null) && (
              <p className="border-t border-line px-3.5 py-2.5 text-[12px] text-ink-2">
                Identity fields are set at creation and are read-only here.
              </p>
            )}
          </Section>
        )}

        {stats !== null && (
          <Section title="Documents">
            <ListRow
              to={
                entity.role === 'supplier'
                  ? `/documents?type=acquisitions&${bookingsQuery}`
                  : `/documents?type=sales&${bookingsQuery}`
              }
              title={`${stats.label} · ${stats.count}`}
              subtitle="Posted and pending — drafts not counted"
              trailing={
                // One figure per currency — never one cross-currency sum.
                // A very long amount wraps (between number and currency, or
                // inside one token at 320px) instead of overflowing; the
                // stored digits are never shortened or rounded.
                <span className="flex min-w-0 max-w-full flex-wrap justify-end gap-x-2 font-bold tabular-nums">
                  {stats.totals.length === 0 ? (
                    <span className="min-w-0 [overflow-wrap:anywhere]">—</span>
                  ) : (
                    stats.totals.map((t) => (
                      <span
                        key={t.currency}
                        className="min-w-0 [overflow-wrap:anywhere]"
                      >
                        {Number.isSafeInteger(t.cents)
                          ? signedMoney(t.cents, t.currency)
                          : `Total exceeds exact range (${t.currency})`}
                      </span>
                    ))
                  )}
                </span>
              }
            />
          </Section>
        )}

        {!isTeam && (
          <Section title="Aliases — how documents name it">
            <div className="flex flex-wrap items-center gap-1.5 p-3.5">
              {aliases.map((a) => (
                <Chip key={a.id} tone={a.confirmed ? 'muted' : 'warn'}>
                  {a.value}
                  {a.confirmed ? '' : ' · unconfirmed'}
                </Chip>
              ))}
              {aliases.length === 0 && (
                <span className="text-[12.5px] text-ink-2">
                  No aliases yet.
                </span>
              )}
              <button
                type="button"
                onClick={() => alias.open()}
                className="flex min-h-11 min-w-11 items-center justify-center"
              >
                <span className="rounded-full bg-tint px-2 py-0.5 text-[10px] font-bold text-accent">
                  ＋ Add alias
                </span>
              </button>
            </div>
          </Section>
        )}

        {memory !== null && (
          <Section title="Classification memory">
            <KeyValue
              k="Usually categorised"
              v={`${memory.category} (${memory.count} of ${memory.of})`}
            />
            <KeyValue k="Used as" v="AI hint, not a rule" />
            <p className="border-t border-line px-3.5 py-2.5 text-[12px] text-ink-2">
              Derived from this supplier's posted expenses — the same evidence
              the AI reads when suggesting a category.
            </p>
          </Section>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            variant="secondary"
            className="flex-1"
            onClick={() => edit.open()}
          >
            Edit
          </Button>
          <button
            type="button"
            onClick={() => setDeleteOpen(true)}
            className="min-h-11 px-2 text-[13px] font-semibold text-err underline-offset-2 hover:underline"
          >
            Delete entity…
          </button>
        </div>
      </div>

      {edit.epoch > 0 && (
        <EditEntitySheet
          key={`edit-${entity.id}-${edit.epoch}`}
          entity={entity}
          open={edit.isOpen}
          onClose={edit.close}
        />
      )}
      {alias.epoch > 0 && (
        <AddAliasSheet
          key={`alias-${entity.id}-${alias.epoch}`}
          entityId={entity.id}
          open={alias.isOpen}
          onClose={alias.close}
        />
      )}
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(o) => !deleting && setDeleteOpen(o)}
        title="Delete this entity?"
        body={`${entity.name} disappears from pickers and its aliases die with it. If any expense or invoice references it, the server refuses the deletion.`}
        confirmLabel="Delete entity"
        destructive
        busy={deleting}
        onConfirm={onDelete}
      />
    </>
  );
}
