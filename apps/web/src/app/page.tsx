'use client';

import Link from 'next/link';
import { motion } from 'framer-motion';
import {
  Activity,
  ArrowRight,
  FileText,
  Kanban,
  Layers,
  MessageSquare,
  ShieldCheck,
} from 'lucide-react';
import { SyncroomLogo } from '@/components/SyncroomLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Button } from '@/components/ui/Primitives';

const FEATURES = [
  {
    icon: MessageSquare,
    title: 'Ordered Real-Time Chat',
    description:
      'Idempotent UUID submissions, atomic per-channel sequence numbers, persistence-before-ack, and automatic reconnect backfill.',
  },
  {
    icon: Layers,
    title: 'Horizontal Redis Scaling',
    description:
      'Stateless API nodes behind Nginx least-conn with Socket.IO Redis adapter, TTL presence, and distributed token-bucket rate limits.',
  },
  {
    icon: FileText,
    title: 'CRDT Collaborative Notes',
    description:
      'Multi-editor Tiptap + Yjs documents synced across instances via Redis pub/sub with remote cursors and named version snapshots.',
  },
  {
    icon: ShieldCheck,
    title: 'Defense-in-Depth Auth',
    description:
      'Argon2id hashing, 15m JWT access tokens, httpOnly refresh token rotation with reuse detection, and server-side RBAC.',
  },
  {
    icon: Activity,
    title: 'Live Operations Telemetry',
    description:
      'Admin-only ops dashboard streaming connected clients, p50/p95/p99 delivery latency, Prometheus /metrics, and Grafana.',
  },
  {
    icon: Kanban,
    title: 'Integrated Engineering Kanban',
    description:
      'Drag-and-drop workflow columns with assignees, priorities, deadlines, activity audit, and links to messages or docs.',
  },
];

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)]">
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-app)]/85 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link href="/" className="focus:outline-none">
            <SyncroomLogo size={28} />
          </Link>
          <nav className="flex items-center gap-3">
            <ThemeToggle />
            <Link href="/login">
              <Button variant="ghost" size="sm">
                Sign in
              </Button>
            </Link>
            <Link href="/register">
              <Button size="sm">Get started</Button>
            </Link>
          </nav>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-6 py-16 space-y-24">
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
          className="text-center max-w-3xl mx-auto space-y-6"
        >
          <span className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-1 text-xs font-medium text-[var(--text-secondary)]">
            <span className="w-2 h-2 rounded-full bg-[var(--success)]" />
            At-least-once delivery • Multi-instance Redis • Yjs CRDT
          </span>
          <h1 className="text-4xl sm:text-5xl font-bold tracking-tight leading-[1.12]">
            Real-time collaboration platform for engineering teams
          </h1>
          <p className="text-base sm:text-lg text-[var(--text-secondary)] leading-relaxed">
            Syncroom unifies ordered channel chat, direct messages, conflict-free collaborative
            specs, Kanban execution, and live cluster telemetry in a horizontally scalable
            architecture.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Link href="/login?demo=1">
              <Button size="lg">
                Launch Live Demo <ArrowRight className="w-4 h-4" />
              </Button>
            </Link>
            <Link href="/register">
              <Button variant="secondary" size="lg">
                Create Workspace
              </Button>
            </Link>
          </div>
        </motion.section>

        <section aria-label="Core platform capabilities" className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {FEATURES.map((f) => (
            <div
              key={f.title}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-3 hover:border-[var(--border-strong)] transition-colors"
            >
              <div className="w-10 h-10 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-hover)] flex items-center justify-center">
                <f.icon className="w-5 h-5" />
              </div>
              <h2 className="text-base font-semibold">{f.title}</h2>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                {f.description}
              </p>
            </div>
          ))}
        </section>

        <section
          aria-label="Distributed system architecture"
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 space-y-6"
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-semibold">Built to Scale Horizontally</h2>
              <p className="text-sm text-[var(--text-secondary)] mt-1">
                Stateless Node.js API pods behind Nginx least-conn share state exclusively via
                PostgreSQL 16 and Redis 7.
              </p>
            </div>
            <Link href="/login?demo=1">
              <Button variant="secondary" size="sm">
                Explore Ops Dashboard
              </Button>
            </Link>
          </div>

          <div className="grid md:grid-cols-4 gap-4 text-xs">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 space-y-1.5">
              <div className="font-semibold text-[var(--accent-hover)]">1. Edge & Proxy</div>
              <p className="text-[var(--text-secondary)]">
                Nginx WebSocket upgrade + least_conn load balancing across 3 stateless API instances.
              </p>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 space-y-1.5">
              <div className="font-semibold text-[var(--accent-hover)]">2. Sequence & Persist</div>
              <p className="text-[var(--text-secondary)]">
                Atomic PostgreSQL transaction assigns per-channel monotonic seq &amp; deduplicates UUIDs before ack.
              </p>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 space-y-1.5">
              <div className="font-semibold text-[var(--accent-hover)]">3. Cross-Node Fanout</div>
              <p className="text-[var(--text-secondary)]">
                Redis Pub/Sub broadcasts chat events, presence TTLs, typing, and Yjs CRDT frames to all pods.
              </p>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 space-y-1.5">
              <div className="font-semibold text-[var(--accent-hover)]">4. Observability</div>
              <p className="text-[var(--text-secondary)]">
                Pino request-ID logs, Prometheus /metrics, Grafana dashboards, and live React ops telemetry.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--border-subtle)] py-8 text-center text-xs text-[var(--text-muted)]">
        Syncroom — Real-time collaboration platform for engineering teams
      </footer>
    </div>
  );
}
