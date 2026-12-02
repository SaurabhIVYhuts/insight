# Pulse Grow integration

A private, read-only REST API through which Pulse Grow reads business-level
data from Ivyhuts Insight. It is **disabled by default**.

- API version: `1.0`
- Base path: `/api/integrations/pulse-grow/`
- Method: `GET` only
- Format: JSON

## 1. Architecture

```
Pulse Grow server ──HTTPS + Bearer secret──▶ /api/integrations/pulse-grow/*
                                              │ enabled → HTTPS → method
                                              │ → authentication → rate limit
                                              ▼
                                   daily InsightSnapshot documents (MongoDB)
```

Ivyhuts Insight stays the source of truth. Pulse Grow gets no database
connection or database credentials. Integration requests never call Amber,
never advance the catalog crawl and never read the CRM or account collections.
The only thing the integration writes is its own rate-limit counters in the
shared store (`kvstore`, keys starting `pulse-grow:`).

| File | Responsibility |
| --- | --- |
| `api/integrations/pulse-grow/[[...path]].js` | Entry point for the namespace |
| `api/_lib/pulseGrow/intakes.js` | Intake calendar records |
| `api/_lib/pulseGrow/handler.js` | Request pipeline, timeout, error mapping |
| `api/_lib/pulseGrow/auth.js` | Bearer authentication, rate limits |
| `api/_lib/pulseGrow/query.js` | Query validation |
| `api/_lib/pulseGrow/data.js` | Data access and field allowlists |
| `api/_lib/pulseGrow/response.js` | Response envelope, headers, size limit |
| `api/_lib/pulseGrow/datasets.js` | Discovery catalogue |
| `api/_lib/pulseGrow/health.js` | Database ping |
| `api/_lib/pulseGrow/config.js` | Environment variables and limits |
| `api/_lib/routes/pulseGrow.js` | Route table and endpoint handlers |
| `api/_lib/insightsSnapshotStore.js` | Existing snapshot store, with three added read functions |

`/intake-dates` is the exception to the diagram: it is served from the calendar
records bundled with the app (`src/data/places/*.json`, loaded by
`api/_lib/pulseGrow/intakes.js`).

On Cloudflare, `worker/index.js` sends `/api/*` through the router in
`scripts/local-api-server.js`, which forwards this namespace to the entry point.

Server-to-server only: no CORS headers are sent. Never call this API from
browser code, because that would expose the secret.

## 2. Dataset inventory

| Dataset | Source | Fields | Relationships | Update frequency | External use |
| --- | --- | --- | --- | --- | --- |
| Daily market snapshot | `InsightSnapshot` model (`insightsnapshots`) | `date`, `generatedAt`, `status`, site totals, `countries[]`, `cities[]` (each with `properties[]`), `postcodes[]`, `properties[]` (sold-out), `pricing`, `coverage`, `crawlProgress`, `cache`, `email`, `error` | One per IST day; countries → cities → properties, matched by name | Daily, 08:00 IST (`30 2 * * *` UTC); only saved when the catalog crawl is complete | **Yes**, allowlisted fields. `email`, `error`, `cache` are not exposed |
| Live crawl state | `kvstore` `insights:marketCrawl:v2` | Per country/city aggregates and property records | Source of the snapshot | Advanced by `/api/insights/advance-crawl` and dashboard polling; expires after 26 h | No: may be partial. Snapshots are served instead |
| Live site-wide counters | `kvstore` `amber:invstats:aggregate` | total, soldOut, remaining | Feeds snapshot totals | On demand, 2 to 30 minutes | No: reading it can trigger Amber requests |
| Search location data | `kvstore` `search:locationIndex:v1`, `search:searchData:v1` | Country, city and university names | Derived from the crawl | Each crawl tick | No: duplicates snapshot geography |
| Accommodation index | `AccommodationResidence`, `AccommodationIndexMeta` | Property name, location, price, rating, amenities, room types, nearby universities; per-city refresh state | By `propertyId` and normalized city | Opportunistic; rows age independently | Not exposed: partial coverage and mixed freshness |
| Curated reference data | `campusUniversities.json`, `countryFullNames.json`, `src/data/destinations.js` | Universities, country short codes, marketing destinations | By country/city name | Manual, with code changes | Only country short codes are used |
| Booking lead time | `InsightSnapshot.bookingLeadTime` | Always `available: false` | | Never populated | No data |
| CRM records and overview aggregates | `Lead`, `Enquiry`, `User`; `insightsCrm.js` | Contact details, messages, pipeline status, journey dates | `userId`, `leadId` | Written by the main app | **No**: personal data. Aggregates are excluded too, because `city` and `source` are free text and small counts can identify people |
| Accounts, sessions | `kvstore` `user:*`, `session:*`, `auth:*` | Credentials | | On login | **No** |
| Intake calendar | `src/data/places/*.json` (country records) | Intake name, application months, start months, note, sources, `lastUpdated`. No year, exact date or deadline | By country name; no city has its own intakes | Manual, with code changes | **Yes, labelled placeholder**: all 25 records are marked `placeholder` |
| Student intake statistics | Same records (`kpis`, `sourceCountries`, `byLevel`) | Estimated student figures | By country | Manual | Not served: estimated placeholder figures |

## 3. Environment variables

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `PULSE_GROW_API_ENABLED` | yes | disabled | Only the exact value `true` enables the API |
| `PULSE_GROW_API_SECRET` | when enabled | none | Shared secret, at least 32 characters |
| `PULSE_GROW_RATE_LIMIT_PER_MINUTE` | no | `60` | Authenticated requests per minute |
| `MONGODB_URI` | yes (existing) | | Snapshot source |
| `SHARED_STORE` | `mongo` when deployed (existing) | | Shared rate-limit counters |

All are server-side. Never prefix them with `REACT_APP_`.

## 4. Generate the secret

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Store it in the Vercel environment settings and in Pulse Grow's server-side
secret store. Do not commit it, log it or send it by chat or email. Use a
different secret for each environment.

## 5. Enable the integration

1. Set `PULSE_GROW_API_SECRET` and `PULSE_GROW_API_ENABLED=true`.
2. On Cloudflare, set both with `npx wrangler secret put <NAME>`. Deploy the
   code with `npm run deploy`.
3. Call `/health` with the secret and check `"status": "ok"`.

## 6. Authentication

```http
Authorization: Bearer <PULSE_GROW_API_SECRET>
```

Every endpoint requires it, including `/health` and `/datasets`. Dashboard
session cookies and query-string tokens are not accepted.

```bash
curl -X GET \
  "https://YOUR_INSIGHT_DOMAIN/api/integrations/pulse-grow/countries" \
  -H "Authorization: Bearer YOUR_API_SECRET"
```

## 7. Endpoints

| Endpoint | Returns | Paginated | Filters | Sort fields (default) |
| --- | --- | --- | --- | --- |
| `/overview` | Headline figures, top 5 countries and cities | no | none | |
| `/countries` | Countries with inventory counts | yes | `country` | `country`, `totalInventory`, `soldOutInventory`, `availableInventory`, `cityCount` (`soldOutInventory` desc) |
| `/inventory` | Properties | yes | `country`, `city`, `available`, `currency` | `name`, `city`, `country`, `minPrice` (`name` asc) |
| `/market-insights` | City demand and asking prices | yes | `country`, `city`, `minInventory` | `soldOutInventory`, `soldOutRate`, `totalInventory`, `availableInventory`, `avgAskingPrice`, `city` (`soldOutInventory` desc) |
| `/postcode-insights` | Top 100 postcodes by sold-out count | yes | `country`, `city` | `soldOutInventory`, `totalInventory`, `postcode` (`soldOutInventory` desc) |
| `/sold-out-trend` | One row per stored day | yes | `country`, `from`, `to` | `date` (desc) |
| `/datasets` | Dataset discovery | no | none | |
| `/health` | Integration and database status | no | none | |
| `/intake-dates` | Typical intakes per country | yes | `country`, `intake`, `startMonth`, `applyMonth` | `country`, `intakeName` (`country` asc) |
| `/student-intakes` | `404 DATASET_NOT_AVAILABLE` | | | |

`/student-intakes` returns an error because Insight serves no student intake
statistics. An empty list would wrongly suggest that there are none.

## 8. Filters and pagination

| Parameter | Rules |
| --- | --- |
| `page` | 1 to 10000, default 1 |
| `limit` | 1 to 200, default 50 |
| `sort`, `order` | A listed sort field; `asc` or `desc`. Null values sort last |
| `country` | Full name or short code (`UK`, `USA`, `UAE`), case-insensitive |
| `city` | Exact city name, case-insensitive |
| `available` | `true` or `false` |
| `currency` | Exact currency value as returned, for example `£` |
| `minInventory` | Minimum `totalInventory`, 0 to 1000000 |
| `intake` | Part of an intake name, case-insensitive, for example `january` |
| `startMonth`, `applyMonth` | Month number 1 to 12 |
| `from`, `to` | `YYYY-MM-DD` (IST calendar day), inclusive |

Unknown, repeated, empty or out-of-range parameters return `400 INVALID_QUERY`.
Text values are limited to 100 characters.

Paginated responses add `total`, `page`, `limit` and `hasMore` to `meta`. A new
snapshot can arrive between two pages: if `meta.snapshotDate` or
`meta.lastUpdatedAt` changes while paging, start again from page 1.

## 9. Response examples

The values below are illustrative.

`GET /countries`

```json
{
  "success": true,
  "data": [
    {
      "country": "United Kingdom",
      "shortCode": "UK",
      "cityCount": 1,
      "totalInventory": 2,
      "availableInventory": 1,
      "soldOutInventory": 1,
      "soldOutShare": 1,
      "soldOutRank": 1
    }
  ],
  "meta": {
    "source": "ivyhuts-insight",
    "apiVersion": "1.0",
    "dataset": "countries",
    "generatedAt": "2026-12-01T09:00:00.000Z",
    "lastUpdatedAt": "2026-12-01T02:30:00.000Z",
    "dataAvailable": true,
    "snapshotDate": "2026-12-01",
    "freshness": { "expectedUpdateIntervalHours": 24, "staleAfterHours": 26, "isStale": false },
    "total": 1,
    "page": 1,
    "limit": 50,
    "hasMore": false,
    "unresolvedCountryInventory": 0
  }
}
```

`GET /overview` (`data` only)

```json
{
  "countries": { "count": 1 },
  "cities": { "count": 1 },
  "intakes": { "available": true, "count": 53, "countries": 25, "placeholder": true },
  "studentIntake": { "available": false, "overview": null, "reason": "Not served: Ivyhuts Insight holds only estimated placeholder student figures." },
  "inventory": { "totalInventory": 2, "availableInventory": 1, "soldOutInventory": 1, "soldOutPercentage": 50 },
  "topCountriesBySoldOut": [{ "country": "United Kingdom", "soldOutInventory": 1, "totalInventory": 2 }],
  "topCitiesBySoldOut": [{ "country": "United Kingdom", "city": "London", "soldOutInventory": 1, "totalInventory": 2 }]
}
```

`GET /intake-dates?country=UK&intake=january` (one `data` row)

```json
{
  "country": "United Kingdom",
  "shortCode": "UK",
  "intakeName": "January",
  "intakeYear": null,
  "startDate": null,
  "applicationDeadline": null,
  "startMonths": [1, 2],
  "applicationMonths": [8, 9, 10, 11],
  "status": "placeholder",
  "note": "Typical windows. ...",
  "sources": [{ "title": "...", "url": "https://...", "year": 2026 }],
  "lastUpdatedAt": "2026-11-21"
}
```

Its `meta` has `placeholder: true` and no `snapshotDate`.

`GET /inventory?limit=1` (one `data` row; `meta` also has `completeness`)

```json
{ "id": "1", "slug": "sample-1", "name": "Sample Residence 1", "country": "United Kingdom", "city": "London", "postcode": "N1", "available": false, "minPrice": 200, "currency": "£" }
```

`GET /market-insights` (one `data` row)

```json
{ "country": "United Kingdom", "city": "London", "totalInventory": 2, "availableInventory": 1, "soldOutInventory": 1, "soldOutRate": 0.5, "avgAskingPrice": 200, "minAskingPrice": 200, "maxAskingPrice": 200, "currency": "£" }
```

`GET /postcode-insights` (one `data` row)

```json
{ "postcode": "N1", "country": "United Kingdom", "city": "London", "totalInventory": 2, "availableInventory": 1, "soldOutInventory": 1, "soldOutShare": 1, "soldOutRank": 1 }
```

`GET /sold-out-trend?country=UK` (one `data` row)

```json
{ "date": "2026-12-01", "capturedAt": "2026-12-01T02:30:00.000Z", "scope": "country", "country": "United Kingdom", "totalInventory": 2, "availableInventory": 1, "soldOutInventory": 1, "soldOutPercentage": 50 }
```

`GET /health` (`data` only)

```json
{
  "status": "ok",
  "integrationEnabled": true,
  "apiVersion": "1.0",
  "database": { "status": "connected" },
  "datasets": [{ "name": "overview", "available": true }]
}
```

`status` is `ok` or `degraded`; `database.status` is `connected`,
`unavailable` or `not_configured`. The HTTP status is 200 in both cases, so
read the body.

`GET /datasets` (one `data` entry)

```json
{
  "name": "countries",
  "available": true,
  "endpoint": "/api/integrations/pulse-grow/countries",
  "method": "GET",
  "description": "Countries present in the latest snapshot, with inventory counts.",
  "paginated": true,
  "filters": ["country", "page", "limit", "sort", "order"],
  "sortFields": ["country", "totalInventory", "soldOutInventory", "availableInventory", "cityCount"],
  "updateFrequency": "daily",
  "unavailableReason": null
}
```

Error:

```json
{ "success": false, "error": { "code": "UNAUTHORIZED", "message": "Authentication required." } }
```

## 10. Field definitions

`null` always means unknown or not captured. It never means zero.

| Field | Definition |
| --- | --- |
| `totalInventory`, `availableInventory`, `soldOutInventory` | Counts of Amber catalog inventory items |
| `soldOutPercentage` | 0 to 100, one decimal |
| `soldOutRate` | Fraction 0 to 1: a city's sold-out items ÷ its total |
| `soldOutShare` | Fraction 0 to 1: this row's sold-out items ÷ all sold-out items counted in the snapshot |
| `soldOutRank`, `rank` | 1 is the most sold-out |
| `cityCount` | Named cities in that country |
| `minPrice` | A property's minimum asking price. **The billing period (week, month, term) is not captured in snapshots** |
| `avgAskingPrice`, `minAskingPrice`, `maxAskingPrice` | Across a city's priced items, available and sold out |
| `currency` | Symbol or code as stored (`£`, `$`, `C$`, `AED`, ...). A city shows the first currency seen. Never add or compare prices across currencies |
| `id`, `slug`, `name` | Amber property identifiers and display name. `id` is a string |
| `postcode` | Only where Amber supplies one |
| `country`, `city` | Names from Amber. Unresolved locations are `null`. A city may have been inferred from the property name |

Site totals in `/overview` and `/sold-out-trend` come from Amber's own counts,
while country and city rows come from item-by-item counting. The two can differ
slightly. `/countries` reports items with no resolved country in
`meta.unresolvedCountryInventory`.

`/inventory` reports `meta.completeness`
(`propertiesListed`, `propertiesCounted`, `complete`). `complete: false` means
the snapshot holds only some of the properties it counted.

With `country` set, `/sold-out-trend` returns that country's counted items. A
day without that country has `null` figures and `country: null`.

### Intake dates

| Field | Definition |
| --- | --- |
| `intakeName` | Name as recorded, for example `Fall (main)` or `February (limited)` |
| `startMonths`, `applicationMonths` | Months 1 to 12 in which classes typically start and applications are typically open. A window may wrap the year end |
| `intakeYear`, `startDate`, `applicationDeadline` | Always `null`: not recorded. Year filtering is therefore not offered |
| `status` | `placeholder` (record not yet verified) or `indicative` |
| `note`, `sources` | The record's caveat and its reference links. Sources belong to the whole country record |

**Show these as typical windows, not as dates.** Every record is currently a
placeholder, and each university sets its own deadlines. To update them, edit the
country file and deploy. A new country file must also be added to the list in
`intakes.js`; a test fails until it is.

A portfolio-wide price summary is deliberately not exposed: the stored one
mixes currencies.

## 11. Data freshness

| `meta` field | Meaning |
| --- | --- |
| `generatedAt` | When this response was built |
| `lastUpdatedAt` | When the latest successful snapshot was captured (`generatedAt` on the stored document); `null` if there is none |
| `snapshotDate` | IST calendar day of that snapshot |
| `dataAvailable` | `false` when no successful snapshot exists |
| `freshness.isStale` | `true` when the capture is more than 26 hours old; `null` when unknown |

- Capture time is not the time each property was read from Amber. The crawl
  behind a snapshot runs over many minutes or hours, and a completed crawl is
  reused for up to 26 hours, so the underlying values can be older than
  `lastUpdatedAt`.
- A snapshot is saved only when the crawl is complete. If it is not, no
  snapshot is written that day and `isStale` eventually becomes `true`.
- Each trend row has its own `capturedAt`.
- For `/intake-dates`, `lastUpdatedAt` is the newest date recorded in the country
  files. No update schedule exists, so `isStale` is `null`.
- `/datasets` and `/health` describe the service, so their `lastUpdatedAt` is
  `null`.

## 12. Error codes

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_QUERY` | Bad query parameter |
| 401 | `UNAUTHORIZED` | Missing, malformed or wrong credential |
| 403 | `HTTPS_REQUIRED` | Plain HTTP in a deployed environment |
| 404 | `NOT_FOUND` | Unknown endpoint |
| 404 | `DATASET_NOT_AVAILABLE` | Insight has no such data |
| 405 | `METHOD_NOT_ALLOWED` | Anything other than `GET` |
| 429 | `RATE_LIMITED` | See `Retry-After` |
| 500 | `INTERNAL_ERROR` | Unexpected failure |
| 500 | `RESPONSE_TOO_LARGE` | Over 1 MB; lower `limit` |
| 503 | `INTEGRATION_DISABLED` | Not enabled |
| 503 | `SERVICE_UNAVAILABLE` | Secret not configured, or data store unavailable |
| 504 | `TIMEOUT` | Request exceeded 15 seconds |

Multi-segment unknown paths may receive Vercel's own 404 instead of the JSON
envelope.

## 13. Limits

| Limit | Value |
| --- | --- |
| Authenticated requests | 60 per rolling minute in total (configurable) |
| Failed authentication | 20 per minute per IP, then `429` |
| Request timeout | 15 s (database queries 8 s) |
| Response size | 1 MB |
| Page size | 200 rows |

If the shared store is down, endpoints return `503`; `/health` alone falls back
to a per-instance limit so it can still report the outage.

Each server instance caches the latest snapshot's rows and re-reads them only
when the snapshot changes. All responses send `Cache-Control: no-store`.

## 14. Local testing

Automated tests use a stubbed model and an in-memory store. They load no `.env`
file and open no database connection:

```bash
npm install
npm run test:api
```

Manual testing:

1. In `.env.local` (git-ignored) set `PULSE_GROW_API_ENABLED=true` and a
   locally generated `PULSE_GROW_API_SECRET`. Leave `SHARED_STORE` unset.
2. Optionally set `MONGODB_URI` to a **development** database. Without it,
   authentication and `/datasets` work, `/health` reports `not_configured` and
   data endpoints return `503`.
3. Start the API: `node scripts/local-api-server.js` (port 3001).
4. Call it:

```bash
export PG_SECRET="YOUR_API_SECRET"
BASE=http://localhost:3001/api/integrations/pulse-grow

curl -i "$BASE/countries"                                           # 401
curl -i "$BASE/health"    -H "Authorization: Bearer $PG_SECRET"     # 200
curl -i "$BASE/datasets"  -H "Authorization: Bearer $PG_SECRET"     # 200
curl -i "$BASE/inventory?country=UK&available=false&limit=5" -H "Authorization: Bearer $PG_SECRET"
curl -i -X POST "$BASE/countries" -H "Authorization: Bearer $PG_SECRET"   # 405
```

## 15. Production requirements (Cloudflare Workers)

- HTTPS. Inside Workers the API rejects any request whose `x-forwarded-proto` is
  not `https`. Under `wrangler dev`, send that header yourself.
- `MONGODB_URI` and `SHARED_STORE=mongo`.
- cron-job.org calling `/api/insights/advance-crawl` often enough to finish the
  crawl, and `/api/insights/daily-digest` daily.
- Confirm that the Amber partner agreement permits passing catalog data to a
  second application.
- This API's secret protects only this namespace. Dashboard endpoints under
  `/api/insights/*` have their own access rules.

## 16. Rotate or revoke the secret

- **Rotate:** `npx wrangler secret put PULSE_GROW_API_SECRET` with a new value,
  then update Pulse Grow. Only one secret is valid at a time, so expect `401`s
  between the two updates.
- **Revoke:** `npx wrangler secret put PULSE_GROW_API_ENABLED` with `false`, or
  `npx wrangler secret delete PULSE_GROW_API_SECRET`.

Each command publishes a new Worker version. The application reads these values
on every request. If an older Vercel deployment of this app is still online,
remove it or its secret too.

## 17. Versioning and breaking changes

`meta.apiVersion` and the `X-API-Version` header carry `major.minor`.

- **Compatible (minor):** new endpoints, optional parameters, response fields
  or error codes. Consumers must ignore fields they do not recognise.
- **Breaking (major):** removing or renaming an endpoint, field or parameter;
  changing a type, unit, meaning or default; changing authentication. A new
  major version gets a new path (for example `/api/integrations/pulse-grow-v2/`)
  and runs alongside the old one while Pulse Grow migrates.
