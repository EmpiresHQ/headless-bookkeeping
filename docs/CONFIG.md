# Configuration surface

A living catalog of everything configurable, organized by tier. Populated as decisions land in `docs/adr/`. This is *what* is configurable and *where* it lives — not the values.

Tiers, from least to most runtime-mutable:

1. **Deployment / env** — set once per container, rarely changed (a change often means a redeploy).
2. **Organization** — the single business's settings (ADR-0003: one Org per deployment).
3. **Policy** — the risk gate; the knob most likely to be tuned over time (ADR-0005).
4. **LLM profiles** — per-task model settings.
5. **Channels** — integration credentials/endpoints.
6. **Feature flags** — deferred/optional capabilities.
7. **Plugin-provided choices** — options the country plugin offers, the Org picks from.

---

## 1. Deployment / env

| Key | Meaning | Source ADR |
|---|---|---|
| `BASE_CURRENCY` | Single reporting currency, fixed per deployment | 0003, 0004 |
| `COUNTRY_PLUGIN` | The one active country plugin | 0002, 0003 |
| `ORG_COUNTRY` | Organization's country | 0003 |
| `ORG_VAT_REGISTERED` | VAT-registration status (drives VAT-code resolution) | 0002, 0003 |
| `LLM_ENDPOINT` | External/self-hosted LLM base URL | vision |
| `DATA_DIR` | `./data` — sqlite, documents, backups | vision |
| `STORAGE_BACKEND` | local \| s3 \| r2 \| gdrive (optional) | vision |
| `DEV_AGENT_ENABLED` | Default `false` | 0007-adjacent / vision |

## 2. Organization

| Key | Meaning | Source ADR |
|---|---|---|
| `vat_period_frequency` | monthly \| quarterly \| half-yearly — chosen from plugin's allowed set (DK depends on turnover) | 0009 |
| `approvers` | Authorized approver identities (TG chat IDs / Slack user IDs / email addresses); email approver ⊆ `email_whitelist` | 0014, 0016 |
| `email_whitelist` | Addresses the system will converse with / take commands from; also the ingest allowlist under the default `known-only` `ingest_policy` (ingest is **sender-gated**, not open — Wave-8 amendment to ADR-0016) | 0016 |
| `ingest_policy` | `known-only` (default) \| `quarantine` \| `open` — gates inbound document ingest by sender allowlist; unknown → reject (known-only) / hold-for-onboarding (quarantine) / accept (open) | 0016 |
| `telegram_allowlist` | Telegram chat/user IDs the system will converse with and take commands from (the channel-agnostic **principal** allowlist for Telegram, mirroring `email_whitelist`); approvers ⊆ this set | 0014, 0016 |
| `approval_reminder_interval` | How often to nudge a pending approval (never auto-resolves) | 0014, 0015 |
| filing guard | warn-and-confirm on locking a period with unresolved in-period items (fixed behavior, not tunable) | 0015 |
| `secretary_working_hours` | Hours the SecretaryAgent may message the user (silent otherwise) | 0018 |
| `secretary_cadence` | Nag batching/snooze policy + `severity → interval` map (e.g. low → daily, high → hourly); severity is re-scored by AuditAgent each sweep, so escalation is automatic | 0018 |
| `audit_cron` | AuditAgent scheduled sweep (in addition to triggers) | 0018 |

## 3. Policy (risk gate)

The configurable gate deciding auto-post vs approval (ADR-0005). Rules are NOT here — Rules are inviolable code/plugin logic; Policy is the tunable risk layer.

| Key | Meaning |
|---|---|
| `auto_post_amount_ceiling` | Above this → approval required |
| `auto_post_min_confidence` | Below this AI confidence → approval required |
| `unknown_supplier_requires_approval` | Default true |
| `always_approve_operations` | Operation types that always need approval: invoice send, correction/reversal, credit note, VAT lock (period filing), bad-debt write-off, large expense, capitalization reclassification |
| `duplicate_fuzzy_flag` | Near-duplicate `(supplier, amount, date±window)` → flag to human (never auto-merge) (ADR-0010) |

## 4. LLM profiles

Per-task profile (vision): `provider, model, temperature, timeout, structured_output`. Tasks: `intent_routing`, `ocr`, `processing`, `advisory`, `audit`, `reconciliation`, `dev_agent`. Note: `intent_routing` is deliberately a strong/expensive model with rich conversational context — cost is not a concern there (ADR-0016).

**Implemented today (`AgentConfigService`, `setting` rows).** Every AI agent resolves its model and its instructions through `AgentConfigService.resolve(agentKey)` — no model or prompt is hardcoded at a call site (the sole literal is the bootstrap `DEFAULT_MODEL` in `src/ai/agent-config.ts`). Agent keys: `triage` (Pass-2 document classification), `intent_classifier` (Wave-8 router intent classification).

| Key | Meaning |
|---|---|
| `ai_model` | Global default model for all agents |
| `ai_model.<agent>` | Per-agent model override (e.g. `ai_model.triage`, `ai_model.intent_classifier`) — wins over `ai_model` |
| `prompt.<agent>` | Override the agent's default instructions (e.g. `prompt.intent_classifier`) — wins over the code default in `AGENT_PROMPTS` |

Resolution precedence — model: `ai_model.<agent>` → `ai_model` → `DEFAULT_MODEL`; instructions: `prompt.<agent>` → `AGENT_PROMPTS[<agent>]` (code default). All keys live in the generic `setting` table; no per-agent migration. The richer per-task vision profile above (temperature, timeout, structured_output) is not yet wired — `ai_model[.<agent>]` + `prompt.<agent>` are the live knobs.

**Document triage is one conversation** ([ADR-0046](adr/0046-single-vision-document-analysis-session.md), "The session is built for prefix caching"). The relevance gate, evidence extraction and classification share one byte-identical system prompt (session protocol, the valid category keys, the Organization's identity) followed by the same document turn, so the inference server or provider prefills the document once. Classification extends the evidence request; the gate branches off the document prefix and is not carried forward, because its rules contradict the later steps' (issue #406). `prompt.triage_enrichment` and `prompt.triage_classification` therefore override the **step instruction** sent as a user turn after the document, not a system prompt; the country plugin's document hints, the per-document direction hint and the lookup context travel the same way, restated in each step that relies on them. `ai_model.triage_enrichment` and `ai_model.triage_classification` still choose the model per step; prefix reuse only spans steps that run on the same model and endpoint. The document and the step instruction are two consecutive user messages, so the model's chat template must accept that (ChatML/Qwen does; a template that enforces strict user/assistant alternation would reject every triage request).

## 5. Channels

| Channel | Config |
|---|---|
| Telegram | Settings: `telegram_bot_token`, `telegram_webhook_secret`, `telegram_allowlist`, `approvers`, `public_api_url`. **Webhook URL is derived from `public_api_url`** (`${public_api_url}/api/channels/telegram/webhook`); no separate `telegram_webhook_url` key. On startup the server auto-registers the webhook if all five settings are present and `public_api_url` is an HTTPS URL (localhost is skipped). **Restart required** after changing any of these five settings in this MVP. Delivery requires a **private 1:1 chat** where the approver has already started the bot (chat id = `tg:<approver-id>`); group chats are not supported. Scope in this MVP: approval+nagging only — `approve`/`reject` button taps resolve pending `Approval` rows; SecretaryAgent sends nag messages with buttons. Telegram document/photo intake is **not** implemented. (ADR-0014, ADR-0016 Todo 6) |
| Slack | app/bot token; approver user IDs (ADR-0014); supports action-point buttons → approval channel (ADR-0016) |
| Email | Ingest **sender-gated** by `email_whitelist` (deterministic; `ingest_policy: known-only [default] | quarantine | open`, ADR-0016 Wave-8 amendment); conversation/commands whitelist-only; action/approval = approver ⊆ whitelist via confirmation loop (explicit "YES" / re-ask) + DKIM/SPF; SMTP outbound = dialogue only (replies/re-asks/reports) — invoice rendering/delivery is a v2 plugin, not v1 (ADR-0016) |
| Google Drive | watcher folder/credentials (passive intake) |
| HTTP/webhooks | n8n / automation endpoints |

## 6. Feature flags (deferred/optional)

| Flag | Default | Source ADR |
|---|---|---|
| `depreciation_engine` | off (expense-by-default; year-end AI sweep proposes) | 0007 |
| `merkle_external_anchor` | off (per-period Merkle root still computed) | 0013 |
| `cash_basis_report_view` | off (ledger is accrual; cash is only a view) | 0008 |

## 7. Plugin-provided choices

The country plugin owns these as rules; the Org configures only where the plugin offers a choice:

- VAT codes, rates, deductibility, rounding, report export formats — plugin rules, not user settings (0002).
- Capitalization threshold, depreciation method/useful life — plugin rules (0007).
- Identity key (DK: CVR) + optional registry lookup — plugin (0014).
- VAT tax-point definition, advance-VAT (Art. 65), bad-debt VAT relief (Art. 90), correction-vs-amended-return threshold — plugin rules (0004, 0008, 0009, 0011).
