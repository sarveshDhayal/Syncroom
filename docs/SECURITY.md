# Syncroom Security Architecture

This document summarizes the security controls implemented across Syncroom, how each is enforced on the server, and honest boundaries/assumptions.

## 1. Password Hashing & Credential Storage
- **Argon2id** (`argon2.hash(..., { type: argon2.argon2id })`) is used for all user passwords.
- Plaintext passwords are never logged (redacted in `pino` via `redact.paths`) or returned by any API endpoint.

## 2. JWT Access Tokens & Refresh Token Rotation with Reuse Detection
- **Access tokens**: Short-lived JWTs (`15m` / `900s` default) signed with HMAC-SHA256 (`JWT_ACCESS_SECRET`), carrying `sub` (user ID), `sessionId`, `email`, and `isSystemAdmin`. Verified on every protected REST route, Socket.IO handshake, and Yjs `/yjs` WebSocket upgrade.
- **Refresh tokens**: Opaque 32-byte cryptographically random tokens (`crypto.randomBytes(32)`). Only the SHA-256 hash (`tokenHash`) is persisted in PostgreSQL (`refresh_tokens`). Delivered exclusively via `httpOnly`, `SameSite=Lax`, `Path=/api/auth`, `Secure` (in production HTTPS) cookies.
- **Rotation & Reuse Detection**: Every `/api/auth/refresh` call atomically revokes the presented refresh token (`revokedAt`, `replacedById`) and issues a fresh one in the same `Session`. If a previously rotated/revoked token is replayed, Syncroom revokes the entire `Session` and all its tokens in PostgreSQL, marks `syncroom:session:revoked:<sessionId>` in Redis, writes an `AuditLog` entry (`auth.refresh_reuse_detected`), clears the cookie, and returns `401 TOKEN_REUSE_DETECTED`.
- **Session Revocation**: Users can list active sessions (`GET /api/auth/sessions`), revoke individual sessions (`DELETE /api/auth/sessions/:id`), and password changes (`POST /api/auth/change-password`) automatically revoke all other active sessions.

## 3. Server-Side RBAC & Workspace Isolation
- Every workspace, channel, DM, message, attachment, document, and Kanban task endpoint verifies membership and role (`OWNER` > `ADMIN` > `MEMBER`) on the server (`assertWorkspaceMember`, `assertChannelAccess`, `assertDocumentAccess`).
- Private channels and 1:1 DMs require explicit `ChannelMember` rows; full-text search (`messages/search`) scopes SQL queries by `(c.type = 'PUBLIC' OR cm.id IS NOT NULL)` inside the authorized `workspace_id`.
- Operations dashboard endpoints (`/api/ops/*`) strictly require `isSystemAdmin === true`.

## 4. Real-Time Gateway Authorization & Abuse Controls
- **Socket.IO**: Handshake rejects unauthenticated or session-revoked tokens before socket connection completes. Every `channel:join`, `message:send`, `typing:*`, `backfill:request`, and `message:read` event validates payload shape with Zod and verifies `assertChannelAccess(userId, channelId)`.
- **Yjs WebSocket (`/yjs`)**: HTTP `upgrade` verifies JWT, session revocation, and `assertDocumentAccess` before calling `wss.handleUpgrade`. Unauthenticated or unauthorized clients receive HTTP `401`/`403` and socket destruction.
- **Rate Limiting**: Distributed Redis token-bucket Lua script (`consumeTokenBucket`) enforces tighter IP limits on `/api/auth/*` (`20 req / 60s`), API limits (`120 req / 60s` per user/IP), and per-user Socket.IO message flood protection (`30 msgs / 10s`).

## 5. Input Validation, XSS, SQL Injection, CORS, Headers & Uploads
- **Validation**: All REST bodies/params/queries and Socket.IO frames are validated with shared Zod schemas (`@syncroom/shared`), with strict max payload limits (`1MB` JSON, `100KB` WS frame, `4000` char messages).
- **XSS Prevention**: Message content is stored as UTF-8 text (null bytes stripped) and rendered via React JSX escaping (no `dangerouslySetInnerHTML`); Tiptap/ProseMirror sanitizes DOM nodes through its ProseMirror schema.
- **SQL Injection Prevention**: All database access uses Prisma parameterized queries (`$queryRaw` tagged templates with bound parameters only).
- **HTTP Hardening**: `helmet` security headers, strict origin-checked `cors` with `credentials: true`, and `Path=/api/auth` `SameSite=Lax` cookie scoping for CSRF resilience (Bearer access tokens are not auto-sent by browser cookies).
- **Uploads**: `multer` enforces `MAX_UPLOAD_BYTES` (10 MB), MIME allowlist (`ALLOWED_MIME_TYPES`), safe path resolution (`path.basename` + containment check), `X-Content-Type-Options: nosniff`, and authenticated/authorized download checks (`GET /api/attachments/:id`).

## 6. Audit Logging & CI Security
- Sensitive actions (register, login, refresh reuse detection, password change, session revoke, workspace creation/updates, invite creation/acceptance/rejection/revocation, role changes, member removals) are recorded in `audit_logs`.
- CI runs `npm audit --audit-level=high` (or checks dependencies) alongside typecheck, lint, unit/integration tests, and Docker builds.
