'use client';

import React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { FileText, Hash, Kanban, Users } from 'lucide-react';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { Skeleton } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';

export default function WorkspaceOverviewPage() {
  const { workspaceId } = useParams<{ workspaceId: string }>();

  const { data: wsData, isLoading } = useQuery({
    queryKey: ['workspace', workspaceId],
    queryFn: () =>
      apiFetch<{
        workspace: {
          id: string;
          name: string;
          slug: string;
          role: string;
          counts: { members: number; channels: number; documents: number; tasks: number };
        };
      }>(`/api/workspaces/${workspaceId}`),
  });

  const { data: chData } = useQuery({
    queryKey: ['channels', workspaceId],
    queryFn: () =>
      apiFetch<{ channels: Array<{ id: string; name: string; type: string }> }>(
        `/api/workspaces/${workspaceId}/channels`,
      ),
  });

  const general = chData?.channels.find((c) => c.type !== 'DM');

  return (
    <WorkspaceShell workspaceId={workspaceId} title={wsData?.workspace.name || 'Workspace'}>
      <div className="p-6 max-w-4xl space-y-6 overflow-y-auto">
        {isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : wsData ? (
          <>
            <div>
              <h2 className="text-xl font-semibold">{wsData.workspace.name}</h2>
              <p className="text-sm text-[var(--text-secondary)] mt-1">
                Slug: <code className="text-xs">{wsData.workspace.slug}</code> • Your role:{' '}
                <strong>{wsData.workspace.role}</strong>
              </p>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <Link
                href={
                  general
                    ? `/app/${workspaceId}/channels/${general.id}`
                    : `/app/${workspaceId}`
                }
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 hover:border-[var(--border-strong)] space-y-2"
              >
                <Hash className="w-5 h-5 text-[var(--accent-hover)]" />
                <div className="text-2xl font-bold">{wsData.workspace.counts.channels}</div>
                <div className="text-xs text-[var(--text-secondary)]">Channels &amp; DMs</div>
              </Link>
              <Link
                href={`/app/${workspaceId}/notes`}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 hover:border-[var(--border-strong)] space-y-2"
              >
                <FileText className="w-5 h-5 text-emerald-400" />
                <div className="text-2xl font-bold">{wsData.workspace.counts.documents}</div>
                <div className="text-xs text-[var(--text-secondary)]">Collaborative Notes</div>
              </Link>
              <Link
                href={`/app/${workspaceId}/tasks`}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 hover:border-[var(--border-strong)] space-y-2"
              >
                <Kanban className="w-5 h-5 text-amber-400" />
                <div className="text-2xl font-bold">{wsData.workspace.counts.tasks}</div>
                <div className="text-xs text-[var(--text-secondary)]">Kanban Tasks</div>
              </Link>
              <Link
                href={`/app/${workspaceId}/members`}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 hover:border-[var(--border-strong)] space-y-2"
              >
                <Users className="w-5 h-5 text-sky-400" />
                <div className="text-2xl font-bold">{wsData.workspace.counts.members}</div>
                <div className="text-xs text-[var(--text-secondary)]">Team Members</div>
              </Link>
            </div>
          </>
        ) : null}
      </div>
    </WorkspaceShell>
  );
}
