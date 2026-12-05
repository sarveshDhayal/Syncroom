# Syncroom Architecture

Syncroom is a horizontally scalable real-time collaboration platform for engineering teams. Stateless Node.js API pods share state exclusively through PostgreSQL 16 (source of truth) and Redis 7 (pub/sub fanout, TTL presence, typing indicators, distributed token-bucket rate limiting, and BullMQ background jobs).

## High-Level System Topology

```mermaid
flowchart LR
  Client["Next.js Web Client (React 19 + Socket.IO + Yjs)"]
  Nginx["Nginx Reverse Proxy (:8080, least_conn, WS Upgrade)"]
  API1["Syncroom API-1 (:4001)"]
  API2["Syncroom API-2 (:4002)"]
  API3["Syncroom API-3 (:4003)"]
  PG["PostgreSQL 16 (Primary Truth, Sequences, FTS GIN)"]
  Redis["Redis 7 (Socket.IO Adapter, Yjs Pub/Sub, Presence TTL, Rate Limit)"]
  Prom["Prometheus (:9090)"]
  Graf["Grafana (:3001)"]

  Client -->|HTTP / WS / Yjs| Nginx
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

## Message Ordering, Idempotency & Persistence-Before-Ack

```mermaid
sequenceDiagram
  participant A as Client A (on API-1)
  participant API1 as API Instance 1
  participant PG as PostgreSQL
  participant Redis as Redis Pub/Sub
  participant API2 as API Instance 2
  participant B as Client B (on API-2)

  A->>API1: message:send { channelId, clientMessageId (UUID), content }
  API1->>PG: BEGIN TX
  API1->>PG: Check (channelId, clientMessageId) idempotency
  API1->>PG: UPDATE channels SET last_seq = last_seq + 1 RETURNING last_seq
  API1->>PG: INSERT messages (seq, delivery_state='PERSISTED')
  API1->>PG: COMMIT TX
  API1->>Redis: Publish message:new to room channel:<id>
  API1-->>A: ACK { ok: true, deliveryState: 'ACCEPTED', message }
  Redis-->>API2: Broadcast message:new
  API2-->>B: Emit message:new (seq, id, content)
  B-->>API2: message:ack_delivered
  B-->>API2: message:read { seq }
```

## Database Entity-Relationship Diagram

```mermaid
erDiagram
  users ||--o{ sessions : has
  sessions ||--o{ refresh_tokens : rotates
  users ||--o{ workspace_members : joins
  workspaces ||--o{ workspace_members : contains
  workspaces ||--o{ workspace_invites : issues
  workspaces ||--o{ channels : owns
  channels ||--o{ channel_members : has
  channels ||--o{ messages : stores
  messages ||--o{ messages : replies_to
  messages ||--o{ message_reactions : has
  messages ||--o{ attachments : attaches
  workspaces ||--o{ documents : owns
  documents ||--o{ document_updates : appends
  documents ||--o{ document_versions : snapshots
  workspaces ||--o{ tasks : tracks
  tasks ||--o{ task_comments : has
  tasks ||--o{ task_activities : audits
  workspaces ||--o{ audit_logs : logs
```

## Collaborative Notes (Yjs CRDT) Data Flow

1. Clients open a binary WebSocket to `/yjs/<documentId>?token=<JWT>`.
2. Before `101 Switching Protocols`, the API verifies the JWT, checks Redis session revocation, and verifies workspace + channel access.
3. On edit, the client sends a `y-protocols/sync` binary delta. The receiving API instance:
   - Applies the update to its room `Y.Doc`.
   - Persists the incremental `DocumentUpdate` row to PostgreSQL.
   - Schedules a 2-second debounced compaction (`Y.mergeUpdates`) into `documents.content` and trims compacted `document_updates`.
   - Publishes the base64 update to Redis `syncroom:yjs:sync:<docId>` so editors connected to other API instances merge it immediately.
4. Awareness frames (remote cursors + user colors) travel on `syncroom:yjs:awareness:<docId>`.
