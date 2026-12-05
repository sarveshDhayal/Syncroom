# Syncroom Deployment & Operations Guide

## 1. Local Full-Stack (Docker Compose)

```bash
cp .env.example .env
# Update JWT_ACCESS_SECRET and JWT_REFRESH_SECRET before exposing publicly
docker compose up --build
```

Services started:
- **Nginx Load Balancer**: `http://localhost:8080` (API + Socket.IO + Yjs) and `http://localhost:3000` (Web UI)
- **3 Stateless API Instances**: `api-1`, `api-2`, `api-3`
- **PostgreSQL 16**: `localhost:5432` (persistent `postgres_data` volume)
- **Redis 7**: `localhost:6379` (persistent `redis_data` volume with AOF)
- **Prometheus**: `http://localhost:9090`
- **Grafana**: `http://localhost:3001` (default user `admin` / `syncroom-admin`, provisioned with `Syncroom Cluster Operations` dashboard)

Seed demo workspace & users:
```bash
npm run seed
```

---

## 2. Free-Tier Cloud Deployment (Vercel / Render / Neon / Upstash)

> [!NOTE]
> Free tiers on Render/Railway sleep after ~15 minutes of inactivity. Use a lightweight external cron ping (e.g., cron-job.org every 10 minutes to `GET /healthz`) to keep the API instance warm during demo reviews.

### Step 1: PostgreSQL on Neon (Free Tier)
1. Create a Neon project (`syncroom`) and copy the pooled connection string (`?sslmode=require`).
2. Run migrations from local or CI against Neon:
   ```bash
   DATABASE_URL="postgresql://..." npx prisma migrate deploy --schema=apps/api/prisma/schema.prisma
   DATABASE_URL="postgresql://..." npm run seed
   ```

### Step 2: Redis on Upstash (Free Tier)
1. Create an Upstash Redis database and copy the `rediss://` TLS URL.

### Step 3: API on Render (or Railway)
1. Create a **Web Service** pointing to this repo (`root` = `.`).
2. **Build Command**:
   `npm ci && npm run build --workspace=@syncroom/shared && npx prisma generate --schema=apps/api/prisma/schema.prisma && npm run build --workspace=@syncroom/api`
3. **Start Command**:
   `npx prisma migrate deploy --schema=apps/api/prisma/schema.prisma && node apps/api/dist/server.js`
4. **Health Check Path**: `/readyz`
5. **Environment Variables**:
   - `NODE_ENV=production`
   - `PORT=4000`
   - `INSTANCE_ID=render-api-1`
   - `DATABASE_URL=<Neon URL>`
   - `REDIS_URL=<Upstash rediss:// URL>`
   - `JWT_ACCESS_SECRET=<random 64-char secret>`
   - `JWT_REFRESH_SECRET=<random 64-char secret>`
   - `COOKIE_SECURE=true`
   - `WEB_ORIGIN=https://<your-vercel-domain>.vercel.app`
   - `UPLOAD_DIR=/tmp/syncroom-uploads` (or attach a Render persistent disk / S3 StorageProvider)

### Step 4: Frontend on Vercel (Free Tier)
1. Import repository in Vercel with **Root Directory** = `apps/web` (with monorepo workspace install from root: `cd ../.. && npm ci && npm run build --workspace=@syncroom/shared && npm run build --workspace=@syncroom/web`).
2. **Environment Variables**:
   - `NEXT_PUBLIC_API_URL=https://<your-render-api>.onrender.com`
   - `NEXT_PUBLIC_WS_URL=https://<your-render-api>.onrender.com`

> [!IMPORTANT]
> When frontend (`vercel.app`) and API (`onrender.com`) are on different domains, set `SameSite=None; Secure` on refresh cookies if cross-site refresh is needed, or proxy `/api/*` via Vercel rewrites (`next.config.ts`) so cookies stay same-origin.

---

## 3. Database Migration & Backup Strategy

### Safe Schema Migrations
1. Generate migration locally: `npx prisma migrate dev --schema=apps/api/prisma/schema.prisma --name <change>`
2. Review generated SQL in `apps/api/prisma/migrations/` (additive changes first; avoid locking `messages` with non-concurrent indexes in production—use `CREATE INDEX CONCURRENTLY` when adding new indexes on large tables).
3. Apply in production: `npx prisma migrate deploy --schema=apps/api/prisma/schema.prisma`.

### Backup & Restore
- **Automated logical backup**:
  ```bash
  pg_dump "$DATABASE_URL" --format=custom --no-owner --file="syncroom-$(date +%Y%m%d).dump"
  ```
- **Restore**:
  ```bash
  pg_restore --clean --if-exists --dbname="$DATABASE_URL" syncroom-YYYYMMDD.dump
  ```
- Retain daily backups (7 days), weekly snapshots (4 weeks), and store `uploads/` volume snapshots alongside DB backups.
