'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Plus } from 'lucide-react';
import { SyncroomLogo } from '@/components/SyncroomLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Button, Input, Skeleton } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

export default function AppHomePage() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const hydrated = useAuthStore((s) => s.hydrated);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (hydrated && !user) {
      router.replace('/login');
    }
  }, [hydrated, user, router]);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['workspaces'],
    queryFn: () =>
      apiFetch<{
        workspaces: Array<{
          id: string;
          name: string;
          slug: string;
          role: string;
          memberCount: number;
          channelCount: number;
        }>;
      }>('/api/workspaces'),
    enabled: Boolean(user),
  });

  useEffect(() => {
    if (data?.workspaces && data.workspaces.length > 0) {
      router.replace(`/app/${data.workspaces[0]!.id}`);
    }
  }, [data, router]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      const res = await apiFetch<{ workspace: { id: string } }>('/api/workspaces', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim() }),
      });
      await refetch();
      router.replace(`/app/${res.workspace.id}`);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg-app)] p-6">
      <div className="max-w-3xl mx-auto space-y-8">
        <div className="flex items-center justify-between">
          <Link href="/">
            <SyncroomLogo />
          </Link>
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <Link href="/settings">
              <Button variant="secondary" size="sm">
                Settings
              </Button>
            </Link>
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 space-y-6">
          <div>
            <h1 className="text-xl font-semibold">Your Syncroom Workspaces</h1>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Select an existing workspace or create a new engineering hub.
            </p>
          </div>

          {isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : data?.workspaces && data.workspaces.length > 0 ? (
            <div className="space-y-2.5">
              {data.workspaces.map((ws) => (
                <Link
                  key={ws.id}
                  href={`/app/${ws.id}`}
                  className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 hover:border-[var(--border-strong)]"
                >
                  <div>
                    <div className="font-medium text-sm">{ws.name}</div>
                    <div className="text-xs text-[var(--text-muted)]">
                      Role: {ws.role} • {ws.memberCount} members • {ws.channelCount} channels
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
              ))}
            </div>
          ) : (
            <form onSubmit={handleCreate} className="space-y-3">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                Create your first workspace
              </label>
              <div className="flex gap-2">
                <Input
                  required
                  placeholder="e.g. Core Infrastructure"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <Button type="submit" disabled={creating}>
                  <Plus className="w-4 h-4" />
                  Create
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
