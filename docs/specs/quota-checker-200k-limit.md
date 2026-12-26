# Quota checker: the 200k unique-items limit

## Summary

The "200,000 items" limit is a **per-user quota of unique content items** whose
protected content (the transcript, `getTranscript` permission) can be read within a
rolling time window.

Today it is **not** a cap on a single download or export: the export job has no
size limit and only hits the quota indirectly (see "Export behaviour today").
The "Planned changes" section describes the agreed fix: a separate 100k export cap,
an hourly export throttle, and a public `quota` service.

- Default: `quotaLimit = 200000` unique items per `windowDays = 30` days.
- Enforced by redacting content, not by returning an error. Over-quota users still
  get the item metadata, but the transcript is removed.
- Backed by Redis (RedisBloom). Without Redis, or with `enabled: false`, there is no limit.

## Configuration

`config/default.json`:

```json
"quotaChecker": {
  "enabled": true,
  "quotaLimit": 200000,
  "windowDays": 30
}
```

| Key          | Meaning                                                  |
| ------------ | -------------------------------------------------------- |
| `enabled`    | Turns the checker on. Otherwise a `NullQuotaChecker` always allows access. |
| `quotaLimit` | Max unique documents per user per window.                |
| `windowDays` | Window length. It starts at the user's first counted access and resets after expiry. |

Schema: `src/schema/app/configuration/config.json` (`QuotaCheckerConfig`).
Generated type: `src/models/generated/app/configuration.d.ts`.

Environment overrides use the usual Feathers config layering. Put overrides in
`config/production.json` or `config/development.json`, which are git-ignored and
currently do not set `quotaChecker`. Values therefore come from `default.json`.

## How it is enforced

1. **Setup**: `src/services/internal/quotaChecker/redis.ts` is registered in
   `src/app.ts` (`app.configure(quotaChecker)`, and `initQuotaChecker` at startup).
   It registers an internal-only `quotaChecker` service (`disallow('external')`).
   If `enabled` is false or Redis is missing, a `NullQuotaChecker` is used.
2. **Check**: `unlessHasPermissionAndWithinQuota(kind, itemIdField)` in
   `src/hooks/redaction.ts`. It redacts when the user lacks the permission, or
   when `quotaChecker.check(user.id, itemId)` returns `allowed: false`.
   It is used in `src/services/content-items/content-items.hooks.ts`:
   - `after.get` (public API): `unlessHasPermissionAndWithinQuota('getTranscript', 'id')`
   - `after.find` (public API, or internal calls acting as public API):
     `unlessHasPermissionAndWithinQuota('getTranscript')`.
     The inline comment there says "Do not check quota in find", but the
     condition does call the checker, so `find` results are counted too.
     Worth clarifying either the comment or the code.
3. **Counting** (`lua/quotaCheck.lua`, atomic in Redis):
   - A first access or an expired window starts a new window and a new bloom filter
     sized for `quotaLimit` items, with a false-positive rate of 0.0001.
   - A document already seen (bloom hit) is always allowed and not counted again.
   - A new document under the limit is allowed and increments the counter.
   - A new document at or over the limit is denied, so its content is redacted.
   - Bloom false positives mean a tiny fraction of new docs are treated as seen
     and slip through at the limit. This is accepted.
4. **Failure mode**: any error in the check is logged (`Error checking quota`) and
   access is **allowed** (fail-open). Users without an id are also allowed.

Only authenticated users are tracked. The quota applies only to the public-API
hook chains above. The web-app (internal) API uses `unlessHasPermission('explore')`
and is not quota-limited.

## Redis keys (per user)

| Key                       | Content                                  |
| ------------------------- | ---------------------------------------- |
| `user:{id}:bloom`         | Bloom filter of seen document ids        |
| `user:{id}:count`         | Unique documents counted in this window  |
| `user:{id}:first_access`  | Window start timestamp                   |

All three have a TTL equal to the window length.

## How to check

Current usage of a user (`redis-cli`):

```bash
redis-cli GET user:<userId>:count
redis-cli GET user:<userId>:first_access
redis-cli TTL user:<userId>:count        # seconds until reset
redis-cli KEYS 'user:*:count'            # all tracked users; use SCAN in production
```

In code, `app.service('quotaChecker').getState(userId)` returns
`{ currentPosition, quota, percentageUsed, secondsUntilReset, windowLengthSeconds }`.
There is currently no external endpoint that exposes this (see "Planned changes").

Startup log shows the active config:
`Quota checker is enabled with a limit of 200000 requests per 30 days.`
or `Quota checker is disabled.`

## How to change

- **Globally**: edit `quotaLimit` / `windowDays` (or `enabled`) in the config file
  of the target environment and restart.
- **Important**: the bloom filter is sized with `quotaLimit` when the window is
  created. After changing the limit, users in an active window keep the old filter
  until it expires. Raising the limit works immediately for counting (the counter
  is compared with the new value), but the filter's false-positive rate rises
  beyond its original capacity. To apply cleanly, delete the user's keys.
- **Reset one user** (e.g. to grant a fresh quota):
  ```bash
  redis-cli DEL user:<userId>:bloom user:<userId>:count user:<userId>:first_access
  ```
- **Disable**: `"quotaChecker": { "enabled": false, ... }`. `quotaLimit` and
  `windowDays` remain required by the schema.
- **Per-user or per-plan limits**: not supported. The limit is global. It would need
  `check()` to accept a per-user limit (passed as `ARGV[2]` to the Lua script).

## Export behaviour today

`src/jobs/searchResults/exportSearchResults.ts` pages through all results (250 per
page, Solr cursor marks) until `offset + data.length >= total`. Nothing caps `total`.
Each page is fetched via `content-items.find({ user, asPublicApi: true })`, so each
item is counted against the user's quota. Once the quota is used up, the export
keeps going and writes every row, but transcripts are redacted. If the quota is
disabled, Redis is down or the check errors (fail-open), the export is unlimited.

## Planned changes

Decisions: redaction past the quota is acceptable and stays as is. Exports get a
hard size cap that is independent of the quota, plus a throttle. The quota is
exposed through a new public-API service so that the frontend can warn users.

### 1. Hard export size cap (independent of quota)

Purpose: protect the machines, not enforce the quota.

- New config `media.exportMaxItems` (default `100000`), documented in
  `src/schema/app/configuration/config.json` (next to `media.exportFolder`), then run
  `npm run generate-types`. Set it in `config/default.json`.
- Enforced up front in `search-exporter.class.ts` `create`: count the results
  matching the filters (Solr `rows=0`, or the existing count path). If
  `total > exportMaxItems`, throw a Feathers `BadRequest` before queueing and do not
  create a job. The error data contains `total` and `maxItems`, so the UI can tell
  the user to narrow the search.
- Safety net in the job (`exportSearchResults.ts`): stop paging once
  `offset >= exportMaxItems`. This guards against the result set growing between the
  check and the job. Mark it clearly in the log, and treat it as a failure rather
  than silently truncating.
- Not tied to the quota: redaction past the quota remains the behaviour for items
  beyond a user's remaining quota. No quota-based rejection (replaces the earlier
  idea of rejecting when `total > remaining`).

### 2. Export throttle: one CSV every 2 minutes per user (implemented)

Uses the existing rate limiter (`src/hooks/rateLimiter.ts`), with its own resource:

- `config/default.json`:
  ```json
  "rateLimiter": {
    "resources": {
      "search-exporter": { "enabled": true, "capacity": 1, "refillRate": 0.008334 }
    }
  }
  ```
  `refillRate` is tokens per second: 0.008334 is 1/120, so one export every 2 minutes
  and at most 30 per hour per user. Capacity 1 means no bursts.
- `search-exporter.hooks.js` registers an `around` chain on `create`, in this order:
  `authenticateAround()`, `rejectIfExportRunning`, `rateLimit('search-exporter')`.
  The guard runs before the rate limit so that a call refused with 409 does not
  consume a token. The rate limit hook rolls the token back on 5xx errors.
- Over the limit the API answers `429 TooManyRequests` ("Rate limit exceeded").
- `enabled: true` on the resource overrides the global `rateLimiter.enabled: false`
  (`isResourceEnabled` in `src/services/internal/rateLimiter/redis.ts`), so only this
  endpoint is throttled. Production configs are merged with `default.json`, so the
  resource stays active unless a config sets `"enabled": false` for it. To change the
  interval, change `refillRate` (1 / seconds between exports).
- Without Redis the rate limiter is a no-op and the throttle is not applied.
- Rate limit keys are `RL:<uid>:search-exporter` (uid, not the numeric id).
- The leaky bucket refills in whole tokens (`floor(elapsed_seconds * rate)`), so the
  rate is rounded up slightly (0.008334 instead of 1/120). A floating-point result
  just under 1 at 120 s would otherwise cost the user one extra second.
- The bucket limits starting an export. Concurrency is handled by the running-export
  guard below.

### 3. New read-only `quota` service (public API)

A dedicated service, separate from `me`, so that clients can show the remaining quota
and warn users that some items of an export or search may be redacted.

- Path: `/quota`, `find` only. It returns the state of the authenticated user (no `id`).
- Files in `src/services/quota/`: `quota.service.ts`, `quota.class.ts`,
  `quota.hooks.ts`, `quota.schema.ts` (swagger docs, as in
  `src/services/topics/topics.schema.ts`), following the Feathers v5 service pattern.
- Register in the public API list in `src/services/index.ts`.
- Hooks: `authenticate('jwt')` and `rateLimit()` (the same hook already used by
  `content-items`), since it is public and cheap to call but hits Redis.
- Schemas: the public-API schemas (`src/schema/app/{entities,requests,responses}`)
  are **symlinks into the `impresso-schemas` git submodule**
  (`impresso-schemas/json/impresso-2/public-api/...`). The new response schema is
  `QuotaStateResponse.json` in `public-api/responses/`, so it has to be committed
  and merged in the `impresso-schemas` repo, and the submodule pointer bumped in this
  repo. After that, `npm run generate-types` produces `QuotaStateResponse` in
  `src/models/generated/app/responses.d.ts`.
- Response (from `getState`):
  ```json
  {
    "enabled": true,
    "quota": 200000,
    "used": 1234,
    "remaining": 198766,
    "percentageUsed": 1,
    "windowDays": 30,
    "secondsUntilReset": 2591000
  }
  ```
  When the checker is disabled, the response is `{ "enabled": false }`. For this, add
  an `enabled` flag to `QuotaState` instead of testing `quota === 0`
  (`NullQuotaChecker` returns `quota: 0`).
- Reads `app.service('quotaChecker').getState(user.id)` internally. The
  `quotaChecker` service stays `disallow('external')`.
- Frontend usage: compare the number of items of a search or export with `remaining`
  and warn that up to `total - remaining` items may have a redacted transcript.
  The estimate is an upper bound, because already-read items don't consume quota.
- Rejected alternative: adding a quota field to the `me` service. A separate service
  keeps `me` unchanged and the quota API independently evolvable.

### 4. One running export per user (implemented)

- `src/services/search-exporter/runningExportGuard.ts`: `assertNoRunningExport`
  looks for an `EXP` job of the user in status `REA`, `RUN` or `STO` and throws a
  `Conflict` (409, `data.jobId`) if found. Called at the start of
  `search-exporter` `create`.
- Jobs older than 12 hours (`RunningExportTimeoutMs`) are ignored, because the job
  handler never marks failed jobs as `ERR`, so a crashed export would otherwise
  block the user forever.
- Limitation: the DB record is created by the worker, so an export queued but not
  yet picked up is not seen. The hourly rate limit covers that window.

### Implementation status

- Done: `QuotaState.enabled`, `/quota` service (public API), running-export guard,
  `QuotaStateResponse.json` merged in the schemas repo, unit tests.
- Done: the `search-exporter` rate-limit hook and config (1 export / 2 min).
- Not done: export size cap (`media.exportMaxItems`).

### Tests


- `search-exporter`: rejects when `total > exportMaxItems`, accepts at the limit,
  and a rejected export does not consume a rate-limit token.
- Throttle: second export within the hour is rejected with `TooManyRequests`.
- Job: stops at `exportMaxItems`.
- `quota` service: authenticated user gets state, disabled checker gives
  `{ enabled: false }`, unauthenticated is rejected.
  Use `setupTestApp(...)` with the needed `with*` features (see `AGENTS.md`).

## Open points

- The `find` comment vs. behaviour mismatch described above.
- Whether to add a "one running export at a time" guard on top of the hourly throttle.
- Whether the web app's quota (internal API) should ever apply; today only public-API
  hook chains check it.
- There is still no per-user or per-plan limit; the limit is global.
