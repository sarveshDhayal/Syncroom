import client from 'prom-client';
import { env } from '../config/env';
import { isRedisReady, redis } from '../lib/redis';

export const metricsRegistry = new client.Registry();
metricsRegistry.setDefaultLabels({ instanceId: env.INSTANCE_ID });
client.collectDefaultMetrics({ register: metricsRegistry });

export const httpRequestsTotal = new client.Counter({
  name: 'syncroom_http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [metricsRegistry],
});

export const httpErrorsTotal = new client.Counter({
  name: 'syncroom_http_errors_total',
  help: 'Total HTTP 5xx errors',
  registers: [metricsRegistry],
});

export const wsConnectionsGauge = new client.Gauge({
  name: 'syncroom_ws_connections',
  help: 'Active Socket.IO connections on this instance',
  registers: [metricsRegistry],
});

export const messagesPersistedTotal = new client.Counter({
  name: 'syncroom_messages_persisted_total',
  help: 'Total messages persisted to PostgreSQL',
  registers: [metricsRegistry],
});

export const messageDeliveryLatencyHistogram = new client.Histogram({
  name: 'syncroom_message_delivery_latency_ms',
  help: 'Message persistence and broadcast latency in ms',
  buckets: [2, 5, 10, 20, 40, 75, 150, 300, 600, 1500],
  registers: [metricsRegistry],
});

// Sliding window samples for live ops dashboard p50/p95/p99 calculation
interface TimedSample {
  ts: number;
  value: number;
}

const latencySamples: TimedSample[] = [];
const messageTimestamps: number[] = [];
const errorTimestamps: number[] = [];
const requestTimestamps: number[] = [];

const WINDOW_MS = 60_000;

function pruneOld(arr: number[], now: number): void {
  while (arr.length > 0 && now - arr[0]! > WINDOW_MS) {
    arr.shift();
  }
}

export function recordHttpMetric(statusCode: number): void {
  const now = Date.now();
  requestTimestamps.push(now);
  pruneOld(requestTimestamps, now);
  if (statusCode >= 500) {
    errorTimestamps.push(now);
    pruneOld(errorTimestamps, now);
    httpErrorsTotal.inc();
  }
}

export function recordMessageMetric(latencyMs: number): void {
  const now = Date.now();
  messagesPersistedTotal.inc();
  messageDeliveryLatencyHistogram.observe(latencyMs);

  latencySamples.push({ ts: now, value: latencyMs });
  while (latencySamples.length > 0 && (now - latencySamples[0]!.ts > WINDOW_MS || latencySamples.length > 2000)) {
    latencySamples.shift();
  }

  messageTimestamps.push(now);
  pruneOld(messageTimestamps, now);
}

export function getLocalLatencyStats(): {
  p50: number;
  p95: number;
  p99: number;
  sampleCount: number;
  messagesPerSecond: number;
  errorRate: number;
} {
  const now = Date.now();
  pruneOld(messageTimestamps, now);
  pruneOld(errorTimestamps, now);
  pruneOld(requestTimestamps, now);

  while (latencySamples.length > 0 && now - latencySamples[0]!.ts > WINDOW_MS) {
    latencySamples.shift();
  }

  const msgsLast10s = messageTimestamps.filter((t) => now - t <= 10_000).length;
  const messagesPerSecond = Number((msgsLast10s / 10).toFixed(2));
  const errorRate =
    requestTimestamps.length > 0
      ? Number((errorTimestamps.length / requestTimestamps.length).toFixed(4))
      : 0;

  if (latencySamples.length === 0) {
    return { p50: 0, p95: 0, p99: 0, sampleCount: 0, messagesPerSecond, errorRate };
  }

  const sorted = latencySamples.map((s) => s.value).sort((a, b) => a - b);
  const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;

  return {
    p50: Number(pick(0.5).toFixed(2)),
    p95: Number(pick(0.95).toFixed(2)),
    p99: Number(pick(0.99).toFixed(2)),
    sampleCount: sorted.length,
    messagesPerSecond,
    errorRate,
  };
}

let heartbeatTimer: NodeJS.Timeout | null = null;

export function startInstanceMetricsPublisher(getSocketCount: () => number): void {
  if (heartbeatTimer) return;
  const publish = async () => {
    const count = getSocketCount();
    wsConnectionsGauge.set(count);
    if (!isRedisReady()) return;
    const stats = getLocalLatencyStats();
    const payload = JSON.stringify({
      instanceId: env.INSTANCE_ID,
      connections: count,
      messagesPerSecond: stats.messagesPerSecond,
      p50: stats.p50,
      p95: stats.p95,
      p99: stats.p99,
      sampleCount: stats.sampleCount,
      errorRate: stats.errorRate,
      updatedAt: Date.now(),
    });
    await redis
      .set(`syncroom:ops:instance:${env.INSTANCE_ID}`, payload, 'EX', 10)
      .catch(() => {});
  };

  void publish();
  heartbeatTimer = setInterval(() => void publish(), 2000);
  heartbeatTimer.unref();
}

export function stopInstanceMetricsPublisher(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}
