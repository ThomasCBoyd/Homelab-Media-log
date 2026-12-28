# Classic Comcast

A static movie/TV collection tracker. Run `python3 -m http.server 8000 --bind 127.0.0.1`
from this checkout. There is no package installation or build step.

## TV Land Home

Home is the default for new visits; Remember My Place still restores an existing
Home, TV Guide, Movies, or Dashboard tab and its search/scroll state. Home uses a
read-only projection of existing collection records in `home.js`, styled by
`home.css`. It adds no collection keys or activity timestamps. Fresh storage
starts empty rather than seeding titles or channels. Unreadable saved collection
JSON is left untouched, with recovery export and valid-backup restore controls.

**Featured From Your Collection** includes owned individual movies (including
collection children) and shows marked Owned at series, current season, or current
episode level. Folders do not stand in for owned films, and parent ownership does
not grant ownership to its children. Labels identify the actual level, such as
“1 episode marked Owned”; no complete-series or franchise ownership is inferred.
Stable record IDs deduplicate slides. Cards call the existing `openShow` and
`openMovie` helpers, retaining child/parent IDs and Remember My Place.

The carousel rotates every six seconds with a fade, previous/next controls,
indicators, horizontal swipe and pause/resume. One cancellable timer belongs to
each mount; rerenders and section changes clean up timers/listeners/animations.
Focus, hover, touch interaction, hidden pages and reduced motion pause rotation.
Explicit Resume can restart after an interaction; reduced motion always disables
autoplay and animation. Empty/one-title collections never start a timer.

Artwork comes only from cached detail records/posters: backdrops first, except
that explicitly manual or conservatively detected legacy poster choices take
priority. Missing/broken URLs fall back to other cached art and then the blue
and gold design. Failed URLs are remembered for the page lifetime; Home makes no
TMDB API requests. Existing background metadata repair continues unchanged.

Below the featured carousel, compact **Ready to Rip** and **Ready for Jellyfin**
shortcuts show counts of titles with pending saved checkboxes. Tap either to
reveal exact detail links. Owned series, seasons and current episodes qualify
independently: Ready to Rip means Owned and not Ripped; Ready for Jellyfin means
Owned and Ripped and not In Jellyfin. Counts represent titles, not discs or episodes.

**On Your Shelves** mixes owned movies and TV shows. **Explore Your Collection**
includes all saved movies and shows. Both alternate TV and movies when available,
keeping saved order within each media type; collection folders are excluded but
individual child movies retain their parent routes. These labels make no claim
about recently-added dates, watch history or complete-series ownership. Shelves
use cached posters, safe text fallbacks and native horizontal touch scrolling.
Home only projects saved data; it adds no storage fields or timestamps.

Redesign checks: `node --test tests/*.test.cjs` and
`node tests/home-redesign.browser.cjs` (requires Playwright, a static server on
port 8000 and Chrome; set PLAYWRIGHT_MODULE / CHROME_PATH for local installations).
The browser test uses an isolated fixture, phone and desktop Chromium viewports,
exact show/movie/child navigation, task queues, storage preservation,
backup/restore, and tabs/search. Native iPhone Safari remains unverified.

Home validation (static server on port 8000):

```sh
node --test tests/*.test.cjs
python3 tests/browser_home.py
```

The Home browser suite covers phone/desktop layouts, series/season/episode/movie
ownership, exact detail routes, a real six-second advance, swipe/manual controls,
pause/resume, hidden/reduced-motion behavior, rerender timer cleanup, broken-art
retry containment, backup/restore round trips, existing sections/search and
empty/singleton/fresh/unreadable storage. Fixtures run in isolated browser
contexts; existing user data is not used or replaced. Native Safari remains
unverified because WebKit is unavailable in this cloud environment.

## Search and autocomplete

The search field keeps full-page results and adds up to eight local suggestions
for TV shows, movies, collection children, seasons, and channel names/numbers.
Results show their category and parent collection/channel. Movie children link
to their exact detail page; seasons link to their parent show. Selecting a
channel opens it in the TV Guide, including channels without shows.

Use Arrow Up/Down and Enter to select a result, or Escape/Tab to dismiss the
list. Tapping outside also dismisses it. The clear button restores the current
tab without changing collection data. The combobox has a screen-reader label,
active-option tracking, and live suggestion counts. Mobile styling uses a
16px input, a 44px clear target, a scrollable dropdown, and a stacking layer
above surrounding controls without clipping ancestors. On touch/tablet layouts,
rows use compact spacing with a minimum 44px touch target. The **Done** button
beside the × control dismisses input focus/the software keyboard without clearing
the query or dismissing suggestions.

Dropdown height follows `visualViewport.height` and `offsetTop`, updating on
viewport resize/scroll and page resize/scroll with an 8px bottom margin. Without
the Visual Viewport API it uses available `innerHeight`, capped at half the
window height. The list handles its own scrolling; touch-edge containment also
supports browsers without CSS overscroll containment. Arrow navigation scrolls
only the list, rather than calling document-scrolling `scrollIntoView`.

The implementation is in `search.js` / `search.css`; indexing never writes
collection data or calls the metadata service. To test with the static server
running on port 8000:

```sh
node --test tests/*.test.cjs
python3 tests/browser_search.py
python3 tests/browser_mobile_search.py
```

Browser coverage includes desktop, phone, and tablet Chromium viewports with
touch selection, keyboard controls, result categories, exact navigation,
clearing, overlay hit testing, and collection/poster preservation. The mobile keyboard suite simulates reduced Visual Viewport geometry, offset
changes and viewport resizing without that API at phone/tablet sizes. It checks
that the dropdown stays above the simulated keyboard boundary, all rows retain
44px targets, the last result is reachable by scrolling, actual Chromium touch
gestures/arrow navigation leave page scroll unchanged, and Done/clear preserve
the expected query and data. These are simulated keyboard bounds, not a real OS
keyboard. Actual Safari/iPhone/iPad behavior remains unverified: WebKit browser downloads were
blocked by the cloud network policy. No merge or deployment is performed.

## Metadata

All pages load `metadata.js`. Adding a movie, TV show, or movie inside a collection
queues a search followed by a full-detail request. Existing entries are checked on
startup too, including entries that already have posters. **Repair All Metadata**
on the guide refreshes verified records and fills missing fields across the library.
It respects failure cooldowns; it does not reset or replace collection data.

Matching normalizes Unicode, punctuation, apostrophes, and ampersands. A trailing
release year, e.g. `Title (2020)` or `Title [2020]`, distinguishes remakes. Search
results' original titles are considered. If multiple records match, background
lookup saves an ambiguous state rather than guessing. Open the detail page and
use **Load TMDB Info** / **Refresh Movie Info** to choose the correct result.
**Use Alternate Title** adds an original/regional search title without renaming
the entry. A year in that alternate title supplies a missing release year.
No production title aliases or film-specific TMDB IDs are hardcoded.

Verified IDs are stored in `movieDetails[id]` / `showDetails[id]` as `tmdbId` and
`metadataLookup.id`. The lookup identity includes media type, normalized title,
year, and user aliases. Refreshes use that ID; renaming invalidates the identity.
Existing unverified IDs are checked against full details before reuse. Verified
source details live in `tmdb`; display fields are filled only when empty and not
marked in `manualFields`. Populated legacy fields are preserved conservatively
because their provenance is unknown. Empty fields explicitly saved in the editor
are also manual. Existing posters and manual poster choices are preserved.

Network/timeouts, invalid responses, HTTP 408/429, and server failures use persisted
exponential backoff starting at 30 seconds, capped at six hours, and honor
`Retry-After`. Missing/ambiguous records and other HTTP 4xx responses cool down for
30 days. Successful records refresh after 30 days. Timers retry while a page is
open; after reopening, persisted eligibility determines whether another lookup
is due. An explicit lookup on a detail page can retry early. One client serializes
background work and deduplicates concurrent requests for an entry. Changes made
while a lookup is running, including another tab's saved changes, are reconciled
before metadata is committed; removed/renamed entries reject stale responses.

Collection/box-set folders are not individual films. Their child movies receive
independent IDs and full metadata; folders retain existing artwork or display a
child's poster. TV season rows are never searched as movies. TV season/episode
imports retain their separate controls and existing tracking/custom titles.
Legacy season migration no longer seeds a particular series or moves existing
shows to a hardcoded channel.

## Verified Worker contract

Live GET checks on 2026-10-27 against
`https://posters.thomasboydspam.workers.dev` established these routes:

| Route | Parameters | Response |
| --- | --- | --- |
| `/movie/search` | `query` (`title` also accepted) | `{results: [{id, title, original_title, year, release_date, overview, description, poster}]}` |
| `/movie/details` | `id` | `{id, title, original_title, overview, description, year, release_date, genres: [string], runtime: number, poster, ...}` |
| `/tv/search` | `title` | `{results: [{id, title, year, overview, poster}]}` |
| `/tv/details` | `id` | `{id, title, overview, firstAirDate, genres: [string], poster, seasons: [{number, ...}], ...}` |
| `/tv/season` | `id`, `season` | `{number, name, episodes: [{number, title, overview, airDate, still}]}` |

`/movie/<id>` also returned movie details. `/poster?title=...&type=movie`
returns search results, not full details; neither legacy route is needed for the
new client. Invalid IDs return HTTP 400 with `{error: ...}`.
`/movie/alternative_titles` returned HTTP 404: the client does not invent a route
for that feature. Alternate titles must be present in search results or supplied
by the user. The observed TV detail payload contains no runtime, so TV runtime is
shown only if a future response supplies it. No keys or credentials are needed
in browser storage for this Worker.

## Tests

With Node 18+:

```sh
node --test tests/metadata.test.cjs
```

With Python Playwright and Chromium at `/usr/bin/chromium`, and the static server
running on port 8000:

```sh
python3 tests/browser_metadata.py
python3 tests/live_metadata.py --curl-transport
```

The first browser suite intercepts the verified Worker routes with deterministic
fixtures and exercises actual UI controls and localStorage persistence. It tests
new movies/shows, both child-add controls, existing records, manual and blank
edits, repair, tracking, channels, dashboards, and unknown collection fields.

The live suite uses real Worker responses for an existing movie, a newly added
movie, a newly added TV show, and a newly added collection child. It checks IDs,
full metadata, detail rendering, reload persistence, and actual poster downloads.
`--curl-transport` bridges each browser metadata request through curl using normal
TLS verification. This cloud's native Chromium requests fail with
`ERR_CERT_AUTHORITY_INVALID` for the platform proxy; **no certificate checks are
disabled**. Native browser-to-Worker HTTPS/CORS and browser image rendering remain
unverified here. Without that flag, the suite uses native browser networking.
Live results depend on the external service and can change over time.

No merge or deployment is part of these tests.


## Cloud cover recognition setup

The scanner uses Google's Gemma 4 vision model through a same-origin Cloudflare Pages Function. The live camera takes a cropped JPEG only when a cover has held steady; barcode reading stays local. Recognition results are checked against TMDB and must be selected before saving. No cover images or AI outputs are stored by the function.

One-time setup (Cloudflare Pages hosting):

1. Use a Cloudflare **Workers Free** plan (Workers AI has a free daily allowance; the free plan stops on exhaustion). Do not upgrade or enable paid inference solely for this feature.
2. In the TV Land Pages project's production settings, add a Workers AI binding named `AI`.
3. Add a production **secret** named `SCAN_ACCESS_KEY` with a unique, randomly generated password of at least 24 characters. Do not commit this key or use your Cloudflare API token.
4. Deploy the repository. Its root `functions/api/scan-cover.js` is the protected endpoint. Check `/api/scan-cover` returns `{"ready":true,"authorized":false}` with no key.
5. In TV Land, open the camera and tap **Connect AI**. Enter the same private scanner key; it is saved on that device. The camera will then recognize covers automatically. If the AI limit is reached, use barcode or manual search until the free allowance resets.

The endpoint requires the secret and same-origin requests, bounds upload size and model output, and does not expose Cloudflare API credentials. For a paid Cloudflare account, confirm billing limits before enabling the feature; the free daily allowance alone does not guarantee zero bills on paid plans.

Documentation: https://developers.cloudflare.com/pages/functions/bindings/#workers-ai and https://developers.cloudflare.com/workers-ai/platform/pricing/

Tests: `node --test tests/*.test.js tests/*.test.cjs`. These use mocked vision responses; real model inference and camera responsiveness require a configured Cloudflare deployment.
