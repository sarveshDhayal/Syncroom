# Syncroom Load Test & Performance Benchmarks

All benchmarks below were executed locally against live PostgreSQL, Redis, Nginx (`least_conn`), and Node.js 20 API processes using `k6 v2.4.0`. No numbers are extrapolated or fabricated.

## 1. Test Environment & Hardware

| Component | Specification |
| --- | --- |
| Host Machine | Apple Silicon macOS (8 CPU cores, 8 GB RAM) |
| Node.js | v20.20.2 |
| PostgreSQL | PostgreSQL 18 (local, `max_connections = 100`, `connection_limit = 20` per API instance) |
| Redis | Redis 8.12.1 (local) |
| Load Balancer | Nginx (`least_conn`, WebSocket upgrade, `worker_connections 4096`) |
| Load Generator | k6 v2.4.0 (`loadtest/ws-connections.js`, `rest-load.js`, `reconnection-storm.js`, `mixed-workload.js`) |
| Dataset | 1,000 distinct pre-seeded users across 20 channels (`50` users/channel), JWT authenticated, production Redis rate limits enabled |

## 2. Bottlenecks Found & Fixed During Benchmarking

1. **Async listener race on Socket.IO `connection` (`ws-connections.js` baseline)**:
   - *Symptom*: In the initial 1,000-VU run (`ws_messages_delivered = 106/s`), `channel:join` packets sent immediately after Socket.IO `40` connect arrived while `io.on('connection', async ...)` was awaiting PostgreSQL (`getUserWorkspaceIds`), causing early joins to be dropped.
   - *Fix*: Registered all `socket.on(...)` handlers synchronously at the start of `connection` before running room setup asynchronously, cached active session checks in Redis (60s TTL), and suppressed redundant `presence:update` broadcasts when status did not change.
   - *Impact*: On 1 instance, delivered throughput jumped from **106.36 msg/s -> 6,392.02 msg/s**, `p50` dropped from **10 ms -> 7 ms**, and `p95` dropped from **1,500 ms -> 660 ms**.
2. **Per-user vs Shared-IP rate limiting on REST (`rest-load.js`, `mixed-workload.js`)**:
   - *Symptom*: `apiLimiter` ran on `/api` before `requireAuth`, so `req.auth` was `undefined` and all 100 VUs on `127.0.0.1` collided on one IP bucket (`92.15%` check failures).
   - *Fix*: Extracted the JWT `sub` inside `createRateLimiter` for `userOrIp` buckets when `Authorization: Bearer` is present.
   - *Impact*: `rest-load` check pass rate rose from **7.84% -> 100.00%** (`3,012/3,012`), and `mixed-workload` rose from **61.18% -> 100.00%** (`1,162/1,162`).
3. **Channel authorization SQL overhead on 3-instance cluster (`ws-connections.js`)**:
   - *Symptom*: `assertChannelAccess` executed 3 sequential Prisma queries (including an unconditional `channelMember.upsert` write) on every `message:send`.
   - *Fix*: Collapsed `assertChannelAccess` into a single nested Prisma read query and skipped writes when membership already existed.
   - *Impact*: On the 3-instance cluster at 1,000 VUs, end-to-end `p50` latency dropped from **1,410 ms -> 480 ms** (**2.94x improvement**), `p95` dropped from **2,950 ms -> 1,890 ms**, and `p99` dropped from **4,490 ms -> 3,530 ms**.

## 3. Summary Comparison Table (1 Instance vs 3 Instances)

| Scenario | Topology | Max Concurrent VUs | Throughput | Latency p50 | Latency p95 | Latency p99 | Error Rate | Memory (RSS) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WebSocket Messaging (1,000 VUs, 85s) | **1 API Instance** | 1,000 (0 dropped) | 6,358.44 delivered/s (`165.03` sent/s) | **12 ms** | **1,230 ms** | **2,310 ms** | **0.00%** (`0/14,029`) | ~90 MB (`91,952 KB`) |
| WebSocket Messaging (1,000 VUs, 85s) | **3 API Instances + Nginx** | 1,000 (0 dropped) | 6,310.89 delivered/s (`165.48` sent/s) | **480 ms** | **1,890 ms** | **3,530 ms** | **0.00%** (`0/14,067`) | ~64–72 MB/pod |
| WebSocket Handshake (`ws_connecting`) | **1 Instance vs 3 Instances** | 1,000 | 17.47 sessions/s | 0.77 ms vs 1.06 ms | 25.89 ms vs **13.08 ms** | 118.75 ms vs **36.64 ms** | **0.00%** | — |
| REST API Load (`rest-load.js`, 100 VUs) | **3 API Instances + Nginx** | 100 | 74.46 req/s (`3,012` checks) | 107.68 ms | 2,030 ms | 2,530 ms | **0.00%** (`0/3,012`) | — |
| Reconnection Storm (`reconnection-storm.js`) | **3 API Instances + Nginx** | 150 | 221.63 reconnects/s (`6,722` total) | **6 ms** (backfill) | **8 ms** (backfill) | **13 ms** (backfill) | **0.00%** (`0/6,722`) | — |
| Mixed Search + WS (`mixed-workload.js`) | **3 API Instances + Nginx** | 80 | 15.17 searches/s + WS | 78.36 ms (HTTP) | 95.08 ms (HTTP) | 110.53 ms (HTTP) | **0.00%** (`0/581`) | — |

### Delivery Latency Comparison (ms)

```mermaid
xychart-beta
    title "1,000 Concurrent WebSocket Users — Latency (ms)"
    x-axis ["p50 Delivery", "p95 Delivery", "p99 Delivery", "p99 Connect"]
    y-axis "Milliseconds" 0 --> 3700
    bar [12, 1230, 2310, 118.75]
    bar [480, 1890, 3530, 36.64]
```
*(Bar 1 = 1 Instance; Bar 2 = 3 Instances behind Nginx)*

### Observations & Limitations
- **Why 1 instance has lower local `p50` than 3 instances on a single laptop**: All 3 API pods, Nginx, Redis, PostgreSQL, and 1,000 `k6` virtual users run on the same 8-core CPU. A single Node process delivers local room broadcasts in-memory without Redis Pub/Sub hops or inter-process context switching, whereas 3 pods share the same 8 cores and contend on one PostgreSQL instance (`3 × 20` pooled connections).
- **Why 3 instances still win for availability & edge handshake**: Tail `ws_connecting` latency is **3.24x lower at p99 (`36.64 ms` vs `118.75 ms`)** across 3 pods, memory stays ~64–72 MB per pod, and killing one pod leaves 2 healthy pods serving traffic while clients automatically backfill.
- **Hardware ceiling**: Running >1,000 VUs on the same 8 GB RAM host alongside the DB, Redis, Nginx, and 3 Node processes causes k6 and server CPU contention rather than an architectural ceiling; horizontally scaling API nodes on separate hosts with PgBouncer is the next bottleneck relief.

---

## 4. Raw k6 Output Logs

### A. 3-Instance Nginx Cluster — 1,000 Concurrent WebSocket VUs (`loadtest/ws-connections.js`)

```text
    checks_total.......: 600     7.058144/s
    checks_succeeded...: 100.00% 600 out of 600
    checks_failed......: 0.00%   0 out of 600

    ✓ WS status 101

    EXECUTION
    iteration_duration...........: avg=46s      min=46s     med=46s    max=46.15s   p(90)=46.01s p(95)=46.01s  p(99)=46.04s
    iterations...................: 580     6.822873/s
    vus..........................: 90      min=1          max=1000
    vus_max......................: 1000    min=1000       max=1000

    NETWORK
    data_received................: 529 MB  6.2 MB/s
    data_sent....................: 3.6 MB  43 kB/s

    WEBSOCKET
    ws_ack_latency_ms............: avg=555.55ms min=2ms     med=340ms  max=6.83s    p(90)=1.3s   p(95)=1.88s   p(99)=3.52s
    ws_connecting................: avg=3.25ms   min=448.2µs med=1.06ms max=114.11ms p(90)=6.78ms p(95)=13.08ms p(99)=36.64ms
    ws_e2e_delivery_latency_ms...: avg=620.55ms min=2ms     med=480ms  max=6.83s    p(90)=1.34s  p(95)=1.89s   p(99)=3.53s
    ws_errors....................: 0.00%   0 out of 14067
    ws_join_success..............: 1485    17.468907/s
    ws_messages_delivered........: 536477  6310.886788/s
    ws_messages_sent.............: 14067   165.478193/s
    ws_msgs_received.............: 2092247 24612.302016/s
    ws_msgs_sent.................: 19472   229.060309/s
    ws_session_duration..........: avg=45s      min=45s     med=45s    max=45.12s   p(90)=45s    p(95)=45.01s  p(99)=45.03s
    ws_sessions..................: 1485    17.468907/s

  PID  %CPU    RSS COMM
 9662   0.9  65152 node
 9663   1.0  72128 node
 9664   1.0  73504 node
```

### B. 1 API Instance — 1,000 Concurrent WebSocket VUs (`loadtest/ws-connections.js`)

```text
    checks_total.......: 600     7.058205/s
    checks_succeeded...: 100.00% 600 out of 600
    checks_failed......: 0.00%   0 out of 600

    ✓ WS status 101

    EXECUTION
    iteration_duration...........: avg=46s      min=46s   med=46s      max=46.08s   p(90)=46s     p(95)=46.01s  p(99)=46.03s
    iterations...................: 580     6.822931/s
    vus..........................: 71      min=4          max=1000
    vus_max......................: 1000    min=1000       max=1000

    NETWORK
    data_received................: 547 MB  6.4 MB/s
    data_sent....................: 3.6 MB  43 kB/s

    WEBSOCKET
    ws_ack_latency_ms............: avg=222.84ms min=2ms   med=11ms     max=4.12s    p(90)=690.1ms p(95)=1.31s   p(99)=2.56s
    ws_connecting................: avg=6.42ms   min=292µs med=768.91µs max=382.75ms p(90)=13.29ms p(95)=25.89ms p(99)=118.75ms
    ws_e2e_delivery_latency_ms...: avg=215.52ms min=1ms   med=12ms     max=4.12s    p(90)=663ms   p(95)=1.23s   p(99)=2.31s
    ws_errors....................: 0.00%   0 out of 14029
    ws_join_success..............: 1485    17.469056/s
    ws_messages_delivered........: 540515  6358.442402/s
    ws_messages_sent.............: 14029   165.032586/s
    ws_msgs_received.............: 2214747 26053.562315/s
    ws_msgs_sent.................: 19468   229.015211/s
    ws_session_duration..........: avg=45s      min=45s   med=45s      max=45.04s   p(90)=45s     p(95)=45.01s  p(99)=45.02s
    ws_sessions..................: 1485    17.469056/s

  PID  %CPU    RSS COMM
 9960   3.6  91952 node
```

### C. 3-Instance Reconnection Storm (`loadtest/reconnection-storm.js`)

```text
    checks_total.......: 6722    221.625901/s
    checks_succeeded...: 100.00% 6722 out of 6722
    checks_failed......: 0.00%   0 out of 6722

    ✓ reconnect 101

    WEBSOCKET
    ws_backfill_duration_ms...: avg=6.12ms   min=4ms      med=6ms      max=30ms     p(90)=7ms      p(95)=8ms      p(99)=13ms
    ws_connecting.............: avg=551.57µs min=191.37µs med=490.64µs max=3.01ms   p(90)=811.78µs p(95)=991.17µs p(99)=1.51ms
    ws_reconnect_success......: 6722   221.625901/s
```

### D. 3-Instance REST API Load (`loadtest/rest-load.js`)

```text
    checks_total.......: 3012    74.458018/s
    checks_succeeded...: 100.00% 3012 out of 3012
    checks_failed......: 0.00%   0 out of 3012

    CUSTOM
    rest_errors....................: 0.00%  0 out of 1004

    HTTP
    http_req_duration..............: avg=444.15ms min=1.72ms med=107.68ms max=3.34s p(90)=1.68s p(95)=2.03s p(99)=2.53s
    http_req_failed................: 0.00%  0 out of 3012
    http_reqs......................: 3012   74.458018/s
```

### E. 3-Instance Mixed Search + WS (`loadtest/mixed-workload.js`)

```text
    checks_total.......: 1162    30.341076/s
    checks_succeeded...: 100.00% 1162 out of 1162
    checks_failed......: 0.00%   0 out of 1162

    HTTP
    http_req_duration..............: avg=76.94ms min=34.78ms  med=78.36ms max=123.68ms p(90)=87.08ms p(95)=95.08ms p(99)=110.53ms
    http_req_failed................: 0.00%  0 out of 581
    http_reqs......................: 581    15.170538/s

    WEBSOCKET
    ws_connecting..................: avg=1.35ms  min=485.95µs med=1.21ms  max=4.94ms   p(90)=2.1ms   p(95)=2.76ms  p(99)=4.02ms
    ws_sessions....................: 581    15.170538/s
```
