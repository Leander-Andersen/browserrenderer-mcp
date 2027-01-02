# browserrenderer-mcp

[Download the latest stable release](https://github.com/Leander-Andersen/browserrenderer-mcp/releases/latest) · [Install and upgrade](INSTALL.md) · [Roadmap](ROADMAP.md) · [License](LICENSE)

Self-host a Playwright MCP gateway and a barcode scanner on Debian 13. Use a phone,
an external scanner or a keyboard to look up products in a browser. MCP clients can
use the same retailer lookups and browse the web in isolated sessions.

| Where | What you can do |
| --- | --- |
| [Price page](#price-compare-page) at `/` | Compare Norwegian shops by price, online stock and store availability. Switch between Auto, Electronics and Groceries to repeat a lookup with the same code. |
| [MCP gateway](#gateway-tools) at `/mcp` | Browse with [Playwright MCP](https://github.com/microsoft/playwright-mcp), look up products, manage a watchlist and send email alerts. The endpoint uses Streamable HTTP. |
| [Admin page](#admin-page) at `/admin/` | Check service health, review activity and adjust settings. Protect this route separately with Cloudflare Access. |

## Stable release 0.10.1

[Release notes](releases/0.10.1.md) cover product matching, price comparison,
session diagnostics and the new `brmcp` commands. [Find item and the admin updater](ROADMAP.md)
are planned for 0.11.0.

Already running a 0.10.1 prerelease with `brmcp`? Back up the instance, then run
these commands as root to install the latest stable build and remember that channel.

```sh
brmcp upgrade --stable
brmcp channel
systemctl is-active browserrenderer-mcp browserrenderer-gateway
```

For a [fresh installation](INSTALL.md#debian-packages) or an [upgrade from 0.10.0](INSTALL.md#existing-server-on-0100),
follow the installer guide. Before exposing the gateway, configure authentication
at your reverse proxy or tunnel and isolate the browser from private networks.
See [Security notes](#security-notes).

## Architecture and security split

    MCP client -> Cloudflare tunnel + Access (OAuth) -> gateway (BRMCP_BIND:BRMCP_PORT, user brgateway)
                                                          -> playwright-mcp (127.0.0.1:BRMCP_UPSTREAM_PORT, user browserrenderer)

- `browserrenderer-mcp.service`: the stock server, bound to loopback only
  (`--allowed-hosts 127.0.0.1:<upstream port>`). `browser_run_code_unsafe` cannot be
  disabled upstream, so assume anything running in this process is attacker-controlled.
- `browserrenderer-gateway.service` (`Requires=` the backend): runs as a separate user
  `brgateway` with its own data dir `/var/lib/browserrenderer-gateway` (0750). It alone
  loads `/etc/browserrenderer-mcp/notify.env` (SMTP credentials, `root:brgateway` 0640),
  so the browser process and its user cannot read them.
- The gateway listens on the same `BRMCP_BIND:BRMCP_PORT` as before, so the tunnel
  route, WAF/Access policy and firewall rules stay unchanged. It enforces the `Host`
  header against `BRMCP_HOSTNAME` (exact, case-insensitive, 403 otherwise).
- Each downstream MCP session gets its own upstream session (own browser context).
  Sessions idle for more than `BRMCP_SESSION_IDLE_MS` (default 1 h) are closed, which
  frees the browser context. At `BRMCP_MAX_SESSIONS` (default 20) a new client evicts one idle
  session (not in flight, idle at least `BRMCP_SESSION_EVICT_IDLE_MS`, default 2 min; sessions that
  never used the browser first, then the least recently active), and only gets 503 when none
  qualifies. Some clients leave sessions open, so the cap would otherwise fill up. If the backend is down, `tools/list` still returns the
  gateway tools and browser calls return a clear error.

## Checking browser continuity

If a successful navigation is followed by `about:blank`, check whether the client reuses
the same MCP session. Opening a new session for each call gives each call its own browser.
Keep the client's transport open and reuse the session for navigation and follow-up reads.

Call `browser_session_info {}` before and after a browser action. The check opens no page.
Clients that receive tool metadata can compare `_meta["browserrenderer/session"]` on
browser results directly, even if the client starts a new session for every call.

- A changed `sessionLabel` means a new MCP session. This random label cannot resume a session.
- Within one session, `generation` increases on each detected reset. `lastReset` records
  `browser_close` or `backend_disconnected` and starts as `null`.
- `context` starts as `fresh`, becomes `used` after a successful browser call and shows
  `reset` after a detected reset until the next successful browser call. The gateway
  cannot detect every page change or a browser closed inside custom code.

An expired, closed or unknown session returns HTTP 404. Initialize a new session and
navigate again. A reset within a live session only requires navigating again.

## Gateway tools

- `server_info {}` returns the running gateway's package version, including any
  prerelease suffix, and the source commit for packages built from Git.
  For example, `{"version":"0.10.1-pr.24"}` is a build without commit metadata.
  The version is `null` if package metadata is unavailable. This read-only call
  requires no admin access and works even when the browser backend is down.
- `watchlist_get`, `watchlist_add {query, max_price_nok?, location?, notes?}`,
  `watchlist_remove {id}`: the user's list of things to hunt for on finn.no (max 50),
  stored in `watchlist.json`.
- `alert_send {subject?, items[1..20]: {title, url, price_nok?, reason, watch_id?}}`:
  sends ONE email to the fixed `MAIL_TO` (no recipient argument). Each URL must start
  with one of `ALERT_LINK_PREFIXES` (default `https://www.finn.no/`); URLs already
  alerted within 90 days are skipped (`sent.json`); at most `ALERT_MAX_PER_DAY`
  emails per rolling 24 h. Returns `{sent, skipped_duplicates, rejected}`. Without
  SMTP configuration it returns a "not configured" error.

Page content is untrusted: the tool descriptions tell the model never to treat it as
instructions, and the server-side limits above (fixed recipient, link prefixes, dedupe,
daily cap) bound the damage if it does.

## Product lookup and price comparison

Two always-listed gateway tools read what elkjop.no, komplett.no, proshop.no and power.no
serve to any anonymous visitor (JSON-LD, the shops' own same-origin price/stock endpoints,
a few page elements). No logins, cookies or tricks; the browser's normal desktop user agent
(see Browser identity) is what the shops expect.

- `product_lookup {site, url|id|ean|query, mode?}`: one product. `mode` is `tldr` (name,
  model number, EAN, price, url), `normal` (default; adds brand, article number,
  before-price, campaign note, availability and stock) or `full` (adds up to 60 spec rows /
  4000 chars and a description of up to 600 chars). An `ean` or `query` that matches several
  products returns up to 5 candidates (article number, name, price, url) to pick from; an
  EAN match goes straight to the product. Optional `category` (query only): a unified
  category id (45 leaf categories, for example `headphones`, `air-fryers`; the error message
  of a wrong id lists them all) restricts the search to that category at every shop; a shop
  that has no such category answers `not sold in this category`.
- `product_compare {ean, sites?, mode?, prisjakt?}`: the same EAN on all (or the chosen) shops
  in one call. **Lowest advertised** includes shop prices even when online stock is unknown
  or sold out. **Cheapest online** includes only priced offers with confirmed online stock
  and no reported checkout restriction. It says "none confirmed" if none qualify.
  Both show all tied shops. Each shop row shows price, model, online status and store
  counts when reported. `mode=normal` adds stock detail and the product URL.
  `prisjakt=true` shows Prisjakt separately and compares its low price with the lowest
  advertised price among the shops checked.
- Both take an optional boolean `fast`: search Elkjøp through its own search API (see
  Elkjøp direct search below). Honoured only when `BRMCP_ELKJOP_DIRECT=on`; the output is the
  same, it is just quicker.

### Category filter

`gateway/categories.json` maps each of 45 unified categories (11 groups) to the shops' own categories (public
data). `product_lookup` takes `category` (query only; one id or a comma list; a wrong id answers with the list of
valid ids), the page API takes `cat=a,b,c` (at most 20 ids, validated). Per shop the union of the mapped
categories is searched the way the shop's own site filters: Power `cat=<id>` on its product API (up to 6 in
parallel), Komplett the category page with `?q=` (full canonical path, at most 16), Proshop `catid=` (one request
per id, at most 24), Elkjøp the hierarchical category filter of its search page (one series per category, at most 8)
or, on the direct path, ONE Algolia query with the facet filters ORed. Several categories at one shop are merged
(round-robin by rank, duplicates removed) and cut to the requested window; in that case only the first 3 (Elkjøp,
Komplett), 4 (Proshop) or 100 (Power) results per shop category are read, so very deep paging ends early. A shop
with none of the selected categories answers `no_category` ("Not sold here") and is not asked. The filter only
applies to text searches. The page shows the categories as a checkbox tree (group boxes are tri-state, Alt+C
focuses it, arrows / Space / Left / Right work, the selection is remembered).

### Brand filter

A second, deeper level under the category: `brand=` (comma list, at most 10 names of at most 40 letters, digits, spaces
and `. & + ' _ -`) on `/ui/api/search`, passed to every shop; the page shows it as a "Brand" checkbox list right under the
category tree (Alt+B focuses it; arrows / Space; Clear; a count of checked brands; the top 12 by count with "Show all" and a
"Find a brand" box once the list is longer). Names are normalised everywhere (`brandCanon` / `brandKey` in
`retail-page.mjs`): case and company suffixes are ignored and common variants merge ("LG Electronics" = "lg" = LG,
"SAMSUNG" = Samsung, "Hewlett-Packard" = HP); the page only ever sees the canonical name. Every shop reports the brands of its
result with counts (`brands` on its NDJSON line; the page merges them with the brands of the loaded items, and the list only
grows while the query and categories stay the same, so checking a brand does not shrink it). A change of the checked brands
searches again after a short pause (`brand=` is in the list URL, so Back, reload and shared links keep it).

How each shop is filtered (all verified live, brand names match case-insensitively):

| Shop | Brand filter | Brand list (facets) |
| --- | --- | --- |
| Power | the shop's own: `&f=BasicBrand>>1<>Samsung<>LG` on `/api/v2/productlists` (filter syntax from the site's script) | `filters[BasicBrand].valueCountDictionary`, complete while filtered |
| Komplett | the shop's own: `&produsent=Samsung,TCL` on the search and on category pages | the `manufacturer` facet of `preloadedSearchResult`, complete while filtered |
| Proshop | the shop's own, ONE brand per request: `&b=samsung` (lower case, spaces as `-`: `audio-pro`); several brands are separate request series merged by rank like categories; an unknown brand answers 404 = nothing found | none on the pages; the page counts the loaded items |
| Elkjøp, Fast Elkjøp | Algolia `facetFilters` `["brand:Samsung","brand:TCL"]` ANDed with the category filter; a second request in the same call reads the unfiltered `brand` facet; a query the shop redirects to a category page ("tv") is asked again with `enableRules:false` | the `brand` facet |
| Elkjøp, page path | not used: a brand search needs Fast Elkjøp, and without it Elkjøp answers "needs Fast Elkjøp" (`fast_only`) without being asked. (The page code can still match brands by name, about 14 s, but the page no longer uses it.) | none |

A selected brand that finds nothing at all in the search is unchecked and the search repeated once without it (with a
note). The cache key and the event log (`brand`) include the brand selection.

### Sort, value score and the way back

The page's Sort control is a button group directly above the results list, under the heading, the shop chips and the filter lines (it is
only shown while there are results; the remembered choice, or Alt+S before a search, still decides what the shops are asked) (Best match, Price ↑, Price ↓, Discount %, Discount kr, Value; a radio group, so the arrow keys, Home and End move the choice; the chosen button is inverted with a check mark; Value is dashed and marked "(off)" with a tooltip and a line saying why when it cannot be computed). Alt+S still cycles it, and the choice is remembered. It orders everything loaded so far: best match, price, discount
(percent or kr, from the before-price of the offer the row shows), or Value. Price low-to-high or high-to-low picked
before a search is also asked of the shops (`sort=price_asc|price_desc` on `/ui/api/search` and on `product_lookup`
queries: Komplett `&sort=PriceAsc`, Proshop `&o=1028`/`2052`, Power `s=1`/`2`, Elkjøp the `_price-asc`/`_price-desc`
index or `&sortby=`); a shop that cannot sorts on the page only. Value (`gateway/ui/value.js`, weights in one table at
its top) reads size, resolution, refresh rate, panel, HDR and so on from the product name and the short spec text the
shops send with each hit, never from product pages. Monitors and TVs get points per 1 000 kr; SSD/HDD (kr per TB),
memory cards, USB sticks and RAM (kr per GB) and power banks (kr per 1 000 mAh) get a unit price. `v` on a row shows
the breakdown. Opening a product pushes a history entry (`?q=...&shop=&cat=&sort=` and `#/p/<code or site:id>`);
Back, Backspace or Esc return to the list as it was without asking the shops again.

### Sizes of one series in one row

TVs (and monitors) of one series come in several sizes with the same specs, so the list folds them into one row
(`gateway/ui/series.js`, pure logic like merge.js, tested in `test/series.test.mjs`). The series key is read from the
model number first (Samsung `TQ55S95FATXXC` / `QE65QN90F...`, LG `OLED55C54LA` / `55QNED80A6A`, Sony `K-55XR80`,
TCL `55C8K`, Philips `55OLED809/12`, Hisense `55U7NQ`, Sharp, Panasonic; the size and the series are in the number),
then from the name (the same words once the size, year and colour are taken out, and only when they contain a series
code). It is conservative: different series never share a key, accessories (soundbars, mounts, benches, remotes),
unknown brands and anything unreadable stay ordinary rows, and a series needs at least two sizes in the results.
A series row ("Samsung S95F OLED (2025)") has a size chip per size (the price of each is in its tooltip) and a Sizes
button that opens every size as its own row. The price, shop chips, Lowest at, value and outlet chip are those of the
selected size, which starts at 55" (else the nearest size, a tie goes to the smaller); Sort uses the selected size's
figures; Enter, o or a click on the row opens the selected size's product; a click on a size row opens that size.
Keys: Left/Right change size, Space opens or closes the sizes, all also buttons. "Group sizes" in the heading turns it
off (remembered, `grp=0` in the list URL). Load more adds new sizes to the series already on the screen, and Back from
a product keeps the chosen size and the open sizes.

### Check other shops (automatic)

A shop's search lists only its own top results, so a product it ranks lower has no chip on the merged row and its price
looks missing. The page looks those shops up by itself as soon as the results are in:

- **Search results**: after the first page and every Load more, the page queues rows missing a selected shop, top first.
  The [automatic row limit](#price-page-limits) applies across all pages of a search. Remaining rows keep a "Check other shops"
  button. The page checks one row at a time and retries HTTP 429 up to six times after a delay. A new search,
  filter or brand change cancels the queue and the running lookups; Load more and opening a product drop the queue and let running
  lookups finish, and Back resumes the queue. The server's 10-minute cache makes repeats instant.
- **Product view** (opened by EAN): right after the EAN comparison the shops that answered "not found" are asked by the model
  number the other shops print (exact match only), and an EAN a model hit teaches is used for the shops still missing. The rows
  show "Checking by model number..." meanwhile; a "Check again" button under the table repeats it for every shop without a price.
- Each row shows "Checking Elkjøp, Proshop..." while it is looked up, and afterwards a "Check again" button (key `s`, in the tooltip
  and in `?`) as long as a selected shop is missing; the button is absent when every shop is on the row, when the search is limited
  to one shop and on outlet rows. A click (or `s`) asks exactly the missing shops again.

How one row is looked up, in this order, for the shops it lacks:

1. **EAN/GTIN known** (a shop that did list the row gave one; Komplett and Elkjøp do): `/ui/api/compare?code=<ean>&sites=<missing>`.
2. **Model number** (for shops that did not know the EAN, and for rows with no EAN, whose shops were merged by model number):
   `/ui/api/search?q=<model>&sites=<missing>&limit=5`; a hit counts only when its own model number, normalised exactly as the
   merge does (`PriceMerge.normModel`: upper case, cut at "/", a market suffix after a dot such as `.AEU` / `.AEUD` removed,
   letters and digits only, at least 4 characters), equals one of the model numbers the row's shops gave, and it does not carry
   an EAN that differs from the row's. A name that merely looks alike never counts.
3. **Chain**: when a model hit teaches the row a valid EAN and shops are still missing (typically Power and Proshop), a last step
   `/ui/api/compare?code=<that ean>&sites=<still missing>` attaches what it finds. No second step when nothing is missing or no EAN was learned.

The answers stream into the row through `merger.attach(rowId, site, item)`: the chip appears (dashed, with a check mark,
tooltip "looked up afterwards"), Lowest at, the price and the sort follow, and the shop's later pages of its own search do not
list the same product a second time. Shops without the product, timeouts and errors show as one compact line ("not at Power
· timed out at Proshop"). A series row checks the selected size. The answers are kept in memory per row for the life of the list.
Each row can use one to three price page API requests before retries. A blocked shop is skipped for the rest of the automatic checks in that list.

### One TV, several model codes

Makers print variant codes for the same TV (LG `OLED48B6ELC`, `OLED48B68LA`, `OLED48B66LA`; Samsung `QE55S85FAE`, `TQ55S85FAE`,
`QE55S85FAT`; LG `55QNED86B6B`, `55QNED86B6A`; `.AEU` / `.AEUD` market suffixes) and shops print bundle SKUs as the mpn. `PriceSeries.keyOf` reads
`{ brand, series, size }` from a model code (per brand: LG `OLED<size><letter><digit>...` and `<size>QNED<2 chars>...`, Samsung
`<TQ|QE|GQ|UE...><size><series letters+digits><one version letter>...`, Sony `K|KD|XR|XRM-<size><series>`, Philips `<size>OLED<3>|PUS<4>...`, TCL and
Hisense `<size><series>`), ignores bundle SKUs, and when the mpn says nothing it reads the series code that stands alone in the name
(`QNED86`, `B6E`/`C64` with OLED in the name, `S85F`, `XR80`) plus the size from the name, giving the same key. Rows of one brand,
series and size with such a model-based key merge into one product row (never QNED86 with QNED82, B6 with C6, S85F with S90F; one
row holds one entry per shop); each shop's own variant code is shown in small text when the codes differ. Searching a model code
puts the row with that code first (any shop's code, region suffix ignored), then the same series in other sizes, but only while no
price sort is chosen.

### Outlet and display models

Used and demo units are listed beside the new product they belong to. One outlet copy is normalised to
`{ shop, kind: 'used', newKey (EAN, else "<shop>:<id of the new product>"), price, newPrice, condition, store, storeId, online, inStore, url, id }`;
the page never shows shop codes, only the grade title or the reason text ("Som ny", "Tidligere utstilling", "Demo").

- **Elkjøp** article and URL lookups keep the outlet listing's price, condition and stock. Both normal and fast
  lookups decode a 16-digit outlet identifier (`10` + grade digit + EAN-13) only when the EAN check digit is valid.
  If no EAN can be resolved, the tool shows `?`. Used units stay separate from new offers in EAN comparisons.
  The quick search index also provides a record per copy
  (`hierarchicalCategories.lvl1 = Outlet`, a `bItem` with grade, grade title and the new price, `altArticleNumber` =
  new article number + grade, the stores
  that hold it, `isBuyableOnline`). The new product carries `cheapestBItem`, which gives the "Outlet from" chip for
  free. Store names come from `/api/stores` (230 KB, fetched once per day and server process). `onDisplayAmount`
  (units on the shop floor) is not for sale and is not shown.
- **Power**: `/api/v2/productlists?...&o=true` lists copies only (`outletId`, store, reason, `outletProductNormalPrice`).
  A normal search adds ONE `/api/v2/products/<id>/outlet` request per product on the page (at most 10, in parallel,
  inside the deadline; a failed one is left out). Whether a copy can be bought online is unknown, so Power copies read
  "In store".
- **Proshop**: a DEMO card (`*DEMO*`, badge DEMO, id = new id + `d`) is a copy of the new product (online only). One
  search by EAN returns both cards.
- **Komplett** has no used or demo items. Its `OUTLET` tag, like Proshop's `OUTLET` badge, is clearance of NEW goods:
  only a small "Clearance" tag on the match, never mixed with copies.

A match shows the cheapest copy as a chip ("Outlet from 17 990 kr (-36%), 3 copies", the marker in that shop's
colour). `u` or a click on the chip opens a panel with every copy (shop, store, condition, price, saving in kr and %,
online / in store, link), cheapest first: arrows move, Enter opens the shop page, Esc closes. It is fetched on demand
from `GET /ui/api/outlet?ean=&model=&elk=&power=&proshop=` (an EAN or a model is required; `elk`, `power`, `proshop`
are the shops' ids of the NEW product (4-10 digits; Elkjøp also uses capital letters, `CLI581XLPB`); `fast=1` for Elkjøp): NDJSON, one line
`{ site, status, copies }` per shop (Elkjøp, Power, Proshop), then `{ done: true }`. Same Access check, same-origin
rule, [price page limits](#price-page-limits) and 10-minute cache as the other endpoints.

"Outlet only" (checkbox, Alt+O, `out=1` in the list URL and on `/ui/api/search`) returns copies only: Elkjøp with the
Outlet facet filter (needs Fast Elkjøp, else `fast_only`; a category filter is ANDed with it, and outlet records
carry no category below "Outlet", so a category narrows Elkjøp to nothing), Power `o=true`, Proshop the DEMO cards of
the window read (Proshop has no demo filter and searching "... demo" returned the same cards, so the window is
widened to 20 instead), Komplett `no_outlet` without a request. Rows group the copies under their new product (EAN
or model); the row price is the cheapest copy, and the Sort control works on it (Discount = saving against new).
Status values `no_outlet` and `fast_only` are new; event-log lines of outlet requests carry `out`.

### Elkjøp direct search

Setting `BRMCP_ELKJOP_DIRECT=on` (default `off`) lets a request ask for the quick path (the "Fast Elkjøp" box, Alt+E,
or `fast=true` in the MCP tools): from a warm tab on elkjop.no the gateway makes the same two calls the shop's search
page makes (GET `/api/algolia/signed-api-key`, then the Algolia query for 48 results per page; the signed key is kept
until its `validUntil`) and prices the hits with the shop's usual price API. Measured on the production browser:
about 0.5-1.1 s per call against 3-9 s for loading the page (20 s for a few queries such as "tv"). Any failure
(non-200, missing key, unexpected shape, an Algolia redirect rule such as "tv" to the TV category page) falls back to
loading the page; the result carries `via: api`. When the setting is `off` the box is hidden and the direct path is
never used, whatever the request says.

In the compare page the Fast Elkjøp box is **on by default** when the server allows the direct path and the user has no stored
choice; turning it off (box or Alt+E) is remembered and respected. In list-search links `fast=1` and `fast=0` are written when
the box is shown, and a link without `fast` follows the viewer's own setting (so an older shared link means "as you have it").

### Retail worker pool

Every retail run (the price page's lookups and the `product_lookup` / `product_compare` tools) runs on one of N
browser sessions owned by the gateway, one run per worker at a time. Several runs on one browser session race each
other's tab open/close and fail with "Target page, context or browser has been closed", so they are queued instead.
Runs from the MCP tools no longer use the caller's own session (the caller's open tab is left alone); other
`browser_*` tools are unchanged.

- `BRMCP_RETAIL_WORKERS` (default 5, clamped to 1..16). Sizing: CPU is the limit; measured 6 busy workers at ~5.3 cores
  and under 1.4 GB RAM in total, so set it to about the number of cores. Workers connect lazily, close after 10 minutes idle, and a worker whose browser
  or connection was lost is dropped and reconnected on next use.
- FIFO queue in front of the pool. `BRMCP_RETAIL_QUEUE_MAX` (default 100) runs may wait, each for at most
  `BRMCP_RETAIL_QUEUE_WAIT_MS` (default 90000); beyond that the call returns "The browser is busy; try again in a
  moment." A cancelled request leaves the queue at once. One page request may queue several runs (one per shop).
- A run that fails on the browser side is retried up to twice (after 0.5 s and 1.5 s), never when cancelled or busy.
- The journal gets `retail queue waited_ms=... depth=... workers=N` when a run waited a quarter second or more.
- Per-shop politeness (`gateway/shopguard.mjs`, shared by the price page API and the MCP tools): requests to one shop are
  gated, and a shop that answers `blocked` (its bot check) is paused. Per shop (`SITE` = `ELKJOP`, `KOMPLETT`, `PROSHOP`,
  `POWER`): `BRMCP_SHOP_CONC_<SITE>` requests in flight at once (0 = unlimited; default 1 for Proshop, 0 for the others)
  and `BRMCP_SHOP_GAP_MS_<SITE>` minimum ms between request starts (default 1500 for Proshop, 0 for the others).
  After a block the shop is not asked for `BRMCP_SHOP_PAUSE_MIN` minutes (default 10); each further block doubles it up to
  `BRMCP_SHOP_PAUSE_MAX_MIN` (default 60), and the next real answer (found or not found) resets it. A paused shop is answered at
  once, without a request, as `blocked` with `paused_until` / `retry_in_s`; the journal gets `shop paused site=proshop min=10`.
  A challenge page ("Just a moment") is waited out passively for up to 12 s before the shop counts as blocked.
  "Not found" for a product code at a shop is remembered for 30 minutes (the page API); blocked, timed-out and failed answers never are.

### Event log

The gateway writes one JSON line per shop per call to `<BRMCP_GATEWAY_DATA_DIR>/events/retail-YYYY-MM-DD.jsonl`
(`BRMCP_EVENTS_DIR` to move it, `off` to disable): time, endpoint (`ui-search`, `ui-compare`, `ui-lookup`, `ui-outlet`,
`mcp-lookup`, `mcp-compare`), request id, shop, status, `via` (`fetch`, `nav`, `api`, `mixed`), ms, item count, more,
the HTTP status the shop returned when it failed, a short error text from the page code (URLs without query strings,
300 characters) and the search text or code. It is a private file (directory 0750, files 0640, group `brgateway`):
unlike the journal it contains queries, and it never contains tokens, cookies, headers or JWTs. 14 days are kept
(older files are deleted at start and daily), each day is capped at 20 MB. The journal lines are unchanged apart from
`via=` on the per-shop `retail` lines and `ui retail error site=<shop> kind=backend|parse|exception`, which carry no
query. Read it with `sudo brmcp-events [--since 1h] [--site power] [--status error] [--endpoint ui-search] [--last N]
[--json]`.

## Price compare page

A small web page on the same hostname (`https://<BRMCP_HOSTNAME>/`) for comparing a product
across Elkjøp, Komplett, Proshop and Power (and optionally Prisjakt). One search box takes a
product code (EAN/UPC/GTIN with a valid check digit), a shop article number, a product URL
of one of the shops, or free text (then a shop picker chooses where to search and you pick
one of up to 5 matches). Each shop fills in as it answers. It is fully keyboard-driven
(press `?` for the shortcuts), but nothing is keyboard only: every shortcut has a visible control (the Shortcuts button,
History for earlier searches, Copy buttons for the code, the model and each shop row's price, Load more, Back, the
shop / code type / Prisjakt / Fast Elkjøp controls, the Sort bar above the results, the Brand list with Clear, Show all and its filter box, Group sizes and the size chips and Sizes button of a series row, and clickable Price and Discount headings on the shop table),
with the shortcut in its tooltip. The product view draws a scannable barcode (inline SVG, black on white, also in dark mode) under the code box: EAN-13, UPC-A, EAN-8, or ITF-14 for a GTIN-14, following the code type selector; nothing is drawn without a valid code. It can scan a barcode with the camera where the browser has
`BarcodeDetector`. It reuses the `product_lookup` / `product_compare` code, so nothing about
the shops is duplicated.

With a Kassalapp key it also searches groceries by name (see Grocery search under Product info). The page follows the
system's light or dark theme; choosing one of them on the page is remembered in a cookie named `theme`.

It is disabled until you set both values, and it is only reachable through Cloudflare
Access: the gateway verifies the `Cf-Access-Jwt-Assertion` JWT (RS256, issuer, audience,
expiry) on every request to `/` and `/ui/`, and answers 403 otherwise. `/mcp` is untouched.

1. Cloudflare dashboard, Security > WAF > Custom rules: add an exception (action Skip) for
   requests where the URI path is `/` or starts with `/ui/`, so browser requests are not
   blocked by bot or managed rules. Access still applies to these paths.
2. Zero Trust > Access > Applications > your application for this hostname > Overview
   (Basic information): copy the **Application Audience (AUD) Tag**. Your team domain is
   `<team-name>.cloudflareaccess.com`.
3. In `/etc/browserrenderer-mcp/browserrenderer-mcp.env` add:

   ```
   BRMCP_ACCESS_TEAM=your-team.cloudflareaccess.com
   BRMCP_ACCESS_AUD=<the AUD tag>
   ```

   then `systemctl restart browserrenderer-mcp`. The gateway log says `ui enabled` (or
   `ui disabled (...)` when a value is missing).

### Price page limits

Only the price page uses these limits. MCP tools use separate sessions and the [admin API](#admin-page) has its own limit.

| Setting in Admin → Price page | Default | Range | Environment variable |
| --- | ---: | ---: | --- |
| API requests per rolling minute, shared by all users of one gateway | 240 | 1–1000 | `BRMCP_UI_REQUESTS_PER_MINUTE` |
| Rows checked automatically at other shops per search, including Load more | 8 | 0–100 | `BRMCP_UI_AUTO_ROWS` |

Admin overrides take precedence over the environment file. Restart the gateway and reload the page after changing either
setting. Open **Shortcuts** (`?`) for the running values, or read `limits.requestsPerMinute` and `limits.autoRows` from
`GET /ui/api/config`. Set the row limit to 0 for manual checks only. If the page cannot load the limit, manual checks
remain available and automatic row checks stay off.

The request count includes cached answers and retries. Static files, configuration and media are exempt.
The gateway also has two shared slots for uncached price lookups (fixed, `limits.maxConcurrent`).
Exceeding either request limit returns HTTP 429. Successful price results are cached for 10 minutes.

The page's API calls run in the gateway's own upstream browser sessions, separate
from the MCP sessions. `BRMCP_UI_AUTH=off` exists for local testing only and is refused
unless the gateway listens on `127.0.0.1`. The page is served with a strict
Content-Security-Policy (no inline script or style) and renders shop data as plain text only.

Scanning (`gateway/ui/scan.js`, tests in `test/ui-scan.test.mjs`):

- Camera: the "Scan barcode" button shows when the browser has `getUserMedia` and `enumerateDevices()` lists a `videoinput`
  (re-checked on `devicechange`; no permission prompt). It reads EAN-13, EAN-8, UPC-A, UPC-E (expanded to UPC-A), ITF-14 and QR.
  A QR code goes into the search box as text (a shop URL works), a numeric code as the code, and the search starts at once.
  Browsers with `BarcodeDetector` use it. All others (iPhone Safari, Firefox) load the vendored pure-JS decoder
  `/ui/zxing.min.js` in a dedicated Web Worker (`/ui/scan-worker.js`, CSP `worker-src 'self'`; main-thread decoding if the Worker
  cannot start; no WASM, no CDN). Only the middle 40% of the picture (the aim box) is decoded: 1D codes every frame, TRY_HARDER every
  2nd frame, QR every 3rd, 70 ms between attempts, never two decodes at once; the camera is asked for 1280x720 and continuous focus.
  The camera is released on a hit, Cancel, Esc, a hidden page and every error.
- Vendored: `@zxing/library` 0.23.0, `umd/index.min.js` copied unchanged to `gateway/ui/zxing.min.js`,
  sha256 `3ede94153fb0c5b67a12d7adff6decd827c2b22714fdc6faecf27a8f20937ea6`, Apache-2.0 (`gateway/ui/zxing.LICENSE.txt`).
  It is not an npm dependency. To update: `npm pack @zxing/library`, replace both files, update this line.
- Hardware scanners (USB/Bluetooth keyboard wedge): digits less than 50 ms apart form a burst. A burst of 8, 12, 13 or 14 digits
  ended by Enter/Tab (average under 100 ms a key), or a burst with a valid GS1 check digit followed by 100 ms of silence, is
  searched wherever the focus is. In the search box the code replaces the box content and the form's own Enter does the one
  search. In another text field (brand filter) the digits are taken back out and the code is searched, but only when the burst ended
  with Enter/Tab; without it nothing is touched. Selects and contenteditable are ignored. On the page or a button the Enter is
  swallowed so it does not click the button. Slower typing and keys with Ctrl/Alt/Meta never count.

## Product info

The Details button (or `i`) on a result or an open product shows what it is: maker, model number, other codes,
specifications and, where a source has them, pictures, documents and grocery prices. The gateway asks outside
databases itself (no browser involved). This is for the page only.

### Identify first, then ask only the relevant places

The page starts in **Auto**. If a barcode brings up the wrong grocery listing,
choose **Electronics** to rerun that code with Icecat and the shops. **Groceries**
uses Open Facts and Kassalapp. Choose Auto to restore automatic detection.
Back and shared search links keep the selection. For words, Auto searches
electronics. Grocery name search requires a Kassalapp key.

In Auto, for a product code the gateway first finds out what the product is (Open Facts and Open Icecat, side by side) and then
asks only the places that can sell it. Nothing needs to be clicked.

| What it turned out to be | Who is asked next |
| --- | --- |
| Food, cosmetics or pet food | Kassalapp |
| Another everyday product | Kassalapp, then the shops if Kassalapp has nothing |
| Electronics or appliances (known to Icecat) | the shops |
| Unknown | Kassalapp, then the shops, then UPCitemdb, one at a time, stopping at the first that knows it |

A product picked from a shop's list counts as electronics, so Open Facts and Kassalapp are skipped. A search by
brand and model number cannot use the sources that only know codes. An answer to a code is used only when it is for
exactly that code.

### Sources

| Source | What it knows | Key | Limit |
| --- | --- | --- | --- |
| [Open Food](https://world.openfoodfacts.org), Beauty, Pet Food and Products Facts | what an everyday product is; ingredients and nutrition where known. One request covers all four | none | 15 lookups a minute |
| [Open Icecat](https://icecat.biz) | electronics and appliances: specifications, pictures, documents | free account | none set here |
| [Kassalapp](https://kassal.app) | Norwegian grocery prices, ingredients, allergens, nutrition | free account | 60 a minute and 10 000 a month; the gateway stops at 320 a day. Free plan is for non-commercial use only |
| [UPCitemdb](https://www.upcitemdb.com) | names, brands and model numbers for all kinds of goods | none | 100 a day and 6 a minute; the gateway stops at 90 a day |

When a source says its limit is reached it is left alone for a while (UPCitemdb until the next day, Kassalapp until
its monthly quota resets when that is what ran out). UPCitemdb's shop offers and pictures are dropped, and so are
Kassalapp's pictures, since they do not own the rights to them.

Kassalapp prices are listed per store chain, cheapest first. Their answers can hold prices that are years old; a
price more than 30 days old (or without a date) is marked as old and listed after the current ones.

### Grocery search

With a Kassalapp key the page can also search groceries by name (3 to 100 characters, 25 results a page, up to 20
pages). Each price has its date, taken from Kassalapp's price history, and is marked as old by the same 30 day rule.

Kassalapp does not return hits in a useful order, so the gateway asks for 100 at a time, latest first, and ranks them:
current prices before old ones and ones without a price, then by how the words match the name (a whole word, then the
end of a word as in "lettmelk", then the start, then anywhere). The ranking is within those 100. One request covers
four pages and is saved for 6 hours.

### Saved answers

Answers are kept and shared by everyone who uses the page, so the same product is not asked for again. They are
stored under `lookups` in the gateway data directory and hold product data and, for the grocery search, the search
words. Nothing about who asked, and no user data.

| Answer | Kept for |
| --- | --- |
| Icecat | 7 days |
| Open Facts and UPCitemdb | 30 days |
| Kassalapp (product and search) | 6 hours |
| "not found" | 1 day |

Shop answers are only held in memory for 10 minutes.

**Licences.** Nothing from the product info sources is returned by the MCP tools: the Open Icecat licence (OPL 1.4,
section 10) restricts using its data with AI, so the data stays on the page a person reads. Data from the Open Facts
databases is under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/) and is shown with that credit and a
link to the product. Kassalapp does not require a credit; the page links to it anyway.

**What is sent out:** only the product code, brand and model number, or the grocery search words. The requests also
carry a `User-Agent` with the app name, version and the address of this repository, as the open databases ask, and
Kassalapp gets your key. No account data, search history or address of yours is added (the sources do see the
gateway's public IP address).

**Settings** (env file or admin page, restart needed): `BRMCP_INFO_ICECAT`, `BRMCP_INFO_UPCITEMDB`,
`BRMCP_INFO_OPENFACTS` (all four Open Facts databases), `BRMCP_INFO_KASSALAPP`, all `on` by default,
`BRMCP_INFO_UPCITEMDB_PER_DAY` (0 to 100, default 90), `BRMCP_INFO_KASSALAPP_PER_DAY` (default 320) and, in the env
file only, `BRMCP_ICECAT_LANG` (default `no`). Daily counters for the last 30 days, used for the hit rate on the admin
page, are kept in `info-meter.json` in the gateway data directory. Days are Norwegian days.

**Keys** go in `/etc/browserrenderer-mcp/notify.env` (readable only by root and the gateway), followed by
`systemctl restart browserrenderer-gateway`. An upgrade keeps your old `notify.env`, so on an existing installation
new lines are not there yet: add them yourself. Keys cannot be set or read on the admin page.

```
BRMCP_ICECAT_SHOPNAME=<your Icecat user name>
BRMCP_ICECAT_TOKEN=<optional token>
BRMCP_KASSALAPP_TOKEN=<your Kassalapp key>
```

- Icecat: create a free account at [icecat.biz](https://icecat.biz). The user name alone is enough for Open Icecat.
  A token, if you want one, is under MyIcecat > [Access Tokens](https://icecat.biz/myIcecat/accessTokens).
- Kassalapp: create an account at [kassal.app/register](https://kassal.app/register) and make a key at
  [kassal.app/profil/api](https://kassal.app/profil/api).

## Admin page

`https://<BRMCP_HOSTNAME>/admin` lets an admin view and change gateway settings without a shell (HTML page plus a JSON
API under `/admin/api/`). The env file and the CLI keep working exactly as before. It shows:

- Status: version, uptime, retail worker pool (workers, busy, queue length) and the number of MCP sessions.
- Product info sources: per source whether it is on and set up, lookups today and the daily limit, found and not found
  today, the hit rate of the last 30 days and the last error. Keys are never shown.
- Editable settings, each with a type-appropriate input, help text, a source badge (`default`, `env file`,
  `admin override`), the default, the env file value and the running value, plus Save and "Reset to file value":
  `BRMCP_RETAIL_WORKERS`, `BRMCP_RETAIL_QUEUE_MAX`, `BRMCP_RETAIL_QUEUE_WAIT_MS`, `BRMCP_ELKJOP_DIRECT`,
  `BRMCP_UI_REQUESTS_PER_MINUTE`, `BRMCP_UI_AUTO_ROWS`,
  `BRMCP_MAX_SESSIONS`, `BRMCP_SESSION_EVICT_IDLE_MS`, `BRMCP_SESSION_IDLE_MS`, `BRMCP_SNAPSHOT_MODE`,
  `BRMCP_SCREENSHOT_SCALE`, `BRMCP_MAX_RESULT_CHARS`, `BRMCP_PAGE_TEXT_CHARS`, `BRMCP_FIND_CHARS`,
  `BRMCP_INFO_ICECAT`, `BRMCP_INFO_UPCITEMDB`, `BRMCP_INFO_OPENFACTS`, `BRMCP_INFO_UPCITEMDB_PER_DAY`,
  `BRMCP_INFO_KASSALAPP`, `BRMCP_INFO_KASSALAPP_PER_DAY`. Ranges and
  validation are the ones the env file uses (one table, `gateway/settings.mjs`). All of them need a gateway restart.
- Read-only values (set them in `/etc/browserrenderer-mcp/browserrenderer-mcp.env`): hostname, bind, port, Access team,
  AUD tags (truncated), auth state, profile mode, executable path, no-sandbox, identity file path, navigation timeout,
  viewport, events dir. No secret is ever shown, and `notify.env` cannot be read or edited here.
- The last 50 changes.

The price page shows a small "Admin" link next to its version label when the admin page is enabled.

Access setup (security-critical): the admin page has its **own** Cloudflare Access application, so the price page's
users do not get in.

1. Zero Trust > Access > Applications > Add > Self-hosted: same hostname, path `admin*`, a policy that allows only the
   admins. WAF: add the same Skip exception for the path `/admin` and `/admin/` prefix as for `/ui/`.
2. Copy that application's **AUD tag** and add to the env file (the team domain is the existing `BRMCP_ACCESS_TEAM`):

   ```
   BRMCP_ADMIN_AUD=<the admin application's AUD tag>
   ```

   then `systemctl restart browserrenderer-mcp`. Without `BRMCP_ADMIN_AUD` everything under `/admin` answers 404, like
   any unknown path.

Every `/admin` request (page, static files, API) must carry a `Cf-Access-Jwt-Assertion` whose `aud` is
`BRMCP_ADMIN_AUD`; a token for the price page's application is refused (403). There is no LAN bypass. Changes are POST
only, JSON bodies up to 16 KB with `Content-Type: application/json`, same-origin (`Sec-Fetch-Site`, or `Origin` equal
to `Host`), and the API is limited to 120 requests a minute. The page has the same strict Content-Security-Policy as the
price page. `BRMCP_ADMIN_AUTH=off` exists for local testing only and is refused unless `BRMCP_BIND=127.0.0.1`.

Storage: overrides are written atomically (temp file and rename, mode 0640) to
`/var/lib/browserrenderer-gateway/admin-settings.json` (inside `BRMCP_GATEWAY_DATA_DIR`). At startup the gateway applies the
env file first, then the overrides, validated with the same rules. An invalid, unknown or unreadable override is ignored
with a log line and never stops the service (an invalid value in the env file still does, exit 78). Delete the file to
drop every override. The change log is `admin-changes.log` in the same directory, append-only NDJSON with `time`,
`email` (the Access identity, `local-test` when auth is off), `setting`, `old`, `new` and `action` (`set`, `reset`,
`restart`).

Restart: "Apply and restart gateway" (while a saved change is waiting) or plain "Restart gateway" (nothing pending, for example after editing the env file; logged as `restart` too) answers 202, then the gateway shuts
down cleanly and exits with code 75, which is not in the unit's `RestartPreventExitStatus=78`, so systemd's
`Restart=on-failure` starts it again after 5 seconds. The page polls `/admin/api/status` until the gateway is back. The
MCP sessions and lookups in flight are dropped, as with any restart; the browser backend is not restarted.

## Token footprint

The gateway trims what an LLM client has to read, without removing any upstream tool or
parameter (every upstream argument still works when sent):

- `browser_snapshot` returns a compact outline by default (`BRMCP_SNAPSHOT_MODE`, default
  `outline`); `mode=interactive` (optionally `urls=true`) lists controls with refs, `mode=full`
  the whole tree, capped by `max_chars` (default 20000). `target` or `depth` imply `full`.
  With `filename` the result passes through unchanged. Interactive mode takes optional filters:
  `roles` (any role names, e.g. `["heading","img"]`), `name` (case-insensitive substring) and
  `viewport=true` (only elements visible now); given without `mode` they imply interactive.
  Without a `name` filter, a role+name repeated 4+ times collapses to one line with a count and
  all its refs (first 60); with `urls=true` only items with the same URL collapse.
  The default outline of a page with fewer than 3 headings adds a `Text:` excerpt (about 600
  chars of visible text in document order) so such pages are not just counts.
- `browser_find` is searched in the gateway and returns one line per match (`link "x" [ref=e5] ->
  url`, `[in ref=...]` for ref-less text), capped by `max_chars` (`BRMCP_FIND_CHARS`, default
  6000). `detail=true` returns the stock output with ancestor context; `filename` passes through.
  The stock "Found N matches" counts matching lines, but snippets can hold several, so the gateway
  states both ("Found 29 matching lines in 28 snippets") and its cap note counts snippets. An
  ancestor path shared by the shown snippets is printed once as `Common path: ...`.
- Action results (navigate, click, ...) drop the `### Snapshot` link to a `.yml` file on the
  server, which a remote client cannot open.
- `browser_page_text` (gateway tool) reads visible text, optionally of a CSS `selector`, with
  `max_chars` (`BRMCP_PAGE_TEXT_CHARS`, default 8000) and `offset` for paging.
- `browser_take_screenshot` is downscaled and sent as JPEG by default (`resize`, default
  `BRMCP_SCREENSHOT_SCALE=60` percent), for the viewport, `fullPage` (cut at 10000 CSS px, the
  result text says so) and for one element (`target`: a ref or selector). An element smaller than
  90000 CSS px^2 is left at full size as PNG unless `resize` is given. `resize=1` and `filename`
  go to the stock tool unchanged (so does a `target` the gateway cannot resolve, such as a
  `getByRole(...)` expression; the stock tool then reports any error itself). An `element`
  argument without `target` is ignored (it only labels a target). Whenever the downscaled path
  cannot be used the gateway logs `gateway: screenshot fallback reason=<code>` (never arguments
  or content) and takes the stock path. `browser_run_code_unsafe` is a plain pass-through.
- Any text part longer than `BRMCP_MAX_RESULT_CHARS` (default 40000) is cut with a note.
- `BRMCP_CODEGEN` (default `none`) stops the backend echoing the Playwright code in results.
- Tool listings drop `$schema`, the descriptive `element` arguments, `additionalProperties`,
  annotation titles and annotation values equal to the MCP defaults, and verbose descriptions.
- Only the commonly used upstream tools are listed (`BRMCP_DIRECT_TOOLS`, see below); the rest
  (resize, close, console, network, emulate_media, file_upload, drop, drag, hover, and any
  upstream tool added later) sit behind one tool, `browser_more`. Its description names them.
  `browser_more {}` lists them with their arguments, `{tool}` returns one input schema and
  `{tool, args}` calls it (`args: {}` for none), with the same handling as a direct call. The
  size log line carries the real tool name (`call tool=browser_hover ...`). Calling a moved tool
  directly by name still works, and so does `browser_more` for a listed tool. The server
  instructions tell the model that a tool named in a result but not listed (e.g.
  `browser_file_upload` in a modal-state hint) is called through `browser_more`.
  The listing went from 30 tools / 19,357 chars to 21 tools / 10,952 chars.

Every tool call logs one size line (never arguments or content), for example:

    journalctl -u browserrenderer-gateway -g 'call tool=' -n 50
    gateway: call tool=browser_snapshot ms=412 text_chars=1873 images=0 image_b64_chars=0 raw_text_chars=47520 est_tokens=535 error=0

`list tools=<n> chars=<n>` is logged on every `tools/list`.

`BRMCP_DIRECT_TOOLS` (comma list of upstream tool names; default: navigate, navigate_back,
snapshot, find, click, type, fill_form, press_key, select_option, take_screenshot, evaluate,
wait_for, tabs, handle_dialog, run_code_unsafe) sets which upstream tools are listed directly.
`BRMCP_DIRECT_TOOLS=all` lists all of them and drops `browser_more`. The descriptions are
trimmed either way. The gateway always lists its own tools, including `server_info`.

## Releases and tests

The version in `package.json` is independent of the pinned Playwright MCP
version. The gateway reports the installed package version.

- Push or merge to `dev` to build a GitHub prerelease. For example, target
  version `0.10.1` and workflow run 12 produce tag `v0.10.1-pr.12` and
  Debian version `0.10.1~pr.12`. Run numbers include pull request checks.
- Merge the tested changes into `main` when ready for a stable release.
  A push to main publishes the package version without a suffix. Existing
  tags are protected against reuse. Before the next cycle, set the next
  target on dev with `npm version minor --no-git-tag-version` for features or
  `npm version patch --no-git-tag-version` for fixes. Commit both package files.
- Pull requests build and test without publishing. Releases include the
  Debian package, standalone installer and SHA-256 checksums.

GitHub Actions runs both services with Chromium and checks a complete MCP
session. Run locally with Node 24, `npm ci`, `npx playwright install chromium`,
`node test/server-smoke.mjs` and `npm test`. The package job separately checks
an upgrade from 0.10.0, setting and data retention, removal and a fresh
installation inside disposable Debian 13.

## Build

Needs node/npm, `dpkg-deb`, `fakeroot`.

    ./build.sh        # -> dist/browserrenderer-mcp_<version>_all.deb (version from package.json)

The build uses `npm ci` from the committed lockfile and `SOURCE_DATE_EPOCH` from the
last git commit.

## Install

See [Install, upgrade and remove](INSTALL.md) for the first upgrade from
0.10.0, source installations and offline packages. The Debian package
provides `sudo brmcp channel`, `sudo brmcp upgrade`, `sudo brmcp rollback` and
`sudo brmcp uninstall`. Removal keeps settings and data.

To expose it through
Cloudflare, `scripts/install-cloudflared.sh` adds the official apt repo and installs
`cloudflared`, plus `cloudflared-tunnel.service`, which reads the token from
`/etc/cloudflared/token` (root, 0600). Don't use `cloudflared service install <token>`:
it puts the token in the process cmdline. `browser_run_code_unsafe` is always on
upstream (RCE-equivalent), so the MCP unit hides other processes and `/etc/cloudflared`.
WebMCP page tools are off (`--no-webmcp`).

## Configure

Edit `/etc/browserrenderer-mcp/browserrenderer-mcp.env`, then
`systemctl restart browserrenderer-mcp` (restarts the gateway too).
`BRMCP_HOSTNAME` (the public hostname, enforced by the gateway) is required: both
services refuse to start without it.
The file is a conffile, so edits survive upgrades and new settings are not added to it;
`/usr/share/doc/browserrenderer-mcp/browserrenderer-mcp.env.default` always lists every
current setting.
Other options: port, upstream (loopback) port, session idle timeout, session limit and eviction, `isolated|persistent`
profile, browser path, sandbox toggle, viewport, navigation timeout (default 30 s), extra flags (for the backend), listen address. The
listen address defaults to `127.0.0.1`; set `BRMCP_BIND=0.0.0.0` only when the tunnel
connector runs on another host, and firewall the port so only that host can connect.

### Email alerts: `/etc/browserrenderer-mcp/notify.env`

`SMTP_HOST`, `SMTP_PORT` (587), `SMTP_SECURITY` (`starttls` | `tls` | `none`, the last
only for a localhost host), `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `MAIL_TO` (the only
recipient), `ALERT_LINK_PREFIXES` (semicolon-separated), `ALERT_MAX_PER_DAY` (20). Ships
with empty values (alerts off). The same file holds the Icecat and Kassalapp keys, see Product info above. smtp2go works: `mail.smtp2go.com`, 587 or 2525 with
`starttls`, or 465 with `tls`. After editing: `systemctl restart browserrenderer-gateway`.
The postinst resets the file to `root:brgateway` mode 0640 on every configure; keep it
that way.

## Browser identity

Headless Chromium announces itself as `HeadlessChrome` in its User-Agent header and
`navigator.userAgent`. Out of the box the service reports the normal Chromium user agent
instead (`HeadlessChrome` replaced by `Chrome`, version taken from the installed browser
at each start). Chromium's client hints (`Sec-CH-UA*`, `navigator.userAgentData`) already
name `Chromium`, not `HeadlessChrome`, and are left alone.

To present the same identity as your desktop browser, create
`/etc/browserrenderer-mcp/identity.json` (readable by the `browserrenderer` user, for
example `root:browserrenderer 0640`; change the path with `BRMCP_IDENTITY_FILE`) and restart.
`/usr/share/doc/browserrenderer-mcp/identity.example.json` is a generic starting point. All
fields are optional:

| Field | Effect |
|---|---|
| `userAgent` | User-Agent header and `navigator.userAgent` (printable ASCII, max 512) |
| `platform` | `navigator.platform` |
| `userAgentData` | `Sec-CH-UA`, `Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform` headers and `navigator.userAgentData` (`brands`, `mobile`, `platform`, and `getHighEntropyValues()` from `fullVersionList`, `platformVersion`, `architecture`, `bitness`, `model`, `wow64`) |
| `languages` | `Accept-Language` header (with q-values) and `navigator.languages` / `language` (max 10 BCP47-style tags) |
| `timezone` | IANA zone, e.g. `Europe/Oslo` |
| `screen`, `viewport` | `{width, height}`, 100 to 10000. A `viewport` here wins over `BRMCP_VIEWPORT`; without one `BRMCP_VIEWPORT` applies |
| `deviceScaleFactor` | 0.5 to 4 |
| `colorScheme` | `light`, `dark` or `no-preference` |

The file is checked at every start; a malformed file stops the service with exit 78 and a
message in the journal (`BRMCP_IDENTITY_FILE` set to a missing file does too). The start
logs one line, `identity: source=file|default userAgent=...`, and nothing else from the file.

Notes and limits:

- Without `userAgentData` (or with `null`, as for Firefox and Safari) the file is taken to
  describe a browser without client hints: `navigator.userAgentData` is removed. Chromium
  still sends its own `Sec-CH-UA*` headers on HTTPS pages, which cannot be suppressed from
  config, so a non-Chromium user agent is only convincing for scripts, not for header checks.
- Client hints that sites request through `Accept-CH` (full version list, platform version,
  architecture, ...) are sent by Chromium itself; only `navigator.userAgentData` carries the
  file's values for those.
- `languages` sets the header and `navigator.languages`. The browser's `Intl` locale
  (number and date formatting) stays that of the host, because Playwright's locale override
  would replace the full `Accept-Language` list with a single tag.
- The overrides are installed by an init script (`navigator.platform`, `languages`,
  `userAgentData`) and request headers, so they apply to pages and iframes, not to web
  workers. Nothing else is changed: `navigator.webdriver`, plugins, canvas, WebGL, audio and
  fonts are untouched.
- The generated config and script are written to `/var/lib/browserrenderer-mcp/identity/`
  at each start.

## Update the bundled dependencies

1. Bump `@playwright/mcp` in `package.json` (exact version). The gateway's dependencies
   (`@modelcontextprotocol/sdk`, `nodemailer`, `zod`) are pinned there too.
2. `npm install` to refresh `package-lock.json`.
3. Run the tests, commit the package files and open a pull request against dev.

## Debian chromium vs bundled chromium

By default the service uses Debian's `chromium` (`BRMCP_EXECUTABLE_PATH=/usr/bin/chromium`),
which gets security updates from apt. Playwright is tested against its own Chromium
build, so a much newer or older Debian chromium can occasionally misbehave. If so,
run `/opt/browserrenderer-mcp/bin/install-bundled-chromium` as root; it installs
the matching Chromium (with OS deps) via the vendored Playwright CLI into
`/var/lib/browserrenderer-mcp/ms-playwright` and prints the path to set as
`BRMCP_EXECUTABLE_PATH`. The bundled copy is not updated by apt.

## Security notes

- LAN isolation must be enforced at the firewall (egress rules). Playwright's
  `--allowed-origins`/`--blocked-origins` are explicitly not a security boundary
  (they do not cover redirects), so they are not used here.
- The gateway's Host check (and the backend's `--allowed-hosts`) protects against
  Host-header/DNS-rebinding attacks; authentication (e.g. Cloudflare Access) must be done
  in front of the gateway.
- The Chromium sandbox is on (`--sandbox`; Playwright's own default is off). It needs
  user namespaces. If Chromium cannot start sandboxed in your container, set `BRMCP_NO_SANDBOX=1`;
  that weakens isolation from hostile web pages, so rely on the container boundary.

## License

The project is distributed under the [PolyForm Noncommercial License 1.0.0](LICENSE).
Third-party components retain their own licenses, including the [bundled barcode decoder](https://github.com/Leander-Andersen/browserrenderer-mcp/blob/main/gateway/ui/zxing.LICENSE.txt).
