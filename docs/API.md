# Syncroom API Reference

Interactive OpenAPI/Swagger documentation is served live at `GET /api/docs` (and raw JSON at `GET /api/docs.json`).

## System Endpoints
- `GET /healthz` — Liveness probe (`200 ok`, `503 shutting_down`)
- `GET /readyz` — Readiness probe checking PostgreSQL and Redis (`200 ready`, `503 degraded`)
- `GET /metrics` — Prometheus text exposition metrics

## Authentication (`/api/auth`)
- `POST /api/auth/register` — Create user, session, httpOnly `syncroom_refresh` cookie, and return `{ user, accessToken }`
- `POST /api/auth/login` — Authenticate with Argon2id, issue access JWT + refresh cookie
- `POST /api/auth/refresh` — Rotate refresh token; detects reuse and revokes session (`401 TOKEN_REUSE_DETECTED`)
- `POST /api/auth/logout` — Revoke current session and clear cookie
- `GET /api/auth/me` — Get current user profile
- `PATCH /api/auth/me` — Update display name or avatar URL
- `POST /api/auth/change-password` — Update password and revoke all other active sessions
- `GET /api/auth/sessions` — List active and recent sessions
- `DELETE /api/auth/sessions/:sessionId` — Revoke specific session

## Workspaces, RBAC & Invitations (`/api/workspaces`)
- `GET /api/workspaces` — List workspaces for authenticated user
- `POST /api/workspaces` — Create workspace with default `#general` and `#engineering` channels
- `GET /api/workspaces/:workspaceId` — Get workspace metadata and counts (`MEMBER+`)
- `PATCH /api/workspaces/:workspaceId` — Update workspace name (`ADMIN+`)
- `GET /api/workspaces/:workspaceId/members` — List members and roles (`MEMBER+`)
- `PATCH /api/workspaces/:workspaceId/members/:userId` — Update member role (`ADMIN+` / `OWNER`)
- `DELETE /api/workspaces/:workspaceId/members/:userId` — Remove member or leave (`ADMIN+` or self)
- `GET /api/workspaces/:workspaceId/invites` — List invites (`ADMIN+`)
- `POST /api/workspaces/:workspaceId/invites` — Create expiring invite link (`ADMIN+`)
- `DELETE /api/workspaces/:workspaceId/invites/:inviteId` — Revoke invite (`ADMIN+`)
- `GET /api/workspaces/invites/:token` — Preview invite metadata
- `POST /api/workspaces/invites/:token/accept` — Accept invite transactionally
- `POST /api/workspaces/invites/:token/reject` — Reject invite
- `GET /api/workspaces/:workspaceId/presence` — Live Redis presence statuses (`MEMBER+`)
- `GET /api/workspaces/:workspaceId/audit-logs` — Security audit log (`ADMIN+`)

## Channels, DMs, Messages, Search & Attachments (`/api`)
- `GET /api/workspaces/:workspaceId/channels` — List accessible channels & DMs with unread counts
- `POST /api/workspaces/:workspaceId/channels` — Create `PUBLIC` or `PRIVATE` channel
- `POST /api/workspaces/:workspaceId/dms` — Get or create 1:1 DM
- `POST /api/channels/:channelId/join` — Join a `PUBLIC` channel
- `POST /api/channels/:channelId/members` — Add workspace member to `PRIVATE` channel
- `GET /api/channels/:channelId/messages?cursor=<seq>&limit=<n>` — Keyset cursor pagination
- `POST /api/channels/:channelId/messages` — Send message (idempotent `clientMessageId`, monotonic `seq`)
- `POST /api/messages/backfill` — Recover missed messages (`seq > lastSeenSeq`)
- `POST /api/channels/:channelId/read` — Mark channel read up to `seq`
- `PATCH /api/messages/:messageId` — Edit own message
- `DELETE /api/messages/:messageId` — Soft-delete message (author or `ADMIN+`)
- `POST /api/messages/:messageId/reactions` — Toggle emoji reaction
- `GET /api/messages/search?workspaceId=<id>&q=<term>` — PostgreSQL `tsvector` + GIN full-text search
- `POST /api/channels/:channelId/attachments` — Multipart file upload (10 MB max, MIME allowlisted)
- `GET /api/attachments/:attachmentId` — Authorized file download

## Collaborative Notes (`/api`) & Yjs WebSocket (`/yjs`)
- `GET /api/workspaces/:workspaceId/documents` — List accessible documents
- `POST /api/workspaces/:workspaceId/documents` — Create note
- `GET /api/documents/:documentId` — Get document details and version snapshots
- `PATCH /api/documents/:documentId` — Rename document
- `DELETE /api/documents/:documentId` — Delete document
- `POST /api/documents/:documentId/versions` — Create named CRDT version snapshot
- `POST /api/documents/:documentId/versions/:versionId/restore` — Restore snapshot as forward CRDT delta
- `WS /yjs/:documentId?token=<JWT>` — Yjs binary sync & awareness WebSocket

## Kanban Tasks (`/api`)
- `GET /api/workspaces/:workspaceId/tasks` — List workspace tasks
- `POST /api/workspaces/:workspaceId/tasks` — Create task (optional message/doc link)
- `PATCH /api/tasks/:taskId` — Update task status, position, assignee, priority, or deadline
- `DELETE /api/tasks/:taskId` — Delete task
- `GET /api/tasks/:taskId` — Get task details, comments, and activity history
- `POST /api/tasks/:taskId/comments` — Add task comment

## Operations Dashboard (`/api/ops`)
- `GET /api/ops/snapshot` — Admin-only live cluster telemetry snapshot

## Socket.IO Events
- Client -> Server: `workspace:join`, `channel:join`, `channel:leave`, `message:send`, `message:ack_delivered`, `message:read`, `backfill:request`, `typing:start`, `typing:stop`, `presence:heartbeat`
- Server -> Client: `message:new`, `message:updated`, `message:state`, `channel:read_receipt`, `channel:created`, `typing:update`, `presence:update`, `task:updated`
