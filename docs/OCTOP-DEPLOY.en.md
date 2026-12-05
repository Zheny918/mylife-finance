# Deploying to Octop / Docker (shared by multiple people)

> English | [中文](OCTOP-DEPLOY.md)

For **Docker deployment + family/team multi-user**: how to install the pair, how to fill in the connector, how users are isolated, and how to troubleshoot.
Single-machine personal use can skip containers and go straight to [§7](#7-single-user-local-stdio).

> **Current v1.3.3.** All three artifacts are in `dist/`: `*.tar` / `*.tar.gz` (image) + `mylife-finance-skill-*.zip` (skill).
> The full pre-trim document is archived at [`docs/archive/OCTOP-DEPLOY-v1.2.2-original.md`](archive/OCTOP-DEPLOY-v1.2.2-original.md).

| Version | Change | Upgrade action |
|---|---|---|
| **1.3.3** | `docker logs` goes from "silent right after startup" to showing the scene: one line per tool call (name / ok / duration / result bytes / error reason), auth failures and privilege violations mirrored to stdout, and sensitive tools (deletes, category add/update/delete/merge, accounts, user creation, bulk import) additionally written to the audit log with the client IP. The startup banner gained version, start time and whether `/data` is writable. `MYLF_LOG_LEVEL=off\|info\|debug` plus `MYLF_LOG_JSON`; all three compose files gained `max-size 10m × 3`. Also fixes the workbench **date-range picker closing the moment you pick a day** (the repaint detaches the clicked node, so the bubbling `contains` check mistakes it for an outside click) and pages two months at a time. See §10.2 | Swap image and rebuild, `/data` untouched; `MYLF_LOG_LEVEL` defaults to `info`, set `off` if it is too chatty. **Logging is purely additive and changes no existing behaviour** |
| **1.3.2** | Fixes three silent-failure paths: ① editing the time of a transaction never took effect (`tx_update` was missing `time` in its `inputSchema`, so MCP clients — which send only the declared fields — had it stripped, while the handler had been reading it all along); ② invalid times/dates used to be ignored silently, and `time:"25:99:99"` would overwrite the existing time with `NULL` and still return `ok:true` — now it **errors out and keeps the original value**; ③ unknown fields used to be swallowed with a cheerful `ok:true` — now **the call proceeds with `ignoredFields` when at least one known field matched, and fails outright when none did**. Also unifies `00:00:00` = no time of day and `tags:""` → `NULL`, and adds the schema-drift gate `scripts/test-tool-schema.mjs` | Swap image and rebuild, `/data` untouched; **an old database runs a one-off idempotent normalisation on startup** (historical `time='00:00:00'` or `''` → `NULL`, `tags=''` → `NULL`). No rows are deleted |
| **1.3.1** | Two language layers: the ZH / EN button in the top-right of the workbench changes this browser only (session cookie); **putting `?lang=en` on the connector URL** writes it into the account default (`user_prefs`, so it follows you across devices and container restarts); a `?lang=` on someone else's ledger is rejected with 403. Also fixed `serverInfo.version` (it always reported `1.0.0`) and the dead identity header in `test-api-import` | Swap image and rebuild, `/data` untouched; **an old database gains the `user_prefs` table on startup**, and accounts that never chose a language fall back to `Accept-Language` → `MYLF_LANG` → Chinese |
| **1.3.0** | Chinese and English: the UI, tool descriptions, error messages and the dashboard can be served in English (`?lang=en`, cookie, `Accept-Language`, `MYLF_LANG`); categories gained `name_en` (137 built-in English names); this guide and the README now have English editions | Swap image and rebuild, `/data` untouched; an old database gains the column and the English names on startup |
| **1.2.4** | Reports page split: each of the four dimensions — account / member / merchant / project — is split into "income stats" and "expense stats" pie charts (10 charts total), each with a fixed definition | Swap image and rebuild, `/data` untouched |
| 1.2.3 | Transactions pagination (default 20 rows/page, selectable 20/50/100/200/500/1000) + two total rows: this page / all; reports default to this year; top-level categories collapsed with a background tint | Swap image and rebuild, `/data` untouched |
| 1.2.2 | Category names globally unique within the same type (app-layer interception + import normalization + `UNIQUE(user_id,type,name)` as backstop); on old databases with duplicates, only warn and skip index creation, auto-added on restart after merging | Swap image and rebuild, `/data` untouched |
| 1.2.1 | UI adjustments: this month's transactions split into source/target account; reports drop the redundant "pie chart definition"; navigation reordered; transactions default to the current year + date-range control; categories side by side | Same as above, the API only gains one `categoryParent` |
| 1.2.0 | Home page rework (cumulative days / transaction count, this month's income and expense, mixed trend chart), account card number and note + balance adjustment transactions, year dropdown linked to two-level categories, six pie charts on reports (new `report_overview`) | Same as above, only `ALTER TABLE ADD COLUMN` |
| 1.1.4 | Fix the `Content-Type` error that broke every write button in the workbench (1.1.2/1.1.3 affected) | Swap image, `/data` untouched |

---

## 1 Why "the pair"

Octop has four extension forms, and only one of them can carry MCP:

| Form | Packaging | What it can carry | Can declare MCP |
|---|---|---|---|
| Skill package | ZIP, `SKILL.md` at the root | Prompt + resources | **No** |
| Expert package | ZIP, `manifest.json` at the root | `SOUL.md` + `skills/` + sub-agents | **No** |
| Plugin package | ZIP, `plugin.yaml` + `main.py` at the root | Python tools / skills / hooks / channels | **No** |
| Custom MCP | Added by hand in the console | stdio or streamable HTTP | It *is* an MCP |

Neither `plugin.yaml` nor `manifest.json` has an `mcp` field. So **the skill goes through a skill package, the tool goes through a custom MCP** — two channels, each installed once:

```
User → Agent "bookkeeping assistant"
         ├─ Skill layer  skills/mylife-finance/SKILL.md  (how to record)
         └─ Tool layer   connector ──POST /mcp/<userId>──► mylife-finance-mcp:3458
                                                      │ isolated by user_id
                                                  /data/finance.db
```

---

## 2 Prerequisites

| Item | Requirement |
|---|---|
| Octop | Already `octop init` + `octop run` (`/data/.octop` as the data directory under Docker) |
| Node | **Depends on which process runs the code, see §2.1**; in the Docker topology the host needs no Node |
| Dependencies | None (zero npm dependencies, no `npm install` needed) |
| Disk | About 10 MB + data (1–2 MB for a thousand records) |

### 2.1 Node version: ≥ 22.13 required, but unrelated to the host

| Usage | Node running the code | Requirement |
|---|---|---|
| **MCP container** (`server-http.js`, recommended) | `node:22-alpine` bundled in the image | Host version is **completely irrelevant**, you don't even need Node installed |
| **stdio mode** (`node server.js`) | The Node on the Octop machine | **Must be ≥ 22.13** |
| **Local workbench** (`workbench.js`) | The Node on your own machine | **Must be ≥ 22.13** |

Why 22.13 is the cutoff: `src/db.js` / `src/tools.js` call `require('node:sqlite')` directly, with no fallback branch. That module was introduced in **v22.5.0** (requires `--experimental-sqlite`), and has been available without the flag since **v22.13.0** (same as v23.4.0); **v20 has no such module at all**, so `require` throws `ERR_UNKNOWN_BUILTIN_MODULE` and it will never be backported. Everything else in the code runs fine on Node 20, so the surface of the change is very narrow.

**What if you only have Node 20**: ① run the MCP in a container (the host needs no Node, first choice); ② install a Node 22 in parallel (portable build / nvm-windows / `winget install OpenJS.NodeJS.LTS`, without touching the existing 20); ③ switch to `better-sqlite3` (breaks zero-dependency, only if unavoidable).

**Two normal phenomena**: `ExperimentalWarning: SQLite is an experimental feature` appears on 22.x (promoted to RC from v24.15.0), and the start command already adds `--no-warnings`; the container entrypoint **hard-checks** `>= 22.13` — 22.5–22.12 with `--experimental-sqlite` actually works, but the entrypoint does not add the flag for you, so it exits immediately.

---

## 3 Build and start

### 3.1 First confirm the Docker engine is really usable (the most common blocker on Windows)

CLI installed ≠ engine usable. Typical bad state: `docker --version` prints something, but every command returns 500.

```bash
docker version --format '{{.Server.Version}}'   # usable only if it prints a version
docker desktop status                            # on Windows, read the status directly
```

| Symptom | Handling |
|---|---|
| Everything 500 / `unable to start` | Right-click the tray icon → Restart; if that fails, `wsl --shutdown` then reopen (as administrator) |
| `status` shows stopped | Start Docker Desktop and wait for the tray icon to turn green (1–3 minutes the first time) |
| Message that virtualization is not enabled | Enable VT-x/SVM in BIOS, or `wsl --update` |

> The first `docker build` pulls `node:22-alpine` (about 50 MB), so access to Docker Hub is required; in mainland China you may need a registry mirror.

### 3.2 One command: build + full acceptance (recommended)

```bash
cd mylife-finance-skill
node scripts/docker-build-verify.mjs        # returns 0 only if all 7 groups pass; cleans up test containers/volumes at the end
```

| Group | What it verifies |
|---|---|
| 1 daemon | Engine is reachable (otherwise it stops immediately and prints the fix) |
| 2 build | `docker build` succeeds + the image exists |
| 3 in-image runtime | Node ≥ 22, `node:sqlite` loads |
| 4 container start | `/health` ready within 90s, `toolCount=43`, `transport=streamable-http` |
| 5 MCP protocol | Returns `Mcp-Session-Id`, `tools/list` returns 43, notification 202 |
| 6 write and isolation | Recording succeeds, new tenant seeded with 137 categories, bob cannot see alice, forged `userId` ineffective, `user_create` rejected, invalid userId 400 |
| 7 data persistence | Data still there after `docker restart` (the `/data` volume works) |

Common switches: `--no-build` (only verify the existing image), `--keep` (keep the container for curl), `--port 3499` (change the host port), `--tag a:b`.

### 3.3 Manual build and start

```bash
docker network ls | grep -i octop                       # 1) find the Octop network name (default <dir-name>_default)
OCTOP_NETWORK=octop_default \
  docker compose -f docker-compose.mylife-finance.yml up -d --build   # 2) start the service
curl -s http://127.0.0.1:3458/health                    # 3) verify
```

The image tag matches `package.json` (currently `mylife-finance-mcp:1.3.0`), overridable with `MYLF_IMAGE`. A healthy `/health` returns:

```json
{"ok":true,"transport":"streamable-http","toolCount":43,"dataDir":"/data","categories":137}
```

> Easier: paste the whole `services.mylife-finance-mcp` block from `docker-compose.mylife-finance.yml` into Octop's own compose — same network automatically, no `OCTOP_NETWORK` needed.

### 3.4 Image only, no source (QNAP / Synology / any Linux)

`docker-compose.mylife-finance.yml` carries `build:` and an `external` network, so it is unusable without source. Use `docker-compose.standalone.yml` instead: `image:` only, its own bridge, published port.

| Approach | Prerequisite | build | Network | Suits |
|---|---|---|---|---|
| `docker-compose.mylife-finance.yml` | Source + Octop on the same machine | Needed | `external` → `octop_default` | One-stop on the dev machine |
| **`docker-compose.standalone.yml`** | **Image only** | Not needed | Own bridge + publishes 3458 | QNAP / Synology / any Linux |
| Paste into Octop's own compose | Octop on the same machine | Optional | Same network automatically | Least effort |

**QNAP Container Station**: ① first confirm in "Images" that `mylife-finance-mcp:1.3.0` is listed (the name comes from `RepoTags` in the tar's `manifest.json`; if it shows `<none>`, run `docker tag <ID> mylife-finance-mcp:1.3.0`); ② "Applications → Create → Docker Compose"; ③ paste the standalone file whole and change only two things: the real `image:` name and `MYLF_HTTP_TOKEN:` (**mandatory once the port is exposed to the LAN**; use the same value in the Octop connector Headers); ④ after deploying, the container shows "running"; ⑤ `curl -s http://<NAS_IP>:3458/health`.

**SSH / any Linux**:

```bash
docker compose -f docker-compose.standalone.yml up -d
docker compose -f docker-compose.standalone.yml logs -f --tail 50
docker compose -f docker-compose.standalone.yml down      # data lives in the named volume, nothing is lost
```

**Want to use the container name instead of an IP**: switch the network section to an aliased mapping and **delete `ports:`**, see §3.5 option A.

| Symptom | Cause | Handling |
|---|---|---|
| `pull access denied` / `No such image` | `image:` is wrong or the imported image was not tagged | Check the real name with `docker images` and fix it |
| `network octop_default declared as external, but could not be found` | Octop is not running on the host | Switch to standalone / delete the `networks` section |
| Compose complains the `services` key is invalid | Container Station uses an old compose | **Do not delete** `version: "3.8"` |
| Stuck in `unhealthy` | Port / environment variables inconsistent | `docker logs mylife-finance-mcp` to see what it actually listens on |
| Ledger entries gone after deleting the container | `/data` not mounted, or mounted at the wrong path | Check that both `volumes` and `MYLF_DATA_DIR` are `/data` |

### 3.5 ★ Two compose files, each starting its own stack — how to guarantee they can talk

The typical shape is one YAML for Octop and one for the MCP, **neither declaring `networks:`**. That is not a mistake, it is the default: compose creates `<project>_default` for each project, the project name is normalized from the app name typed at deploy time (underscores / case / prefixes are all out of your control), and two independent bridges are cut off from each other by the `DOCKER-ISOLATION-STAGE` chain; meanwhile "container → host LAN IP:published port" depends on userland-proxy (usually disabled on QNAP). The result: **curl works on the PC, but from inside the Octop container it cannot connect**, and the server-side counter does not grow — that is the origin of the TaskGroup error in §10.1.

Conclusion: **do not rely on default network names lining up, declare a shared network explicitly.** Three tiers, reliability from high to low:

**Option A (recommended): put both services in one compose file.** Same project = same network = names resolve naturally. The repo already ships `docker-compose.qnap-octop-mcp.yml`; three core points:

```yaml
services:
  octop:
    networks: [mylife_net]                     # ① join the shared network
  mylife-finance-mcp:
    networks:
      mylife_net:
        aliases: [mylife-finance-mcp.internal] # ② dotted alias, specifically for the Octop URL validator (§5.1)
networks:
  mylife_net: { driver: bridge }               # ③ created by this file, so both sides are on the same network
```

The connector URL becomes `http://mylife-finance-mcp.internal:3458/mcp/<username>`. **Two things you must do before merging**:

1. **Do not change a single character of the original `volumes` paths.** If it was a bind mount `/share/Container/mylife-finance-mcp:/data`, keep writing exactly that; switching to a named volume mounts an empty directory, the UI shows an empty ledger (the data is still in the old directory, but you will think it was wiped). Same for Octop's `/data/.octop`.
2. **Delete both old "applications" before deploying the merged version**: `container_name` is fixed, so the old container holds the name and you get `container name "/octop" is already in use`. Deleting an app does not delete the shared folder.

**Option B: two files are unavoidable → pin the network name.**

```bash
docker network create mylife-net        # once only; errors if it already exists, ignore that
```

Append to both files, both using `external: true`:

```yaml
# Octop
    networks: [mylife_net]
# MCP
    networks:
      mylife_net:
        aliases: [mylife-finance-mcp.internal]
# end of both files
networks:
  mylife_net:
    external: true
    name: mylife-net
```

⚠️ Order: `network create` first, then `up`, otherwise you get `network mylife-net declared as external, but could not be found`.

**Option C: both are already running, you don't want to rebuild (temporary).**

```bash
docker inspect octop -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{$v.IPAddress}}{{"\n"}}{{end}}'
docker network connect --alias mylife-finance-mcp.internal <network name from the previous step> mylife-finance-mcp
docker exec octop sh -c 'wget -qO- http://mylife-finance-mcp.internal:3458/health'   # only genuinely connected if this passes
```

`network connect` is lost when the container is recreated, so once verified go back to A/B and make it permanent.

**Criteria (inside the NAS SSH session)**:

| Check | Expected |
|---|---|
| `docker inspect octop mylife-finance-mcp -f '{{.Name}} {{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'` | The network lists **intersect** |
| `docker exec octop nslookup mylife-finance-mcp.internal` | Resolves to 172.x |
| `docker exec octop sh -c 'wget -qO- http://mylife-finance-mcp.internal:3458/health'` | `{"ok":true,...,"toolCount":43}` |
| Connect one new username, then look at `categories` from host `curl /health` | `+137` per new tenant; **no growth = requests are not arriving** |

Only when line 3 passes can the connector possibly connect. **A successful curl on the host does not count.**

**Other points about this Octop YAML**:

| Item | Explanation |
|---|---|
| `OCTOP_DEFAULT_PASSWORD` | When 18088 is exposed to the LAN this is the only way in — use a strong password and change it right after the first login |
| `volumes: /share/Container/octop:/data/.octop` | All Octop state (accounts / agents / skills / connectors) lives here, **do not delete** |
| `OCTOP_PORT` | In-container port, must match the right-hand side of `ports` |
| `depends_on` | Only guarantees start order, **not health**; MCP cold start takes 2–3s, if the first probe fails wait 10s and try again |
| Keep `ports: 3458` or not | Delete it if only Octop uses it; keep it if a second WorkBuddy on the PC connects directly, **and then `MYLF_HTTP_TOKEN` is mandatory** |

---

## 4 Install the skill

```bash
node scripts/pack-octop-skill.mjs                         # repack after editing SKILL.md
OCTOP_HOME=/data/.octop ./install.sh --agent main --user alice
```

Under Docker, `~/.octop` lives in the container:

```bash
docker exec -it <octop container> sh
unzip -o mylife-finance-skill-1.3.3.zip -d /data/.octop/agents/main/skills/
```

You can also upload `dist/mylife-finance-skill-1.3.3.zip` directly on the console's "skill packages" page. On-disk layout: `skills/mylife-finance/{SKILL.md,references/tools.md}`.

---

## 5 Register the MCP connector (the only step that must be done by hand)

Custom MCPs are stored in the control plane `octop.db`; the official surface only exposes the UI and no stable write API, and editing the DB directly will be trampled by the upgrade migration.

Console → **Connectors** → add a custom MCP:

| Field | Value |
|---|---|
| Type | Streamable HTTP |
| URL | `http://mylife-finance-mcp.internal:3458/mcp/alice` (**a bare container name is judged a public address, see §5.1**) |
| Headers | Only needed when `MYLF_HTTP_TOKEN` is set: `Authorization: Bearer <token>` |

After saving, attach it to the "main" agent and confirm the skill is enabled: `octop skills list --agent main`.
(When calling `octop skills` inside the container via `docker exec`, the service must be running.)

**For English, append `?lang=en` to the URL**:

```
http://mylife-finance-mcp.internal:3458/mcp/alice?lang=en
```

That parameter is **stored as this user's account default language** (the `user_prefs` table), so from then on:

- `tools/list` descriptions and error messages for this agent come back in English;
- when this person opens the workbench in a browser (`http://<host>:3458/`) it is **English by default** — across devices, browsers and container restarts;
- to peek back at Chinese, click **ZH** in the workbench header (this browser only; closing the browser restores the default);
- the reverse works too: `?lang=zh-CN` switches the default back to Chinese;
- the write happens **after** authorisation, so hitting `/mcp/someone-else?lang=en` with your own token only returns 403 and cannot change anyone else's default.

### 5.1 ★ Entering the container name reports "HTTPS is required"

For `http://` the connector validator only allows three kinds of hosts: **private IP literals** (10./172.16-31./192.168./127.), `localhost`, and names ending in **`.local` / `.internal` / `*.docker.internal`**. `mylife-finance-mcp` is none of these, so it reports:

> `「mylife-finance-mcp」会被当作公网地址，必须使用 HTTPS。…`
> ("mylife-finance-mcp" would be treated as a public address — HTTPS is required. …)

Two ways out:

- **A. Add a `.internal` alias (recommended, no extra port exposure)**: in compose change `networks` from a list to a mapping `aliases: [mylife-finance-mcp.internal]`, rebuild with `up -d`, and use the alias in the URL. Verify first: `docker exec <octop> sh -c 'wget -qO- http://mylife-finance-mcp.internal:3458/health'`.
- **B. Use the NAS LAN IP**: `ports: ["3458:3458"]`, URL `http://192.168.x.x:3458/mcp/alice`. ⚠️ Once the port is exposed to the LAN, **`MYLF_HTTP_TOKEN` is mandatory**, otherwise anyone on the same subnet can read and write any ledger.

> An alias can only resolve if both containers are **on the same docker network**. Across networks, connect them per §3.5 first, then come back and fill in the URL.
> One more pitfall: the username in the URL is **case-sensitive**; `Admin` and `admin` are two independent tenants, and a first visit with the capitalized form shows an empty ledger (only the 137 default categories were seeded), which is easily mistaken for "data lost".

### 5.2 ★ Workbench and dashboard (open directly in a browser)

MCP and the workbench **share port 3458** — no second process, no extra port:

| Address | Content |
|---|---|
| `/login` | Login page |
| `/` | Interactive workbench (11 tabs + Excel import; tab screenshots in [README §3.1](../README.en.md#31-screenshots)) |
| `/admin` | User management (admin only): create accounts, issue tokens, reset passwords, disable |
| `/account` | Change your own password, kick other devices |
| `/dashboard.html` | Dashboard snapshot of the **currently logged-in user** (one file per user) |
| `/api/*` | Workbench REST (for scripts / your own pages) |
| `/info` | Service self-description JSON (credential required, echoes userId and role) |

**Login**: on first start with no accounts an admin is created automatically, the password is in `/data/ADMIN-PASSWORD.txt` (the log also prints the path); cookie `mylf_sid` (`HttpOnly; SameSite=Lax; Max-Age=30 days`), pages redirect 302 when not logged in, `/api/*` returns 401. Convenience form `/?token=<your own MCP token>` — after validation it swaps in a cookie and wipes the token from the address bar, handy for bookmarks.

**The URL returned by `dashboard_build`**: the `path` in the tool result is a **container-internal path**, and Octop is another container that cannot read it. To get a clickable full URL you must set:

```yaml
    environment:
      MYLF_PUBLIC_BASE_URL: "http://192.168.130.8:3458"   # the address you actually visit, with port, no trailing slash
```

If unset it returns `url: null` + `hint` (deliberate: the server cannot know the address the browser uses, and the Host Octop requests with is the `.internal` name only containers can resolve).

**Security boundary in one sentence**: identity comes only from server-side credentials (`x-user-id`, `?userId=` are ignored outright); holding someone's token means being that person; **there is no intra-team privilege split** (no read-only members / shared ledgers) — for that, one instance per person; the session cookie travels over http and can be sniffed on the same subnet, acceptable on a home LAN, use HTTPS if you need more.

**Page cheat sheet** (menu order: Home · Transactions · Reports · Manual Entry · Receivables/Payables · Budget · Accounts · Categories · Projects · Members · Merchants):

| Page | Description |
|---|---|
| **Home** | Eight cards: this year's income / expense / balance + cumulative bookkeeping days + cumulative transaction count + this month's income / expense / balance. Mixed trend chart (income and expense bars + balance line); two pie charts (this year / this month expense by top-level category); "this month's transactions" split into source account / target account, top-level / second-level category |
| **Transactions** | Year dropdown defaults to the current year (2024–2035); date-range control (dual-month calendar + 9 quick ranges on the left + clear/confirm), picking a non-full-year range clears the year automatically; filters by type / account / member / merchant / project / one- and two-level category. The list is **paginated**: default 20 rows/page, selectable 20/50/100/200/500/1000, with page numbers, jump box and total count at the bottom; totals come in **two rows** — this page + all (summed across pages under the current filter). Sticky header, list fills the viewport |
| **Reports** | Default date = **this year** (reset also returns to this year); one filter set (type / date / account / member / merchant / project / note) produces **ten pie charts**: income type, expense type, and account / member / merchant / project each **split into income stats and expense stats**, with fixed definitions that do not change with "type" (type only filters data). Data at `GET /api/reports/overview` / tool `report_overview` |
| **Manual Entry** | Type · date (to the second) → account · amount → top-level · second-level category → member · merchant · project · note · tags; dropdowns sorted by usage frequency (`GET /api/selectors`) |
| **Receivables / Payables** | Statuses: `Pending` / `Partially settled` / `Settled` / `Overdue` (the Chinese UI shows 待结清 / 部分结清 / 已结清 / 已逾期) |
| **Budget** | Filter by year and month; two levels, year / month, with the monthly budget nested under the yearly one; adding only lists top-level categories |
| **Accounts** | New accounts can carry a card number / note; **changing the balance posts a "balance adjustment" transaction for the difference** (upward as other income, downward as other expense), so the balance always equals "opening + transactions" |
| **Categories** | Expense / income side by side, two-level tree; **top-level rows carry a background tint and are collapsed by default** (click the arrow to expand, the expanded state survives a refresh); **category names are globally unique within the same type**, a clash is blocked on the spot and tells you what it is attached to; duplicate scan / merge at the top |
| **Projects / Members / Merchants** | Add, edit and delete each; the merchant category is a top-level dropdown, colors come from a picker |

> "Fills the bottom" is computed from the viewport (`calc(100vh - 148px)`, sticky header); narrower than 860px it degrades to `max-height:60vh` so buttons are not pushed out.

---

## 6 Multi-user isolation (the important part)

**Two legs: the username in the URL (partitioning) + credential ownership (authorization).** The URL alone is not enough — up to 1.1.1 the token was global, so renaming let you read and write other people's ledgers.

```
alice's token → /mcp/bob   → 403
alice's token → /mcp/alice → 200
```

### 6.1 Three kinds of credentials, each bound to one person

| Credential | Used for | Binding |
|---|---|---|
| Session cookie `mylf_sid` | Browser workbench | HMAC-signed, payload contains userId, invalidated on password change |
| Per-user MCP token | Octop connector / curl | sha256 stored in the DB, bound to a unique userId |
| Legacy `MYLF_HTTP_TOKEN` | Smooth upgrade from 1.1.1 | Represents only `MYLF_HTTP_TOKEN_USER` (default `admin`) |

**Any identity a client claims for itself does not count**: `x-user-id` and `?userId=` are ignored entirely.

### 6.2 Where accounts come from

On first start (`users.json` empty) an admin is created automatically: username `MYLF_ADMIN_USER` (default `admin`), password `MYLF_ADMIN_PASSWORD` (random if unset, written to `/data/ADMIN-PASSWORD.txt`), and flagged **password change required** — after login you are forced to `/account` and cannot proceed until you change it. This step is hard-wired: otherwise that initial password in the volume is effectively a long-term credential (visible directly in File Station).

```
Log in at /login → top-right "User management" (/admin)
  → New user: username (= tenant ID, same as the connector URL), note, initial password, role
  → On success the user's MCP token is shown **exactly once** — copy it into the connector
```

| Path | Who can enter | Purpose |
|---|---|---|
| `/` | Logged in | Bookkeeping workbench (only your own data) |
| `/account` | Logged in | Change password, sign out other devices |
| `/admin` | Admin only | User list (last login / token usage), create, reset, rotate token, disable, delete, audit trail |
| `/api/admin/audit` | Admin only | The latest 50 audit events |
| `/logout` | Logged in | Log out and clear the cookie |

### 6.3 Permission matrix

| Operation | Member | Admin |
|---|---|---|
| Read / write your own ledger | ✅ | ✅ |
| Read someone else's ledger (change the URL name) | ❌ 403 | ❌ 403 |
| `/admin` and `/api/admin/*` | ❌ 403 | ✅ |
| Disable / delete users, reset passwords, rotate tokens | ❌ | ✅ |
| Disable or delete the **last admin** | — | ❌ 400 (prevents locking yourself out) |

> **Being an admin does not mean you can read other ledgers.** Managing accounts is not reading data on their behalf — "can reset your password" already means "can get in", so there is no need to open an implicit escalation hole.

### 6.4 Upgrading from 1.1.1 (must read for existing deployments)

1.1.1 had only one string, `MYLF_HTTP_TOKEN`, and the URL may still contain a capitalized `Admin`. After upgrading you get 403, because a token now belongs to exactly one user.

```yaml
# Option 1 (recommended): migrate in one step
MYLF_HTTP_TOKEN: "the old global token"
MYLF_HTTP_TOKEN_USER: "Admin"      # must match the segment in the Octop URL exactly (case-sensitive)
# then log in at /login → user management → create an account for each person → switch to their own token → delete the two variables above → restart
```

Option 2: create an account whose username is exactly `Admin` and use its token; the URL stays unchanged.
⚠️ `Admin` and `admin` are two independent tenants with two separate data sets; creating the wrong one shows an empty ledger (only the 137 default categories).

### 6.5 Managing users from the command line (no browser)

```bash
docker exec mylife-finance-mcp node src/cli.js list
docker exec mylife-finance-mcp node src/cli.js add alice --label wife
docker exec mylife-finance-mcp node src/cli.js passwd alice
docker exec mylife-finance-mcp node src/cli.js token alice         # rotate and print the new value
docker exec mylife-finance-mcp node src/cli.js disable alice
docker exec mylife-finance-mcp node src/cli.js del alice           # deletes the account only, the ledger is kept
docker exec mylife-finance-mcp node src/cli.js del alice --purge   # deletes the ledger too (irreversible)
```

`add` / `passwd` without `--password` generate a random readable password and flag it for change; `list` shows the last login and a list of "deleted but data still present". **None of this needs a restart** (`/data/users.json` is re-read on every request).

### 6.6 Other isolation details

| Item | Behavior |
|---|---|
| `user_create` | Removed from the HTTP tool list, calling it errors (accounts can only be created by an admin) |
| `user_list` | Returns only yourself |
| New tenant | First access creates the tenant automatically and seeds **137 default categories** (18 top-level + 119 second-level; 109 expense / 28 income); set `MYLF_HTTP_AUTO_TENANT=0` to disable auto-provisioning |
| `categories` count | It is the **row count of the whole database** (all users summed): 137 with only `default`, 411 after three people have been in |
| Username | Letters, digits, `.`, `_`, `-` and Chinese characters, 1–64 chars; Chinese must be URL-encoded, pinyin or an employee ID is recommended |

### 6.7 Is "URL binds user + token" enough?

**The username in the URL is not the authorization basis; the token is.** The server looks up the token's owner by sha256, then the URL segment does exactly one thing: compare against the token owner, 403 on mismatch.

| What you do | Result |
|---|---|
| Change the URL name (token unchanged) | 403 |
| Change the token (URL unchanged) | 403 |
| URL only, no token | 401 |
| Obtain someone's token | You are that person — by design |

So the whole value of the URL segment is **guarding against slips** (preventing alice's connector from being pointed at bob's address and silently writing to the wrong ledger). Each of the three preconditions you drop costs one level of strength:

1. **Put the token in a Header, not the URL.** The server also accepts `?token=` (used for the first-login cookie swap), but the full URL ends up in Octop logs, reverse-proxy access logs, browser history and Referer.
2. **One token per person** (the default; creation / rotation shows the plaintext only once).
3. **Understand that plain HTTP is the ceiling**: packet capture on the same subnet is enough to impersonate. Octop-only → use the `.internal` alias and do not publish 3458, the boundary is then the docker network; for a phone / another PC → HTTPS is mandatory (`mylife-https` 8443 → 3458) plus `MYLF_COOKIE_SECURE=1`.

**Conclusion**: enough, but what it buys is **revocation granularity down to the person**, not resistance to attack. Incident path: disable the account (session + token die together) → rotate the token → change the password (all sessions drop), all clickable in the workbench.

### 6.8 Deleting a user: the ledger stays, the name cannot be freely reused

Deleting an account **is not** deleting the ledger: one entry disappears from `users.json`, but the data for that `user_id` is still in SQLite. If the same name could simply be recreated, the new account's first visit would be recognized as the old tenant by `ensureTenant` and **show the previous person's entire ledger** (a real account-crossover risk that has been fixed).

1. `DELETE /api/admin/users/<id>` without `purge` returns 400 directly and reports "how many records are under this name". `?purge=0` deletes only the account and leaves a tombstone; `?purge=1` wipes all of that tenant's business tables in a transaction and then deletes the tenant row, after which the same name can be recreated.
2. Recreating a name that has a tombstone is rejected unless you explicitly "take over the old ledger" (checkbox on the admin page / `cli.js add --reclaim`).
3. Deleting an account also cleans up that user's dashboard files.

> Rule of thumb: **new account for the same person → take over; a different person → a different name.** Giving the same name to two people is the only path that can truly cross accounts.

### 6.9 Audit and usage traces

| File | Content |
|---|---|
| `/data/audit.log` | NDJSON, rotates to `.1` past 1 MB (one generation kept) |
| `/data/usage.json` | Per person `lastLoginAt` / `lastTokenAt` / `lastIp` |

Coverage: login success/failure/rate-limited, `?token=` login swap, logout, password change, signing out other devices, create/delete/disable/reset/rotate token, non-admin access, MCP 403 for privilege violations and 401 for invalid tokens. **Passwords and tokens are never logged in plaintext** (any key matching `pass|pwd|token|secret|cookie|authorization` is masked, guarded by test assertions).

Usage traces live separately in `usage.json` rather than being crammed into `users.json`: every token call counts as one use, and mixing that into the read-modify-write of the credential file would widen the window for lost updates under concurrency, while one bad write could even corrupt the password hashes.

To view: "recent operations" at the bottom of the admin page (last 50), or `docker exec mylife-finance-mcp tail -n 20 /data/audit.log`.

Since 1.3.3 these events are **also printed one line each to `docker logs`** (`[mcp-http] audit ev=... `), so login failures and privilege violations are visible without entering the container; see §10.2 for the split of duties and the levels.

### 6.10 What it protects against, and what it does not

- **Protects against**: strangers on the same subnet (when using the internal alias or HTTPS), insiders who mistype the URL and cross ledgers, people who get someone's connector URL but not the token, people who want to keep using an old token after leaving (disable and it dies).
- **Does not protect against**: someone who has a person's token (the token *is* that person's identity), plaintext HTTP sniffing, server root (can read `/data/finance.db` and `/data/session.key` directly).
- **No internal privilege split**: there are no read-only members / shared ledgers. For a split, give each person an instance (their own data directory and port).

---

## 7 Single-user local (stdio)

```json
{ "command": "node", "args": ["C:/zzytest/mylife-finance-skill/server.js"] }
```

When adding a custom MCP in the console choose stdio and fill in the two items above. `userId` is always `default`, using `~/.mylife-finance/finance.db`.

| | stdio | Streamable HTTP |
|---|---|---|
| Suits | Octop and Node on the same machine | Docker / remote / multi-user |
| User isolation | Weak (single user) | Strong (URL carries + credential ownership) |
| Prerequisite | Local Node ≥ 22.13 | Docker only |

> ⚠️ stdio uses the Node on the machine where Octop runs. With only Node 20 it crashes immediately on `require('node:sqlite')`. Two ways out: switch to the container approach in §3, or upgrade the local Node to 22.13+ / 24.x.

---

## 8 Environment variables

| Variable | Default | Description |
|---|---|---|
| `MYLF_HTTP_PORT` | `3458` | Listen port (MCP + workbench share it) |
| `MYLF_HTTP_HOST` | `0.0.0.0` | Listen address; must be `0.0.0.0` inside the container |
| `MYLF_DATA_DIR` | `~/.mylife-finance` | Data directory; `/data` in the container. Accounts at `/data/users.json`, session key at `/data/session.key` |
| `MYLF_ADMIN_USER` | `admin` | Admin created on first start (only takes effect when `users.json` is empty) |
| `MYLF_ADMIN_PASSWORD` | random | If unset, generated randomly and written to `/data/ADMIN-PASSWORD.txt` |
| `MYLF_SESSION_SECRET` | auto-generated | If unset, generated into `/data/session.key`. **Take it with you when backing up**, otherwise everyone must log in again |
| `MYLF_COOKIE_SECURE` | empty | `1` = add `Secure` to the cookie. **Set it only behind HTTPS**; under plaintext the browser drops the cookie and it looks like "login succeeds but a refresh goes back to the login page" |
| `MYLF_HTTP_TOKEN` | empty | Legacy global token, represents only `MYLF_HTTP_TOKEN_USER`. Do not use it for new deployments (§6.4) |
| `MYLF_HTTP_TOKEN_USER` | `admin` | Username the legacy token is bound to (case-sensitive) |
| `MYLF_HTTP_AUTO_TENANT` | `1` | `0` disables auto-provisioning of tenants for new users |
| `MYLF_PUBLIC_BASE_URL` | empty | Public base URL (e.g. `http://192.168.130.8:3458`). Only when set does `dashboard_build` return a clickable URL |
| `MYLF_LOG_LEVEL` | `info` | stdout log level: `off` / `info` / `debug`. See §10.2 |
| `MYLF_LOG_JSON` | empty | Set to `1` for NDJSON output, handy for log shipping |
| `MYLF_WB_PORT` / `MYLF_WB_USER` | `3457` / `default` | Used only by the local `workbench.js`, not needed in the container |

---

## 9 Backup and migration

```bash
# backup
docker run --rm -v mylife-finance-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/finance-$(date +%F).tar.gz -C /data finance.db

# restore
docker run --rm -v mylife-finance-data:/data -v "$PWD":/backup alpine \
  sh -c "tar xzf /backup/finance-YYYY-MM-DD.tar.gz -C /data"
```

WAL is enabled, so for a hot backup either stop the container first or use `sqlite3 finance.db ".backup /data/bak.db"`. **Do not forget `users.json` / `session.key` / `usage.json`** (especially important when moving to another machine).

---

## 10 Troubleshooting

| Symptom | Cause | Handling |
|---|---|---|
| Octop tool list is empty | MCP URL unreachable | `docker exec <octop> wget -qO- http://mylife-finance-mcp:3458/health` |
| Connection timeout | The two containers are on different networks | Connect them per §3.5, or put them in the same compose file |
| 401 | No credential or wrong format (**`Bearer ` needs the space**) | `Authorization: Bearer <token>`; use `/login` for the workbench |
| **403: credential belongs to "a" cannot access /mcp/b** | Using A's token against B's name (correct interception) | Make the URL and the token belong to the same person |
| 403 despite the same name | Case mismatch | Check the spelling in `/admin`, or set `MYLF_HTTP_TOKEN_USER` |
| Login says wrong username or password | The random password was not found | `/data/ADMIN-PASSWORD.txt` or the start of `docker logs` |
| Forgot the admin password | No self-service recovery | `docker exec ... node src/cli.js passwd admin` |
| Immediately bounced back to `/login` after logging in | `/data` not writable so `session.key` generation fails, or the key changes on every restart | Check the mount and permissions; include `session.key` in backups |
| Workbench only shows your own data | **By design** | To see someone else's ledger, log in as that person |
| New user sees an empty ledger | A new tenant was created (137 default categories) | Historical data is not moved automatically, see §13 |
| `unhandled errors in a TaskGroup` | The Python client on the Octop side crashed, the real cause hides in the sub-exception | Locate it with the three steps in §10.1, nine times out of ten it is a Header or the network |
| 400 invalid userId | The URL contains `/`, a space, or is too long | Use a simple identifier like `alice`, `u001` |
| Skill does not take effect | Not enabled, or the wrong agent | `octop skills list --agent <id>` |
| Category tree is empty | Auto-provisioning is off and the user does not exist | Remove `MYLF_HTTP_AUTO_TENANT=0`, or create the user first |
| Container won't start, the log mentions the Node version | Base image too old | Switch to the latest `node:22-alpine` (≥22.13) |
| The `dashboard_build` path won't open | It is a container-internal path | Set `MYLF_PUBLIC_BASE_URL`, or open `/dashboard.html` in the browser |

### 10.1 How to investigate `unhandled errors in a TaskGroup (1 sub-exception)`

This sentence comes from Python 3.11+'s `asyncio.TaskGroup`: when any subtask throws, the outer layer throws this one message uniformly, the real cause is in the `sub-exception`, and Octop does not unwrap it — **the message itself carries no diagnostic information at all**.

```bash
# ① the container is alive and the port is really published
docker ps --filter name=mylife-finance-mcp --format '{{.Status}}  {{.Ports}}'
# ② can it be reached from inside the Octop container (/health needs no token)
docker exec <octop container> sh -c 'wget -qO- http://<MCP address>:3458/health'
# ③ do a real MCP handshake with the auth header
curl -si -X POST http://<MCP address>:3458/mcp/alice \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Authorization: Bearer <token>' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}'
```

| What you see | Meaning | Handling |
|---|---|---|
| `200` + `Mcp-Session-Id:` | The server is perfectly fine, the problem is on the Octop side | Look at the sub-exception in the Octop backend log |
| `401` (plain text) | Wrong header (regex `^Bearer\s+(.+)$`) | Make it `Authorization: Bearer <token>` |
| `405` | Path is right but the method is wrong; this implementation does not provide SSE push | Choose `streamable_http` as transport, probe with POST |
| `404` | Path is not `/mcp/<userId>` | Complete it |
| Connection refused / timeout | Network layer | Confirm the IP is the host's LAN IP (not the docker bridge), the port is published, the firewall allows it |

> ★ `/health` does **not** need a token, `/mcp/*` **does**. So "`/health` works but the connector errors" is almost always a token-header problem, no need to suspect the network.

**★ Same machine, different docker networks (most common on QNAP/Synology)**: the two containers are on the same NAS but their IPs belong to different subnets (e.g. `172.29.0.2` and `172.29.4.2`) ⇒ cross-bridge traffic is blocked by `DOCKER-ISOLATION`; and container → host LAN IP published port depends on userland-proxy (usually disabled on QNAP). Symptom: the PC can curl `/health`, the Octop container cannot, and it still reports that uninformative TaskGroup error.

**Corroborating signal**: `categories` in `/health` is the row count of all categories in the database, and it grows by 137 for every **new** userId that connects successfully. If it **never changes** no matter how often you probe a username, the requests are not reaching the server at all — a network problem, stop checking the token.

**Solution**: put the MCP on Octop's network (no need to publish the port):

```bash
docker inspect <octop container> -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}={{$v.IPAddress}} {{end}}'
docker network connect --alias mylife-finance-mcp.internal <network name> mylife-finance-mcp
docker exec <octop container> sh -c 'wget -qO- http://mylife-finance-mcp.internal:3458/health'
```

Change the connector URL to `http://mylife-finance-mcp.internal:3458/mcp/<username>`. If the alias does not resolve, fall back to the MCP's IP on that network (also a private IP, so it passes the validator), the downside being that the IP changes when the container is recreated. `network connect` is temporary — **for a permanent fix see §3.5** (one compose file, or a pinned network name + `external: true`).

### 10.2 Logs: one line per tool call (since 1.3.3)

Up to 1.3.2, `docker logs` printed a few banner lines **at startup only** and then went silent — the model would say "I recorded it" and the log showed nothing, leaving you to guess. Since 1.3.3 there are two places to look:

| Where | What | When |
|---|---|---|
| `docker logs mylife-finance-mcp` | startup banner (version / start time / whether the data dir is writable) + **one line per tool call** + auth failures / privilege violations + abnormal HTTP requests | Live triage: "did it connect / did it error / is it slow" |
| `/data/audit.log` | NDJSON: login, password change, user create/delete, 403 privilege violations, **sensitive tool calls** (who deleted or merged what) | After the fact: who did what, when, from which IP |

Levels via `MYLF_LOG_LEVEL` (default `info`):

| Level | Output |
|---|---|
| `off` | Startup banner only |
| `info` (default) | Banner + one line per `tools/call` + audit events + failed requests (4xx/5xx) + exceptions |
| `debug` | Plus `initialize`/`tools/list`/`ping`, every request, tool arguments (masked), ignored fields |

What `info` looks like (all fields are `k=v`, so plain `grep` works):

```
[mcp-http] listening on http://0.0.0.0:3458
[mcp-http] up v=1.3.3 pid=1 at=2026-12-05T04:00:14.747Z dataDir=/data writable=1 log=info
[mcp-http] tool userId=alice name=tx_add ok=true ms=8 size=465
[mcp-http] tool userId=alice name=tx_update ok=false ms=3 size=16 err="Invalid date: 2026/13/01"
[mcp-http] audit ev=mcp.forbidden userId=alice ip=192.168.130.20 d.urlUser=bob d.path=/mcp/bob
[mcp-http] audit ev=tool.call userId=alice ip=192.168.130.20 d.name=tx_delete d.ok=true d.ms=6
[mcp-http] http userId=- status=401 ms=1 POST /mcp/alice
```

How to read it:

- **`tool ... ok=false`** = it connected; the tool failed, look at `err=` (usually a mistyped argument or a bad date).
- **No `tool` line at all but Octop says it called** = the request never reached the server (URL / token / network); check `http ... 401/403` or §10.1.
- **Large `ms=`** (thousands) = slow, not a connectivity problem. The first call is slower (tenant creation + seeding 137 categories); afterwards it should be single-digit milliseconds.
- **`writable=0`** = `/data` is not writable, which shows up as "connects, but every write fails" — fix the mount permissions first.

Notes:

- **No financial data in logs**: by default only tool name, duration, result byte count and error reason are logged; arguments appear only at `debug`, and any key matching `pass|pwd|token|secret|cookie|authorization` is masked (the same rule as the audit log).
- **Sensitive tools get an extra audit entry**: `tx_delete`, `category_*` (add/update/delete/merge/dedupe), `account_*`, `user_create`, `*_delete`, `import_from_mylife`. Everyday `tx_add` is deliberately excluded — one line per minute would rotate the 1 MB `audit.log` away within hours, exactly when you need it.
- **Log caps**: all three compose files ship `logging: max-size 10m / max-file 3` (about 30 MB at most). Docker's default `json-file` driver **does not rotate**; without a cap it will eventually fill a NAS disk.
- **Log shipping**: set `MYLF_LOG_JSON=1` to switch output to NDJSON (`{"t","level","tag",...}`).

```bash
# One person's calls only
docker logs mylife-finance-mcp | grep 'tag tool' | grep userId=alice
# Who deleted something (sensitive tools all land in the audit log)
docker exec mylife-finance-mcp grep tool.call /data/audit.log | tail -20
```

---

## 11 Known limits (honest disclosure)

1. **The MCP must be registered by hand**, there is no stable API.
2. **`dashboard_build` produces a container-internal file**: it can be opened in a browser via `/dashboard.html` (with `MYLF_PUBLIC_BASE_URL` set the tool returns the URL directly), but that chart cannot be rendered inline in an Octop conversation; for numbers use `report_monthly` / `report_by_category` / `report_budget`.
3. **`import_from_mylife` does not work inside the container by default**: mount MyLifeOS's `mylife-os.db` into the container and pass `dbPath`.
4. **`workbench.js` is not containerized**: it is meant for people to click on; in the container use the workbench that `server-http.js` serves on the same port.
5. **No MCP session validation**: `initialize` issues `Mcp-Session-Id` but does not enforce it (to stay compatible with clients that do not echo it). Acceptable on an intranet; if exposed publicly add `MYLF_HTTP_TOKEN` and put TLS in front.
6. **The image has never been `docker load`ed on a real Docker host** (the dev machine has no Docker engine). What has been verified is in §14.3, watch the output on the first load.

---

## 12 Connecting a second client (another WorkBuddy on the LAN / phone)

**Yes, and it shares the same ledger.** MCP is stateless HTTP, the ledger exists only on the server; the number of clients does not affect consistency. In practice two independent processes writing alternately and concurrently 30 times gave 0 failures and consistent reads, with `journal_mode=wal`, `busy_timeout=5000`.

1. Change the compose port to `"3458:3458"` (the default `127.0.0.1:3458:3458` is host-only);
2. **Also set `MYLF_HTTP_TOKEN`**, otherwise anyone on the same subnet can read and write any ledger;
3. Verify from the other machine:

```bash
curl -s http://<host IP>:3458/health
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://<host IP>:3458/mcp/zhang \
  -H "Authorization: Bearer <your-token>" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'
```

Client (WorkBuddy "Connectors → Custom connector → Configure MCP"):

```json
{ "mcpServers": { "mylife-finance": {
  "type": "streamableHttp",
  "url": "http://192.168.1.20:3458/mcp/zhang",
  "headers": { "Authorization": "Bearer <your-token>" }
} } }
```

| Item | Explanation |
|---|---|
| `type` | Must be **camelCase** `streamableHttp`; all-lowercase is not recognized by the client and fails silently |
| Last segment of `url` | Decides which ledger you see: same name = same ledger, different name = a new empty ledger |
| `headers` | Must be **that user's own token**; using A's token with `zhang` gives 403 |
| After saving | You still have to **enable it manually** in the connector list, otherwise the tools are not loaded |
| Skill layer | Separately, unzip `dist/mylife-finance-skill-1.3.3.zip` into `~/.workbuddy/skills/mylife-finance/` on that machine |

If the client forces the URL to end with `/mcp`, use the query-parameter form: `http://192.168.1.20:3458/mcp?user=zhang` (verified equivalent).

**Do not mix the two sets**: the local WorkBuddy uses `%USERPROFILE%\.mylife-finance\finance.db`, the server uses `/data/finance.db`, and **they are not connected**. Do not double-write "one entry locally, one entry on the server" — the two databases never merge automatically.

---

## 13 Moving a local ledger to the server

The local database is `C:\Users\<you>\.mylife-finance\finance.db`, with data under the name `default`.

```bash
# 1) stop the local MCP/workbench and the container first, so you don't copy a half-written state
# 2) export via the SQLite backup interface (merges WAL automatically)
node -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('C:/Users/zhouz/.mylife-finance/finance.db');d.exec(\"VACUUM INTO 'C:/zzytest/finance-export.db'\");d.close()"
# 3) upload it
scp C:/zzytest/finance-export.db user@<host>:/tmp/finance.db
# 4) load it into the data volume
docker run --rm -v mylife-finance-data:/data -v /tmp:/src alpine \
  sh -c "cp /src/finance.db /data/finance.db && chown 0:0 /data/finance.db"
# 5) restart and verify
docker restart mylife-finance-mcp && curl -s http://127.0.0.1:3458/health
```

**How to line up the username**: the least effort is to point the connector at `/mcp/default` and the data is visible as-is; if you want a meaningful name, edit the DB (`users` + 8 business tables, 9 `UPDATE ... SET user_id=...` statements in total, committed in a single transaction).

Self-check after moving: stop thinking about `curl -H 'x-user-id: ...'` (it no longer works). Call `report_monthly` once with that user's token to see whether the counts match the pre-migration numbers, or log in to the workbench and look at the home page summary.

---

## 14 Producing an image archive on a machine without Docker

The machine where you edit code has no Docker (or the engine won't start), and you want to import directly on a server/NAS that has Docker. The approach is to **assemble the image archive yourself**: pull the official `node:22-alpine` layers from the registry (not one byte changed), pack the application files as a new layer, and wrap them in a tar in the target format.

```bash
node scripts/build-image-tar.mjs --gzip                  # → dist/*.tar + *.tar.gz
node scripts/build-image-tar.mjs --registry https://docker.1ms.run   # switch registry
node scripts/build-image-tar.mjs --tag mylife-finance-mcp:1.3.3 --platform linux/amd64
node scripts/build-image-tar.mjs --format oci            # for containerd / podman
```

The script follows **Registry v2 standard authentication**: it sends a request first, and on 401 exchanges for a token per the realm in `WWW-Authenticate` and retries; official source, mainland mirrors and anonymous proxies all work. The default source is `docker.m.daocloud.io` (the previous default `dockerproxy.net` before 1.2.2 is unreachable), with `https://docker.1ms.run` as an alternative.

### 14.0 Don't confuse the two archive formats (the number one cause of "invalid import format")

| | **docker (default)** | oci (`--format oci`) |
|---|---|---|
| Root | `manifest.json` + `<cfg-sha>.json` + `<layer-id>/layer.tar` + `repositories` | `oci-layout` + `index.json` + `blobs/sha256/*` |
| Layer | uncompressed `layer.tar` | raw gzip blob |
| Recognized by | Same as `docker save`: Docker 20.10–27, Container Station, Synology, `docker load` | containerd / podman only |
| Not recognized by | —— | **`docker load` on Docker ≤24**, **QNAP Container Station**, most NAS GUIs |

Early artifacts were in the OCI layout, and QNAP rejected them as "docker format incorrect" — the file was not corrupt, the layout was wrong.

### 14.1 Loading on the target machine

**A. Linux / NAS with SSH (most reliable)**

```bash
scp dist/mylife-finance-mcp_1.3.3-linux-amd64.tar.gz user@server:/tmp/
docker load -i /tmp/mylife-finance-mcp_1.3.3-linux-amd64.tar.gz   # expect Loaded image: mylife-finance-mcp:1.3.3
docker image inspect mylife-finance-mcp:1.3.3 --format '{{.Os}}/{{.Architecture}} {{.Config.Entrypoint}}'
# expect linux/amd64 [/usr/local/bin/docker-entrypoint.sh]
docker run -d --name mylife-finance-mcp -p 3458:3458 -v mylife-finance-data:/data \
  -e MYLF_PUBLIC_BASE_URL=http://192.168.130.8:3458 \
  --restart unless-stopped mylife-finance-mcp:1.3.3
curl -s http://127.0.0.1:3458/health
```

**B. QNAP Container Station**: ① in SSH, run `uname -m` to confirm the architecture (`x86_64` uses the amd64 package; `aarch64` requires regenerating with `--platform linux/arm64`); ② "Images → Import" and pick the `.tar`/`.tar.gz`; ③ `mylife-finance-mcp:1.3.3` appears in the list; ④ create a container: port 3458→3458, mount to `/data`, **leave command and entrypoint empty**, tick auto-restart; ⑤ `curl http://<NAS_IP>:3458/health`.

> If Container Station still complains about the format, this version of it only accepts `.tar`: switch to SSH + `docker load -i` (enable SSH first under "Control Panel → Network & File Service"). To connect Octop: `http://<NAS_IP>:3458/mcp/<userId>`, the rest as in §5.

### 14.2 What is inside the archive

| Content | Explanation |
|---|---|
| 4 base layers | The official `node:22-alpine` moved over as-is (sha256 identical to the registry), decompressed to uncompressed `layer.tar` when written to disk |
| 1 application layer | `app/{package.json,server.js,server-http.js,src/**}` + `/usr/local/bin/docker-entrypoint.sh`(0755) + `/data` |
| config | Inherits the base Env, appends `NODE_ENV/MYLF_DATA_DIR/MYLF_HTTP_PORT/MYLF_HTTP_HOST`; `WorkingDir=/app`, `Entrypoint=docker-entrypoint.sh`, `Cmd=node --no-warnings server-http.js`, exposes 3458, volume `/data`, healthcheck same as the Dockerfile |
| manifest.json | `RepoTags` decides the image name after load; the order of `Layers` is the order of diff_ids |
| repositories | tag → top-level layer id, read by older tools (including some NAS) |

The size going from 58.7 MB to 163.5 MB is normal: the docker format requires uncompressed `layer.tar` (`node:22-alpine` decompresses to mostly the 149 MB Node runtime layer). If that is too big, use `.tar.gz`.

The script self-checks the structure (any mismatch → `exit 1`): `manifest.json` exists and `RepoTags` contains the target tag, layer paths must be `<64-char id>/layer.tar`, each layer carries `VERSION=1.0`, each layer's sha256 **equals** `config.rootfs.diff_ids[i]` layer by layer, the first two bytes must not be gzip, `repositories` points at the top layer, no leftover `blobs/`/`index.json`/`oci-layout`, entrypoint mode 755 and `app/server-http.js` present.

### 14.3 Compatibility and limits

- **Architecture must match**: the artifact contains a single architecture (amd64 by default). ARM devices (ARM Synology/QNAP, Oracle free tier, M-series Mac) need regeneration with `--platform linux/arm64`.
- **The target machine must be in Linux container mode**: switching Windows to Windows containers reports `cannot load linux image on windows`.
- **Image contents**: no `workbench.js` (runs the MCP only), no `scripts/`, `docs/`, `fixtures/`.
- **No signature / SBOM**, intended for internal use.
- **What has been verified (1.3.3)**: ① script structure check (application layer 28 files + 8 directories, 5 layers with matching `diff_id` layer by layer, entrypoint 755, no gzip layers); ② an independent re-check script extracted the application layer and compared it **file by file, sha256 in both directions**, against the working tree — 28/28 identical, including the new `src/logger.js`, with nothing missing from the tree; ③ all 19 structural checks pass; ④ unit and gate suites: workbench DOM 91 (zh) + 91 (en), frontend script 20, tool schema 9, **logging 28**, MCP tx contract 26, workbench API 80, HTTP surface 36, category i18n 25, and all six i18n gates; ⑤ **mutation check on the audit mirror**: removing `logger.audit(rec)` turned the "sensitive tool shows up in stdout" assertion red as expected, then the file was restored and its sha256 matched the baseline again; ⑥ the `MYLF_LOG_LEVEL=off` instance served 36 requests with **only the startup banner** in its output, proving `off` is really silent.
- **What has been verified (1.3.2)**: ① script structure check (application layer 27 files + 8 directories, 5 layers with matching `diff_id` layer by layer, entrypoint 755, no gzip layers); ② an independent re-check script extracted the application layer from the archive and it was **byte-for-byte sha256 identical to the 27 files in the working tree** (all 19 checks passed) — proving the package contains exactly the code that was tested; ③ extracting the application layer to disk and running `node server-http.js` directly (four separate instances, each on a fresh database) ran **258 tests**, all passing (`test-auth` 46 + `test-webapp-http` 36 + `test-accounts-v2` 42 + `e2e-octop-mcp` 28 + `test-workbench-v2` 80 + `test-mcp-tx-contract` 26), covering login, 403 on privilege violation, forced password change, deleting an account and recreating the same name, audit, per-user dashboard, MCP handshake and the 43-tool list, the three balance adjustment paths, transaction pagination, six-dimension reports, **the three-tier time precedence in `tx_update` (`date` with a time of day rewrites it / `date` alone keeps it / an explicit `time` wins)**, **invalid `time` and `2026-02-30` erroring out while keeping the original value**, **`00:00:00` and `tags:""` confirmed as `NULL` by reading SQLite directly**, and **both unknown-field behaviours (unknown-only → error, known field present → `ignoredFields`)**; ④ gzip header and ISIZE check on the `.tar.gz`; ⑤ six i18n gates (488 UI msgids + 133 error msgids fully translated, zero Chinese left in the English rendering of the five templates, tool descriptions structurally identical across languages, 137 unique English category names, 14 structural checks across the zh/en documents); ⑥ the new static gate `test-tool-schema.mjs` (9 checks): bidirectional comparison of each tool's `inputSchema` against the `args.*` its handler actually reads — **all four mutations made this round turned red as expected and were then restored** (removing `time` from the schema, reverting the time precedence, dropping the unknown-field guard, reverting the empty-value normalisation), proving the gate and the new assertions are not decoration. **Watch the output of the first `docker load`**, and send me the raw error if it fails.
- **The category unique index upgraded from old databases (1.2.1 and earlier)**: when the database already has same-name categories under different parents, startup only warns and skips index creation (no crash, no impact on use), and new inserts are still intercepted at the app layer; after merging in "Categories → scan duplicates" the index is added automatically on the next restart. This path was verified on a real machine (create 2 historical duplicates → start → intercept → merge → restart → index active).

Re-check the transfer:

```bash
node scripts/verify-image-archive.mjs      # by default checks the tar of the current version under dist/
```

No Docker required, it does four things: confirm it is a valid Docker Archive; that the config's version label/Entrypoint/Cmd/port/volume match the repo; **a two-way sha256 comparison of every application-layer file against the working-tree source** (nothing extra, nothing missing, nothing modified); and extract it to a temp directory and print the real run command.

### 14.4 Artifact list and checksums

`dist/` currently keeps three pieces each for 1.3.0 / 1.3.1 / 1.3.2 / 1.3.3, **889 MB** in total (everything from 1.1.x up to 1.2.4 has been cleaned up):

| Version | Artifact | Size | sha256 |
|---|---|---|---|
| **1.3.3** | `.tar` | 163.7 MB | `cd9c5f77165ec19d22bd315eb03604c95be8d97e5425cb013a9a52de47e63189` |
| **1.3.3** | `.tar.gz` | 58.5 MB | `609d7bc0d307f1dd07c89b6c51e71e7bede7b09ccbfa5a2d50e0a87126866127` |
| **1.3.3** | skill zip | 8.8 KB | `041906f464e880058ba2a800b5494fceb7019c97b0e9e04e9c19d7fe91d3ff3f` |
| 1.3.2 | `.tar` | 163.6 MB | `826a8324360b9e946916386e20266eb252e096ddf89f6ed2a5ba33eccd100463` |
| 1.3.2 | `.tar.gz` | 58.5 MB | `3481d7d84087ebb36481e0d77257f19b9fd8ef2e8c2eeb568a11392713a9f340` |
| 1.3.2 | skill zip | 8.8 KB | `041906f464e880058ba2a800b5494fceb7019c97b0e9e04e9c19d7fe91d3ff3f` |
| 1.3.1 | `.tar` | 163.6 MB | `9f6324eccfdb2b7d8c32c5af80aa3324a3768e128078b2fe5232beb3a52c79f9` |
| 1.3.1 | `.tar.gz` | 58.5 MB | `58dc81f0db2fd92a21a79be9019faf4e6b7df00fb9f69e6bd57387fa0d113115` |
| 1.3.1 | skill zip | 7.9 KB | `30af5abbcc0578766963fee9b5a9ee37b41748162e06b5d0dd21b7b745dc4e07` |
| 1.3.0 | `.tar` | 163.6 MB | `076fe94ef7b685deddd2e52c7d8ae752561a90aeebada4a31bf4efc9b198a125` |
| 1.3.0 | `.tar.gz` | 58.5 MB | `4c4cdd1f753ccec2fcb14df586b30adc3fd4130526625a7cc729e0567bebda2f` |
| 1.3.0 | skill zip | 7.9 KB | `30af5abbcc0578766963fee9b5a9ee37b41748162e06b5d0dd21b7b745dc4e07` |

Older versions have been cleaned up (artifacts deleted, checksums kept for the record — anyone still holding an old package can verify it is the genuine one):

| Version | Artifact | Size | sha256 |
|---|---|---|---|
| 1.2.4 | `.tar` | 163.5 MB | `d1cdd7f4e2ecc590a7a80af2d2286fede722549b10b52d085b2d855bf2ec42a0` |
| 1.2.4 | `.tar.gz` | 58.5 MB | `016e446f657f0ff83294c56f64d5a405ba997c55a29d44dc5d85b771bffa749c` |
| 1.2.4 | skill zip | 7.3 KB | `bcfaf3ef9ea60320b3b70ced42f89053dd813d7f891d51fcacc0afd8b5235d9b` |
| 1.2.3 | `.tar` | 163.5 MB | `0b0545bf7ddb4d6be732ffb6142939d8c12c0a491bdc7df11b9554a20c43e3ca` |
| 1.2.3 | `.tar.gz` | 58.5 MB | `761f5fd1d4342867eb3545888a3e715876c2a4f879d335ffb3d3faa5c574bb17` |
| 1.2.3 | skill zip | 7.2 KB | `2a3896c618f9a1ae358efc06755e8d75442389ad51de25d7f5250d1de9a3e95c` |
| 1.2.2 | `.tar` | 163.5 MB | `3177e4a62a64926966fbfae7cc312b04b33753a5b53f774dcac7a7a68e69bc6e` |
| 1.2.2 | `.tar.gz` | 58.4 MB | `e578f4bc09a86bb65011a92e63ecc75252e8a73108d5b45dece2cc35bfbf7c12` |
| 1.2.2 | skill zip | 7.1 KB | `0e39fdb68e13dbc80b7c5b8d1d805d1fe3a2f235ff7a195a264fa0095dbbb1f7` |

Verify after transferring: `sha256sum <file>` and compare with this table. Rolling back means `docker load`ing the old tar and recreating the container, **`/data` stays untouched** (the 1.2.x schema only adds, never breaks, and older versions ignore the new columns). The only exception: while the category unique index created by 1.2.2 is still in place, an earlier version (1.2.0 / 1.2.1, which has no app-layer interception) will fail with a UNIQUE error when "adding a duplicate category name" — back up before downgrading and be aware of this.
