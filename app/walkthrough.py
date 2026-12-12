"""Replay fixed payment examples with the real processor in a private database."""

import hashlib
import hmac
import json
from contextlib import closing
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal

from app.database import connect, initialize
from app.processor import process_event
from app.repository import get_event, insert_event, metrics
from app.security import is_valid_signature
from app.validation import validate_event

Scenario = Literal["capture", "duplicate", "retry", "dead", "invalid", "refund"]


@lru_cache(maxsize=6)
def replay(scenario: Scenario) -> list[dict[str, object]]:
    # Only fixed examples enter this cache. No production key or database is used.
    with TemporaryDirectory() as folder:
        path = str(Path(folder) / "sample.db")
        initialize(path)
        steps: list[dict[str, object]] = []
        sample = dict(event_id="evt_71", order_id="book_42", amount=49900,
                      type="payment.captured", occurred_at="2026-11-25T10:00:00Z")

        def record(stage: str, result: str) -> None:
            row = get_event(path, str(sample["event_id"]))
            with closing(connect(path)) as db:
                order = db.execute("SELECT status FROM orders WHERE order_id = 'book_42'").fetchone()
            steps.append({
                "stage": stage, "result": result, "message": sample.copy(),
                "event": row["status"] if row else None,
                "failures": row["attempts"] if row else 0,
                "next_attempt_at": row["next_attempt_at"] if row else None,
                "order": order["status"] if order else None, "metrics": metrics(path),
            })

        record("arrive", "POST /webhook")
        body = json.dumps(sample).encode()
        key = "isolated-example"
        signature = hmac.new(key.encode(), body, hashlib.sha256).hexdigest()
        if scenario == "invalid":
            signature = "0" * 64
        if not is_valid_signature(body, signature, key):
            record("reject", "401 invalid signature")
            return steps
        payment = validate_event(json.loads(body))
        record("verify", "HMAC-SHA256 · valid")
        insert_event(path, payment)
        record("save", "202 accepted")
        if scenario == "duplicate":
            if not insert_event(path, payment):
                record("skip", "202 already received")

        # Advance a logical clock to the persisted deadline without sleeping.
        clock = payment["occurred_at"]
        for attempt in range(3):
            record("work", "process_event · attempt " + str(attempt + 1))
            fail = scenario == "dead" or (scenario == "retry" and attempt == 0)
            result = process_event(path, payment["event_id"], lambda _: fail, clock)
            if result == "processed":
                record("paid", result)
                break
            if result == "dead_lettered":
                record("dead", result)
                return steps
            record("wait", result)
            clock = str(steps[-1]["next_attempt_at"])

        if scenario == "refund":
            sample.update(event_id="evt_72", type="payment.refunded", occurred_at="2026-11-25T10:05:00Z")
            refund = validate_event(sample)
            insert_event(path, refund)
            record("refund", "202 accepted")
            record("refunded", process_event(path, refund["event_id"]))
        return steps
