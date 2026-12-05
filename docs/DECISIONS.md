# Syncroom Architecture & Engineering Decisions

This document records key technical choices, trade-offs, and ambiguity resolutions made while building Syncroom.

## 1. Monorepo & Workspace Tooling
- **Decision**: npm workspaces (`apps/web`, `apps/api`, `packages/shared`) with TypeScript strict mode (`tsconfig.base.json`).
- **Rationale**: Mandated by stack specification; avoids extra build orchestration overhead (Turborepo/Nx) while ensuring `@syncroom/shared` Zod schemas and types compile cleanly and are shared directly across API and Web.

## 2. Database & Sequence Assignment (`channelSeq`)
- **Decision**: Maintain a `lastSeq` integer column on `Channel` and increment it atomically inside a Prisma `$transaction` using `UPDATE "Channel" SET "lastSeq" = "lastSeq" + 1 WHERE id = $1 RETURNING "lastSeq"` (or Prisma `update({ data: { lastSeq: { increment: 1 } } })` which executes an atomic `SET last_seq = last_seq + 1` in PostgreSQL) paired with `Message` insertion in the exact same transaction.
- **Alternative Considered**: Redis `INCR` for sequence numbers or PostgreSQL `SERIAL` global sequence.
- **Trade-off**:
  - Global `SERIAL` creates gaps per channel and makes backfill ranges noisy.
  - Redis `INCR` can lose sequence state on Redis restart without AOF `fsync=always`, causing split-brain with Postgres.
  - Atomic Postgres `UPDATE ... SET last_seq = last_seq + 1` acquires a row-level lock on that single channel row for the duration of the short insert transaction, guaranteeing strictly monotonic, gap-free per-channel sequence numbers across all API instances while persisting before acknowledgement.

## 3. Idempotency & At-Least-Once Delivery
- **Decision**: Every message creation carries a client-generated UUID (`clientMessageId`), enforced via a composite unique constraint `@@unique([channelId, clientMessageId])` on `Message`.
- **Behavior**: If a client retries due to timeout or reconnect, the API checks/catches the unique violation (`P2002`) inside the same channel scope and returns the existing persisted message instead of inserting a duplicate or incrementing `lastSeq` unnecessarily. (To avoid incrementing `lastSeq` on duplicate retries, the transaction checks for an existing `(channelId, clientMessageId)` row first before incrementing `Channel.lastSeq`, and handles any race via `P2002` rollback + fetch).
- **Guarantee**: At-least-once delivery with idempotent server processing. Never claims exactly-once network delivery.

## 4. Refresh Token Rotation & Reuse Detection
- **Decision**: Store SHA-256 hashes of opaque 32-byte random refresh tokens in `RefreshToken` rows tied to a `Session` (`familyId` / `sessionId`), delivered in an `httpOnly`, `SameSite=Lax` (or `Strict` where compatible; `Lax` allows top-level navigation), `Secure` (in production HTTPS) cookie.
- **Reuse Detection**: Each refresh token has `revokedAt` and `replacedById`. If a client presents an already-revoked refresh token, the server detects token theft/reuse, immediately revokes the entire `Session` (invalidating the current active token in that family too), writes an `AuditLog` entry, and returns `401`.

## 5. Collaborative Notes (Yjs CRDT + Cross-Instance Sync)
- **Decision**: Dedicated `ws` WebSocket endpoint (`/yjs`) sharing the same HTTP server as Express and Socket.IO (explicit `noServer` upgrade routing on `/socket.io` vs `/yjs`), using `y-websocket` binary sync/awareness framing (`lib0/encoding`, `lib0/decoding`, `y-protocols/sync`, `y-protocols/awareness`), authenticated via JWT query/protocol or handshake cookie + workspace/document RBAC check before upgrade/join.
- **Cross-Instance Sync**: Each API instance subscribes to Redis Pub/Sub channel `syncroom:yjs:doc:<docId>` (using binary-safe Buffer publishing/base64 payload) so edits and awareness cursors on instance A propagate to instance B in real time.
- **Persistence**: Incremental Yjs updates are appended to `DocumentUpdate` rows in Postgres; a debounced compactor writes merged snapshot bytes to `Document.content` and trims/compacts superseded incremental rows while preserving explicit `DocumentVersion` named snapshots.

## 6. Storage Abstraction for Attachments
- **Decision**: `StorageProvider` interface (`save`, `getStream`, `delete`) with `LocalDiskStorageProvider` writing to a configurable `UPLOAD_DIR` (backed by a Docker volume in compose). Validates MIME allowlist, file extension, magic bytes/basic header verification where applicable, and max byte size (`MAX_UPLOAD_BYTES`, default 10 MB).

## 7. Local Environment Notes
- **Environment**: Apple Silicon macOS (8 CPU cores, 8 GB RAM), Node.js v20.20.2, PostgreSQL 18 (local), Redis 8 (Homebrew), Nginx (Homebrew), k6 (Homebrew).
- **Docker**: Docker Desktop is not pre-installed on this host; `Dockerfile`s, `docker-compose.yml`, and `docker-compose.prod.yml` are written to specification, and all multi-instance, Nginx, Redis, Postgres, and k6 verification runs directly against the live local 3-instance + Nginx + Redis + Postgres topology (plus Docker syntax/config validation where possible).
