'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Database, Server, ShieldAlert } from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { OpsSnapshot } from '@syncroom/shared';
import { SyncroomLogo } from '@/components/SyncroomLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Badge, Button, Skeleton } from '@/components/ui/Primitives';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

interface HistoryPoint {
  time: string;
  msgsPerSec: number;
  p50: number;
  p95: number;
  p99: number;
  clients: number;
}

export default function OpsDashboardPage() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const hydrated = useAuthStore((s) => s.hydrated);
  const [history, setHistory] = useState<HistoryPoint[]>([]);

  useEffect(() => {
    if (hydrated && !user) {
      router.replace('/login');
    }
  }, [hydrated, user, router]);

  const { data, isLoading, error } = useQuery({
    queryKey: ['ops-snapshot'],
    queryFn: () => apiFetch<OpsSnapshot>('/api/ops/snapshot'),
    enabled: Boolean(user?.isSystemAdmin),
    refetchInterval: 2000,
  });

  useEffect(() => {
    if (!data) return;
    setHistory((prev) => {
      const point: HistoryPoint = {
        time: new Date(data.timestamp).toLocaleTimeString([], {
          hour12: false,
          minute: '2-digit',
          second: '2-digit',
        }),
        msgsPerSec: data.messagesPerSecond,
        p50: data.deliveryLatencyMs.p50,
        p95: data.deliveryLatencyMs.p95,
        p99: data.deliveryLatencyMs.p99,
        clients: data.connectedClientsTotal,
      };
      return [...prev.slice(-29), point];
    });
  }, [data]);

  if (!hydrated || !user) return null;

  if (!user.isSystemAdmin) {
    return (
      <div className="min-h-screen bg-[var(--bg-app)] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4 text-center">
          <ShieldAlert className="w-8 h-8 text-red-400 mx-auto" />
          <h1 className="text-base font-semibold">Admin Access Required</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Operations telemetry is restricted to system administrators.
          </p>
          <Link href="/app">
            <Button variant="secondary" size="sm">
              Return to Workspace
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  const instanceRows = Object.entries(data?.connectedClientsByInstance ?? {}).map(
    ([instanceId, count]) => ({ instanceId, count }),
  );

  return (
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)]">
      <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 h-14 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <Link href="/app">
            <Button variant="secondary" size="sm">
              <ArrowLeft className="w-3.5 h-3.5" />
              Workspace
            </Button>
          </Link>
          <SyncroomLogo size={24} />
          <Badge variant="accent">Live Ops • 2s Polling</Badge>
        </div>
        <ThemeToggle />
      </header>

      <main className="max-w-7xl mx-auto p-6 space-y-6">
        <div>
          <h1 className="text-xl font-semibold">Syncroom Operations Telemetry</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-1">
            Live cluster health, delivery latency percentiles, and aggregated channel traffic across
            stateless API instances.
          </p>
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
            {error instanceof ApiError ? error.message : 'Failed to load telemetry'}
          </div>
        )}

        {isLoading && !data ? (
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
        ) : data ? (
          <>
            <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-4">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                <div className="text-xs text-[var(--text-muted)]">Connected Clients</div>
                <div className="text-2xl font-bold mt-1">{data.connectedClientsTotal}</div>
                <div className="text-[11px] text-[var(--text-secondary)] mt-1">
                  Across {Object.keys(data.connectedClientsByInstance).length} instance(s)
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                <div className="text-xs text-[var(--text-muted)]">Messages / sec</div>
                <div className="text-2xl font-bold mt-1">{data.messagesPerSecond}</div>
                <div className="text-[11px] text-[var(--text-secondary)] mt-1">
                  Active workspaces: {data.activeWorkspaces}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                <div className="text-xs text-[var(--text-muted)]">Delivery p50 / p95 / p99</div>
                <div className="text-lg font-bold mt-1">
                  {data.deliveryLatencyMs.p50} / {data.deliveryLatencyMs.p95} /{' '}
                  {data.deliveryLatencyMs.p99} ms
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] mt-1">
                  {data.deliveryLatencyMs.sampleCount} samples
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                <div className="text-xs text-[var(--text-muted)]">Error Rate / Rate Limits</div>
                <div className="text-2xl font-bold mt-1">
                  {(data.errorRate * 100).toFixed(2)}%
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] mt-1">
                  Rate-limit hits: {data.rateLimitHits}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2">
                <div className="text-xs text-[var(--text-muted)]">Dependencies</div>
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5" /> PostgreSQL
                  </span>
                  <Badge variant={data.health.postgres === 'up' ? 'success' : 'danger'}>
                    {data.health.postgres}
                  </Badge>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5">
                    <Server className="w-3.5 h-3.5" /> Redis
                  </span>
                  <Badge variant={data.health.redis === 'up' ? 'success' : 'danger'}>
                    {data.health.redis}
                  </Badge>
                </div>
              </div>
            </div>

            <div className="grid lg:grid-cols-2 gap-6">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
                <h2 className="text-sm font-semibold">Delivery Latency Percentiles (ms)</h2>
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={history}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" />
                      <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <Tooltip />
                      <Area
                        type="monotone"
                        dataKey="p99"
                        stroke="#f59e0b"
                        fill="#f59e0b"
                        fillOpacity={0.12}
                        name="p99 (ms)"
                      />
                      <Area
                        type="monotone"
                        dataKey="p95"
                        stroke="#6366f1"
                        fill="#6366f1"
                        fillOpacity={0.2}
                        name="p95 (ms)"
                      />
                      <Area
                        type="monotone"
                        dataKey="p50"
                        stroke="#10b981"
                        fill="#10b981"
                        fillOpacity={0.2}
                        name="p50 (ms)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
                <h2 className="text-sm font-semibold">Connected Clients per API Instance</h2>
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={instanceRows}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" />
                      <XAxis dataKey="instanceId" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <Tooltip />
                      <Bar dataKey="count" fill="#6366f1" radius={[6, 6, 0, 0]} name="Clients" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] font-semibold text-sm">
                Top Channels by Aggregated Traffic
              </div>
              <div className="divide-y divide-[var(--border-subtle)] text-xs">
                {data.topChannels.map((ch) => (
                  <div key={ch.channelId} className="px-5 py-2.5 flex items-center justify-between">
                    <div>
                      <span className="font-semibold">#{ch.channelName}</span>
                      <span className="text-[var(--text-muted)]"> in {ch.workspaceName}</span>
                    </div>
                    <Badge>{ch.messageCount} messages</Badge>
                  </div>
                ))}
              </div>
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}
