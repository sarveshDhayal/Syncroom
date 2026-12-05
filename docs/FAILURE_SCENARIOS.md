# Failure Scenarios & Recovery Matrix

This document details how Syncroom behaves under real infrastructure and network faults and how each failure mode is handled and verified.

## 1. Redis Disconnect / Temporary Outage
- **What Breaks**:
  - Cross-instance Socket.IO fanout (`@socket.io/redis-adapter`) and Yjs pub/sub pause while Redis is unreachable.
  - Presence TTL refreshes and typing indicators cannot update Redis.
  - `/readyz` returns `503 Service Unavailable` (`checks.redis = "down"`), signaling Nginx/orchestrator not to route new readiness-gated traffic if applicable.
- **Graceful Degradation**:
  - `createRedisClient` uses exponential backoff `retryStrategy(times => Math.min(times * 100, 3000))` and `maxRetriesPerRequest: null` so the API process never crashes on an unhandled Redis error.
  - Distributed rate limiting (`consumeTokenBucket`) fails open with a structured warning log rather than locking all users out during a Redis blip.
  - Auth session revocation checks (`isSessionRevoked`) fall through cleanly to PostgreSQL `sessions.revoked_at`.
  - Message persistence still succeeds in PostgreSQL; once Redis reconnects, clients recover any missed cross-instance broadcasts via `backfill:request` using `lastSeenSeq`.

## 2. API Instance Restart / Crash (`api-1` killed)
- **What Happens**:
  - On `SIGTERM` / `SIGINT`, the API sets `shuttingDown = true` (`/healthz` and `/readyz` return `503`), stops accepting new HTTP connections, flushes Yjs snapshots to Postgres, closes Socket.IO & BullMQ workers, and closes Prisma + Redis cleanly.
  - Active WebSocket clients connected to `api-1` receive a `disconnect` event; Nginx `least_conn` marks `api-1` down (`max_fails=3 fail_timeout=10s`) and routes reconnects to `api-2` / `api-3`.
- **Client Recovery**:
  - The frontend banner transitions to **Reconnecting**.
  - On reconnect to `api-2`, the client automatically re-joins tracked rooms and emits `backfill:request` with `{ channelId, lastSeenSeq }`, receiving all messages with `seq > lastSeenSeq` in ascending sequence order.

## 3. Client Network Interruption & Offline Queue
- **What Happens**:
  - Browser goes offline (`navigator.onLine === false`) or WebSocket drops.
  - Frontend displays the **Offline** banner.
- **Recovery**:
  - Messages sent while offline receive a local UUID (`clientMessageId`), are rendered optimistically as `Queued (offline)`, and persisted in `localStorage`.
  - Upon reconnect, `ensureSocketConnected` flushes every queued message in FIFO order via `message:send` and reconciles the optimistic row with the server-assigned `seq` and `ACCEPTED` state.

## 4. Duplicate Message Submission (At-Least-Once Retries)
- **What Happens**:
  - Client retries `message:send` after a transient timeout with the same `(channelId, clientMessageId)`.
- **Recovery**:
  - Inside the PostgreSQL transaction, Syncroom checks `@@unique([channelId, clientMessageId])` before incrementing `channels.last_seq`.
  - If the row already exists (or a concurrent race hits `P2002`), the transaction aborts the sequence increment and returns the original persisted message with `duplicate: true` and the original `seq`. No duplicate row or sequence gap is created.

## 5. Presence Expiry
- **What Happens**:
  - A client tab closes abruptly without a clean WebSocket close frame (e.g., laptop sleep or network cut).
- **Recovery**:
  - Presence entries in Redis (`syncroom:presence:user:<id>`) have a 45-second TTL refreshed every 20 seconds by `presence:heartbeat`.
  - Once heartbeats stop, Redis automatically expires the key within <= 45 seconds so teammates no longer see a stale `online` status.
