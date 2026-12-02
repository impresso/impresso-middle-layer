# Search queries: TypeScript and Sequelize modernization

Status: implemented after review, 2026-12-01. The user confirmed the decisions
below and provided the `search_queries` column definitions.

## Goal and scope

Rewrite the internal `search-queries` Feathers service and its Sequelize model
in TypeScript, using the typed, direct-model approach of
`barista-conversations` as a structural blueprint. Add focused model and service
tests. Follow `.github/agents/feathers-service-typescript.agent.md`,
`.github/agents/feathers-service-tests.agent.md`, and `AGENTS.md`.

This is a modernization, not a redesign of saved searches. Preserve existing
contracts by default; do not silently copy Barista's response envelope,
ordering, authentication errors, or database schema. The approved behavior
changes are recorded below.

### In scope

- Convert `src/services/search-queries/search-queries.class.js`,
  `search-queries.service.js`, and `src/models/search-queries.model.js` to
  TypeScript. Keep the service's existing TypeScript hooks and POST schema unless
  a change is necessary and approved.
- Replace the service's legacy dynamic `SequelizeService` wrapper with a typed
  Sequelize v6 model and direct queries, initialized synchronously, like the
  Barista service. Keep initialization safe when other models reference it.
- Preserve the existing table, columns, constraints, associations, IDs, validation,
  and authentication unless a decision below changes them. Include compatibility
  for the existing collectable-item consumer.
- Add isolated tests for the model, service, and relevant hooks/registration.

### Out of scope

- Other saved-search features, schema or database
  migrations, changes to `search-queries-comparison`, and a public API redesign.
- General modernization of `User`, collectable items, or the shared legacy
  Sequelize adapter. Make only the minimal compatibility changes needed for
  their existing call paths.

## Current behavior and dependencies

This section describes the legacy implementation before the rewrite.

### Service and hooks

- `search-queries` is registered in `src/services/index.ts` for the internal API.
  The service currently constructs `SequelizeService` in `setup()`, whose dynamic
  import initializes the model asynchronously. The TypeScript service should not
  depend on that timing or adapter.
- The `before.all` hook authenticates with JWT. `find` runs
  `queryWithCommonParams()`; external requests default to limit 10, offset 0,
  cap limit at 1000, and support the legacy `page` and `skip` aliases. The hook
  replaces the query with sanitized values. `create` validates against
  `schema/post/payload.json`: `name`, `description`, `data`, and `countItems`
  are required; additional properties are forbidden. `countItems` accepts an
  integer or string. Preserve actual AJV coercion/default behavior as configured,
  rather than assuming a stricter numeric contract.
- `find` delegates to the adapter. Its response is `{ data, total, limit, offset,
  info: { query: { filters, limit, offset } } }`, not Barista's
  `{ data, pagination }`. The adapter takes top-level `params.limit`, `offset`,
  and `order_by` before the corresponding `params.query` values and supports
  internal `where`, `include`, `group`, `distinct`, `scope`, and `findAllOnly`
  options. The external `find` hook does not add a creator filter. Audit actual
  internal callers and characterize these adapter options before removing any;
  distinguish externally reachable behavior from internal-only parameters.
- `get` and `remove` filter by `{ uid: id, creatorId: params.user.id }`, even
  though the declared model key is `id`, not `uid`. This is a probable defect,
  not a working ID lookup contract. `get` otherwise throws `NotFound` when no
  row is found; `remove` returns `{ params: { id }, removed }`, including zero
  when nothing is deleted. Verify actual database behavior before changing it.
- `create` derives the owner from `params.user` and produces an ID as
  `<creator.uid>-<md5(data) in lowercase hex>` when no ID is supplied. External
  POST validation disallows supplying an ID or creator. The adapter maps unique
  constraint errors to Feathers `Conflict` and other database errors through
  `sequelizeErrorHandler`; characterize the externally observable error contract.
- `update` and `patch` currently return the submitted data without persisting
  it or checking ownership in the method. They are not implemented updates;
  do not accidentally turn them into writes while modernizing.

### Database model

The existing Sequelize model is named `searchquery`, backed by `search_queries`:

| Attribute | Column | Existing declaration |
| --- | --- | --- |
| `id` | `id` | string, non-null, unique primary key |
| `name` | `name` | string, non-null, globally unique in the model definition |
| `description` | `description` | string, non-null |
| `data` | `data` | string, non-null |
| `creationDate` | `date_created` | date, default `NOW` |
| `lastModifiedDate` | `date_last_modified` | date, default `NOW` |
| `countItems` | `count_items` | integer, default `0` |
| `creatorId` | `creator_id` | integer, non-null |
| — | `hash` | present in the supplied SELECT; deliberately not mapped or written |

Production and the test helper configure `timestamps: false`. Explicitly retain
that behavior and the existing field mappings. There is a `belongsTo` association aliased `creator`, with
`onDelete: 'CASCADE'`, and a default scope including the creator. Characterize
the actual association metadata: the legacy foreign-key declaration uses
`fieldName: 'creator_id'` alongside the `creatorId` attribute and may cause an
additional Sequelize attribute. Avoid creating a duplicate column when fixing
the mapping, and verify compatibility against the real schema.

The old `SearchQuery` is both a plain value-object constructor and a factory
for a Sequelize model (`SearchQuery.sequelize(client)`). Its constructor
stringifies `id`, `name`, `description`, and `data`, defaults `countItems` to
`-1`, and generates an ID from `creator.uid` and `data` if `id` is empty. The
Sequelize model default for `countItems` is separately `0`. Preserve the relevant
paths rather than conflating these defaults.

The model's `toJSON(obfuscate = true)` builds that value object with query
fields and, when loaded, serializes `creator` via
`creator.toJSON({ obfuscate })`. It does not explicitly return `creatorId`.
Create and fetch may have different association-loaded shapes; characterize
both, including JSON-on-the-wire. Importantly, `User`'s current Sequelize
`toJSON` ignores the `obfuscate` option: do not assume this call redacts user
fields or copy it as a security guarantee. Review actual creator fields exposed
and resolve the security/compatibility decision below.

`src/models/collectable-items.model.js` imports `SearchQuery`, calls both
`new SearchQuery(searchQuery)` and `SearchQuery.sequelize(client)`, and defines
a `search_query_id` association. It is reachable through the content-item and
articles model initialization paths. Replacing the default export with a
Sequelize `Model` without adapting this consumer would break those paths. Keep
the value-object role separate from the persisted model if useful; adapt the
consumer minimally or supply a compatible interface. Test initialization and
serialization through this consumer, including repeated model initialization
on one Sequelize client and the association's target/foreign key. Avoid
reinitializing a model in a way that invalidates previously registered
associations. Keep relative `.js` import specifiers working with TS/ESM.

## Decisions and implemented behavior

1. **Ownership.** Scope `find`, `get`, `patch`, and `remove` to the authenticated
   creator and use the actual `id` key. A missing user receives `NotAuthenticated`;
   a missing or another user's query receives `NotFound`. Caller-supplied SQL
   `where` clauses cannot override ownership.
2. **Writes.** Owners can patch `name`, `description`, and `countItems`, with a
   non-empty, additional-properties-forbidden schema. Patching changes
   `lastModifiedDate`; `id`, `data`, and `creatorId` cannot change. Full `update`
   is not registered. Bulk patch and remove are rejected.
3. **Creator.** Responses include only creator `uid` and `username` when loaded;
   no password, email, bitmap or numeric creator ID is returned. Create reloads
   the row so the creator is included consistently.
4. **Response, validation and errors.** `find` returns the shared
   `PublicFindResponse` shape `{ data, pagination: { total, limit, offset } }`.
   This replaces the legacy flat `total`, `limit`, `offset` and `info` fields,
   with no compatibility fields: the only client of this service is the web
   app's saved-search UI (impresso-frontend `feature/save-search-query`), which
   reads `pagination` and must be released together with this change. Retain the successful
   `remove` envelope and map unique constraint errors to `Conflict`. POST still
   accepts integer or decimal-string counts from 0 to 4294967295, matching the
   unsigned database column; invalid values get `BadRequest`. The JSON schemas
   use `anyOf`; numeric-string bounds are also checked by the service.
   No in-repository internal caller uses this service; adapter-specific internal
   `where`, `include`, `group`, `distinct`, `scope`, `findAllOnly`, and ordering
   options are not carried over. The external common-pagination hook remains;
   pagination values are read from `params.query`, with defaults for direct
   service-class calls that do not execute hooks.
5. **Hash.** The user confirmed that `hash` is unused. Do not map, read, or write
   it. The supplied definition says `longtext`, nullable, with a NULL default.
6. **Actual column definitions.** The supplied MySQL schema differs from the old
   Sequelize model: `id` is `varchar(50)` primary key; `name` is nullable
   `varchar(500)` with no single-column unique key shown; `description` and `data` are nullable
   `longtext`; both date columns are non-null `datetime(6)`; `creator_id` is a
   non-null indexed integer; and `count_items` is non-null `int unsigned`. The
   model follows those types and nullability. Sequelize supplies date and count
   defaults on creation; the supplied database columns have no non-NULL defaults.
   Since the legacy ID combines the user UID, a hyphen and 32 MD5 characters,
   creation rejects UIDs longer than 17 characters with `BadRequest` instead of
   writing an ID that exceeds `varchar(50)`. Existing rows with nullable text are
   serialized using the legacy `String(...)` conversion. The supplied column
   listing does not specify the actual foreign-key delete rule.

## Description search and ordering

`find` accepts `term` to search the owner's descriptions by a trimmed,
case-insensitive substring. `%` and `_` are literal characters, not SQL
wildcards; an empty or whitespace-only term means no filter. Terms are limited
to 200 characters. Case conversion and collation follow the database dialect.

`order_by` accepts `name`, `description`, `creationDate`, `lastModifiedDate`,
and `countItems`. Prefix a field with `-` for descending order; the default is
`-lastModifiedDate`. Equal values are ordered by `id` ascending for stable
pagination. Unsupported order values are logged and fall back to the default. For example:

```text
GET /search-queries?term=archive&order_by=-creationDate&limit=10&offset=0
```

Search and ordering apply before pagination and never remove the owner filter.

## Implementation plan

1. Characterize existing behavior with narrow tests, including real Sequelize
   metadata, actual SQLite queries, hook-level validation and JSON serialization.
   Check the deployed table/constraints and internal callers where available;
   document differences from SQLite or unverified production assumptions.
2. Define a Sequelize v6 `Model` subclass with `InferAttributes`,
   `InferCreationAttributes`, appropriate `CreationOptional`/`ForeignKey`
   annotations and `initialize`, following the Barista model where suitable.
   Model the loaded creator association as a non-persisted association, map
   the approved redacted response explicitly, and provide safe initialization and
   the minimal collectable-item compatibility path. Keep deterministic ID
   construction testable and do not introduce a schema migration.
3. Introduce typed service parameters, request data, and results. Initialize the
   model from `app.get('sequelizeClient')`, execute direct Sequelize operations,
   and reproduce the approved behavior and error mappings. Do not pass arbitrary
   external query parameters directly into Sequelize. Use Feathers errors for
   validation, authorization, and ownership failures, as applicable.
4. Register the service with Feathers v5 conventions and retain JWT
   authentication, common find parameter handling, and POST schema validation.
   The service class's direct unit tests do not execute Feathers hooks: test the
   hooks/registration separately. Keep `search-queries.hooks.ts` if it remains
   the clearest local boundary; add a schema file only if actually needed.
5. Update only affected imports/consumers. Use ESM, `@/` for cross-folder
   imports and `.js` extensions in relative imports. Do not bypass types with
   casts, especially `as any`; fix the types or use appropriately typed fixtures.

## Test plan and acceptance criteria

Use Mocha and `import { strict as assert } from 'assert'`. Mirror nearby
`test/unit/services/collections/collections.class.test.ts`; use
`setupTestApp(withDatabase())` and only additional features actually needed.
Register all models before `sync({ force: true })`, use small inline typed
fixtures with fixed dates and two users, isolate data per test, and call
`teardown()` in `after`. Add a focused test helper feature only if necessary;
do not hand-roll an app for service tests. Hook tests must exercise the real
registered hook chain or the actual hook functions, not just direct class calls.

**Model — `test/unit/models/search-queries.model.test.ts`:**

- Assert model/table/attribute mappings, primary key, non-unique name, defaults,
  creator association and absence of unintended timestamp or foreign-key
  columns. Create and reload records with fixed dates/counts.
- Assert deterministic ID generation for same user/data, different data and
  users, and an explicit ID on the value-object path. Test default values and
  string conversion where the legacy constructor uses them.
- Test constraint failure, loaded and unloaded creator associations, JSON
  output and the approved sensitive-field policy. Verify actual cascade behavior
  where supported; don't infer production database constraints from SQLite alone.
- Exercise collectable-item initialization, association and value-object
  conversion, including both initialization orders on a single client.

**Service — `test/unit/services/search-queries/search-queries.class.test.ts`:**

- Test create persistence, creator binding, deterministic ID, accepted
  `countItems` forms and boundaries, duplicate-name behavior, and duplicate-ID
  error mapping. Verify client data cannot select a different owner.
- Test `find` defaults, explicit limit/offset, total and the approved response
  envelope; include empty results and two users. Test any retained internal
  adapter options independently; test hook pagination aliases separately.
- Test `get` and `remove` for owner, absent ID and another user's ID using the
  approved outcomes and exact Feathers error type/message where applicable;
  verify rows and deletion count, not only returned objects.
- Test missing user and attempted unauthorized `patch`, including a database
  reread proving no fields changed. Verify `update` is not registered.

**Hooks/registration:** Test authentication enforcement, POST required fields,
additional-property rejection, valid integer/string `countItems`, and common
query handling (`limit`, `offset`, `page`, `skip`, and limit cap). Check service
registration retains the route and expected methods. Include success and failure
cases for every changed behavior, with exact authorization errors where defined.

## Verification

After implementation, run each new test file in isolation first, for example:

```sh
npx mocha test/unit/models/search-queries.model.test.ts
npx mocha test/unit/services/search-queries/search-queries.class.test.ts
```

Run the hook test file separately too, then the relevant collectable/content-item
tests, `npm run typecheck`, `npm run lint`, and `npm test` as practical. Report
pre-existing or environment-dependent failures separately. SQLite unit tests
do not replace verification of the deployed SQL schema and existing data.

The supplied column definitions were used to align the model; existing data and
the deployed foreign-key delete rule have not been inspected. SQLite does not
enforce MySQL's unsigned type or string length, so the service validates them.
The full unit suite passes (917 tests), as do typecheck and lint.
