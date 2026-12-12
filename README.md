# Idempotent Payment Webhook Processor

When a payment gateway sends the same notification twice, the shop should still record one payment. This FastAPI service saves signed events in SQLite, acknowledges receipt, and processes orders in a background worker.

**Webhook Kingdom** is an interactive village that shows how the service handles a ₹499 book order. Follow the envelope through a successful payment, a duplicate, a retry, or a refund. A separate walkthrough follows a real open-source change through [Flask pull request #6168](https://github.com/pallets/flask/pull/6168).

![Webhook Kingdom village map showing the gatehouse, archive, workshop and castle](app/village/map.png)

## Quick start

Use Python 3.11+ and PowerShell. If you already have the repository, start at the virtual environment step from the project root.

```powershell
git clone https://github.com/Bhavesh1506/Webhook-Processor.git
Set-Location Webhook-Processor
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:WEBHOOK_SECRET = "development-secret"
$env:OPERATOR_TOKEN = "local-demo-operator-token"
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

Open [the village](http://127.0.0.1:8000/) or [Swagger UI](http://127.0.0.1:8000/docs). Keep the server running while exploring. Use Ctrl+C to stop it.

The example credentials are for local demos only. Set independent random values elsewhere. Startup requires `WEBHOOK_SECRET`. Setting `OPERATOR_TOKEN` enables access to live metrics and dead letters. The default database is `data/webhooks.db`, configurable through `DATABASE_PATH`.

## Explore the village

Choose **Duplicate message** and press **Play**. Pause at **Duplicate skipped**. Two messages have arrived, but the worker has only one receipt to process. Switch from **Story** to **Engineer view** at the same step to inspect the event ID, JSON, retry deadline and SQLite state. Use the arrows or timeline to revisit a step. Select an agent's name to see its job.

| Agent | Job | Code |
| --- | --- | --- |
| Gatekeeper | Check the signature and payment details | [Security](app/security.py) and [validation](app/validation.py) |
| Archivist | Save a receipt and recognize duplicates | [Repository](app/repository.py) |
| Worker | Apply an order change or schedule a retry | [Processor](app/processor.py) |
| Treasurer | Show the order outcome or flag a case for review | [Database tables](app/database.py) |

The [six payment replays](app/walkthrough.py) cover success, duplicate delivery, temporary failure, three failed attempts, an invalid signature and a refund. They use the payment functions with fixed inputs and temporary SQLite databases. Playback uses cached snapshots, simulated failures and a clock that advances to retry deadlines. HTTP labels illustrate the corresponding responses. **Live metrics** reads the running server's counters separately. Replaying a scenario leaves those counters untouched.

### Follow a real GitHub pull request

Open [the Flask walkthrough](http://127.0.0.1:8000/?repo=flask). The Scout introduces the proposal to raise Flask’s minimum Python version to 3.11. The Archivist counts changed files, the Inspector explains compatibility and automated checks, and the Steward reports the merge decision.

The browser requests public GitHub metadata for this specific PR, its files, reviews and [head commit checks](https://github.com/pallets/flask/commit/7689f98403e2c0b0bc8d1031e60f8cff2620e86a/checks). The footer identifies the source. If the requests time out, hit a rate limit or yield incomplete data, the page uses a [bundled snapshot](app/village/flask.js). That snapshot shows 12 files changed, 13 of 14 checks passing, and a merge on October 7, 2026. This read-only replay displays published results. It runs no Flask code and writes nothing to GitHub.

## API reference

| Endpoint | Access and behavior |
| --- | --- |
| `POST /webhook` | Send the lowercase hexadecimal HMAC-SHA256 of the exact body in `X-Signature`. Maximum body size is 64 KiB. |
| `GET /metrics` | Operator token required. Returns unique receipts, skipped duplicates and counts by processing state. |
| `GET /dead-letters` | Operator token required. Supports `limit` (1–100) and `offset`. |
| `GET /walkthrough/{scenario}` | Public sample frames for `capture`, `duplicate`, `retry`, `dead`, `invalid` or `refund`. |

Use `Authorization: Bearer <OPERATOR_TOKEN>` for operator endpoints. The webhook returns `202` for new and matching duplicate receipts, `409` for changed content under an existing ID, and `503` with `Retry-After` for temporary SQLite lock contention.

## Architecture

```mermaid
flowchart LR
    G[Gateway: at-least-once delivery] -->|raw JSON + X-Signature| W[POST /webhook]
    W -->|HMAC verification + validation| E[(events ledger)]
    W -->|202 Accepted| G
    E -->|polls due events| K[Background worker]
    K -->|one SQLite transaction| O[(orders)]
    K -->|failure + backoff| E
    K -->|max attempts| D[(dead_letters)]
    M[GET /metrics] --> E
```

## Webhook ingestion

1. FastAPI reads the raw body.
2. The generic HMAC-SHA256 verifier checks `X-Signature`.
3. The event is validated: IDs, type, positive integer amount, and timezone-aware `occurred_at`.
4. SQLite inserts it with `status = received`.
5. The API returns `202 Accepted` only after the insert commits.

This is like a restaurant host writing an order ticket before saying “order received.” The kitchen works separately, so the gateway does not wait for the business operation.

## Background processing and concurrency

The worker polls every second for `received` events and failed events whose `next_attempt_at` is due. For each event it starts `BEGIN IMMEDIATE`, reads the event again inside that transaction, changes the order, then marks the event processed.

`BEGIN IMMEDIATE` permits one SQLite writer at a time. If two workers select one event, one finishes first; the other gets the write lock afterwards, sees `processed`, and does nothing. SQLite is suitable for this local project, but one writer at a time limits high-volume horizontal scaling.

## Event lifecycle and states

```mermaid
stateDiagram-v2
    [*] --> received
    received --> processed
    received --> failed
    failed --> processed: retry is due
    failed --> failed: second failure
    failed --> dead_lettered: third failure
```

| Gateway event | Local order state |
| --- | --- |
| `payment.captured` | `paid` |
| `payment.failed` | `failed` |
| `payment.refunded` | `refunded` |

Order state and processing state answer different questions. A `payment.failed` notification can be successfully `processed` while the order becomes `failed`. The processor uses the gateway's `occurred_at` time to ignore older updates. A failed order can advance to paid or refunded, a paid order can advance to refunded, and a refund is terminal. Repeated states leave the order unchanged.

## Database design

- `events`: receipt ledger; `event_id TEXT NOT NULL PRIMARY KEY` blocks duplicate deliveries.
- `orders`: local state and `last_event_occurred_at` for ordering.
- `dead_letters`: terminal failures with payload, attempts, error, and timestamps.
- `counters`: duplicate-delivery metric.

Existing databases migrate safely on startup. The migration preserves rows and stops if legacy rows have missing IDs rather than deleting data.

## Guarantees and limits

While a receipt is retained, matching redeliveries cannot repeat its committed local order change. The worker commits the order change and completion marker together. A savepoint undoes partial changes before recording a processing failure. After a crash, the worker can resume from the saved receipt or retry deadline.

This model assumes one payment lifecycle per order. Partial captures and partial refunds need a richer model. SQLite serializes writers. External effects such as sending email require separate delivery and deduplication mechanisms.

## Retry and dead letters

Failures persist `attempts`, `last_error`, and `next_attempt_at`. Retry delays are 1 and 2 seconds. The third failure records a dead letter. SQLite preserves that information across restarts.

## Tests

Run the suite from the project root. It creates isolated databases and exercises payment processing, retries, concurrency, recovery, and all six payment walkthroughs.

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

## Example webhook

In another PowerShell window:

```powershell
$body = '{"event_id":"evt_demo_001","type":"payment.captured","amount":500,"order_id":"order_demo_001","occurred_at":"2026-11-04T12:00:00Z"}'
$secret = "development-secret"
$hmac = [System.Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($secret))
$signature = -join ($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes($body)) | ForEach-Object { $_.ToString("x2") })
Invoke-RestMethod -Uri "http://127.0.0.1:8000/webhook" -Method Post -ContentType "application/json" -Headers @{"X-Signature"=$signature} -Body $body
```

The immediate response is `{"status":"accepted"}`. The worker processes it shortly afterwards.

## Ten concurrent deliveries demonstration

Run against an isolated local server without other traffic. The demo measures global counters. In the second PowerShell window, use the same values as your local server:

```powershell
$env:WEBHOOK_SECRET = "development-secret"
$env:OPERATOR_TOKEN = "local-demo-operator-token"
.\.venv\Scripts\python.exe scripts/concurrent_demo.py
```

The script sends ten concurrent copies of one signed event and exits unsuccessfully unless it observes exactly 1 accepted delivery, 9 duplicate acknowledgements, and 1 newly processed event.

## Reconcile a gateway export

Supply a CSV with `event_id,type,amount,order_id` columns. The script opens the database read-only and reports missing gateway events or mismatched fields. Exit codes are 0 for a match, 1 for discrepancies and 2 for input or database errors.

```powershell
.\.venv\Scripts\python.exe scripts/reconcile.py gateway-events.csv --database data/webhooks.db
```
