# Syncroom Engineering Interview Q&A

### 1. Why WebSockets (Socket.IO) instead of HTTP polling or SSE?
WebSockets give full-duplex, low-latency (<10 ms median) bidirectional framing over a single persistent TCP connection, which is ideal for chat, typing indicators, delivery receipts, and binary Yjs CRDT frames. HTTP polling wastes bandwidth on repeated headers and introduces polling lag, while SSE is server-to-client only and requires separate HTTP POSTs for every typing/ack/edit event.

### 2. How do you guarantee message ordering across 3 stateless API instances?
Every channel row in PostgreSQL holds `last_seq`. Inside a single `prisma.$transaction`, Syncroom executes an atomic `UPDATE channels SET last_seq = last_seq + 1` (row-level lock on that single channel) and inserts the `messages` row with `(channel_id, seq)` unique constraint. Even if Instance 1 and Instance 2 receive concurrent messages for `#general`, PostgreSQL serializes the `seq` assignment per channel without gaps or out-of-order sequences across instances.

### 3. How does idempotency work on duplicate message submissions?
Each client generates a UUID v4 (`clientMessageId`) before sending. PostgreSQL enforces `@@unique([channelId, clientMessageId])`. Inside the send transaction, Syncroom checks for an existing `(channelId, clientMessageId)` row *before* incrementing `last_seq` (and also catches `P2002` races). Retries return the original persisted message with `duplicate: true` and the original `seq`.

### 4. Why does Syncroom claim at-least-once delivery instead of exactly-once?
Over an unreliable network, a client can disconnect after the server persists a message and before the client receives the ACK frame, causing the client to retry on reconnect. Exactly-once across distributed network boundaries is impossible (Two Generals Problem). Instead, Syncroom pairs **at-least-once delivery** (client retries + offline queue + reconnect backfill) with **idempotent server processing** so duplicates never pollute state.

### 5. How does reconnect backfill avoid missing messages during instance restarts or offline periods?
The client tracks `lastSeenSeq` per channel. When Socket.IO reconnects (potentially to a different API instance via Nginx), the client automatically re-joins its rooms and emits `backfill:request` with `[{ channelId, lastSeenSeq }]`. The server authorizes each channel and returns `WHERE seq > lastSeenSeq ORDER BY seq ASC` using the `(channel_id, seq)` composite index.

### 6. Why Yjs CRDT instead of Operational Transformation (OT) for collaborative notes?
OT requires a central server to transform every operation against concurrent operations in a strict total order, making multi-instance horizontal scaling complex and offline merging fragile. Yjs CRDTs guarantee Strong Eventual Consistency mathematically (commutativity, associativity, idempotency of state updates), allowing multiple API instances to exchange binary updates over Redis Pub/Sub and merge offline/concurrent edits cleanly without a single master lock.

### 7. Why Redis Pub/Sub instead of direct instance-to-instance mesh or Postgres LISTEN/NOTIFY?
Redis Pub/Sub decouples stateless API instances (instances only subscribe to active rooms/channels without discovering peer IPs), supports sub-millisecond fanout for Socket.IO rooms and Yjs updates, and pairs naturally with Redis TTL keys for presence (`EX 45`), typing (`EX 5`), and atomic Lua token-bucket rate limiting. Postgres `LISTEN/NOTIFY` adds unnecessary load and payload limits (8 KB) onto the primary relational DB.

### 8. What bottlenecks did you hit during load testing, and what are the scaling limits?
During initial k6 1,000-VU testing, two real bottlenecks surfaced: (1) awaiting `getUserWorkspaceIds` inside Socket.IO's `connection` callback before attaching `socket.on('channel:join')` caused early join packets to drop; moving listener registration synchronous fixed delivery immediately; (2) checking session revocation in Postgres on every handshake and broadcasting redundant `presence:update` frames on reconnect created an O(N^2) fanout and DB spike, fixed by caching active sessions in Redis (60s TTL) and only emitting presence diffs. Further scaling beyond a single Redis/Postgres primary would shard Redis Pub/Sub by workspace and introduce PgBouncer + read replicas.

### 9. How does refresh token rotation with reuse detection work?
Refresh tokens are 32-byte random secrets hashed with SHA-256 in Postgres (`refresh_tokens`) and stored in `httpOnly`, `SameSite=Lax`, `Path=/api/auth` cookies. Each `/api/auth/refresh` atomically revokes the current token (`replacedById`) and mints a new one inside the same `Session`. If an already-revoked token is replayed, Syncroom detects reuse, revokes the entire `Session` in Postgres and Redis, logs `auth.refresh_reuse_detected` in `audit_logs`, and returns `401 TOKEN_REUSE_DETECTED`.

### 10. How was the k6 load test executed?
A setup script (`loadtest/setup-loadtest.mjs`) creates 1,000 real users across 20 channels in PostgreSQL and generates signed JWTs. k6 (`loadtest/ws-connections.js`) connects VUs directly via Engine.IO v4 / Socket.IO WebSocket frames, joins each VU's channel, sends messages every 2–5 seconds with embedded `ts:<epoch>` timestamps, and measures both server ACK latency and cross-client `message:new` delivery latency across 1 instance vs 3 instances behind Nginx `least_conn`.

### 11. What happens if Redis goes down or an API instance crashes?
If Redis disconnects, `/readyz` turns `503`, `ioredis` retries with exponential backoff, rate limiting fails open with warnings, and auth checks fall back to PostgreSQL. Messages still persist to PostgreSQL. If an API instance receives `SIGTERM`, it flips `/healthz`/`/readyz` to `503`, flushes Yjs snapshots, closes sockets/DB/Redis cleanly, Nginx marks the upstream down, and clients reconnect to surviving instances and recover missed messages via `backfill:request`.

### 12. What would you improve next in production?
(1) Replace `LocalDiskStorageProvider` with S3/R2 presigned uploads; (2) add PgBouncer in front of PostgreSQL and Redis Cluster / sharded Pub/Sub; (3) partition `messages` by `workspace_id` or time range as volume grows; (4) move Yjs snapshot compaction into a dedicated BullMQ worker pool so API pods stay purely event-driven.
