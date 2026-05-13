# Alerts Service (DealDesk)

B2B **Alerts Service**: HTTP API for alert subscriptions, event ingest, matched notification records (intent only—no real email/SMS), and read APIs. One Node service, PostgreSQL persistence.

---

## Engineering decisions

1. **What parts of the problem were ambiguous?**  
   Whether read routes (`GET /v1/subscriptions`, `GET /v1/notifications`) should require the API key. The brief says to protect **mutating** routes only, so those GETs are public and scoped by `tenantId` query. Filter semantics when a field is omitted: **missing `dealStage` or `minAmount` in `filters` means no constraint** on that dimension. **`filters` may include additional keys** (stored as JSON); matching uses only `dealStage` and `minAmount` today, which satisfies “at minimum support” without rejecting forward-compatible payloads.

2. **What schema did you choose and why?**  
   Normalized tables: `subscriptions`, `events`, `notifications`, plus `idempotency_keys` linking `(tenant_id, key)` → `event_id` so replays return the same notifications without duplicating rows. JSONB `filters` keeps subscription rules flexible while matching in application code (simple and clear for moderate volume).

3. **How does idempotency work exactly?**  
   On **`POST /v1/events`**, if the **`Idempotency-Key`** header is present (non-empty after trim), the handler runs in a transaction. It takes a **transaction-scoped advisory lock** `pg_advisory_xact_lock(hashtext(tenantId), hashtext(key))` (two int keys—no NUL bytes in SQL text) so concurrent duplicates serialize. It then looks up **`idempotency_keys`**. If a row exists, it loads that **`events`** row and all **`notifications`** for that `event_id`, commits, and returns **`200`** with the same shape as the first request, with **`idempotentReplay: true`**. If no row exists, it inserts the **event**, records **`idempotency_keys`**, creates **matched notifications** as usual, commits, and returns **`idempotentReplay: false`**. Same key with a **different `tenantId`** is independent. Requests **without** the header always create a new event (and notifications). A replay **ignores** body differences for matching; the stored event from the first request is returned.

4. **What trade-offs did you make because of time?**  
   Matching loads all subscriptions for a tenant in one query and filters in Node (no SQL expression for filters yet). No background worker, no outbound webhook delivery, no rate limiting. Minimal notification `status` value set (`QUEUED` only).

5. **What would you improve with another day?**  
   SQL-level filter matching and indexes, optional API key on read routes, `notification` status transitions + `POST .../retry`, OpenAPI published from route defs, migration version table, richer idempotency response metadata, and structured audit fields.

6. **Did you use AI assistance?**  
   I used Claude AI as a lightweight development assistant.

   **Prompts used:**
   - basic Hapi route scaffolding  
   - Joi validation examples  
   - PostgreSQL schema suggestions  
   - logging and error-handling examples  

   **Accepted:**
   - boilerplate and structural suggestions  
   - example validation and logging patterns  

   **Rejected:**
   - overly complex abstractions  
   - implementations that did not fit the project requirements or desired architecture  

   **Manually changed:**
   - database schema and relationships  
   - idempotency behavior  
   - event matching logic  
   - API structure, validation flow, and tests  
   - overall architecture and implementation details  

   AI was used primarily as a productivity aid, while all core engineering decisions and final implementation details were manually designed and reviewed by me.

   **Implementation detail:** idempotency locking uses **`pg_advisory_xact_lock(hashtext(tenantId), hashtext(key))`** because PostgreSQL rejects NUL bytes in UTF-8 text parameters. Subscription **`filters`** use Joi **`.unknown(true)`** for forward-compatible JSONB. **`cross-env`** supports **`npm test`** on Windows; **`scripts/docker-entry.mjs`** runs migrations then the server in Docker. Notification queue logs record **destination length** only, not full URLs or email addresses.

---

## Assumptions and trade-offs (short)

- **Assumptions:** `tenantId` values are trusted enough for coarse multi-tenancy; **GET** list endpoints are **public** because the brief only requires **`x-api-key`** on **mutating** routes (trade-off: anyone with a `tenantId` can list; mitigated in real deployments by network policy or adding read auth). **Currency** is not modeled; **`amount`** is a single number compared to **`minAmount`**. **Idempotency** is keyed by **`(tenantId, Idempotency-Key)`** only on **`POST /v1/events`**.  
- **Trade-offs:** filter matching is done in the app after loading all subscriptions for a tenant (simple, fine for small tenants). **Notification `status`** is only **`QUEUED`** (no delivery states until a worker exists). **Intent** is **persisted** in **`notifications`** (primary); structured logs record flow **without logging destination contents** (only lengths where relevant).

---

## Goal (brief)

1. Store **alert subscriptions** (who cares about what).  
2. **Ingest events** and match to subscriptions.  
3. Persist **notification outcomes** (**`notifications`** table—intent / queued—not real delivery); structured logs support ops **without logging destination secrets**.  
4. **Operate safely**: validation, API key on writes, structured errors, logging, tests, easy local run.

---

## Required stack (as implemented)

- Node.js **≥ 18**, **ES modules** (`"type": "module"`).
- **@hapi/hapi**, **joi**, **@hapi/boom**, **PostgreSQL** (`pg`), **winston**, **mocha + chai + supertest** (`cross-env` for `NODE_ENV` on Windows).

Nice-to-have included: **SQL migrations** + **`npm run migrate`**, **Docker Compose** for **Postgres + the app** (image runs migrations then `npm start` equivalent), and a static **`openapi.yaml`**.

---

## Run locally

**Prerequisites:** Node 18+, Docker (optional but recommended for Postgres).

1. **Postgres + API (Docker)**

   ```bash
   docker compose up --build -d
   ```

   The **`app`** service waits for Postgres to be healthy, runs **`npm run migrate`** (via the image entrypoint), then starts the server on **port 3000**. Set **`API_KEY`** in a project **`.env`** file (Compose reads it for `${API_KEY}`) or export it in your shell before `docker compose up`.

   Postgres is still published on **`localhost:5432`** for local **`npm test`** / tools.

2. **Postgres only (Docker)**

   If you prefer to run the Node process on the host:

   ```bash
   docker compose up -d postgres
   ```

   Default URL matches **`.env.example`**:  
   `postgresql://alerts:alerts@localhost:5432/alerts`

3. **Configure (host-run workflow)**

   ```bash
   cp .env.example .env
   # edit .env — set API_KEY and DATABASE_URL if needed
   ```

4. **Migrations (host)**

   ```bash
   npm run migrate
   ```

5. **Start (host)**

   ```bash
   npm start
   ```

6. **Tests** — with Postgres up and **`.env`** containing **`DATABASE_URL`** and **`API_KEY`** (tests load **`.env`** via `dotenv`):

   ```bash
   npm test
   ```

   If you prefer explicit env vars instead of `.env`:

   ```bash
   set DATABASE_URL=postgresql://alerts:alerts@localhost:5432/alerts
   set API_KEY=change-me-to-a-long-random-secret
   npm test
   ```

   PowerShell (explicit):

   ```powershell
   $env:DATABASE_URL="postgresql://alerts:alerts@localhost:5432/alerts"
   $env:API_KEY="change-me-to-a-long-random-secret"
   npm test
   ```

### API contract (OpenAPI)

Static spec: **`openapi.yaml`** in the repo root (paths, schemas, `x-api-key` security on mutating routes).

---

## API (curl)

Replace `API_KEY` and base URL as needed (`http://localhost:3000` by default).

**Health (no key)**

```bash
curl -s http://localhost:3000/health
```

**Create subscription (requires `x-api-key`)**

```bash
curl -s -X POST http://localhost:3000/v1/subscriptions \
  -H "Content-Type: application/json" \
  -H "x-api-key: API_KEY" \
  -d "{\"tenantId\":\"acme\",\"channel\":\"EMAIL\",\"destination\":\"ops@acme.test\",\"filters\":{\"dealStage\":\"WON\",\"minAmount\":10000}}"
```

**List subscriptions**

```bash
curl -s "http://localhost:3000/v1/subscriptions?tenantId=acme"
```

**Ingest event (with optional idempotency)**

```bash
curl -s -X POST http://localhost:3000/v1/events \
  -H "Content-Type: application/json" \
  -H "x-api-key: API_KEY" \
  -H "Idempotency-Key: my-key-1" \
  -d "{\"tenantId\":\"acme\",\"dealId\":\"d-42\",\"dealStage\":\"WON\",\"amount\":25000,\"occurredAt\":\"2026-05-13T12:00:00.000Z\"}"
```

**List notifications**

```bash
curl -s "http://localhost:3000/v1/notifications?tenantId=acme&limit=20"
```

---

## Authentication

- **`POST /v1/subscriptions`**, **`POST /v1/events`**: require header **`x-api-key`** equal to **`API_KEY`** from the environment.  
- **`GET /health`**: public.  
- **`GET /v1/subscriptions`**, **`GET /v1/notifications`**: public in line with “mutating routes only” (see engineering decisions).

---

## Request correlation

Each request uses header **`x-request-id`** if provided; otherwise a UUID is generated. The same value is returned on the response as **`x-request-id`** and included in structured request logs.

---

## Errors

Clients receive **Boom** JSON payloads without raw stack traces (except development nuances per Hapi/Boom defaults). Validation failures return **400** with a clear message.

---

## Deliverables checklist

- **`.env.example`** — included.  
- **`openapi.yaml`** — static OpenAPI 3 description of routes and payloads.  
- **Git** — initialize with `git init` before submit; include remote or zip per assignment.  
- **`npm test`** — runs Mocha (skips integration tests if `DATABASE_URL` unset).  
- **`npm start`** — starts the server after `dotenv` loads `.env`.

---

## Optional stretch (not implemented in code)

### `POST /v1/deliveries/:notificationId/retry` (API-key protected)

If implemented, this route would: validate **`x-api-key`**, load **`notificationId`**, ensure it belongs to the caller’s scope (e.g. same **`tenantId`** as body or header policy), allow only **terminal failed** or **dead-letter** rows, then set **`status`** to something like **`PENDING_RETRY`** (or insert a **delivery job** row) so a **background worker** picks it up—without performing delivery inside the HTTP handler.

### Real webhook delivery: timeouts, backoff, no full worker in this repo

Without building a complete worker here, a production design would:

1. **API path:** enqueue a **delivery job** (or flip **`QUEUED` → `DISPATCHING`**) and return quickly.  
2. **Worker path:** for **`WEBHOOK`**, issue **`POST`** to **`destination`** with a strict **client timeout** (e.g. 5–10s), record **HTTP status**, **latency**, and **truncated response body** in **`delivery_attempts`**.  
3. **Retries:** on timeout or **5xx**, mark **retryable** and schedule **exponential backoff with jitter** (cap max delay); on **4xx** (except 429 policy), often **non-retryable**.  
4. **Safety:** cap **max attempts**, move to **DLQ**, and enforce **per-destination concurrency** so one bad URL cannot starve others.

That satisfies **timeouts + backoff** while keeping this submission a **single HTTP service** plus DB—**not** a long-running dispatcher process.
