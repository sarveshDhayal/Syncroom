# Syncroom: Real-Time Collaboration Platform

**Syncroom** — *Real-time collaboration platform for engineering teams* — is a production-style, horizontally scalable workspace unifying ordered team chat, direct messages, conflict-free CRDT collaborative notes, Kanban task execution, and live cluster telemetry.

## Problem Statement

Modern engineering teams fragment context across disconnected tools—chat apps, shared docs, task boards, and monitoring consoles—while most portfolio chat demos break down under real distributed-systems conditions: out-of-order messages across multiple API instances, duplicate writes on network retries, lost messages during instance restarts, stale presence, or unauthenticated WebSockets.

Syncroom solves this end-to-end with an at-least-once, idempotent real-time architecture backed by PostgreSQL 16, Redis 7, Socket.IO, and Yjs CRDTs behind an Nginx `least_conn` load balancer.

---

## Key Features

- **Real-Time Chat & DMs**: Public/private channels and 1:1 DMs with client-UUID idempotency, atomic per-channel sequence numbers, persistence-before-ack, delivery states (`PERSISTED → ACCEPTED → DELIVERED → READ`), reconnect backfill (`lastSeenSeq`), offline message queue with automatic flush, typing indicators (Redis TTL), replies, edits, soft-deletes, reactions, file/image attachments, cursor pagination (no `OFFSET`), and PostgreSQL `tsvector` + GIN full-text search.
- **Collaborative Notes (Yjs CRDT)**: Multi-editor Tiptap rich-text notes synchronized over an authenticated `/yjs` WebSocket gateway and Redis Pub/Sub across API instances, with live remote cursors, incremental + debounced snapshot persistence, and named version snapshots with CRDT-safe restore.
- **Workspaces, RBAC & Auth**: Argon2id password hashing, 15-min JWT access tokens, `httpOnly` refresh token rotation with theft/reuse detection, session management/revocation, expiring workspace invite links, `OWNER / ADMIN / MEMBER` RBAC enforced on every REST route and Socket/WS event, Redis token-bucket rate limiting, and security audit logs.
- **Operations Dashboard & Observability**: Admin-only live telemetry dashboard (2s polling, Recharts) tracking connected clients per instance, messages/sec, delivery latency `p50/p95/p99`, error rates, rate-limit hits, Postgres/Redis health, and top channels, paired with Prometheus `/metrics` and a provisioned Grafana dashboard.
- **Kanban Task Board**: Drag-and-drop workflow columns (`TODO`, `IN_PROGRESS`, `IN_REVIEW`, `DONE`), assignees, priorities, deadlines, comments, activity history, and links to channel messages or collaborative notes.
- **Premium UI**: Dark-first Linear/Slack-inspired design (`Inter` font, light/dark/system theme toggle), collapsible workspace shell, `Cmd/Ctrl+K` command palette, connection state banner, optimistic UI with rollback, and custom Syncroom SVG logo.

---

## Architecture

```mermaid
flowchart LR
  Web["Next.js Web UI (:3000)"]
  Nginx["Nginx Reverse Proxy (:8080, least_conn, WS Upgrade)"]
  API1["API Instance 1 (:4001)"]
  API2["API Instance 2 (:4002)"]
  API3["API Instance 3 (:4003)"]
  PG["PostgreSQL 16 (Sequences, Truth, FTS GIN)"]
  Redis["Redis 7 (Socket.IO Adapter, Yjs Pub/Sub, Presence TTL, Rate Limits)"]
  Prom["Prometheus (:9090)"]
  Graf["Grafana (:3001)"]

  Web -->|REST / Socket.IO / Yjs WS| Nginx
  Nginx --> API1
  Nginx --> API2
  Nginx --> API3
  API1 --> PG
  API2 --> PG
  API3 --> PG
  API1 <--> Redis
  API2 <--> Redis
  API3 <--> Redis
  Prom -->|/metrics| API1
  Prom -->|/metrics| API2
  Prom -->|/metrics| API3
  Graf --> Prom
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for sequence diagrams and ER schema, and [docs/FAILURE_SCENARIOS.md](docs/FAILURE_SCENARIOS.md) for fault recovery behavior.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Monorepo & Validation | npm workspaces (`@syncroom/web`, `@syncroom/api`, `@syncroom/shared`), TypeScript (strict), Zod |
| Frontend | Next.js 15 (App Router), React 19, Tailwind CSS v4, Framer Motion, TanStack Query, Zustand, Recharts, Tiptap + Yjs |
| Backend | Node.js 20, Express, Socket.IO (`@socket.io/redis-adapter`), `ws` + `y-protocols`, Prisma ORM, Pino, BullMQ, Argon2 |
| Data & Infra | PostgreSQL 16, Redis 7, Nginx (`least_conn`), Docker Compose, Prometheus, Grafana |
| Testing & CI | Jest + Supertest, Playwright E2E, k6 Load Testing, GitHub Actions |

---

## Quick Start (One Command)

```bash
cp .env.example .env
docker compose up --build
```

Seed the demo workspace, users, channels, collaborative note, and Kanban tasks:

```bash
npm run seed
```

### Demo Credentials
- **Admin (Ops + Workspace Owner)**: `sarvesh@syncroom.dev` / `SyncroomDemo123!`
- **Member**: `ananya@syncroom.dev` / `SyncroomDemo123!`

---

## Screenshots

### Real-Time Chat (Dark & Light)
![Syncroom Chat Dark](docs/screenshots/chat-dark.png)
![Syncroom Chat Light](docs/screenshots/chat-light.png)

### Collaborative Notes — Yjs CRDT (Dark & Light)
![Syncroom Notes Dark](docs/screenshots/notes-dark.png)
![Syncroom Notes Light](docs/screenshots/notes-light.png)

### Kanban Board (Dark & Light)
![Syncroom Kanban Dark](docs/screenshots/kanban-dark.png)
![Syncroom Kanban Light](docs/screenshots/kanban-light.png)

### Operations Telemetry Dashboard (Dark & Light)
![Syncroom Ops Dark](docs/screenshots/ops-dark.png)
![Syncroom Ops Light](docs/screenshots/ops-light.png)

---

## Measured Benchmarks (`k6 v2.4.0`)

Measured on Apple Silicon macOS (8 CPU cores, 8 GB RAM) with 1,000 authenticated users across 20 channels and production Redis rate limits enabled. Full raw logs and bottleneck analysis are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

| Benchmark Scenario | Topology | Max Concurrent VUs | Throughput | p50 | p95 | p99 | Error Rate |
| --- | --- | --- | --- | --- | --- | --- | --- |
| WebSocket Messaging (85s ramp) | **1 API Instance** | 1,000 | 6,358.44 delivered/s | 12 ms | 1,230 ms | 2,310 ms | **0.00%** |
| WebSocket Messaging (85s ramp) | **3 API Instances + Nginx** | 1,000 | 6,310.89 delivered/s | 480 ms | 1,890 ms | 3,530 ms | **0.00%** |
| WebSocket Handshake | **1 vs 3 Instances** | 1,000 | 17.47 sessions/s | 0.77 vs 1.06 ms | 25.89 vs **13.08 ms** | 118.75 vs **36.64 ms** | **0.00%** |
| REST API (`rest-load.js`) | **3 API Instances + Nginx** | 100 | 74.46 req/s | 107.68 ms | 2,030 ms | 2,530 ms | **0.00%** |
| Reconnection Storm | **3 API Instances + Nginx** | 150 | 221.63 reconnects/s | **6 ms** | **8 ms** | **13 ms** | **0.00%** |
| Mixed Search + WS | **3 API Instances + Nginx** | 80 | 15.17 searches/s | 78.36 ms | 95.08 ms | 110.53 ms | **0.00%** |

---

## How Scaling & Reliability Work

- **Why Redis**: Decouples stateless API pods for Socket.IO room fanout, Yjs document/awareness updates, TTL-expiring presence/typing, and atomic Lua token-bucket rate limiting.
- **Why Per-Channel Sequence Numbers**: `UPDATE channels SET last_seq = last_seq + 1` inside the same PostgreSQL transaction as message insertion guarantees strict per-channel monotonic ordering even when multiple API pods write concurrently.
- **Why Idempotency (`clientMessageId`)**: Guarantees at-least-once delivery with safe client retries; duplicate submissions return the original persisted row without creating duplicates or sequence gaps.
- **Why Yjs CRDTs**: Mathematical Strong Eventual Consistency allows concurrent edits across multiple API instances and offline tabs to merge cleanly without a central locking OT server.

---

## Security Summary

Argon2id password hashing, 15m JWTs + `httpOnly` refresh token rotation with reuse detection, strict server-side RBAC, Zod validation on every REST route and Socket.IO event, Helmet headers, strict CORS, parameterized Prisma queries (no raw SQL injection), XSS-safe React rendering, and validated uploads behind `StorageProvider`. Details in [docs/SECURITY.md](docs/SECURITY.md).

---

## Honest Limitations & Roadmap

- **Current Limitations**:
  - Docker Desktop was not installed on the local development host, so multi-instance benchmarks and Playwright E2E were verified against native PostgreSQL, Redis, Nginx (`nginx.local.conf`), and 3 Node.js API processes; Dockerfiles and `docker-compose.yml` are validated in CI.
  - Attachments use `LocalDiskStorageProvider` (shared volume in Compose); horizontal multi-host cloud deployments require swapping in an S3/R2 adapter implementing `StorageProvider`.
  - On a single 8-core host, running 3 API pods + Nginx + Postgres + Redis + k6 shares CPU, making cross-instance Redis hops slower at median than a single in-memory Node process even though tail connection latency (`p99`) and fault tolerance improve significantly.
- **Roadmap**:
  - Implement `S3StorageProvider` with presigned URLs.
  - Add PgBouncer connection pooling and Redis Cluster / sharded pub-sub.
  - Offload Yjs snapshot compaction to dedicated BullMQ workers.

---

## Project Structure

```text
syncroom/
├── apps/
│   ├── api/                 # Express, Prisma, Socket.IO, Yjs WS, BullMQ, Prometheus
│   └── web/                 # Next.js App Router, Tailwind, Tiptap+Yjs, Recharts, Playwright
├── packages/
│   └── shared/              # @syncroom/shared Zod schemas, constants, and TS types
├── infra/
│   ├── nginx/               # Nginx least_conn + WS upgrade configs (Docker & local)
│   ├── prometheus/          # Prometheus scrape config
│   └── grafana/             # Datasource, provisioning & Syncroom dashboard JSON
├── loadtest/                # k6 scripts (REST, WS 1000-VU, reconnection storm, mixed)
├── docs/                    # Architecture, Decisions, Benchmarks, Security, Failure Scenarios, Q&A
├── docker-compose.yml       # Full 9-service stack
└── docker-compose.prod.yml  # Production API + Nginx compose overlay
```
