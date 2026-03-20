# Task Progress: fix-delivery-queue-stale (Issue #50496)

Created: 2026-03-20T04:31:07Z

## Status: COMPLETE

## Completed

- Layer 1: TTL expiry in recovery (DEFAULT_MAX_AGE_MS = 24h, maxAgeMs opt, expiredAge in RecoverySummary)
- Layer 2: Log ack failures in deliver.ts (replace silent .catch(() => {}) with log.warn)
- Layer 3: Persist sessionId field in QueuedDeliveryPayload (future orphan detection)
- Tests: 42 tests passing (6 new tests added)

## Commits

- 3ff0799837 fix(delivery-queue): add TTL expiry for stale entries in recovery
- 0ca5a6bc98 fix(delivery-queue): persist sessionId field for future orphan detection
- 579fe764ed fix(delivery-queue): log ack failures instead of silently swallowing

## Session Log

- 2026-03-20T04:31:07Z: Task started
- 2026-03-20T04:40:00Z: All 3 layers implemented and tested. 42/42 tests passing.
