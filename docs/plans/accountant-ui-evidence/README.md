# Accountant UI acceptance evidence

All screenshots use an isolated local Nest application and synthetic accounting data. No production database, real documents or real API credentials are included. The browser ran the actual React application against the real HTTP API; only the network destination was redirected to the isolated server.

## Screenshots

| Surface | Desktop | Phone |
| --- | --- | --- |
| Overview | [1440 px](overview-1440.png) | [390 px](overview-390.png) |
| Documents register | [1440 px](documents-1440.png) | [390 px](documents-390.png) |
| VAT directory | [1440 px](vat-codes-1440.png) | [390 px](vat-codes-390.png) |
| Saved-facts entry projection | [1440 px](entries-1440.png) | [390 px](entries-390.png) |

## Checks

- Complete web suite: **169 files, 1,701 tests passed**, no unhandled errors.
- Complete server unit/integration suite: **212 suites, 2,576 tests passed**; existing 2 suites / 8 tests skipped.
- Tax-preview and VAT-directory HTTP E2E: **14 tests passed** across the final targeted runs. Assertions include all operational tables unchanged, no bank settlement claim, retained FX cache rows, inherited base currency, explicit VAT holds, status refusal, strict IDs/body/query and dated directory coverage.
- Server build/typecheck and changed-server-file lint passed; full web build/lint passed. Vite retains its existing PDF chunk-size warning.
- Real-API browser acceptance at **1440 / 768 / 390 / 320 px**: directories and account detail; VAT date selection; missing EU facts → tax-facts editor → reverse-charge projection; saved amount change → refreshed projection; posted entry read without projection; phone Facts/Source switching preserves the preview. No page errors or horizontal overflow in these checks.
- Other browser checks: counterparty creation and selection preserve edited amounts; USD manual creation; explicit OCR zero-VAT confirmation and unknown currency; bank-fee confirmation; register Back/pagination/filter return; bounded PDF preview scroll, zoom and second page; real financial correction shows the recorded replacement entry at desktop/mobile widths.
- Independent Fable review: all blocking/high and medium findings addressed, followed by a read-only confirmation. Pi worker used `opencode-go/deepseek-v4.1-flash` in the right Herdr pane; coordinator reviewed and corrected each packet.

## Boundaries

The preview is provisional and may add FX reference-cache rows. It cannot post, approve, reserve a bank line, change a business object, or bypass normal posting checks. The browser contains no automatic VAT calculation or inferred deduction percentage.

The account directory exposes the existing kernel chart; dynamic plugin account provisioning and account/code configuration writes are separate backend capabilities. The EE VAT directory states its implemented date coverage and reference-only codes. OSS is explicitly unsupported. The document view identifies its recorded corrected entry; the existing document API does not expose a complete original/reversal/replacement chain for navigation.

See the [rollout plan](../accountant-ui-rollout.md), [ADR-0044](../../adr/0044-plugin-backed-tax-and-account-directories.md) and [ADR-0045](../../adr/0045-accountant-workspace-and-ledger-inspection.md) for scope and ownership.
