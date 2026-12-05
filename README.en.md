# MyLife Finance Skill (mylife-finance-skill)

**English** · [简体中文](README.md)

The bookkeeping engine of MyLifeOS, extracted into a **standalone reusable skill**: one zero-dependency MCP server (stdio + Streamable HTTP) plus a zero-dependency web workbench. Chat-driven bookkeeping inside WorkBuddy and multi-user sharing in Octop / Docker all run the same code against the same SQLite database.

> Current **v1.3.3** · Node **≥ 22.13** · **zero npm dependencies** · **44 tools** (43 under HTTP mode, `user_create` removed) · **UI and tool metadata in Chinese and English**

What the UI looks like → [§3.1 Screenshots](#31-screenshots) (all eleven tabs)

## 1 Architecture

```
Natural language (WorkBuddy / Octop)
   │
SKILL.md  — domain knowledge and workflows only, no implementation
   │
Finance MCP Server — built-in node:sqlite, no dependencies, no install step
   ├─ server.js       stdio (WorkBuddy, single-machine Octop)
   └─ server-http.js  Streamable HTTP (Docker / remote / multi-user, userId carried in the URL)
        │ same src/tools.js + src/db.js
   Workbench /login → / (same port as MCP; REST /api/*; identity comes only from the server-side session)
        │
   /data/finance.db — isolated by user_id
```

Three things worth knowing:

- **Zero dependencies**: only the built-in `node:sqlite` (**Node ≥ 22.13**; Node 20 lacks the module), with the MCP protocol and the HTTP server written by hand. Chart.js is inlined locally, so it works offline. On Docker the host Node version does not matter — the image ships with 22.
- **Multi-user isolation**: every business table carries `user_id`. In HTTP mode `userId` comes from the URL and **overrides** the tool argument, and credential ownership is verified — using A's token against `/mcp/B` returns 403 immediately; a client-supplied `x-user-id` no longer has any effect.
- **Decoupled from MyLifeOS**: day-to-day data moves through Excel/CSV import; `import_from_mylife` is only an optional one-time migration (one-way, read-only, never written back).

## 2 Quick start

| Scenario | Entry point | Prerequisite |
|---|---|---|
| Chat-driven bookkeeping (this machine) | WorkBuddy skill + stdio MCP | local Node ≥ 22.13 |
| Manual maintenance in a browser (this machine) | `node workbench.js` → `127.0.0.1:3457` | same as above |
| Multi-user / remote / NAS | Docker image, `:3458` | Docker only |
| A second client on the LAN | point it at the same `:3458` | open port + token |

### 2.1 WorkBuddy (chat-driven bookkeeping)

The MCP entry is already in `~/.workbuddy/mcp.json` (`mylife-finance` → `node --no-warnings server.js`) and the skill is at `~/.workbuddy/skills/mylife-finance/SKILL.md`. **One step left**: find `mylife-finance` under "Connectors / custom MCP" and click **Trust**.

Then just talk: "record 88 yuan of dining on my CMB card" / "how much did I spend this month" / "import my MyLifeOS history".

### 2.2 Local workbench (no login, single machine)

```bash
cd C:/zzytest/mylife-finance-skill
node workbench.js          # → http://127.0.0.1:3457
```

Binds the loopback interface only; identity is fixed to `MYLF_WB_USER` (default `default`). **Use `server-http.js` to serve anyone else.**

### 2.3 Docker / Octop (multi-user)

```bash
node scripts/docker-build-verify.mjs          # build + 7 acceptance groups; non-zero unless everything passes
# or by hand: OCTOP_NETWORK=octop_default docker compose -f docker-compose.mylife-finance.yml up -d --build
curl -s http://127.0.0.1:3458/health           # {"ok":true,...,"toolCount":43,"categories":137}
```

Opening `http://<host>:3458/` redirects to `/login`. The first start creates the admin account and writes the initial password to `/data/ADMIN-PASSWORD.txt` (changing it is enforced after login). "Users" in the top-right corner creates accounts and issues tokens.

If you have the image but no source (QNAP / Synology / any Linux), use `docker-compose.standalone.yml`. **Networking, connector URLs, the permission model and troubleshooting all live in [docs/OCTOP-DEPLOY.en.md](docs/OCTOP-DEPLOY.en.md).**

To see what the model actually called, `docker logs mylife-finance-mcp` prints one line per tool call since 1.3.3 (`ok` / `ms` / `err`). Tune it with `MYLF_LOG_LEVEL=off|info|debug`; see [docs/OCTOP-DEPLOY.en.md §10.2](docs/OCTOP-DEPLOY.en.md).

### 2.4 A second client on the LAN

MCP is **stateless HTTP** and the ledger exists only on the server — several clients pointed at one address **share one ledger**, no database sync involved. Two things to change:

1. set compose `ports` to `"3458:3458"` (the default `127.0.0.1:3458:3458` only exposes it to the host);
2. **you must also set `MYLF_HTTP_TOKEN`** — the user name in the URL is a partition name, not a credential.

```json
{ "mcpServers": { "mylife-finance": {
  "type": "streamableHttp",
  "url": "http://<host-ip>:3458/mcp/zhang",
  "headers": { "Authorization": "Bearer <token>" }
} } }
```

`type` must be the camel-case `streamableHttp`; the last URL segment decides which ledger you see. If your client insists on ending at `/mcp`, use `http://<ip>:3458/mcp?user=zhang` (equivalent).

## 3 Workbench: eleven tabs

Menu order: **Home · Transactions · Reports · New entry · Receivables · Budgets · Accounts · Categories · Projects · Members · Merchants**.

| Tab | Highlights |
|---|---|
| **Home** | Eight cards: this year's income / expense / balance, **days recorded**, **entries recorded**, and this month's income / expense / balance. The trend chart is a **mixed chart** (monthly income and expense bars plus a balance line); two doughnuts (this year's and this month's expense by top-level category); the "this month" table splits accounts into **source / destination** and categories into **level 1 / level 2** |
| **Transactions** | The year dropdown **defaults to the current year** (2024–2035) and is just another way to express the date range; the range control is a two-month calendar plus quick ranges and clear/apply. Extra filters: type, account, member, merchant, project, level-1/level-2 category. The list is **paginated** (20 per page by default, 20/50/100/200/500/1000 available) with page numbers, jump box and total count; totals come in **two rows**: this page and all pages (summed over the whole current filter). The list fills the viewport and the header sticks |
| **Reports** | Date defaults to **this year** (reset also returns to this year); one filter set (type / date / account / member / merchant / project / description) drives **ten doughnuts**: income by category, expense by category, plus **account / member / merchant / project each split into "income" and "expense"**. Every chart has a fixed measure (income charts read only income, expense charts only expense) and "type" only filters the data; transfers never count, and categories roll up to level 1 |
| **New entry** | Layout: type · date (to the second) → account · amount → level-1 · level-2 category → member · merchant · project · description · tags; every dropdown is **ordered by how often you use it** |
| **Receivables** | Status shown in the current language: pending / partially settled / settled / overdue |
| **Budgets** | Filter by year and month, two levels (monthly budgets nest under yearly ones); budget / used / remaining / utilization; creating a budget lists level-1 categories only |
| **Accounts** | **Card number / note** supported; **editing the balance never silently rewrites a number** — the server records a "balance adjustment" entry for the difference (up goes to other income, down to other expense), so the listed balance always equals "opening + entries" |
| **Categories** | Expense and income **side by side**, two-level tree; **top-level rows are tinted and collapsed by default** (click the arrow to expand; the expanded state survives a reload); **category names are globally unique within a type** (see §7); duplicate scan and merge at the top |
| **Projects / Members / Merchants** | Plain CRUD; a merchant's category is a level-1 dropdown and colours use a colour picker |

All writes go through `/api/*` and reuse the same logic; identity comes only from the server-side session. Home uses `GET /api/summary`, reports use `GET /api/reports/overview`, dropdowns use `GET /api/selectors` (sorted by reference count, descending).

### 3.1 Screenshots

Screenshots come from a local instance running **sample data** (20 transactions, 4 accounts — not a real ledger); originals live in [`docs/pic/`](docs/pic/).
The **ZH / EN** control at the top right switches the language of this browser only (see §8.1).

| | |
|---|---|
| **Home**<br><img src="docs/pic/1-en.png" width="400"><br>Eight cards (this year's income, expense and net; days tracked; entry count; this month) + a 12-month mixed chart (income/expense bars, balance line) + this year / this month expense mix by top-level category + this month's transactions | **Transactions**<br><img src="docs/pic/2-en.png" width="400"><br>12 columns plus actions; filters for year / type / account / member / merchant / project / level-1 and level-2 category / date range / keyword; "this page" and "all pages" totals plus pagination |
| **Reports**<br><img src="docs/pic/3-en.png" width="400"><br>Income and expense by type, plus account / member / merchant / project each split into income and expense — ten charts in total (the screenshot shows the first six) | **New entry**<br><img src="docs/pic/4-en.png" width="400"><br>Type · date (to the second) → account · amount → level 1/2 category → member / merchant / project / description / tags; dropdowns sorted by usage frequency |
| **Receivables**<br><img src="docs/pic/5-en.png" width="400"><br>Outstanding total and status breakdown (pending / partially settled / settled / overdue) | **Budgets**<br><img src="docs/pic/6-en.png" width="400"><br>Yearly and monthly budgets with budget / used / remaining / utilization |
| **Accounts**<br><img src="docs/pic/7-en.png" width="400"><br>Card number, note, type filter; editing the balance records a balance-adjustment entry | **Categories**<br><img src="docs/pic/8-en.png" width="400"><br>Expense and income side by side; top-level rows tinted and collapsed by default, with duplicate scan and merge on top |
| **Projects**<br><img src="docs/pic/9-en.png" width="400"><br>Name / icon / colour / start and end dates | **Members**<br><img src="docs/pic/10-en.png" width="400"><br>Name / phone / email |
| **Merchants**<br><img src="docs/pic/11-en.png" width="400"><br>Category from level 1, colour picker | |

**Chinese UI (the same eleven tabs)**, click for the full image: <a href="docs/pic/1.png">Home</a> · <a href="docs/pic/2.png">Transactions</a> · <a href="docs/pic/3.png">Reports</a> · <a href="docs/pic/4.png">New entry</a> · <a href="docs/pic/5.png">Receivables</a> · <a href="docs/pic/6.png">Budgets</a> · <a href="docs/pic/7.png">Accounts</a> · <a href="docs/pic/8.png">Categories</a> · <a href="docs/pic/9.png">Projects</a> · <a href="docs/pic/10.png">Members</a> · <a href="docs/pic/11.png">Merchants</a>

> In the English UI the **labels are English, but account / category / member names are your data** — and category identity stays Chinese (see §8.2), so legends still contain Chinese names. That is not a translation gap.

## 4 Excel / CSV import

Six tabs — **Accounts / Transactions / Categories / Projects / Members / Merchants** — each have an "Import Excel" button, and `POST /api/import/<entity>` works too (body `{filename, data: base64}`). **There is no MCP tool for this** — file transfer does not belong in a tool call, so use the workbench.

| Tab | Required columns | Common optional columns |
|---|---|---|
| Transactions | date, amount (or separate expense / income columns) | type, category, account, description, member, merchant, project, tags, destination account |
| Categories | name | type, parent category |
| Accounts | name | type (debit / credit / cash / investment / e-wallet), balance, currency |
| Projects | name | start date, end date |
| Members | name | phone, email |
| Merchants | name | category |

- Column names accept Chinese and English aliases (`日期` / `date` / `交易日期`), and the header does not have to be the first row; the result panel lists which column was mapped to what.
- **Re-importing the same file always yields zero new rows**: de-duplication is by occurrence count (M rows in the database and N in the file add only N−M), while genuine duplicates inside the file are kept.
- A category written as `食品酒水/三餐` (or `Food & Drink/Meals`) creates both levels; writing `三餐` alone **folds into the existing category** instead of creating one.
- Limits: legacy `.xls` (97-2003) is not supported — re-save as `.xlsx`; a date like `03/04/2026` (both parts ≤ 12) is read as month/day.
- Six sample files live in `fixtures/` (`node scripts/make-import-templates.mjs` regenerates them).

## 5 Tool list (44)

| Area | Tools |
|---|---|
| Transactions | `tx_add` `tx_list` `tx_update` `tx_delete` |
| Accounts | `account_add` `account_list` `account_update` `account_delete` (archive supported; deletion refused while transactions reference the account) |
| Categories | `category_add` `category_list` `category_update` `category_delete`; duplicate handling `category_duplicates` `category_merge` `category_dedupe` |
| Projects / members / merchants | `project_*` `member_*` `merchant_*`, each add/list/update/delete |
| Receivables / payables | `receivable_add` `receivable_list` `receivable_update` `receivable_delete` `report_receivables` |
| Budgets | `budget_add` `budget_list` `budget_update` `budget_delete` `report_budget` |
| Reports | `report_monthly` `report_by_category` `report_overview` `dashboard_build` |
| Multi-user | `user_list` `user_create` (under HTTP mode `user_create` is removed and `user_list` returns only yourself) |
| Migration | `import_from_mylife` (`scope`: `all` = everything, `categories` = accounts + categories only) |

Every tool accepts an optional `userId` (default `default`); **in HTTP mode the server overrides that argument**.

## 6 Verification

```bash
# In-process (no server needed)
node scripts/test-webapp-frontend.mjs
node scripts/test-workbench-dom.mjs            # DOM_LANG=en runs the English path
node scripts/test-tool-schema.mjs              # schema x handler field-drift gate (static)
node scripts/test-log-format.mjs               # log levels / masking / sensitive-tool audit (starts servers in-process; override LOGTEST_PORT)
MYLF_DATA_DIR=<temp dir> node scripts/test-importers.mjs
MYLF_DATA_DIR=<temp dir> node scripts/test-i18n-category.mjs

# i18n gates (all must be green before a release)
node scripts/i18n-scan.cjs                     # template msgids
node scripts/i18n-scan-errors.cjs              # error/payload msgids in src/ and entry files
node scripts/i18n-check.cjs                    # no Chinese left in the English rendering
node scripts/i18n-check-tools.cjs              # tool descriptions translated, schema identical across languages
node scripts/check-category-en.cjs             # all 137 built-in categories have a unique English name
node scripts/check-docs-i18n.mjs               # zh/en docs: heading structure, code fences, leftover Chinese

# Needs a running instance pointed at by SMOKE_BASE
MYLF_DATA_DIR=<fresh dir> MYLF_HTTP_PORT=3510 MYLF_ADMIN_PASSWORD=AdminPass123 node server-http.js
SMOKE_BASE=http://127.0.0.1:3510 SMOKE_ADMIN_PASSWORD=AdminPass123 node scripts/test-workbench-v2.mjs
# the MCP contract test also reads the database directly, so point it at the same dir
SMOKE_BASE=http://127.0.0.1:3510 SMOKE_DATA_DIR=<the same fresh dir> node scripts/test-mcp-tx-contract.mjs
```

> Use `127.0.0.1`, not `localhost`, for HTTP probes (the latter may resolve to `::1`).

| Script | Items | What it proves |
|---|---|---|
| `test-auth.mjs` | 46 | login / session / privilege escalation: `HttpOnly` cookie, forged `x-user-id` ignored, **A's token against `/mcp/B` returns 403**, password change invalidates sessions, disabling cuts all three paths, the last admin cannot be disabled |
| `test-accounts-v2.mjs` | 42 | forced password change gate, `logout-others`, deleting an account requires an explicit `purge`, tombstones block name reuse, audit log never contains passwords or tokens |
| `test-webapp-http.mjs` | 36 | `/api/summary`, static assets and path traversal, `/info` requires credentials, dashboard rendering, plus **5 assertions on the two language layers** (`?lang=en` renders English, it also clears the browser cookie, the account default takes over, a cookie can temporarily override the default, and the temporary choice does not change the default) |
| `e2e-octop-mcp.mjs` | 28 | handshake, 43 tools, bookkeeping round-trip, 137 seeded categories, 403 on privilege escalation, invalid JSON and unknown methods, **`serverInfo.version` matches `package.json`**. **Not idempotent** — use a fresh `MYLF_DATA_DIR` every time |
| `test-workbench-v2.mjs` | 80 | card number / note, the three balance-adjustment paths, time of day, queries by year / category / keyword, **pagination (nine assertions on page/pageSize/total/pages/sum)**, six-dimension report aggregates, eleven category-name assertions, plus **eleven time-and-tag semantics assertions** (`date` with a time of day rewrites it, `date` alone keeps it, an explicit `time` wins, invalid `time`/impossible date return 400, `00:00:00` normalised, `tags` can be cleared) |
| `test-mcp-tx-contract.mjs` | 26 | MCP-side `tx_add` / `tx_update` contract: `inputSchema` must declare `time`/`accountType`/`toAccountType`, the three-tier time precedence, invalid values erroring out while the original value survives, **reading SQLite directly to assert `time`/`tags` are physically `NULL`**, and both unknown-field behaviours (unknown-only → error, something matched → `ignoredFields`). Requires `SMOKE_DATA_DIR` |
| `test-tool-schema.mjs` | 9 | static gate: each of the 44 tools' `inputSchema.properties` compared both ways against the `args.*` its handler actually reads (helper calls included). A field the handler reads but the schema omits gets stripped by MCP clients → the feature silently dies; 1.3.2's missing `tx_update.time` was exactly this |
| `test-workbench-dom.mjs` | 91 | no browser needed: stub DOM plus fake fetch/Chart, the template script really runs inside `vm`; 3 charts on Home, mixed chart types, 11 tabs, **the date-range control (picking a day does not close the panel, a second day works, only "OK" commits, two months per page, blank cells ignore the mouse)**, **pagination and two-row totals**, **reports default to this year**, **ten report charts (each dimension split into income/expense, measure asserted by id)**, **collapsed-by-default categories**, English run with `DOM_LANG=en` |
| `test-i18n-category.mjs` | 25 | every built-in category has a unique `name_en`; recording with an English name (`Dining Out`) lands on the existing Chinese category instead of creating a duplicate; `parent/child` paths; old databases backfilled; add/update/clear of `nameEn` |
| `test-api-import.mjs` | 31 | import API end to end: alias detection, duplicate imports, CSV, the various 400s, and **a forged `x-user-id` has no effect** (identity is decided by the server since 1.1.1). **Not idempotent** — needs a fresh `MYLF_DATA_DIR` |
| `test-importers.mjs` | 64 | six import mappings: multiple date formats, thousands separators, category paths, idempotency, same-name folding, user isolation |
| `test-log-format.mjs` | 28 | the three log levels: `off` is genuinely silent, `info` records only "tool name / duration / size / error reason" and never data, `debug` adds masked arguments; the banner carries the version and whether `/data` is writable; 401s and sensitive tools (`tx_delete` and friends) always leave a trace while successful ordinary requests and the `/health` probe stay out of `info`; `token`/`password` are always `***`; `MYLF_LOG_JSON=1` emits parseable NDJSON. It starts two in-process instances (info / debug), no Docker needed |
| `test-webapp-frontend.mjs` | 20 | extracts `api()` from the template and runs it in `vm`; also a static scan for "headers used before initialisation" (the bug that broke every write in 1.1.4) |
| `make-test-xlsx.mjs` | 20 | writes xlsx files and reads them back: shared strings, date serials, inlineStr, XML escaping, CSV quoting |

**583 items, 0 failures** (the rows above added up; `test-workbench-dom` is counted twice because the Chinese and English passes both run). Of those, the 258 instance-dependent items (46+36+42+28+80+26) are also re-run against **an instance started directly from the layer extracted out of the image archive**, byte-compared with the workspace sources — proof that the code inside the tar actually runs, not just the source tree.

## 7 Category hard constraint (since 1.2.2)

Within one user (tenant) and one income/expense type, **category names are globally unique**: a sub-category can belong to exactly one top-level category, so `Food & Drink/Meals` and `Home & Living/Meals` cannot coexist. Three layers of protection:

| Layer | Behaviour |
|---|---|
| Application | creating or renaming into a clash is **rejected** with a message naming the existing category and its parent; a top-level and a sub-category sharing a name is rejected too; at most two levels |
| Import | a same-name category **folds into the existing one** — no new row, no error, so old spreadsheets still import |
| Database | `UNIQUE(user_id, type, name)` as the last line of defence |

**An old database with historical duplicates does not break**: startup logs one line and skips creating the index, new writes are still rejected by the application layer, and after merging via "Categories → Scan duplicates" (`reason: same-name`) and restarting, the index is created automatically. Upgrading never touches data.

## 8 Language support (since 1.3.0)

The workbench UI, every MCP tool description, all error messages and the generated dashboard can be served in **Chinese or English**.

### 8.1 Default language vs a temporary switch

Language has two layers — an **account default** and a **per-browser override** — and they never fight each other:

| Layer | How to set it | Scope | Priority |
|---|---|---|---|
| Temporary | the **ZH / EN** button in the workbench header (writes the session cookie `mylf_lang`) | this browser only; closing the browser returns to the default | high |
| Default | open `?lang=en` once in the address bar, or configure the MCP connector URL as `http://<host>:3458/mcp/<user>?lang=en` | follows the account — survives a new browser, a new device, a container restart (stored in `user_prefs`) | medium |
| Fallback | `Accept-Language` → `MYLF_LANG` → `zh-CN` | global | low |

Resolution order: **`?lang=` → cookie → account default → `Accept-Language` → `MYLF_LANG` → `zh-CN`**.

- **Why `?lang=` changes the default**: when it is written into a connector URL, the meaning is clearly "this side wants English", not "English just this once" — otherwise the next browser would silently go back to Chinese, i.e. the configuration would not have taken effect. So an authenticated `?lang=` is stored as the account default and **clears** this browser's language cookie, so a stale value cannot shadow the new default.
- **Why the button only changes this browser**: sometimes you want to peek at the other language without touching the default. The cookie is **session-scoped** (no `Max-Age`), so closing the browser returns to the default instead of silently becoming one.
- **A forged request cannot change someone else's default**: `POST /mcp/someone-else?lang=en` with your credentials gets a 403, and the write happens only **after** authorisation.
- Pages send `Vary: Accept-Language, Cookie`.

### 8.2 Further details

- **msgid = the Chinese text** (gettext style). With `zh-CN` every `t()` returns its input, so an existing deployment sees no change at all; there is no separate key namespace to drift.
- **Categories keep Chinese names as their identity**; `name_en` is an extra nullable column with 137 built-in English names. `tx_add({category: "Dining Out"})` resolves to the existing `外出美食` instead of creating a second category, and `Food & Drink/Dining Out` builds the two-level path. Same-type English names are unique (partial unique index), and old databases are backfilled on startup.
- **Tool metadata is translated at request time**: `tools/list` renders descriptions in the request language while `name` / `type` / `enum` / `required` stay byte-identical, so a model that learned the schema in Chinese keeps working in English.
- **Errors carry a msgid, not a sentence**: handlers throw `err('未找到交易 {id}', { id })`, and the boundary (`webapp.js`, the MCP JSON-RPC layer) renders it in the request language. Logs, audits and existing tests keep seeing Chinese.
- **The dashboard is a snapshot**: the language of `dashboard.html` is the language at the moment it was generated; switching later does not redraw it — call `dashboard_build` again with `?lang=en` for an English copy.

## 9 Artefacts and versions

### 9.1 Artefacts (`dist/`)

Four versions are retained — **1.3.0 / 1.3.1 / 1.3.2 / 1.3.3**, three files each, 889 MB in total (everything from 1.1.x up to 1.2.4 has been cleaned up):

| Version | tar (uncompressed) | tar.gz | Skill zip |
|---|---|---|---|
| 1.3.3 (**current, recommended**) | 163.7 MB | 58.5 MB | 8.8 KB |
| 1.3.2 | 163.6 MB | 58.5 MB | 8.8 KB |
| 1.3.1 | 163.6 MB | 58.5 MB | 7.9 KB |
| 1.3.0 | 163.6 MB | 58.5 MB | 7.9 KB |

sha256 of 1.3.3 (re-checked with `sha256sum` after copying):

| Artefact | sha256 |
|---|---|
| `.tar` | `cd9c5f77165ec19d22bd315eb03604c95be8d97e5425cb013a9a52de47e63189` |
| `.tar.gz` | `609d7bc0d307f1dd07c89b6c51e71e7bede7b09ccbfa5a2d50e0a87126866127` |
| Skill zip | `041906f464e880058ba2a800b5494fceb7019c97b0e9e04e9c19d7fe91d3ff3f` |

> The 1.3.3 skill zip is **byte-for-byte identical** to 1.3.2 (`SKILL.md` and `references/tools.md` did not change: logging is an operations feature, not a calling rule the model has to learn). The image tar did change — `src/logger.js` is new and both entry points plus the workbench template moved, so the app layer went from 27 to 28 files.

```bash
node scripts/build-image-tar.mjs --gzip      # produce the image file without Docker → dist/
node scripts/verify-image-archive.mjs         # structure + byte-for-byte compare against the working tree
node scripts/pack-octop-skill.mjs             # skill zip → dist/
docker load -i mylife-finance-mcp_1.3.3-linux-amd64.tar.gz
```

GitHub Release: [v1.3.3](https://github.com/Zheny918/mylife-finance/releases/tag/v1.3.3) (following the 1.2.4 convention: release notes and checksums only — the image tar exceeds the repo file limit and is never committed; grab the artifacts from `dist/` on the build machine).

sha256 for 1.3.0 / 1.3.1, the differences between the archive formats, and the QNAP import steps are in [docs/OCTOP-DEPLOY.en.md §14](docs/OCTOP-DEPLOY.en.md) (the 1.1.x ~ 1.2.4 artifacts are gone, but their checksums are still listed there for reference).

### 9.2 Version history

| Version | In one line |
|---|---|
| **1.3.3** | Makes `docker logs` talk: previously it went silent right after startup, so a model saying "I recorded it" left no trace. Now one line per tool call (name / ok / duration / result bytes / error reason), auth failures and privilege violations mirrored to stdout, and sensitive tools (deletes, category merges, account/user management, bulk import) additionally written to the audit log with the client IP. The startup banner gained version, start time and whether `/data` is writable. `MYLF_LOG_LEVEL=off\|info\|debug` plus `MYLF_LOG_JSON` for log shipping; all three compose files gained `max-size 10m × 3` (Docker's default does not rotate and will eventually fill the disk). Also fixes the date-range picker closing when you click a day (the repaint detaches the clicked node, so the bubbling `contains` check treats it as an outside click), pages two months at a time, and uses a thin band for the in-range days |
| **1.3.2** | Fixes three silent failures: editing a transaction's time never took effect (`tx_update`'s `inputSchema` was missing `time`, so schema-driven clients stripped it, while the handler had always read it); invalid `time`/dates were ignored silently and `time:"25:99:99"` would overwrite the existing time with `NULL` and still return `ok:true`; unknown fields were swallowed with a cheerful success. Now: three-tier precedence (`time` > time of day inside `date` > keep the existing value), invalid values error out and keep the original, unknown fields yield `ignoredFields` when something matched and a hard error when nothing did. Also unifies `00:00:00` = no time of day and `tags:""` → `NULL`, and adds `test-tool-schema.mjs` to stop schema drift |
| 1.3.1 | Language now has two layers: the **ZH / EN** button in the top-right of the workbench changes this browser only (session cookie), while **putting `?lang=en` on the MCP connector URL** writes it into the account default (`user_prefs`, so it follows you to another device and survives a container restart). Also fixed `serverInfo.version` to read `package.json` (it still reported `1.0.0` in 1.3.0) and `test-api-import` still sending the long-dead `x-user-id`; eleven screenshots in each language |
| 1.3.0 | Chinese and English: the workbench UI, MCP tool descriptions, error messages and the generated dashboard can all be served in English (`?lang=en`, cookie, `Accept-Language`, `MYLF_LANG`); categories gained `name_en` (137 built-in English names, `Dining Out` resolves to `外出美食`); docs now ship as `README.en.md` and `docs/OCTOP-DEPLOY.en.md`. **Data and tool names are unchanged**, so a Chinese deployment upgrades invisibly |
| 1.2.4 | Reports split: each of account / member / merchant / project is split into an "income" and an "expense" pie chart (10 in total), each with a fixed definition instead of switching by "type" |
| 1.2.3 | Transactions pagination (default 20/page, 20–1000 selectable) + two total rows (this page / all); reports default to the current year; top-level categories collapse with a tinted background |
| 1.2.2 | Category names globally unique (application layer + import layer + unique index), old databases upgrade smoothly |
| 1.2.1 | UI adjustments: this month's transactions split into source/target account, redundant dropdown removed from reports, navigation reordered, transactions default to the current year with a date-range control, categories side by side |
| 1.2.0 | Feature batch: home page rework (cumulative days / transaction count, this month's income and expense, mixed trend chart), account card number and note plus balance-adjustment transactions, year dropdown linked to two-level categories, manual entry reordered, six pie charts on reports (new `report_overview`) |
| 1.1.4 | Fixed the `Content-Type` error that broke every write button in the workbench (1.1.2 / 1.1.3 affected) |

## 10 Notes

- Amounts are positive; direction comes from `type`. `dashboard_build` is a snapshot of the moment it was generated — use the workbench for live interaction.
- Import is one-way and read-only; it never writes back to MyLifeOS and never disturbs its sync state.
- Account and category names are unique per user; the same name may exist for different users, and data is fully isolated by `user_id`.
- WAL is enabled (`journal_mode=WAL` + `busy_timeout=5000`), so the MCP server and the workbench can use one database concurrently.
- `node scripts/reset-data.mjs --dry-run` shows how many rows would be deleted; `--yes` executes it (automatic `VACUUM INTO` backup, then the 137 built-in categories are re-seeded).

## 11 Licence

[MIT](LICENSE) © 2026 Zheny918. Free to use, modify, sell and redistribute; keep the copyright notice.

## File layout

```
mylife-finance-skill/
├── LICENSE                      # MIT
├── server.js / server-http.js   # MCP stdio / Streamable HTTP entry points
├── workbench.js                 # local workbench (3457, no login)
├── SKILL.md                     # WorkBuddy skill (copy lives in ~/.workbuddy/skills/)
├── Dockerfile · docker-entrypoint.sh
├── docker-compose.mylife-finance.yml    # source + Octop on one host (with build)
├── docker-compose.standalone.yml        # image only (QNAP / Synology)
├── docker-compose.qnap-octop-mcp.yml    # Octop + MCP in one stack (same network by construction)
├── install.sh                   # installs the skill into an Octop agent
├── README.md / README.en.md     # Chinese / English readme
├── docs/OCTOP-DEPLOY.md         # deployment / isolation / troubleshooting (Chinese)
├── docs/OCTOP-DEPLOY.en.md      # English version of the same guide
├── docs/pic/                    # UI screenshots (README §3.1; palette-compressed, 9.9MB→2.2MB)
├── docs/archive/                # pre-trim originals (v1.2.2)
├── octop-skill/                 # Octop skill source (packed into dist/*.zip)
├── scripts/                     # packaging / images / 13 test suites / schema-drift gate / data reset / i18n gates / screenshot compression
├── fixtures/                    # import samples and test files
├── dist/                        # build artefacts
└── src/
    ├── db.js                    # schema + old-database migration + WAL + 137 seeded categories
    ├── i18n.js                  # server-side translations (msgid = Chinese source text)
    ├── prefs.js                 # per-user default language (user_prefs table)
    ├── locales/{zh-CN,en}.json  # dictionaries
    ├── vendor/i18n.js           # browser-side T() (loaded before every page script)
    ├── tools.js                 # all tool implementations (userId isolation, CRUD for every entity)
    ├── xlsx-reader.js           # zero-dependency xlsx/csv reader
    ├── importers.js             # six import mappings (header aliases + capped de-duplication)
    ├── api.js                   # workbench REST routes
    ├── webapp.js                # static pages + login/admin routes
    ├── accounts.js              # accounts / sessions / per-user tokens
    ├── audit.js                 # audit log (NDJSON: who, when, from which IP, did what)
    ├── usage.js                 # usage footprint (last login / last token use, with IP)
    ├── cli.js                   # user-management CLI
    ├── dashboard.js             # dashboard aggregation
    ├── version.js               # single source of the version (root package.json)
    └── *-template.html          # workbench / login / account / admin / dashboard templates
```
