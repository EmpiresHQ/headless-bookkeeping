# Bookkeeping UI prototype

One responsive browser mock for the full UI/UX redesign. Public review URL: https://bk-design.010.ee

All records are fictional. Mutations stay in browser memory; reload or **Сбросить сценарий** restores the starting data. The prototype does not call the bookkeeping API. File selection uses only the filename and does not upload the file. The report download is explicitly a demo CSV, not a tax return.

## Run

```sh
python3 -m http.server 8189 --bind 127.0.0.1 --directory design/mock
```

Open http://127.0.0.1:8189. No dependencies or build step. Golos Text, Prata, Manrope and IBM Plex Mono use Google Fonts with system fallbacks.

## Visual directions in iteration 02

The fixed review switcher changes `?design=` while retaining the current route and in-memory records. All three new directions restyle the whole workspace and have distinct overview structures:

- [Ledger](https://bk-design.010.ee/?design=ledger): editorial journal, serif hierarchy, vermilion accent, ruled register and a separate task margin. This is the current default.
- [Signal](https://bk-design.010.ee/?design=signal): dark operations console, compact icon rail, continuous decision queue and a focused unresolved payment.
- [Form](https://bk-design.010.ee/?design=form): horizontal desktop navigation, large geometric typography, colourful task blocks and a period tile.
- [Base](https://bk-design.010.ee/?design=classic): the original iteration for comparison. Its overview layout alternatives remain available through `?variant=A`, `B` or `C`.

`directions.js` owns the three alternate overviews and review switcher; `directions.css` owns their visual systems. `app.js` retains shared records, navigation and actions. These are exploratory directions, not an accepted production design.

## Review

- `/#/map`: scenario map and design questions.
- `/?design=classic&variant=A#/overview`: overview with tasks, metrics and month readiness.
- `/?design=classic&variant=B#/overview`: task board grouped by the decision needed.
- `/?design=classic&variant=C#/overview`: month checklist as the primary workspace.
- `/#/purchases/p1`: review Figma, source document and payment in one context.
- `/#/bank/t2`: partial Baltic Office payment. Open the proposed purchase, approve it, return via its payment link, then match the remaining €248. The existing €124 link stays.
- `/#/bank/t6`: reject the wrong Adobe suggestion and record a bank fee.
- `/#/purchases/p3`: attach a late demo receipt without creating another purchase.
- `/#/reports`: period checklist, demo export and external filing confirmation.

The three overview structures are alternatives inside the same mock, not separate mobile/desktop applications. All other screens share the same state and navigation. Arrow keys switch overview variants outside form fields; the URL preserves the chosen variant.

The month-readiness indicator is a mock heuristic based on unresolved purchases and bank movements. Balances are fixed fixture values. VAT is deliberately a simplified 24% example for every line, not Estonia tax logic. Corrections and dispositions are interaction sketches, not approved changes to domain contracts.

## Deployment

`deploy.sh` publishes only `index.html`, `style.css`, `directions.css`, `directions.js` and `app.js`, with a backup outside the web root. Nginx runs in container `bk-design`, loopback port 8190; `cloudflared-bk-design.service` connects a separate named tunnel. Credentials live outside this repository under `/root/.cloudflared/` and are never served. The existing `bk.010.ee` DNS record is unchanged.

```sh
bash design/mock/deploy.sh
```

Infrastructure source templates are in `hosting/`. The public web root is `/opt/stacks/bk-design/site/`; repository files and documentation are not served. Nginx marks the mock noindex and disables caching for quick design iterations.

This work lives on throwaway branch `prototype/ui-redesign`. Start from [the current UI map](../../docs/current-ui-ux-map.md) when comparing old and proposed behavior. No design direction has been approved yet.

Tracking and feedback: [GitHub issue 428](https://github.com/EmpiresHQ/headless-bookkeeping/issues/428).

## Verification of iteration 01

Chromium walkthrough covered approval before matching, adding the remaining €248 to a partially matched payment, refusing an irrelevant suggestion, recording a bank fee, attaching a late receipt, posting drafts, closing the period and marking external filing. Additional checks covered mobile global search, return from purchase to its originating payment, manual draft creation and overview variants B/C.

The main routes and a purchase dialog were checked at 320, 390, 768 and 1440 px, with no horizontal overflow or JavaScript exceptions. Desktop and phone screenshots were visually inspected. This is prototype QA, not verification of the production accounting rules.

### Минимальный вариант · 30 ноября

По умолчанию открывается `?design=quiet`: светлая навигация, три суммы без карточек,
список незавершённых дел, три последние покупки и ссылка на период. На телефоне
баланс занимает отдельную строку. Предыдущие направления доступны через «Варианты»
внизу страницы и прежние URL. Это следующая гипотеза для обсуждения, не утверждённый UI.

Проверено Chromium: 320, 390, 768 и 1440 px, отсутствие горизонтального переполнения,
переход из задачи проверки к документу. Состояние по-прежнему живёт в памяти браузера.
