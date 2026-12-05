'use client';

import React, { useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Link2, Trash2 } from 'lucide-react';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { Badge, Button } from '@/components/ui/Primitives';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

export default function MembersPage() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const addToast = useWorkspaceStore((s) => s.addToast);

  const [inviteRole, setInviteRole] = useState<'MEMBER' | 'ADMIN'>('MEMBER');
  const [generatedInviteUrl, setGeneratedInviteUrl] = useState<string | null>(null);

  const { data: wsData } = useQuery({
    queryKey: ['workspace', workspaceId],
    queryFn: () =>
      apiFetch<{ workspace: { role: string } }>(`/api/workspaces/${workspaceId}`),
  });

  const isAdmin = wsData?.workspace.role === 'OWNER' || wsData?.workspace.role === 'ADMIN';

  const { data: membersData } = useQuery({
    queryKey: ['members', workspaceId],
    queryFn: () =>
      apiFetch<{
        members: Array<{
          id: string;
          userId: string;
          role: 'OWNER' | 'ADMIN' | 'MEMBER';
          joinedAt: string;
          user: { id: string; name: string; email: string };
        }>;
      }>(`/api/workspaces/${workspaceId}/members`),
  });

  const { data: auditData } = useQuery({
    queryKey: ['audit-logs', workspaceId],
    queryFn: () =>
      apiFetch<{
        auditLogs: Array<{
          id: string;
          action: string;
          targetType: string;
          createdAt: string;
          actor: { name: string; email: string };
        }>;
      }>(`/api/workspaces/${workspaceId}/audit-logs`),
    enabled: Boolean(isAdmin),
  });

  const handleCreateInvite = async () => {
    try {
      const res = await apiFetch<{ invite: { token: string } }>(
        `/api/workspaces/${workspaceId}/invites`,
        {
          method: 'POST',
          body: JSON.stringify({ role: inviteRole, expiresInHours: 48, maxUses: 10 }),
        },
      );
      const url = `${window.location.origin}/invite/${res.invite.token}`;
      setGeneratedInviteUrl(url);
      addToast({ title: 'Invite link created', variant: 'success' });
    } catch (err) {
      addToast({
        title: 'Failed to create invite',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleRoleChange = async (userId: string, role: string) => {
    try {
      await apiFetch(`/api/workspaces/${workspaceId}/members/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      await queryClient.invalidateQueries({ queryKey: ['members', workspaceId] });
      await queryClient.invalidateQueries({ queryKey: ['audit-logs', workspaceId] });
      addToast({ title: 'Member role updated', variant: 'success' });
    } catch (err) {
      addToast({
        title: 'Role update failed',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleRemove = async (userId: string) => {
    try {
      await apiFetch(`/api/workspaces/${workspaceId}/members/${userId}`, {
        method: 'DELETE',
      });
      await queryClient.invalidateQueries({ queryKey: ['members', workspaceId] });
      await queryClient.invalidateQueries({ queryKey: ['audit-logs', workspaceId] });
      addToast({ title: 'Member removed', variant: 'success' });
    } catch (err) {
      addToast({
        title: 'Remove failed',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  return (
    <WorkspaceShell workspaceId={workspaceId} title="Members & Audit Log">
      <div className="p-6 max-w-4xl space-y-8 overflow-y-auto">
        {isAdmin && (
          <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
            <h2 className="text-sm font-semibold">Invite Team Members</h2>
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as 'MEMBER' | 'ADMIN')}
                className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-app)] px-3 text-xs"
              >
                <option value="MEMBER">Member</option>
                <option value="ADMIN">Admin</option>
              </select>
              <Button size="sm" onClick={() => void handleCreateInvite()}>
                <Link2 className="w-3.5 h-3.5" />
                Generate Expiring Invite Link
              </Button>
            </div>
            {generatedInviteUrl && (
              <div className="flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-xs">
                <code className="flex-1 truncate">{generatedInviteUrl}</code>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    void navigator.clipboard.writeText(generatedInviteUrl);
                    addToast({ title: 'Copied invite link' });
                  }}
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copy
                </Button>
              </div>
            )}
          </section>
        )}

        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] font-semibold text-sm">
            Workspace Members ({membersData?.members.length ?? 0})
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {(membersData?.members ?? []).map((m) => (
              <div key={m.id} className="px-5 py-3 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium">{m.user.name}</div>
                  <div className="text-xs text-[var(--text-muted)]">{m.user.email}</div>
                </div>
                <div className="flex items-center gap-2">
                  {isAdmin && m.userId !== user?.id ? (
                    <>
                      <select
                        value={m.role}
                        onChange={(e) => void handleRoleChange(m.userId, e.target.value)}
                        className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2 text-xs"
                      >
                        <option value="MEMBER">MEMBER</option>
                        <option value="ADMIN">ADMIN</option>
                        {wsData?.workspace.role === 'OWNER' && <option value="OWNER">OWNER</option>}
                      </select>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleRemove(m.userId)}
                        aria-label={`Remove ${m.user.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-red-400" />
                      </Button>
                    </>
                  ) : (
                    <Badge variant="accent">{m.role}</Badge>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        {isAdmin && auditData && (
          <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] font-semibold text-sm">
              Security Audit Log
            </div>
            <div className="divide-y divide-[var(--border-subtle)] text-xs">
              {auditData.auditLogs.map((log) => (
                <div key={log.id} className="px-5 py-2.5 flex items-center justify-between gap-4">
                  <div>
                    <span className="font-mono text-[var(--accent-hover)]">{log.action}</span>
                    <span className="text-[var(--text-secondary)]"> by {log.actor.name}</span>
                  </div>
                  <span className="text-[var(--text-muted)]">
                    {new Date(log.createdAt).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </WorkspaceShell>
  );
}
